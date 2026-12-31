/**
 * Pure legacy Laravel -> Next PostgreSQL table mappers and preflight validators.
 * Implements the exact field-mapping spec from migration-docs (D1–D13 landmines):
 * - users.password -> password_hash ($2y$ preserved); workspace_id / freelancer_profile_id linked AFTER parent rows.
 * - freelancer_profiles.name from users.name; avatar from users.avatar; packages/portfolio_items renamed.
 * - grants per-contract collapsed per documented formula (active contract + access_enabled only; OR permissions).
 * - notifications.read = (read_at IS NOT NULL); threads.participants JSON built from thread_participants.
 * - audit_logs subject_type/subject_id -> entity_type/entity_id (UUID guard + original in metadata.subjectId).
 * - campaigns.created_by role text vs creatives/calendar_items.created_by UUID; job_briefs.platforms null -> [].
 * - connections Crypt MAC-verified decrypt -> re-encrypt to Next AES-GCM (failed -> needs_reauth + NULL tokens).
 * - Laravel framework tables intentionally excluded and reported.
 */
import { createHash } from "node:crypto";
import { decryptLaravelPayload, encryptNextSecret, decryptNextSecret } from "./crypto.mjs";
import { LARAVEL_FRAMEWORK_TABLES } from "./source-reader.mjs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v) => typeof v === "string" && UUID_RE.test(v);

export function deterministicUuid(key) {
  const hex = createHash("sha256").update("rawijli-cutover-id:" + key).digest("hex").slice(0, 32).split("");
  hex[12] = "4"; // version 4 layout
  const variant = parseInt(hex[16], 16);
  hex[16] = ((variant & 0x3) | 0x8).toString(16); // RFC variant
  const h = hex.join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

function uid(entityTable, raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  if (isUuid(String(raw))) return String(raw).toLowerCase();
  return deterministicUuid(`${entityTable}:${String(raw)}`);
}

function raw(row, key, def = null) {
  if (!row || !Object.prototype.hasOwnProperty.call(row, key)) return def;
  const v = row[key];
  return v === undefined || v === null ? def : v;
}

function txt(v, def = null) {
  return v === null || v === undefined ? def : String(v);
}

function intVal(v, def = 0) {
  if (v === null || v === undefined || v === "") return def;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : def;
}

function boolVal(v, def = false) {
  if (v === null || v === undefined || v === "") return def;
  if (v === true || v === 1 || v === "1" || v === "true") return true;
  if (v === false || v === 0 || v === "0" || v === "false") return false;
  return def;
}

function jsonVal(v, def) {
  if (v === null || v === undefined || v === "") return def;
  if (Buffer.isBuffer(v)) v = v.toString("utf8");
  if (typeof v === "string") {
    try { return JSON.parse(v); } catch { return def; }
  }
  return typeof v === "object" ? v : def;
}

function arrVal(v, def = []) {
  const parsed = jsonVal(v, def);
  return Array.isArray(parsed) ? parsed : def;
}

function tsVal(v, fallbackIso = "2024-01-01T00:00:00.000Z") {
  if (v === null || v === undefined || v === "") return fallbackIso;
  if (v instanceof Date) return v.toISOString();
  const s = String(v).trim();
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d+))?$/.exec(s);
  if (m) {
    const ms = (m[3] || "0").padEnd(3, "0").slice(0, 3);
    return `${m[1]}T${m[2]}.${ms}Z`;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s}T00:00:00.000Z`;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? fallbackIso : d.toISOString();
}

function dateVal(v) {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}

/** Canonical /uploads/<rel> path normalization from legacy forms ('creatives/x.png', '/storage/x.png', 'storage/x.png'). */
export function normalizeMediaPath(val) {
  if (val === null || val === undefined || val === "") return { path: null, invalid: false };
  let s = String(val).trim().replace(/\\/g, "/");
  if (!s) return { path: null, invalid: false };
  if (/^https?:\/\//i.test(s)) return { path: s, invalid: false };
  if (s.startsWith("/uploads/")) s = s.slice("/uploads/".length);
  else if (s.startsWith("/storage/")) s = s.slice("/storage/".length);
  else if (s.startsWith("storage/")) s = s.slice("storage/".length);
  else s = s.replace(/^\/+/, "");
  const segs = s.split("/");
  if (!s || segs.some((seg) => !seg || seg === "." || seg === ".." || seg.includes("\0"))) {
    return { path: null, invalid: true };
  }
  return { path: `/uploads/${segs.join("/")}`, invalid: false, rel: segs.join("/") };
}

/** Relative storage path ('creatives/x.png') extracted from any supported path form (for media copy). */
export function mediaRelFromValue(val) {
  const r = normalizeMediaPath(val);
  return r.path && r.path.startsWith("/uploads/") ? r.rel : null;
}

function mediaOrNull(val, warnings, table, field, rowId) {
  const r = normalizeMediaPath(val);
  if (r.invalid) warnings.push({ type: "invalid_media_path_dropped", table, field, rowId });
  return r.path;
}

/** Topological insert order in Next PostgreSQL (users links updated after workspaces + profiles). */
export const TARGET_INSERT_ORDER = [
  "users",
  "workspaces",
  "freelancer_profiles",
  // users link UPDATE happens here inside transaction
  "subscriptions",
  "connections",
  "creatives",
  "job_briefs",
  "contracts",
  "milestones",
  "grants",
  "transactions",
  "disputes",
  "dispute_events",
  "proposals",
  "invitations",
  "campaigns",
  "ad_sets",
  "ads",
  "metric_points",
  "approvals",
  "calendar_items",
  "publishing_attempts",
  "chat_messages",
  "threads",
  "thread_participants",
  "direct_messages",
  "deliverables",
  "deliverable_versions",
  "deliverable_comments",
  "notifications",
  "reports",
  "audit_logs",
];

export function mapLegacyToNext({ sourceData, targetMeta, laravelAppKey = "", laravelCipher = "AES-256-CBC", tokenEncryptionKey }) {
  const src = sourceData.rowsByTable;
  const get = (t) => (Array.isArray(src[t]) ? src[t] : []);
  const errors = [];
  const warnings = [];
  const errorCounts = {};

  const addError = (type, detail) => {
    errorCounts[type] = (errorCounts[type] || 0) + 1;
    if (errors.length < 100) errors.push({ type, ...detail });
  };

  const nowIso = new Date().toISOString();
  const tMeta = (table) => targetMeta.tables[table];

  const pickEnum = (table, col, val, fallback) => {
    const c = tMeta(table)?.columns[col];
    const labels = c?.enumLabels;
    if (!labels || !labels.length) return val ?? fallback;
    const candidate = val === null || val === undefined || val === "" ? fallback : String(val);
    if (labels.includes(candidate)) return candidate;
    // Known legacy aliases (only applied when alias itself is valid target enum label)
    const aliases = {
      meta: "instagram",
    };
    {
      const alias = aliases[candidate];
      if (alias && labels.includes(alias)) return alias;
    }
    addError("enum_value_invalid", { table, column: col, value: candidate, allowed: labels });
    return fallback;
  };

  const usersSrc = get("users");
  const workspacesSrc = get("workspaces");
  const profilesSrc = get("freelancer_profiles");
  const contractsSrc = get("contracts");

  const userById = new Map();
  for (const u of usersSrc) userById.set(String(u.id), u);
  const workspaceById = new Map();
  for (const w of workspacesSrc) workspaceById.set(String(w.id), w);
  const contractById = new Map();
  for (const c of contractsSrc) contractById.set(String(c.id), c);

  // Case-insensitive duplicate email conflicts (never overwrite silently)
  const emailSeen = new Map();
  for (const u of usersSrc) {
    const em = String(raw(u, "email", "")).trim().toLowerCase();
    if (!em) { addError("user_email_missing", { id: u.id }); continue; }
    if (emailSeen.has(em)) addError("duplicate_email_case_insensitive", { email: em, firstId: emailSeen.get(em), secondId: u.id });
    else emailSeen.set(em, u.id);
  }

  // Primary owned workspace per owner ordered by created_at ascending
  const primaryWorkspaceByOwner = new Map();
  const sortedWs = [...workspacesSrc].sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")) || String(a.id).localeCompare(String(b.id)));
  for (const w of sortedWs) {
    const key = String(w.owner_id);
    if (!primaryWorkspaceByOwner.has(key)) primaryWorkspaceByOwner.set(key, w);
  }

  // 1. users (links deferred to NULL so FK cycle users->workspaces->users never violates)
  const usersRows = usersSrc.map((u) => {
    const plan = raw(u, "plan", null);
    const role = pickEnum("users", "role", raw(u, "role", "owner"), "owner");
    const defaultLimit = role === "freelancer" ? 50 : plan === "growth" ? 600 : plan === "scale" ? 2000 : 200;
    const pw = raw(u, "password", raw(u, "password_hash", null));
    return {
      id: uid("users", u.id),
      name: txt(raw(u, "name", "User"), "User"),
      email: String(raw(u, "email", "")).trim().toLowerCase(),
      password_hash: txt(pw, ""),
      role,
      avatar: mediaOrNull(raw(u, "avatar"), warnings, "users", "avatar", u.id),
      title: txt(raw(u, "title")),
      company: txt(raw(u, "company")),
      plan: plan ? pickEnum("users", "plan", plan, "starter") : null,
      status: pickEnum("users", "status", raw(u, "status", "active"), "active"),
      workspace_id: null,
      freelancer_profile_id: null,
      ai_credits_used: intVal(raw(u, "ai_credits_used", 0), 0),
      ai_credits_limit: intVal(raw(u, "ai_credits_limit", defaultLimit), defaultLimit),
      created_at: tsVal(raw(u, "created_at"), nowIso),
      updated_at: tsVal(raw(u, "updated_at"), nowIso),
    };
  });

  const userLinkUpdates = [];
  const linkedUserIds = new Set();
  for (const u of usersSrc) {
    const id = uid("users", u.id);
    if (linkedUserIds.has(id)) continue;
    linkedUserIds.add(id);
    const role = raw(u, "role", "owner");
    const wsId = role === "owner" && primaryWorkspaceByOwner.get(String(u.id)) ? mapIdNullable("workspaces", primaryWorkspaceByOwner.get(String(u.id)).id) : null;
    const profile = role === "freelancer" ? profilesSrc.find((p) => String(p.user_id) === String(u.id)) : null;
    userLinkUpdates.push({
      id,
      workspace_id: wsId,
      freelancer_profile_id: profile ? uid("freelancer_profiles", profile.id) : null,
    });
  }

  // 2. workspaces
  const workspacesRows = workspacesSrc.map((w) => ({
    id: uid("workspaces", w.id),
    name: txt(raw(w, "name", "Workspace"), "Workspace"),
    owner_id: uid("users", w.owner_id),
    industry: txt(raw(w, "industry", "Other")),
    timezone: txt(raw(w, "timezone", "UTC")),
    currency: txt(raw(w, "currency", "USD")),
    created_at: tsVal(raw(w, "created_at"), nowIso),
    updated_at: tsVal(raw(w, "updated_at"), nowIso),
  }));

  // 3. freelancer_profiles — name from users.name, avatar from users.avatar
  const freelancerProfilesRows = profilesSrc.map((fp) => {
    const u = userById.get(String(fp.user_id));
    return {
      id: uid("freelancer_profiles", fp.id),
      user_id: uid("users", fp.user_id),
      name: txt(u?.name || raw(fp, "name") || "Freelancer"),
      avatar: mediaOrNull(u?.avatar ?? raw(fp, "avatar", null), warnings, "freelancer_profiles", "avatar", fp.id),
      headline: txt(raw(fp, "headline")),
      bio: txt(raw(fp, "bio")),
      skills: arrVal(raw(fp, "skills"), []),
      platforms: arrVal(raw(fp, "platforms"), []),
      hourly_rate: txt(raw(fp, "hourly_rate", "0"), "0"),
      rating: txt(raw(fp, "rating", "0"), "0"),
      reviews: intVal(raw(fp, "reviews", 0)),
      completed_jobs: intVal(raw(fp, "completed_jobs", 0)),
      location: txt(raw(fp, "location")),
      availability: txt(raw(fp, "availability")),
      verified: boolVal(raw(fp, "verified", false)),
      public_visible: boolVal(raw(fp, "public_visible", true), true),
      vetting: pickEnum("freelancer_profiles", "vetting", raw(fp, "vetting", "pending"), "pending"),
      vetting_reason: txt(raw(fp, "vetting_reason")),
      badges: arrVal(raw(fp, "badges"), []),
      created_at: tsVal(raw(fp, "created_at"), nowIso),
      updated_at: tsVal(raw(fp, "updated_at"), nowIso),
    };
  });

  // Renamed tables: packages -> freelancer_packages, portfolio_items -> freelancer_portfolio_items
  const freelancerPackagesRows = get("packages").concat(get("freelancer_packages")).map((p) => ({
    id: uid("freelancer_packages", p.id),
    freelancer_profile_id: uid("freelancer_profiles", p.freelancer_profile_id),
    name: txt(raw(p, "name", "Package")),
    price: txt(raw(p, "price", "0"), "0"),
    detail: txt(raw(p, "detail")),
    created_at: tsVal(raw(p, "created_at"), nowIso),
    updated_at: tsVal(raw(p, "updated_at"), nowIso),
  }));

  const freelancerPortfolioItemsRows = get("portfolio_items").concat(get("freelancer_portfolio_items")).map((p) => ({
    id: uid("freelancer_portfolio_items", p.id),
    freelancer_profile_id: uid("freelancer_profiles", p.freelancer_profile_id),
    title: txt(raw(p, "title", "Item")),
    kind: txt(raw(p, "kind", "image"), "image"),
    hue: intVal(raw(p, "hue", 260), 260),
    caption: txt(raw(p, "caption")),
    path: mediaOrNull(raw(p, "path"), warnings, "freelancer_portfolio_items", "path", p.id),
    sort_order: intVal(raw(p, "sort_order", 0), 0),
    created_at: tsVal(raw(p, "created_at"), nowIso),
    updated_at: tsVal(raw(p, "updated_at"), nowIso),
  }));

  // 4. connections — Laravel Crypt decrypt -> Next AES-GCM re-encrypt (failed -> needs_reauth + NULL tokens)
  let tokensReencrypted = 0;
  let tokenRoundTripsVerified = 0;
  const tokensReauthRequired = [];
  const connectionsRows = get("connections").map((c) => {
    const accessRaw = raw(c, "access_token", raw(c, "access_token_encrypted", null));
    const refreshRaw = raw(c, "refresh_token", raw(c, "refresh_token_encrypted", null));
    const driver = pickEnum("connections", "driver", raw(c, "driver", "sandbox"), "sandbox");
    let status = pickEnum("connections", "status", raw(c, "status", "connected"), "connected");
    let accessEnc = null;
    let refreshEnc = null;

    if (accessRaw || refreshRaw) {
      if (!laravelAppKey) {
        status = "needs_reauth";
        tokensReauthRequired.push({ connectionId: String(c.id), driver, reason: "LARAVEL_APP_KEY_not_provided" });
      } else {
        try {
          if (accessRaw) {
            const plainAccess = decryptLaravelPayload(accessRaw, laravelAppKey, laravelCipher);
            accessEnc = encryptNextSecret(plainAccess, tokenEncryptionKey);
            if (decryptNextSecret(accessEnc, tokenEncryptionKey) !== plainAccess) throw new Error("Next token round-trip check failed");
            tokensReencrypted += 1;
          }
          if (refreshRaw) {
            const plainRefresh = decryptLaravelPayload(refreshRaw, laravelAppKey, laravelCipher);
            refreshEnc = encryptNextSecret(plainRefresh, tokenEncryptionKey);
            if (decryptNextSecret(refreshEnc, tokenEncryptionKey) !== plainRefresh) throw new Error("Next token round-trip check failed");
            tokensReencrypted += 1;
          }
          if (accessRaw) tokenRoundTripsVerified += 1;
        } catch (err) {
          // NEVER store undecryptable strings or plaintext pretending valid tokens
          accessEnc = null;
          refreshEnc = null;
          status = "needs_reauth";
          tokensReauthRequired.push({
            connectionId: String(c.id),
            driver,
            reason: err instanceof Error && /MAC/.test(err.message) ? "laravel_mac_verification_failed" : "laravel_decrypt_failed",
          });
        }
      }
    }

    const meta = jsonVal(raw(c, "metadata", null), {}) || {};
    const mergedMeta = { ...(typeof meta === "object" && !Array.isArray(meta) ? meta : {}), migratedFromLaravel: true };

    return {
      id: uid("connections", c.id),
      workspace_id: uid("workspaces", c.workspace_id),
      platform: pickEnum("connections", "platform", raw(c, "platform", "meta"), "meta"),
      kind: pickEnum("connections", "kind", raw(c, "kind", "ad_account"), "ad_account"),
      name: txt(raw(c, "name", "Connection")),
      external_id: txt(raw(c, "external_id", ""), ""),
      status,
      driver,
      access_token_encrypted: accessEnc,
      refresh_token_encrypted: refreshEnc,
      token_expires_at: raw(c, "token_expires_at") ? tsVal(raw(c, "token_expires_at")) : null,
      last_sync_at: raw(c, "last_sync_at") ? tsVal(raw(c, "last_sync_at")) : null,
      last_error: txt(raw(c, "error", raw(c, "last_error", null))),
      spend_30d: txt(raw(c, "spend_30d", "0"), "0"),
      scopes: jsonVal(raw(c, "scopes"), null),
      metadata: mergedMeta,
      sync_history: jsonVal(raw(c, "sync_history"), []) || [],
      created_at: tsVal(raw(c, "created_at"), nowIso),
      updated_at: tsVal(raw(c, "updated_at"), nowIso),
    };
  });

  // 5. grants collapse (per-workspace Next model from per-contract legacy model)
  const PERMISSION_KEYS = ["view_analytics", "draft_campaigns", "adjust_budgets", "schedule_posts", "upload_creatives"];
  const grantGroups = new Map();
  for (const g of get("grants")) {
    const wsId = uid("workspaces", g.workspace_id);
    const flId = uid("freelancer_profiles", g.freelancer_id);
    if (!wsId || !flId) { addError("grant_missing_refs", { id: g.id }); continue; }
    const key = `${wsId}|${flId}`;
    if (!grantGroups.has(key)) grantGroups.set(key, { wsId, flId, items: [] });
    grantGroups.get(key).items.push(g);
  }
  const grantsRows = [];
  const grantMergeReport = [];
  for (const group of grantGroups.values()) {
    const activeEnabled = group.items.filter((g) => {
      const enabled = boolVal(raw(g, "access_enabled", true), true);
      const cid = raw(g, "contract_id", null);
      const contract = cid !== null ? contractById.get(String(cid)) : null;
      const cStatus = contract ? String(raw(contract, "status", "")) : (cid === null ? "active" : "");
      return enabled && cStatus === "active";
    });
    const mergedPerms = {};
    for (const k of PERMISSION_KEYS) {
      mergedPerms[k] = activeEnabled.some((g) => {
        const p = jsonVal(raw(g, "permissions", null), {}) || {};
        return p[k] === true || p[k] === 1;
      });
    }
    const accessEnabled = activeEnabled.length > 0;
    const times = group.items.map((g) => tsVal(raw(g, "created_at"), nowIso));
    const updTimes = group.items.map((g) => tsVal(raw(g, "updated_at"), nowIso));
    grantsRows.push({
      id: deterministicUuid(`grants:${group.wsId}:${group.flId}`),
      workspace_id: group.wsId,
      freelancer_id: group.flId,
      access_enabled: accessEnabled,
      permissions: mergedPerms,
      created_at: times.sort()[0] || nowIso,
      updated_at: updTimes.sort().reverse()[0] || nowIso,
    });
    if (group.items.length > 1 || !accessEnabled) {
      grantMergeReport.push({
        workspaceId: group.wsId,
        freelancerId: group.flId,
        sourceGrantCount: group.items.length,
        activeEnabledGrantCount: activeEnabled.length,
        accessEnabled,
        permissions: mergedPerms,
      });
    }
  }

  // 6. notifications: read = (read_at IS NOT NULL) — critical NOT NULL boolean landmine
  const notificationsRows = get("notifications").map((n) => ({
    id: uid("notifications", n.id),
    user_id: uid("users", n.user_id),
    title: txt(raw(n, "title", "Notification")),
    body: txt(raw(n, "body")),
    href: txt(raw(n, "href")),
    read: raw(n, "read_at", null) !== null,
    read_at: raw(n, "read_at") ? tsVal(raw(n, "read_at")) : null,
    created_at: tsVal(raw(n, "created_at"), nowIso),
  }));

  // 7. threads + thread_participants + direct_messages
  const participantsByThread = new Map();
  for (const tp of get("thread_participants")) {
    const tid = uid("threads", tp.thread_id);
    const uidVal = uid("users", tp.user_id);
    if (!tid || !uidVal) continue;
    if (!participantsByThread.has(tid)) participantsByThread.set(tid, new Map());
    const m = participantsByThread.get(tid);
    if (!m.has(uidVal)) m.set(uidVal, tsVal(raw(tp, "last_read_at", null), null) && raw(tp, "last_read_at") ? tsVal(raw(tp, "last_read_at")) : null);
  }
  const threadsRows = get("threads").map((t) => {
    const tid = uid("threads", t.id);
    const partIds = Array.from((participantsByThread.get(tid) || new Map()).keys());
    return {
      id: tid,
      workspace_id: raw(t, "workspace_id") ? uid("workspaces", t.workspace_id) : null,
      job_id: raw(t, "job_id") ? uid("job_briefs", t.job_id) : null,
      contract_id: raw(t, "contract_id") ? uid("contracts", t.contract_id) : null,
      participants: partIds, // serialized as JSONB array via ::jsonb at insert time
      last_message: txt(raw(t, "last_message")),
      updated_at: tsVal(raw(t, "updated_at"), nowIso),
      created_at: tsVal(raw(t, "created_at"), nowIso),
    };
  });
  const threadParticipantsRows = [];
  for (const [tid, m] of participantsByThread.entries()) {
    for (const [userId, lastReadAt] of m.entries()) {
      threadParticipantsRows.push({
        id: deterministicUuid(`thread_participants:${tid}:${userId}`),
        thread_id: tid,
        user_id: userId,
        last_read_at: lastReadAt,
      });
    }
  }
  const directMessagesRows = get("direct_messages").map((m) => ({
    id: uid("direct_messages", m.id),
    thread_id: uid("threads", m.thread_id),
    from_id: uid("users", raw(m, "from_id", raw(m, "sender_id", null))),
    body: txt(raw(m, "body", ""), ""),
    attachment_path: mediaOrNull(raw(m, "attachment_path", raw(m, "file_path", null)), warnings, "direct_messages", "attachment_path", m.id),
    read_at: raw(m, "read_at") ? tsVal(raw(m, "read_at")) : null,
    created_at: tsVal(raw(m, "created_at"), nowIso),
  }));

  // 8. audit_logs: subject_* -> entity_*, UUID guard, before/after/ip in metadata, actor_role from users
  const auditLogsRows = get("audit_logs").map((a) => {
    const subjId = raw(a, "subject_id", raw(a, "entity_id", null));
    const subjIdStr = subjId !== null ? String(subjId) : null;
    const validUuid = isUuid(subjIdStr);
    const actorUuid = raw(a, "actor_id", null) ? uid("users", a.actor_id) : null;
    const actorUser = a.actor_id !== undefined && a.actor_id !== null ? userById.get(String(a.actor_id)) : null;
    const meta = {
      before: jsonVal(raw(a, "before", raw(a, "before_payload", null)), null),
      after: jsonVal(raw(a, "after", raw(a, "after_payload", null)), null),
      ipAddress: txt(raw(a, "ip_address")),
      migratedFromLaravel: true,
    };
    if (subjIdStr !== null && !validUuid) meta.subjectId = subjIdStr;
    return {
      id: isUuid(a.id) ? String(a.id).toLowerCase() : deterministicUuid("audit_logs:" + a.id),
      actor_id: actorUuid,
      actor_role: actorUser ? String(actorUser.role || "user") : actorUuid ? "user" : "system",
      action: txt(raw(a, "action", "migrated.event"), "migrated.event"),
      entity_type: txt(raw(a, "subject_type", raw(a, "entity_type", "unknown")), "unknown"),
      entity_id: validUuid ? String(subjIdStr).toLowerCase() : null,
      workspace_id: raw(a, "workspace_id") ? uid("workspaces", a.workspace_id) : null,
      summary: txt(raw(a, "summary", raw(a, "action"))),
      metadata: meta,
      created_at: tsVal(raw(a, "created_at"), nowIso),
    };
  });

  // 9. Other domain tables (creator column landmines handled per table)
  const subscriptionsRows = get("subscriptions").map((s) => ({
    id: s.id ? uid("subscriptions", s.id) : deterministicUuid("subscriptions:" + s.workspace_id),
    workspace_id: uid("workspaces", s.workspace_id),
    plan: pickEnum("subscriptions", "plan", raw(s, "plan", "starter"), "starter"),
    status: txt(raw(s, "status", "trialing")),
    amount: txt(raw(s, "amount", s.plan === "scale" ? "399.00" : s.plan === "growth" ? "149.00" : "49.00"), "0"),
    current_period_ends_at: raw(s, "current_period_ends_at") ? tsVal(raw(s, "current_period_ends_at")) : null,
    created_at: tsVal(raw(s, "created_at"), nowIso),
    updated_at: tsVal(raw(s, "updated_at"), nowIso),
  }));

  const jobBriefsRows = get("job_briefs").map((j) => ({
    id: uid("job_briefs", j.id),
    workspace_id: uid("workspaces", j.workspace_id),
    owner_id: uid("users", j.owner_id),
    title: txt(raw(j, "title", "Job brief")),
    description: txt(raw(j, "description", ""), ""),
    skills: arrVal(raw(j, "skills"), []),
    platforms: arrVal(raw(j, "platforms"), []), // COALESCE(platforms, []) — landmine
    attachments: jsonVal(raw(j, "attachments"), null),
    budget: txt(raw(j, "budget", "0"), "0"),
    duration_days: raw(j, "duration_days") !== null ? intVal(raw(j, "duration_days")) : null,
    status: pickEnum("job_briefs", "status", raw(j, "status", "open"), "open"),
    ai_generated: boolVal(raw(j, "ai_generated", false), false),
    created_at: tsVal(raw(j, "created_at"), nowIso),
    updated_at: tsVal(raw(j, "updated_at"), nowIso),
  }));

  const contractsRows = contractsSrc.map((c) => ({
    id: uid("contracts", c.id),
    workspace_id: uid("workspaces", c.workspace_id),
    freelancer_id: uid("freelancer_profiles", c.freelancer_id),
    job_id: raw(c, "job_id") ? uid("job_briefs", c.job_id) : null,
    title: txt(raw(c, "title", "Contract")),
    amount: txt(raw(c, "amount", "0"), "0"),
    terms: txt(raw(c, "terms")),
    status: pickEnum("contracts", "status", raw(c, "status", "active"), "active"),
    started_at: tsVal(raw(c, "started_at", raw(c, "created_at")), nowIso),
    created_at: tsVal(raw(c, "created_at"), nowIso),
    updated_at: tsVal(raw(c, "updated_at"), nowIso),
  }));

  const milestonesRows = get("milestones").map((m) => {
    const status = pickEnum("milestones", "status", raw(m, "status", "pending"), "pending");
    return {
      id: uid("milestones", m.id),
      contract_id: uid("contracts", m.contract_id),
      title: txt(raw(m, "title", "Milestone")),
      amount: txt(raw(m, "amount", "0"), "0"),
      status,
      due_date: dateVal(raw(m, "due_date")),
      done: status === "paid" ? true : boolVal(raw(m, "done", false), false),
      created_at: tsVal(raw(m, "created_at"), nowIso),
      updated_at: tsVal(raw(m, "updated_at"), nowIso),
    };
  });

  const transactionsRows = get("transactions").map((t) => {
    const metaObj = jsonVal(raw(t, "metadata"), null);
    return {
      id: uid("transactions", t.id),
      contract_id: raw(t, "contract_id") ? uid("contracts", t.contract_id) : null,
      workspace_id: raw(t, "workspace_id") ? uid("workspaces", t.workspace_id) : (raw(t, "contract_id") && contractById.get(String(t.contract_id)) ? uid("workspaces", contractById.get(String(t.contract_id)).workspace_id) : null),
      type: txt(raw(t, "type", "other"), "other"), // Next text — preserve legacy values
      status: txt(raw(t, "status", "pending"), "pending"), // preserve historical 'paid' fees verbatim (C12)
      amount: txt(raw(t, "amount", "0"), "0"),
      currency: txt(raw(t, "currency", "USD"), "USD"),
      provider_reference: txt(raw(t, "provider_reference")), // nullable in Next (landmine D12)
      metadata: { ...(metaObj && typeof metaObj === "object" && !Array.isArray(metaObj) ? metaObj : {}), migratedFromLaravel: true },
      created_at: tsVal(raw(t, "created_at"), nowIso),
    };
  });

  const disputesRows = get("disputes").map((d) => ({
    id: uid("disputes", d.id),
    contract_id: uid("contracts", d.contract_id),
    opened_by: raw(d, "opened_by") ? uid("users", d.opened_by) : uid("users", userById.get(String(raw(d, "opened_by_id", "")))?.id ?? null),
    reason: txt(raw(d, "reason", ""), ""),
    resolution: txt(raw(d, "resolution")),
    status: pickEnum("disputes", "status", raw(d, "status", "open"), "open"),
    created_at: tsVal(raw(d, "created_at"), nowIso),
    updated_at: tsVal(raw(d, "updated_at"), nowIso),
  }));

  const disputeEventsRows = get("dispute_events").map((d) => ({
    id: d.id && isUuid(d.id) ? String(d.id).toLowerCase() : deterministicUuid("dispute_events:" + (d.id ?? `${d.dispute_id}:${d.created_at}:${d.status}`)),
    dispute_id: uid("disputes", d.dispute_id),
    actor_id: raw(d, "actor_id") ? uid("users", d.actor_id) : null,
    status: txt(raw(d, "status", "open")),
    comment: txt(raw(d, "comment")),
    created_at: tsVal(raw(d, "created_at"), nowIso),
  }));

  const proposalsRows = get("proposals").map((p) => ({
    id: uid("proposals", p.id),
    job_id: uid("job_briefs", p.job_id),
    freelancer_id: uid("freelancer_profiles", p.freelancer_id),
    cover: txt(raw(p, "cover", ""), ""),
    bid: txt(raw(p, "bid", "0"), "0"),
    days: intVal(raw(p, "days", 14), 14),
    status: txt(raw(p, "status", "sent"), "sent"),
    attachments: jsonVal(raw(p, "attachments"), null),
    created_at: tsVal(raw(p, "created_at"), nowIso),
    updated_at: tsVal(raw(p, "updated_at"), nowIso),
  }));

  const invitationsRows = get("invitations").map((i) => ({
    id: uid("invitations", i.id),
    freelancer_id: uid("freelancer_profiles", i.freelancer_id),
    workspace_id: uid("workspaces", i.workspace_id),
    job_id: raw(i, "job_id") ? uid("job_briefs", i.job_id) : null,
    reason: txt(raw(i, "reason")),
    status: txt(raw(i, "status", "open")),
    created_at: tsVal(raw(i, "created_at"), nowIso),
    updated_at: tsVal(raw(i, "updated_at"), nowIso),
  }));

  const campaignsRows = get("campaigns").map((c) => ({
    id: uid("campaigns", c.id),
    workspace_id: uid("workspaces", c.workspace_id),
    connection_id: raw(c, "connection_id") ? uid("connections", c.connection_id) : null,
    platform: pickEnum("campaigns", "platform", raw(c, "platform", "meta"), "meta"),
    name: txt(raw(c, "name", "Campaign")),
    objective: txt(raw(c, "objective", "Conversions")),
    status: pickEnum("campaigns", "status", raw(c, "status", "draft"), "draft"),
    daily_budget: txt(raw(c, "daily_budget", "0"), "0"),
    lifetime_budget: raw(c, "lifetime_budget") !== null ? txt(raw(c, "lifetime_budget")) : null,
    starts_at: dateVal(raw(c, "starts_at")),
    ends_at: dateVal(raw(c, "ends_at")),
    spend: txt(raw(c, "spend", "0"), "0"),
    revenue: txt(raw(c, "revenue", "0"), "0"),
    impressions: intVal(raw(c, "impressions", 0), 0),
    clicks: intVal(raw(c, "clicks", 0), 0),
    conversions: intVal(raw(c, "conversions", 0), 0),
    ctr: txt(raw(c, "ctr", "0"), "0"),
    cpc: txt(raw(c, "cpc", "0"), "0"),
    roas: txt(raw(c, "roas", "0"), "0"),
    created_by: txt(raw(c, "created_by_role", isUuid(c.created_by) ? "owner" : (raw(c, "created_by", "owner") || "owner")), "owner"), // role text
    created_by_id: raw(c, "created_by_id") ? uid("users", c.created_by_id) : (isUuid(c.created_by) ? String(c.created_by) : null),
    created_at: tsVal(raw(c, "created_at"), nowIso),
    updated_at: tsVal(raw(c, "updated_at"), nowIso),
  }));

  const adSetsRows = get("ad_sets").map((a) => ({
    id: uid("ad_sets", a.id),
    campaign_id: uid("campaigns", a.campaign_id),
    name: txt(raw(a, "name", "Ad set")),
    targeting: txt(raw(a, "targeting")),
    daily_budget: txt(raw(a, "daily_budget", "0"), "0"),
    status: pickEnum("ad_sets", "status", raw(a, "status", "active"), "active"),
    spend: txt(raw(a, "spend", "0"), "0"),
    revenue: txt(raw(a, "revenue", "0"), "0"),
    impressions: intVal(raw(a, "impressions", 0), 0),
    clicks: intVal(raw(a, "clicks", 0), 0),
    conversions: intVal(raw(a, "conversions", 0), 0),
    roas: txt(raw(a, "roas", "0"), "0"),
    created_at: tsVal(raw(a, "created_at"), nowIso),
    updated_at: tsVal(raw(a, "updated_at"), nowIso),
  }));

  const creativesRows = get("creatives").map((c) => {
    const ws = workspaceById.get(String(c.workspace_id));
    const creatorRaw = raw(c, "created_by_id", isUuid(c.created_by) ? c.created_by : ws?.owner_id);
    return {
      id: uid("creatives", c.id),
      workspace_id: uid("workspaces", c.workspace_id),
      title: txt(raw(c, "title", "Creative")),
      caption: txt(raw(c, "caption")),
      headline: txt(raw(c, "headline")),
      hue: intVal(raw(c, "hue", 258), 258),
      platform: pickEnum("creatives", "platform", raw(c, "platform", "instagram"), "instagram"),
      kind: txt(raw(c, "kind", raw(c, "path") ? "upload" : "generated"), "generated"),
      path: mediaOrNull(raw(c, "path"), warnings, "creatives", "path", c.id),
      aspect_ratio: txt(raw(c, "aspect_ratio"), "4:5") || "4:5",
      processing_status: txt(raw(c, "processing_status"), "ready") || "ready",
      mime_type: txt(raw(c, "mime_type")),
      original_name: txt(raw(c, "original_name")),
      size_bytes: raw(c, "size_bytes") !== null ? intVal(raw(c, "size_bytes")) : null,
      created_by: creatorRaw ? uid("users", creatorRaw) : null, // UUID FK
      created_at: tsVal(raw(c, "created_at"), nowIso),
      updated_at: tsVal(raw(c, "updated_at"), nowIso),
    };
  });

  const adsRows = get("ads").map((a) => ({
    id: uid("ads", a.id),
    ad_set_id: uid("ad_sets", a.ad_set_id),
    creative_id: raw(a, "creative_id") ? uid("creatives", a.creative_id) : null,
    name: txt(raw(a, "name", "Ad")),
    format: txt(raw(a, "format", "image"), "image"),
    headline: txt(raw(a, "headline")),
    primary_text: txt(raw(a, "primary_text")),
    destination_url: txt(raw(a, "destination_url")),
    spend: txt(raw(a, "spend", "0"), "0"),
    revenue: txt(raw(a, "revenue", "0"), "0"),
    impressions: intVal(raw(a, "impressions", 0), 0),
    clicks: intVal(raw(a, "clicks", 0), 0),
    conversions: intVal(raw(a, "conversions", 0), 0),
    ctr: txt(raw(a, "ctr", "0"), "0"),
    roas: txt(raw(a, "roas", "0"), "0"),
    status: pickEnum("ads", "status", raw(a, "status", "active"), "active"),
    created_at: tsVal(raw(a, "created_at"), nowIso),
    updated_at: tsVal(raw(a, "updated_at"), nowIso),
  }));

  const metricPointsRows = get("metric_points").map((m) => ({
    id: m.id ? uid("metric_points", m.id) : deterministicUuid(`metric_points:${m.workspace_id}:${m.campaign_id}:${dateVal(m.date)}`),
    workspace_id: uid("workspaces", m.workspace_id),
    campaign_id: raw(m, "campaign_id") ? uid("campaigns", m.campaign_id) : null, // preserve per-campaign grain from legacy
    date: dateVal(raw(m, "date")),
    spend: txt(raw(m, "spend", "0"), "0"),
    revenue: txt(raw(m, "revenue", "0"), "0"),
    impressions: intVal(raw(m, "impressions", 0), 0),
    clicks: intVal(raw(m, "clicks", 0), 0),
    conversions: intVal(raw(m, "conversions", 0), 0),
    created_at: tsVal(raw(m, "created_at"), nowIso),
    updated_at: tsVal(raw(m, "updated_at"), nowIso),
  }));

  const approvalsRows = get("approvals").map((a) => {
    const p = jsonVal(raw(a, "payload", null), null);
    return {
      id: uid("approvals", a.id),
      workspace_id: uid("workspaces", a.workspace_id),
      freelancer_id: raw(a, "freelancer_id") ? uid("freelancer_profiles", a.freelancer_id) : null,
      created_by_id: raw(a, "created_by_id") ? uid("users", a.created_by_id) : null,
      decided_by_id: raw(a, "decided_by_id") ? uid("users", a.decided_by_id) : null,
      decided_at: raw(a, "decided_at") ? tsVal(raw(a, "decided_at")) : null,
      type: pickEnum("approvals", "type", raw(a, "type", "budget_change"), "budget_change"),
      title: txt(raw(a, "title", "Approval")),
      summary: txt(raw(a, "summary")),
      before_payload: jsonVal(raw(a, "before_payload", raw(a, "before")), null),
      after_payload: jsonVal(raw(a, "after_payload", raw(a, "after")), null),
      payload: p,
      status: pickEnum("approvals", "status", raw(a, "status", "pending"), "pending"),
      created_at: tsVal(raw(a, "created_at"), nowIso),
      updated_at: tsVal(raw(a, "updated_at"), nowIso),
    };
  });

  const calendarItemsRows = get("calendar_items").map((c) => {
    const ws = workspaceById.get(String(c.workspace_id));
    const creatorRaw = raw(c, "created_by_id", isUuid(c.created_by) ? c.created_by : ws?.owner_id);
    const timeRaw = txt(raw(c, "time", "10:00"), "10:00");
    return {
      id: uid("calendar_items", c.id),
      workspace_id: uid("workspaces", c.workspace_id),
      creative_id: raw(c, "creative_id") ? uid("creatives", c.creative_id) : null,
      date: dateVal(raw(c, "date")),
      time: timeRaw.slice(0, 5), // MySQL TIME 'HH:mm:ss' -> 'HH:mm'
      timezone: txt(raw(c, "timezone", ws?.timezone || "UTC")),
      channel: pickEnum("calendar_items", "channel", raw(c, "channel", "instagram"), "instagram"),
      kind: pickEnum("calendar_items", "kind", raw(c, "kind", "organic"), "organic"),
      title: txt(raw(c, "title", "Calendar item")),
      caption: txt(raw(c, "caption")),
      status: pickEnum("calendar_items", "status", raw(c, "status", "draft"), "draft"),
      published_at: raw(c, "published_at") ? tsVal(raw(c, "published_at")) : null,
      last_error: txt(raw(c, "last_error", null)),
      created_by: creatorRaw ? uid("users", creatorRaw) : null, // UUID FK (NOT role string!)
      created_at: tsVal(raw(c, "created_at"), nowIso),
      updated_at: tsVal(raw(c, "updated_at"), nowIso),
    };
  });

  const publishingAttemptsRows = get("publishing_attempts").map((p) => ({
    id: p.id ? uid("publishing_attempts", p.id) : deterministicUuid("publishing_attempts:" + p.idempotency_key),
    calendar_item_id: uid("calendar_items", p.calendar_item_id),
    idempotency_key: txt(raw(p, "idempotency_key", ""), ""),
    status: txt(raw(p, "status", "failed"), "failed"),
    error: txt(raw(p, "error")),
    created_at: tsVal(raw(p, "created_at"), nowIso),
    updated_at: tsVal(raw(p, "updated_at"), nowIso),
  }));

  const chatMessagesRows = get("chat_messages").concat(get("chats")).map((m) => ({
    id: m.id ? uid("chat_messages", m.id) : deterministicUuid(`chat_messages:${m.workspace_id}:${m.created_at}:${m.role}`),
    workspace_id: uid("workspaces", m.workspace_id),
    user_id: raw(m, "user_id") ? uid("users", m.user_id) : null,
    role: txt(raw(m, "role", "user"), "user"),
    content: txt(raw(m, "content", ""), ""),
    cards: jsonVal(raw(m, "cards"), null),
    created_at: tsVal(raw(m, "created_at"), nowIso),
  }));

  const deliverablesRows = get("deliverables").map((d) => ({
    id: uid("deliverables", d.id),
    contract_id: uid("contracts", d.contract_id),
    workspace_id: uid("workspaces", d.workspace_id),
    freelancer_id: uid("freelancer_profiles", d.freelancer_id),
    title: txt(raw(d, "title", "Deliverable")),
    notes: txt(raw(d, "notes")),
    status: pickEnum("deliverables", "status", raw(d, "status", "submitted"), "submitted"),
    submitted_at: raw(d, "submitted_at") ? tsVal(raw(d, "submitted_at")) : nowIso,
    current_version: intVal(raw(d, "current_version", 1), 1),
    created_at: tsVal(raw(d, "created_at"), nowIso),
    updated_at: tsVal(raw(d, "updated_at"), nowIso),
  }));

  const deliverableVersionsRows = get("deliverable_versions").map((v) => ({
    id: v.id ? uid("deliverable_versions", v.id) : deterministicUuid(`deliverable_versions:${v.deliverable_id}:${v.version}`),
    deliverable_id: uid("deliverables", v.deliverable_id),
    version: intVal(raw(v, "version", 1), 1),
    notes: txt(raw(v, "notes")),
    file_path: mediaOrNull(raw(v, "file_path"), warnings, "deliverable_versions", "file_path", v.id),
    link: txt(raw(v, "link")),
    created_at: tsVal(raw(v, "created_at"), nowIso),
  }));

  const deliverableCommentsRows = get("deliverable_comments").map((c) => ({
    id: c.id ? uid("deliverable_comments", c.id) : deterministicUuid(`deliverable_comments:${c.deliverable_id}:${c.created_at}:${c.user_id}`),
    deliverable_id: uid("deliverables", c.deliverable_id),
    user_id: uid("users", c.user_id),
    body: txt(raw(c, "body", ""), ""),
    created_at: tsVal(raw(c, "created_at"), nowIso),
  }));

  const reportsRows = get("reports").map((r) => ({
    id: uid("reports", r.id),
    workspace_id: uid("workspaces", r.workspace_id),
    user_id: uid("users", r.user_id),
    date_from: dateVal(raw(r, "date_from")),
    date_to: dateVal(raw(r, "date_to")),
    status: pickEnum("reports", "status", raw(r, "status", "ready"), "ready"),
    path: txt(raw(r, "path")),
    payload: jsonVal(raw(r, "payload"), null),
    created_at: tsVal(raw(r, "created_at"), nowIso),
    updated_at: tsVal(raw(r, "updated_at"), nowIso),
  }));

  const rawMappedTables = {
    users: usersRows,
    workspaces: workspacesRows,
    freelancer_profiles: freelancerProfilesRows,
    subscriptions: subscriptionsRows,
    connections: connectionsRows,
    creatives: creativesRows,
    job_briefs: jobBriefsRows,
    contracts: contractsRows,
    milestones: milestonesRows,
    grants: grantsRows,
    transactions: transactionsRows,
    disputes: disputesRows,
    dispute_events: disputeEventsRows,
    proposals: proposalsRows,
    invitations: invitationsRows,
    campaigns: campaignsRows,
    ad_sets: adSetsRows,
    ads: adsRows,
    metric_points: metricPointsRows,
    approvals: approvalsRows,
    calendar_items: calendarItemsRows,
    publishing_attempts: publishingAttemptsRows,
    chat_messages: chatMessagesRows,
    threads: threadsRows,
    thread_participants: threadParticipantsRows,
    direct_messages: directMessagesRows,
    deliverables: deliverablesRows,
    deliverable_versions: deliverableVersionsRows,
    deliverable_comments: deliverableCommentsRows,
    notifications: notificationsRows,
    reports: reportsRows,
    audit_logs: auditLogsRows,
  };
  // Insert packages/portfolio into freelancer_packages / freelancer_portfolio_items too (rename sources)
  rawMappedTables.freelancer_packages = freelancerPackagesRows;
  rawMappedTables.freelancer_portfolio_items = freelancerPortfolioItemsRows;

  // Insert in dependency order — place freelancer_packages & freelancer_portfolio_items right after freelancer_profiles
  const orderedTables = [];
  for (const t of ["users", "workspaces", "freelancer_profiles", "freelancer_packages", "freelancer_portfolio_items", ...TARGET_INSERT_ORDER.filter((x) => !["users", "workspaces", "freelancer_profiles"].includes(x))]) {
    if (!orderedTables.includes(t)) orderedTables.push(t);
  }

  // Filter to real target columns + run NOT NULL / enum / numeric precision / unique constraints preflight
  const tables = {};
  const missingOptionalSourceNotes = [];
  for (const t of orderedTables) {
    const meta = tMeta(t);
    const rows = rawMappedTables[t] || [];
    if (!meta) {
      if (rows.length > 0) addError("target_table_missing", { table: t, rowCount: rows.length });
      continue;
    }
    const outRows = [];
    for (const r of rows) {
      const clean = {};
      for (const col of meta.columnOrder) {
        if (Object.prototype.hasOwnProperty.call(r, col)) clean[col] = r[col];
      }
      outRows.push(clean);
    }

    // Preflight checks against target metadata
    for (const [col, info] of Object.entries(meta.columns)) {
      if (!meta.columnOrder.includes(col)) continue;
      const included = outRows.length === 0 || Object.prototype.hasOwnProperty.call(outRows[0], col);
      if (!info.nullable && !info.hasDefault && !included) {
        addError("not_null_target_column_unmapped", { table: t, column: col });
        missingOptionalSourceNotes.push(`Table ${t}: NOT NULL target column ${col} has no source mapping`);
      }
      if (!included) continue;
      for (let i = 0; i < outRows.length; i++) {
        const v = outRows[i][col];
        if (!info.nullable && (v === null || v === undefined)) {
          // Missing source field became null -> preflight catches before touching target!
          if (errors.length < 100) addError("not_null_value_null", { table: t, column: col, sampleIndex: i });
          else errorCounts.not_null_value_null = (errorCounts.not_null_value_null || 0) + 1;
          break; // one per column is enough to signal column issue — still count all via helper below
        }
        if (info.isEnum && v !== null && v !== undefined && Array.isArray(info.enumLabels) && !info.enumLabels.includes(String(v))) {
          addError("enum_label_mismatch_after_map", { table: t, column: col, value: String(v) });
        }
        if (info.numericPrecision !== null && v !== null && v !== undefined && String(v).trim() !== "") {
          const sNum = String(v).trim().replace(/^[-+]/, "");
          if (/^\d+(\.\d+)?$/.test(sNum)) {
            const [ip, fp = ""] = sNum.split(".");
            const maxIntDigits = info.numericPrecision - (info.numericScale || 0);
            if (ip.replace(/^0+/, "").length > maxIntDigits) {
              addError("numeric_precision_overflow", { table: t, column: col, value: sNum, precision: info.numericPrecision, scale: info.numericScale });
            }
            if (fp.length > (info.numericScale || 0) && info.numericScale !== null) {
              // round-safe check only for fractional precision exceeding scale by non-zero digits
              const extra = fp.slice(info.numericScale);
              if (/[1-9]/.test(extra)) warnings.push({ type: "numeric_scale_rounding_by_pg", table: t, column: col });
            }
          }
        }
        if (info.udtName === "int4" && v !== null && v !== undefined && (Number(v) > 2147483647 || Number(v) < -2147483648)) {
          addError("int4_overflow", { table: t, column: col, value: Number(v) });
        }
      }
    }

    // Unique constraints (including composite) duplicate pre-check in mapped rows
    for (const cols of meta.uniqueConstraints || []) {
      const applicable = cols.every((c) => Object.prototype.hasOwnProperty.call(outRows[0] || {}, c));
      if (!applicable) continue;
      const seen = new Set();
      for (const r of outRows) {
        const vals = cols.map((c) => r[c]);
        if (vals.some((v) => v === null || v === undefined)) continue; // PG unique allows multiple NULLs
        const key = JSON.stringify(vals.map((v) => String(v)));
        if (seen.has(key)) addError("duplicate_unique_constraint_rows", { table: t, columns: cols });
        seen.add(key);
      }
    }

    tables[t] = outRows;
  }

  // Re-count not_null_value_null properly across all rows (aggregate summary per table/column)
  const notNullViolations = {};
  for (const [t, rows] of Object.entries(tables)) {
    const meta = tMeta(t);
    for (const [col, info] of Object.entries(meta.columns)) {
      if (info.nullable || !Object.prototype.hasOwnProperty.call(rows[0] || {}, col)) continue;
      const bad = rows.filter((r) => r[col] === null || r[col] === undefined).length;
      if (bad > 0) notNullViolations[`${t}.${col}`] = bad;
    }
  }

  // Legacy metric_points reconciliation report (per-campaign sums vs campaign cumulative columns — C16)
  const metricReconciliation = [];
  const mpByCampaign = new Map();
  for (const mp of tables.metric_points || []) {
    if (!mp.campaign_id) continue;
    const prev = mpByCampaign.get(mp.campaign_id) || { spend: 0, revenue: 0, rows: 0 };
    prev.spend += Number(mp.spend || 0);
    prev.revenue += Number(mp.revenue || 0);
    prev.rows += 1;
    mpByCampaign.set(mp.campaign_id, prev);
  }
  for (const c of tables.campaigns || []) {
    const agg = mpByCampaign.get(c.id);
    if (!agg) continue;
    const spendDiff = Math.round((agg.spend - Number(c.spend || 0)) * 100) / 100;
    const revenueDiff = Math.round((agg.revenue - Number(c.revenue || 0)) * 100) / 100;
    if (spendDiff !== 0 || revenueDiff !== 0) {
      metricReconciliation.push({ campaignId: c.id, metricPointRows: agg.rows, mpSpendSum: Math.round(agg.spend * 100) / 100, campaignSpend: Number(c.spend || 0), spendDiff, mpRevenueSum: Math.round(agg.revenue * 100) / 100, campaignRevenue: Number(c.revenue || 0), revenueDiff });
    }
  }

  // Framework tables never imported
  const excludedTables = LARAVEL_FRAMEWORK_TABLES.filter((t) => (sourceData.rowCounts[t] || 0) >= 0);
  const sourceDomainTablesNotMapped = (sourceData.domainTableNames || []).filter(
    (t) => !(t in rawMappedTables) && !(t === "chats" || t === "packages" || t === "portfolio_items" || t === "freelancer_packages" || t === "freelancer_portfolio_items"),
  );
  if (sourceDomainTablesNotMapped.length > 0) {
    warnings.push({ type: "source_tables_not_mapped_review", tables: sourceDomainTablesNotMapped });
  }

  const reencryptedConnectionIds = connectionsRows.filter((c) => Boolean(c.access_token_encrypted)).map((c) => c.id);

  const report = {
    excludedFrameworkTables: excludedTables,
    sourceDomainTablesNotMapped,
    tokensReencrypted,
    tokenRoundTripsVerified,
    tokensReauthRequired,
    grantMergeSummary: {
      sourceGrantRows: get("grants").length,
      collapsedTargetGrantRows: grantsRows.length,
      mergedOrDisabledGroups: grantMergeReport,
    },
    metricReconciliationNote:
      "Next buildAnalytics reads metric_points for series/previous periods and campaigns cumulative columns for KPIs (legacy C16 divergence). Per-campaign differences are reported here, never silently overwritten.",
    metricReconciliationCount: metricReconciliation.length,
    metricReconciliationSample: metricReconciliation.slice(0, 10),
    passwordHashesPreservedBcrypt: usersRows.filter((u) => /^\$2[ayb]\$/.test(u.password_hash)).length,
    notificationReadFlagsComputed: tables.notifications?.length ?? 0,
    mediaPathsNormalizedNote: "Legacy paths (creatives/x.png, /storage/..., storage/...) normalized to /uploads/<rel>; media files copied with COPYFILE_EXCL (never overwrite).",
    errorSummaryByType: errorCounts,
    preflightErrors: errors,
    notNullViolations,
    warnings,
  };

  const hasBlockingErrors =
    errors.some((e) => e.type !== "enum_value_invalid" ? true : true) || // any reported preflight error is blocking
    Object.keys(notNullViolations).length > 0;

  return { tables, orderedTables, userLinkUpdates, reencryptedConnectionIds, preflight: { ok: !hasBlockingErrors, errorCount: Object.values(errorCounts).reduce((a, b) => a + b, 0) + Object.keys(notNullViolations).length, errors, notNullViolations }, report };
}

function mapIdNullable(table, id) {
  return id === null || id === undefined ? null : uid(table, id);
}
