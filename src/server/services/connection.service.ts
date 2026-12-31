import "server-only";

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, gt, isNull, lt, ne } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/server/db/drizzle";
import { connections, oauthStates } from "@/server/db/schema";
import { AppError } from "@/server/http/errors";
import { assertWorkspaceOwner } from "@/server/authz/permissions";
import type { SessionActor } from "@/server/auth/session";
import { serializeConnection } from "@/server/serializers";
import { decryptSecret, encryptSecret } from "@/server/crypto/secrets";
import { fieldError, uuidParam, uuidSchema } from "@/server/http/validate";
import { recordAudit } from "@/server/audit";
import { logger } from "@/server/logger";
import {
  frontendBaseUrl,
  getIntegrationsDriver,
  getMetaConfig,
  getTikTokConfig,
  parseCsvScopes,
  shouldUseLiveIntegrations,
} from "@/server/integrations/config";
import {
  errorToSafeMessage,
  IntegrationError,
  limitText,
  redactSecretsInText,
  sanitizeProviderText,
} from "@/server/integrations/errors";
import { getMetaConnector, getLiveMetaConnector, getLiveTikTokConnector, getTikTokConnector } from "@/server/integrations/registry";
import {
  discoverMetaAccounts,
  exchangeMetaCode,
  fetchMetaPermissions,
  fetchMetaUserId,
  metaAuthorizationUrl,
  metaMissingRequiredPermissions,
} from "@/server/integrations/meta/oauth";
import {
  exchangeTikTokCode,
  fetchTikTokUserInfoScoped,
  tiktokAuthorizationUrl,
} from "@/server/integrations/tiktok/oauth";
import { SandboxMetaConnector } from "@/server/integrations/meta/sandbox-meta-connector";
import { SandboxTikTokConnector } from "@/server/integrations/tiktok/sandbox-tiktok-connector";
import type { MetaConnector } from "@/server/integrations/contracts";
import type { TikTokConnector } from "@/server/integrations/contracts";
import type { DiscoveredMetaAccount } from "@/server/integrations/types";
import type { ConnectionStatus, IntegrationStatus, Platform } from "@/shared/types/domain";
import {
  computeTikTokCapabilities,
  computeTikTokMissingScopes,
  decryptRowTokens,
  persistSyncOutcome,
  prependSyncHistory,
  toConnectionEntity,
  type ConnectionRow,
  type TxHandle,
} from "./connection-store";

export const OAUTH_STATE_COOKIE = "rawijli_oauth_state";
/** Legacy Laravel state window is 20 minutes (`now()->addMinutes(20)`). */
export const OAUTH_STATE_TTL_SECONDS = 20 * 60;

export const CONNECTION_KINDS_LIST = ["page", "profile", "ad_account", "tiktok_account"] as const;

const CONNECTION_KINDS = CONNECTION_KINDS_LIST;
type Kind = (typeof CONNECTION_KINDS)[number];

const KINDS_BY_PLATFORM: Record<Platform, readonly Kind[]> = {
  meta: ["page", "profile", "ad_account"],
  tiktok: ["tiktok_account"],
};

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function safeEqual(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

function parseKind(raw: string | null | undefined): Kind {
  const value = (raw ?? "").trim();
  if (!(CONNECTION_KINDS as readonly string[]).includes(value)) {
    throw fieldError("kind", `Expected one of: ${CONNECTION_KINDS.join(", ")}`);
  }
  return value as Kind;
}

function assertKindCompatible(platform: Platform, kind: Kind): void {
  if (!(KINDS_BY_PLATFORM[platform] as readonly string[]).includes(kind)) {
    if (platform === "tiktok") {
      throw new AppError({
        message: "TikTok accessibility uses the TikTok account connection.",
        status: 422,
        code: "VALIDATION_ERROR",
      });
    }
    throw new AppError({ message: "Choose a Meta connection type.", status: 422, code: "VALIDATION_ERROR" });
  }
}

export function integrationStatus(): IntegrationStatus {
  const meta = getMetaConfig().configured;
  const tiktok = getTikTokConfig().configured;
  // Legacy ConnectionOAuthController::status: ai = filled(deepseek.key), aiDriver = services.ai.driver (AI_PROVIDER env).
  const ai = Boolean(process.env.DEEPSEEK_API_KEY?.trim());
  return {
    meta,
    tiktok,
    ai,
    driver: meta && tiktok ? "live" : "sandbox",
    aiDriver: (process.env.AI_PROVIDER ?? "auto").trim() || "auto",
    metaDriver: shouldUseLiveIntegrations(meta) ? "live" : "sandbox",
    tiktokDriver: shouldUseLiveIntegrations(tiktok) ? "live" : "sandbox",
    integrationsDriver: getIntegrationsDriver(),
  };
}

/* ------------------------------------------------------------------ */
/* Account discovery listing & manual sandbox connection              */
/* ------------------------------------------------------------------ */

export async function listSandboxAccounts(kindRaw: string | null) {
  const kind = parseKind(kindRaw);
  const platform: Platform = kind === "tiktok_account" ? "tiktok" : "meta";
  const accounts =
    platform === "tiktok"
      ? await getTikTokConnector().connector.accounts()
      : await (getMetaConnector().connector as MetaConnector).accounts(kind);
  return accounts.map((a) => ({
    externalId: a.externalId,
    name: a.name,
    platform,
    kind,
    scopes: a.scopes,
  }));
}

const connectSchema = z.object({
  workspaceId: uuidSchema,
  kind: z.enum(CONNECTION_KINDS),
  externalId: z.string().trim().min(1).max(190),
  name: z.string().trim().min(1).max(190).optional(),
});

/**
 * Manual connection endpoint (POST /api/connections) — legacy WorkspaceController::connect via DI connectors.
 * Live connectors return accounts() = [] so manual connection of live external IDs is refused with the legacy
 * message directing users to OAuth. Sandbox keeps rawijli-next's tested catalog and 201/200/409 transitions.
 */
export async function connectSandbox(actor: SessionActor, input: unknown) {
  const data = connectSchema.parse(input);
  await assertWorkspaceOwner(actor, data.workspaceId);

  const platform: Platform = data.kind === "tiktok_account" ? "tiktok" : "meta";
  const resolved = platform === "tiktok" ? getTikTokConnector() : getMetaConnector();
  const accounts =
    platform === "tiktok"
      ? await (resolved.connector as TikTokConnector).accounts()
      : await (resolved.connector as MetaConnector).accounts(data.kind);
  const account = accounts.find((a) => a.externalId === data.externalId);

  if (!account || resolved.driver === "live") {
    throw new AppError({
      message:
        resolved.driver === "live"
          ? "No connectable account was returned. Use the OAuth connection flow for live providers."
          : "Unknown sandbox account for this connection type",
      status: 422,
      code: "VALIDATION_ERROR",
    });
  }

  const db = getDb();
  const now = new Date();
  const nowIso = now.toISOString();
  const historyEntry = { status: "connected", at: nowIso, driver: "sandbox" };

  const result = await db.transaction(async (tx) => {
    const existingRows = await tx
      .select()
      .from(connections)
      .where(
        and(
          eq(connections.workspaceId, data.workspaceId),
          eq(connections.kind, data.kind),
          eq(connections.externalId, account.externalId),
        ),
      )
      .limit(1);
    const existing = existingRows[0];

    if (existing && existing.status === "connected") {
      throw new AppError({ message: "This account is already connected.", status: 409, code: "CONFLICT" });
    }

    let saved: ConnectionRow;
    if (existing) {
      const [updated] = await tx
        .update(connections)
        .set({
          name: data.name ?? existing.name,
          kind: data.kind,
          platform,
          status: "connected",
          driver: resolved.driver,
          scopes: account.scopes,
          lastSyncAt: now,
          lastError: null,
          syncHistory: prependSyncHistory(existing.syncHistory, historyEntry),
          updatedAt: now,
        })
        .where(eq(connections.id, existing.id))
        .returning();
      saved = updated;
    } else {
      const [created] = await tx
        .insert(connections)
        .values({
          workspaceId: data.workspaceId,
          platform,
          kind: data.kind,
          name: data.name ?? account.name,
          externalId: account.externalId,
          status: "connected",
          driver: resolved.driver,
          scopes: account.scopes,
          lastSyncAt: now,
          lastError: null,
          syncHistory: [historyEntry],
          metadata: {},
        })
        .returning();
      saved = created;
    }

    await recordAudit(tx, actor, {
      action: existing ? "connection.reconnected" : "connection.connected",
      entityType: "connection",
      entityId: saved.id,
      workspaceId: saved.workspaceId,
      summary: `${existing ? "Reconnected" : "Connected"} sandbox ${platform} account ${saved.name}`,
      metadata: {
        platform,
        kind: data.kind,
        externalId: account.externalId,
        driver: "sandbox",
        scopes: account.scopes,
      },
    });

    return { row: saved, created: !existing };
  });

  return { connection: serializeConnection(result.row), created: result.created };
}

/* ------------------------------------------------------------------ */
/* Connection actions: sync, reconnect, disconnect                    */
/* ------------------------------------------------------------------ */

const actionSchema = z.object({
  action: z.enum(["sync", "reconnect", "disconnect"]),
});

async function loadOwnedConnection(actor: SessionActor, idRaw: string) {
  const id = uuidParam(idRaw, "Connection");
  const db = getDb();
  const rows = await db.select().from(connections).where(eq(connections.id, id)).limit(1);
  const connection = rows[0];
  if (!connection) throw new AppError({ message: "Connection not found", status: 404, code: "NOT_FOUND" });
  await assertWorkspaceOwner(actor, connection.workspaceId);
  return { db, connection };
}

async function disconnectWithRevocation(
  db: ReturnType<typeof getDb>,
  actor: SessionActor,
  connection: ConnectionRow,
): Promise<ConnectionRow> {
  const now = new Date();
  const nowIso = now.toISOString();
  let revocation: Record<string, unknown> = { attempted: false, revoked: false, skippedReason: "sandbox_driver" };

  if (connection.driver === "live") {
    const entity = toConnectionEntity(connection);
    const tokens = decryptRowTokens(connection);
    const metaUserId =
      typeof connection.metadata?.meta_user_id === "string" ? connection.metadata.meta_user_id : null;

    // Never revoke a shared user authorization remotely — other active live connections would break.
    const others = await db
      .select({
        id: connections.id,
        externalId: connections.externalId,
        accessTokenEncrypted: connections.accessTokenEncrypted,
        metadata: connections.metadata,
      })
      .from(connections)
      .where(
        and(
          eq(connections.platform, connection.platform),
          eq(connections.driver, "live"),
          ne(connections.id, connection.id),
          ne(connections.status, "disconnected"),
        ),
      );

    const shared = others.some(
      (o) =>
        (connection.accessTokenEncrypted !== null && o.accessTokenEncrypted === connection.accessTokenEncrypted) ||
        (metaUserId !== null && o.metadata?.meta_user_id === metaUserId) ||
        o.externalId === connection.externalId,
    );

    if (!tokens.accessToken) {
      revocation = { attempted: false, revoked: false, skippedReason: "no_token" };
    } else if (shared) {
      revocation = { attempted: false, revoked: false, skippedReason: "shared_authorization" };
    } else if (connection.platform === "tiktok") {
      // Official TikTok /v2/oauth/revoke/ revokes this user access token and disconnects the app.
      const outcome = await getLiveTikTokConnector().revoke(entity, tokens);
      revocation = { ...outcome };
    } else if (connection.metadata?.uses_page_token === true || (connection.kind !== "ad_account" && connection.tokenExpiresAt === null)) {
      // Page tokens cannot revoke user-level permissions safely without affecting sibling pages; local tokens wiped.
      revocation = { attempted: false, revoked: false, skippedReason: "page_token_local_disconnect_only" };
    } else {
      // Official Meta DELETE /{user-id}/permissions (revokes app permissions for this Meta user).
      const outcome = await getLiveMetaConnector().revoke(entity, tokens);
      revocation = { ...outcome };
    }

    if (revocation.attempted && revocation.revoked === false) {
      logger.warn("Remote token revocation failed on disconnect — disconnecting locally and clearing tokens", {
        connectionId: connection.id,
        platform: connection.platform,
        error: typeof revocation.error === "string" ? revocation.error : undefined,
      });
    }
  }

  return db.transaction(async (tx) => {
    const [updated] = await tx
      .update(connections)
      .set({
        status: "disconnected",
        lastError: null,
        // Live tokens are wiped locally on disconnect regardless of remote revoke outcome.
        ...(connection.driver === "live" ? { accessTokenEncrypted: null, refreshTokenEncrypted: null } : {}),
        syncHistory: prependSyncHistory(connection.syncHistory, {
          status: "disconnected",
          at: nowIso,
          driver: connection.driver,
        }),
        updatedAt: now,
      })
      .where(eq(connections.id, connection.id))
      .returning();

    await recordAudit(tx, actor, {
      action: "connection.disconnected",
      entityType: "connection",
      entityId: connection.id,
      workspaceId: connection.workspaceId,
      summary: `Disconnected ${connection.platform} connection ${connection.name}`,
      metadata: {
        platform: connection.platform,
        kind: connection.kind,
        externalId: connection.externalId,
        driver: connection.driver,
        revocation,
      },
    });

    return updated;
  });
}

export async function connectionAction(actor: SessionActor, idRaw: string, input: unknown) {
  const { action } = actionSchema.parse(input);
  const { db, connection } = await loadOwnedConnection(actor, idRaw);
  const now = new Date();
  const nowIso = now.toISOString();

  if (action === "sync") {
    if (connection.status !== "connected") {
      throw new AppError({
        message: "Reconnect this account before syncing.",
        status: 409,
        code: "CONFLICT",
      });
    }

    const entity = toConnectionEntity(connection);
    const tokens = decryptRowTokens(connection);
    const outcome =
      connection.driver === "sandbox"
        ? connection.platform === "tiktok"
          ? await new SandboxTikTokConnector().sync(entity, tokens)
          : await new SandboxMetaConnector().sync(entity, tokens)
        : connection.platform === "tiktok"
          ? await getLiveTikTokConnector().sync(entity, tokens)
          : await getLiveMetaConnector().sync(entity, tokens);

    const updated = await db.transaction((tx) => persistSyncOutcome(tx, actor, connection, outcome));

    // Legacy WorkspaceController::connectionAction returns 422 on non-auth sync exceptions after connector flags error.
    if (outcome.nonFatalFailure) {
      throw new AppError({
        message: outcome.failureMessage || outcome.lastError || "Connection sync failed.",
        status: 422,
        code: "VALIDATION_ERROR",
      });
    }

    return serializeConnection(updated);
  }

  if (action === "reconnect") {
    if (connection.driver === "live") {
      throw new AppError({
        message: "Live accounts must be reconnected through OAuth. Start the connection flow again.",
        status: 409,
        code: "CONFLICT",
      });
    }
    const [updated] = await db
      .update(connections)
      .set({
        status: "connected",
        lastError: null,
        lastSyncAt: now,
        syncHistory: prependSyncHistory(connection.syncHistory, {
          status: "connected",
          at: nowIso,
          driver: "sandbox",
        }),
        updatedAt: now,
      })
      .where(eq(connections.id, connection.id))
      .returning();
    await recordAudit(db, actor, {
      action: "connection.reconnected",
      entityType: "connection",
      entityId: connection.id,
      workspaceId: connection.workspaceId,
      summary: `Reconnected sandbox ${connection.platform} connection ${connection.name}`,
      metadata: { platform: connection.platform, kind: connection.kind, externalId: connection.externalId, driver: "sandbox" },
    });
    return serializeConnection(updated);
  }

  const updated = await disconnectWithRevocation(db, actor, connection);
  return serializeConnection(updated);
}

/* ------------------------------------------------------------------ */
/* OAuth initiation (GET /api/connections/oauth/{platform})            */
/* ------------------------------------------------------------------ */

const statePayloadSchema = z.object({
  v: z.literal(1),
  platform: z.enum(["meta", "tiktok"]),
  kind: z.enum(CONNECTION_KINDS),
  workspaceId: uuidSchema,
  userId: z.string().uuid(),
  expires: z.number().int(),
  nonce: z.string().min(16),
});

type OAuthStatePayload = z.infer<typeof statePayloadSchema>;

function connectionsErrorUrl(message: string) {
  return `${frontendBaseUrl()}/app/connections?error=${encodeURIComponent(limitText(message, 220))}`;
}

function connectionsConnectedUrl(message: string) {
  return `${frontendBaseUrl()}/app/connections?connected=${encodeURIComponent(limitText(message, 220))}`;
}

export async function oauthStart(actor: SessionActor, platformRaw: string, searchParams: URLSearchParams) {
  const platform: Platform | null = platformRaw === "meta" || platformRaw === "tiktok" ? platformRaw : null;
  if (!platform) throw fieldError("platform", "Expected meta or tiktok");
  const kind = parseKind(searchParams.get("kind"));
  const workspaceId = uuidParam(searchParams.get("workspaceId") ?? "", "Workspace");
  await assertWorkspaceOwner(actor, workspaceId);
  assertKindCompatible(platform, kind);

  const label = platform === "meta" ? "Meta" : "TikTok";
  const metaCfg = getMetaConfig();
  const tiktokCfg = getTikTokConfig();
  const configured = platform === "meta" ? metaCfg.configured : tiktokCfg.configured;

  if (!configured) {
    const message = `${label} OAuth is not configured yet. Add the app credentials to the backend environment.`;
    logger.warn("OAuth initiation rejected — platform not configured", { platform, workspaceId });
    return { url: connectionsErrorUrl(message), cookie: null };
  }

  const rerequest =
    ["1", "true"].includes(searchParams.get("rerequest") ?? "") ||
    ["1", "true"].includes(searchParams.get("reconnect") ?? "");

  const nowSec = Math.floor(Date.now() / 1000);
  const expiresSec = nowSec + OAUTH_STATE_TTL_SECONDS;
  const payload: OAuthStatePayload = {
    v: 1,
    platform,
    kind,
    workspaceId,
    userId: actor.id,
    expires: expiresSec,
    nonce: randomBytes(24).toString("base64url"),
  };

  // Encrypted authenticated state (AES-256-GCM) — hides workspace/user IDs in URLs and prevents tampering.
  const state = encryptSecret(JSON.stringify(payload));
  const stateHash = sha256Hex(state);
  const db = getDb();

  await db.transaction(async (tx) => {
    // Opportunistic cleanup of stale state rows older than a day.
    await tx.delete(oauthStates).where(lt(oauthStates.expiresAt, new Date(Date.now() - 86_400_000)));
    await tx.insert(oauthStates).values({
      stateHash,
      userId: actor.id,
      workspaceId,
      platform,
      kind,
      expiresAt: new Date(expiresSec * 1000),
    });
    await recordAudit(tx, actor, {
      action: "connection.oauth_started",
      entityType: "workspace",
      entityId: workspaceId,
      workspaceId,
      summary: `Started ${label} OAuth connection flow`,
      metadata: {
        platform,
        kind,
        requestedScopes: platform === "meta" ? metaCfg.scopes : tiktokCfg.scopes,
        rerequest,
        expiresInSeconds: OAUTH_STATE_TTL_SECONDS,
      },
    });
  });

  const url =
    platform === "meta"
      ? metaAuthorizationUrl(state, { rerequest, config: metaCfg })
      : tiktokAuthorizationUrl(state, { disableAutoAuth: rerequest, config: tiktokCfg });

  return {
    url,
    cookie: { name: OAUTH_STATE_COOKIE, value: state, maxAge: OAUTH_STATE_TTL_SECONDS },
  };
}

/* ------------------------------------------------------------------ */
/* OAuth callback completion & live account discovery                 */
/* ------------------------------------------------------------------ */

class OAuthCallbackFailure extends Error {
  readonly auditMetadata: Record<string, unknown>;
  constructor(message: string, auditMetadata: Record<string, unknown> = {}) {
    super(message);
    this.name = "OAuthCallbackFailure";
    this.auditMetadata = auditMetadata;
  }
}

async function upsertLiveConnection(
  tx: TxHandle,
  args: {
    workspaceId: string;
    platform: Platform;
    kind: Kind;
    externalId: string;
    name: string;
    accessTokenEncrypted: string;
    refreshTokenEncrypted: string | null;
    tokenExpiresAt: Date | null;
    scopes: string[];
    metadata: Record<string, unknown>;
    auditMetadata: Record<string, unknown>;
    actor: SessionActor;
  },
): Promise<ConnectionRow> {
  const now = new Date();
  const nowIso = now.toISOString();
  const existingRows = await tx
    .select({ id: connections.id, syncHistory: connections.syncHistory, refreshTokenEncrypted: connections.refreshTokenEncrypted })
    .from(connections)
    .where(
      and(
        eq(connections.workspaceId, args.workspaceId),
        eq(connections.kind, args.kind),
        eq(connections.externalId, args.externalId),
      ),
    )
    .limit(1);
  const existing = existingRows[0];

  const refreshTokenEncrypted =
    args.refreshTokenEncrypted ?? existing?.refreshTokenEncrypted ?? null;
  const history = prependSyncHistory(existing?.syncHistory, { status: "connected", at: nowIso, driver: "live" });

  const values = {
    platform: args.platform,
    kind: args.kind,
    workspaceId: args.workspaceId,
    name: args.name,
    externalId: args.externalId,
    status: "connected" as ConnectionStatus,
    driver: "live" as const,
    accessTokenEncrypted: args.accessTokenEncrypted,
    refreshTokenEncrypted,
    tokenExpiresAt: args.tokenExpiresAt,
    lastSyncAt: now,
    lastError: null,
    scopes: args.scopes,
    metadata: args.metadata,
    syncHistory: history,
    updatedAt: now,
  };

  const [saved] = await tx
    .insert(connections)
    .values(values)
    .onConflictDoUpdate({
      target: [connections.workspaceId, connections.kind, connections.externalId],
      set: {
        platform: values.platform,
        name: values.name,
        status: values.status,
        driver: values.driver,
        accessTokenEncrypted: values.accessTokenEncrypted,
        refreshTokenEncrypted: values.refreshTokenEncrypted,
        tokenExpiresAt: values.tokenExpiresAt,
        lastSyncAt: values.lastSyncAt,
        lastError: values.lastError,
        scopes: values.scopes,
        metadata: values.metadata,
        syncHistory: values.syncHistory,
        updatedAt: values.updatedAt,
      },
    })
    .returning();

  await recordAudit(tx, args.actor, {
    action: "connection.connected",
    entityType: "connection",
    entityId: saved.id,
    workspaceId: args.workspaceId,
    summary: `Connected ${args.platform} ${args.kind} ${args.name}`,
    metadata: args.auditMetadata,
  });

  return saved;
}

async function connectMetaViaOAuth(
  actor: SessionActor,
  workspaceId: string,
  kind: Kind,
  code: string,
  sensitive: string[],
): Promise<number> {
  const cfg = getMetaConfig();
  const tokens = await exchangeMetaCode(code, cfg);
  sensitive.push(tokens.accessToken);

  // Never assume a successful OAuth login approved all requested permissions — verify via official /me/permissions.
  const perms = await fetchMetaPermissions(tokens.accessToken, cfg);
  const granted = perms.granted;
  const missingRequired = metaMissingRequiredPermissions(kind, granted);
  if (missingRequired.length > 0) {
    throw new OAuthCallbackFailure(
      `Meta OAuth succeeded, but required permissions were not granted: ${missingRequired.join(", ")}. Reconnect and approve permissions for this connection.`,
      {
        platform: "meta",
        kind,
        stage: "permission_check",
        reason: "missing_permissions",
        missingPermissions: missingRequired,
        grantedScopes: granted,
        declinedPermissions: perms.declined,
      },
    );
  }

  const metaUserId = await fetchMetaUserId(tokens.accessToken, cfg);

  let discovered: DiscoveredMetaAccount[];
  try {
    discovered = await discoverMetaAccounts(kind, tokens.accessToken, granted, cfg);
  } catch (err) {
    if (err instanceof IntegrationError) {
      throw new OAuthCallbackFailure(`Meta account discovery failed: ${err.message}`, {
        platform: "meta",
        kind,
        stage: "discovery",
        reason: err.kind === "permission" ? "discovery_permission_denied" : "discovery_failed",
        grantedScopes: granted,
      });
    }
    throw err;
  }

  // Deduplicate by external_id while preserving order.
  const unique = new Map<string, DiscoveredMetaAccount>();
  for (const item of discovered) {
    if (!unique.has(item.externalId)) unique.set(item.externalId, item);
  }
  const accounts = Array.from(unique.values());

  if (accounts.length === 0) {
    throw new OAuthCallbackFailure(`No available ${kind} was found on this Meta account. Check permissions and try again.`, {
      platform: "meta",
      kind,
      stage: "discovery",
      reason: "no_accounts_discovered",
      grantedScopes: granted,
    });
  }

  const now = Date.now();
  const userTokenExpiresAt =
    tokens.expiresInSeconds && tokens.expiresInSeconds > 0
      ? new Date(now + tokens.expiresInSeconds * 1000)
      : new Date(now + 50 * 86_400_000);

  // Encrypt the user token once so sibling rows sharing it hold identical ciphertext (enables safe sharing checks).
  const encryptedUserToken = encryptSecret(tokens.accessToken);
  const missingConfigScopes = cfg.scopes.filter((s) => !granted.includes(s));

  await getDb().transaction(async (tx) => {
    for (const account of accounts) {
      const encryptedToken = account.usesPageToken ? encryptSecret(account.accessToken) : encryptedUserToken;
      const metadata: Record<string, unknown> = {
        ...account.metadata,
        requested_scopes: cfg.scopes,
        missing_scopes: missingConfigScopes,
        capabilities: account.capabilities,
        meta_user_id: metaUserId,
        uses_page_token: account.usesPageToken,
        long_lived_exchange: tokens.longLived,
      };
      await upsertLiveConnection(tx, {
        workspaceId,
        platform: "meta",
        kind,
        externalId: account.externalId,
        name: account.name,
        accessTokenEncrypted: encryptedToken,
        refreshTokenEncrypted: null,
        // Long-lived Page tokens do not expire by time per official Meta docs; user tokens use expires_in.
        tokenExpiresAt: account.usesPageToken ? null : userTokenExpiresAt,
        scopes: granted,
        metadata,
        actor,
        auditMetadata: {
          platform: "meta",
          kind,
          external_id: account.externalId,
          externalId: account.externalId,
          driver: "live",
          scopes: granted,
          missingScopes: missingConfigScopes,
          capabilities: account.capabilities,
          usesPageToken: account.usesPageToken,
          longLivedToken: tokens.longLived,
        },
      });
    }
  });

  if (missingConfigScopes.length > 0) {
    logger.warn("Meta OAuth connected with partial permissions (some requested scopes not granted)", {
      workspaceId,
      kind,
      missingScopes: missingConfigScopes,
    });
  }

  return accounts.length;
}

async function connectTikTokViaOAuth(
  actor: SessionActor,
  workspaceId: string,
  code: string,
  callbackScopesParam: string | null,
  sensitive: string[],
): Promise<void> {
  const cfg = getTikTokConfig();
  const bundle = await exchangeTikTokCode(code, cfg);
  sensitive.push(bundle.accessToken);
  if (bundle.refreshToken) sensitive.push(bundle.refreshToken);

  // Use ACTUAL authorized scopes from token `scope` (or callback `scopes` param per Login Kit docs), never config.
  const grantedScopes =
    bundle.grantedScopes !== null
      ? bundle.grantedScopes
      : callbackScopesParam !== null
        ? parseCsvScopes(callbackScopesParam, "")
        : [];
  const scopeSource =
    bundle.grantedScopes !== null
      ? "token_response"
      : callbackScopesParam !== null
        ? "callback_param"
        : "none";

  if (!grantedScopes.includes("user.info.basic")) {
    throw new OAuthCallbackFailure(
      "TikTok OAuth succeeded, but required scope user.info.basic was not granted. Reconnect and approve profile access.",
      {
        platform: "tiktok",
        kind: "tiktok_account",
        stage: "permission_check",
        reason: "missing_permissions",
        missingPermissions: ["user.info.basic"],
        grantedScopes,
        scopeSource,
      },
    );
  }

  const missingScopes = computeTikTokMissingScopes(grantedScopes);
  const capabilities = computeTikTokCapabilities(grantedScopes);

  // Profile lookup is best-effort per legacy ConnectionOAuthController — fields chosen strictly from granted scopes.
  let userInfo: Record<string, unknown> | null = null;
  let scopeLimited = false;
  try {
    const info = await fetchTikTokUserInfoScoped(bundle.accessToken, grantedScopes, cfg);
    userInfo = info.user;
    scopeLimited = info.scopeLimited;
  } catch (err) {
    logger.warn("TikTok user info lookup failed during OAuth (non-fatal)", {
      workspaceId,
      error: errorToSafeMessage(err, "user info failed"),
    });
  }

  const openId =
    bundle.openId ||
    (userInfo && typeof userInfo.open_id === "string" && userInfo.open_id ? userInfo.open_id : null) ||
    "tiktok";
  const name =
    userInfo && typeof userInfo.display_name === "string" && userInfo.display_name.trim()
      ? userInfo.display_name
      : "TikTok account";

  const now = Date.now();
  const tokenExpiresAt = bundle.expiresInSeconds ? new Date(now + bundle.expiresInSeconds * 1000) : null;
  const metadata: Record<string, unknown> = {
    ...(userInfo ? { account: userInfo } : {}),
    requested_scopes: cfg.scopes,
    missing_scopes: missingScopes,
    capabilities,
    open_id: openId,
    scope_source: scopeSource,
    scope_limited: scopeLimited,
    refresh_expires_at: bundle.refreshExpiresInSeconds
      ? new Date(now + bundle.refreshExpiresInSeconds * 1000).toISOString()
      : null,
  };

  await getDb().transaction(async (tx) => {
    await upsertLiveConnection(tx, {
      workspaceId,
      platform: "tiktok",
      kind: "tiktok_account",
      externalId: openId,
      name,
      accessTokenEncrypted: encryptSecret(bundle.accessToken),
      refreshTokenEncrypted: bundle.refreshToken ? encryptSecret(bundle.refreshToken) : null,
      tokenExpiresAt,
      scopes: grantedScopes,
      metadata,
      actor,
      auditMetadata: {
        platform: "tiktok",
        kind: "tiktok_account",
        external_id: openId,
        externalId: openId,
        driver: "live",
        scopes: grantedScopes,
        missingScopes,
        capabilities,
        scopeSource,
      },
    });
  });

  if (missingScopes.length > 0) {
    logger.warn("TikTok OAuth connected with partial scopes", { workspaceId, missingScopes, grantedScopes });
  }
}

export async function oauthCallback(
  actor: SessionActor,
  platformRaw: string,
  searchParams: URLSearchParams,
  cookieState: string | null,
): Promise<{ url: string; clearCookie: true }> {
  const clearCookie = true as const;
  const sensitive: string[] = [];
  let auditWorkspaceId: string | null = null;
  let stateKind: string | null = null;
  const platform: Platform | null = platformRaw === "meta" || platformRaw === "tiktok" ? platformRaw : null;

  try {
    if (!platform) {
      throw new OAuthCallbackFailure("Invalid OAuth platform.", { reason: "invalid_platform" });
    }
    const label = platform === "meta" ? "Meta" : "TikTok";

    // Legacy checks provider error BEFORE state validation — redirect back with error_description ?? error.
    if (searchParams.get("error")) {
      const providerMsg = searchParams.has("error_description")
        ? searchParams.get("error_description") ?? ""
        : searchParams.get("error") ?? "";
      const safeMsg = limitText(sanitizeProviderText(providerMsg || searchParams.get("error")!), 220);
      await safeFailureAudit(actor, platform, null, null, "Provider returned OAuth error", {
        stage: "provider_error",
        error: safeMsg,
      });
      return { url: connectionsErrorUrl(safeMsg), clearCookie };
    }

    const stateRaw = searchParams.get("state") ?? "";
    const decrypted = stateRaw ? decryptSecret(stateRaw) : null;
    let parsedJson: unknown = null;
    if (decrypted) {
      try {
        parsedJson = JSON.parse(decrypted);
      } catch {
        parsedJson = null;
      }
    }
    const parsed = statePayloadSchema.safeParse(parsedJson);
    if (!parsed.success || parsed.data.platform !== platform) {
      throw new OAuthCallbackFailure("Invalid OAuth state.", { reason: "invalid_state" });
    }
    const state = parsed.data;
    auditWorkspaceId = state.workspaceId;
    stateKind = state.kind;

    if (state.expires < Math.floor(Date.now() / 1000)) {
      throw new OAuthCallbackFailure("This connection window expired. Start the connection again.", {
        reason: "state_expired",
      });
    }
    if (state.userId !== actor.id) {
      throw new OAuthCallbackFailure("This connection belongs to another user.", {
        reason: "user_mismatch",
        stateUserId: state.userId,
      });
    }
    if (!cookieState || !safeEqual(cookieState, stateRaw)) {
      throw new OAuthCallbackFailure("Invalid OAuth state or session mismatch. Start the connection again.", {
        reason: "cookie_mismatch",
      });
    }

    const workspace = await assertWorkspaceOwner(actor, state.workspaceId);
    assertKindCompatible(platform, state.kind);

    // Atomic one-time state consumption in Postgres — prevents replay even under concurrent requests.
    const consumed = await getDb()
      .update(oauthStates)
      .set({ consumedAt: new Date() })
      .where(
        and(
          eq(oauthStates.stateHash, sha256Hex(stateRaw)),
          eq(oauthStates.userId, actor.id),
          isNull(oauthStates.consumedAt),
          gt(oauthStates.expiresAt, new Date()),
        ),
      )
      .returning({ id: oauthStates.id });

    if (consumed.length === 0) {
      throw new OAuthCallbackFailure("Invalid or already used OAuth state. Start the connection flow again.", {
        reason: "state_replayed_or_unknown",
      });
    }

    const code = searchParams.has("code")
      ? searchParams.get("code") ?? ""
      : (searchParams.get("auth_code") ?? "");
    if (!code) {
      throw new OAuthCallbackFailure("The provider did not return an authorization code.", {
        reason: "missing_code",
      });
    }
    sensitive.push(code);

    const configured = platform === "meta" ? getMetaConfig().configured : getTikTokConfig().configured;
    if (!configured) {
      throw new OAuthCallbackFailure(`${label} OAuth is not configured yet. Add the app credentials to the backend environment.`, {
        reason: "not_configured",
      });
    }

    let count = 1;
    if (platform === "meta") {
      count = await connectMetaViaOAuth(actor, workspace.id, state.kind, code, sensitive);
    } else {
      await connectTikTokViaOAuth(actor, workspace.id, code, searchParams.get("scopes"), sensitive);
    }

    logger.info("Integration OAuth callback succeeded", {
      platform,
      workspaceId: workspace.id,
      kind: state.kind,
      accountCount: count,
    });

    const headline = platform === "meta" ? "Meta" : "TikTok";
    return {
      url: connectionsConnectedUrl(`${count} ${headline} account${count === 1 ? "" : "s"} connected.`),
      clearCookie,
    };
  } catch (error) {
    const rawMessage =
      error instanceof OAuthCallbackFailure || error instanceof AppError || error instanceof IntegrationError
        ? error.message
        : error instanceof Error
          ? error.message
          : "Connection failed. Try again.";
    const safeMessage = limitText(redactSecretsInText(sanitizeProviderText(rawMessage, sensitive), sensitive), 220);

    logger.warn("Integration OAuth callback failed", {
      platform: platformRaw,
      workspaceId: auditWorkspaceId,
      error: safeMessage,
    });

    const extraMeta =
      error instanceof OAuthCallbackFailure
        ? error.auditMetadata
        : error instanceof AppError && error.code === "FORBIDDEN"
          ? { reason: "forbidden", httpStatus: error.status }
          : { reason: "exception" };

    await safeFailureAudit(
      actor,
      platformRaw === "tiktok" || platformRaw === "meta" ? platformRaw : null,
      auditWorkspaceId,
      stateKind,
      safeMessage,
      extraMeta,
      sensitive,
    );

    return { url: connectionsErrorUrl(safeMessage), clearCookie };
  }
}

async function safeFailureAudit(
  actor: SessionActor,
  platform: "meta" | "tiktok" | null,
  workspaceId: string | null,
  kind: string | null,
  summary: string,
  extra: Record<string, unknown>,
  sensitive: string[] = [],
): Promise<void> {
  try {
    const base = {
      platform,
      workspaceId,
      kind,
      ...extra,
    };
    const cleanMetadata = JSON.parse(redactSecretsInText(JSON.stringify(base), sensitive)) as Record<string, unknown>;
    await recordAudit(getDb(), actor, {
      action: "connection.oauth_failed",
      entityType: "connection",
      entityId: null,
      workspaceId: null, // keep FK-safe even if workspace was deleted mid-flow; workspace UUID is in metadata
      summary: limitText(sanitizeProviderText(summary, sensitive), 220),
      metadata: cleanMetadata,
    });
  } catch (auditErr) {
    logger.error("Failed to persist OAuth failure audit log", {
      error: auditErr instanceof Error ? auditErr.message : "unknown",
    });
  }
}

