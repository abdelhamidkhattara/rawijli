/**
 * Real-DB smoke suite for the complete Freelancer Marketplace migration.
 * Exercises real Route Handlers over HTTP plus direct Postgres invariant checks.
 *
 * Usage:
 *   DATABASE_URL=postgresql://... SMOKE_BASE=http://127.0.0.1:3100 node scripts/marketplace-smoke.mjs
 * Expects a freshly seeded database (`scripts/seed-fixtures.mjs`).
 */
import postgres from "postgres";
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { assertSafeTestDatabaseUrl } from "./test-db-guard.mjs";

const BASE = process.env.SMOKE_BASE ?? "http://127.0.0.1:3100";
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("DATABASE_URL required");
assertSafeTestDatabaseUrl(DATABASE_URL);
const sql = postgres(DATABASE_URL, { max: 2, onnotice: () => {} });

let passed = 0;
const failures = [];
const uploadedPaths = new Set();

function check(name, cond, detail) {
  if (cond) {
    passed += 1;
  } else {
    failures.push(name);
    console.error("FAIL:", name, detail !== undefined ? JSON.stringify(detail).slice(0, 500) : "");
  }
}

function eq(name, actual, expected) {
  check(name, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected });
}

function expectStatus(name, res, status) {
  check(name, res.status === status, { status: res.status, expected: status, body: res.text?.slice(0, 260) });
}

let ipSeq = 11;
function nextIp() {
  ipSeq += 1;
  return `10.244.${Math.floor(ipSeq / 250)}.${ipSeq % 250}`;
}

async function req(method, path, opts = {}) {
  const headers = { Accept: "application/json" };
  if (opts.sess?.ip) headers["x-forwarded-for"] = opts.sess.ip;
  if (opts.sess?.cookie) headers.Cookie = opts.sess.cookie;
  if (opts.sess?.csrf && ["POST", "PUT", "PATCH", "DELETE"].includes(method)) headers["x-csrf-token"] = opts.sess.csrf;
  let body;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  const res = await fetch(`${BASE}${path}`, { method, headers, body, redirect: "manual" });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, data: json?.data !== undefined ? json.data : json, body: json, text };
}

async function login(email, password = "password") {
  const ip = nextIp();
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", "x-forwarded-for": ip },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`login failed for ${email}: ${res.status} ${await res.text()}`);
  const cookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get("set-cookie") || ""];
  const cookie = cookies.map((c) => c.split(";")[0]).filter(Boolean).join("; ");
  const json = await res.json();
  return { cookie, csrf: json.data.csrfToken, user: json.data, ip };
}

function pngFile(name = "smoke.png") {
  const b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  return new File([Buffer.from(b64, "base64")], name, { type: "image/png" });
}

function trackPath(p) {
  if (typeof p === "string" && p.startsWith("/uploads/")) uploadedPaths.add(p);
  return p;
}

const P = {
  leila: "30000000-0000-4000-8000-000000000001",
  jonas: "30000000-0000-4000-8000-000000000003",
  owen: "30000000-0000-4000-8000-000000000005",
};
const U = {
  owner: "10000000-0000-4000-8000-000000000001",
  marcus: "10000000-0000-4000-8000-000000000002",
  jonas: "10000000-0000-4000-8000-000000000003",
  leila: "10000000-0000-4000-8000-000000000004",
  owen: "10000000-0000-4000-8000-000000000005",
  admin: "10000000-0000-4000-8000-000000000006",
};
const W = {
  lumina: "20000000-0000-4000-8000-000000000001",
  north: "20000000-0000-4000-8000-000000000002",
};
const K1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01";
const K2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb02";
const M = {
  m1: "cccccccc-cccc-4ccc-8ccc-cccccccccc01",
  m2: "cccccccc-cccc-4ccc-8ccc-cccccccccc02",
  m3: "cccccccc-cccc-4ccc-8ccc-cccccccccc03",
  m4: "cccccccc-cccc-4ccc-8ccc-cccccccccc04",
};

try {
  const owner = await login("owner@rawijli.com");
  const marcus = await login("marcus@northpeak.fit");
  const leila = await login("freelancer@rawijli.com");
  const jonas = await login("jonas@rawijli.com");
  const owen = await login("owen@rawijli.com");
  const admin = await login("admin@rawijli.com");

  console.log("== 1. Public profiles, directory filters, plain array ==");
  const dirPlain = await req("GET", "/api/public/freelancers");
  expectStatus("public directory 200", dirPlain, 200);
  check("/api/public/freelancers stays a plain array", Array.isArray(dirPlain.data) && dirPlain.data.length === 2, dirPlain.data);
  const byJobs = await req("GET", "/api/public/freelancers?sort=jobs");
  expectStatus("sort=jobs 200", byJobs, 200);
  check("sort=jobs orders by completedJobs desc", byJobs.data[0].completedJobs >= byJobs.data[1].completedJobs, byJobs.data.map((f) => f.completedJobs));
  const byRate = await req("GET", "/api/public/freelancers?max_rate=75&sort=rate_asc");
  check("max_rate=75 filter returns only hourlyRate <= 75", byRate.data.every((f) => f.hourlyRate <= 75), byRate.data.map((f) => f.hourlyRate));
  const byRating = await req("GET", "/api/public/freelancers?min_rating=4.8");
  check("min_rating=4.8 filter", byRating.data.every((f) => f.rating >= 4.8) && byRating.data.some((f) => f.id === P.leila), byRating.data.length);
  const byLoc = await req("GET", "/api/public/freelancers?location=berlin");
  check("location substring filter case-insensitive", byLoc.data.length === 1 && byLoc.data[0].id === P.jonas, byLoc.data.map((f) => f.name));
  expectStatus("min_rating out of range 422", await req("GET", "/api/public/freelancers?min_rating=9"), 422);
  expectStatus("unauthenticated public detail ok", await req("GET", `/api/public/freelancers/${P.owen}`), 404);

  console.log("== 2. Register freelancer, profile edit, packages, portfolio, avatar ==");
  const reg = await req("POST", "/api/auth/register", {
    body: { name: "Nadia Noir", email: "nadia-smoke@example.test", password: "password123", role: "freelancer", headline: "TikTok creative lead" },
  });
  expectStatus("register freelancer 201", reg, 201);
  const nadia = await login("nadia-smoke@example.test", "password123");
  const nadiaPid = reg.data.freelancerId;
  eq("new freelancer starts pending", [reg.data.status, nadiaPid !== null], ["pending", true]);

  const prof0 = await req("GET", "/api/profile", { sess: nadia });
  expectStatus("GET /api/profile own", prof0, 200);
  eq("initial profile defaults", [prof0.data.vetting, prof0.data.publicVisible], ["pending", false]);
  expectStatus("owner cannot use freelancer profile API 403", await req("PATCH", "/api/profile", { sess: owner, body: { headline: "x" } }), 403);
  expectStatus("profile mutation requires CSRF 403", await req("PATCH", "/api/profile", { sess: { cookie: nadia.cookie }, body: { headline: "x" } }), 403);

  const profPatch = await req("PATCH", "/api/profile", {
    sess: nadia,
    body: { headline: "TikTok growth & creative strategist", bio: "Creator-led funnels that convert.", hourlyRate: 95, location: "Casablanca", availability: "2 slots open", publicVisible: true, skills: ["video_editing", "copywriting"], platforms: ["tiktok"] },
  });
  expectStatus("PATCH /api/profile with hourlyRate & publicVisible succeeds 200", profPatch, 200);
  const profDb = await sql`select hourly_rate, public_visible from freelancer_profiles where id = ${nadiaPid}`;
  eq("hourly_rate and public_visible persisted in DB", [Number(profDb[0].hourly_rate), profDb[0].public_visible], [95, true]);
  expectStatus("headline max 190 validation 422", await req("PATCH", "/api/profile", { sess: nadia, body: { headline: "x".repeat(191) } }), 422);
  expectStatus("hourlyRate below 1 rejected 422", await req("PATCH", "/api/profile", { sess: nadia, body: { hourlyRate: 0.5 } }), 422);

  const avFd = new FormData();
  avFd.append("avatar", pngFile("avatar.png"));
  const av = await req("POST", "/api/profile/avatar", { sess: nadia, form: avFd });
  expectStatus("avatar upload 200", av, 200);
  trackPath(av.data.avatar);
  check("avatar serves 200 over /uploads route", (await fetch(`${BASE}${av.data.avatar}`)).status === 200);

  expectStatus("package missing detail rejected 422", await req("POST", "/api/profile/packages", { sess: nadia, body: { name: "Audit", price: 300 } }), 422);
  const pkg = await req("POST", "/api/profile/packages", { sess: nadia, body: { name: "UGC Audit Pack", price: 350, detail: "Audit plus 5 scripts" } });
  expectStatus("add package 201", pkg, 201);
  expectStatus("another freelancer cannot delete package 403", await req("DELETE", `/api/profile/packages/${pkg.data.id}`, { sess: leila }), 403);
  const pkgDel = await req("DELETE", `/api/profile/packages/${pkg.data.id}`, { sess: nadia });
  expectStatus("owner deletes own package 200", pkgDel, 200);
  eq("package delete returns deleted flag", pkgDel.data.deleted, true);

  const pfJson = await req("POST", "/api/profile/portfolio", { sess: nadia, body: { title: "Hook Matrix", caption: "Hooks", kind: "image", hue: 200 } });
  expectStatus("portfolio JSON 201", pfJson, 201);
  const pfEdit = await req("PATCH", `/api/profile/portfolio/${pfJson.data.id}`, { sess: nadia, body: { title: "Hook Matrix v2", caption: "Updated caption", kind: "image", hue: 215 } });
  expectStatus("portfolio PATCH 200", pfEdit, 200);
  eq("portfolio PATCH persisted", [pfEdit.data.title, pfEdit.data.caption, pfEdit.data.hue], ["Hook Matrix v2", "Updated caption", 215]);
  expectStatus("portfolio PATCH without title 422", await req("PATCH", `/api/profile/portfolio/${pfJson.data.id}`, { sess: nadia, body: { caption: "x" } }), 422);
  expectStatus("other freelancer cannot PATCH portfolio 403", await req("PATCH", `/api/profile/portfolio/${pfJson.data.id}`, { sess: leila, body: { title: "hack" } }), 403);

  const pfFd = new FormData();
  pfFd.append("title", "Uploaded Still");
  pfFd.append("kind", "video");
  pfFd.append("file", pngFile("portfolio.png"));
  const pfFile = await req("POST", "/api/profile/portfolio", { sess: nadia, form: pfFd });
  expectStatus("portfolio multipart upload 201", pfFile, 201);
  eq("uploaded image MIME overrides kind to image", pfFile.data.kind, "image");
  trackPath(pfFile.data.path);
  expectStatus("nadia removes JSON portfolio item", await req("DELETE", `/api/profile/portfolio/${pfJson.data.id}`, { sess: nadia }), 200);
  expectStatus("nadia removes uploaded portfolio item", await req("DELETE", `/api/profile/portfolio/${pfFile.data.id}`, { sess: nadia }), 200);
  eq("deleted portfolio file returns 404", (await fetch(`${BASE}${pfFile.data.path}`)).status, 404);

  console.log("== 3. Vetting exact lifecycle (submit, approve, demote, reject->suspend, restore, resubmit) ==");
  const vSub1 = await req("POST", "/api/profile/vetting", { sess: nadia, body: { note: "Ready for vetting review" } });
  expectStatus("submit vetting 200", vSub1, 200);
  eq("submit vetting sets pending + publicVisible false + reason", [vSub1.data.vetting, vSub1.data.publicVisible, vSub1.data.vettingReason], ["pending", false, "Ready for vetting review"]);
  const nadiaU1 = await sql`select status from users where id = ${nadia.user.id}`;
  eq("submit vetting sets user status pending", nadiaU1[0].status, "pending");
  check("pending vetting freelancer hidden from public directory", !(await req("GET", "/api/public/freelancers")).data.some((f) => f.id === nadiaPid));

  const vSubNoNote = await req("POST", "/api/profile/vetting", { sess: nadia, body: {} });
  expectStatus("submit vetting without note 200", vSubNoNote, 200);
  eq("omitting note keeps previous vetting_reason", vSubNoNote.data.vettingReason, "Ready for vetting review");

  expectStatus("non-admin cannot vet freelancer 403", await req("POST", `/api/admin/freelancers/${nadiaPid}/vetting`, { sess: owner, body: { decision: "approved" } }), 403);
  const vApp1 = await req("POST", `/api/admin/freelancers/${nadiaPid}/vetting`, { sess: admin, body: { decision: "approved" } });
  expectStatus("admin approves vetting 200", vApp1, 200);
  eq("approved profile publicVisible true", [vApp1.data.vetting, vApp1.data.publicVisible], ["approved", true]);
  eq("approved user status active", (await sql`select status from users where id = ${nadia.user.id}`)[0].status, "active");
  check("approved + publicVisible freelancer now in public directory", (await req("GET", "/api/public/freelancers")).data.some((f) => f.id === nadiaPid));
  expectStatus("approved freelancer public profile detail 200", await req("GET", `/api/public/freelancers/${nadiaPid}`), 200);

  const vDemote = await req("POST", "/api/profile/vetting", { sess: nadia, body: {} });
  expectStatus("legacy allows re-submitting vetting on approved profile (200)", vDemote, 200);
  eq("re-submit demotes vetting to pending and hides public", [vDemote.data.vetting, vDemote.data.publicVisible], ["pending", false]);
  eq("re-submit sets user status pending again", (await sql`select status from users where id = ${nadia.user.id}`)[0].status, "pending");
  expectStatus("re-approve nadia", await req("POST", `/api/admin/freelancers/${nadiaPid}/vetting`, { sess: admin, body: { decision: "approved" } }), 200);

  const vRej = await req("POST", `/api/admin/freelancers/${nadiaPid}/vetting`, { sess: admin, body: { decision: "rejected", reason: "Need more case studies" } });
  expectStatus("admin rejects vetting 200", vRej, 200);
  eq("rejected profile fields", [vRej.data.vetting, vRej.data.publicVisible, vRej.data.vettingReason], ["rejected", false, "Need more case studies"]);
  eq("legacy API rejection suspends user account", (await sql`select status from users where id = ${nadia.user.id}`)[0].status, "suspended");
  expectStatus("suspended freelancer API requests blocked 403", await req("GET", "/api/bootstrap", { sess: nadia }), 403);
  const nadiaRelogin = await fetch(`${BASE}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json", "x-forwarded-for": nextIp() }, body: JSON.stringify({ email: "nadia-smoke@example.test", password: "password123" }) });
  eq("suspended freelancer login rejected 403", nadiaRelogin.status, 403);

  const restoreAdminUser = await req("PATCH", `/api/admin/users/${nadia.user.id}`, { sess: admin, body: { status: "active" } });
  expectStatus("admin restores rejected user status active", restoreAdminUser, 200);
  const nadiaBack = await login("nadia-smoke@example.test", "password123");
  expectStatus("restored user can resubmit vetting", await req("POST", "/api/profile/vetting", { sess: nadiaBack, body: { note: "Added case studies" } }), 200);
  const vAppFinal = await req("POST", `/api/admin/freelancers/${nadiaPid}/vetting`, { sess: admin, body: { decision: "approved" } });
  expectStatus("final vetting approval", vAppFinal, 200);
  eq("final approval activates user", (await sql`select status from users where id = ${nadia.user.id}`)[0].status, "active");

  console.log("== 4. Admin user rules ==");
  expectStatus("admin patch plan on freelancer 422", await req("PATCH", `/api/admin/users/${nadia.user.id}`, { sess: admin, body: { plan: "growth" } }), 422);
  expectStatus("admin self pending status 422", await req("PATCH", `/api/admin/users/${U.admin}`, { sess: admin, body: { status: "pending" } }), 422);
  expectStatus("admin self suspend 422", await req("PATCH", `/api/admin/users/${U.admin}`, { sess: admin, body: { status: "suspended" } }), 422);

  console.log("== 5. Job briefs, AI draft endpoints, status endpoint ==");
  const aiBriefLegacy = await req("POST", "/api/marketplace/brief", { sess: owner, body: { workspaceId: W.lumina } });
  expectStatus("legacy POST /api/marketplace/brief 200", aiBriefLegacy, 200);
  check("ai brief draft returns title, description, skills, budget", Boolean(aiBriefLegacy.data.title && aiBriefLegacy.data.description && aiBriefLegacy.data.budget > 0));
  const aiDraftOrig = await req("POST", "/api/marketplace/jobs/ai-draft", { sess: owner, body: { workspaceId: W.lumina } });
  expectStatus("POST /api/marketplace/jobs/ai-draft still 200", aiDraftOrig, 200);

  const mkJob = async (title, budget = 1000, workspaceId = W.lumina, skills = ["media_buying"], platforms = ["meta"]) =>
    (await req("POST", "/api/marketplace/jobs", { sess: owner, body: { workspaceId, title, skills, platforms, budget, durationDays: 14 } })).data;
  const jobA = await mkJob("Mkt Brief A — media buyer", 1000);
  const jobB = await mkJob("Mkt Brief B — creative", 800, W.lumina, ["graphic_design"], ["tiktok"]);
  const jobStatusRes = await req("POST", `/api/marketplace/jobs/${jobB.id}/status`, { sess: owner, body: { status: "closed" } });
  expectStatus("POST /jobs/{id}/status closes job", jobStatusRes, 200);
  eq("job status closed via status endpoint", jobStatusRes.data.status, "closed");
  expectStatus("invalid job status value 422", await req("POST", `/api/marketplace/jobs/${jobB.id}/status`, { sess: owner, body: { status: "reviewing" } }), 422);
  await req("POST", `/api/marketplace/jobs/${jobB.id}/status`, { sess: owner, body: { status: "open" } });
  const jobsFilter = await req("GET", `/api/marketplace/jobs?workspaceId=${W.lumina}&skill=graphic_design&platform=tiktok&q=Mkt%20Brief%20B`, { sess: owner });
  eq("job list filters skill+platform+search", jobsFilter.data.items.map((j) => j.id), [jobB.id]);

  console.log("== 6. Proposals: legacy upsert, review & withdraw transitions ==");
  expectStatus("bid below 1 rejected 422", await req("POST", `/api/marketplace/jobs/${jobA.id}/propose`, { sess: leila, body: { cover: "Low", bid: 0.5, days: 5 } }), 422);
  const pLeila1 = await req("POST", `/api/marketplace/jobs/${jobA.id}/propose`, { sess: leila, body: { cover: "First proposal", bid: 900, days: 10, attachments: ["https://example.com/case"] } });
  expectStatus("leila proposes 201", pLeila1, 201);
  eq("proposal created sent", pLeila1.data.status, "sent");
  const pLeila2 = await req("POST", `/api/marketplace/jobs/${jobA.id}/propose`, { sess: leila, body: { cover: "Updated cover", bid: 950, days: 9 } });
  expectStatus("re-propose upserts with 201", pLeila2, 201);
  eq("upsert keeps same proposal id", pLeila2.data.id, pLeila1.data.id);
  eq("upsert updates bid/cover/days and resets sent", [pLeila2.data.bid, pLeila2.data.cover, pLeila2.data.days, pLeila2.data.status], [950, "Updated cover", 9, "sent"]);
  const propCountDb = await sql`select count(*)::int as c from proposals where job_id = ${jobA.id} and freelancer_id = ${P.leila}`;
  eq("only one proposal row per (job, freelancer)", propCountDb[0].c, 1);
  expectStatus("unvetted owen propose blocked 403", await req("POST", `/api/marketplace/jobs/${jobA.id}/propose`, { sess: owen, body: { cover: "Owen", bid: 500, days: 5 } }), 403);

  const pJonas1 = await req("POST", `/api/marketplace/jobs/${jobA.id}/propose`, { sess: jonas, body: { cover: "Jonas bid", bid: 880, days: 8 } });
  expectStatus("jonas proposes 201", pJonas1, 201);
  expectStatus("freelancer cannot shortlist own proposal 403", await req("PATCH", `/api/marketplace/proposals/${pLeila1.data.id}`, { sess: leila, body: { status: "shortlisted" } }), 403);
  expectStatus("freelancer cannot withdraw another's proposal 403", await req("PATCH", `/api/marketplace/proposals/${pJonas1.data.id}`, { sess: leila, body: { status: "withdrawn" } }), 403);
  expectStatus("owner cannot set withdrawn 422", await req("PATCH", `/api/marketplace/proposals/${pLeila1.data.id}`, { sess: owner, body: { status: "withdrawn" } }), 422);
  expectStatus("invalid status sent via patch 422", await req("PATCH", `/api/marketplace/proposals/${pLeila1.data.id}`, { sess: owner, body: { status: "sent" } }), 422);
  expectStatus("owner shortlists proposal", await req("PATCH", `/api/marketplace/proposals/${pLeila1.data.id}`, { sess: owner, body: { status: "shortlisted" } }), 200);
  expectStatus("owner declines proposal", await req("PATCH", `/api/marketplace/proposals/${pLeila1.data.id}`, { sess: owner, body: { status: "declined" } }), 200);
  // Legacy allows freelancer withdraw from declined (no current-status precondition)
  const wDeclined = await req("PATCH", `/api/marketplace/proposals/${pLeila1.data.id}`, { sess: leila, body: { status: "withdrawn" } });
  expectStatus("freelancer can withdraw from declined status", wDeclined, 200);
  eq("proposal status withdrawn", wDeclined.data.status, "withdrawn");
  // Legacy upsert re-applies after withdrawn -> resets sent
  const pReapply = await req("POST", `/api/marketplace/jobs/${jobA.id}/propose`, { sess: leila, body: { cover: "Re-applying after rethink", bid: 960, days: 11 } });
  expectStatus("re-apply from withdrawn upserts back to sent", pReapply, 201);
  eq("re-applied proposal status sent", pReapply.data.status, "sent");

  // Reviewing job: legacy propose only accepts open briefs
  await req("PATCH", `/api/marketplace/jobs/${jobA.id}`, { sess: owner, body: { status: "reviewing" } });
  expectStatus("propose to reviewing brief rejected 409", await req("POST", `/api/marketplace/jobs/${jobA.id}/propose`, { sess: jonas, body: { cover: "late", bid: 700, days: 5 } }), 409);
  await req("PATCH", `/api/marketplace/jobs/${jobA.id}`, { sess: owner, body: { status: "open" } });

  // listProposals scoping
  const leilaProps = await req("GET", "/api/proposals?perPage=100", { sess: leila });
  check("listProposals for freelancer returns only own", leilaProps.data.items.every((p) => p.freelancerId === P.leila));
  const jonasProps = await req("GET", "/api/proposals?status=withdrawn", { sess: jonas });
  check("status=withdrawn filter valid and scoped", jonasProps.data.items.every((p) => p.freelancerId === P.jonas && p.status === "withdrawn"));

  console.log("== 7. Invitations (with jobId auto-proposal + grant on accept, decline, remove) ==");
  const badJobInv = await req("POST", "/api/marketplace/invitations", { sess: marcus, body: { workspaceId: W.north, freelancerId: P.jonas, jobId: jobA.id, reason: "Wrong workspace job" } });
  expectStatus("invitation with jobId from other workspace 422", badJobInv, 422);
  const invJob = await req("POST", "/api/marketplace/invitations", { sess: owner, body: { workspaceId: W.lumina, freelancerId: P.jonas, jobId: jobA.id, reason: "Join our buyer bench" } });
  expectStatus("create invitation with jobId 201", invJob, 201);
  eq("invitation stores jobId", invJob.data.jobId, jobA.id);
  const jonasAcceptInv = await req("PATCH", `/api/marketplace/invitations/${invJob.data.id}`, { sess: jonas, body: { accept: true } });
  expectStatus("jonas accepts invitation 200", jonasAcceptInv, 200);
  const autoProp = await sql`select status, bid, days, cover from proposals where job_id = ${jobA.id} and freelancer_id = ${P.jonas}`;
  eq("job invitation accept auto-creates proposal on open brief", autoProp.length, 1);
  eq("auto-proposal bid/days/status from brief", [Number(autoProp[0].bid), autoProp[0].days, autoProp[0].status], [1000, 14, "sent"]);
  check("auto-proposal cover references invitation", autoProp[0].cover.includes("I accepted your AI-matched invitation."));
  const jonasInvGrant = await sql`select access_enabled, permissions from grants where workspace_id = ${W.lumina} and freelancer_id = ${P.jonas}`;
  eq("invitation accept also enables workspace grant (Owner phase behavior)", jonasInvGrant[0]?.access_enabled, true);

  const invDecline = await req("POST", "/api/marketplace/invitations", { sess: marcus, body: { workspaceId: W.north, freelancerId: P.owen, reason: "Owen invite" } });
  expectStatus("invite unapproved owen rejected 422 (Owner rule)", invDecline, 422);
  const invLeila = await req("POST", "/api/marketplace/invitations", { sess: marcus, body: { workspaceId: W.north, freelancerId: P.leila, reason: "NorthPeak design invite" } });
  expectStatus("invite leila to NorthPeak 201", invLeila, 201);
  const leilaDecline = await req("PATCH", `/api/marketplace/invitations/${invLeila.data.id}`, { sess: leila, body: { accept: false } });
  expectStatus("leila declines invitation", leilaDecline, 200);
  eq("invitation status declined", leilaDecline.data.status, "declined");
  expectStatus("owner removes invitation", await req("DELETE", `/api/marketplace/invitations/${invLeila.data.id}`, { sess: marcus }), 200);

  console.log("== 8. Hire, milestone totals tolerance, duplicate engagement guards, terms ==");
  // Tolerance: diff of 0.02 fails
  expectStatus("milestone sum off by 0.02 rejected 422", await req("POST", "/api/marketplace/hire", { sess: owner, body: { workspaceId: W.lumina, jobId: jobA.id, freelancerId: P.leila, title: "Bad ms", amount: 1000, milestones: [{ title: "A", amount: 600.01 }, { title: "B", amount: 400.01 }] } }), 422);
  expectStatus("milestone sum too low 422", await req("POST", "/api/marketplace/hire", { sess: owner, body: { workspaceId: W.lumina, jobId: jobA.id, freelancerId: P.leila, title: "Bad ms", amount: 1000, milestones: [{ title: "A", amount: 900 }] } }), 422);

  const hireA = await req("POST", "/api/marketplace/hire", {
    sess: owner,
    body: { workspaceId: W.lumina, jobId: jobA.id, freelancerId: P.leila, title: "Leila Proposal Contract", amount: 960, terms: "Net 0 escrow release per milestone", milestones: [{ title: "Strategy", amount: 300 }, { title: "Execution", amount: 660 }] },
  });
  expectStatus("hire leila on job A 201", hireA, 201);
  const cA = hireA.data.contract;
  eq("contract terms persisted", cA.terms, "Net 0 escrow release per milestone");
  eq("hire sets job status hired", (await sql`select status from job_briefs where id = ${jobA.id}`)[0].status, "hired");
  eq("hired proposal accepted, others declined", await (async () => {
    const rows = await sql`select freelancer_id, status from proposals where job_id = ${jobA.id}`;
    const map = Object.fromEntries(rows.map((r) => [r.freelancer_id, r.status]));
    return [map[P.leila], map[P.jonas]];
  })(), ["accepted", "declined"]);
  expectStatus("propose on hired job 409", await req("POST", `/api/marketplace/jobs/${jobA.id}/propose`, { sess: jonas, body: { cover: "nope", bid: 800, days: 5 } }), 409);
  expectStatus("proposal status patch on hired job 409", await req("PATCH", `/api/marketplace/proposals/${pJonas1.data.id}`, { sess: owner, body: { status: "shortlisted" } }), 409);
  expectStatus("duplicate active contract for same engagement 409", await req("POST", "/api/contracts", { sess: owner, body: { workspaceId: W.lumina, freelancerId: P.leila, title: "Dup Direct While Active Exists", amount: 500, milestones: [{ title: "A", amount: 500 }] } }), 409);

  console.log("== 9. Milestone state transitions & transaction ledger (escrow_hold, escrow_release, marketplace_fee) ==");
  const mA1 = cA.milestones.find((m) => m.title === "Strategy");
  const mA2 = cA.milestones.find((m) => m.title === "Execution");
  expectStatus("pay pending milestone rejected 409 (must submit/approve first)", await req("PATCH", `/api/marketplace/milestones/${mA1.id}`, { sess: owner, body: { action: "pay" } }), 409);
  expectStatus("leila submits milestone 1", await req("PATCH", `/api/marketplace/milestones/${mA1.id}`, { sess: leila, body: { action: "submit" } }), 200);
  expectStatus("leila cannot approve milestone", await req("PATCH", `/api/marketplace/milestones/${mA1.id}`, { sess: leila, body: { action: "approve" } }), 403);
  expectStatus("owner approves milestone 1", await req("PATCH", `/api/marketplace/milestones/${mA1.id}`, { sess: owner, body: { action: "approve" } }), 200);
  expectStatus("owner pays milestone 1", await req("PATCH", `/api/marketplace/milestones/${mA1.id}`, { sess: owner, body: { action: "pay" } }), 200);
  const payPartial = await sql`select type, status, amount from transactions where contract_id = ${cA.id} and type in ('escrow_release','marketplace_fee') order by created_at asc`;
  check("partial pay inserts escrow_release (300) and marketplace_fee (30)", payPartial.some((t) => t.type === "escrow_release" && Number(t.amount) === 300 && t.status === "released") && payPartial.some((t) => t.type === "marketplace_fee" && Number(t.amount) === 30 && t.status === "completed"), payPartial);
  eq("escrow_hold still held after partial pay", (await sql`select status from transactions where contract_id = ${cA.id} and type = 'escrow_hold'`)[0].status, "held");
  eq("contract still active after partial pay", (await sql`select status from contracts where id = ${cA.id}`)[0].status, "active");

  expectStatus("leila submits milestone 2", await req("PATCH", `/api/marketplace/milestones/${mA2.id}`, { sess: leila, body: { action: "submit" } }), 200);
  // Pay directly from submitted (legacy allows submitted -> pay without approve)
  expectStatus("owner pays milestone 2 directly from submitted", await req("PATCH", `/api/marketplace/milestones/${mA2.id}`, { sess: owner, body: { action: "pay" } }), 200);
  eq("contract completed after final milestone paid", (await sql`select status from contracts where id = ${cA.id}`)[0].status, "completed");
  eq("escrow_hold marked released when fully paid", (await sql`select status from transactions where contract_id = ${cA.id} and type = 'escrow_hold'`)[0].status, "released");
  const relSumA = await sql`select coalesce(sum(amount),0)::float as s from transactions where contract_id = ${cA.id} and type = 'escrow_release'`;
  eq("sum(escrow_release) equals contract amount after full release", relSumA[0].s, 960);

  console.log("== 10. Direct contracts & milestone plan replacement (owner-only, sum == amount) ==");
  // Leila has no active direct contract in NorthPeak; Leila has seeded K2 active in NorthPeak!
  // K2 is Leila's active direct contract in NorthPeak — creating another direct Leila contract in NorthPeak must 409.
  const dupDirectNorth = await req("POST", "/api/marketplace/hire", { sess: marcus, body: { workspaceId: W.north, freelancerId: P.leila, title: "Second North Direct", amount: 400, milestones: [{ title: "A", amount: 400 }] } });
  expectStatus("direct hire when freelancer already has active direct contract in ws -> 409", dupDirectNorth, 409);

  const directLeilaNorthPlan = await req("POST", "/api/contracts", { sess: marcus, body: { workspaceId: W.north, freelancerId: P.jonas, title: "Jonas NorthPeak Direct", amount: 1000, terms: "Direct terms", milestones: [{ title: "Phase 1", amount: 600 }, { title: "Phase 2", amount: 400 }] } });
  expectStatus("create direct contract for jonas in NorthPeak 201", directLeilaNorthPlan, 201);
  const dcJ = directLeilaNorthPlan.data.contract;
  expectStatus("freelancer cannot replan milestones 403", await req("POST", `/api/contracts/${dcJ.id}/milestones`, { sess: jonas, body: { milestones: [{ title: "One", amount: 1000 }] } }), 403);
  expectStatus("replan sum mismatch 422", await req("POST", `/api/contracts/${dcJ.id}/milestones`, { sess: marcus, body: { milestones: [{ title: "One", amount: 900 }] } }), 422);
  const replanOk = await req("POST", `/api/contracts/${dcJ.id}/milestones`, { sess: marcus, body: { milestones: [{ title: "New A", amount: 500 }, { title: "New B", amount: 300 }, { title: "New C", amount: 200 }] } });
  expectStatus("owner replan pending milestones 200", replanOk, 200);
  eq("replanned milestones sum == contract amount", replanOk.data.milestones.reduce((s, m) => s + m.amount, 0), replanOk.data.amount);
  const firstReplanMs = replanOk.data.milestones[0].id;
  expectStatus("submit replanned milestone", await req("PATCH", `/api/marketplace/milestones/${firstReplanMs}`, { sess: jonas, body: { action: "submit" } }), 200);
  expectStatus("replan locked once a milestone is non-pending (409)", await req("POST", `/api/contracts/${dcJ.id}/milestones`, { sess: marcus, body: { milestones: [{ title: "All", amount: 1000 }] } }), 409);

  console.log("== 11. Contract & transaction scoping / isolation ==");
  expectStatus("jonas cannot read leila contract 403", await req("GET", `/api/contracts/${cA.id}`, { sess: jonas }), 403);
  expectStatus("marcus cannot read Lumina contract 403", await req("GET", `/api/contracts/${cA.id}`, { sess: marcus }), 403);
  expectStatus("owner reads own contract 200", await req("GET", `/api/contracts/${cA.id}`, { sess: owner }), 200);
  const jonasContractsList = await req("GET", "/api/contracts?perPage=50", { sess: jonas });
  check("jonas listContracts returns only jonas contracts", jonasContractsList.data.items.every((c) => c.freelancerId === P.jonas) && jonasContractsList.data.items.some((c) => c.id === dcJ.id));

  const jonasTxOnLeilaContract = await req("GET", `/api/transactions?contractId=${cA.id}`, { sess: jonas });
  eq("jonas filtering transactions by leila contractId returns nothing", jonasTxOnLeilaContract.data.items.length, 0);
  const jonasTxAll = await req("GET", "/api/transactions?perPage=100", { sess: jonas });
  const jonasContractIds = new Set(jonasContractsList.data.items.map((c) => c.id));
  check("jonas transactions only belong to jonas contracts", jonasTxAll.data.items.length > 0 && jonasTxAll.data.items.every((t) => jonasContractIds.has(t.contractId)));
  const ownerTxLumina = await req("GET", `/api/transactions?workspaceId=${W.lumina}&perPage=100`, { sess: owner });
  check("owner sees escrow_hold + escrow_release + fee rows in own workspace", ["escrow_hold", "escrow_release", "marketplace_fee"].every((type) => ownerTxLumina.data.items.some((t) => t.type === type)));
  expectStatus("marcus cannot list Lumina transactions 403", await req("GET", `/api/transactions?workspaceId=${W.lumina}`, { sess: marcus }), 403);

  console.log("== 12. Deliverables submissions, versions, file-only revisions, reviews, comments ==");
  const dNoFile = await req("POST", "/api/deliverables", { sess: leila, body: { contractId: dcJ.id, title: "On Jonas contract" } });
  expectStatus("leila cannot submit deliverable on jonas contract (403 or 409)", dNoFile, 403);
  const dCreate = await req("POST", "/api/deliverables", { sess: leila, body: { contractId: K1, title: "Lumina creative pack", notes: "Three static concepts", link: "https://example.com/pack-v1" } });
  expectStatus("leila submits deliverable on active own K1 (link JSON) 201", dCreate, 201);
  const dId = dCreate.data.id;
  eq("deliverable v1 submitted", [dCreate.data.status, dCreate.data.currentVersion], ["submitted", 1]);
  expectStatus("marcus (other owner) cannot review Lumina deliverable 403", await req("POST", `/api/deliverables/${dId}/review`, { sess: marcus, body: { decision: "approved" } }), 403);
  expectStatus("jonas (other freelancer) cannot review deliverable 403", await req("POST", `/api/deliverables/${dId}/review`, { sess: jonas, body: { decision: "approved" } }), 403);
  const dRev = await req("POST", `/api/deliverables/${dId}/review`, { sess: owner, body: { decision: "revision", comment: "Sharpen hooks please" } });
  expectStatus("owner requests revision with comment", dRev, 200);
  eq("deliverable status revision", dRev.data.status, "revision");
  check("review comment stored", dRev.data.comments.some((c) => c.body === "Sharpen hooks please"));

  const foFd = new FormData();
  foFd.append("file", pngFile("rev2.png"));
  const dRevFileOnly = await req("POST", `/api/deliverables/${dId}/revisions`, { sess: leila, form: foFd });
  expectStatus("file-only multipart revision accepted 201", dRevFileOnly, 201);
  eq("revision becomes v2 submitted", [dRevFileOnly.data.currentVersion, dRevFileOnly.data.status], [2, "submitted"]);
  const fp2 = trackPath(dRevFileOnly.data.versions.find((v) => v.version === 2)?.filePath);
  check("new version file stored and serves 200", Boolean(fp2) && (await fetch(`${BASE}${fp2}`)).status === 200);

  const dNotesOnlyRev = await req("POST", `/api/deliverables/${dId}/revisions`, { sess: leila, body: { notes: "v3 notes refinement" } });
  expectStatus("notes-only revision allowed", dNotesOnlyRev, 201);
  eq("notes-only revision becomes v3", dNotesOnlyRev.data.currentVersion, 3);
  const dApp = await req("POST", `/api/deliverables/${dId}/review`, { sess: owner, body: { decision: "approved", comment: "Approved for launch" } });
  expectStatus("owner approves deliverable", dApp, 200);
  eq("deliverable approved", dApp.data.status, "approved");
  expectStatus("cannot resubmit approved deliverable 409", await req("POST", `/api/deliverables/${dId}/revisions`, { sess: leila, body: { notes: "late" } }), 409);
  expectStatus("commenting on approved deliverable allowed 201", await req("POST", `/api/deliverables/${dId}/comments`, { sess: leila, body: { body: "Thank you!" } }), 201);

  // Bootstrap deliverables isolation for freelancer
  const bootLeila = await req("GET", "/api/bootstrap", { sess: leila });
  check("leila bootstrap deliverables contain ONLY leila's", bootLeila.data.deliverables.length > 0 && bootLeila.data.deliverables.every((d) => d.freelancerId === P.leila));

  console.log("== 13. Disputes (open guards, legacy resolve default, escrow release/refund options) ==");
  const badReasonDisp = await req("POST", `/api/contracts/${cA.id}/disputes`, { sess: leila, body: { reason: "" } });
  expectStatus("empty dispute reason 422", badReasonDisp, 422);
  expectStatus("cannot dispute completed contract 409", await req("POST", `/api/contracts/${cA.id}/disputes`, { sess: leila, body: { reason: "Already completed contract" } }), 409);

  // K2 (NorthPeak / Leila, active with m3/m4 pending): freelancer opens dispute
  const dispK2 = await req("POST", `/api/contracts/${K2}/disputes`, { sess: leila, body: { reason: "Revision notes were never provided by client" } });
  expectStatus("leila opens dispute on active K2 201", dispK2, 201);
  eq("K2 marked disputed", (await sql`select status from contracts where id = ${K2}`)[0].status, "disputed");
  expectStatus("milestone submit blocked on disputed contract 409", await req("PATCH", `/api/marketplace/milestones/${M.m3}`, { sess: leila, body: { action: "submit" } }), 409);
  expectStatus("non-admin cannot resolve dispute 403", await req("POST", `/api/admin/disputes/${dispK2.data.id}/resolve`, { sess: owner, body: {} }), 403);

  const resolveDefault = await req("POST", `/api/admin/disputes/${dispK2.data.id}/resolve`, { sess: admin, body: {} });
  expectStatus("admin resolves dispute with empty body 200", resolveDefault, 200);
  eq("dispute resolved with default resolution text", [resolveDefault.data.status, Boolean(resolveDefault.data.resolution)], ["resolved", true]);
  eq("legacy API resolve with escrow=none leaves contract status unchanged (disputed)", (await sql`select status from contracts where id = ${K2}`)[0].status, "disputed");
  expectStatus("re-resolving already resolved dispute 409", await req("POST", `/api/admin/disputes/${dispK2.data.id}/resolve`, { sess: admin, body: {} }), 409);

  // Escrow release via dispute on a fresh direct contract (Jonas / Lumina, no active direct yet? Jonas has active direct dcJ in NorthPeak, none in Lumina -> OK!)
  const dcJRelease = await req("POST", "/api/contracts", { sess: owner, body: { workspaceId: W.lumina, freelancerId: P.jonas, title: "Jonas Dispute Release Contract", amount: 700, milestones: [{ title: "One", amount: 700 }] } });
  expectStatus("create Jonas Lumina contract for release dispute", dcJRelease, 201);
  const dispRel = await req("POST", `/api/contracts/${dcJRelease.data.contract.id}/disputes`, { sess: owner, body: { reason: "Dispute on deliverable quality — releasing via escrow" } });
  expectStatus("open release dispute", dispRel, 201);
  const resRelease = await req("POST", `/api/admin/disputes/${dispRel.data.id}/resolve`, { sess: admin, body: { resolution: "Released escrow to freelancer.", escrow: "release" } });
  expectStatus("resolve with escrow release 200", resRelease, 200);
  const dcRelRow = await sql`select status from contracts where id = ${dcJRelease.data.contract.id}`;
  eq("escrow release dispute marks contract completed", dcRelRow[0].status, "completed");
  const relRow = await sql`select status, amount from transactions where contract_id = ${dcJRelease.data.contract.id} and type = 'escrow_release'`;
  check("escrow release transaction recorded in full (700)", relRow.length === 1 && Number(relRow[0].amount) === 700 && relRow[0].status === "released", relRow);

  // Refund via dispute on a fresh contract for Jonas in Lumina? Jonas contract completed above -> direct allowed again (no active direct now)
  const dcJRefund = await req("POST", "/api/contracts", { sess: owner, body: { workspaceId: W.lumina, freelancerId: P.jonas, title: "Jonas Dispute Refund Contract", amount: 450, milestones: [{ title: "One", amount: 450 }] } });
  expectStatus("create second Jonas Lumina contract after first completed (no active direct) 201", dcJRefund, 201);
  const dispRef = await req("POST", `/api/contracts/${dcJRefund.data.contract.id}/disputes`, { sess: leila, body: { reason: "Leila cannot open dispute on Jonas contract — expect 403" } });
  expectStatus("non-party leila cannot open dispute on Jonas contract 403", dispRef, 403);
  const dispRef2 = await req("POST", `/api/contracts/${dcJRefund.data.contract.id}/disputes`, { sess: jonas, body: { reason: "Scope mismatch — requesting full refund to owner" } });
  expectStatus("jonas opens refund dispute 201", dispRef2, 201);
  const resRefund = await req("POST", `/api/admin/disputes/${dispRef2.data.id}/resolve`, { sess: admin, body: { resolution: "Refunded owner.", escrow: "refund" } });
  expectStatus("resolve with escrow refund 200", resRefund, 200);
  const refTx = await sql`select status, amount from transactions where contract_id = ${dcJRefund.data.contract.id} and type = 'refund'`;
  check("refund transaction row written (450, refunded)", refTx.length === 1 && Number(refTx[0].amount) === 450 && refTx[0].status === "refunded", refTx);
  eq("refund dispute marks contract cancelled", (await sql`select status from contracts where id = ${dcJRefund.data.contract.id}`)[0].status, "cancelled");
  const jonasLuminaGrants = await sql`select access_enabled from grants where workspace_id = ${W.lumina} and freelancer_id = ${P.jonas}`;
  check("refund dispute disables freelancer grants in workspace", jonasLuminaGrants.every((g) => g.access_enabled === false), jonasLuminaGrants);

  console.log("== 14. Workspace access grants & permission enforcement (still Owner-verified) ==");
  // Direct grant create endpoint for freelancer Nadia (no Lumina grant yet)
  expectStatus("non-owner cannot create workspace grant 403", await req("POST", `/api/workspaces/${W.lumina}/grants`, { sess: marcus, body: { freelancerId: nadiaPid } }), 403);
  const grantNadia = await req("POST", `/api/workspaces/${W.lumina}/grants`, { sess: owner, body: { freelancerId: nadiaPid, accessEnabled: true, permissions: { view_analytics: true } } });
  expectStatus("owner creates grant for Nadia via grants endpoint 201", grantNadia, 201);
  expectStatus("duplicate grant for Nadia 409", await req("POST", `/api/workspaces/${W.lumina}/grants`, { sess: owner, body: { freelancerId: nadiaPid } }), 409);
  // K2 remains disputed (escrow=none) — use seeded Leila Lumina grant to verify toggle & immediate enforcement.
  const leilaLuminaGrant = (await sql`select id, access_enabled from grants where workspace_id = ${W.lumina} and freelancer_id = ${P.leila}`)[0];
  expectStatus("leila analytics with grant 200", await req("GET", `/api/workspaces/${W.lumina}/analytics`, { sess: leila }), 200);
  expectStatus("owner disables leila Lumina grant", await req("PATCH", `/api/grants/${leilaLuminaGrant.id}`, { sess: owner, body: { accessEnabled: false } }), 200);
  expectStatus("revoked grant immediately blocks analytics 403", await req("GET", `/api/workspaces/${W.lumina}/analytics`, { sess: leila }), 403);
  expectStatus("revoked grant blocks campaigns list 403", await req("GET", `/api/campaigns?workspaceId=${W.lumina}`, { sess: leila }), 403);
  expectStatus("workspaces/clients accessible after revoke", await req("GET", "/api/workspaces/clients", { sess: leila }), 200);
  const clientsAfterRevoke = await req("GET", "/api/workspaces/clients", { sess: leila });
  check("/workspaces/clients omits revoked workspace", clientsAfterRevoke.data.every((w) => w.id !== W.lumina));
  expectStatus("revoke restore access", await req("PATCH", `/api/grants/${leilaLuminaGrant.id}`, { sess: owner, body: { accessEnabled: true } }), 200);
  expectStatus("restored grant analytics 200", await req("GET", `/api/workspaces/${W.lumina}/analytics`, { sess: leila }), 200);
  expectStatus("non-owner cannot list workspace grants 403", await req("GET", `/api/workspaces/${W.lumina}/grants`, { sess: jonas }), 403);

  console.log("== 15. Conversations & notifications (recipientId, proposal permission, read receipts) ==");
  // Legacy recipientId param alias
  const tLegacy = await req("POST", "/api/threads", { sess: marcus, body: { recipientId: U.leila, workspaceId: W.north, body: "Hello Leila via recipientId" } });
  check("POST /threads accepts recipientId alias", tLegacy.status === 201 || tLegacy.status === 200, tLegacy.status);
  const tidLegacy = tLegacy.data.thread.id;
  expectStatus("non-participant jonas cannot read messages 403", await req("GET", `/api/threads/${tidLegacy}/messages`, { sess: jonas }), 403);
  expectStatus("non-participant jonas cannot send message 403", await req("POST", `/api/threads/${tidLegacy}/messages`, { sess: jonas, body: { body: "intrude" } }), 403);

  // Freelancer with proposal on owner's brief can message owner (proposal-only relationship, Jonas has proposal on Marcus's? Let's give Jonas proposal on owner job B)
  const jobC = await mkJob("Mkt Brief C — proposal chat test", 700);
  await req("POST", `/api/marketplace/jobs/${jobC.id}/propose`, { sess: jonas, body: { cover: "Jonas proposes on C", bid: 650, days: 7 } });
  const jonasPropsThread = await req("POST", "/api/threads", { sess: jonas, body: { recipientId: U.owner, workspaceId: W.lumina, body: "Hi, I applied to Brief C" } });
  check("freelancer with proposal can message owner", jonasPropsThread.status === 201 || jonasPropsThread.status === 200, { status: jonasPropsThread.status, text: jonasPropsThread.text });
  const tidJonasOwner = jonasPropsThread.data.thread.id;
  const dmSent = await req("POST", `/api/threads/${tidJonasOwner}/messages`, { sess: owner, body: { body: "Thanks Jonas, reviewing your proposal." } });
  expectStatus("owner sends message to freelancer", dmSent, 201);
  const readReceipt = await req("POST", `/api/threads/${tidJonasOwner}/read`, { sess: jonas });
  expectStatus("freelancer marks thread read", readReceipt, 200);
  eq("markThreadRead returns { read: true }", readReceipt.data.read, true);
  const readAtDb = await sql`select read_at from direct_messages where id = ${dmSent.data.id}`;
  check("direct message read_at persisted in Postgres", readAtDb[0].read_at !== null, readAtDb[0]);
  expectStatus("non-participant leila cannot read jonas-owner thread 403", await req("GET", `/api/threads/${tidJonasOwner}/messages`, { sess: leila }), 403);

  // Notifications: receive, cross-user guard, mark one, mark all
  const jonasNotes = await req("GET", "/api/notifications?unread=true&perPage=100", { sess: jonas });
  check("jonas received notifications (messages / proposal review / disputes)", jonasNotes.data.unreadCount > 0);
  const someNote = jonasNotes.data.items[0];
  expectStatus("another user cannot mark jonas notification read (404)", await req("POST", `/api/notifications/${someNote.id}/read`, { sess: owner }), 404);
  expectStatus("jonas marks one notification read", await req("POST", `/api/notifications/${someNote.id}/read`, { sess: jonas }), 200);
  expectStatus("jonas marks all notifications read", await req("POST", "/api/notifications/read-all", { sess: jonas }), 200);
  eq("jonas unread count 0 after mark-all", (await req("GET", "/api/notifications", { sess: jonas })).data.unreadCount, 0);

  console.log("== 16. Audit records & global money/milestone/relationship invariants ==");
  expectStatus("non-admin cannot read audit logs API 403", await req("GET", "/api/admin/audit-logs", { sess: owner }), 403);
  const auditLogs = await req("GET", "/api/admin/audit-logs?perPage=100", { sess: admin });
  expectStatus("admin reads audit logs 200", auditLogs, 200);
  check("audit logs non-empty", auditLogs.data.items.length > 0);
  const auditFilter = await req("GET", "/api/admin/audit-logs?entityType=milestone&perPage=100", { sess: admin });
  check("audit entityType=milestone filter works", auditFilter.data.items.length > 0 && auditFilter.data.items.every((a) => a.entityType === "milestone"));

  const dbActions = (await sql`select distinct action from audit_logs`).map((r) => r.action);
  for (const a of [
    "job.created", "proposal.submitted", "proposal.reviewed", "invitation.created", "invitation.accepted",
    "contract.hired", "contract.created", "contract.milestones_replanned", "milestone.submitted", "milestone.approved", "milestone.paid",
    "grant.created", "grant.updated", "profile.updated", "profile.avatar_updated", "profile.package_added", "profile.package_removed",
    "profile.portfolio_added", "profile.portfolio_updated", "profile.portfolio_removed", "vetting.submitted", "vetting.approved", "vetting.rejected",
    "admin.user_updated", "dispute.opened", "dispute.resolved", "deliverable.submitted", "deliverable.revised", "deliverable.approved", "deliverable.revision_requested",
  ]) {
    check(`audit_logs includes action ${a}`, dbActions.includes(a), dbActions);
  }

  // Milestone totals vs contract amounts consistent everywhere
  const badSums = await sql`
    select c.id, c.amount, coalesce(sum(m.amount), 0) as ms_sum
    from contracts c left join milestones m on m.contract_id = c.id
    group by c.id
    having abs(coalesce(sum(m.amount), 0) - c.amount) > 0.01
  `;
  eq("every contract has sum(milestones.amount) == amount (within 0.01)", badSums.length, 0);

  // Escrow releases never exceed escrow holds on any contract
  const overReleases = await sql`
    select contract_id,
      coalesce(sum(case when type = 'escrow_hold' then amount else 0 end), 0) as holds,
      coalesce(sum(case when type = 'escrow_release' then amount else 0 end), 0) as releases
    from transactions
    where contract_id is not null and type in ('escrow_hold', 'escrow_release')
    group by contract_id
    having sum(case when type = 'escrow_release' then amount else 0 end) > sum(case when type = 'escrow_hold' then amount else 0 end) + 0.01
  `;
  eq("sum(escrow_release) never exceeds escrow hold on any contract", overReleases.length, 0);

  // Contracts with all milestones paid have completed status and released hold
  const paidInconsistent = await sql`
    select c.id from contracts c
    where c.status = 'active'
      and exists (select 1 from milestones m where m.contract_id = c.id)
      and not exists (select 1 from milestones m where m.contract_id = c.id and m.status <> 'paid')
  `;
  eq("no fully-paid contract is left active (auto-completion holds)", paidInconsistent.length, 0);

  // DB-level uniqueness of proposals (job, freelancer)
  const dupProps = await sql`select job_id, freelancer_id, count(*) from proposals group by 1, 2 having count(*) > 1`;
  eq("no duplicate (job, freelancer) proposals in DB", dupProps.length, 0);
} catch (err) {
  console.error("UNEXPECTED ERROR:", err);
  failures.push("unexpected:" + (err?.message || String(err)));
} finally {
  for (const p of uploadedPaths) {
    const abs = join(process.cwd(), "public", p);
    if (existsSync(abs)) {
      try { unlinkSync(abs); } catch { /* ignore */ }
    }
  }
  await sql.end({ timeout: 5 });
}

console.log("\n===== MARKETPLACE SMOKE RESULT =====");
console.log("passed:", passed, "failed:", failures.length);
if (failures.length > 0) {
  console.error("failed checks:", failures);
  process.exit(1);
}
console.log("MARKETPLACE_SMOKE_PASS");
