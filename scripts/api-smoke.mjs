import postgres from "postgres";
import { createHash } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { assertSafeTestDatabaseUrl } from "./test-db-guard.mjs";

const BASE = process.env.SMOKE_BASE ?? "http://127.0.0.1:3100";
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("DATABASE_URL required");
assertSafeTestDatabaseUrl(DATABASE_URL);
const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => {} });

const U = {
  owner: "10000000-0000-4000-8000-000000000001",
  marcus: "10000000-0000-4000-8000-000000000002",
  jonas: "10000000-0000-4000-8000-000000000003",
  leila: "10000000-0000-4000-8000-000000000004",
  owen: "10000000-0000-4000-8000-000000000005",
  admin: "10000000-0000-4000-8000-000000000006",
};
const P = {
  leila: "30000000-0000-4000-8000-000000000001",
  jonas: "30000000-0000-4000-8000-000000000003",
  owen: "30000000-0000-4000-8000-000000000005",
};
const W = {
  lumina: "20000000-0000-4000-8000-000000000001",
  north: "20000000-0000-4000-8000-000000000002",
};
const C = {
  c1: "40000000-0000-4000-8000-000000000001",
  c2: "40000000-0000-4000-8000-000000000002",
  c3: "40000000-0000-4000-8000-000000000003",
  north: "40000000-0000-4000-8000-000000000004",
};
const CONN = {
  live: "41000000-0000-4000-8000-000000000001",
  expired: "41000000-0000-4000-8000-000000000002",
  page: "41000000-0000-4000-8000-000000000003",
  tiktok: "41000000-0000-4000-8000-000000000004",
};
const J = { j1: "50000000-0000-4000-8000-000000000001", j2: "50000000-0000-4000-8000-000000000002" };
const K1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01";
const K2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb02";
const M = {
  m1: "cccccccc-cccc-4ccc-8ccc-cccccccccc01",
  m2: "cccccccc-cccc-4ccc-8ccc-cccccccccc02",
  m3: "cccccccc-cccc-4ccc-8ccc-cccccccccc03",
  m4: "cccccccc-cccc-4ccc-8ccc-cccccccccc04",
};
const D1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";

let passed = 0;
const failures = [];
function check(name, cond, detail) {
  if (cond) {
    passed += 1;
    console.log("ok -", name);
  } else {
    failures.push(name);
    console.error("FAIL -", name, detail !== undefined ? ":: " + (typeof detail === "string" ? detail : JSON.stringify(detail)) : "");
  }
}
function eq(name, actual, expected) {
  check(name, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected });
}
function must(name, cond, detail) {
  if (!cond) {
    console.error("FATAL -", name, detail);
    throw new Error("Prerequisite failed: " + name);
  }
}

function d(offset) {
  const x = new Date();
  x.setUTCDate(x.getUTCDate() + offset);
  return x.toISOString().slice(0, 10);
}

async function q(text, params = []) {
  return sql.unsafe(text, params);
}

async function req(method, path, opts = {}) {
  const { token, csrf, body, form, redirect = "follow", noCsrf } = opts;
  const headers = {};
  if (token) headers.cookie = "rawijli_session=" + token;
  if (csrf && !noCsrf && method !== "GET") headers["x-csrf-token"] = csrf;
  let payload;
  if (form !== undefined) payload = form;
  else if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }
  const res = await fetch(BASE + path, { method, headers, body: payload, redirect });
  const ct = res.headers.get("content-type") || "";
  const buf = Buffer.from(await res.arrayBuffer());
  const text = buf.toString("utf8");
  let json = null;
  let data = null;
  if (ct.includes("json")) {
    try {
      json = JSON.parse(text);
      data = json.data;
    } catch {
      /* ignore */
    }
  }
  return {
    status: res.status,
    headers: res.headers,
    getSetCookie: () => res.headers.getSetCookie(),
    data,
    json,
    text,
    buf,
    location: res.headers.get("location"),
  };
}

function expectStatus(label, res, status) {
  const body = res.text !== undefined ? res.text : JSON.stringify(res.json ?? res.data ?? null);
  check(label + " -> " + status, res.status === status, "got " + res.status + " body=" + String(body).slice(0, 300));
}

async function login(email, password = "password") {
  const res = await fetch(BASE + "/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const cookies = res.headers.getSetCookie();
  const sc = cookies.find((c) => c.startsWith("rawijli_session="));
  const token = sc ? sc.split(";")[0].slice("rawijli_session=".length) : null;
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* ignore */
  }
  return { status: res.status, data: json?.data, token, csrf: json?.data?.csrfToken, cookies, json };
}

const createdUploads = [];
function cleanupUploads() {
  for (const rel of createdUploads) {
    try {
      const full = join(process.cwd(), "public", rel.replace(/^\/+/, ""));
      if (existsSync(full)) unlinkSync(full);
    } catch {
      /* ignore */
    }
  }
}

try {
  console.log("== Phase A: auth, isolation, CSRF, sessions ==");

  const anon = await req("GET", "/api/bootstrap");
  expectStatus("bootstrap without cookie", anon, 401);

  const owner = await login("owner@rawijli.com");
  must("owner login", owner.status === 200 && owner.token && owner.csrf, owner);
  check("login payload email", owner.data.email === "owner@rawijli.com");
  check("login payload workspace name", owner.data.workspace?.name === "Lumina Skincare", owner.data.workspace);
  check("login payload has no password", !("password" in owner.data) && !("passwordHash" in owner.data));
  const ownerCookie = owner.cookies.find((c) => c.startsWith("rawijli_session=")) || "";
  check("session cookie HttpOnly", /HttpOnly/i.test(ownerCookie), ownerCookie);
  check("session cookie SameSite=Lax", /SameSite=Lax/i.test(ownerCookie), ownerCookie);
  check("session cookie Secure in prod", /Secure/i.test(ownerCookie), ownerCookie);

  const me = await req("GET", "/api/auth/me", { token: owner.token });
  expectStatus("me with cookie", me, 200);
  eq("me workspace name", me.data?.workspace?.name, "Lumina Skincare");
  check("me returns csrfToken", typeof me.data?.csrfToken === "string" && me.data.csrfToken.length > 0);

  // register owner with selected plan
  const planEmail = "plan@example.test";
  const reg = await req("POST", "/api/auth/register", { body: { name: "Plan Owner", email: planEmail, password: "password123", role: "owner", company: "Plan Co", plan: "scale" } });
  expectStatus("register owner with plan", reg, 201);
  eq("registered plan", reg.data?.plan, "scale");
  const regCookie = reg.getSetCookie().find((c) => c.startsWith("rawijli_session="));
  const planToken = regCookie ? regCookie.split(";")[0].slice("rawijli_session=".length) : null;
  const planCsrf = reg.data?.csrfToken;
  check("register sets session + csrf", Boolean(planToken && planCsrf), reg.data);
  const planUserRows = await q("select id, workspace_id from users where email = $1", [planEmail]);
  const planOwnerId = planUserRows[0].id;
  const planWs = planUserRows[0].workspace_id;
  const planSub = await q("select plan, status from subscriptions where workspace_id = $1", [planWs]);
  check("subscription created trialing with plan", planSub[0]?.plan === "scale" && planSub[0]?.status === "trialing", planSub);
  const plan = { token: planToken, csrf: planCsrf, id: planOwnerId, ws: planWs };

  const marcus = await login("marcus@northpeak.fit");
  const jonas = await login("jonas@rawijli.com");
  const leila = await login("freelancer@rawijli.com");
  const admin = await login("admin@rawijli.com");
  const owen = await login("owen@rawijli.com");
  for (const [name, s] of Object.entries({ marcus, jonas, leila, admin, owen })) {
    must(name + " login", s.status === 200 && s.token && s.csrf, { status: s.status, body: s.json });
  }

  expectStatus("marcus reads Lumina analytics", await req("GET", "/api/workspaces/" + W.lumina + "/analytics", { token: marcus.token }), 403);
  expectStatus("jonas (no grant) reads Lumina analytics", await req("GET", "/api/workspaces/" + W.lumina + "/analytics", { token: jonas.token }), 403);
  expectStatus("leila reads NorthPeak analytics (view_analytics)", await req("GET", "/api/workspaces/" + W.north + "/analytics", { token: leila.token }), 200);
  expectStatus(
    "leila drafts campaign on NorthPeak (no draft_campaigns)",
    await req("POST", "/api/campaigns", { token: leila.token, csrf: leila.csrf, body: { workspaceId: W.north, name: "Nope", platform: "meta", objective: "Leads", dailyBudget: 25 } }),
    403,
  );
  expectStatus("leila reads Lumina analytics", await req("GET", "/api/workspaces/" + W.lumina + "/analytics", { token: leila.token }), 200);
  expectStatus(
    "leila drafts campaign on Lumina (draft_campaigns false)",
    await req("POST", "/api/campaigns", { token: leila.token, csrf: leila.csrf, body: { workspaceId: W.lumina, name: "Nope", platform: "meta", objective: "Leads", dailyBudget: 25 } }),
    403,
  );
  expectStatus("admin reads Lumina analytics", await req("GET", "/api/workspaces/" + W.lumina + "/analytics", { token: admin.token }), 403);
  expectStatus("leila lists approvals (owner only)", await req("GET", "/api/approvals", { token: leila.token }), 403);
  expectStatus("admin lists approvals", await req("GET", "/api/approvals?workspaceId=" + W.lumina, { token: admin.token }), 403);
  expectStatus("leila patches workspace", await req("PATCH", "/api/workspaces/" + W.lumina, { token: leila.token, csrf: leila.csrf, body: { name: "Hacked" } }), 403);
  expectStatus("leila creates grant", await req("POST", "/api/workspaces/" + W.lumina + "/grants", { token: leila.token, csrf: leila.csrf, body: { freelancerId: P.jonas } }), 403);
  expectStatus("owner submits deliverable", await req("POST", "/api/deliverables", { token: owner.token, csrf: owner.csrf, body: { contractId: K1, title: "Nope", link: "https://example.com" } }), 403);
  expectStatus("leila patches Lumina grant directly (cross-workspace)", await req("PATCH", "/api/grants/00000000-0000-4000-8000-000000000000", { token: leila.token, csrf: leila.csrf, body: { accessEnabled: false } }), 404);

  // CSRF
  expectStatus(
    "owner mutation without csrf header rejected",
    await req("PATCH", "/api/approvals/00000000-0000-4000-8000-000000000000", { token: owner.token, body: { decision: "approved" } }),
    403,
  );
  expectStatus(
    "owner mutation with wrong csrf rejected",
    await req("PATCH", "/api/approvals/00000000-0000-4000-8000-000000000000", { token: owner.token, csrf: "wrong-token", body: { decision: "approved" } }),
    403,
  );
  expectStatus(
    "leila campaign without csrf rejected",
    await req("POST", "/api/campaigns", { token: leila.token, body: { workspaceId: W.lumina, name: "No CSRF", platform: "meta", objective: "Leads", dailyBudget: 10 } }),
    403,
  );

  // expired / revoked / suspended sessions
  const expiredToken = "expired-session-token-for-smoke-test";
  await q(
    "insert into sessions (user_id, token_hash, expires_at) values ($1, $2, now() - interval '1 hour')",
    [U.owner, createHash("sha256").update(expiredToken).digest("hex")],
  );
  expectStatus("expired session rejected", await req("GET", "/api/auth/me", { token: expiredToken }), 401);

  const tempOwner = await login("owner@rawijli.com");
  const logoutRes = await req("POST", "/api/auth/logout", { token: tempOwner.token, csrf: tempOwner.csrf });
  expectStatus("logout", logoutRes, 200);
  expectStatus("revoked session rejected", await req("GET", "/api/auth/me", { token: tempOwner.token }), 401);

  const suspendReg = await req("POST", "/api/auth/register", { body: { name: "Suspended Owner", email: "suspend@example.test", password: "password123", role: "owner", company: "Suspend Co" } });
  expectStatus("register temp owner", suspendReg, 201);
  const suspendCookie = suspendReg.getSetCookie().find((c) => c.startsWith("rawijli_session="));
  const suspendToken = suspendCookie.split(";")[0].slice("rawijli_session=".length);
  await q("update users set status = 'suspended' where email = $1", ["suspend@example.test"]);
  expectStatus("suspended session rejected", await req("GET", "/api/auth/me", { token: suspendToken }), 403);

  // login rejects bad password
  const badLogin = await login("owner@rawijli.com", "wrong-password");
  expectStatus("login wrong password", badLogin, 401);

  console.log("== Phase B: bootstrap ==");
  const boot = await req("GET", "/api/bootstrap", { token: owner.token });
  expectStatus("owner bootstrap", boot, 200);
  check("bootstrap has no secret tokens", !boot.text.includes("super-secret-token") && !boot.text.includes("super-secret-refresh") && !boot.text.includes("accessTokenEncrypted"), "token leaked");
  const bootConns = boot.data?.connections ?? [];
  check("bootstrap connections present", bootConns.length >= 4, bootConns.length);
  check(
    "bootstrap connections omit token fields",
    bootConns.every((c) => !("accessToken" in c) && !("access_token" in c) && !("refreshToken" in c) && !("refresh_token" in c) && !("accessTokenEncrypted" in c)),
  );
  check("bootstrap users omit password hashes", (boot.data?.users ?? []).every((u) => !("password" in u) && !("passwordHash" in u)));
  check("bootstrap campaigns include seeded", (boot.data?.campaigns ?? []).some((c) => c.id === C.c1));
  check("bootstrap freelancers only approved", (boot.data?.freelancers ?? []).every((f) => f.vetting === "approved") && !(boot.data?.freelancers ?? []).some((f) => f.id === P.owen));
  check("bootstrap workspaces include Lumina", (boot.data?.workspaces ?? []).some((w) => w.id === W.lumina));
  check("bootstrap self is not exposed with hash", !JSON.stringify(boot.data ?? {}).includes("$2"));

  console.log("== Phase C: analytics & reports ==");
  const analyticsPath = "/api/workspaces/" + W.lumina + "/analytics?from=" + d(-13) + "&to=" + d(0);
  const an = await req("GET", analyticsPath, { token: owner.token });
  expectStatus("owner analytics 14d", an, 200);
  check("analytics series 14 points", an.data?.series?.length === 14, an.data?.series?.length);
  check("analytics spend > 0", an.data?.kpis?.spend > 0, an.data?.kpis);
  check(
    "analytics roas == revenue/spend",
    Math.abs(an.data.kpis.revenue / an.data.kpis.spend - an.data.kpis.roas) < 0.02,
    an.data.kpis,
  );
  check("analytics previous present", an.data?.kpis?.previous && typeof an.data.kpis.previous.spend === "number", an.data?.kpis?.previous);
  check("analytics has campaigns", Array.isArray(an.data?.campaigns) && an.data.campaigns.length >= 3);

  const anTikTok = await req("GET", analyticsPath + "&platform=tiktok", { token: owner.token });
  expectStatus("analytics tiktok filter", anTikTok, 200);
  eq("analytics tiktok filter campaign list", anTikTok.data?.campaigns?.map((c) => c.id), [C.c3]);
  check("analytics tiktok filter switches KPI aggregation", Math.abs(anTikTok.data.kpis.spend - 300) < 0.01 && Math.abs(anTikTok.data.kpis.roas - 520 / 300) < 0.01, anTikTok.data.kpis);
  expectStatus("analytics invalid date range", await req("GET", "/api/workspaces/" + W.lumina + "/analytics?from=bad", { token: owner.token }), 422);
  expectStatus("analytics invalid platform", await req("GET", analyticsPath + "&platform=snapchat", { token: owner.token }), 422);

  const csv = await req("GET", "/api/workspaces/" + W.lumina + "/analytics/export?from=" + d(-6) + "&to=" + d(0), { token: owner.token });
  expectStatus("analytics CSV export", csv, 200);
  check("CSV content-type", (csv.headers.get("content-type") || "").includes("text/csv"), csv.headers.get("content-type"));
  check("CSV content-disposition attachment", (csv.headers.get("content-disposition") || "").includes("attachment"), csv.headers.get("content-disposition"));
  check("CSV body has campaign header", csv.text.includes("Campaign") && csv.text.includes("Date"));
  expectStatus("analytics CSV export marcus on Lumina", await req("GET", "/api/workspaces/" + W.lumina + "/analytics/export", { token: marcus.token }), 403);

  const repPdf = await req("POST", "/api/reports", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, dateFrom: d(-7), dateTo: d(0), format: "pdf" } });
  expectStatus("create pdf report", repPdf, 201);
  eq("report status ready", repPdf.data?.status, "ready");
  eq("report dateFrom", repPdf.data?.dateFrom, d(-7));
  const repList = await req("GET", "/api/reports", { token: owner.token });
  expectStatus("list reports", repList, 200);
  check("reports list is non-empty array", Array.isArray(repList.data) && repList.data.some((r) => r.id === repPdf.data.id), repList.data);
  const dlPdf = await req("GET", "/api/reports/" + repPdf.data.id + "/download", { token: owner.token });
  expectStatus("download pdf report", dlPdf, 200);
  check("pdf magic bytes", dlPdf.buf.subarray(0, 4).toString("utf8") === "%PDF", dlPdf.buf.subarray(0, 8).toString("utf8"));
  check("pdf content-type", (dlPdf.headers.get("content-type") || "").includes("application/pdf"));
  expectStatus("marcus downloads Lumina report", await req("GET", "/api/reports/" + repPdf.data.id + "/download", { token: marcus.token }), 403);

  const repCsv = await req("POST", "/api/reports", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, dateFrom: d(-7), dateTo: d(0), format: "csv" } });
  expectStatus("create csv report", repCsv, 201);
  const dlCsv = await req("GET", "/api/reports/" + repCsv.data.id + "/download", { token: owner.token });
  expectStatus("download csv report", dlCsv, 200);
  check("report csv content-type + body", (dlCsv.headers.get("content-type") || "").includes("text/csv") && dlCsv.text.includes("Spend"), dlCsv.headers.get("content-type"));
  expectStatus("report invalid range", await req("POST", "/api/reports", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, dateFrom: d(0), dateTo: d(-3), format: "pdf" } }), 422);
  expectStatus("report marcus on Lumina", await req("POST", "/api/reports", { token: marcus.token, csrf: marcus.csrf, body: { workspaceId: W.lumina, dateFrom: d(-3), dateTo: d(0), format: "pdf" } }), 403);
  const repLeila = await req("POST", "/api/reports", { token: leila.token, csrf: leila.csrf, body: { workspaceId: W.north, dateFrom: d(-5), dateTo: d(0), format: "csv" } });
  expectStatus("leila creates report on NorthPeak", repLeila, 201);
  const repLeilaList = await req("GET", "/api/reports", { token: leila.token });
  check("leila reports only from granted workspaces", Array.isArray(repLeilaList.data) && repLeilaList.data.some((r) => r.id === repLeila.data.id) && repLeilaList.data.every((r) => r.workspaceId === W.north || r.workspaceId === W.lumina), repLeilaList.data);

  console.log("== Phase D: campaigns, ad sets, ads, budgets ==");
  const newCampaign = await req("POST", "/api/campaigns", {
    token: owner.token,
    csrf: owner.csrf,
    body: { workspaceId: W.lumina, name: "Owner launch — Spring", platform: "meta", objective: "Conversions", dailyBudget: 120, publish: true },
  });
  expectStatus("owner creates campaign", newCampaign, 201);
  eq("owner campaign status active", newCampaign.data?.status, "active");
  const newCampaignId = newCampaign.data.id;
  check("campaign auto-created default ad set", Number((await q("select count(*)::int as c from ad_sets where campaign_id = $1", [newCampaignId]))[0].c) === 1);

  const pause = await req("POST", "/api/campaigns/" + newCampaignId + "/status", { token: owner.token, csrf: owner.csrf, body: { status: "paused" } });
  expectStatus("owner pauses campaign", pause, 200);
  eq("paused status", pause.data?.status, "paused");
  const resume = await req("POST", "/api/campaigns/" + newCampaignId + "/status", { token: owner.token, csrf: owner.csrf, body: { status: "active" } });
  expectStatus("owner resumes campaign", resume, 200);
  expectStatus("invalid status", await req("POST", "/api/campaigns/" + newCampaignId + "/status", { token: owner.token, csrf: owner.csrf, body: { status: "bogus" } }), 422);
  expectStatus("marcus toggles Lumina campaign", await req("POST", "/api/campaigns/" + newCampaignId + "/status", { token: marcus.token, csrf: marcus.csrf, body: { status: "paused" } }), 403);

  const ownerBudget = await req("POST", "/api/campaigns/" + newCampaignId + "/budget", { token: owner.token, csrf: owner.csrf, body: { dailyBudget: 200 } });
  expectStatus("owner budget applies immediately", ownerBudget, 200);
  eq("owner budget applied flag", ownerBudget.data?.applied, true);
  eq("owner budget status", ownerBudget.data?.status, "approved");
  const cRow = await q("select daily_budget from campaigns where id = $1", [newCampaignId]);
  eq("owner budget persisted", Number(cRow[0].daily_budget), 200);
  expectStatus("owner budget zero rejected", await req("POST", "/api/campaigns/" + newCampaignId + "/budget", { token: owner.token, csrf: owner.csrf, body: { dailyBudget: 0 } }), 422);

  // freenlancer budget change → approval → apply once
  const leilaBudget = await req("POST", "/api/campaigns/" + C.c1 + "/budget", { token: leila.token, csrf: leila.csrf, body: { dailyBudget: 240, reason: "ROAS is above target." } });
  expectStatus("leila budget request created", leilaBudget, 201);
  eq("budget approval pending", leilaBudget.data?.status, "pending");
  eq("budget approval type", leilaBudget.data?.type, "budget_change");
  const budgetApprovalId = leilaBudget.data.id;
  const budgetApplying = await req("GET", "/api/campaigns?workspaceId=" + W.lumina + "&q=Glow%20Serum", { token: owner.token });
  check("budget not applied before approval", budgetApplying.data?.items?.find((c) => c.id === C.c1)?.dailyBudget === 150, budgetApplying.data?.items);
  const approveBudget = await req("PATCH", "/api/approvals/" + budgetApprovalId, { token: owner.token, csrf: owner.csrf, body: { decision: "approved" } });
  expectStatus("owner approves budget change", approveBudget, 200);
  eq("approval status approved", approveBudget.data?.status, "approved");
  const c1Row = await q("select daily_budget from campaigns where id = $1", [C.c1]);
  eq("budget applied after approval", Number(c1Row[0].daily_budget), 240);
  expectStatus("second approval decision conflicts", await req("PATCH", "/api/approvals/" + budgetApprovalId, { token: owner.token, csrf: owner.csrf, body: { decision: "approved" } }), 409);
  expectStatus("leila cannot decide approval", await req("PATCH", "/api/approvals/" + budgetApprovalId, { token: leila.token, csrf: leila.csrf, body: { decision: "rejected" } }), 403);
  expectStatus("marcus cannot decide Lumina approval", await req("PATCH", "/api/approvals/" + budgetApprovalId, { token: marcus.token, csrf: marcus.csrf, body: { decision: "rejected" } }), 403);
  expectStatus("budget on NorthPeak denied (no adjust_budgets)", await req("POST", "/api/campaigns/" + C.north + "/budget", { token: leila.token, csrf: leila.csrf, body: { dailyBudget: 300 } }), 403);

  // ad sets & ads CRUD
  const newSet = await req("POST", "/api/campaigns/" + newCampaignId + "/ad-sets", { token: owner.token, csrf: owner.csrf, body: { name: "Spring · lookalike", targeting: "LAL 1%", dailyBudget: 60 } });
  expectStatus("create ad set", newSet, 201);
  check("ad set belongs to campaign", newSet.data?.campaignId === newCampaignId && newSet.data?.status === "active", newSet.data);
  const setPatch = await req("PATCH", "/api/ad-sets/" + newSet.data.id, { token: owner.token, csrf: owner.csrf, body: { name: "Spring · LAL 1%" } });
  expectStatus("patch ad set", setPatch, 200);
  eq("ad set renamed", setPatch.data?.name, "Spring · LAL 1%");
  const newAd = await req("POST", "/api/ad-sets/" + newSet.data.id + "/ads", { token: owner.token, csrf: owner.csrf, body: { name: "Spring · hero", format: "image", headline: "Spring glow", primaryText: "Meet the Spring set", destinationUrl: "https://lumina.example/spring" } });
  expectStatus("create ad", newAd, 201);
  const adPatch = await req("PATCH", "/api/ads/" + newAd.data.id, { token: owner.token, csrf: owner.csrf, body: { headline: "Spring glow v2", status: "paused" } });
  expectStatus("patch ad", adPatch, 200);
  eq("ad headline updated", adPatch.data?.headline, "Spring glow v2");
  expectStatus("invalid ad url", await req("PATCH", "/api/ads/" + newAd.data.id, { token: owner.token, csrf: owner.csrf, body: { destinationUrl: "javascript:alert(1)" } }), 422);
  expectStatus("marcus patches Lumina ad", await req("PATCH", "/api/ads/" + newAd.data.id, { token: marcus.token, csrf: marcus.csrf, body: { headline: "hack" } }), 403);
  const delAd = await req("DELETE", "/api/ads/" + newAd.data.id, { token: owner.token, csrf: owner.csrf });
  expectStatus("delete ad", delAd, 200);
  eq("delete ad ok flag", delAd.data?.ok, true);
  const delSet = await req("DELETE", "/api/ad-sets/" + newSet.data.id, { token: owner.token, csrf: owner.csrf });
  expectStatus("delete ad set", delSet, 200);
  expectStatus("patch deleted ad set 404", await req("PATCH", "/api/ad-sets/" + newSet.data.id, { token: owner.token, csrf: owner.csrf, body: { name: "gone" } }), 404);

  // campaign list filters/pagination
  const listAll = await req("GET", "/api/campaigns?workspaceId=" + W.lumina + "&perPage=2&page=1", { token: owner.token });
  expectStatus("campaign list paginated", listAll, 200);
  check("campaign pagination meta", listAll.data?.meta?.perPage === 2 && listAll.data?.meta?.page === 1 && listAll.data.items.length <= 2 && listAll.data.meta.total >= 4, listAll.data?.meta);
  const listGlow = await req("GET", "/api/campaigns?workspaceId=" + W.lumina + "&q=Glow", { token: owner.token });
  check("campaign search q", Array.isArray(listGlow.data?.items) && listGlow.data.items.length === 1 && listGlow.data.items[0].id === C.c1, listGlow.data?.items);
  const listTiktok = await req("GET", "/api/campaigns?workspaceId=" + W.lumina + "&platform=tiktok", { token: owner.token });
  check("campaign platform filter", listTiktok.data?.items?.every((c) => c.platform === "tiktok") && listTiktok.data.items.length >= 1);
  expectStatus("campaign list marcus on Lumina", await req("GET", "/api/campaigns?workspaceId=" + W.lumina, { token: marcus.token }), 403);

  // grant toggling draft_campaigns enables freelancer campaign → approval
  const leilaLuminaGrant = (await q("select id from grants where workspace_id = $1 and freelancer_id = $2", [W.lumina, P.leila]))[0].id;
  const grantOn = await req("PATCH", "/api/grants/" + leilaLuminaGrant, { token: owner.token, csrf: owner.csrf, body: { permission: "draft_campaigns", value: true } });
  expectStatus("owner enables draft_campaigns for Leila", grantOn, 200);
  eq("grant permission enabled", grantOn.data?.permissions?.draft_campaigns, true);
  const leilaCampaign = await req("POST", "/api/campaigns", {
    token: leila.token,
    csrf: leila.csrf,
    body: { workspaceId: W.lumina, name: "Leila draft — TikTok test", platform: "tiktok", objective: "Traffic", dailyBudget: 40, publish: true, adSets: [{ name: "Leila set", dailyBudget: 40, ads: [{ name: "Leila ad", format: "video", headline: "TikTok test" }] }] },
  });
  expectStatus("leila creates campaign → pending approval", leilaCampaign, 201);
  eq("leila campaign status pending_approval", leilaCampaign.data?.status, "pending_approval");
  const leilaCampaignId = leilaCampaign.data.id;
  check("leila campaign createdBy freelancer", leilaCampaign.data?.createdBy === "freelancer", leilaCampaign.data?.createdBy);
  const approvalsPending = await req("GET", "/api/approvals?workspaceId=" + W.lumina + "&status=pending&type=new_campaign&q=Leila", { token: owner.token });
  expectStatus("owner lists pending approvals", approvalsPending, 200);
  const campaignApproval = approvalsPending.data?.items?.find((a) => a.payload?.campaignId === leilaCampaignId);
  check("new_campaign approval exists", Boolean(campaignApproval), approvalsPending.data?.items);
  const childSetRows = await q("select status from ad_sets where campaign_id = $1", [leilaCampaignId]);
  check("pending campaign children are draft", childSetRows.length === 1 && childSetRows[0].status === "draft", childSetRows);
  // cannot activate pending campaign directly
  expectStatus("pending campaign cannot be manually activated", await req("POST", "/api/campaigns/" + leilaCampaignId + "/status", { token: owner.token, csrf: owner.csrf, body: { status: "active" } }), 409);
  const approveCampaign = await req("PATCH", "/api/approvals/" + campaignApproval.id, { token: owner.token, csrf: owner.csrf, body: { decision: "approved" } });
  expectStatus("owner approves new campaign", approveCampaign, 200);
  const leilaCampaignRow = await q("select status from campaigns where id = $1", [leilaCampaignId]);
  eq("approved campaign becomes active", leilaCampaignRow[0].status, "active");
  const childSetRowsAfter = await q("select status from ad_sets where campaign_id = $1", [leilaCampaignId]);
  check("approved campaign children become active", childSetRowsAfter.length === 1 && childSetRowsAfter[0].status === "active", childSetRowsAfter);
  await req("PATCH", "/api/grants/" + leilaLuminaGrant, { token: owner.token, csrf: owner.csrf, body: { permission: "draft_campaigns", value: false } });

  console.log("== Phase E: calendar, creatives ==");
  const leilaCal = await req("POST", "/api/calendar", {
    token: leila.token,
    csrf: leila.csrf,
    body: { workspaceId: W.lumina, date: d(3), time: "18:30", channel: "instagram", kind: "organic", title: "Approval queue smoke post", caption: "A scheduled post that needs owner approval." },
  });
  expectStatus("leila schedules post → 201", leilaCal, 201);
  eq("leila calendar item pending_approval", leilaCal.data?.status, "pending_approval");
  const calItemId = leilaCal.data.id;
  const calApproval = (await q("select id from approvals where type = 'schedule_post' and payload->>'itemId' = $1", [calItemId]))[0];
  check("schedule_post approval created", Boolean(calApproval), calApproval);
  const decideCal = await req("PATCH", "/api/approvals/" + calApproval?.id, { token: owner.token, csrf: owner.csrf, body: { decision: "approved" } });
  expectStatus("owner approves schedule_post", decideCal, 200);
  const calRow = await q("select status from calendar_items where id = $1", [calItemId]);
  eq("calendar item scheduled after approval", calRow[0].status, "scheduled");
  const calApprRow = await q("select status from approvals where id = $1", [calApproval.id]);
  eq("schedule_post approval approved", calApprRow[0].status, "approved");
  expectStatus("schedule_post second decision 409", await req("PATCH", "/api/approvals/" + calApproval.id, { token: owner.token, csrf: owner.csrf, body: { decision: "rejected" } }), 409);
  expectStatus(
    "leila calendar on NorthPeak denied (no schedule_posts)",
    await req("POST", "/api/calendar", { token: leila.token, csrf: leila.csrf, body: { workspaceId: W.north, date: d(4), time: "10:00", channel: "tiktok", kind: "organic", title: "Nope", caption: "Nope" } }),
    403,
  );

  const ownerCal = await req("POST", "/api/calendar", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, date: d(5), time: "09:00", channel: "facebook", kind: "ad", title: "Owner post", caption: "Owner post caption", status: "scheduled" } });
  expectStatus("owner creates calendar item", ownerCal, 201);
  eq("owner calendar item scheduled", ownerCal.data?.status, "scheduled");
  const calPatch = await req("PATCH", "/api/calendar/" + ownerCal.data.id, { token: owner.token, csrf: owner.csrf, body: { title: "Owner post updated", time: "11:00" } });
  expectStatus("patch calendar item", calPatch, 200);
  eq("calendar item patched title", calPatch.data?.title, "Owner post updated");
  expectStatus("leila patches owner calendar item", await req("PATCH", "/api/calendar/" + ownerCal.data.id, { token: leila.token, csrf: leila.csrf, body: { title: "Hijack" } }), 403);
  const calList = await req("GET", "/api/calendar?workspaceId=" + W.lumina + "&channel=instagram", { token: leila.token });
  expectStatus("leila lists calendar", calList, 200);
  check("calendar list paginated + filter", calList.data?.items?.every((i) => i.channel === "instagram") && calList.data.items.length >= 2 && typeof calList.data.meta?.total === "number", calList.data?.meta);
  const calDel = await req("DELETE", "/api/calendar/" + ownerCal.data.id, { token: owner.token, csrf: owner.csrf });
  expectStatus("delete calendar item", calDel, 200);
  expectStatus("delete calendar item 404 after", await req("DELETE", "/api/calendar/" + ownerCal.data.id, { token: owner.token, csrf: owner.csrf }), 404);

  const crList = await req("GET", "/api/creatives?workspaceId=" + W.lumina, { token: owner.token });
  expectStatus("list creatives", crList, 200);
  check("seeded creatives listed", crList.data?.items?.some((c) => c.id === "61000000-0000-4000-8000-000000000001") && crList.data.meta?.total >= 2, crList.data?.meta);
  const crGen = await req("POST", "/api/creatives", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, title: "Smoke generated creative", caption: "Captions", headline: "Headline", platform: "instagram", hue: 200 } });
  expectStatus("create generated creative", crGen, 201);
  eq("generated creative kind", crGen.data?.kind, "generated");
  if (crGen.data?.path) createdUploads.push(crGen.data.path);
  const upForm = new FormData();
  upForm.append("workspaceId", W.lumina);
  upForm.append("title", "Smoke upload creative");
  upForm.append("platform", "tiktok");
  upForm.append("caption", "Uploaded caption");
  upForm.append("file", new File([Buffer.from("fake-image-bytes")], "smoke.png", { type: "image/png" }));
  const crUp = await req("POST", "/api/creatives", { token: owner.token, csrf: owner.csrf, form: upForm });
  expectStatus("upload creative multipart", crUp, 201);
  eq("uploaded creative kind", crUp.data?.kind, "upload");
  check("uploaded creative path stored", typeof crUp.data?.path === "string" && crUp.data.path.startsWith("/uploads/creatives/"), crUp.data);
  if (crUp.data?.path) createdUploads.push(crUp.data.path);
  const crDelete = await req("DELETE", "/api/creatives/" + crUp.data.id, { token: owner.token, csrf: owner.csrf });
  expectStatus("delete creative", crDelete, 200);
  expectStatus(
    "leila uploads creative on NorthPeak denied",
    await req("POST", "/api/creatives", { token: leila.token, csrf: leila.csrf, body: { workspaceId: W.north, title: "Nope", platform: "instagram", hue: 10 } }),
    403,
  );
  expectStatus("marcus lists Lumina creatives", await req("GET", "/api/creatives?workspaceId=" + W.lumina, { token: marcus.token }), 403);

  console.log("== Phase F: deliverables ==");
  const delivList = await req("GET", "/api/deliverables?workspaceId=" + W.lumina, { token: owner.token });
  expectStatus("owner lists deliverables", delivList, 200);
  const seededD = delivList.data?.items?.find((x) => x.id === D1);
  check("seeded deliverable hydrated", seededD && seededD.versions?.length === 1 && seededD.versions[0].link === "https://example.com/glow-concepts", seededD);
  const leilaDelivList = await req("GET", "/api/deliverables", { token: leila.token });
  check("leila deliverables include hers only", leilaDelivList.data?.items?.every((x) => x.freelancerId === P.leila) && leilaDelivList.data.items.some((x) => x.id === D1));
  expectStatus("marcus lists Lumina deliverables", await req("GET", "/api/deliverables?workspaceId=" + W.lumina, { token: marcus.token }), 403);

  const dJson = await req("POST", "/api/deliverables", { token: leila.token, csrf: leila.csrf, body: { contractId: K1, title: "Landing banner set", notes: "Three banner sizes", link: "https://example.com/banner" } });
  expectStatus("leila creates deliverable (json)", dJson, 201);
  eq("deliverable status submitted", dJson.data?.status, "submitted");
  eq("deliverable currentVersion 1", dJson.data?.currentVersion, 1);
  eq("deliverable first version link", dJson.data?.versions?.[0]?.link, "https://example.com/banner");
  const dId = dJson.data.id;
  expectStatus("deliverable without file or link rejected", await req("POST", "/api/deliverables", { token: leila.token, csrf: leila.csrf, body: { contractId: K1, title: "Empty" } }), 422);
  expectStatus("leila submits on others contract (K2 NorthPeak)", await req("POST", "/api/deliverables", { token: jonas.token, csrf: jonas.csrf, body: { contractId: K1, title: "Not mine", link: "https://example.com" } }), 403);

  const fdRev = new FormData();
  fdRev.append("title", "Landing banner set");
  fdRev.append("notes", "v2 with video file");
  fdRev.append("file", new File([Buffer.from("fake-video-bytes")], "banner.mp4", { type: "video/mp4" }));
  const dRev1 = await req("POST", "/api/deliverables/" + dId + "/revisions", { token: leila.token, csrf: leila.csrf, form: fdRev });
  expectStatus("leila revises deliverable (multipart file)", dRev1, 201);
  eq("deliverable version 2 after file revision", dRev1.data?.currentVersion, 2);
  eq("revision version rows", dRev1.data?.versions?.length, 2);
  check("revision file path stored", typeof dRev1.data?.versions?.[1]?.filePath === "string" && dRev1.data.versions[1].filePath.startsWith("/uploads/deliverables/"), dRev1.data?.versions);
  if (dRev1.data?.versions?.[1]?.filePath) createdUploads.push(dRev1.data.versions[1].filePath);
  expectStatus("owner cannot revise deliverable", await req("POST", "/api/deliverables/" + dId + "/revisions", { token: owner.token, csrf: owner.csrf, body: { notes: "nope" } }), 403);
  expectStatus("marcus reviews Lumina deliverable", await req("POST", "/api/deliverables/" + dId + "/review", { token: marcus.token, csrf: marcus.csrf, body: { decision: "approved" } }), 403);
  expectStatus("leila reviews own deliverable", await req("POST", "/api/deliverables/" + dId + "/review", { token: leila.token, csrf: leila.csrf, body: { decision: "approved" } }), 403);

  const dReview1 = await req("POST", "/api/deliverables/" + dId + "/review", { token: owner.token, csrf: owner.csrf, body: { decision: "revision", comment: "Tighten the hook." } });
  expectStatus("owner requests revision", dReview1, 200);
  eq("deliverable status revision", dReview1.data?.status, "revision");
  check("review comment stored", dReview1.data?.comments?.some((c) => c.body === "Tighten the hook."), dReview1.data?.comments);
  expectStatus("review on non-submitted deliverable 409", await req("POST", "/api/deliverables/" + dId + "/review", { token: owner.token, csrf: owner.csrf, body: { decision: "approved" } }), 409);

  const dRev2 = await req("POST", "/api/deliverables/" + dId + "/revisions", { token: leila.token, csrf: leila.csrf, body: { notes: "v3 tightened hook", link: "https://example.com/final" } });
  expectStatus("leila revises deliverable (json)", dRev2, 201);
  eq("deliverable version 3", dRev2.data?.currentVersion, 3);
  eq("deliverable resubmitted", dRev2.data?.status, "submitted");
  eq("json revision keeps previous file", dRev2.data?.versions?.[2]?.filePath, dRev1.data?.versions?.[1]?.filePath);
  eq("json revision sets new link", dRev2.data?.versions?.[2]?.link, "https://example.com/final");
  const dRev3 = await req("POST", "/api/deliverables/" + dId + "/revisions", { token: leila.token, csrf: leila.csrf, body: { notes: "v4 note only" } });
  expectStatus("revision with notes only keeps previous asset", dRev3, 201);
  eq("deliverable version 4 after notes-only revision", dRev3.data?.currentVersion, 4);
  eq("notes-only revision carries forward link", dRev3.data?.versions?.[3]?.link, "https://example.com/final");
  eq("notes-only revision carries forward file", dRev3.data?.versions?.[3]?.filePath, dRev1.data?.versions?.[1]?.filePath);

  const dApprove = await req("POST", "/api/deliverables/" + dId + "/review", { token: owner.token, csrf: owner.csrf, body: { decision: "approved" } });
  expectStatus("owner approves deliverable", dApprove, 200);
  eq("deliverable status approved", dApprove.data?.status, "approved");
  expectStatus("revise approved deliverable 409", await req("POST", "/api/deliverables/" + dId + "/revisions", { token: leila.token, csrf: leila.csrf, body: { notes: "late", link: "https://example.com/late" } }), 409);

  const commentOwner = await req("POST", "/api/deliverables/" + dId + "/comments", { token: owner.token, csrf: owner.csrf, body: { body: "Looks great, shipping it." } });
  expectStatus("owner comments on deliverable", commentOwner, 201);
  const commentLeila = await req("POST", "/api/deliverables/" + dId + "/comments", { token: leila.token, csrf: leila.csrf, body: { body: "Thanks!" } });
  expectStatus("freelancer comments on deliverable", commentLeila, 201);
  expectStatus("marcus comments on Lumina deliverable", await req("POST", "/api/deliverables/" + dId + "/comments", { token: marcus.token, csrf: marcus.csrf, body: { body: "intrude" } }), 403);
  expectStatus("leila comments on NorthPeak contract deliverable? (D1 is Lumina)", await req("POST", "/api/deliverables/" + D1 + "/comments", { token: marcus.token, csrf: marcus.csrf, body: { body: "intrude" } }), 403);
  expectStatus("comment empty rejected", await req("POST", "/api/deliverables/" + dId + "/comments", { token: owner.token, csrf: owner.csrf, body: { body: "" } }), 422);

  console.log("== Phase G: connections & OAuth guard ==");
  const connStatus = await req("GET", "/api/connections/status", { token: owner.token });
  expectStatus("connections status", connStatus, 200);
  check("status meta/tiktok false, driver sandbox", connStatus.data?.meta === false && connStatus.data?.tiktok === false && connStatus.data?.driver === "sandbox" && connStatus.data?.ai === false, connStatus.data);
  expectStatus("connections status anonymous", await req("GET", "/api/connections/status"), 401);

  const accounts = await req("GET", "/api/connections/accounts?kind=ad_account", { token: owner.token });
  expectStatus("sandbox accounts ad_account", accounts, 200);
  check("two ad accounts incl meta_001", Array.isArray(accounts.data) && accounts.data.length === 2 && accounts.data.some((a) => a.externalId === "act_sandbox_meta_001"), accounts.data);
  eq("sandbox accounts tiktok", (await req("GET", "/api/connections/accounts?kind=tiktok_account", { token: owner.token })).data?.[0]?.externalId, "tt_sandbox_account_001");
  expectStatus("sandbox accounts unknown kind", await req("GET", "/api/connections/accounts?kind=bogus", { token: owner.token }), 422);

  expectStatus("connect unknown external id", await req("POST", "/api/connections", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, kind: "ad_account", externalId: "act_does_not_exist" } }), 422);
  expectStatus("connect already connected page", await req("POST", "/api/connections", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, kind: "page", externalId: "page_sandbox_fb_001" } }), 409);
  expectStatus("leila cannot connect", await req("POST", "/api/connections", { token: leila.token, csrf: leila.csrf, body: { workspaceId: W.lumina, kind: "ad_account", externalId: "act_sandbox_meta_001" } }), 403);
  const connected = await req("POST", "/api/connections", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, kind: "ad_account", externalId: "act_sandbox_meta_001", name: "Smoke sandbox ad account" } });
  expectStatus("connect new sandbox account", connected, 201);
  eq("connected driver sandbox", connected.data?.driver, "sandbox");
  eq("connected status connected", connected.data?.status, "connected");
  const connId = connected.data.id;
  expectStatus("connect duplicate 409", await req("POST", "/api/connections", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, kind: "ad_account", externalId: "act_sandbox_meta_001" } }), 409);

  const syncRes = await req("POST", "/api/connections/" + connId + "/action", { token: owner.token, csrf: owner.csrf, body: { action: "sync" } });
  expectStatus("sync sandbox connection", syncRes, 200);
  check("sync sets lastSyncAt", Boolean(syncRes.data?.lastSyncAt), syncRes.data);
  const discRes = await req("POST", "/api/connections/" + connId + "/action", { token: owner.token, csrf: owner.csrf, body: { action: "disconnect" } });
  expectStatus("disconnect connection", discRes, 200);
  eq("disconnected status", discRes.data?.status, "disconnected");
  expectStatus("sync disconnected 409", await req("POST", "/api/connections/" + connId + "/action", { token: owner.token, csrf: owner.csrf, body: { action: "sync" } }), 409);
  const reconRes = await req("POST", "/api/connections/" + connId + "/action", { token: owner.token, csrf: owner.csrf, body: { action: "reconnect" } });
  expectStatus("reconnect sandbox", reconRes, 200);
  eq("reconnected status", reconRes.data?.status, "connected");
  const reconAgain = await req("POST", "/api/connections", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, kind: "ad_account", externalId: "act_sandbox_meta_001" } });
  expectStatus("connect after disconnected/reactivated -> 409 since connected", reconAgain, 409);
  // disconnect then connect again reactivates (200)
  await req("POST", "/api/connections/" + connId + "/action", { token: owner.token, csrf: owner.csrf, body: { action: "disconnect" } });
  const reactivated = await req("POST", "/api/connections", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, kind: "ad_account", externalId: "act_sandbox_meta_001", name: "Reactivated sandbox" } });
  expectStatus("connect reactivates disconnected row", reactivated, 200);
  eq("reactivated same connection id", reactivated.data?.id, connId);
  eq("reactivated status connected", reactivated.data?.status, "connected");

  const syncExpired = await req("POST", "/api/connections/" + CONN.expired + "/action", { token: owner.token, csrf: owner.csrf, body: { action: "sync" } });
  expectStatus("sync expired live token", syncExpired, 200);
  eq("expired token → needs_reauth", syncExpired.data?.status, "needs_reauth");
  check("expired token sets lastError", typeof syncExpired.data?.lastError === "string" && syncExpired.data.lastError.length > 0, syncExpired.data);
  expectStatus("reconnect live connection 409", await req("POST", "/api/connections/" + CONN.expired + "/action", { token: owner.token, csrf: owner.csrf, body: { action: "reconnect" } }), 409);
  expectStatus("marcus action on Lumina connection", await req("POST", "/api/connections/" + connId + "/action", { token: marcus.token, csrf: marcus.csrf, body: { action: "disconnect" } }), 403);
  expectStatus("connection invalid action 422", await req("POST", "/api/connections/" + connId + "/action", { token: owner.token, csrf: owner.csrf, body: { action: "explode" } }), 422);

  const oauthNoAuth = await req("GET", "/api/connections/oauth/meta?workspaceId=" + W.lumina + "&kind=ad_account", { redirect: "manual" });
  check("oauth start unauthenticated → /login", [302, 303, 307, 308].includes(oauthNoAuth.status) && (oauthNoAuth.location || "").endsWith("/login"), { status: oauthNoAuth.status, loc: oauthNoAuth.location });
  const oauthOwner = await req("GET", "/api/connections/oauth/meta?workspaceId=" + W.lumina + "&kind=ad_account", { token: owner.token, redirect: "manual" });
  check("oauth start unconfigured → connections error redirect", [302, 303, 307, 308].includes(oauthOwner.status) && (oauthOwner.location || "").includes("/app/connections?error="), { status: oauthOwner.status, loc: oauthOwner.location });
  check("oauth start error mentions not configured", decodeURIComponent(oauthOwner.location || "").includes("not configured"), oauthOwner.location);
  const oauthBadKind = await req("GET", "/api/connections/oauth/meta?workspaceId=" + W.lumina + "&kind=tiktok_account", { token: owner.token, redirect: "manual" });
  check("oauth start platform/kind mismatch → error redirect", (oauthBadKind.location || "").includes("/app/connections?error="), oauthBadKind.location);
  const oauthCross = await req("GET", "/api/connections/oauth/meta?workspaceId=" + W.lumina + "&kind=ad_account", { token: marcus.token, redirect: "manual" });
  check("oauth start cross-workspace → error redirect", (oauthCross.location || "").includes("/app/connections?error="), oauthCross.location);
  const oauthTiktok = await req("GET", "/api/connections/oauth/tiktok?workspaceId=" + W.lumina + "&kind=tiktok_account", { token: owner.token, redirect: "manual" });
  check("oauth tiktok unconfigured → error redirect", (oauthTiktok.location || "").includes("/app/connections?error="), oauthTiktok.location);

  const cbNoAuth = await req("GET", "/api/connections/oauth/meta/callback?code=x&state=y", { redirect: "manual" });
  check("oauth callback unauthenticated → /login and clears state cookie", [302, 303, 307, 308].includes(cbNoAuth.status) && (cbNoAuth.location || "").endsWith("/login") && cbNoAuth.getSetCookie().some((c) => c.startsWith("rawijli_oauth_state=") && c.includes("Max-Age=0")), { status: cbNoAuth.status, loc: cbNoAuth.location, cookies: cbNoAuth.getSetCookie() });
  const cbErr = await req("GET", "/api/connections/oauth/meta/callback?error=access_denied&state=y", { token: owner.token, redirect: "manual" });
  check("oauth callback provider error → connections error redirect", [302, 303, 307, 308].includes(cbErr.status) && (cbErr.location || "").includes("/app/connections?error=") && decodeURIComponent(cbErr.location || "").includes("access_denied"), { status: cbErr.status, loc: cbErr.location });
  const cbMissing = await req("GET", "/api/connections/oauth/meta/callback?state=forged", { token: owner.token, redirect: "manual" });
  check("oauth callback missing code → error redirect", (cbMissing.location || "").includes("/app/connections?error="), cbMissing.location);

  const boot2 = await req("GET", "/api/bootstrap", { token: owner.token });
  check("bootstrap still hides tokens after connection actions", !boot2.text.includes("super-secret") && !boot2.text.includes("accessTokenEncrypted"));

  console.log("== Phase H: public directory & marketplace ==");
  const pub = await req("GET", "/api/public/freelancers");
  expectStatus("public freelancers", pub, 200);
  check("public directory is array of approved public only", Array.isArray(pub.data) && pub.data.length === 2 && pub.data.every((f) => f.vetting === "approved") && !pub.data.some((f) => f.userId === U.owen) && pub.data.some((f) => f.userId === U.leila), pub.data?.map((f) => f.name));
  const pubSkill = await req("GET", "/api/public/freelancers?skill=graphic_design");
  check("public skill filter", Array.isArray(pubSkill.data) && pubSkill.data.length === 1 && pubSkill.data[0].id === P.leila, pubSkill.data?.map((f) => f.name));
  const pubPlatform = await req("GET", "/api/public/freelancers?platform=tiktok");
  check("public platform filter", pubPlatform.data?.length === 1 && pubPlatform.data[0].id === P.leila);
  const pubAll = await req("GET", "/api/public/freelancers?skill=all&platform=all&q=haddad");
  check("public all/empty filters + q", pubAll.data?.length === 1 && pubAll.data[0].name === "Leila Haddad", pubAll.data?.map((f) => f.name));
  for (const sort of ["rating", "reviews", "rate_asc", "rate_desc", "newest"]) {
    const r = await req("GET", "/api/public/freelancers?sort=" + sort);
    check("public sort " + sort, r.status === 200 && Array.isArray(r.data) && r.data.length === 2);
  }
  expectStatus("public invalid skill 422", await req("GET", "/api/public/freelancers?skill=magic"), 422);
  expectStatus("public invalid platform 422", await req("GET", "/api/public/freelancers?platform=snap"), 422);
  expectStatus("public invalid sort 422", await req("GET", "/api/public/freelancers?sort=bogus"), 422);
  expectStatus("public profile approved", await req("GET", "/api/public/freelancers/" + P.leila), 200);
  expectStatus("public profile non-approved hidden", await req("GET", "/api/public/freelancers/" + P.owen), 404);
  expectStatus("public profile missing 404", await req("GET", "/api/public/freelancers/00000000-0000-4000-8000-000000000000"), 404);
  expectStatus("public profile malformed 404", await req("GET", "/api/public/freelancers/not-a-uuid"), 404);

  const mktList = await req("GET", "/api/marketplace/freelancers?perPage=1&page=1&sort=rating", { token: owner.token });
  expectStatus("marketplace freelancers paginated", mktList, 200);
  check("marketplace pagination meta", mktList.data?.items?.length === 1 && mktList.data.meta?.perPage === 1 && mktList.data.meta?.total === 2, mktList.data?.meta);
  expectStatus("marketplace freelancers anonymous", await req("GET", "/api/marketplace/freelancers"), 401);
  expectStatus("owner views approved profile", await req("GET", "/api/marketplace/freelancers/" + P.leila, { token: owner.token }), 200);
  expectStatus("owner blocked from pending profile", await req("GET", "/api/marketplace/freelancers/" + P.owen, { token: owner.token }), 404);
  expectStatus("admin views pending profile", await req("GET", "/api/marketplace/freelancers/" + P.owen, { token: admin.token }), 200);
  expectStatus("freelancer views own pending profile", await req("GET", "/api/marketplace/freelancers/" + P.owen, { token: owen.token }), 200);
  expectStatus("freelancer blocked from other pending profile", await req("GET", "/api/marketplace/freelancers/" + P.owen, { token: leila.token }), 404);

  // Jobs
  const jobsOwner = await req("GET", "/api/marketplace/jobs?workspaceId=" + W.lumina, { token: owner.token });
  expectStatus("owner lists jobs", jobsOwner, 200);
  check("owner jobs scoped to workspace", jobsOwner.data?.items?.some((j) => j.id === J.j1) && !jobsOwner.data.items.some((j) => j.id === J.j2) && jobsOwner.data.meta?.total === 1, jobsOwner.data?.items?.map((j) => j.title));
  const jobsLeila = await req("GET", "/api/marketplace/jobs", { token: leila.token });
  check("freelancer sees open jobs", jobsLeila.data?.items?.length === 2, jobsLeila.data?.items?.length);
  const jobsSearch = await req("GET", "/api/marketplace/jobs?q=Glow&status=open&perPage=10", { token: leila.token });
  check("jobs search q + status", jobsSearch.data?.items?.length === 1 && jobsSearch.data.items[0].id === J.j1, jobsSearch.data?.items);
  expectStatus("jobs invalid status 422", await req("GET", "/api/marketplace/jobs?status=bogus", { token: leila.token }), 422);
  expectStatus("jobs owner other workspace", await req("GET", "/api/marketplace/jobs?workspaceId=" + W.lumina, { token: marcus.token }), 403);

  const createdJob = await req("POST", "/api/marketplace/jobs", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, title: "Smoke brief — creative testing", description: "Test hooks", skills: ["media_buying"], platforms: ["meta", "tiktok"], budget: 800, durationDays: 7 } });
  expectStatus("owner creates job", createdJob, 201);
  eq("job status open", createdJob.data?.status, "open");
  eq("job budget numeric", createdJob.data?.budget, 800);
  const jobId = createdJob.data.id;
  const patchedJob = await req("PATCH", "/api/marketplace/jobs/" + jobId, { token: owner.token, csrf: owner.csrf, body: { title: "Smoke brief — updated", status: "reviewing" } });
  expectStatus("owner patches job", patchedJob, 200);
  eq("job patched title", patchedJob.data?.title, "Smoke brief — updated");
  eq("job patched status", patchedJob.data?.status, "reviewing");
  expectStatus("job invalid skills 422", await req("POST", "/api/marketplace/jobs", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, title: "Bad", skills: ["mind_reading"], budget: 100 } }), 422);
  expectStatus("leila cannot create job", await req("POST", "/api/marketplace/jobs", { token: leila.token, csrf: leila.csrf, body: { workspaceId: W.lumina, title: "Nope", skills: ["media_buying"], budget: 100 } }), 403);
  expectStatus("marcus cannot patch Lumina job", await req("PATCH", "/api/marketplace/jobs/" + jobId, { token: marcus.token, csrf: marcus.csrf, body: { title: "Hack" } }), 403);

  const draft = await req("POST", "/api/marketplace/jobs/ai-draft", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina } });
  expectStatus("ai draft job", draft, 200);
  eq("ai draft title targets weakest campaign", draft.data?.title, "Pause the leak - Meta buyer sprint");
  check("ai draft is not persisted (no id)", draft.data && !("id" in draft.data), draft.data);
  eq("ai draft budget clamp/round", draft.data?.budget, 1250);
  check("ai draft description cites weakest campaign", (draft.data?.description || "").includes("Retargeting — Ritual Kit"), draft.data?.description);
  eq("ai draft skills", draft.data?.skills, ["media_buying"]);
  eq("ai draft platforms", draft.data?.platforms, ["meta"]);
  eq("ai draft aiGenerated flag", draft.data?.aiGenerated, true);
  const draftPlan = await req("POST", "/api/marketplace/jobs/ai-draft", { token: plan.token, csrf: plan.csrf, body: { workspaceId: plan.ws } });
  expectStatus("ai draft on empty workspace", draftPlan, 200);
  eq("ai draft empty workspace fallback title", draftPlan.data?.title, "Launch the first paid campaign sprint");
  expectStatus("leila cannot ai-draft", await req("POST", "/api/marketplace/jobs/ai-draft", { token: leila.token, csrf: leila.csrf, body: { workspaceId: W.lumina } }), 403);

  // proposals
  const prop = await req("POST", "/api/marketplace/jobs/" + J.j1 + "/propose", { token: leila.token, csrf: leila.csrf, body: { cover: "I can run this sprint end to end.", bid: 1200, days: 10 } });
  expectStatus("leila proposes to job", prop, 201);
  eq("proposal status sent", prop.data?.status, "sent");
  const propResubmit = await req("POST", "/api/marketplace/jobs/" + J.j1 + "/propose", { token: leila.token, csrf: leila.csrf, body: { cover: "Updated cover after review", bid: 1250, days: 12 } });
  expectStatus("re-proposing upserts existing proposal (201)", propResubmit, 201);
  eq("proposal upsert keeps id, resets sent, updates bid", [propResubmit.data?.id, propResubmit.data?.status, propResubmit.data?.bid], [prop.data.id, "sent", 1250]);
  expectStatus("owner cannot propose", await req("POST", "/api/marketplace/jobs/" + J.j1 + "/propose", { token: owner.token, csrf: owner.csrf, body: { cover: "Nope", bid: 100, days: 2 } }), 403);
  expectStatus("unvetted cannot propose", await req("POST", "/api/marketplace/jobs/" + J.j1 + "/propose", { token: owen.token, csrf: owen.csrf, body: { cover: "Nope", bid: 100, days: 2 } }), 403);
  const closedJob = await req("POST", "/api/marketplace/jobs", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, title: "Closing soon", skills: ["copywriting"], budget: 300 } });
  await req("PATCH", "/api/marketplace/jobs/" + closedJob.data.id, { token: owner.token, csrf: owner.csrf, body: { status: "closed" } });
  expectStatus("propose to closed job 409", await req("POST", "/api/marketplace/jobs/" + closedJob.data.id + "/propose", { token: leila.token, csrf: leila.csrf, body: { cover: "Too late", bid: 100, days: 2 } }), 409);

  // invitations
  const invite = await req("POST", "/api/marketplace/invitations", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, freelancerId: P.jonas, reason: "Join our buyer bench" } });
  expectStatus("owner creates invitation", invite, 201);
  eq("invitation open", invite.data?.status, "open");
  const inviteId = invite.data.id;
  expectStatus("duplicate open invitation 409", await req("POST", "/api/marketplace/invitations", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, freelancerId: P.jonas } }), 409);
  expectStatus("invite unapproved freelancer 422", await req("POST", "/api/marketplace/invitations", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, freelancerId: P.owen } }), 422);
  const inviteLeila = await req("POST", "/api/marketplace/invitations", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, freelancerId: P.leila, reason: "Additional scope" } });
  expectStatus("owner creates invitation for leila", inviteLeila, 201);
  expectStatus("leila cannot respond to jonas invitation", await req("PATCH", "/api/marketplace/invitations/" + inviteId, { token: leila.token, csrf: leila.csrf, body: { accept: true } }), 403);
  expectStatus("marcus cannot respond to lumina invitation", await req("PATCH", "/api/marketplace/invitations/" + inviteId, { token: marcus.token, csrf: marcus.csrf, body: { accept: true } }), 403);
  const leilaInvites = await req("GET", "/api/marketplace/invitations", { token: leila.token });
  check("leila invitations list", Array.isArray(leilaInvites.data) && leilaInvites.data.some((i) => i.id === inviteLeila.data.id) && !leilaInvites.data.some((i) => i.id === inviteId), leilaInvites.data);
  const ownerInvites = await req("GET", "/api/marketplace/invitations?workspaceId=" + W.lumina, { token: owner.token });
  check("owner invitations list scoped", Array.isArray(ownerInvites.data) && ownerInvites.data.some((i) => i.id === inviteId) && ownerInvites.data.every((i) => i.workspaceId === W.lumina), ownerInvites.data?.length);
  const jonasAccept = await req("PATCH", "/api/marketplace/invitations/" + inviteId, { token: jonas.token, csrf: jonas.csrf, body: { accept: true } });
  expectStatus("jonas accepts invitation", jonasAccept, 200);
  eq("invitation accepted", jonasAccept.data?.status, "accepted");
  const jonasGrant = await q("select access_enabled, permissions from grants where workspace_id = $1 and freelancer_id = $2", [W.lumina, P.jonas]);
  check("accepting invitation creates grant with view_analytics", jonasGrant.length === 1 && jonasGrant[0].access_enabled === true && jonasGrant[0].permissions.view_analytics === true, jonasGrant);
  expectStatus("jonas now reads Lumina analytics", await req("GET", analyticsPath, { token: jonas.token }), 200);
  expectStatus("accept invitation twice 409", await req("PATCH", "/api/marketplace/invitations/" + inviteId, { token: jonas.token, csrf: jonas.csrf, body: { accept: true } }), 409);
  const invite2 = await req("POST", "/api/marketplace/invitations", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, freelancerId: P.jonas } });
  expectStatus("new invitation after accepted allowed", invite2, 201);
  expectStatus("owner cannot accept invitation (422)", await req("PATCH", "/api/marketplace/invitations/" + invite2.data.id, { token: owner.token, csrf: owner.csrf, body: { accept: true } }), 422);
  const ownerDecline = await req("PATCH", "/api/marketplace/invitations/" + invite2.data.id, { token: owner.token, csrf: owner.csrf, body: { accept: false } });
  expectStatus("owner declines invitation", ownerDecline, 200);
  eq("owner declined status", ownerDecline.data?.status, "declined");
  expectStatus("marcus deletes lumina invitation", await req("DELETE", "/api/marketplace/invitations/" + inviteLeila.data.id, { token: marcus.token, csrf: marcus.csrf }), 403);
  expectStatus("leila deletes own invitation", await req("DELETE", "/api/marketplace/invitations/" + inviteLeila.data.id, { token: leila.token, csrf: leila.csrf }), 403);
  const delInvite = await req("DELETE", "/api/marketplace/invitations/" + inviteLeila.data.id, { token: owner.token, csrf: owner.csrf });
  expectStatus("owner deletes invitation", delInvite, 200);
  eq("delete invitation ok", delInvite.data?.ok, true);

  console.log("== Phase I: hire & contracts ==");
  const hireRes = await req("POST", "/api/marketplace/hire", {
    token: owner.token,
    csrf: owner.csrf,
    body: { workspaceId: W.lumina, jobId: J.j1, freelancerId: P.leila, title: "Glow Serum Launch — media buying sprint", amount: 1200, milestones: [{ title: "Kickoff", amount: 360 }, { title: "Delivery", amount: 840 }] },
  });
  expectStatus("owner hires leila", hireRes, 201);
  const hireContract = hireRes.data?.contract;
  check("hire returns contract + grant", hireContract?.id && hireRes.data?.grant?.id, hireRes.data);
  eq("hire contract active", hireContract?.status, "active");
  eq("hire contract milestones", hireContract?.milestones?.map((m) => [m.title, m.amount, m.status]), [["Kickoff", 360, "pending"], ["Delivery", 840, "pending"]]);
  const hiredJobRow = await q("select status from job_briefs where id = $1", [J.j1]);
  eq("job status hired", hiredJobRow[0].status, "hired");
  const propRow = await q("select status from proposals where job_id = $1 and freelancer_id = $2", [J.j1, P.leila]);
  eq("proposal accepted on hire", propRow[0].status, "accepted");
  const hireEscrow = await q("select status, amount from transactions where contract_id = $1 and type = 'escrow_hold'", [hireContract.id]);
  check("hire creates escrow hold", hireEscrow.length === 1 && hireEscrow[0].status === "held" && Number(hireEscrow[0].amount) === 1200, hireEscrow);
  const existingGrantAfterHire = await q("select access_enabled, permissions from grants where id = $1", [leilaLuminaGrant]);
  check("hire preserves existing grant permissions", existingGrantAfterHire[0].access_enabled === true && existingGrantAfterHire[0].permissions.adjust_budgets === true && existingGrantAfterHire[0].permissions.view_analytics === true && existingGrantAfterHire[0].permissions.upload_creatives === true, existingGrantAfterHire[0]);
  const hireNotif = await q("select title, href from notifications where user_id = $1 and title = 'You were hired'", [U.leila]);
  check("hire notifies freelancer /pro", hireNotif.length >= 1 && hireNotif[0].href === "/pro", hireNotif);
  expectStatus("hire on already hired job 409", await req("POST", "/api/marketplace/hire", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, jobId: J.j1, freelancerId: P.leila, amount: 1200 } }), 409);
  expectStatus("update hired job 409", await req("PATCH", "/api/marketplace/jobs/" + J.j1, { token: owner.token, csrf: owner.csrf, body: { title: "Change" } }), 409);
  expectStatus("propose to hired job 409", await req("POST", "/api/marketplace/jobs/" + J.j1 + "/propose", { token: leila.token, csrf: leila.csrf, body: { cover: "late", bid: 10, days: 1 } }), 409);
  expectStatus("marcus hires on Lumina job 409? job hired → 403 first", await req("POST", "/api/marketplace/hire", { token: marcus.token, csrf: marcus.csrf, body: { workspaceId: W.lumina, jobId: J.j1, freelancerId: P.leila, amount: 1200 } }), 403);

  // new-workspace hire: fresh grant defaults
  const planJob = await req("POST", "/api/marketplace/jobs", { token: plan.token, csrf: plan.csrf, body: { workspaceId: plan.ws, title: "Plan Co — first buyer", skills: ["media_buying"], budget: 1000, durationDays: 14 } });
  expectStatus("plan owner creates job", planJob, 201);
  const planProp = await req("POST", "/api/marketplace/jobs/" + planJob.data.id + "/propose", { token: leila.token, csrf: leila.csrf, body: { cover: "Ready to start.", bid: 1000, days: 14 } });
  expectStatus("leila proposes to plan job", planProp, 201);
  const planHire = await req("POST", "/api/marketplace/hire", { token: plan.token, csrf: plan.csrf, body: { workspaceId: plan.ws, jobId: planJob.data.id, freelancerId: P.leila } });
  expectStatus("plan owner hires leila (defaults)", planHire, 201);
  const planGrant = planHire.data?.grant;
  check("new grant defaults to view_analytics + upload_creatives only", planGrant?.accessEnabled === true && planGrant?.permissions?.view_analytics === true && planGrant?.permissions?.upload_creatives === true && planGrant?.permissions?.draft_campaigns === false && planGrant?.permissions?.adjust_budgets === false && planGrant?.permissions?.schedule_posts === false, planGrant);
  eq("default hire milestones 30/70", planHire.data?.contract?.milestones?.map((m) => m.amount), [300, 700]);
  eq("default hire contract amount from job budget", planHire.data?.contract?.amount, 1000);
  const planJob2 = await req("POST", "/api/marketplace/jobs", { token: plan.token, csrf: plan.csrf, body: { workspaceId: plan.ws, title: "Plan Co — second buyer", skills: ["media_buying"], budget: 500 } });
  await req("POST", "/api/marketplace/hire", { token: plan.token, csrf: plan.csrf, body: { workspaceId: plan.ws, jobId: planJob2.data.id, freelancerId: P.leila, amount: 100, milestones: [{ title: "A", amount: 60 }, { title: "B", amount: 60 }] } });
  const planJobFocus = await req("POST", "/api/marketplace/jobs", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, title: "Copy brief", skills: ["copywriting"], budget: 500 } });
  expectStatus("hire unapproved freelancer 422", await req("POST", "/api/marketplace/hire", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, jobId: planJobFocus.data.id, freelancerId: P.owen, amount: 500 } }), 422);
  // second Lumina hire for owner-opened dispute test
  const secondHire = await req("POST", "/api/marketplace/hire", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, jobId: planJobFocus.data.id, freelancerId: P.leila, amount: 500 } });
  expectStatus("second lumina hire", secondHire, 201);

  console.log("== Phase J: messaging & notifications ==");
  const threadNew = await req("POST", "/api/threads", { token: marcus.token, csrf: marcus.csrf, body: { participantId: U.leila, workspaceId: W.north, body: "Hello Leila - NorthPeak kickoff." } });
  expectStatus("marcus opens thread with leila", threadNew, 201);
  eq("thread created flag true", threadNew.data?.created, true);
  eq("thread participants sorted pair", threadNew.data?.thread?.participants?.slice().sort(), [U.leila, U.marcus].sort());
  eq("new thread opening message is lastMessage", threadNew.data?.thread?.lastMessage, "Hello Leila - NorthPeak kickoff.");
  const marcusThreadId = threadNew.data.thread.id;
  const marcusMsgs = await req("GET", "/api/threads/" + marcusThreadId + "/messages", { token: marcus.token });
  check("new thread has opening message from owner", marcusMsgs.status === 200 && marcusMsgs.data?.length === 1 && marcusMsgs.data[0].body === "Hello Leila - NorthPeak kickoff." && marcusMsgs.data[0].fromId === U.marcus, marcusMsgs.data);
  const threadAgain = await req("POST", "/api/threads", { token: owner.token, csrf: owner.csrf, body: { participantId: U.leila, workspaceId: W.lumina, body: "Hi Leila — welcome aboard." } });
  expectStatus("owner reuses existing thread with opening message", threadAgain, 200);
  eq("thread reused flag false", threadAgain.data?.created, false);
  const threadId = threadAgain.data.thread.id;
  check("reused thread differs from marcus-leila thread", Boolean(threadId) && threadId !== marcusThreadId, { threadId, marcusThreadId });
  check("thread lastMessage updated", threadAgain.data?.thread?.lastMessage === "Hi Leila — welcome aboard.", threadAgain.data?.thread);
  const dmOwner = await req("POST", "/api/threads/" + threadId + "/messages", { token: owner.token, csrf: owner.csrf, body: { body: "Kickoff call tomorrow at 10?" } });
  expectStatus("owner sends DM", dmOwner, 201);
  eq("DM fromId owner", dmOwner.data?.fromId, U.owner);
  const dmLeila = await req("POST", "/api/threads/" + threadId + "/messages", { token: leila.token, csrf: leila.csrf, body: { body: "Works for me." } });
  expectStatus("leila sends DM", dmLeila, 201);
  eq("DM fromId leila", dmLeila.data?.fromId, U.leila);
  const dmForm = new FormData();
  dmForm.append("body", "Here is the deck.");
  dmForm.append("file", new File([Buffer.from("deck-bytes")], "deck.txt", { type: "text/plain" }));
  const dmFile = await req("POST", "/api/threads/" + threadId + "/messages", { token: leila.token, csrf: leila.csrf, form: dmForm });
  expectStatus("leila sends DM with file", dmFile, 201);
  check("DM attachment path stored", typeof dmFile.data?.attachmentPath === "string" && dmFile.data.attachmentPath.startsWith("/uploads/messages/"), dmFile.data);
  if (dmFile.data?.attachmentPath) createdUploads.push(dmFile.data.attachmentPath);
  expectStatus("empty DM rejected", await req("POST", "/api/threads/" + threadId + "/messages", { token: leila.token, csrf: leila.csrf, body: { body: "   " } }), 422);
  const msgs = await req("GET", "/api/threads/" + threadId + "/messages", { token: leila.token });
  expectStatus("leila lists thread messages", msgs, 200);
  check("thread messages ordered", Array.isArray(msgs.data) && msgs.data.length >= 5 && msgs.data.at(-1).attachmentPath === dmFile.data?.attachmentPath && msgs.data.findIndex((x) => x.body === "Kickoff call tomorrow at 10?") < msgs.data.findIndex((x) => x.body === "Works for me.") && msgs.data.findIndex((x) => x.body === "Works for me.") < msgs.data.findIndex((x) => x.body === "Here is the deck."), msgs.data?.map((x) => x.body));
  expectStatus("marcus reads lumina thread", await req("GET", "/api/threads/" + threadId + "/messages", { token: marcus.token }), 403);
  expectStatus("marcus posts to lumina thread", await req("POST", "/api/threads/" + threadId + "/messages", { token: marcus.token, csrf: marcus.csrf, body: { body: "intrude" } }), 403);
  expectStatus("invalid thread id 404", await req("GET", "/api/threads/00000000-0000-4000-8000-000000000000/messages", { token: owner.token }), 404);
  const ownerThreads = await req("GET", "/api/threads", { token: owner.token });
  expectStatus("owner lists threads", ownerThreads, 200);
  check("owner threads include lumina+leila thread", Array.isArray(ownerThreads.data) && ownerThreads.data.some((t) => t.id === threadId));

  expectStatus("owner cannot message admin", await req("POST", "/api/threads", { token: owner.token, csrf: owner.csrf, body: { participantId: U.admin } }), 403);
  expectStatus("owner cannot message another owner", await req("POST", "/api/threads", { token: owner.token, csrf: owner.csrf, body: { participantId: U.marcus } }), 403);
  expectStatus("thread with self rejected", await req("POST", "/api/threads", { token: owner.token, csrf: owner.csrf, body: { participantId: U.owner } }), 422);
  expectStatus("admin cannot create thread", await req("POST", "/api/threads", { token: admin.token, csrf: admin.csrf, body: { participantId: U.owner } }), 403);
  const newFree = await req("POST", "/api/auth/register", { body: { name: "Davis New", email: "davis@example.test", password: "password123", role: "freelancer", headline: "New copywriter" } });
  expectStatus("register new freelancer", newFree, 201);
  const davisCookie = newFree.getSetCookie().find((c) => c.startsWith("rawijli_session="));
  const davis = { token: davisCookie.split(";")[0].slice("rawijli_session=".length), csrf: newFree.data.csrfToken };
  expectStatus("new freelancer without relationship cannot message owner", await req("POST", "/api/threads", { token: davis.token, csrf: davis.csrf, body: { participantId: U.owner } }), 403);
  expectStatus("marcus workspaceId mismatch when starting thread", await req("POST", "/api/threads", { token: leila.token, csrf: leila.csrf, body: { participantId: U.owner, workspaceId: W.north } }), 422);

  // notifications
  const notifs = await req("GET", "/api/notifications?unread=true&perPage=5", { token: leila.token });
  expectStatus("leila lists unread notifications", notifs, 200);
  check("notifications payload shape", Array.isArray(notifs.data?.items) && notifs.data?.unreadCount > 0 && typeof notifs.data?.meta?.total === "number", { unread: notifs.data?.unreadCount, meta: notifs.data?.meta });
  const firstNotif = notifs.data.items[0];
  expectStatus("owner cannot mark leila notification read", await req("POST", "/api/notifications/" + firstNotif.id + "/read", { token: owner.token, csrf: owner.csrf }), 404);
  const readOne = await req("POST", "/api/notifications/" + firstNotif.id + "/read", { token: leila.token, csrf: leila.csrf });
  expectStatus("leila marks notification read", readOne, 200);
  eq("notification read true", readOne.data?.read, true);
  const notifsAfter = await req("GET", "/api/notifications?unread=true", { token: leila.token });
  check("unreadCount decremented", notifsAfter.data.unreadCount === notifs.data.unreadCount - 1, { before: notifs.data.unreadCount, after: notifsAfter.data.unreadCount });
  const readAll = await req("POST", "/api/notifications/read-all", { token: leila.token, csrf: leila.csrf });
  expectStatus("leila marks all read", readAll, 200);
  check("read-all updated count", readAll.data?.ok === true && readAll.data?.updated >= 1, readAll.data);
  const notifsZero = await req("GET", "/api/notifications?unread=true", { token: leila.token });
  eq("unreadCount now zero", notifsZero.data?.unreadCount, 0);
  const notifsRead = await req("GET", "/api/notifications?unread=false", { token: leila.token });
  check("unread=false returns read only", notifsRead.data?.items?.length >= 1 && notifsRead.data.items.every((n) => n.read === true));
  expectStatus("notifications anonymous", await req("GET", "/api/notifications"), 401);

  console.log("== Phase K: milestones & disputes ==");
  expectStatus("marcus cannot pay lumina milestone", await req("PATCH", "/api/marketplace/milestones/" + M.m2, { token: marcus.token, csrf: marcus.csrf, body: { action: "pay" } }), 403);
  expectStatus("leila cannot pay milestone", await req("PATCH", "/api/marketplace/milestones/" + M.m2, { token: leila.token, csrf: leila.csrf, body: { action: "pay" } }), 403);
  expectStatus("leila cannot approve milestone", await req("PATCH", "/api/marketplace/milestones/" + M.m2, { token: leila.token, csrf: leila.csrf, body: { action: "approve" } }), 403);
  expectStatus("freelancer cannot submit others milestone (m3 is NorthPeak/Leila; use owner)", await req("PATCH", "/api/marketplace/milestones/" + M.m3, { token: owner.token, csrf: owner.csrf, body: { action: "submit" } }), 403);
  const payM2 = await req("PATCH", "/api/marketplace/milestones/" + M.m2, { token: owner.token, csrf: owner.csrf, body: { action: "pay" } });
  expectStatus("owner pays milestone m2", payM2, 200);
  eq("m2 paid", payM2.data?.status, "paid");
  eq("m2 done true", payM2.data?.done, true);
  const k1Row = await q("select status from contracts where id = $1", [K1]);
  eq("K1 completed after final milestone paid", k1Row[0].status, "completed");
  const k1Fee = await q("select amount, status from transactions where contract_id = $1 and type = 'marketplace_fee' order by created_at asc", [K1]);
  check("K1 marketplace fees recorded (45 + 105)", k1Fee.length === 2 && k1Fee.some((t) => Number(t.amount) === 105) && k1Fee.every((t) => t.status === "completed"), k1Fee);
  const k1Escrow = await q("select status from transactions where contract_id = $1 and type = 'escrow_hold'", [K1]);
  check("K1 escrow released", k1Escrow.length === 1 && k1Escrow[0].status === "released", k1Escrow);
  expectStatus("pay m2 again 409", await req("PATCH", "/api/marketplace/milestones/" + M.m2, { token: owner.token, csrf: owner.csrf, body: { action: "pay" } }), 409);
  expectStatus("submit on completed contract 409", await req("PATCH", "/api/marketplace/milestones/" + M.m1, { token: leila.token, csrf: leila.csrf, body: { action: "submit" } }), 409);
  expectStatus("dispute on completed contract 409", await req("POST", "/api/contracts/" + K1 + "/disputes", { token: leila.token, csrf: leila.csrf, body: { reason: "Too late" } }), 409);

  // NorthPeak K2 full lifecycle
  const subM3 = await req("PATCH", "/api/marketplace/milestones/" + M.m3, { token: leila.token, csrf: leila.csrf, body: { action: "submit" } });
  expectStatus("leila submits m3", subM3, 200);
  eq("m3 submitted", subM3.data?.status, "submitted");
  expectStatus("submit m3 again 409", await req("PATCH", "/api/marketplace/milestones/" + M.m3, { token: leila.token, csrf: leila.csrf, body: { action: "submit" } }), 409);
  expectStatus("marcus cannot approve as? (owner yes) - leila cannot approve", await req("PATCH", "/api/marketplace/milestones/" + M.m3, { token: leila.token, csrf: leila.csrf, body: { action: "approve" } }), 403);
  const apprM3 = await req("PATCH", "/api/marketplace/milestones/" + M.m3, { token: marcus.token, csrf: marcus.csrf, body: { action: "approve" } });
  expectStatus("marcus approves m3", apprM3, 200);
  eq("m3 approved", apprM3.data?.status, "approved");
  expectStatus("marcus cannot submit m3", await req("PATCH", "/api/marketplace/milestones/" + M.m3, { token: marcus.token, csrf: marcus.csrf, body: { action: "submit" } }), 403);
  const payM3 = await req("PATCH", "/api/marketplace/milestones/" + M.m3, { token: marcus.token, csrf: marcus.csrf, body: { action: "pay" } });
  expectStatus("marcus pays m3", payM3, 200);
  const k2Mid = await q("select status from contracts where id = $1", [K2]);
  eq("K2 still active after partial pay", k2Mid[0].status, "active");
  const k2EscrowMid = await q("select status from transactions where contract_id = $1 and type = 'escrow_hold'", [K2]);
  eq("K2 escrow still held after partial pay", k2EscrowMid[0].status, "held");
  const k2Fee = await q("select amount from transactions where contract_id = $1 and type = 'marketplace_fee'", [K2]);
  check("K2 fee 10% recorded", k2Fee.length === 1 && Number(k2Fee[0].amount) === 40, k2Fee);
  await req("PATCH", "/api/marketplace/milestones/" + M.m4, { token: leila.token, csrf: leila.csrf, body: { action: "submit" } });
  await req("PATCH", "/api/marketplace/milestones/" + M.m4, { token: marcus.token, csrf: marcus.csrf, body: { action: "approve" } });
  const payM4 = await req("PATCH", "/api/marketplace/milestones/" + M.m4, { token: marcus.token, csrf: marcus.csrf, body: { action: "pay" } });
  expectStatus("marcus pays m4", payM4, 200);
  const k2End = await q("select status from contracts where id = $1", [K2]);
  eq("K2 completed", k2End[0].status, "completed");
  const k2EscrowEnd = await q("select status from transactions where contract_id = $1 and type = 'escrow_hold'", [K2]);
  eq("K2 escrow released", k2EscrowEnd[0].status, "released");
  expectStatus("marcus pays m4 again 409", await req("PATCH", "/api/marketplace/milestones/" + M.m4, { token: marcus.token, csrf: marcus.csrf, body: { action: "pay" } }), 409);

  // disputes
  const disputeReason = "Deliverable was rejected but no revision notes were shared.";
  const dispLeila = await req("POST", "/api/contracts/" + planHire.data.contract.id + "/disputes", { token: leila.token, csrf: leila.csrf, body: { reason: disputeReason } });
  expectStatus("leila opens dispute on active contract", dispLeila, 201);
  eq("dispute status open", dispLeila.data?.status, "open");
  const planContractRow = await q("select status from contracts where id = $1", [planHire.data.contract.id]);
  eq("contract marked disputed", planContractRow[0].status, "disputed");
  const dispRow = await q("select contract_id, status, opened_by from disputes where id = $1", [dispLeila.data.id]);
  check("dispute row persisted", dispRow[0].contract_id === planHire.data.contract.id && dispRow[0].opened_by === U.leila && dispRow[0].status === "open", dispRow);
  const planOwnerNotif = await q("select href from notifications where user_id = $1 and title = 'Contract dispute opened'", [plan.id]);
  check("freelancer dispute notifies owner /admin/disputes", planOwnerNotif.some((n) => n.href === "/admin/disputes"), planOwnerNotif);
  const dispAgain = await req("POST", "/api/contracts/" + planHire.data.contract.id + "/disputes", { token: leila.token, csrf: leila.csrf, body: { reason: "Again" } });
  expectStatus("second dispute on disputed contract 409", dispAgain, 409);
  expectStatus("milestone submit on disputed contract 409", await req("PATCH", "/api/marketplace/milestones/" + planHire.data.contract.milestones[0].id, { token: leila.token, csrf: leila.csrf, body: { action: "submit" } }), 409);
  expectStatus("marcus opens dispute on Leila/Lumina contract", await req("POST", "/api/contracts/" + hireContract.id + "/disputes", { token: marcus.token, csrf: marcus.csrf, body: { reason: "intrude" } }), 403);
  expectStatus("freelancer jonas opens dispute on not-his contract", await req("POST", "/api/contracts/" + hireContract.id + "/disputes", { token: jonas.token, csrf: jonas.csrf, body: { reason: "intrude" } }), 403);
  const dispOwner = await req("POST", "/api/contracts/" + hireContract.id + "/disputes", { token: owner.token, csrf: owner.csrf, body: { reason: "Scope creep on the launch sprint." } });
  expectStatus("owner opens dispute on active contract", dispOwner, 201);
  const luminaContractRow = await q("select status from contracts where id = $1", [hireContract.id]);
  eq("lumina hire contract disputed", luminaContractRow[0].status, "disputed");
  const leilaDispNotif = await q("select href from notifications where user_id = $1 and title = 'Contract dispute opened'", [U.leila]);
  check("owner dispute notifies freelancer /pro/contracts", leilaDispNotif.some((n) => n.href === "/pro/contracts"), leilaDispNotif);
  expectStatus("dispute empty reason 422", await req("POST", "/api/contracts/" + secondHire.data.contract.id + "/disputes", { token: owner.token, csrf: owner.csrf, body: { reason: "" } }), 422);

  console.log("== Phase L: copilot ==");
  const creditsBefore = Number((await q("select ai_credits_used from users where id = $1", [U.owner]))[0].ai_credits_used);
  const askWaste = await req("POST", "/api/copilot/ask", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, content: "Where is the waste?" } });
  expectStatus("copilot waste question", askWaste, 200);
  check("copilot returns user + bot messages", askWaste.data?.userMsg?.id && askWaste.data?.botMsg?.id && askWaste.data.createdCreative === false, askWaste.data?.botMsg?.cards);
  const wasteCards = askWaste.data?.botMsg?.cards ?? [];
  const wasteCampaignCard = wasteCards.find((c) => c.kind === "campaign");
  const activeForWaste = await q("select id, name, spend::float as spend, revenue::float as revenue from campaigns where workspace_id = $1 and status = 'active' order by created_at asc", [W.lumina]);
  const expectedWorst = activeForWaste.map((c) => ({ ...c, cr: c.spend > 0 ? c.revenue / c.spend : 0 })).sort((a, b) => a.cr - b.cr)[0];
  check("copilot waste identifies weakest campaign (legacy card)", wasteCampaignCard?.title === expectedWorst?.name && wasteCampaignCard?.href === "/app/ads?campaign=" + expectedWorst?.id && wasteCampaignCard?.meta?.campaignId === expectedWorst?.id, { card: wasteCampaignCard, expectedWorst });
  check("copilot waste includes sandbox freelancer follow-up card", wasteCards.some((c) => c.kind === "freelancer" && Boolean(c.freelancerId)), wasteCards);
  check("copilot waste reply cites campaign", (askWaste.data?.botMsg?.content || "").includes(expectedWorst?.name ?? ""), askWaste.data?.botMsg?.content);
  check("copilot credits incremented by 1 on caller", Number((await q("select ai_credits_used from users where id = $1", [U.owner]))[0].ai_credits_used) === creditsBefore + 1);
  check("copilot messages carry caller userId", askWaste.data?.userMsg?.userId === U.owner && askWaste.data?.botMsg?.userId === U.owner);
  check("copilot charge writes credit transaction row", Number((await q("select count(*) as c from ai_credit_transactions where user_id = $1 and type = 'charge' and reason = 'copilot.asked'", [U.owner]))[0].c) === 1);

  const calCountBefore = Number((await q("select count(*) as c from calendar_items where workspace_id = $1", [W.lumina]))[0].c);
  const askPlan = await req("POST", "/api/copilot/ask", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, content: "Draft a 2-week content plan for Instagram" } });
  expectStatus("copilot content plan", askPlan, 200);
  const planCard = (askPlan.data?.botMsg?.cards ?? []).find((c) => c.kind === "plan");
  check("copilot plan card legacy 14-day draft plan", planCard?.title === "14-day draft plan" && (planCard?.body || "").includes("8 reviewable drafts"), planCard);
  const calCountAfter = Number((await q("select count(*) as c from calendar_items where workspace_id = $1", [W.lumina]))[0].c);
  eq("copilot plan inserted 8 draft calendar items", calCountAfter - calCountBefore, 8);
  const draftPlanItems = await q("select status from calendar_items where workspace_id = $1 order by created_at desc limit 8", [W.lumina]);
  check("copilot plan items are drafts", draftPlanItems.every((r) => r.status === "draft"), draftPlanItems);

  const crCountBefore = Number((await q("select count(*) as c from creatives where workspace_id = $1", [W.lumina]))[0].c);
  const askCreative = await req("POST", "/api/copilot/ask", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, content: "Generate an Instagram creative for the Glow Serum" } });
  expectStatus("copilot creative generation", askCreative, 200);
  eq("copilot createdCreative true", askCreative.data?.createdCreative, true);
  const crCard = (askCreative.data?.botMsg?.cards ?? []).find((c) => c.kind === "creative" && c.creativeId);
  check("copilot appends creative card with persisted creativeId", Boolean(crCard?.creativeId) && crCard?.title === "Sandbox concept · Lumina Skincare", crCard);
  const crRow = crCard ? (await q("select path, aspect_ratio from creatives where id = $1", [crCard.creativeId]))[0] : null;
  check("copilot creative persisted with SVG path & 4:5 aspect ratio", Boolean(crRow?.path?.startsWith("/uploads/generated/")) && crRow?.aspect_ratio === "4:5", crRow);
  if (crRow?.path) {
    createdUploads.push(crRow.path);
    const svgFetch = await fetch(BASE + crRow.path);
    const svgText = await svgFetch.text();
    check("generated SVG serves image/svg+xml with sandbox marker", svgFetch.status === 200 && (svgFetch.headers.get("content-type") || "").includes("image/svg+xml") && svgText.includes("SANDBOX GENERATED"), { status: svgFetch.status });
  }
  const crCountAfter = Number((await q("select count(*) as c from creatives where workspace_id = $1", [W.lumina]))[0].c);
  eq("copilot creative persisted", crCountAfter - crCountBefore, 1);

  const askFreelancer = await req("POST", "/api/copilot/ask", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, content: "Find me a media buying freelancer" } });
  expectStatus("copilot freelancer recommendation", askFreelancer, 200);
  const flCards = (askFreelancer.data?.botMsg?.cards ?? []).filter((c) => c.kind === "freelancer");
  check("copilot returns matching freelancer cards (legacy freelancerId)", flCards.length === 1 && flCards[0].freelancerId === P.leila && flCards[0].href === "/app/marketplace/" + P.leila, flCards);
  check("copilot freelancer card names Leila Haddad", flCards[0]?.title === "Leila Haddad" && (askFreelancer.data?.botMsg?.content || "").length > 0, flCards);

  const askMetrics = await req("POST", "/api/copilot/ask", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, content: "How are we doing on ROAS this week?" } });
  expectStatus("copilot metrics question", askMetrics, 200);
  check("copilot metrics reply grounded", /ROAS/.test(askMetrics.data?.botMsg?.content || "") && /\$/.test(askMetrics.data?.botMsg?.content || ""), askMetrics.data?.botMsg?.content);

  const leilaUsedBefore = Number((await q("select ai_credits_used from users where id = $1", [U.leila]))[0].ai_credits_used);
  const marcusUsedBefore = Number((await q("select ai_credits_used from users where id = $1", [U.marcus]))[0].ai_credits_used);
  const askLeila = await req("POST", "/api/copilot/ask", { token: leila.token, csrf: leila.csrf, body: { workspaceId: W.north, content: "Summarize performance" } });
  expectStatus("freelancer with view_analytics can ask copilot", askLeila, 200);
  const leilaUsedAfter = Number((await q("select ai_credits_used from users where id = $1", [U.leila]))[0].ai_credits_used);
  const marcusUsedAfter = Number((await q("select ai_credits_used from users where id = $1", [U.marcus]))[0].ai_credits_used);
  check("copilot charges calling freelancer (Leila) not workspace owner (Marcus)", leilaUsedAfter === leilaUsedBefore + 1 && marcusUsedAfter === marcusUsedBefore, { leilaBefore: leilaUsedBefore, leilaAfter: leilaUsedAfter, marcusBefore: marcusUsedBefore, marcusAfter: marcusUsedAfter });
  expectStatus("jonas (revoked?) no view_analytics on NorthPeak", await req("POST", "/api/copilot/ask", { token: jonas.token, csrf: jonas.csrf, body: { workspaceId: W.north, content: "Where is the waste?" } }), 403);
  expectStatus("new freelancer without grant copilot 403", await req("POST", "/api/copilot/ask", { token: davis.token, csrf: davis.csrf, body: { workspaceId: W.lumina, content: "Where is the waste?" } }), 403);
  expectStatus("marcus cannot ask on Lumina", await req("POST", "/api/copilot/ask", { token: marcus.token, csrf: marcus.csrf, body: { workspaceId: W.lumina, content: "Where is the waste?" } }), 403);

  const ownerCredits = await q("select ai_credits_used, ai_credits_limit from users where id = $1", [U.owner]);
  await q("update users set ai_credits_limit = ai_credits_used where id = $1", [U.owner]);
  const chatCountBeforeLimit = Number((await q("select count(*) as c from chat_messages where workspace_id = $1 and user_id = $2", [W.lumina, U.owner]))[0].c);
  const askLimit = await req("POST", "/api/copilot/ask", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, content: "Where is the waste?" } });
  expectStatus("copilot credit limit 429", askLimit, 429);
  eq("copilot limit error code", askLimit.json?.code, "RATE_LIMITED");
  const chatCountAfterLimit = Number((await q("select count(*) as c from chat_messages where workspace_id = $1 and user_id = $2", [W.lumina, U.owner]))[0].c);
  check("copilot 429 persists zero chat rows", chatCountAfterLimit === chatCountBeforeLimit, { chatCountBeforeLimit, chatCountAfterLimit });
  await q("update users set ai_credits_limit = $1 where id = $2", [ownerCredits[0].ai_credits_limit, U.owner]);
  expectStatus("copilot invalid content 422", await req("POST", "/api/copilot/ask", { token: owner.token, csrf: owner.csrf, body: { workspaceId: W.lumina, content: "" } }), 422);
  const chatRows = await q("select role, content from chat_messages where workspace_id = $1 order by created_at desc limit 2", [W.lumina]);
  check("copilot messages saved (assistant last)", chatRows[0]?.role === "assistant" && chatRows[1]?.role === "user", chatRows);

  console.log("== Phase M: workspace settings, grants, access revocation ==");
  const wsGet = await req("GET", "/api/workspaces/" + W.lumina, { token: owner.token });
  expectStatus("owner gets workspace", wsGet, 200);
  eq("workspace subscription plan", wsGet.data?.subscription?.plan, "scale");
  const wsPatch = await req("PATCH", "/api/workspaces/" + W.lumina, { token: owner.token, csrf: owner.csrf, body: { name: "Lumina Skincare HQ", industry: "Beauty", timezone: "Africa/Lagos", currency: "usd" } });
  expectStatus("owner patches workspace", wsPatch, 200);
  eq("workspace renamed + normalized currency", [wsPatch.data?.name, wsPatch.data?.industry, wsPatch.data?.timezone, wsPatch.data?.currency], ["Lumina Skincare HQ", "Beauty", "Africa/Lagos", "USD"]);
  expectStatus("workspace invalid currency 422", await req("PATCH", "/api/workspaces/" + W.lumina, { token: owner.token, csrf: owner.csrf, body: { currency: "dollars" } }), 422);
  const wsRevert = await req("PATCH", "/api/workspaces/" + W.lumina, { token: owner.token, csrf: owner.csrf, body: { name: "Lumina Skincare" } });
  eq("workspace name restored", wsRevert.data?.name, "Lumina Skincare");
  const accPatch = await req("PATCH", "/api/account", { token: owner.token, csrf: owner.csrf, body: { name: "Lumina Owner", title: "Founder & CEO", company: "Lumina Skincare" } });
  expectStatus("owner patches account", accPatch, 200);
  eq("account patched fields", [accPatch.data?.name, accPatch.data?.title, accPatch.data?.company], ["Lumina Owner", "Founder & CEO", "Lumina Skincare"]);
  check("account patch omits password", !("passwordHash" in (accPatch.data ?? {})));

  const clients = await req("GET", "/api/workspaces/clients", { token: leila.token });
  expectStatus("leila lists client workspaces", clients, 200);
  const clientNames = (clients.data ?? []).map((w) => w.name);
  check("client workspaces include Lumina + NorthPeak", clientNames.includes("Lumina Skincare") && clientNames.includes("NorthPeak Fitness"), clientNames);
  expectStatus("owner cannot list client workspaces", await req("GET", "/api/workspaces/clients", { token: owner.token }), 403);

  const grantList = await req("GET", "/api/workspaces/" + W.lumina + "/grants", { token: owner.token });
  expectStatus("owner lists grants", grantList, 200);
  check("grants list has leila/jonas", Array.isArray(grantList.data) && grantList.data.some((g) => g.freelancerId === P.leila) && grantList.data.some((g) => g.freelancerId === P.jonas), grantList.data?.map((g) => g.freelancerId));
  const grantSearch = await req("GET", "/api/workspaces/" + W.lumina + "/grants?q=Haddad", { token: owner.token });
  check("grants search by freelancer name", grantSearch.data?.length === 1 && grantSearch.data[0].freelancerId === P.leila, grantSearch.data);
  const createGrant = await req("POST", "/api/workspaces/" + W.lumina + "/grants", { token: owner.token, csrf: owner.csrf, body: { freelancerId: P.owen, accessEnabled: true, permissions: { view_analytics: true, schedule_posts: true } } });
  expectStatus("owner creates grant", createGrant, 201);
  eq("new grant permissions normalized", [createGrant.data?.permissions?.view_analytics, createGrant.data?.permissions?.schedule_posts, createGrant.data?.permissions?.adjust_budgets], [true, true, false]);
  expectStatus("duplicate grant 409", await req("POST", "/api/workspaces/" + W.lumina + "/grants", { token: owner.token, csrf: owner.csrf, body: { freelancerId: P.owen } }), 409);
  expectStatus("grant unknown freelancer 404", await req("POST", "/api/workspaces/" + W.lumina + "/grants", { token: owner.token, csrf: owner.csrf, body: { freelancerId: "00000000-0000-4000-8000-000000000000" } }), 404);
  const grantPatch1 = await req("PATCH", "/api/grants/" + createGrant.data.id, { token: owner.token, csrf: owner.csrf, body: { accessEnabled: false } });
  expectStatus("owner disables grant access", grantPatch1, 200);
  eq("grant access disabled", grantPatch1.data?.accessEnabled, false);
  const grantPatch2 = await req("PATCH", "/api/grants/" + createGrant.data.id, { token: owner.token, csrf: owner.csrf, body: { permission: "view_analytics", value: true } });
  eq("grant permission patched", grantPatch2.data?.permissions?.view_analytics, true);
  expectStatus("grant unknown permission 422", await req("PATCH", "/api/grants/" + createGrant.data.id, { token: owner.token, csrf: owner.csrf, body: { permission: "launch_rockets", value: true } }), 422);
  expectStatus("grant empty patch 422", await req("PATCH", "/api/grants/" + createGrant.data.id, { token: owner.token, csrf: owner.csrf, body: {} }), 422);
  expectStatus("marcus patches lumina grant", await req("PATCH", "/api/grants/" + createGrant.data.id, { token: marcus.token, csrf: marcus.csrf, body: { accessEnabled: true } }), 403);
  const grantDel = await req("DELETE", "/api/grants/" + createGrant.data.id, { token: owner.token, csrf: owner.csrf });
  expectStatus("owner deletes grant", grantDel, 200);
  eq("delete grant ok", grantDel.data?.ok, true);
  expectStatus("delete grant again 404", await req("DELETE", "/api/grants/" + createGrant.data.id, { token: owner.token, csrf: owner.csrf }), 404);
  // nested grants/[id] route alias
  const nestedPatch = await req("PATCH", "/api/workspaces/" + W.lumina + "/grants/" + leilaLuminaGrant, { token: owner.token, csrf: owner.csrf, body: { accessEnabled: true } });
  expectStatus("nested grant route patch", nestedPatch, 200);

  // immediate revocation of Leila's Lumina access
  const revoke = await req("PATCH", "/api/grants/" + leilaLuminaGrant, { token: owner.token, csrf: owner.csrf, body: { accessEnabled: false } });
  expectStatus("revoke leila lumina access", revoke, 200);
  expectStatus("revoked leila analytics 403", await req("GET", analyticsPath, { token: leila.token }), 403);
  expectStatus(
    "revoked leila campaign draft 403",
    await req("POST", "/api/campaigns", { token: leila.token, csrf: leila.csrf, body: { workspaceId: W.lumina, name: "Revoked draft", platform: "meta", objective: "Leads", dailyBudget: 20 } }),
    403,
  );
  expectStatus("revoked leila calendar 403", await req("GET", "/api/calendar?workspaceId=" + W.lumina, { token: leila.token }), 403);
  expectStatus("revoked leila deliverables list still own-scoped", await req("GET", "/api/deliverables?workspaceId=" + W.lumina, { token: leila.token }), 200);
  const restore = await req("PATCH", "/api/grants/" + leilaLuminaGrant, { token: owner.token, csrf: owner.csrf, body: { accessEnabled: true, permission: "draft_campaigns", value: false } });
  expectStatus("restore leila lumina access", restore, 200);
  expectStatus("restored leila analytics 200", await req("GET", analyticsPath, { token: leila.token }), 200);

  // final bootstrap check
  const bootFinal = await req("GET", "/api/bootstrap", { token: owner.token });
  expectStatus("final bootstrap", bootFinal, 200);
  check("bootstrap never exposes secrets", !bootFinal.text.includes("super-secret") && !bootFinal.text.includes("$2a$") && !bootFinal.text.includes("$2b$"));
  check("bootstrap after flows has campaigns/approvals/calendar", (bootFinal.data?.campaigns ?? []).length >= 5 && Array.isArray(bootFinal.data?.calendar) && bootFinal.data.calendar.length >= 10 && Array.isArray(bootFinal.data?.creatives), { campaigns: bootFinal.data?.campaigns?.length, calendar: bootFinal.data?.calendar?.length });
  const notifFinal = await req("GET", "/api/notifications", { token: owner.token });
  check("owner has notifications from flows", notifFinal.data?.meta?.total >= 1, notifFinal.data?.meta);
} catch (error) {
  console.error("UNEXPECTED ERROR:", error);
  failures.push("unexpected:" + (error?.message || String(error)));
} finally {
  cleanupUploads();
  await sql.end({ timeout: 5 });
}

console.log("\n===== RESULT =====");
console.log("passed:", passed, "failed:", failures.length);
if (failures.length > 0) {
  console.error("failed checks:", failures);
  process.exit(1);
}
console.log("API_SMOKE_PASS");
