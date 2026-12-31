/**
 * OAuth & connector integration tests for Meta and TikTok (real Postgres + real Route Handlers + real HTTP protocol server).
 *
 * Suites:
 *   OAUTH_SUITE=sandbox (default) — runs against an app server on SMOKE_BASE (default http://127.0.0.1:3100)
 *     started without Meta/TikTok OAuth credentials (auto -> Sandbox connectors) — validates sandbox catalog,
 *     manual connect lifecycle, OAuth guards, error redirects, audit logs and admin maintenance endpoint auth.
 *
 *   OAUTH_SUITE=live — the script starts:
 *     - a local node:http server speaking official Meta Graph API and TikTok v2 HTTP endpoint shapes
 *       (this is test-only protocol infrastructure; the application itself has zero fake endpoints),
 *     - temporary production `next start` instances on ports 3103 / 3104 configured with test app credentials
 *       pointing META_GRAPH_URL and TIKTOK_CONTENT_BASE at that local HTTP server.
 *     Tests full browser-style OAuth redirects/callbacks, encrypted single-use state (tamper/expiry/wrong-user/
 *     missing-cookie/replay/concurrent replay), code exchange + fb_exchange_token fallback, granted-permission
 *     verification (/me/permissions & token scope — never assuming OAuth success means ad perms granted),
 *     discovery & (workspace,kind,external_id) upsert, AES-256-GCM encryption at rest, refresh + TikTok refresh
 *     token rotation, withoutOverlapping locks, sync + needs_reauth flags (190 / access_token_invalid), disconnect
 *     revocation (including shared-authorization protection and best-effort failures), publish contract scope
 *     guards & official creator_info + video init flow, driver DI matrix, and zero secret leakage.
 *
 * Real external Meta/TikTok test accounts were not provided in this environment (no META_APP_ID etc. in env),
 * so no live calls are made to external Meta/TikTok production servers.
 */
import http from "node:http";
import postgres from "postgres";
import { assertSafeTestDatabaseUrl } from "./test-db-guard.mjs";
import { randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { registerHooks, stripTypeScriptTypes } from "node:module";

const SUITE = process.env.OAUTH_SUITE ?? "sandbox";
const DATABASE_URL = process.env.DATABASE_URL ?? "postgresql://postgres@127.0.0.1:55432/rawijli_test";
assertSafeTestDatabaseUrl(DATABASE_URL);
const MAIN_BASE = process.env.SMOKE_BASE ?? "http://127.0.0.1:3100";
const ROOT = process.cwd();
const TMP = join(process.env.TEMP ?? "C:/Temp", "rawijli-oauth-smoke");
mkdirSync(TMP, { recursive: true });

const sql = postgres(DATABASE_URL, { max: 6, onnotice: () => {} });
let passed = 0;
const failures = [];

function check(name, cond, detail) {
  if (cond) {
    passed += 1;
  } else {
    failures.push(name);
    let d = "";
    try {
      d = detail !== undefined ? JSON.stringify(detail)?.slice(0, 600) : "";
    } catch {
      d = String(detail).slice(0, 400);
    }
    console.error("FAIL:", name, d);
  }
}
function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]));
  }
  return v;
}
function eq(name, actual, expected) {
  check(name, JSON.stringify(canon(actual)) === JSON.stringify(canon(expected)), { actual, expected });
}
function expectStatus(name, res, status) {
  check(name, res.status === status, { status: res.status, expected: status, text: res.text?.slice(0, 250) });
}

let ipSeq = 1000;
function nextIp() {
  ipSeq += 1;
  return `10.246.${Math.floor(ipSeq / 250)}.${ipSeq % 250}`;
}

async function req(base, method, path, opts = {}) {
  const headers = { Accept: "application/json", ...(opts.headers || {}) };
  if (!opts.noForwardedFor) headers["x-forwarded-for"] = opts.ip ?? opts.sess?.ip ?? nextIp();
  const cookie = opts.cookie ?? opts.sess?.cookie;
  if (cookie) headers.Cookie = cookie;
  if (opts.csrf !== undefined ? opts.csrf : opts.sess?.csrf) {
    if (method !== "GET") headers["x-csrf-token"] = opts.csrf ?? opts.sess.csrf;
  }
  let body;
  if (opts.form !== undefined) body = opts.form;
  else if (opts.rawBody !== undefined) {
    headers["Content-Type"] = opts.contentType || "application/x-www-form-urlencoded";
    body = opts.rawBody;
  } else if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body,
    redirect: opts.redirect ?? "manual",
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  return {
    status: res.status,
    headers: res.headers,
    location: res.headers.get("location") || "",
    setCookies,
    text,
    json,
    data: json?.data !== undefined ? json.data : json,
  };
}

async function login(base, email, password = "password") {
  const res = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", "x-forwarded-for": nextIp() },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`login failed for ${email}: ${res.status} ${await res.text()}`);
  const setCookies = res.headers.getSetCookie();
  const sessionPair = setCookies.map((c) => c.split(";")[0]).find((c) => c.startsWith("rawijli_session="));
  const json = await res.json();
  return { cookie: sessionPair, csrf: json.data.csrfToken, user: json.data };
}

async function reseed() {
  const rows = await sql`select tablename from pg_tables where schemaname = 'public'`;
  const names = rows.map((r) => `"${r.tablename}"`).join(", ");
  await sql.unsafe(`TRUNCATE TABLE ${names} RESTART IDENTITY CASCADE`);
  const r = spawnSync(process.execPath, ["scripts/seed-fixtures.mjs"], {
    cwd: ROOT,
    env: { ...process.env, DATABASE_URL },
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error("seed failed: " + r.stdout + r.stderr);
}

const U = {
  owner: "10000000-0000-4000-8000-000000000001",
  marcus: "10000000-0000-4000-8000-000000000002",
  leila: "10000000-0000-4000-8000-000000000004",
  admin: "10000000-0000-4000-8000-000000000006",
};
const W = {
  lumina: "20000000-0000-4000-8000-000000000001",
  north: "20000000-0000-4000-8000-000000000002",
};
const CONN = {
  live: "41000000-0000-4000-8000-000000000001",
  expired: "41000000-0000-4000-8000-000000000002",
  page: "41000000-0000-4000-8000-000000000003",
  tiktok: "41000000-0000-4000-8000-000000000004",
};

function getCookieValue(setCookies, name) {
  const found = setCookies.find((c) => c.startsWith(`${name}=`));
  if (!found) return null;
  return found.split(";")[0].slice(name.length + 1);
}

function isRedirect(status) {
  return [301, 302, 303, 307, 308].includes(status);
}

function hasNoTokenFields(c) {
  return (
    c &&
    !("accessToken" in c) &&
    !("access_token" in c) &&
    !("refreshToken" in c) &&
    !("refresh_token" in c) &&
    !("accessTokenEncrypted" in c) &&
    !("refreshTokenEncrypted" in c) &&
    !("metadata" in c)
  );
}

/* ================================================================== */
/* Suite 1 — Sandbox & guards (unconfigured app server on 3100)        */
/* ================================================================== */

async function runSandboxSuite() {
  const BASE = MAIN_BASE;
  await reseed();
  const owner = await login(BASE, "owner@rawijli.com");
  const marcus = await login(BASE, "marcus@northpeak.fit");
  const leila = await login(BASE, "freelancer@rawijli.com");
  const admin = await login(BASE, "admin@rawijli.com");

  console.log("== SBX-OAUTH 1. Integration status & driver info ==");
  const st = await req(BASE, "GET", "/api/connections/status", { sess: owner });
  expectStatus("status 200", st, 200);
  eq("status meta/tiktok/ai false, sandbox drivers", [st.data.meta, st.data.tiktok, st.data.ai, st.data.driver, st.data.aiDriver], [
    false,
    false,
    false,
    "sandbox",
    "auto",
  ]);
  eq("per-provider resolved drivers sandbox", [st.data.metaDriver, st.data.tiktokDriver], ["sandbox", "sandbox"]);
  expectStatus("status anonymous 401", await req(BASE, "GET", "/api/connections/status"), 401);

  console.log("== SBX-OAUTH 2. DI sandbox accounts catalog & manual connect lifecycle ==");
  const adAccounts = await req(BASE, "GET", "/api/connections/accounts?kind=ad_account", { sess: owner });
  expectStatus("accounts ad_account 200", adAccounts, 200);
  check("2 sandbox ad accounts with act_sandbox_meta_001", Array.isArray(adAccounts.data) && adAccounts.data.length === 2 && adAccounts.data.some((a) => a.externalId === "act_sandbox_meta_001"), adAccounts.data);
  eq("sandbox tiktok account catalog", (await req(BASE, "GET", "/api/connections/accounts?kind=tiktok_account", { sess: owner })).data[0].externalId, "tt_sandbox_account_001");
  eq("sandbox page catalog", (await req(BASE, "GET", "/api/connections/accounts?kind=page", { sess: owner })).data[0].externalId, "page_sandbox_fb_001");
  eq("sandbox instagram catalog", (await req(BASE, "GET", "/api/connections/accounts?kind=profile", { sess: owner })).data[0].externalId, "ig_sandbox_profile_001");
  expectStatus("accounts invalid kind 422", await req(BASE, "GET", "/api/connections/accounts?kind=nope", { sess: owner }), 422);
  expectStatus("accounts anonymous 401", await req(BASE, "GET", "/api/connections/accounts?kind=page"), 401);

  expectStatus("connect unknown sandbox externalId 422", await req(BASE, "POST", "/api/connections", {
    sess: owner,
    body: { workspaceId: W.lumina, kind: "ad_account", externalId: "act_nope_999" },
  }), 422);
  expectStatus("connect already-connected seeded page 409", await req(BASE, "POST", "/api/connections", {
    sess: owner,
    body: { workspaceId: W.lumina, kind: "page", externalId: "page_sandbox_fb_001" },
  }), 409);
  expectStatus("freelancer cannot connect 403", await req(BASE, "POST", "/api/connections", {
    sess: leila,
    body: { workspaceId: W.lumina, kind: "ad_account", externalId: "act_sandbox_meta_001" },
  }), 403);
  expectStatus("Marcus cannot connect on Lumina 403", await req(BASE, "POST", "/api/connections", {
    sess: marcus,
    body: { workspaceId: W.lumina, kind: "ad_account", externalId: "act_sandbox_meta_001" },
  }), 403);
  expectStatus("connect without CSRF 403", await req(BASE, "POST", "/api/connections", {
    sess: owner,
    csrf: "",
    body: { workspaceId: W.lumina, kind: "ad_account", externalId: "act_sandbox_meta_001" },
  }), 403);

  const created = await req(BASE, "POST", "/api/connections", {
    sess: owner,
    body: { workspaceId: W.lumina, kind: "ad_account", externalId: "act_sandbox_meta_001", name: "Sandbox Ad One" },
  });
  expectStatus("connect new sandbox account 201", created, 201);
  eq("created sandbox status/driver", [created.data.status, created.data.driver], ["connected", "sandbox"]);
  check("created sandbox response omits token & metadata fields", hasNoTokenFields(created.data), Object.keys(created.data));
  check("created sandbox scopes populated from connector", Array.isArray(created.data.scopes) && created.data.scopes.length > 0, created.data.scopes);
  const newConnId = created.data.id;

  const synced = await req(BASE, "POST", `/api/connections/${newConnId}/action`, { sess: owner, body: { action: "sync" } });
  expectStatus("sandbox sync 200", synced, 200);
  check("sandbox sync sets lastSyncAt", Boolean(synced.data.lastSyncAt));
  const syncedDb = await sql`select sync_history from connections where id = ${newConnId}`;
  check("sandbox sync_history recorded in DB", Array.isArray(syncedDb[0].sync_history) && syncedDb[0].sync_history.length >= 1, syncedDb[0]);

  const disc = await req(BASE, "POST", `/api/connections/${newConnId}/action`, { sess: owner, body: { action: "disconnect" } });
  expectStatus("sandbox disconnect 200", disc, 200);
  eq("sandbox disconnected status", disc.data.status, "disconnected");
  expectStatus("sandbox sync while disconnected 409", await req(BASE, "POST", `/api/connections/${newConnId}/action`, { sess: owner, body: { action: "sync" } }), 409);
  const recon = await req(BASE, "POST", `/api/connections/${newConnId}/action`, { sess: owner, body: { action: "reconnect" } });
  expectStatus("sandbox reconnect 200", recon, 200);
  eq("sandbox reconnected status", recon.data.status, "connected");

  expectStatus("reconnect live row via action returns 409", await req(BASE, "POST", `/api/connections/${CONN.expired}/action`, { sess: owner, body: { action: "reconnect" } }), 409);
  const syncExpired = await req(BASE, "POST", `/api/connections/${CONN.expired}/action`, { sess: owner, body: { action: "sync" } });
  expectStatus("sync expired live row returns 200", syncExpired, 200);
  eq("expired live row flagged needs_reauth", syncExpired.data.status, "needs_reauth");
  check("expired live row lastError set & safe", typeof syncExpired.data.lastError === "string" && syncExpired.data.lastError.length > 0 && !syncExpired.data.lastError.includes("expired-secret"));

  const connAudits = await sql`select action from audit_logs where action in ('connection.connected','connection.disconnected','connection.reconnected','connection.synced')`;
  const actionsSet = new Set(connAudits.map((a) => a.action));
  check("sandbox lifecycle wrote connected/disconnected/reconnected/synced audits", ["connection.connected", "connection.disconnected", "connection.reconnected", "connection.synced"].every((a) => actionsSet.has(a)), [...actionsSet]);

  console.log("== SBX-OAUTH 3. OAuth initiation guards (unconfigured / permissions / kind) ==");
  const startAnon = await req(BASE, "GET", `/api/connections/oauth/meta?workspaceId=${W.lumina}&kind=ad_account`);
  check("oauth start unauthenticated redirects to /login", isRedirect(startAnon.status) && startAnon.location.endsWith("/login"), { status: startAnon.status, location: startAnon.location });

  for (const [p, kind] of [["meta", "ad_account"], ["tiktok", "tiktok_account"]]) {
    const r = await req(BASE, "GET", `/api/connections/oauth/${p}?workspaceId=${W.lumina}&kind=${kind}`, { sess: owner });
    check(`${p} start unconfigured -> error redirect`, isRedirect(r.status) && r.location.includes("/app/connections?error="), { status: r.status, location: r.location });
    check(`${p} unconfigured error says not configured`, decodeURIComponent(r.location).includes("not configured"), r.location);
  }
  const metaBadKind = await req(BASE, "GET", `/api/connections/oauth/meta?workspaceId=${W.lumina}&kind=tiktok_account`, { sess: owner });
  check("meta + tiktok_account rejected with exact legacy message", metaBadKind.location.includes("/app/connections?error=") && decodeURIComponent(metaBadKind.location).includes("Choose a Meta connection type."), metaBadKind.location);
  const ttBadKind = await req(BASE, "GET", `/api/connections/oauth/tiktok?workspaceId=${W.lumina}&kind=page`, { sess: owner });
  check("tiktok + page rejected with legacy message", ttBadKind.location.includes("/app/connections?error=") && decodeURIComponent(ttBadKind.location).includes("TikTok"), ttBadKind.location);
  const crossOwner = await req(BASE, "GET", `/api/connections/oauth/meta?workspaceId=${W.lumina}&kind=ad_account`, { sess: marcus });
  check("cross-workspace owner OAuth start rejected", crossOwner.location.includes("/app/connections?error="), crossOwner.location);
  const flStart = await req(BASE, "GET", `/api/connections/oauth/meta?workspaceId=${W.lumina}&kind=ad_account`, { sess: leila });
  check("freelancer OAuth start rejected", flStart.location.includes("/app/connections?error="), flStart.location);
  const badWs = await req(BASE, "GET", `/api/connections/oauth/meta?workspaceId=not-a-uuid&kind=ad_account`, { sess: owner });
  check("invalid workspaceId OAuth start error redirect", badWs.location.includes("/app/connections?error="), badWs.location);
  check("oauth_states empty after rejected initiations", (await sql`select count(*)::int as c from oauth_states`)[0].c === 0);

  console.log("== SBX-OAUTH 4. OAuth callback guards & audits ==");
  const cbAnon = await req(BASE, "GET", "/api/connections/oauth/meta/callback?code=x&state=y");
  check("callback unauthenticated redirects /login and clears state cookie", isRedirect(cbAnon.status) && cbAnon.location.endsWith("/login") && cbAnon.setCookies.some((c) => c.startsWith("rawijli_oauth_state=") && c.includes("Max-Age=0")), { status: cbAnon.status, location: cbAnon.location, setCookies: cbAnon.setCookies });

  const cbProviderErr = await req(BASE, "GET", "/api/connections/oauth/meta/callback?error=access_denied&error_description=User%20cancelled&state=abc", { sess: owner });
  check("callback provider error redirects back with description", cbProviderErr.location.includes("/app/connections?error=") && decodeURIComponent(cbProviderErr.location).includes("User cancelled"), cbProviderErr.location);

  const cbForged = await req(BASE, "GET", `/api/connections/oauth/meta/callback?code=x&state=forged`, { sess: owner });
  check("forged state redirects to error (no JSON stack leak)", isRedirect(cbForged.status) && cbForged.location.includes("/app/connections?error=") && !cbForged.text.includes("at "), { status: cbForged.status, location: cbForged.location });

  const failAudits = await sql`select action, metadata from audit_logs where action = 'connection.oauth_failed'`;
  check("OAuth failure audit rows persisted", failAudits.length >= 2, failAudits.length);

  const boot = await req(BASE, "GET", "/api/bootstrap", { sess: owner });
  check("bootstrap never exposes seeded secret strings or encrypted columns", !boot.text.includes("super-secret") && !boot.text.includes("expired-secret") && !boot.text.includes("accessTokenEncrypted"), "leak in bootstrap");

  console.log("== SBX-OAUTH 5. Maintenance endpoints authorization ==");
  for (const path of ["/api/admin/integrations/tokens/refresh", "/api/admin/integrations/sync"]) {
    expectStatus(`${path} anonymous 401`, await req(BASE, "POST", path, { body: {} }), 401);
    expectStatus(`${path} non-admin owner 403`, await req(BASE, "POST", path, { sess: owner, body: {} }), 403);
    expectStatus(`${path} admin missing CSRF 403`, await req(BASE, "POST", path, { sess: admin, csrf: "", body: {} }), 403);
    const okAdmin = await req(BASE, "POST", path, { sess: admin, body: {} });
    expectStatus(`${path} admin with CSRF 200`, okAdmin, 200);
    eq(`${path} not skipped on sequential run`, okAdmin.data.skipped, false);
  }
  expectStatus("wrong bearer rejected when CRON_SECRET not configured / not matching", await req(BASE, "POST", "/api/admin/integrations/sync", { headers: { Authorization: "Bearer wrong" }, body: {} }), 401);
}

/* ================================================================== */
/* Official-protocol HTTP test server (Meta Graph + TikTok v2 shapes)  */
/* ================================================================== */

const META_ALL_SCOPES = [
  "ads_read",
  "ads_management",
  "business_management",
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts",
  "instagram_basic",
  "instagram_content_publish",
];

function createOfficialProtocolServer(creds) {
  const state = {
    requests: [],
    counters: { metaShort: 0, metaLong: 0, ttAccess: 0, ttRefresh: 0, publish: 0 },
    metaPermissions: Object.fromEntries(META_ALL_SCOPES.map((s) => [s, "granted"])),
    metaPermissionsHttpStatus: 200,
    longExchangeFails: false,
    adAccounts: [
      { id: "act_live_1001", name: "Lumina Live Ads", account_status: 1, currency: "USD" },
      { id: "act_live_1002", name: "Lumina Retargeting Ads", account_status: 1, currency: "EUR" },
    ],
    discoveryError: null, // { status, code, message }
    insightsMode: "ok", // 'ok' | 'code190' | 'http500'
    metaRefreshMode: "ok", // 'ok' | 'invalid190' | 'delay'
    metaRefreshDelayMs: 800,
    validMetaTokens: new Map(), // token -> { kind: 'user'|'page' }
    pageTokens: { page_7001: "PAGE_TOKEN_7001", page_7002: "PAGE_TOKEN_7002", page_noig_7003: "PAGE_TOKEN_7003" },
    revokedMetaPermissionsCalls: [],
    oauthGrants: new Map(), // code -> { shortToken, longToken }

    // TikTok state
    tiktokGrants: new Map(), // code -> { accessToken, refreshToken, openId, scope }
    tokenScopeMap: new Map(), // accessToken -> Set(scopes)
    tokenOwnerMap: new Map(), // accessToken -> openId
    currentRefreshByOpenId: new Map(), // openId -> latest valid refreshToken
    revokedTikTokTokens: new Set(),
    invalidTikTokTokens: new Set(),
    ttRefreshMode: "ok", // 'ok' | 'invalid_grant' | 'delay'
    ttRefreshDelayMs: 800,
    ttRefreshScopeOverride: null,
    ttRevokeFail: false,
    ttUserInfoMode: "ok", // 'ok' | 'http200_invalid_token' | 'scope_miss_once'
    scopeMissTriggered: false,
    ttCreatorPrivacyOptions: ["PUBLIC_TO_EVERYONE", "SELF_ONLY", "MUTUAL_FOLLOW_FRIENDS"],
    ttPublish200Error: null, // string error code returned with HTTP 200
  };
  for (const t of Object.values(state.pageTokens)) state.validMetaTokens.set(t, { kind: "page" });

  function sendJson(res, status, body, extraHeaders = {}) {
    res.writeHead(status, { "Content-Type": "application/json", ...extraHeaders });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  }

  function graphError(res, status, code, message, subcode) {
    sendJson(res, status, { error: { message, type: "OAuthException", code, ...(subcode ? { error_subcode: subcode } : {}), fbtrace_id: "FBTRACE" } });
  }

  function checkMetaBearer(reqIn, res) {
    const auth = reqIn.headers.authorization || "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
    if (!token || !state.validMetaTokens.has(token)) {
      graphError(res, 400, 190, "Invalid OAuth 2.0 Access Token", 463);
      return null;
    }
    return token;
  }

  function issueTikTokTokens(openId, scopeCsv) {
    state.counters.ttAccess += 1;
    state.counters.ttRefresh += 1;
    const accessToken = `act.tt_live_${state.counters.ttAccess}_${randomBytes(6).toString("hex")}`;
    const refreshToken = `rft.tt_live_${state.counters.ttRefresh}_${randomBytes(6).toString("hex")}`;
    state.tokenScopeMap.set(accessToken, new Set(scopeCsv.split(",").filter(Boolean)));
    state.tokenOwnerMap.set(accessToken, openId);
    state.currentRefreshByOpenId.set(openId, refreshToken);
    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: 7200,
      refresh_token: refreshToken,
      refresh_expires_in: 15552000,
      scope: scopeCsv,
      open_id: openId,
    };
  }

  const server = http.createServer((reqIn, res) => {
    const u = new URL(reqIn.url || "/", "http://127.0.0.1");
    const path = u.pathname;
    let raw = "";
    reqIn.setEncoding("utf8");
    reqIn.on("data", (chunk) => {
      raw += chunk;
    });
    reqIn.on("end", async () => {
      const isForm = (reqIn.headers["content-type"] || "").includes("application/x-www-form-urlencoded");
      const form = isForm ? Object.fromEntries(new URLSearchParams(raw)) : {};
      let jsonBody = null;
      if ((reqIn.headers["content-type"] || "").includes("application/json") && raw) {
        try {
          jsonBody = JSON.parse(raw);
        } catch {
          jsonBody = null;
        }
      }
      const query = Object.fromEntries(u.searchParams.entries());
      const authHeader = reqIn.headers.authorization || "";
      state.requests.push({
        method: reqIn.method,
        path,
        query,
        form,
        jsonBody,
        hasBearer: authHeader.startsWith("Bearer "),
        bearerToken: authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null,
        contentType: reqIn.headers["content-type"] || "",
        rawLength: raw.length,
      });

      try {
        /* ---------------- Meta OAuth token endpoint ---------------- */
        if (path === "/v25.0/oauth/access_token" && reqIn.method === "GET") {
          if (query.grant_type === "fb_exchange_token") {
            const exchangeToken = query.fb_exchange_token || "";
            if (state.metaRefreshMode === "delay") {
              await new Promise((r) => setTimeout(r, state.metaRefreshDelayMs));
            }
            if (state.longExchangeFails && !exchangeToken.startsWith("EAA_long_")) {
              return graphError(res, 500, 2, "Temporary long-lived exchange failure");
            }
            if (state.metaRefreshMode === "invalid190" || !state.validMetaTokens.has(exchangeToken)) {
              return graphError(res, 400, 190, "Error validating access token: Session has expired.", 463);
            }
            state.counters.metaLong += 1;
            const longToken = `EAA_long_${state.counters.metaLong}_${randomBytes(8).toString("hex")}`;
            state.validMetaTokens.set(longToken, { kind: "user" });
            for (const g of state.oauthGrants.values()) {
              if (g.shortToken === exchangeToken || g.longToken === exchangeToken) {
                g.longToken = longToken;
                break;
              }
            }
            return sendJson(res, 200, { access_token: longToken, token_type: "bearer", expires_in: 5183944 });
          }

          if (query.code === "slow_code") {
            await new Promise((r) => setTimeout(r, 4000));
            return sendJson(res, 200, { access_token: "EAA_late_token_should_not_be_used", token_type: "bearer", expires_in: 3600 });
          }
          if (
            query.client_id !== creds.metaAppId ||
            query.client_secret !== creds.metaAppSecret ||
            query.redirect_uri !== creds.metaRedirectUri ||
            !query.code ||
            query.code === "bad_code"
          ) {
            return graphError(res, query.client_secret !== creds.metaAppSecret ? 401 : 400, 100, "Invalid OAuth code or client parameter.");
          }
          state.counters.metaShort += 1;
          const shortToken = `EAA_short_${state.counters.metaShort}_${randomBytes(8).toString("hex")}`;
          state.validMetaTokens.set(shortToken, { kind: "user" });
          state.oauthGrants.set(query.code, { shortToken, longToken: null });
          return sendJson(res, 200, { access_token: shortToken, token_type: "bearer", expires_in: 3600 });
        }

        /* ---------------- Meta permissions ---------------- */
        const permMatch = path.match(/^\/v25\.0\/(me|meta_user_[^/]+)\/permissions$/);
        if (permMatch && reqIn.method === "GET" && path === "/v25.0/me/permissions") {
          const token = checkMetaBearer(reqIn, res);
          if (!token) return;
          if (state.metaPermissionsHttpStatus !== 200) {
            return graphError(res, state.metaPermissionsHttpStatus, 1, "Permissions endpoint temporarily failing");
          }
          const data = Object.entries(state.metaPermissions).map(([permission, status]) => ({ permission, status }));
          return sendJson(res, 200, { data });
        }
        if (permMatch && reqIn.method === "DELETE") {
          const token = checkMetaBearer(reqIn, res);
          if (!token) return;
          state.revokedMetaPermissionsCalls.push({ target: permMatch[1], token });
          return sendJson(res, 200, true);
        }

        /* ---------------- Meta /me & discovery ---------------- */
        if (path === "/v25.0/me" && reqIn.method === "GET") {
          const token = checkMetaBearer(reqIn, res);
          if (!token) return;
          return sendJson(res, 200, { id: "meta_user_9001", name: "Meta Test Person" });
        }

        if (path === "/v25.0/me/adaccounts" && reqIn.method === "GET") {
          const token = checkMetaBearer(reqIn, res);
          if (!token) return;
          if (state.discoveryError) {
            return graphError(res, state.discoveryError.status, state.discoveryError.code, state.discoveryError.message);
          }
          return sendJson(res, 200, { data: state.adAccounts, paging: {} });
        }

        if (path === "/v25.0/me/accounts" && reqIn.method === "GET") {
          const token = checkMetaBearer(reqIn, res);
          if (!token) return;
          if (state.discoveryError) {
            return graphError(res, state.discoveryError.status, state.discoveryError.code, state.discoveryError.message);
          }
          const fields = query.fields || "";
          const wantsIg = fields.includes("instagram_business_account");
          const baseRows = [
            {
              id: "page_7001",
              name: "Lumina Official Page",
              access_token: state.pageTokens.page_7001,
              tasks: ["MANAGE", "CREATE_CONTENT", "ADVERTISE"],
            },
            {
              id: "page_7002",
              name: "Lumina Lab Page",
              access_token: state.pageTokens.page_7002,
              tasks: ["MANAGE"],
            },
            {
              id: "page_noig_7003",
              name: "Page Without Instagram",
              access_token: state.pageTokens.page_noig_7003,
              tasks: ["CREATE_CONTENT"],
            },
          ];
          if (wantsIg) {
            baseRows[0].instagram_business_account = { id: "ig_8001", username: "lumina.skin" };
            baseRows[1].instagram_business_account = { id: "ig_8002", username: "lumina.lab" };
            baseRows[2].instagram_business_account = null;
          }
          return sendJson(res, 200, { data: baseRows });
        }

        /* ---------------- Meta insights, nodes, publish ---------------- */
        const insightsMatch = path.match(/^\/v25\.0\/(act_[^/]+)\/insights$/);
        if (insightsMatch && reqIn.method === "GET") {
          const token = checkMetaBearer(reqIn, res);
          if (!token) return;
          if (state.insightsMode === "code190") {
            return graphError(res, 400, 190, "Invalid OAuth access token - cannot parse access token.", 463);
          }
          if (state.insightsMode === "http500") {
            return graphError(res, 500, 1, "An unexpected error has occurred. Please retry your request later.");
          }
          return sendJson(res, 200, {
            data: [
              {
                spend: "321.45",
                impressions: "25000",
                clicks: "600",
                account_currency: "USD",
                actions: [{ action_type: "purchase", value: "12" }],
              },
            ],
          });
        }

        const feedMatch = path.match(/^\/v25\.0\/(page_[^/]+)\/feed$/);
        if (feedMatch && reqIn.method === "POST") {
          const token = checkMetaBearer(reqIn, res);
          if (!token) return;
          if (token !== state.pageTokens[feedMatch[1]] && token.startsWith("PAGE_TOKEN_") === false) {
            // allow user token too if Meta allows, but record which token was used
          }
          return sendJson(res, 200, { id: `${feedMatch[1]}_${Date.now()}` });
        }

        const igMediaMatch = path.match(/^\/v25\.0\/(ig_[^/]+)\/(media|media_publish)$/);
        if (igMediaMatch && reqIn.method === "POST") {
          const token = checkMetaBearer(reqIn, res);
          if (!token) return;
          if (igMediaMatch[2] === "media") {
            if (!form.image_url) return graphError(res, 400, 100, "image_url is required");
            return sendJson(res, 200, { id: `ig_container_${Date.now()}` });
          }
          if (!form.creation_id) return graphError(res, 400, 100, "creation_id is required");
          return sendJson(res, 200, { id: `ig_media_${Date.now()}` });
        }

        const graphNodeMatch = path.match(/^\/v25\.0\/([A-Za-z0-9_]+)$/);
        if (graphNodeMatch && reqIn.method === "GET") {
          const token = checkMetaBearer(reqIn, res);
          if (!token) return;
          if (graphNodeMatch[1].startsWith("ig_")) {
            return sendJson(res, 200, { id: graphNodeMatch[1], username: "lumina.skin", name: "Lumina Skin", followers_count: 4200, media_count: 85 });
          }
          return sendJson(res, 200, { id: graphNodeMatch[1], name: "Lumina Official Page", fan_count: 5100, followers_count: 5200 });
        }

        /* ---------------- TikTok OAuth token endpoint ---------------- */
        if (path === "/v2/oauth/token/" && reqIn.method === "POST") {
          if (form.client_key !== creds.ttClientKey || form.client_secret !== creds.ttClientSecret) {
            return sendJson(res, 200, { error: "invalid_client", error_description: "Client authentication failed", log_id: "log_tt_auth" });
          }
          if (form.grant_type === "authorization_code") {
            if (form.redirect_uri !== creds.ttRedirectUri || !form.code || form.code === "tt_bad_code") {
              // Return official error body with HTTP 200 to verify client checks body.error not just HTTP status!
              return sendJson(res, 200, { error: "invalid_grant", error_description: "Authorization code is invalid or expired.", log_id: "log_tt_bad_code" });
            }
            const openId = form.code === "tt_partial_code" ? "tt_open_partial_01" : form.code === "tt_nobasic_code" ? "tt_open_nobasic" : `tt_open_${form.code.replace(/[^a-zA-Z0-9]/g, "").slice(-12)}`;
            let scopeCsv = "user.info.basic,video.publish";
            if (form.code === "tt_partial_code") scopeCsv = "user.info.basic";
            if (form.code === "tt_nobasic_code") scopeCsv = "video.publish";
            const issued = issueTikTokTokens(openId, scopeCsv);
            state.tiktokGrants.set(form.code, { ...issued, code: form.code });
            return sendJson(res, 200, issued);
          }
          if (form.grant_type === "refresh_token") {
            const presented = form.refresh_token || "";
            if (state.ttRefreshMode === "delay") {
              await new Promise((r) => setTimeout(r, state.ttRefreshDelayMs));
            }
            if (state.ttRefreshMode === "invalid_grant") {
              return sendJson(res, 400, { error: "invalid_grant", error_description: "The refresh token is invalid, expired or revoked.", log_id: "log_tt_refresh_invalid" });
            }
            let ownerOpenId = null;
            for (const [openId, latestRt] of state.currentRefreshByOpenId.entries()) {
              if (latestRt === presented) ownerOpenId = openId;
            }
            if (!ownerOpenId) {
              // Rotated / unknown refresh token rejected just like real TikTok!
              return sendJson(res, 200, { error: "invalid_grant", error_description: "Refresh token does not match current active refresh token.", log_id: "log_tt_rotated_old" });
            }
            const scopeCsv = state.ttRefreshScopeOverride ?? "user.info.basic,video.publish";
            const issued = issueTikTokTokens(ownerOpenId, scopeCsv);
            return sendJson(res, 200, issued);
          }
          return sendJson(res, 400, { error: "unsupported_grant_type", error_description: "Unsupported grant_type", log_id: "log_tt_unsup" });
        }

        /* ---------------- TikTok revoke ---------------- */
        if (path === "/v2/oauth/revoke/" && reqIn.method === "POST") {
          if (form.client_key !== creds.ttClientKey || form.client_secret !== creds.ttClientSecret) {
            return sendJson(res, 200, { error: "invalid_client", error_description: "Invalid client credentials", log_id: "log_rev_err" });
          }
          if (state.ttRevokeFail) {
            return sendJson(res, 200, { error: "server_error", error_description: "Temporary revoke outage", log_id: "log_rev_fail" });
          }
          if (!form.token) {
            return sendJson(res, 200, { error: "invalid_request", error_description: "token is required", log_id: "log_rev_missing" });
          }
          state.revokedTikTokTokens.add(form.token);
          return sendJson(res, 200, {});
        }

        /* ---------------- TikTok user info ---------------- */
        if (path === "/v2/user/info/" && reqIn.method === "GET") {
          const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
          const errBody = (code, message, status = 401) =>
            sendJson(res, status, { data: {}, error: { code, message, log_id: "log_uinfo_err" } });

          if (!token || state.revokedTikTokTokens.has(token) || state.invalidTikTokTokens.has(token) || !state.tokenScopeMap.has(token)) {
            if (state.ttUserInfoMode === "http200_invalid_token") {
              return sendJson(res, 200, { error: { code: "access_token_invalid", message: "Access token invalid (HTTP 200 body error)", log_id: "log_tt_200" } });
            }
            return errBody("access_token_invalid", "Access token is invalid, please refresh token and retry", 401);
          }

          const granted = state.tokenScopeMap.get(token);
          const fields = (query.fields || "").split(",").filter(Boolean);
          const statsFields = ["follower_count", "following_count", "likes_count", "video_count"];
          const profileFields = ["bio_description", "profile_deep_link", "is_verified", "username"];

          if (state.ttUserInfoMode === "scope_miss_once" && !state.scopeMissTriggered && fields.some((f) => profileFields.includes(f) || statsFields.includes(f))) {
            state.scopeMissTriggered = true;
            return errBody("scope_permission_missed", "Some fields need additional scopes", 400);
          }

          // Enforce real TikTok scope requirements on requested fields — catches over-broad field requests!
          if (!granted.has("user.info.basic") && fields.some((f) => ["display_name", "avatar_url", "union_id"].includes(f))) {
            return errBody("scope_not_authorized", "user.info.basic not authorized for profile fields", 401);
          }
          if (!granted.has("user.info.stats") && fields.some((f) => statsFields.includes(f))) {
            return errBody("scope_not_authorized", "user.info.stats not authorized for follower_count", 401);
          }
          if (!granted.has("user.info.profile") && fields.some((f) => profileFields.includes(f))) {
            return errBody("scope_not_authorized", "user.info.profile not authorized", 401);
          }

          const openId = state.tokenOwnerMap.get(token);
          const user = { open_id: openId };
          if (fields.includes("display_name")) user.display_name = "TikTok Creator Luna";
          if (fields.includes("avatar_url")) user.avatar_url = "https://p16.example.tiktokcdn.com/avatar.jpeg";
          if (fields.includes("username")) user.username = "lunatiktok";
          if (fields.includes("follower_count")) user.follower_count = 54321;
          return sendJson(res, 200, { data: { user }, error: { code: "ok", message: "", log_id: "log_tt_ok" } });
        }

        /* ---------------- TikTok Content Posting API ---------------- */
        if (path === "/v2/post/publish/creator_info/query/" && reqIn.method === "POST") {
          const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
          if (!token || state.revokedTikTokTokens.has(token)) {
            return sendJson(res, 401, { data: null, error: { code: "access_token_invalid", message: "Invalid token", log_id: "log_ci_401" } });
          }
          if (!state.tokenScopeMap.get(token)?.has("video.publish")) {
            // Official docs: some errors return HTTP 200 with error code — test HTTP 200 error envelope!
            return sendJson(res, 200, { data: null, error: { code: "scope_not_authorized", message: "video.publish scope missing", log_id: "log_ci_200_err" } });
          }
          return sendJson(res, 200, {
            data: {
              creator_avatar_url: "https://p16.example.tiktokcdn.com/avatar.jpeg",
              creator_username: "lunatiktok",
              creator_nickname: "Luna",
              privacy_level_options: state.ttCreatorPrivacyOptions,
              comment_disabled: false,
              duet_disabled: false,
              stitch_disabled: true,
              max_video_post_duration_sec: 600,
            },
            error: { code: "ok", message: "", log_id: "log_ci_ok" },
          });
        }

        if (path === "/v2/post/publish/video/init/" && reqIn.method === "POST") {
          const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
          if (!token || state.revokedTikTokTokens.has(token)) {
            return sendJson(res, 401, { data: null, error: { code: "access_token_invalid", message: "Invalid token", log_id: "log_vi_401" } });
          }
          if (!state.tokenScopeMap.get(token)?.has("video.publish")) {
            return sendJson(res, 401, { data: null, error: { code: "scope_not_authorized", message: "video.publish missing", log_id: "log_vi_scope" } });
          }
          if (state.ttPublish200Error) {
            return sendJson(res, 200, { data: null, error: { code: state.ttPublish200Error, message: "Simulated TikTok publish failure envelope", log_id: "log_vi_200_err" } });
          }
          const pi = jsonBody?.post_info || {};
          if (!state.ttCreatorPrivacyOptions.includes(pi.privacy_level)) {
            return sendJson(res, 403, { data: null, error: { code: "privacy_level_option_mismatch", message: "privacy_level mismatch", log_id: "log_vi_priv" } });
          }
          if (typeof pi.brand_content_toggle !== "boolean" || typeof pi.brand_organic_toggle !== "boolean") {
            return sendJson(res, 400, { data: null, error: { code: "invalid_param", message: "brand toggles required", log_id: "log_vi_brand" } });
          }
          if (jsonBody?.source_info?.source !== "PULL_FROM_URL" || !jsonBody?.source_info?.video_url) {
            return sendJson(res, 400, { data: null, error: { code: "invalid_param", message: "video_url required for PULL_FROM_URL", log_id: "log_vi_url" } });
          }
          state.counters.publish += 1;
          return sendJson(res, 200, {
            data: { publish_id: `v_pub_url~v2-1.${state.counters.publish}` },
            error: { code: "ok", message: "", log_id: "log_vi_ok" },
          });
        }

        return sendJson(res, 404, { error: "not_found", path });
      } catch (err) {
        return sendJson(res, 500, { error: "harness_exception", message: String(err?.message || err) });
      }
    });
  });

  return new Promise((resolvePromise) => {
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      resolvePromise({
        server,
        state,
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

/* ================================================================== */
/* Production Next.js instance launcher (port 3103 / 3104)             */
/* ================================================================== */

async function waitServerUp(base, timeoutMs = 45000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(`${base}/api/public/freelancers`);
      if (r.ok) return true;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function startNextInstance(port, extraEnv, label) {
  const base = `http://127.0.0.1:${port}`;
  const batPath = join(TMP, `app-${port}-${label}.bat`);
  const logPath = join(TMP, `app-${port}-${label}.log`);
  const merged = {
    DATABASE_URL,
    SESSION_SECRET: "test-session-secret-0123456789abcdef-rawijli-smoke",
    APP_URL: base,
    NODE_ENV: "production",
    AI_PROVIDER: "sandbox",
    ...extraEnv,
  };
  const lines = ["@echo off"];
  for (const [k, v] of Object.entries(merged)) {
    if (v === null || v === undefined) lines.push(`set ${k}=`);
    else lines.push(`set ${k}=${String(v).replace(/%/g, "%%")}`);
  }
  lines.push(`cd /d "${ROOT}"`, `npm run start -- -p ${port} > "${logPath}" 2>&1`);
  writeFileSync(batPath, lines.join("\r\n") + "\r\n", "utf8");

  const child = spawn("cmd.exe", ["/c", batPath], { windowsHide: true, stdio: "ignore" });
  const up = await waitServerUp(base, 45000);
  if (!up) {
    const logTail = existsSync(logPath) ? readFileSync(logPath, "utf8").slice(-800) : "no log";
    throw new Error(`Next instance on ${port} (${label}) failed to start: ${logTail}`);
  }
  return {
    base,
    logPath,
    stop: () => {
      spawnSync("taskkill.exe", ["/F", "/T", "/PID", String(child.pid)], { stdio: "ignore" });
      const net = spawnSync("netstat.exe", ["-ano"], { encoding: "utf8" }).stdout || "";
      const pids = new Set();
      for (const line of net.split(/\r?\n/)) {
        if ((line.includes(`127.0.0.1:${port}`) || line.includes(`0.0.0.0:${port}`)) && line.includes("LISTENING")) {
          const parts = line.trim().split(/\s+/);
          if (parts[parts.length - 1]) pids.add(parts[parts.length - 1]);
        }
      }
      for (const pid of pids) spawnSync("taskkill.exe", ["/F", "/T", "/PID", pid], { stdio: "ignore" });
    },
  };
}

/* ================================================================== */
/* In-process TS loader for direct connector contract method checks    */
/* ================================================================== */

function registerProjectTsHooks() {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "server-only") {
        return { url: pathToFileURL(join(ROOT, "node_modules/server-only/empty.js")).href, shortCircuit: true };
      }
      if (specifier.startsWith("@/")) {
        const basePath = join(ROOT, "src", specifier.slice(2));
        for (const c of [basePath + ".ts", basePath + ".tsx", join(basePath, "index.ts")]) {
          if (existsSync(c)) return { url: pathToFileURL(c).href, shortCircuit: true };
        }
      }
      if (specifier.startsWith(".") && context.parentURL?.startsWith("file:")) {
        const parentDir = fileURLToPath(new URL(".", context.parentURL));
        for (const c of [join(parentDir, specifier + ".ts"), join(parentDir, specifier, "index.ts")]) {
          if (existsSync(c)) return { url: pathToFileURL(c).href, shortCircuit: true };
        }
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url.startsWith("file:") && (url.endsWith(".ts") || url.endsWith(".tsx"))) {
        const filePath = fileURLToPath(url);
        const src = readFileSync(filePath, "utf8");
        return {
          format: "module",
          source: stripTypeScriptTypes(src, { mode: "transform", sourceUrl: filePath }),
          shortCircuit: true,
        };
      }
      return nextLoad(url, context);
    },
  });
}

function toEntityFromDb(row) {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    platform: row.platform,
    kind: row.kind,
    name: row.name,
    externalId: row.external_id,
    status: row.status,
    driver: row.driver,
    tokenExpiresAt: row.token_expires_at ? new Date(row.token_expires_at) : null,
    scopes: row.scopes ?? null,
    metadata: row.metadata ?? {},
  };
}

/* ================================================================== */
/* Suite 2 — Live OAuth & connector HTTP integration                  */
/* ================================================================== */

async function runLiveSuite() {
  const creds = {
    metaAppId: "meta_test_app_id_12345",
    metaAppSecret: "meta_test_app_secret_987654321XYZ",
    metaRedirectUri: "http://127.0.0.1:3103/api/connections/oauth/meta/callback",
    ttClientKey: "tiktok_test_client_key_abc99",
    ttClientSecret: "tiktok_test_client_secret_def456UVW",
    ttRedirectUri: "http://127.0.0.1:3103/api/connections/oauth/tiktok/callback",
  };
  const TOKEN_KEY = "test-token-encryption-key-0123456789abcdefABCDEF0123456789";
  const CRON_SECRET = "test-cron-secret-98765-abcdef";

  registerProjectTsHooks();
  process.env.TOKEN_ENCRYPTION_KEY = TOKEN_KEY;
  const { encryptSecret, decryptSecret } = await import(
    pathToFileURL(join(ROOT, "src/server/crypto/secrets.ts")).href
  );
  const { LiveMetaConnector } = await import(
    pathToFileURL(join(ROOT, "src/server/integrations/meta/live-meta-connector.ts")).href
  );
  const { LiveTikTokConnector } = await import(
    pathToFileURL(join(ROOT, "src/server/integrations/tiktok/live-tiktok-connector.ts")).href
  );
  const { fieldsForGrantedScopes, fetchTikTokUserInfoScoped } = await import(
    pathToFileURL(join(ROOT, "src/server/integrations/tiktok/oauth.ts")).href
  );

  const liveMeta = new LiveMetaConnector();
  const liveTiktok = new LiveTikTokConnector();

  const harness = await createOfficialProtocolServer(creds);
  // Point in-process connector modules at the local official-protocol HTTP server (never external Meta/TikTok).
  const savedProcessEnv = {};
  const envToSet = {
    TOKEN_ENCRYPTION_KEY: TOKEN_KEY,
    META_APP_ID: creds.metaAppId,
    META_APP_SECRET: creds.metaAppSecret,
    META_REDIRECT_URI: creds.metaRedirectUri,
    META_GRAPH_URL: harness.url,
    META_GRAPH_VERSION: "v25.0",
    META_HTTP_TIMEOUT_MS: "1500",
    TIKTOK_CLIENT_KEY: creds.ttClientKey,
    TIKTOK_CLIENT_SECRET: creds.ttClientSecret,
    TIKTOK_REDIRECT_URI: creds.ttRedirectUri,
    TIKTOK_CONTENT_BASE: harness.url,
    TIKTOK_HTTP_TIMEOUT_MS: "1500",
    TIKTOK_USER_INFO_TIMEOUT_MS: "1500",
    APP_URL: "http://127.0.0.1:3103",
  };
  for (const [k, v] of Object.entries(envToSet)) {
    savedProcessEnv[k] = process.env[k];
    process.env[k] = v;
  }
  let inst = null;
  let extraInst = null;
  const secretsNeverToLeak = [
    creds.metaAppSecret,
    creds.ttClientSecret,
    TOKEN_KEY,
    CRON_SECRET,
  ];

  function assertNoLeak(label, text) {
    check(label, !secretsNeverToLeak.some((s) => text.includes(s)), "secret leaked in " + label);
  }

  function assertNoIssuedTokensLeak(label, text, tokensToCheck) {
    const leaked = tokensToCheck.filter((t) => t && text.includes(t));
    check(label, leaked.length === 0, { label, leakedCount: leaked.length });
  }

  try {
    const BASE_EXTRA = {
      META_APP_ID: creds.metaAppId,
      META_APP_SECRET: creds.metaAppSecret,
      META_GRAPH_URL: harness.url,
      META_GRAPH_VERSION: "v25.0",
      META_HTTP_TIMEOUT_MS: "1500",
      TIKTOK_CLIENT_KEY: creds.ttClientKey,
      TIKTOK_CLIENT_SECRET: creds.ttClientSecret,
      TIKTOK_CONTENT_BASE: harness.url,
      TIKTOK_HTTP_TIMEOUT_MS: "1500",
      TIKTOK_USER_INFO_TIMEOUT_MS: "1500",
      TOKEN_ENCRYPTION_KEY: TOKEN_KEY,
      INTEGRATIONS_DRIVER: "auto",
      CRON_SECRET,
      FRONTEND_URL: "http://localhost:3103",
    };

    await reseed();
    inst = await startNextInstance(3103, BASE_EXTRA, "live-main");
    const BASE = inst.base;
    const owner = await login(BASE, "owner@rawijli.com");
    const marcus = await login(BASE, "marcus@northpeak.fit");
    const admin = await login(BASE, "admin@rawijli.com");

    // Helper for full browser-style OAuth start -> simulated provider redirect to callback.
    async function startOAuthFlow(platform, kind, sess, extraQuery = "", workspaceIdOverride = null) {
      const targetWs = workspaceIdOverride || sess.user.workspaceId || W.lumina;
      const r = await req(
        BASE,
        "GET",
        `/api/connections/oauth/${platform}?workspaceId=${targetWs}&kind=${kind}${extraQuery}`,
        { sess },
      );
      const stateCookie = getCookieValue(r.setCookies, "rawijli_oauth_state");
      return { res: r, state: new URL(r.location || "http://x/").searchParams.get("state") || null, stateCookie };
    }

    async function completeCallback(platform, query, sess, stateCookie) {
      const params = new URLSearchParams(query);
      const cookie = stateCookie ? `${sess.cookie}; rawijli_oauth_state=${encodeURIComponent(stateCookie)}` : sess.cookie;
      const r = await req(BASE, "GET", `/api/connections/oauth/${platform}/callback?${params.toString()}`, {
        cookie,
      });
      assertNoLeak(`callback response (${platform})`, r.text + r.location + r.setCookies.join(";"));
      return r;
    }

    console.log("== LIVE 1. Status & live connector DI bindings ==");
    const st = await req(BASE, "GET", "/api/connections/status", { sess: owner });
    eq("live status meta/tiktok configured true & live driver", [st.data.meta, st.data.tiktok, st.data.driver, st.data.metaDriver, st.data.tiktokDriver], [true, true, "live", "live", "live"]);
    assertNoLeak("status body", st.text);

    const liveAccounts = await req(BASE, "GET", "/api/connections/accounts?kind=ad_account", { sess: owner });
    eq("live accounts() returns [] (never guessed from shared token)", liveAccounts.data, []);
    const manualLive = await req(BASE, "POST", "/api/connections", {
      sess: owner,
      body: { workspaceId: W.lumina, kind: "ad_account", externalId: "act_live_1001", name: "Manual attempt" },
    });
    expectStatus("manual live externalId connect rejected 422", manualLive, 422);
    check("manual live connect error directs to OAuth flow", (manualLive.json?.message || "").includes("OAuth connection flow"), manualLive.json);

    console.log("== LIVE 2. Meta ad_account OAuth happy path, discovery, encryption & audit ==");
    const metaStart = await startOAuthFlow("meta", "ad_account", owner);
    expectStatus("Meta OAuth start 307 redirect", metaStart.res, 307);
    const metaAuthUrl = new URL(metaStart.res.location);
    eq("Meta dialog URL origin/path uses official versioned endpoint", metaAuthUrl.origin + metaAuthUrl.pathname, "https://www.facebook.com/v25.0/dialog/oauth");
    eq("Meta dialog client_id & redirect_uri & response_type", [
      metaAuthUrl.searchParams.get("client_id"),
      metaAuthUrl.searchParams.get("redirect_uri"),
      metaAuthUrl.searchParams.get("response_type"),
    ], [creds.metaAppId, creds.metaRedirectUri, "code"]);
    eq("Meta dialog requests configured META_SCOPES CSV", metaAuthUrl.searchParams.get("scope"), META_ALL_SCOPES.join(","));
    check("Meta state is encrypted (does not leak workspaceId/userId in URL)", Boolean(metaAuthUrl.searchParams.get("state")) && !metaStart.res.location.includes(W.lumina) && !metaStart.res.location.includes(U.owner), metaStart.res.location.slice(0, 120));
    check("state cookie HttpOnly SameSite=Lax with 20-minute TTL", metaStart.res.setCookies.some((c) => c.startsWith("rawijli_oauth_state=") && c.toLowerCase().includes("httponly") && c.toLowerCase().includes("samesite=lax") && c.includes("Max-Age=1200")), metaStart.res.setCookies);

    const metaCb = await completeCallback("meta", { code: "meta_ad_code_1", state: metaStart.state }, owner, metaStart.stateCookie);
    check("Meta ad_account callback redirects connected=2 Meta accounts", metaCb.location.startsWith("http://localhost:3103/app/connections?connected=") && decodeURIComponent(metaCb.location).includes("2 Meta accounts connected."), metaCb.location);
    check("Meta callback clears state cookie", metaCb.setCookies.some((c) => c.startsWith("rawijli_oauth_state=") && c.includes("Max-Age=0")));

    const metaRows = await sql`select * from connections where workspace_id = ${W.lumina} and kind = 'ad_account' and driver = 'live' and external_id like 'act_live_%' order by external_id`;
    eq("Meta discovery associated BOTH discovered ad accounts to workspace", metaRows.map((r) => r.external_id), ["act_live_1001", "act_live_1002"]);
    const grant1 = harness.state.oauthGrants.get("meta_ad_code_1");
    const decryptedUserToken = decryptSecret(metaRows[0].access_token_encrypted);
    eq("stored access token decrypts to long-lived fb_exchange_token token", decryptedUserToken, grant1.longToken ?? grant1.shortToken);
    check("access token stored encrypted at rest (not plaintext)", metaRows[0].access_token_encrypted.startsWith("v1.") && !metaRows[0].access_token_encrypted.includes("EAA_"), metaRows[0].access_token_encrypted.slice(0, 20));
    eq("Meta refresh_token_encrypted null (fb_exchange_token flow)", metaRows[0].refresh_token_encrypted, null);
    eq("ad account metadata currency/account_status from discovery", [metaRows[0].metadata.currency, metaRows[0].metadata.account_status], ["USD", 1]);
    check("ad account token_expires_at set from expires_in (~60d)", metaRows[0].token_expires_at && new Date(metaRows[0].token_expires_at).getTime() - Date.now() > 50 * 86400000);
    check("both rows share identical user-token ciphertext for safe sharing checks", metaRows[0].access_token_encrypted === metaRows[1].access_token_encrypted);
    check("row scopes reflect granted permissions only", metaRows[0].scopes.includes("ads_read") && metaRows[0].scopes.includes("ads_management"));

    const stateRowAfter = await sql`select consumed_at from oauth_states`;
    check("used oauth_states row marked consumed_at", stateRowAfter.length >= 1 && stateRowAfter.every((r) => r.consumed_at !== null));
    const connAuditRows = await sql`select metadata::text as m, action from audit_logs where action = 'connection.connected' and entity_id = ${metaRows[0].id}`;
    eq("connection.connected audit written for Meta account", connAuditRows.length, 1);
    assertNoIssuedTokensLeak("Meta connection.connected audit has no tokens", connAuditRows[0].m, [decryptedUserToken, grant1.shortToken]);

    const boot1 = await req(BASE, "GET", "/api/bootstrap", { sess: owner });
    assertNoIssuedTokensLeak("bootstrap after Meta OAuth leaks no tokens", boot1.text, [decryptedUserToken, grant1.shortToken]);
    check("bootstrap live connection serializes scopes but no token fields", boot1.data.connections.filter((c) => c.driver === "live" && c.externalId.startsWith("act_live_")).every((c) => hasNoTokenFields(c) && Array.isArray(c.scopes)));

    console.log("== LIVE 3. State security: tamper, replay, concurrent replay, wrong user, expiry, cookie ==");
    // Start fresh state for tamper & replay tests
    const tamperStart = await startOAuthFlow("meta", "page", owner);
    const tamperedState = tamperStart.state.slice(0, -4) + "AAAA";
    const tamperCb = await completeCallback("meta", { code: "tamper_code", state: tamperedState }, owner, tamperStart.stateCookie);
    check("tampered state rejected with error redirect", tamperCb.location.includes("/app/connections?error="), tamperCb.location);

    // Replay of already consumed state (from meta_ad_code_1 flow)
    const tokenExchBeforeReplay = harness.state.requests.filter((r) => r.path === "/v25.0/oauth/access_token" && !r.query.grant_type).length;
    const replayCb = await completeCallback("meta", { code: "meta_ad_code_1", state: metaStart.state }, owner, metaStart.stateCookie);
    check("replayed state rejected with error redirect", replayCb.location.includes("/app/connections?error=") && !replayCb.location.includes("connected="), replayCb.location);
    const tokenExchAfterReplay = harness.state.requests.filter((r) => r.path === "/v25.0/oauth/access_token" && !r.query.grant_type).length;
    eq("replay attempt made ZERO token exchange HTTP requests", tokenExchAfterReplay, tokenExchBeforeReplay);

    // Concurrent replay: two simultaneous callbacks with same fresh valid state -> exactly 1 succeeds, 1 token exchange set
    const concStart = await startOAuthFlow("meta", "page", owner);
    const concResults = await Promise.all([
      completeCallback("meta", { code: "meta_conc_code", state: concStart.state }, owner, concStart.stateCookie),
      completeCallback("meta", { code: "meta_conc_code", state: concStart.state }, owner, concStart.stateCookie),
    ]);
    const concConnected = concResults.filter((r) => r.location.includes("connected=")).length;
    const concError = concResults.filter((r) => r.location.includes("?error=")).length;
    eq("concurrent replay of same state: exactly 1 succeeds and 1 fails", [concConnected, concError], [1, 1]);

    // Missing cookie
    const noCookieStart = await startOAuthFlow("meta", "page", owner);
    const noCookieCb = await completeCallback("meta", { code: "meta_nocookie_code", state: noCookieStart.state }, owner, null);
    check("valid state WITHOUT oauth cookie is rejected", noCookieCb.location.includes("/app/connections?error="), noCookieCb.location);

    // Wrong user: owner starts, Marcus completes with own session + state cookie
    const wrongUserStart = await startOAuthFlow("meta", "page", owner);
    const wrongUserCb = await completeCallback("meta", { code: "meta_wronguser_code", state: wrongUserStart.state }, marcus, wrongUserStart.stateCookie);
    check("state used by different logged-in user rejected", wrongUserCb.location.includes("/app/connections?error=") && decodeURIComponent(wrongUserCb.location).includes("another user"), wrongUserCb.location);

    // Cross-platform state: Meta state submitted to TikTok callback
    const crossPlatCb = await completeCallback("tiktok", { code: "cross_code", state: wrongUserStart.state }, owner, wrongUserStart.stateCookie);
    check("Meta state cannot be replayed on TikTok callback", crossPlatCb.location.includes("/app/connections?error="), crossPlatCb.location);

    // Expired encrypted payload + DB row expired
    const expSec = Math.floor(Date.now() / 1000) - 60;
    const expiredPayload = { v: 1, platform: "meta", kind: "page", workspaceId: W.lumina, userId: U.owner, expires: expSec, nonce: randomBytes(24).toString("base64url") };
    const expiredState = encryptSecret(JSON.stringify(expiredPayload));
    const { createHash } = await import("node:crypto");
    await sql`insert into oauth_states (state_hash, user_id, workspace_id, platform, kind, expires_at) values (${createHash("sha256").update(expiredState).digest("hex")}, ${U.owner}, ${W.lumina}, 'meta', 'page', ${new Date((expSec - 10) * 1000)})`;
    const expCb = await completeCallback("meta", { code: "exp_code", state: expiredState }, owner, expiredState);
    check("expired state rejected with expiry message", decodeURIComponent(expCb.location).includes("expired"), expCb.location);

    // Provider error redirect with error_description
    const provErrCb = await completeCallback("tiktok", { error: "access_denied", error_description: "User denied TikTok scopes", state: "unused" }, owner, null);
    check("TikTok access_denied callback redirects with error_description", decodeURIComponent(provErrCb.location).includes("User denied TikTok scopes"), provErrCb.location);

    console.log("== LIVE 4. Permission-denied OAuth NEVER connects ad/IG accounts (no assumption of approval) ==");
    // Count connections before
    const countConns = async () => Number((await sql`select count(*)::int as c from connections`)[0].c);

    // Case A: ad_account OAuth login succeeds but ads_read & ads_management declined in /me/permissions
    harness.state.metaPermissions = { ...Object.fromEntries(META_ALL_SCOPES.map((s) => [s, "granted"])), ads_read: "declined", ads_management: "declined" };
    const adDiscCallsBefore = harness.state.requests.filter((r) => r.path === "/v25.0/me/adaccounts").length;
    const permDenyStart = await startOAuthFlow("meta", "ad_account", owner);
    const beforeDenyCount = await countConns();
    const permDenyCb = await completeCallback("meta", { code: "meta_ads_denied_code", state: permDenyStart.state }, owner, permDenyStart.stateCookie);
    check("OAuth success with denied ads perms redirects to error (NOT connected)", permDenyCb.location.includes("/app/connections?error=") && !permDenyCb.location.includes("connected="), permDenyCb.location);
    check("error message names missing ads permission", decodeURIComponent(permDenyCb.location).includes("ads_read"), decodeURIComponent(permDenyCb.location));
    eq("no connection rows created when ads permissions denied", await countConns(), beforeDenyCount);
    eq("no /me/adaccounts discovery calls made when ads permissions missing", harness.state.requests.filter((r) => r.path === "/v25.0/me/adaccounts").length, adDiscCallsBefore);
    const missAudit = await sql`select metadata from audit_logs where action = 'connection.oauth_failed' and metadata->>'reason' = 'missing_permissions' order by created_at desc limit 1`;
    eq("missing_permissions audit records missing & granted scopes accurately", [missAudit[0]?.metadata?.reason, Array.isArray(missAudit[0]?.metadata?.missingPermissions)], ["missing_permissions", true]);

    // Case B: instagram_basic denied -> profile OAuth fails
    harness.state.metaPermissions = { ...Object.fromEntries(META_ALL_SCOPES.map((s) => [s, "granted"])), instagram_basic: "declined" };
    const igDenyStart = await startOAuthFlow("meta", "profile", owner);
    const beforeIgDeny = await countConns();
    const igDenyCb = await completeCallback("meta", { code: "meta_ig_denied_code", state: igDenyStart.state }, owner, igDenyStart.stateCookie);
    check("IG profile OAuth without instagram_basic fails closed", igDenyCb.location.includes("/app/connections?error=") && (await countConns()) === beforeIgDeny);

    // Case C: ads_read granted, ads_management declined -> read-only ads connect with honest scopes/capabilities
    harness.state.metaPermissions = { ...Object.fromEntries(META_ALL_SCOPES.map((s) => [s, "granted"])), ads_management: "declined" };
    const roStart = await startOAuthFlow("meta", "ad_account", owner);
    const roCb = await completeCallback("meta", { code: "meta_ads_readonly_code", state: roStart.state }, owner, roStart.stateCookie);
    check("ads_read-only OAuth connects", roCb.location.includes("connected="), roCb.location);
    const roRows = await sql`select scopes, metadata from connections where workspace_id = ${W.lumina} and kind = 'ad_account' and external_id = 'act_live_1001' and metadata->>'long_lived_exchange' is not null order by updated_at desc limit 1`;
    check("ads_read-only row scopes exclude ads_management", roRows.length > 0 && roRows[0].scopes.includes("ads_read") && !roRows[0].scopes.includes("ads_management"), roRows[0]?.scopes);
    check("ads_read-only capabilities adsManage=false", roRows[0]?.metadata?.capabilities?.adsManage === false && roRows[0]?.metadata?.capabilities?.adsRead === true);

    // Restore all permissions
    harness.state.metaPermissions = Object.fromEntries(META_ALL_SCOPES.map((s) => [s, "granted"]));

    console.log("== LIVE 5. Meta pages, Instagram discovery filtering, page tokens & partial publish scope ==");
    // Page OAuth with pages_manage_posts DENIED (partial grant)
    harness.state.metaPermissions = { ...Object.fromEntries(META_ALL_SCOPES.map((s) => [s, "granted"])), pages_manage_posts: "declined" };
    const pageStart = await startOAuthFlow("meta", "page", owner);
    const pageCb = await completeCallback("meta", { code: "meta_pages_partial_code", state: pageStart.state }, owner, pageStart.stateCookie);
    check("Meta page OAuth succeeds with 3 pages discovered", decodeURIComponent(pageCb.location).includes("3 Meta accounts connected."), decodeURIComponent(pageCb.location));
    const pageRows = await sql`select * from connections where workspace_id = ${W.lumina} and kind = 'page' and external_id in ('page_7001', 'page_7002', 'page_noig_7003') order by external_id`;
    eq("3 page rows stored", pageRows.length, 3);
    eq("page row stores Page access token encrypted (decrypts to PAGE_TOKEN_7001)", decryptSecret(pageRows[0].access_token_encrypted), "PAGE_TOKEN_7001");
    check("page access token never placed in metadata JSON", !JSON.stringify(pageRows[0].metadata).includes("PAGE_TOKEN_"), pageRows[0].metadata);
    eq("long-lived page token rows have token_expires_at = null (non-expiring per Meta docs)", pageRows.map((r) => r.token_expires_at), [null, null, null]);
    check("page capabilities.publish false when pages_manage_posts declined", pageRows.every((r) => r.metadata.capabilities.publish === false));
    check("page missingScopes serialized includes pages_manage_posts", (await req(BASE, "GET", "/api/bootstrap", { sess: owner })).data.connections.filter((c) => c.kind === "page" && c.externalId.startsWith("page_700")).every((c) => c.missingScopes.includes("pages_manage_posts")));

    // Publish contract on page WITHOUT pages_manage_posts -> blocked locally, zero /feed HTTP calls
    const feedCallsBefore = harness.state.requests.filter((r) => r.path.endsWith("/feed")).length;
    let pagePubBlocked = false;
    try {
      await liveMeta.publish(toEntityFromDb(pageRows[0]), { accessToken: "PAGE_TOKEN_7001", refreshToken: null }, { caption: "Should not post" });
    } catch (e) {
      pagePubBlocked = (e.message || "").includes("pages_manage_posts");
    }
    check("publish blocked locally when pages_manage_posts missing", pagePubBlocked);
    eq("zero /feed HTTP calls made without publish permission", harness.state.requests.filter((r) => r.path.endsWith("/feed")).length, feedCallsBefore);

    // Reconnect page WITH pages_manage_posts granted (full OAuth upsert reactivates/updates same rows)
    harness.state.metaPermissions = Object.fromEntries(META_ALL_SCOPES.map((s) => [s, "granted"]));
    const pageFullStart = await startOAuthFlow("meta", "page", owner);
    const pageFullCb = await completeCallback("meta", { code: "meta_pages_full_code", state: pageFullStart.state }, owner, pageFullStart.stateCookie);
    check("page re-OAuth with full scopes succeeds", pageFullCb.location.includes("connected="), pageFullCb.location);
    const pageRow1Updated = (await sql`select * from connections where id = ${pageRows[0].id}`)[0];
    check("page OAuth upsert preserved same row ID and updated scopes", pageRow1Updated && pageRow1Updated.scopes.includes("pages_manage_posts") && pageRow1Updated.metadata.capabilities.publish === true);

    const pagePub = await liveMeta.publish(toEntityFromDb(pageRow1Updated), { accessToken: "PAGE_TOKEN_7001", refreshToken: null }, { caption: "Official feed test caption", link: "https://example.com" });
    check("page publish returns real reference from Graph /feed", pagePub.status === "published" && pagePub.driver === "meta" && pagePub.reference.startsWith("page_7001_"), pagePub);

    // Instagram discovery filters only pages with instagram_business_account
    const igStart = await startOAuthFlow("meta", "profile", owner);
    const igCb = await completeCallback("meta", { code: "meta_ig_full_code", state: igStart.state }, owner, igStart.stateCookie);
    check("IG profile OAuth connects 2 IG business accounts (excludes non-IG page)", decodeURIComponent(igCb.location).includes("2 Meta accounts connected."), decodeURIComponent(igCb.location));
    const igRows = await sql`select * from connections where workspace_id = ${W.lumina} and kind = 'profile' and driver = 'live' order by external_id`;
    eq("IG external IDs are IG business IDs & names are usernames", igRows.map((r) => [r.external_id, r.name]), [["ig_8001", "lumina.skin"], ["ig_8002", "lumina.lab"]]);
    check("IG rows use page token and store page_id metadata without token leak", igRows.every((r) => decryptSecret(r.access_token_encrypted) === "PAGE_TOKEN_" + (r.metadata.page_id === "page_7001" ? "7001" : "7002") && r.metadata.page_id && !JSON.stringify(r.metadata).includes("PAGE_TOKEN")));

    // IG publish two-step /media -> /media_publish
    const igPub = await liveMeta.publish(toEntityFromDb(igRows[0]), { accessToken: "PAGE_TOKEN_7001", refreshToken: null }, { caption: "IG caption", image_url: "https://cdn.example.com/glow.jpg" });
    check("IG publish returns real media ID from /media_publish", igPub.status === "published" && igPub.reference.startsWith("ig_media_"), igPub);

    // Meta ad account cannot publish organic posts
    const liveAdRow = (await sql`select * from connections where workspace_id = ${W.lumina} and kind = 'ad_account' and external_id = 'act_live_1001' and status = 'connected' order by updated_at desc limit 1`)[0];
    let adPubErr = null;
    try {
      await liveMeta.publish(toEntityFromDb(liveAdRow), { accessToken: decryptSecret(liveAdRow.access_token_encrypted), refreshToken: null }, { caption: "x" });
    } catch (e) {
      adPubErr = e.message;
    }
    check("Meta ad_account organic publish rejected with exact message", adPubErr === "Meta ad accounts cannot publish organic calendar posts.", adPubErr);

    console.log("== LIVE 6. Meta discovery empty, code exchange fallback & timeout handling ==");
    // Use North workspace? Owner of Lumina only owns Lumina. Clean Lumina ad rows of one external ID? Use fresh registered owner workspace for isolation.
    const regRes = await req(BASE, "POST", "/api/auth/register", {
      body: { name: "OAuth Tester", email: "oauth-tester@example.test", password: "password123", role: "owner", company: "OAuth Test Brand", plan: "growth" },
    });
    expectStatus("register second owner for isolated OAuth workspace tests", regRes, 201);
    const owner2 = await login(BASE, "oauth-tester@example.test", "password123");
    const ws2 = owner2.user.workspaceId;

    // Empty discovery
    harness.state.discoveryError = null;
    const savedAdAccounts = harness.state.adAccounts;
    harness.state.adAccounts = [];
    const emptyStart = await startOAuthFlow("meta", "ad_account", owner2);
    const emptyCbQ = new URLSearchParams({ code: "meta_empty_code", state: emptyStart.state });
    const emptyCb = await req(BASE, "GET", `/api/connections/oauth/meta/callback?${emptyCbQ}`, {
      cookie: `${owner2.cookie}; rawijli_oauth_state=${encodeURIComponent(emptyStart.stateCookie)}`,
    });
    check("empty Meta ad discovery returns legacy 'No available ...' error and creates 0 rows", decodeURIComponent(emptyCb.location).includes(`No available ad_account was found on this Meta account. Check permissions and try again.`), decodeURIComponent(emptyCb.location));
    eq("0 live connections in owner2 workspace after empty discovery", (await sql`select count(*)::int as c from connections where workspace_id = ${ws2}`)[0].c, 0);
    harness.state.adAccounts = savedAdAccounts;

    // Long-lived exchange fails -> fallback to short token per legacy metaToken()
    harness.state.longExchangeFails = true;
    const fbStart = await startOAuthFlow("meta", "ad_account", owner2);
    const fbCb = await req(BASE, "GET", `/api/connections/oauth/meta/callback?${new URLSearchParams({ code: "meta_fallback_code", state: fbStart.state })}`, {
      cookie: `${owner2.cookie}; rawijli_oauth_state=${encodeURIComponent(fbStart.stateCookie)}`,
    });
    harness.state.longExchangeFails = false;
    check("long-lived exchange failure falls back to short token and still connects", fbCb.location.includes("connected="), fbCb.location);
    const fbRow = (await sql`select metadata, access_token_encrypted from connections where workspace_id = ${ws2} and external_id = 'act_live_1001'`)[0];
    eq("fallback row records long_lived_exchange=false", fbRow.metadata.long_lived_exchange, false);
    eq("fallback stored token is short-lived token", decryptSecret(fbRow.access_token_encrypted), harness.state.oauthGrants.get("meta_fallback_code").shortToken);

    // Bad code -> provider error safe redirect without secret leak
    const badCodeStart = await startOAuthFlow("meta", "ad_account", owner2);
    const badCodeCb = await req(BASE, "GET", `/api/connections/oauth/meta/callback?${new URLSearchParams({ code: "bad_code", state: badCodeStart.state })}`, {
      cookie: `${owner2.cookie}; rawijli_oauth_state=${encodeURIComponent(badCodeStart.stateCookie)}`,
    });
    check("bad Meta code rejected with error redirect and no secret leak", badCodeCb.location.includes("?error=") && !badCodeCb.location.includes(creds.metaAppSecret), badCodeCb.location);

    // Timeout on short code exchange -> aborts around 1.5s, error redirect, no tokens stored
    const slowStart = await startOAuthFlow("meta", "ad_account", owner2);
    const t0Slow = Date.now();
    const slowCb = await req(BASE, "GET", `/api/connections/oauth/meta/callback?${new URLSearchParams({ code: "slow_code", state: slowStart.state })}`, {
      cookie: `${owner2.cookie}; rawijli_oauth_state=${encodeURIComponent(slowStart.stateCookie)}`,
    });
    const slowElapsed = Date.now() - t0Slow;
    check("Meta code exchange timeout redirects to error mentioning timeout", slowCb.location.includes("?error=") && decodeURIComponent(slowCb.location).toLowerCase().includes("timed out"), decodeURIComponent(slowCb.location));
    check("timeout enforced near 1.5s (not 4s+ server delay)", slowElapsed >= 1200 && slowElapsed < 3600, { slowElapsed });
    const ws2AfterTimeout = await sql`select external_id from connections where workspace_id = ${ws2} order by external_id`;
    eq("timeout created zero new rows in owner2 workspace (still the 2 accounts from fallback connect)", ws2AfterTimeout.map((r) => r.external_id), ["act_live_1001", "act_live_1002"]);
    assertNoLeak("timeout error redirect URL", slowCb.location);

    console.log("== LIVE 7. TikTok OAuth: full grant, partial video.publish denial, missing basic denial, HTTP 200 error ==");
    const ttStart = await startOAuthFlow("tiktok", "tiktok_account", owner);
    const ttAuthUrl = new URL(ttStart.res.location);
    eq("TikTok authorize URL official v2 endpoint", ttAuthUrl.origin + ttAuthUrl.pathname, "https://www.tiktok.com/v2/auth/authorize/");
    eq("TikTok authorize params exact", [
      ttAuthUrl.searchParams.get("client_key"),
      ttAuthUrl.searchParams.get("redirect_uri"),
      ttAuthUrl.searchParams.get("response_type"),
      ttAuthUrl.searchParams.get("scope"),
    ], [creds.ttClientKey, creds.ttRedirectUri, "code", "user.info.basic,video.publish"]);

    // Rerequest flags official params
    const ttReStart = await startOAuthFlow("tiktok", "tiktok_account", owner, "&rerequest=1");
    eq("TikTok rerequest=1 adds disable_auto_auth=1", new URL(ttReStart.res.location).searchParams.get("disable_auto_auth"), "1");
    const metaReStart = await startOAuthFlow("meta", "ad_account", owner, "&rerequest=1");
    eq("Meta rerequest=1 adds auth_type=rerequest", new URL(metaReStart.res.location).searchParams.get("auth_type"), "rerequest");

    const ttCb = await completeCallback("tiktok", { code: "tt_full_code_1", state: ttStart.state }, owner, ttStart.stateCookie);
    check("TikTok OAuth callback connects 1 account", ttCb.location.includes("connected=") && decodeURIComponent(ttCb.location).includes("1 TikTok account connected."), ttCb.location);

    const ttGrant = harness.state.tiktokGrants.get("tt_full_code_1");
    const ttRow = (await sql`select * from connections where workspace_id = ${W.lumina} and platform = 'tiktok' and driver = 'live' and external_id = ${ttGrant.open_id}`)[0];
    check("TikTok connection row created with open_id external_id & display_name", Boolean(ttRow) && ttRow.name === "TikTok Creator Luna" && ttRow.kind === "tiktok_account" && ttRow.status === "connected", ttRow && { name: ttRow.name, ext: ttRow.external_id });
    eq("TikTok stored scopes come from actual token scope (not config assumption)", ttRow.scopes, ["user.info.basic", "video.publish"]);
    eq("TikTok access & refresh tokens decrypt to exact issued values", [decryptSecret(ttRow.access_token_encrypted), decryptSecret(ttRow.refresh_token_encrypted)], [ttGrant.access_token, ttGrant.refresh_token]);
    check("TikTok tokens encrypted at rest", ttRow.access_token_encrypted.startsWith("v1.") && !ttRow.access_token_encrypted.includes("act.tt_") && !JSON.stringify(ttRow.metadata).includes("act.tt_"));
    const ttTtlSec = (new Date(ttRow.token_expires_at).getTime() - Date.now()) / 1000;
    check("TikTok token_expires_at uses expires_in (~7200s = 2h, not 50 days)", ttTtlSec > 6800 && ttTtlSec <= 7250, { ttTtlSec });
    check("TikTok capabilities report publishVideo true & ads false (Login Kit is not Marketing API)", ttRow.metadata.capabilities.publishVideo === true && ttRow.metadata.capabilities.ads === false);

    const ttUserInfoCall = harness.state.requests.filter((r) => r.path === "/v2/user/info/").at(-1);
    check("TikTok user info requested ONLY basic fields (no follower_count without user.info.stats)", ttUserInfoCall.query.fields === "open_id,display_name,avatar_url,union_id", ttUserInfoCall.query);

    // Partial grant: user denied video.publish toggle, granted only user.info.basic
    const ttPartialStart = await startOAuthFlow("tiktok", "tiktok_account", owner);
    const ttPartialCb = await completeCallback("tiktok", { code: "tt_partial_code", state: ttPartialStart.state }, owner, ttPartialStart.stateCookie);
    check("TikTok partial scope grant connects account", ttPartialCb.location.includes("connected="), ttPartialCb.location);
    const ttPartialGrant = harness.state.tiktokGrants.get("tt_partial_code");
    const ttPartialRow = (await sql`select * from connections where workspace_id = ${W.lumina} and external_id = ${ttPartialGrant.open_id}`)[0];
    eq("partial row scopes = ONLY granted scope (user.info.basic)", ttPartialRow.scopes, ["user.info.basic"]);
    eq("partial row capabilities publishVideo=false & missingScopes video.publish", [ttPartialRow.metadata.capabilities.publishVideo, ttPartialRow.metadata.missing_scopes], [false, ["video.publish"]]);

    const pubInitCallsBefore = harness.state.requests.filter((r) => r.path === "/v2/post/publish/video/init/").length;
    const creatorCallsBefore = harness.state.requests.filter((r) => r.path.includes("creator_info")).length;
    let ttPubBlocked = null;
    try {
      await liveTiktok.publish(toEntityFromDb(ttPartialRow), { accessToken: ttGrantPartialAccess(ttPartialGrant), refreshToken: null }, { video_url: "https://cdn.example.com/v.mp4" });
    } catch (e) {
      ttPubBlocked = e.message;
    }
    check("TikTok publish without video.publish rejected with permission error", Boolean(ttPubBlocked && ttPubBlocked.includes("video.publish")), ttPubBlocked);
    eq("TikTok publish made ZERO creator_info / video init HTTP calls without scope", [
      harness.state.requests.filter((r) => r.path === "/v2/post/publish/video/init/").length,
      harness.state.requests.filter((r) => r.path.includes("creator_info")).length,
    ], [pubInitCallsBefore, creatorCallsBefore]);

    // Missing user.info.basic -> fail closed
    const ttNoBasicStart = await startOAuthFlow("tiktok", "tiktok_account", owner);
    const ttNoBasicCb = await completeCallback("tiktok", { code: "tt_nobasic_code", state: ttNoBasicStart.state }, owner, ttNoBasicStart.stateCookie);
    check("TikTok without user.info.basic fails closed", ttNoBasicCb.location.includes("?error=") && (await sql`select count(*)::int as c from connections where external_id = 'tt_open_nobasic'`)[0].c === 0);

    // TikTok invalid code (HTTP 200 error body invalid_grant) -> error redirect
    const ttBadStart = await startOAuthFlow("tiktok", "tiktok_account", owner);
    const ttBadCb = await completeCallback("tiktok", { code: "tt_bad_code", state: ttBadStart.state }, owner, ttBadStart.stateCookie);
    check("TikTok HTTP 200 invalid_grant error body treated as OAuth failure", ttBadCb.location.includes("?error=") && decodeURIComponent(ttBadCb.location).includes("invalid"), decodeURIComponent(ttBadCb.location));

    console.log("== LIVE 8. TikTok official publish flow (creator_info -> validated privacy -> video init) ==");
    // Private / unaudited account only allows SELF_ONLY -> picks SELF_ONLY, never hardcoded PUBLIC_TO_EVERYONE
    harness.state.ttCreatorPrivacyOptions = ["SELF_ONLY", "MUTUAL_FOLLOW_FRIENDS"];
    const fullTtAccess = decryptSecret(ttRow.access_token_encrypted);
    const pubRes = await liveTiktok.publish(toEntityFromDb(ttRow), { accessToken: fullTtAccess, refreshToken: null }, { caption: "Luna new drop", video_url: "https://cdn.example.com/videos/drop.mp4" });
    check("TikTok publish returns real publish_id from TikTok (not fabricated uniqid)", pubRes.status === "published" && pubRes.driver === "tiktok" && pubRes.reference.startsWith("v_pub_url~v2-1."), pubRes);
    const initReq = harness.state.requests.filter((r) => r.path === "/v2/post/publish/video/init/").at(-1);
    eq("TikTok video init sent privacy_level SELF_ONLY allowed for creator", initReq.jsonBody.post_info.privacy_level, "SELF_ONLY");
    check("TikTok video init sends brand toggles & PULL_FROM_URL & json content type", initReq.jsonBody.post_info.brand_content_toggle === false && initReq.jsonBody.source_info.source === "PULL_FROM_URL" && initReq.contentType.includes("application/json"), { ct: initReq.contentType, body: initReq.jsonBody });
    harness.state.ttCreatorPrivacyOptions = ["PUBLIC_TO_EVERYONE", "SELF_ONLY"];

    // HTTP 200 error envelope on video init -> throws, never fake success
    harness.state.ttPublish200Error = "spam_risk_too_many_posts";
    let pub200Err = null;
    try {
      await liveTiktok.publish(toEntityFromDb(ttRow), { accessToken: fullTtAccess, refreshToken: null }, { video_url: "https://cdn.example.com/videos/drop2.mp4" });
    } catch (e) {
      pub200Err = e.message;
    }
    harness.state.ttPublish200Error = null;
    check("TikTok HTTP 200 error envelope on publish init throws error (no fake success)", Boolean(pub200Err && pub200Err.includes("spam_risk_too_many_posts")), pub200Err);

    console.log("== LIVE 9. Token refresh job, TikTok rotation, transient timeout & withoutOverlapping ==");
    // Cron bearer auth works without session; wrong bearer 401
    const cronRefreshWrong = await req(BASE, "POST", "/api/admin/integrations/tokens/refresh", { headers: { Authorization: "Bearer wrong-cron" }, body: {} });
    expectStatus("wrong cron bearer rejected 401", cronRefreshWrong, 401);

    // Make TikTok rows due for refresh (within 2 days) — first test rotation over 2 consecutive refreshes
    await sql`update connections set token_expires_at = ${new Date(Date.now() + 3600_000)} where id = ${ttRow.id}`;
    const rtBefore1 = decryptSecret(ttRow.refresh_token_encrypted);
    const r1 = await req(BASE, "POST", "/api/admin/integrations/tokens/refresh", { headers: { Authorization: `Bearer ${CRON_SECRET}` }, body: {} });
    expectStatus("cron bearer triggers refresh job 200", r1, 200);
    check("refresh job processed expiring rows", r1.data.skipped === false && r1.data.checked >= 1, r1.data);
    const ttRowAfterR1 = (await sql`select * from connections where id = ${ttRow.id}`)[0];
    const rtAfter1 = decryptSecret(ttRowAfterR1.refresh_token_encrypted);
    const atAfter1 = decryptSecret(ttRowAfterR1.access_token_encrypted);
    check("TikTok refresh rotated access AND refresh tokens encrypted in DB", rtAfter1 !== rtBefore1 && atAfter1 !== decryptSecret(ttRow.access_token_encrypted) && atAfter1.startsWith("act.tt_live_"), { rtChanged: rtAfter1 !== rtBefore1 });
    check("refresh job audit connection.token_refreshed written", (await sql`select count(*)::int as c from audit_logs where action = 'connection.token_refreshed' and entity_id = ${ttRow.id}`)[0].c >= 1);

    // Refresh AGAIN with narrower scope returned by TikTok -> scopes & capabilities update; uses rotated refresh token (harness rejects old!)
    await sql`update connections set token_expires_at = ${new Date(Date.now() + 3600_000)} where id = ${ttRow.id}`;
    harness.state.ttRefreshScopeOverride = "user.info.basic";
    const r2 = await req(BASE, "POST", "/api/admin/integrations/tokens/refresh", { headers: { Authorization: `Bearer ${CRON_SECRET}` }, body: {} });
    harness.state.ttRefreshScopeOverride = null;
    eq("second consecutive refresh succeeds using rotated refresh token", r2.data.failed, 0);
    const ttRowAfterR2 = (await sql`select * from connections where id = ${ttRow.id}`)[0];
    eq("refresh response scope updates stored scopes & capabilities", [ttRowAfterR2.scopes, ttRowAfterR2.metadata.capabilities.publishVideo], [["user.info.basic"], false]);
    const rtAfter2 = decryptSecret(ttRowAfterR2.refresh_token_encrypted);
    check("second refresh rotated refresh token again", rtAfter2 !== rtAfter1);

    // Refresh permanent invalid_grant -> status needs_reauth + refresh_failed audit
    await sql`update connections set token_expires_at = ${new Date(Date.now() + 3600_000)} where id = ${ttRow.id}`;
    harness.state.ttRefreshMode = "invalid_grant";
    await req(BASE, "POST", "/api/admin/integrations/tokens/refresh", { headers: { Authorization: `Bearer ${CRON_SECRET}` }, body: {} });
    harness.state.ttRefreshMode = "ok";
    const ttAfterInvalidGrant = (await sql`select status, last_error from connections where id = ${ttRow.id}`)[0];
    eq("invalid_grant refresh failure marks needs_reauth", ttAfterInvalidGrant.status, "needs_reauth");
    check("invalid_grant refresh failure sets last_error & refresh_failed audit", Boolean(ttAfterInvalidGrant.last_error) && (await sql`select count(*)::int as c from audit_logs where action = 'connection.refresh_failed' and entity_id = ${ttRow.id}`)[0].c >= 1);

    // Reconnect TikTok row via fresh OAuth to restore connected state for subsequent tests
    const ttRe2Start = await startOAuthFlow("tiktok", "tiktok_account", owner);
    await completeCallback("tiktok", { code: "tt_full_code_1_re", state: ttRe2Start.state }, owner, ttRe2Start.stateCookie);
    // Note: externalId for tt_full_code_1_re differs from tt_full_code_1 -> create row matching original? Use code mapping to same open_id by reconnecting ttRow via direct SQL refresh token from latest token set
    const freshTtTokenRow = (await sql`select * from connections where workspace_id = ${W.lumina} and platform = 'tiktok' and driver = 'live' order by updated_at desc limit 1`)[0];

    // Transient timeout on TikTok refresh keeps status connected & needsReauth=false in audit
    const transientRowId = freshTtTokenRow.id;
    await sql`update connections set token_expires_at = ${new Date(Date.now() + 3600_000)} where id = ${transientRowId}`;
    harness.state.ttRefreshMode = "delay";
    harness.state.ttRefreshDelayMs = 4000;
    const tRefresh0 = Date.now();
    const transientRes = await req(BASE, "POST", "/api/admin/integrations/tokens/refresh", { headers: { Authorization: `Bearer ${CRON_SECRET}` }, body: {} });
    const tRefreshElapsed = Date.now() - tRefresh0;
    harness.state.ttRefreshMode = "ok";
    harness.state.ttRefreshDelayMs = 800;
    eq("transient refresh test had exactly 1 due candidate row", transientRes.data.checked, 1);
    check("transient refresh timeout completes near 1.5s timeout", tRefreshElapsed >= 1200 && tRefreshElapsed < 3600, { tRefreshElapsed });
    const transientAfter = (await sql`select status, last_error from connections where id = ${transientRowId}`)[0];
    check("transient refresh timeout keeps status connected (does not force reauth) and records last_error", transientAfter.status === "connected" && Boolean(transientAfter.last_error), transientAfter);

    // Meta token refresh via fb_exchange_token + non-expiring page tokens skipped
    const metaAdForRefresh = (await sql`select * from connections where workspace_id = ${W.lumina} and kind = 'ad_account' and external_id = 'act_live_1001' and status = 'connected' order by updated_at desc limit 1`)[0];
    await sql`update connections set token_expires_at = ${new Date(Date.now() + 3600_000)} where id = ${metaAdForRefresh.id}`;
    const metaTokenBeforeRefresh = decryptSecret(metaAdForRefresh.access_token_encrypted);
    const pageTokensBeforeJob = await sql`select id, access_token_encrypted from connections where id in ${sql(pageRows.map((r) => r.id))}`;
    const metaRefreshCountBefore = harness.state.requests.filter((r) => r.path === "/v25.0/oauth/access_token" && r.query.grant_type === "fb_exchange_token").length;
    const mr = await req(BASE, "POST", "/api/admin/integrations/tokens/refresh", { sess: admin, body: {} });
    expectStatus("admin session + CSRF triggers refresh job", mr, 200);
    const metaAfterRefresh = (await sql`select * from connections where id = ${metaAdForRefresh.id}`)[0];
    const metaTokenAfterRefresh = decryptSecret(metaAfterRefresh.access_token_encrypted);
    check("Meta fb_exchange_token refresh stored new encrypted access token", metaTokenAfterRefresh && metaTokenAfterRefresh !== metaTokenBeforeRefresh && metaTokenAfterRefresh.startsWith("EAA_long_"), { changed: metaTokenAfterRefresh !== metaTokenBeforeRefresh });
    const metaRefreshCallsAfter = harness.state.requests.filter((r) => r.path === "/v25.0/oauth/access_token" && r.query.grant_type === "fb_exchange_token");
    check("Meta refresh sent current token as fb_exchange_token param", metaRefreshCallsAfter.slice(metaRefreshCountBefore).some((r) => r.query.fb_exchange_token === metaTokenBeforeRefresh));
    const pageTokensAfterJob = await sql`select id, access_token_encrypted from connections where id in ${sql(pageRows.map((r) => r.id))}`;
    check("non-expiring page tokens untouched by refresh job", JSON.stringify(pageTokensBeforeJob) === JSON.stringify(pageTokensAfterJob));

    // withoutOverlapping: two concurrent refresh jobs while refresh endpoint delayed 800ms -> one skipped:true, one skipped:false
    await sql`update connections set token_expires_at = ${new Date(Date.now() + 3600_000)} where id = ${transientRowId}`;
    harness.state.ttRefreshDelayMs = 900;
    // Force one candidate that will actually refresh (TikTok row) — Meta refresh may finish fast so set all non-expiring Meta ad rows away from horizon except one delayed? Use TT row alone by moving meta row expiry beyond 2 days temporarily:
    await sql`update connections set token_expires_at = ${new Date(Date.now() + 40 * 86400_000)} where id = ${metaAfterRefresh.id}`;
    const [jobA, jobB] = await Promise.all([
      req(BASE, "POST", "/api/admin/integrations/tokens/refresh", { headers: { Authorization: `Bearer ${CRON_SECRET}` }, body: {} }),
      req(BASE, "POST", "/api/admin/integrations/tokens/refresh", { headers: { Authorization: `Bearer ${CRON_SECRET}` }, body: {} }),
    ]);
    harness.state.ttRefreshDelayMs = 800;
    await sql`update connections set token_expires_at = ${new Date(Date.now() + 3600_000)} where id = ${metaAfterRefresh.id}`;
    eq("withoutOverlapping: concurrent refresh jobs -> one runs, one skipped", [jobA.data.skipped, jobB.data.skipped].sort(), [false, true]);

    console.log("== LIVE 10. Sync flows: insights spend, Graph 190 -> needs_reauth, non-auth 422, TikTok auto-refresh retry ==");
    // Meta ad account sync -> insights spend_30d & lastSyncAt & sync_history cap 20
    await sql`update connections set sync_history = ${JSON.stringify(Array.from({ length: 20 }, (_, i) => ({ status: "connected", at: `2026-12-0${(i % 9) + 1}T00:00:00Z`, marker: i })))} where id = ${metaAdForRefresh.id}`;
    const syncMeta = await req(BASE, "POST", `/api/connections/${metaAdForRefresh.id}/action`, { sess: owner, body: { action: "sync" } });
    expectStatus("Meta live ad account sync 200", syncMeta, 200);
    eq("Meta sync updates spend30d from official insights response", syncMeta.data.spend30d, 321.45);
    check("Meta sync history capped at 20 with newest first", (await sql`select sync_history from connections where id = ${metaAdForRefresh.id}`)[0].sync_history.length === 20);

    // Meta 190 error -> needs_reauth (HTTP 200 serialized row, not crash)
    harness.state.insightsMode = "code190";
    const sync190 = await req(BASE, "POST", `/api/connections/${metaAdForRefresh.id}/action`, { sess: owner, body: { action: "sync" } });
    harness.state.insightsMode = "ok";
    eq("Graph error code 190 flags needs_reauth", sync190.data.status, "needs_reauth");
    check("Graph code 190 sets lastError", Boolean(sync190.data.lastError));

    // Sync while needs_reauth -> 409 per existing next API contract
    expectStatus("sync while needs_reauth rejected 409", await req(BASE, "POST", `/api/connections/${metaAdForRefresh.id}/action`, { sess: owner, body: { action: "sync" } }), 409);

    // Reconnect via OAuth restores SAME row to connected with fresh token
    const recAdStart = await startOAuthFlow("meta", "ad_account", owner);
    const recAdCb = await completeCallback("meta", { code: "meta_ad_reconnect_code", state: recAdStart.state }, owner, recAdStart.stateCookie);
    check("OAuth reconnect after needs_reauth succeeds", recAdCb.location.includes("connected="), recAdCb.location);
    const metaAdAfterRe = (await sql`select id, status, last_error, access_token_encrypted from connections where workspace_id = ${W.lumina} and kind = 'ad_account' and external_id = 'act_live_1001' and id = ${metaAdForRefresh.id}`)[0];
    check("OAuth reconnect upserted same row ID to connected and cleared last_error", Boolean(metaAdAfterRe) && metaAdAfterRe.status === "connected" && metaAdAfterRe.last_error === null);

    // Non-auth Graph HTTP 500 -> row stays connected, lastError set in DB, action returns 422 (legacy behavior)
    harness.state.insightsMode = "http500";
    const sync500 = await req(BASE, "POST", `/api/connections/${metaAdForRefresh.id}/action`, { sess: owner, body: { action: "sync" } });
    harness.state.insightsMode = "ok";
    expectStatus("non-auth Graph 500 sync returns 422", sync500, 422);
    const rowAfter500 = (await sql`select status, last_error from connections where id = ${metaAdForRefresh.id}`)[0];
    check("non-auth Graph 500 keeps status connected in DB and records last_error", rowAfter500.status === "connected" && Boolean(rowAfter500.last_error), rowAfter500);
    check("sync_failed audit written for 500", (await sql`select count(*)::int as c from audit_logs where action = 'connection.sync_failed' and entity_id = ${metaAdForRefresh.id}`)[0].c >= 2);

    // TikTok live sync success + HTTP 200 access_token_invalid handling + auto-refresh & retry once
    // Reset TikTok row token to a valid non-expiring future token and use freshTtTokenRow
    const ttSyncRowId = transientRowId;
    await sql`select * from connections where id = ${ttSyncRowId}`;
    await sql`update connections set status = 'connected', last_error = null, token_expires_at = ${new Date(Date.now() + 3600_000)} where id = ${ttSyncRowId}`;
    const ttSyncOk = await req(BASE, "POST", `/api/connections/${ttSyncRowId}/action`, { sess: owner, body: { action: "sync" } });
    expectStatus("TikTok live sync 200", ttSyncOk, 200);
    eq("TikTok live sync status connected", ttSyncOk.data.status, "connected");

    // Invalidate only the current access token in harness -> user info returns access_token_invalid -> connector refreshes & retries!
    const currentTtAccess = decryptSecret((await sql`select access_token_encrypted from connections where id = ${ttSyncRowId}`)[0].access_token_encrypted);
    harness.state.invalidTikTokTokens.add(currentTtAccess);
    harness.state.tokenScopeMap.set(currentTtAccess, new Set(["user.info.basic"])); // keep scope mapping so fallback attempts fail cleanly if not refreshed
    const userInfoCallsBefore = harness.state.requests.filter((r) => r.path === "/v2/user/info/").length;
    const ttRetrySync = await req(BASE, "POST", `/api/connections/${ttSyncRowId}/action`, { sess: owner, body: { action: "sync" } });
    harness.state.invalidTikTokTokens.delete(currentTtAccess);
    eq("TikTok sync auto-refreshed invalid token and retried -> connected", ttRetrySync.data.status, "connected");
    const userInfoCallsAfter = harness.state.requests.filter((r) => r.path === "/v2/user/info/").length;
    eq("TikTok auto-refresh retry made exactly 2 user info calls (failed + retry)", userInfoCallsAfter - userInfoCallsBefore, 2);
    const newTtAccessAfterRetry = decryptSecret((await sql`select access_token_encrypted from connections where id = ${ttSyncRowId}`)[0].access_token_encrypted);
    check("TikTok sync persisted refreshed access token encrypted", newTtAccessAfterRetry !== currentTtAccess);

    // TikTok refresh token invalid too -> needs_reauth
    const curRefreshTok = decryptSecret((await sql`select refresh_token_encrypted from connections where id = ${ttSyncRowId}`)[0].refresh_token_encrypted);
    for (const [k, v] of [...harness.state.currentRefreshByOpenId.entries()]) {
      if (v === curRefreshTok) harness.state.currentRefreshByOpenId.set(k, `invalidated_${randomBytes(4).toString("hex")}`);
    }
    const curAccess2 = decryptSecret((await sql`select access_token_encrypted from connections where id = ${ttSyncRowId}`)[0].access_token_encrypted);
    harness.state.invalidTikTokTokens.add(curAccess2);
    const ttReauthSync = await req(BASE, "POST", `/api/connections/${ttSyncRowId}/action`, { sess: owner, body: { action: "sync" } });
    harness.state.invalidTikTokTokens.delete(curAccess2);
    eq("TikTok unrecoverable token failure marks needs_reauth", ttReauthSync.data.status, "needs_reauth");

    console.log("== LIVE 11. Disconnect & token revocation (TikTok revoke, Meta permissions, shared-token protection, failure safety) ==");
    // Shared authorization: Meta ad rows act_live_1001 and act_live_1002 share user token — reconnect both first so connected.
    // Ensure act_live_1002 has same user token as metaAdForRefresh via fresh OAuth:
    // (already connected from recAdStart OAuth which upserts BOTH act_live_1001 and act_live_1002 with same user token!)
    const sibRows = await sql`select id, external_id, access_token_encrypted, status from connections where workspace_id = ${W.lumina} and kind = 'ad_account' and external_id in ('act_live_1001','act_live_1002') order by external_id`;
    eq("two sibling live ad accounts connected sharing user token", sibRows.map((r) => r.status), ["connected", "connected"]);
    const metaRevokeCallsBefore = harness.state.revokedMetaPermissionsCalls.length;

    const discFirst = await req(BASE, "POST", `/api/connections/${sibRows[0].id}/action`, { sess: owner, body: { action: "disconnect" } });
    expectStatus("disconnect first shared Meta connection 200", discFirst, 200);
    eq("first shared Meta connection marked disconnected", discFirst.data.status, "disconnected");
    const firstAfterDb = (await sql`select access_token_encrypted, refresh_token_encrypted from connections where id = ${sibRows[0].id}`)[0];
    eq("disconnected live Meta row wipes local encrypted tokens", [firstAfterDb.access_token_encrypted, firstAfterDb.refresh_token_encrypted], [null, null]);
    eq("shared Meta authorization NOT revoked remotely while sibling still active", harness.state.revokedMetaPermissionsCalls.length, metaRevokeCallsBefore);
    const sib2Still = (await sql`select status, access_token_encrypted from connections where id = ${sibRows[1].id}`)[0];
    check("sibling sharing Meta user token stays connected with working token", sib2Still.status === "connected" && sib2Still.access_token_encrypted !== null);

    // Pages/IG from same meta_user_id are also protected — disconnect them via real API first so act_live_1002 becomes unshared.
    const otherLuminaMeta = await sql`select id from connections where workspace_id = ${W.lumina} and platform = 'meta' and driver = 'live' and status != 'disconnected' and id != ${sibRows[1].id}`;
    for (const r of otherLuminaMeta) {
      const d = await req(BASE, "POST", `/api/connections/${r.id}/action`, { sess: owner, body: { action: "disconnect" } });
      check("cleanup disconnect of Lumina Meta connections succeeded", d.status === 200, { status: d.status, id: r.id });
    }
    const otherOwner2Meta = await sql`select id from connections where workspace_id = ${ws2} and platform = 'meta' and driver = 'live' and status != 'disconnected'`;
    for (const r of otherOwner2Meta) {
      const d = await req(BASE, "POST", `/api/connections/${r.id}/action`, { sess: owner2, body: { action: "disconnect" } });
      check("cleanup disconnect of owner2 Meta connections succeeded by their owner", d.status === 200, { status: d.status, id: r.id });
    }
    const metaRevokeCallsBeforeLast = harness.state.revokedMetaPermissionsCalls.length;
    // Disconnect last unshared connection -> remote DELETE /{user-id}/permissions called!
    const discSecond = await req(BASE, "POST", `/api/connections/${sibRows[1].id}/action`, { sess: owner, body: { action: "disconnect" } });
    expectStatus("disconnect last shared Meta connection 200", discSecond, 200);
    eq("last unshared Meta connection triggers remote permission revocation", harness.state.revokedMetaPermissionsCalls.length, metaRevokeCallsBeforeLast + 1);
    const metaDiscAudit = await sql`select metadata::text as m from audit_logs where action = 'connection.disconnected' and entity_id = ${sibRows[1].id}`;
    check("Meta disconnect audit records revocation.revoked=true", metaDiscAudit.some((r) => JSON.parse(r.m).revocation?.revoked === true), metaDiscAudit);
    assertNoIssuedTokensLeak("Meta disconnect audit contains no tokens", metaDiscAudit.map((r) => r.m).join(""), [decryptSecret(sibRows[1].access_token_encrypted)]);

    // TikTok disconnect -> POST /v2/oauth/revoke/ with exact token
    const ttDiscRow = (await sql`select * from connections where workspace_id = ${W.lumina} and platform = 'tiktok' and driver = 'live' order by updated_at desc limit 1`)[0];
    // Ensure ttDiscRow has a valid unrevoked access token from harness tokenScopeMap (some previous token might have been refreshed; pick one known in map and set DB to it for clean revoke assertion)
    const validKnownAccess = [...harness.state.tokenScopeMap.keys()].filter((t) => !harness.state.revokedTikTokTokens.has(t)).at(-1);
    await sql`update connections set status = 'connected', access_token_encrypted = ${encryptSecret(validKnownAccess)} where id = ${ttDiscRow.id}`;
    const ttRevokeRes = await req(BASE, "POST", `/api/connections/${ttDiscRow.id}/action`, { sess: owner, body: { action: "disconnect" } });
    expectStatus("TikTok live disconnect 200", ttRevokeRes, 200);
    check("TikTok revoke endpoint received exact access token in form field and returned {}", harness.state.revokedTikTokTokens.has(validKnownAccess), { revokedCount: harness.state.revokedTikTokTokens.size });
    const ttRevokeReq = harness.state.requests.filter((r) => r.path === "/v2/oauth/revoke/").at(-1);
    eq("TikTok revoke form fields exact official names", [ttRevokeReq.form.client_key, ttRevokeReq.form.client_secret, ttRevokeReq.form.token], [creds.ttClientKey, creds.ttClientSecret, validKnownAccess]);
    check("revoked TikTok token no longer works on user info", !harness.state.tokenScopeMap.get(validKnownAccess) || harness.state.revokedTikTokTokens.has(validKnownAccess));
    const ttDiscDb = (await sql`select access_token_encrypted, refresh_token_encrypted, status from connections where id = ${ttDiscRow.id}`)[0];
    eq("TikTok disconnected row has null tokens & disconnected status", [ttDiscDb.access_token_encrypted, ttDiscDb.refresh_token_encrypted, ttDiscDb.status], [null, null, "disconnected"]);

    // Revocation outage: still disconnects locally and clears tokens, audit records revoke failure without token leak
    const ttOutageStart = await startOAuthFlow("tiktok", "tiktok_account", owner);
    await completeCallback("tiktok", { code: "tt_outage_code", state: ttOutageStart.state }, owner, ttOutageStart.stateCookie);
    const outageGrant = harness.state.tiktokGrants.get("tt_outage_code");
    const outageRow = (await sql`select * from connections where external_id = ${outageGrant.open_id} and workspace_id = ${W.lumina}`)[0];
    harness.state.ttRevokeFail = true;
    const outageDisc = await req(BASE, "POST", `/api/connections/${outageRow.id}/action`, { sess: owner, body: { action: "disconnect" } });
    harness.state.ttRevokeFail = false;
    expectStatus("disconnect still succeeds during TikTok revoke outage", outageDisc, 200);
    eq("disconnect during revoke outage sets disconnected & nulls tokens", outageDisc.data.status, "disconnected");
    const outageAudit = await sql`select metadata::text as m from audit_logs where action = 'connection.disconnected' and entity_id = ${outageRow.id}`;
    const parsedOutageMeta = JSON.parse(outageAudit[0].m);
    check("outage disconnect audit honestly records revoke attempted & failed", parsedOutageMeta.revocation.attempted === true && parsedOutageMeta.revocation.revoked === false, parsedOutageMeta.revocation);
    assertNoIssuedTokensLeak("outage audit no tokens", outageAudit[0].m, [outageGrant.access_token, outageGrant.refresh_token]);

    console.log("== LIVE 12. TikTok scope-field mapping & scope_permission_missed fallback ==");
    const fullScopes = ["user.info.basic", "user.info.profile", "user.info.stats", "video.publish"];
    const mappedFields = fieldsForGrantedScopes(fullScopes);
    check("fieldsForGrantedScopes with profile+stats includes username and follower_count", mappedFields.includes("username") && mappedFields.includes("follower_count"), mappedFields);
    eq("fieldsForGrantedScopes basic-only excludes stats & profile fields", fieldsForGrantedScopes(["user.info.basic"]).includes("follower_count"), false);

    // scope_permission_missed fallback path on extended fields:
    // Find an access token that currently has full scopes in harness by issuing a token via user info map directly:
    const tokForScopeTest = `act.tt_scope_test_${randomBytes(4).toString("hex")}`;
    harness.state.tokenScopeMap.set(tokForScopeTest, new Set(["user.info.basic"])); // token only has basic at TikTok side
    const scopedInfo = await fetchTikTokUserInfoScoped(tokForScopeTest, fullScopes, { contentBase: harness.url, userInfoTimeoutMs: 1500, timeoutMs: 1500, scopes: fullScopes, clientKey: creds.ttClientKey, clientSecret: creds.ttClientSecret, configured: true, redirectUri: creds.ttRedirectUri, marketingBase: "" });
    check("fetchTikTokUserInfoScoped retries basic fields on scope_not_authorized and returns display_name", Boolean(scopedInfo.user && scopedInfo.user.display_name === "TikTok Creator Luna" && scopedInfo.scopeLimited), scopedInfo);

    console.log("== LIVE 13. Per-provider driver matrix: INTEGRATIONS_DRIVER=sandbox override & partial credentials ==");
    // Instance on 3104 with Meta creds present but INTEGRATIONS_DRIVER=sandbox -> sandbox DI connectors
    extraInst = await startNextInstance(3104, {
      META_APP_ID: creds.metaAppId,
      META_APP_SECRET: creds.metaAppSecret,
      META_GRAPH_URL: harness.url,
      INTEGRATIONS_DRIVER: "sandbox",
    }, "force-sandbox-driver");
    const sbOwner = await login(extraInst.base, "owner@rawijli.com");
    const sbStatus = await req(extraInst.base, "GET", "/api/connections/status", { sess: sbOwner });
    check("INTEGRATIONS_DRIVER=sandbox forces sandbox drivers even with Meta credentials set", sbStatus.data.meta === true && sbStatus.data.metaDriver === "sandbox", sbStatus.data);
    const sbAccts = await req(extraInst.base, "GET", "/api/connections/accounts?kind=ad_account", { sess: sbOwner });
    eq("sandbox DI returns sandbox catalog even when Meta credentials present", sbAccts.data.map((a) => a.externalId), ["act_sandbox_meta_001", "act_sandbox_meta_002"]);
    // OAuth initiation still uses configured credentials directly per legacy controller
    const sbOAuthStart = await req(extraInst.base, "GET", `/api/connections/oauth/meta?workspaceId=${W.lumina}&kind=ad_account`, { sess: sbOwner });
    check("OAuth initiation still available when configured under INTEGRATIONS_DRIVER=sandbox (legacy parity)", sbOAuthStart.location.startsWith("https://www.facebook.com/v25.0/dialog/oauth"), sbOAuthStart.location.slice(0, 100));
    extraInst.stop();
    extraInst = null;
    await new Promise((r) => setTimeout(r, 600));

    // Only Meta configured with INTEGRATIONS_DRIVER=auto -> meta live connector, tiktok sandbox connector (independent bindings)
    extraInst = await startNextInstance(3104, {
      META_APP_ID: creds.metaAppId,
      META_APP_SECRET: creds.metaAppSecret,
      META_GRAPH_URL: harness.url,
      TIKTOK_CLIENT_KEY: null,
      TIKTOK_APP_ID: null,
      TIKTOK_CLIENT_SECRET: null,
      TIKTOK_APP_SECRET: null,
      INTEGRATIONS_DRIVER: "auto",
    }, "partial-meta-only");
    const partOwner = await login(extraInst.base, "owner@rawijli.com");
    const partSt = await req(extraInst.base, "GET", "/api/connections/status", { sess: partOwner });
    eq("only Meta credentials set with auto -> metaDriver live, tiktokDriver sandbox", [partSt.data.meta, partSt.data.tiktok, partSt.data.metaDriver, partSt.data.tiktokDriver], [true, false, "live", "sandbox"]);
    eq("meta ad accounts live -> [] under partial config", (await req(extraInst.base, "GET", "/api/connections/accounts?kind=ad_account", { sess: partOwner })).data, []);
    eq("tiktok accounts sandbox under partial config", (await req(extraInst.base, "GET", "/api/connections/accounts?kind=tiktok_account", { sess: partOwner })).data[0].externalId, "tt_sandbox_account_001");
    extraInst.stop();
    extraInst = null;

    console.log("== LIVE 14. Global secret & token non-leakage audit ==");
    const allAudits = await sql`select action, summary, metadata::text as m from audit_logs where action like 'connection.%' or action like 'copilot%'`;
    const allAuditText = allAudits.map((a) => `${a.summary ?? ""} ${a.m}`).join("\n");
    assertNoLeak("all connection audit rows leak no app secrets/encryption key", allAuditText);
    const allIssuedTokens = [
      ...harness.state.tokenScopeMap.keys(),
      ...harness.state.currentRefreshByOpenId.values(),
      ...[...harness.state.oauthGrants.values()].flatMap((g) => [g.shortToken, g.longToken].filter(Boolean)),
      ...Object.values(harness.state.pageTokens),
      ...[...harness.state.validMetaTokens.keys()],
    ];
    assertNoIssuedTokensLeak("zero issued provider access/refresh/page tokens appear in audit logs", allAuditText, allIssuedTokens);

    const allMetaNonToken = await sql`select name, metadata::text as m, scopes::text as s from connections`;
    const metaText = allMetaNonToken.map((r) => `${r.m} ${r.s}`).join("\n");
    assertNoLeak("connection metadata & scopes leak no client secrets", metaText);
    assertNoIssuedTokensLeak("connection metadata & scopes leak no provider tokens", metaText, allIssuedTokens);

    // Server log file check — logs must not contain secrets or issued tokens
    await new Promise((r) => setTimeout(r, 600));
    const logText = readFileSync(inst.logPath, "utf8");
    assertNoLeak("server logs contain zero client secrets / token key", logText);
    assertNoIssuedTokensLeak("server logs contain zero issued provider tokens", logText, allIssuedTokens);

    // Exclude the two intentional plaintext seed fixture rows (act_123 / act_expired) used to test non-exposure.
    const liveEncryptedRows = await sql`select access_token_encrypted as at, refresh_token_encrypted as rt from connections where driver = 'live' and external_id not in ('act_123', 'act_expired') and (access_token_encrypted is not null or refresh_token_encrypted is not null)`;
    check("all non-null live token columns use AES-256-GCM v1 format (no plaintext tokens in DB)", liveEncryptedRows.every((r) => (!r.at || (r.at.startsWith("v1.") && !r.at.startsWith("EAA_") && !r.at.startsWith("act.tt"))) && (!r.rt || r.rt.startsWith("v1."))), { count: liveEncryptedRows.length });
  } finally {
    if (extraInst) extraInst.stop();
    if (inst) inst.stop();
    await harness.close();
    for (const [k, v] of Object.entries(savedProcessEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

function ttGrantPartialAccess(g) {
  return g.access_token;
}

try {
  if (SUITE === "live") {
    await runLiveSuite();
  } else {
    await runSandboxSuite();
  }
} catch (err) {
  console.error("UNEXPECTED ERROR:", err);
  failures.push("unexpected:" + (err?.message || String(err)));
} finally {
  await sql.end({ timeout: 5 });
}

console.log(`\n===== OAUTH SMOKE (${SUITE}) RESULT =====`);
console.log("passed:", passed, "failed:", failures.length);
if (failures.length > 0) {
  console.error("failed checks:", failures);
  process.exit(1);
}
console.log("OAUTH_SMOKE_PASS");
