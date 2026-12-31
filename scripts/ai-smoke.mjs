/**
 * Real-DB / real-HTTP smoke tests for the migrated MarketingAI architecture.
 *
 * Suites:
 *   AI_SUITE=sandbox (default) — runs against an app server started without DEEPSEEK_API_KEY (AI_PROVIDER auto/sandbox).
 *   AI_SUITE=deepseek          — script manages temporary app instances on port 3102 with AI_PROVIDER / DEEPSEEK_* env
 *                                configurations and a local node:http server speaking the real DeepSeek
 *                                POST /chat/completions HTTP protocol (tests request headers/payload, auth header,
 *                                retry-on-400, timeout abort, HTTP errors, invalid JSON, sanitizers and zero silent fallback).
 *
 * No fake endpoints exist in the application itself. All tests hit real Route Handlers + Postgres.
 */
import http from "node:http";
import postgres from "postgres";
import { assertSafeTestDatabaseUrl } from "./test-db-guard.mjs";
import { crc32 } from "node:zlib";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, unlinkSync, writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const SUITE = process.env.AI_SUITE ?? "sandbox";
const DATABASE_URL = process.env.DATABASE_URL ?? "postgresql://postgres@127.0.0.1:55432/rawijli_test";
assertSafeTestDatabaseUrl(DATABASE_URL);
const MAIN_BASE = process.env.SMOKE_BASE ?? "http://127.0.0.1:3100";
const ROOT = process.cwd();
const TMP = join(process.env.TEMP ?? "C:/Temp", "rawijli-ai-smoke");
mkdirSync(TMP, { recursive: true });

const sql = postgres(DATABASE_URL, { max: 4, onnotice: () => {} });
let passed = 0;
const failures = [];
const uploadedPaths = new Set();

function check(name, cond, detail) {
  if (cond) {
    passed += 1;
  } else {
    failures.push(name);
    console.error("FAIL:", name, detail !== undefined ? JSON.stringify(detail).slice(0, 600) : "");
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
  check(name, res.status === status, { status: res.status, expected: status, body: res.text?.slice(0, 300) });
}

let ipSeq = 500;
function nextIp() {
  ipSeq += 1;
  return `10.245.${Math.floor(ipSeq / 250)}.${ipSeq % 250}`;
}

async function req(base, method, path, opts = {}) {
  const headers = { Accept: "application/json", "x-forwarded-for": opts.ip ?? (opts.sess?.ip ?? "10.245.0.1") };
  if (opts.sess?.cookie) headers.Cookie = opts.sess.cookie;
  if (opts.sess?.csrf && ["POST", "PUT", "PATCH", "DELETE"].includes(method)) headers["x-csrf-token"] = opts.sess.csrf;
  let body;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  const res = await fetch(`${base}${path}`, { method, headers, body, redirect: "manual" });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, data: json?.data !== undefined ? json.data : json, body: json, text };
}

async function login(base, email, password = "password") {
  const ip = nextIp();
  const res = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", "x-forwarded-for": ip },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`login failed ${email}: ${res.status} ${await res.text()}`);
  const cookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get("set-cookie") || ""];
  const cookie = cookies.map((c) => c.split(";")[0]).filter(Boolean).join("; ");
  const json = await res.json();
  return { cookie, csrf: json.data.csrfToken, user: json.data, ip };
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

function trackUpload(p) {
  if (typeof p === "string" && p.startsWith("/uploads/")) uploadedPaths.add(p);
  return p;
}

function cleanupUploads() {
  for (const rel of uploadedPaths) {
    const full = join(ROOT, "public", rel.replace(/^\/+/, ""));
    if (existsSync(full)) {
      try { unlinkSync(full); } catch { /* ignore */ }
    }
  }
}

async function waitServerUp(base, timeoutMs = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const r = await fetch(`${base}/api/public/freelancers`);
      if (r.ok) return true;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  return false;
}

async function runSandboxSuite() {
  const BASE = MAIN_BASE;
  await reseed();
  const owner = await login(BASE, "owner@rawijli.com");
  const marcus = await login(BASE, "marcus@northpeak.fit");
  const leila = await login(BASE, "freelancer@rawijli.com");
  const jonas = await login(BASE, "jonas@rawijli.com");
  const admin = await login(BASE, "admin@rawijli.com");

  const U = {
    owner: "10000000-0000-4000-8000-000000000001",
    marcus: "10000000-0000-4000-8000-000000000002",
    leila: "10000000-0000-4000-8000-000000000004",
  };
  const W = {
    lumina: "20000000-0000-4000-8000-000000000001",
    north: "20000000-0000-4000-8000-000000000002",
  };
  const C2 = "40000000-0000-4000-8000-000000000002";
  const P_LEILA = "30000000-0000-4000-8000-000000000001";

  console.log("== SBX 1. Integration status (AI fields key-free) ==");
  const st = await req(BASE, "GET", "/api/connections/status", { sess: owner });
  expectStatus("connections status 200", st, 200);
  eq("status ai=false & aiDriver=auto without key", [st.data.ai, st.data.aiDriver], [false, "auto"]);

  console.log("== SBX 2. SandboxMarketingAI exact branches & cards ==");
  const usedBeforeWaste = (await sql`select ai_credits_used from users where id = ${U.owner}`)[0].ai_credits_used;
  const waste = await req(BASE, "POST", "/api/copilot/ask", { sess: owner, body: { workspaceId: W.lumina, content: "Where is the waste?" } });
  expectStatus("sandbox waste ask 200", waste, 200);
  eq("provider reported sandbox", waste.data.provider, "sandbox");
  eq(
    "sandbox waste exact legacy content",
    waste.data.botMsg.content,
    "Retargeting — Ritual Kit is the weakest active campaign: $640 spend at 0.81x ROAS and 1.5% CTR. Reduce or pause it, then validate a smaller test before moving budget into Prospecting — Glow Serum Launch.",
  );
  eq("sandbox waste exact legacy campaign card", waste.data.botMsg.cards[0], {
    kind: "campaign",
    title: "Retargeting — Ritual Kit",
    body: "ROAS 0.81x · Spend $640 · CTR 1.5%",
    meta: { campaignId: C2, action: "Review budget" },
    href: `/app/ads?campaign=${C2}`,
  });
  eq("sandbox waste exact legacy freelancer card", waste.data.botMsg.cards[1], {
    kind: "freelancer",
    title: "Leila Haddad",
    body: "A media buyer can rebuild this campaign inside your approval workflow. Senior media buyer · Meta & TikTok",
    freelancerId: P_LEILA,
    href: `/app/marketplace/${P_LEILA}`,
  });
  eq("sandbox waste cards length exactly 2 (no invented snapshot)", waste.data.botMsg.cards.length, 2);
  eq("waste createdCreative false", waste.data.createdCreative, false);
  eq("caller owner credits +1", (await sql`select ai_credits_used from users where id = ${U.owner}`)[0].ai_credits_used, usedBeforeWaste + 1);

  const metrics = await req(BASE, "POST", "/api/copilot/ask", { sess: owner, body: { workspaceId: W.lumina, content: "Give me a summary" } });
  expectStatus("sandbox metrics ask 200", metrics, 200);
  eq(
    "sandbox default metrics exact legacy content",
    metrics.data.botMsg.content,
    "Across active campaigns: $1,881 spend, $2,381 attributed revenue, and 1.27x blended ROAS. Ask for a waste audit, creative, plan, or freelancer match.",
  );
  eq("sandbox default metric card exact", metrics.data.botMsg.cards[0], {
    kind: "metric",
    title: "Blended ROAS",
    body: "1.27x",
    meta: { spend: "$1,881", revenue: "$2,381", ctr: "1.83%" },
  });

  // Plan branch (8 drafts in DB)
  const calBefore = (await sql`select count(*)::int as c from calendar_items where workspace_id = ${W.lumina}`)[0].c;
  const plan = await req(BASE, "POST", "/api/copilot/ask", { sess: owner, body: { workspaceId: W.lumina, content: "Create a 14-day calendar plan" } });
  expectStatus("sandbox plan ask 200", plan, 200);
  eq("sandbox plan card exact", plan.data.botMsg.cards[0], {
    kind: "plan",
    title: "14-day draft plan",
    body: "8 reviewable drafts across Instagram, Facebook, and TikTok.",
  });
  const calAfter = (await sql`select count(*)::int as c from calendar_items where workspace_id = ${W.lumina}`)[0].c;
  eq("8 draft calendar items inserted", calAfter - calBefore, 8);
  const draftRows = await sql`select title, status from calendar_items where workspace_id = ${W.lumina} and (title like 'Lumina Skincare content beat %' or title = 'Returning visitor offer')`;
  check("all 8 new plan items are status draft", draftRows.length === 8 && draftRows.every((r) => r.status === "draft"), draftRows);
  eq("sandbox plan exact beat titles per legacy i%3 rule", draftRows.filter((r) => r.title !== "Returning visitor offer").map((r) => r.title).sort(), [
    "Lumina Skincare content beat 2", "Lumina Skincare content beat 3", "Lumina Skincare content beat 5", "Lumina Skincare content beat 6", "Lumina Skincare content beat 8",
  ]);
  eq("sandbox plan has 3 Returning visitor offer items (i=0,3,6)", draftRows.filter((r) => r.title === "Returning visitor offer").length, 3);

  // Creative branch with SVG generated + creativeId card
  const creative = await req(BASE, "POST", "/api/copilot/ask", { sess: owner, body: { workspaceId: W.lumina, content: "Generate a creative" } });
  expectStatus("sandbox creative ask 200", creative, 200);
  eq("sandbox creative content exact", creative.data.botMsg.content, "I created a sandbox SVG concept and editable caption. It is stored in your creative library; it is not a claim of external AI image generation.");
  const crCards = creative.data.botMsg.cards.filter((c) => c.kind === "creative");
  eq("two creative cards (sandbox card + controller creativeId card)", crCards.length, 2);
  const crId = crCards[1].creativeId;
  check("second creative card carries creativeId", typeof crId === "string", crCards);
  const crDb = (await sql`select title, caption, headline, platform, aspect_ratio, hue, path, kind, processing_status from creatives where id = ${crId}`)[0];
  trackUpload(crDb.path);
  const expectedHeadline = "A clearer reason to choose Lumina Skincare";
  const expectedHue = 250 + (crc32(Buffer.from(expectedHeadline, "utf8")) % 90);
  eq("creative row exact legacy fields & CRC32 hue", [crDb.title, crDb.caption, crDb.headline, crDb.platform, crDb.aspect_ratio, crDb.hue, crDb.kind, crDb.processing_status], [
    "Sandbox concept · Lumina Skincare",
    "Show the customer problem, demonstrate the product, and finish with one specific next step.",
    expectedHeadline,
    "instagram",
    "4:5",
    expectedHue,
    "generated",
    "ready",
  ]);
  check("creative path is generated SVG", crDb.path?.startsWith("/uploads/generated/"), crDb.path);
  const svgRes = await fetch(`${BASE}${crDb.path}`);
  const svgText = await svgRes.text();
  check("SVG URL serves 200 image/svg+xml", svgRes.status === 200 && (svgRes.headers.get("content-type") || "").includes("image/svg+xml"), { status: svgRes.status, type: svgRes.headers.get("content-type") });
  check("SVG contains exact sandbox template markers & CRC hue", svgText.includes(`hsl(${expectedHue} 80% 22%)`) && svgText.includes("RAWIJLI · SANDBOX GENERATED") && svgText.includes(`width="540" height="675"`), svgText.slice(0, 200));
  eq("creative response creativeId matches", creative.data.creativeId, crId);

  // No-match freelancer branch -> cards: []
  const noMatch = await req(BASE, "POST", "/api/copilot/ask", { sess: owner, body: { workspaceId: W.lumina, content: "I need a video editor freelancer" } });
  expectStatus("no-match freelancer ask 200", noMatch, 200);
  eq("sandbox video_editing on meta platform has no matching freelancer -> cards []", noMatch.data.botMsg.cards, []);
  // Pure video editor (no 'design'/'copy' creative keyword) -> video_editing on meta -> []
  const editorOnly = await req(BASE, "POST", "/api/copilot/ask", { sess: owner, body: { workspaceId: W.lumina, content: "I need a video editor" } });
  eq("sandbox 'video editor' maps to video_editing -> no match on meta", editorOnly.data.botMsg.cards, []);
  // Legacy branch order: 'designer' contains 'design' so creative branch runs before freelancer branch!
  const designerQuirk = await req(BASE, "POST", "/api/copilot/ask", { sess: owner, body: { workspaceId: W.lumina, content: "I want to hire a designer" } });
  eq("legacy branch order: 'designer' triggers earlier creative branch", [designerQuirk.data.createdCreative, designerQuirk.data.botMsg.content.includes("sandbox SVG concept")], [true, true]);
  if (designerQuirk.data.creativeId) {
    const extraCrPath = (await sql`select path from creatives where id = ${designerQuirk.data.creativeId}`)[0]?.path;
    trackUpload(extraCrPath);
  }
  // Buyer -> media_buying -> Leila/Jonas match
  const buyerMatch = await req(BASE, "POST", "/api/copilot/ask", { sess: owner, body: { workspaceId: W.lumina, content: "I want to hire a buyer" } });
  check("sandbox 'buyer' uses media_buying skill and finds Leila", buyerMatch.data.botMsg.cards.some((c) => c.kind === "freelancer" && c.freelancerId === P_LEILA), buyerMatch.data.botMsg.cards);

  // Empty active campaigns workspace waste & brief
  const regOwner = await req(BASE, "POST", "/api/auth/register", {
    body: { name: "Plan Tester", email: "plan-tester-ai@example.test", password: "password123", role: "owner", company: "Empty Brand Co", plan: "starter" },
  });
  expectStatus("register owner starter 201", regOwner, 201);
  eq("starter plan register aiCreditsLimit = 200 (legacy)", regOwner.data.aiCreditsLimit, 200);
  const newOwner = await login(BASE, "plan-tester-ai@example.test", "password123");
  const newWs = newOwner.user.workspaceId;
  const emptyWaste = await req(BASE, "POST", "/api/copilot/ask", { sess: newOwner, body: { workspaceId: newWs, content: "waste audit please" } });
  expectStatus("empty workspace waste ask 200", emptyWaste, 200);
  eq("no active campaigns waste exact content & [] cards", [emptyWaste.data.botMsg.content, emptyWaste.data.botMsg.cards], ["There are no active campaigns to audit yet. Connect an account or create a campaign first.", []]);

  const regScale = await req(BASE, "POST", "/api/auth/register", {
    body: { name: "Scale Owner", email: "scale-owner-ai@example.test", password: "password123", role: "owner", company: "Scale Co", plan: "scale" },
  });
  eq("scale plan register aiCreditsLimit = 2000 (legacy)", regScale.data.aiCreditsLimit, 2000);
  const regFree = await req(BASE, "POST", "/api/auth/register", {
    body: { name: "Free Agent", email: "free-agent-ai@example.test", password: "password123", role: "freelancer", headline: "Designer" },
  });
  eq("freelancer register aiCreditsLimit = 50 (legacy register)", regFree.data.aiCreditsLimit, 50);

  console.log("== SBX 3. Job brief generation via MarketingAI.jobBrief (POST /api/marketplace/brief) ==");
  const jobsBefore = (await sql`select count(*)::int as c from job_briefs where workspace_id = ${W.lumina}`)[0].c;
  const ownerCreditsBeforeBrief = (await sql`select ai_credits_used from users where id = ${U.owner}`)[0].ai_credits_used;
  const brief = await req(BASE, "POST", "/api/marketplace/brief", { sess: owner, body: { workspaceId: W.lumina } });
  expectStatus("legacy POST /api/marketplace/brief 200", brief, 200);
  eq("sandbox jobBrief exact legacy output", brief.data, {
    title: "Improve meta performance for Lumina Skincare",
    description: "Audit Retargeting — Ritual Kit, currently at 0.81x ROAS on $640 spend. Document wasted spend, propose campaign and creative tests, and submit all changes through the owner approval queue.",
    skills: ["media_buying"],
    platforms: ["meta"],
    budget: 1260,
  });
  eq("jobBrief does not persist job_briefs rows", (await sql`select count(*)::int as c from job_briefs where workspace_id = ${W.lumina}`)[0].c, jobsBefore);
  eq("jobBrief charges 0 AI credits per legacy", (await sql`select ai_credits_used from users where id = ${U.owner}`)[0].ai_credits_used, ownerCreditsBeforeBrief);
  expectStatus("freelancer cannot call marketplace/brief 403", await req(BASE, "POST", "/api/marketplace/brief", { sess: leila, body: { workspaceId: W.lumina } }), 403);
  expectStatus("other owner cannot call marketplace/brief on Lumina 403", await req(BASE, "POST", "/api/marketplace/brief", { sess: marcus, body: { workspaceId: W.lumina } }), 403);
  expectStatus("invalid workspaceId 422", await req(BASE, "POST", "/api/marketplace/brief", { sess: owner, body: { workspaceId: "bad" } }), 422);
  const emptyBrief = await req(BASE, "POST", "/api/marketplace/brief", { sess: newOwner, body: { workspaceId: newWs } });
  eq("empty workspace sandbox jobBrief fallback exact", emptyBrief.data, {
    title: "Marketing account audit for Empty Brand Co",
    description: "Review the workspace, establish a measurement baseline, and propose a prioritized two-week testing plan. All campaign changes require owner approval.",
    skills: ["media_buying"],
    platforms: ["meta", "tiktok"],
    budget: 900,
  });

  console.log("== SBX 4. CreativeController ImageGenerator port (JSON generated + upload alias + cleanup) ==");
  const specialHeadline = `Glow <script>alert("x")</script> & 'shine'`;
  const genCr = await req(BASE, "POST", "/api/creatives", {
    sess: owner,
    body: { workspaceId: W.lumina, title: "Escaped SVG test", caption: "Cap", headline: specialHeadline, platform: "instagram", kind: "generated", aspectRatio: "9:16" },
  });
  expectStatus("POST /api/creatives generated with ImageGenerator 201", genCr, 201);
  trackUpload(genCr.data.path);
  const expectedEscHue = 250 + (crc32(Buffer.from(specialHeadline, "utf8")) % 90);
  eq("generated creative uses ImageGenerator hue", genCr.data.hue, expectedEscHue);
  const escSvg = await fetch(`${BASE}${genCr.data.path}`).then((r) => r.text());
  check("SVG escapes XML special characters and uses 9:16 height 960", escSvg.includes("height=\"960\"") && !escSvg.includes("<script>") && escSvg.includes("&lt;script&gt;"), escSvg.slice(0, 300));
  expectStatus("delete generated creative 200", await req(BASE, "DELETE", `/api/creatives/${genCr.data.id}`, { sess: owner }), 200);
  eq("deleted generated SVG no longer served", (await fetch(`${BASE}${genCr.data.path}`)).status, 404);

  const upFd = new FormData();
  upFd.append("workspaceId", W.lumina);
  upFd.append("title", "Upload alias creative");
  upFd.append("platform", "instagram");
  upFd.append("caption", "Cap");
  upFd.append("file", new File([Buffer.from("png-bytes")], "a.png", { type: "image/png" }));
  const upAlias = await req(BASE, "POST", "/api/creatives/upload", { sess: owner, form: upFd });
  expectStatus("POST /api/creatives/upload alias multipart 201", upAlias, 201);
  trackUpload(upAlias.data.path);
  expectStatus("delete uploaded creative", await req(BASE, "DELETE", `/api/creatives/${upAlias.data.id}`, { sess: owner }), 200);

  console.log("== SBX 5. Freelancer caller credit charge, credit ledger & scoping ==");
  const leilaUsedBefore = (await sql`select ai_credits_used from users where id = ${U.leila}`)[0].ai_credits_used;
  const ownerUsedBeforeLeila = (await sql`select ai_credits_used from users where id = ${U.owner}`)[0].ai_credits_used;
  const leilaAsk = await req(BASE, "POST", "/api/copilot/ask", { sess: leila, body: { workspaceId: W.lumina, content: "Give me a summary" } });
  expectStatus("Leila asks copilot on Lumina (view_analytics) 200", leilaAsk, 200);
  eq("Leila credits +1 not owner", [(await sql`select ai_credits_used from users where id = ${U.leila}`)[0].ai_credits_used, (await sql`select ai_credits_used from users where id = ${U.owner}`)[0].ai_credits_used], [leilaUsedBefore + 1, ownerUsedBeforeLeila]);
  eq("chat messages carry Leila userId", [leilaAsk.data.userMsg.userId, leilaAsk.data.botMsg.userId], [U.leila, U.leila]);
  const leilaTx = await sql`select * from ai_credit_transactions where reference_id = ${leilaAsk.data.botMsg.id}`;
  eq("credit transaction row written for Leila charge", leilaTx.length, 1);
  eq("credit tx fields exact", [leilaTx[0].user_id, leilaTx[0].workspace_id, leilaTx[0].type, leilaTx[0].delta, leilaTx[0].used_after, leilaTx[0].limit_after, leilaTx[0].reason, leilaTx[0].provider], [
    U.leila, W.lumina, "charge", 1, leilaUsedBefore + 1, 100, "copilot.asked", "sandbox",
  ]);
  const auditRows = await sql`select metadata from audit_logs where action = 'copilot.asked' and metadata->>'chatMessageId' = ${leilaAsk.data.botMsg.id}`;
  eq("audit log copilot.asked has creditsUsed in metadata", auditRows.length, 1);
  eq("audit metadata creditsUsed matches new balance", auditRows[0].metadata.creditsUsed, leilaUsedBefore + 1);

  const leilaLedger = await req(BASE, "GET", "/api/ai/credits?perPage=100", { sess: leila });
  expectStatus("GET /api/ai/credits own 200", leilaLedger, 200);
  eq("own credit summary remaining = limit - used", leilaLedger.data.user, { id: U.leila, used: leilaUsedBefore + 1, limit: 100, remaining: 100 - (leilaUsedBefore + 1) });
  check("own ledger items only own userId", leilaLedger.data.items.every((i) => i.userId === U.leila));
  expectStatus("Leila cannot read owner's credit ledger 403", await req(BASE, "GET", `/api/ai/credits?userId=${U.owner}`, { sess: leila }), 403);
  expectStatus("admin can read specific user's credit ledger", await req(BASE, "GET", `/api/ai/credits?userId=${U.leila}`, { sess: admin }), 200);
  const adminAllLedger = await req(BASE, "GET", "/api/ai/credits?perPage=50", { sess: admin });
  expectStatus("admin global credit ledger 200", adminAllLedger, 200);
  eq("admin global list user summary null", adminAllLedger.data.user, null);
  eq("non-admin credit ledger unauthenticated 401", (await req(BASE, "GET", "/api/ai/credits")).status, 401);

  console.log("== SBX 6. 429 pre-check & concurrent credit consistency ==");
  await sql`update users set ai_credits_limit = ai_credits_used where id = ${U.leila}`;
  const leilaChatsBefore = (await sql`select count(*)::int as c from chat_messages where user_id = ${U.leila}`)[0].c;
  const leilaTxBefore = (await sql`select count(*)::int as c from ai_credit_transactions where user_id = ${U.leila}`)[0].c;
  const limited = await req(BASE, "POST", "/api/copilot/ask", { sess: leila, body: { workspaceId: W.lumina, content: "Give me a summary" } });
  expectStatus("Leila at limit gets 429", limited, 429);
  eq("429 code RATE_LIMITED", limited.body.code, "RATE_LIMITED");
  eq("429 zero new chat rows for Leila", (await sql`select count(*)::int as c from chat_messages where user_id = ${U.leila}`)[0].c, leilaChatsBefore);
  eq("429 zero new credit tx rows for Leila", (await sql`select count(*)::int as c from ai_credit_transactions where user_id = ${U.leila}`)[0].c, leilaTxBefore);
  await sql`update users set ai_credits_limit = 100 where id = ${U.leila}`;

  // Fresh user for concurrency test (avoids 30/min rate limit shared with prior asks)
  const raceReg = await req(BASE, "POST", "/api/auth/register", {
    body: { name: "Race Owner", email: "race-owner-ai@example.test", password: "password123", role: "owner", company: "Race Co", plan: "starter" },
  });
  const raceUserId = raceReg.data.id;
  const raceWs = raceReg.data.workspaceId;
  const raceOwner = await login(BASE, "race-owner-ai@example.test", "password123");
  await sql`update users set ai_credits_used = 10, ai_credits_limit = 15 where id = ${raceUserId}`;
  const burst = await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      req(BASE, "POST", "/api/copilot/ask", { sess: raceOwner, body: { workspaceId: raceWs, content: `Concurrency test summary ${i}` } }),
    ),
  );
  const okCount = burst.filter((r) => r.status === 200).length;
  const limitCount = burst.filter((r) => r.status === 429).length;
  eq("concurrent 12 requests for 5 remaining credits: exactly 5 succeed", okCount, 5);
  eq("concurrent 12 requests for 5 remaining credits: exactly 7 get 429", limitCount, 7);
  const raceUserAfter = (await sql`select ai_credits_used, ai_credits_limit from users where id = ${raceUserId}`)[0];
  eq("race user credits never exceed limit", [raceUserAfter.ai_credits_used, raceUserAfter.ai_credits_limit], [15, 15]);
  const raceTxs = await sql`select used_after from ai_credit_transactions where user_id = ${raceUserId} and type = 'charge' order by used_after asc`;
  eq("exactly 5 charge ledger rows with distinct sequential usedAfter values", raceTxs.map((t) => t.used_after), [11, 12, 13, 14, 15]);
  eq("exactly 5 user + 5 bot chat rows persisted for race user", (await sql`select count(*)::int as c from chat_messages where user_id = ${raceUserId}`)[0].c, 10);
  const raceRoles = await sql`select role, count(*)::int as c from chat_messages where user_id = ${raceUserId} group by role order by role`;
  eq("5 user and 5 assistant messages persisted atomically", raceRoles.map((r) => [r.role, r.c]), [["assistant", 5], ["user", 5]]);

  console.log("== SBX 7. Conversation history per user & permission scoping ==");
  // Leila asks on Lumina already; Owner also has messages in Lumina
  const leilaHist = await req(BASE, "GET", `/api/copilot/messages?workspaceId=${W.lumina}`, { sess: leila });
  expectStatus("GET /api/copilot/messages Leila 200", leilaHist, 200);
  check("Leila history contains ONLY Leila's messages", leilaHist.data.length > 0 && leilaHist.data.every((m) => m.userId === U.leila), leilaHist.data.length);
  check("Leila history chronological order", leilaHist.data.every((m, i, arr) => i === 0 || arr[i - 1].createdAt <= m.createdAt));
  const leilaHistAlias = await req(BASE, "GET", `/api/copilot/history?workspaceId=${W.lumina}`, { sess: leila });
  eq("GET /api/copilot/history alias returns same count", leilaHistAlias.data.length, leilaHist.data.length);
  const ownerHist = await req(BASE, "GET", `/api/copilot/messages?workspaceId=${W.lumina}`, { sess: owner });
  check("Owner history contains ONLY owner's messages", ownerHist.data.length > 0 && ownerHist.data.every((m) => m.userId === U.owner));
  const bootLeila = await req(BASE, "GET", "/api/bootstrap", { sess: leila });
  check("bootstrap chats scoped to calling user", bootLeila.data.chats.every((c) => c.userId === U.leila));
  expectStatus("Marcus without grant gets 403 on copilot history 403", await req(BASE, "GET", `/api/copilot/messages?workspaceId=${W.lumina}`, { sess: marcus }), 403);
  expectStatus("missing workspaceId on history 422", await req(BASE, "GET", `/api/copilot/messages`, { sess: owner }), 422);
  expectStatus("Jonas (no Lumina grant) cannot use Lumina copilot 403", await req(BASE, "POST", "/api/copilot/ask", { sess: jonas, body: { workspaceId: W.lumina, content: "Give me a summary" } }), 403);
  expectStatus("owner cannot ask on Marcus's workspace 403", await req(BASE, "POST", "/api/copilot/ask", { sess: owner, body: { workspaceId: W.north, content: "Give me a summary" } }), 403);
  expectStatus("content > 5000 chars rejected 422", await req(BASE, "POST", "/api/copilot/ask", { sess: owner, body: { workspaceId: W.lumina, content: "x".repeat(5001) } }), 422);

  console.log("== SBX 8. Admin credit adjustments ledger & monthly reset non-overlap ==");
  const marcusBefore = (await sql`select ai_credits_used, ai_credits_limit from users where id = ${U.marcus}`)[0];
  const patchCredits = await req(BASE, "PATCH", `/api/admin/users/${U.marcus}`, {
    sess: admin,
    body: { aiCreditsUsed: marcusBefore.ai_credits_used + 5, aiCreditsLimit: marcusBefore.ai_credits_limit + 20 },
  });
  expectStatus("admin adjusts credits 200", patchCredits, 200);
  const adjTx = await sql`select type, delta, limit_delta, used_after, limit_after, reason, actor_id from ai_credit_transactions where user_id = ${U.marcus} and type = 'adjustment' order by created_at desc limit 1`;
  eq("admin credit adjustment ledger row exact", adjTx[0], { type: "adjustment", delta: 5, limit_delta: 20, used_after: marcusBefore.ai_credits_used + 5, limit_after: marcusBefore.ai_credits_limit + 20, reason: "admin.adjustment", actor_id: "10000000-0000-4000-8000-000000000006" });
  const resetUsersBefore = await sql`select id, ai_credits_used from users where ai_credits_used > 0 order by id`;
  const expectedResetCount = resetUsersBefore.length;
  expectStatus("non-admin cannot trigger monthly reset 403", await req(BASE, "POST", "/api/admin/ai/credits/reset-monthly", { sess: owner }), 403);
  const resets = await Promise.all(Array.from({ length: 5 }, () => req(BASE, "POST", "/api/admin/ai/credits/reset-monthly", { sess: admin })));
  check("all 5 concurrent admin reset requests succeed 200", resets.every((r) => r.status === 200), resets.map((r) => r.status));
  const totalResetUsers = resets.reduce((s, r) => s + (r.data?.reset ?? 0), 0);
  eq("monthly reset without-overlapping: sum of reset counts equals initial reset count (no double processing)", totalResetUsers, expectedResetCount);
  const stillUsed = (await sql`select count(*)::int as c from users where ai_credits_used <> 0`)[0].c;
  eq("zero users left with non-zero ai_credits_used after reset", stillUsed, 0);
  const resetTxs = await sql`select count(*)::int as c from ai_credit_transactions where type = 'reset' and reason = 'monthly_reset'`;
  eq("exactly expected number of reset ledger rows (no duplicates)", resetTxs[0].c, expectedResetCount);
  const resetAudit = await sql`select action, metadata from audit_logs where action = 'ai.credits_monthly_reset' order by created_at desc limit 5`;
  check("monthly reset audit rows exist", resetAudit.length >= 1);
}

async function startAppInstance(envVars, label) {
  const batPath = join(TMP, `app-3102-${label}.bat`);
  const logPath = join(TMP, `app-3102-${label}.log`);
  const lines = [
    "@echo off",
    `set DATABASE_URL=${DATABASE_URL}`,
    "set SESSION_SECRET=test-session-secret-0123456789abcdef-rawijli-smoke",
    "set APP_URL=http://127.0.0.1:3102",
    "set NODE_ENV=production",
    ...Object.entries(envVars).map(([k, v]) => (v === null ? `set ${k}=` : `set ${k}=${v}`)),
    `cd /d "${ROOT}"`,
    `npm run start -- -p 3102 > "${logPath}" 2>&1`,
  ];
  writeFileSync(batPath, lines.join("\r\n") + "\r\n", "utf8");
  const child = spawn("cmd.exe", ["/c", batPath], { windowsHide: true, stdio: "ignore" });
  const okUp = await waitServerUp("http://127.0.0.1:3102", 35000);
  if (!okUp) throw new Error("3102 instance failed to start: " + label);
  return {
    base: "http://127.0.0.1:3102",
    logPath,
    stop: () => {
      spawnSync("taskkill.exe", ["/F", "/T", "/PID", String(child.pid)], { stdio: "ignore" });
      // Also ensure any node process listening on 3102 is stopped
      const net = spawnSync("netstat.exe", ["-ano"], { encoding: "utf8" }).stdout || "";
      const pids = new Set();
      for (const line of net.split(/\r?\n/)) {
        if (line.includes("127.0.0.1:3102") && line.includes("LISTENING")) {
          const parts = line.trim().split(/\s+/);
          if (parts[parts.length - 1]) pids.add(parts[parts.length - 1]);
        }
      }
      for (const pid of pids) spawnSync("taskkill.exe", ["/F", "/T", "/PID", pid], { stdio: "ignore" });
    },
  };
}

function createDeepSeekHttpServer() {
  const state = {
    scenario: "valid",
    requests: [],
    closedEarly: 0,
    customContent: null,
  };

  const server = http.createServer((reqIn, res) => {
    if (reqIn.method !== "POST" || !reqIn.url?.endsWith("/chat/completions")) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "not found" } }));
      return;
    }
    let raw = "";
    reqIn.setEncoding("utf8");
    reqIn.on("data", (chunk) => { raw += chunk; });
    reqIn.on("close", () => {
      if (!res.writableEnded) state.closedEarly += 1;
    });
    reqIn.on("end", () => {
      let body = null;
      try { body = JSON.parse(raw); } catch { body = null; }
      state.requests.push({ headers: reqIn.headers, body, at: Date.now() });
      const scenario = state.scenario;

      const sendJson = (status, obj) => {
        if (res.writableEnded || res.destroyed) return;
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(obj));
      };
      const completion = (contentStr) => ({
        id: "chatcmpl-http-protocol-test",
        object: "chat.completion",
        model: body?.model || "deepseek-chat",
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: contentStr } }],
      });

      if (scenario === "retry400") {
        if (body && body.response_format) {
          sendJson(400, { error: { message: "response_format unsupported by this endpoint" } });
          return;
        }
        sendJson(200, completion(JSON.stringify({ content: "Recovered after 400 retry without response_format", cards: [{ kind: "metric", title: "M", body: "B", meta: {} }] })));
        return;
      }
      if (scenario === "http500") {
        sendJson(500, { error: { message: "upstream internal failure" } });
        return;
      }
      if (scenario === "timeout") {
        setTimeout(() => sendJson(200, completion(JSON.stringify({ content: "TOO LATE SANDBOX MUST NOT SHOW" }))), 5000);
        return;
      }
      if (scenario === "badjson") {
        sendJson(200, completion("Here is a natural-language answer with no JSON at all."));
        return;
      }
      if (scenario === "fence") {
        const payload = { content: "Fenced JSON parsed correctly", cards: [{ kind: "metric", title: "Fence card", body: "ok" }] };
        sendJson(200, completion("```json\n" + JSON.stringify(payload) + "\n```"));
        return;
      }
      if (scenario === "jobbrief") {
        sendJson(200, completion(JSON.stringify({
          title: "DeepSeek Buyer Sprint Brief",
          description: "Rebuild weakest Meta ad set inside approval queue.",
          skills: ["media_buying", "not_a_skill"],
          platforms: ["meta", "youtube"],
          budget: 50,
        })));
        return;
      }
      if (scenario === "freelancer") {
        sendJson(200, completion(JSON.stringify({ content: "DeepSeek freelancer matching reply.", cards: [] })));
        return;
      }
      // default "valid"
      const planItems = Array.from({ length: 35 }, (_, i) => ({
        date: i === 1 ? "not-a-date" : "2027-02-10",
        time: i === 1 ? "99:xx" : "09:15",
        channel: i === 1 ? "myspace" : "tiktok",
        kind: i % 2 === 0 ? "ad" : "organic",
        title: `DS Plan item ${i + 1}`,
        caption: "Caption " + i,
      }));
      sendJson(200, completion(JSON.stringify({
        content: "Real DeepSeek HTTP copilot answer grounded in facts.",
        cards: [
          { kind: "metric", title: "Spend efficiency", body: "Test card body", meta: { ratio: 1.25, ok: true, nested: { x: 1 } } },
          { kind: "campaign", title: "Retargeting — Ritual Kit", body: "Campaign card from model" },
          { kind: "freelancer", title: "Untrusted Model Person", body: "untrusted", freelancerId: "00000000-0000-0000-0000-000000000999" },
        ],
        plan: planItems,
        creative: {
          title: "DeepSeek concept",
          caption: "DeepSeek caption",
          headline: "DeepSeek glow headline",
          platform: "tiktok",
          aspect_ratio: "9:16",
        },
      })));
    });
  });

  return new Promise((resolvePromise) => {
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      resolvePromise({ server, state, url: `http://127.0.0.1:${port}` });
    });
  });
}

async function runDeepSeekSuite() {
  const SECRET = "sk-test-deepseek-secret-key-9876543210";
  const httpSrv = await createDeepSeekHttpServer();
  let appInst = null;
  try {
    console.log("== DS 1. AI_PROVIDER=auto + DEEPSEEK_API_KEY -> DeepSeekMarketingAI over real HTTP ==");
    await reseed();
    appInst = await startAppInstance(
      { AI_PROVIDER: "auto", DEEPSEEK_API_KEY: SECRET, DEEPSEEK_BASE_URL: httpSrv.url, DEEPSEEK_MODEL: "deepseek-chat", DEEPSEEK_TIMEOUT: "2", AI_FALLBACK_TO_SANDBOX: "false" },
      "ds-main",
    );
    const BASE = appInst.base;
    const owner = await login(BASE, "owner@rawijli.com");
    const U_OWNER = owner.user.id;
    const W_LUMINA = "20000000-0000-4000-8000-000000000001";
    const C2 = "40000000-0000-4000-8000-000000000002";

    const st = await req(BASE, "GET", "/api/connections/status", { sess: owner });
    check("status ai=true when DEEPSEEK_API_KEY set", st.data.ai === true && st.data.aiDriver === "auto", st.data);
    check("status never contains API key", !st.text.includes(SECRET));

    httpSrv.state.scenario = "valid";
    httpSrv.state.requests.length = 0;
    const res = await req(BASE, "POST", "/api/copilot/ask", { sess: owner, body: { workspaceId: W_LUMINA, content: "Give me a summary and creative" } });
    expectStatus("DeepSeek valid response ask 200", res, 200);
    eq("provider is deepseek", res.data.provider, "deepseek");
    eq("botMsg content from DeepSeek HTTP JSON", res.data.botMsg.content, "Real DeepSeek HTTP copilot answer grounded in facts.");
    check("received exactly 1 HTTP request to /chat/completions", httpSrv.state.requests.length === 1, httpSrv.state.requests.length);
    const r0 = httpSrv.state.requests[0];
    eq("Authorization Bearer header sent server-to-server", r0.headers.authorization, `Bearer ${SECRET}`);
    eq("payload model/temperature/max_tokens/response_format exact", [r0.body.model, r0.body.temperature, r0.body.max_tokens, r0.body.response_format], ["deepseek-chat", 0.3, 1200, { type: "json_object" }]);
    check("system prompt is exact legacy copilot system prompt", r0.body.messages[0].role === "system" && r0.body.messages[0].content.startsWith("You are Rawijli, a senior performance-marketing copilot embedded in a client workspace.") && r0.body.messages[0].content.includes('"content":"short answer, max 120 words"') && r0.body.messages[0].content.includes("Only include plan when the user asks for a calendar/plan."), r0.body.messages[0].content.slice(0, 80));
    check("user prompt contains Workspace facts JSON + current request", r0.body.messages[1].content.includes("Workspace facts:\n{") && r0.body.messages[1].content.includes("Retargeting — Ritual Kit") && r0.body.messages[1].content.endsWith("User request:\nGive me a summary and creative"), r0.body.messages[1].content.slice(-80));

    const cards = res.data.botMsg.cards;
    check("model untrusted freelancer card stripped (no Untrusted Model Person)", !cards.some((c) => c.title === "Untrusted Model Person" || c.freelancerId === "00000000-0000-0000-0000-000000000999"), cards);
    check("no freelancer card appended when prompt has no freelancer keywords", !cards.some((c) => c.kind === "freelancer"), cards.map((c) => c.kind));
    const metricCard = cards.find((c) => c.title === "Spend efficiency");
    check("metric card meta values stringified (bool/int/object)", metricCard?.meta && Object.values(metricCard.meta).every((v) => typeof v === "string") && metricCard.meta.ratio === "1.25" && metricCard.meta.ok === "1" && metricCard.meta.nested === '{"x":1}', metricCard);
    const campCard = cards.find((c) => c.kind === "campaign");
    eq("campaign card resolved real campaignId from DB", campCard?.meta?.campaignId, C2);
    eq("campaign card got default href /app/ads?campaign=<id>", campCard?.href, `/app/ads?campaign=${C2}`);

    // Creative from DeepSeek text + ImageGenerator SVG
    const crId = res.data.creativeId;
    check("DeepSeek creative persisted & creativeId card appended", Boolean(crId) && cards.some((c) => c.creativeId === crId), cards);
    const crRow = (await sql`select title, platform, aspect_ratio, path, hue from creatives where id = ${crId}`)[0];
    trackUpload(crRow.path);
    const expHue = 250 + (crc32(Buffer.from("DeepSeek glow headline", "utf8")) % 90);
    eq("DeepSeek creative fields exact", [crRow.title, crRow.platform, crRow.aspect_ratio, crRow.hue], ["DeepSeek concept", "tiktok", "9:16", expHue]);
    const svgFetch = await fetch(`${BASE}${crRow.path}`);
    eq("DeepSeek creative SVG serves 200", svgFetch.status, 200);

    // Plan items capped at 30 and persisted as drafts
    const dsPlanRows = await sql`select date::text as date, time, channel, kind, title, status from calendar_items where workspace_id = ${W_LUMINA} and title like 'DS Plan item %'`;
    eq("30 DS plan items persisted (capped from 35)", dsPlanRows.length, 30);
    check("all DS plan items persisted as status draft", dsPlanRows.every((r) => r.status === "draft"));
    const item2 = dsPlanRows.find((r) => r.title === "DS Plan item 2");
    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    eq("invalid date/time/channel sanitized per legacy", [item2.date, item2.time, item2.channel], [tomorrow, "10:00", "instagram"]);

    // Credit + credit transaction provider deepseek + audit metadata + no key leakage
    eq("user credit charged +1", (await sql`select ai_credits_used from users where id = ${U_OWNER}`)[0].ai_credits_used, 1);
    const dsTx = await sql`select provider, metadata from ai_credit_transactions where reference_id = ${res.data.botMsg.id}`;
    eq("credit tx provider is deepseek", dsTx[0]?.provider, "deepseek");
    const auditMeta = await sql`select metadata from audit_logs where action = 'copilot.asked' and metadata->>'chatMessageId' = ${res.data.botMsg.id}`;
    eq("audit metadata provider deepseek & creditsUsed 1", [auditMeta[0]?.metadata?.provider, auditMeta[0]?.metadata?.creditsUsed], ["deepseek", 1]);
    check("API key never leaked into response or DB rows", !res.text.includes(SECRET) && !JSON.stringify(crRow).includes(SECRET) && !JSON.stringify(dsTx).includes(SECRET));

    // Freelancer card appended from real DB by DeepSeek appendFreelancerCard ('designer' -> graphic_design)
    httpSrv.state.scenario = "freelancer";
    httpSrv.state.requests.length = 0;
    const flAsk = await req(BASE, "POST", "/api/copilot/ask", { sess: owner, body: { workspaceId: W_LUMINA, content: "hire a designer" } });
    expectStatus("DeepSeek freelancer scenario 200", flAsk, 200);
    const flCards = flAsk.data.botMsg.cards.filter((c) => c.kind === "freelancer");
    check("DeepSeek appends real DB graphic_design freelancer card with rating meta", flCards.length === 1 && flCards[0].meta?.platform === "meta" && Boolean(flCards[0].freelancerId), flCards);

    // DeepSeek jobBrief via /api/marketplace/brief
    httpSrv.state.scenario = "jobbrief";
    httpSrv.state.requests.length = 0;
    const jb = await req(BASE, "POST", "/api/marketplace/brief", { sess: owner, body: { workspaceId: W_LUMINA } });
    expectStatus("DeepSeek jobBrief 200", jb, 200);
    eq("DeepSeek jobBrief sanitizes skills, platforms and min budget 100", jb.data, {
      title: "DeepSeek Buyer Sprint Brief",
      description: "Rebuild weakest Meta ad set inside approval queue.",
      skills: ["media_buying"],
      platforms: ["meta"],
      budget: 100,
    });
    eq("DeepSeek jobBrief exact system & user prompt instructions", [
      httpSrv.state.requests[0].body.messages[0].content,
      httpSrv.state.requests[0].body.messages[1].content.includes("Write a job brief to fix the weakest performing campaigns."),
    ], ["You write concise freelance job briefs for a marketing workspace. Return strict JSON only.", true]);

    // Fence stripping
    httpSrv.state.scenario = "fence";
    const fenceRes = await req(BASE, "POST", "/api/copilot/ask", { sess: owner, body: { workspaceId: W_LUMINA, content: "Summarize now" } });
    expectStatus("markdown fenced JSON accepted 200", fenceRes, 200);
    eq("fence content extracted", fenceRes.data.botMsg.content, "Fenced JSON parsed correctly");

    // HTTP 400 retry without response_format
    httpSrv.state.scenario = "retry400";
    httpSrv.state.requests.length = 0;
    const usedBeforeRetry = (await sql`select ai_credits_used from users where id = ${U_OWNER}`)[0].ai_credits_used;
    const retryRes = await req(BASE, "POST", "/api/copilot/ask", { sess: owner, body: { workspaceId: W_LUMINA, content: "Summarize retry" } });
    expectStatus("400 retry succeeds 200", retryRes, 200);
    eq("exactly 2 HTTP requests (initial + 1 retry)", httpSrv.state.requests.length, 2);
    check("first request had response_format, second omitted it", Boolean(httpSrv.state.requests[0].body.response_format) && !("response_format" in httpSrv.state.requests[1].body));
    eq("credits charged only +1 after retry", (await sql`select ai_credits_used from users where id = ${U_OWNER}`)[0].ai_credits_used, usedBeforeRetry + 1);

    console.log("== DS 2. Failures never silently fall back to Sandbox & never charge credits ==");
    // invalid JSON
    httpSrv.state.scenario = "badjson";
    const failChecks = async (label, runCall) => {
      const usedBefore = (await sql`select ai_credits_used from users where id = ${U_OWNER}`)[0].ai_credits_used;
      const chatsBefore = (await sql`select count(*)::int as c from chat_messages where user_id = ${U_OWNER}`)[0].c;
      const txBefore = (await sql`select count(*)::int as c from ai_credit_transactions where user_id = ${U_OWNER}`)[0].c;
      const auditBefore = (await sql`select count(*)::int as c from audit_logs where action = 'copilot.asked'`)[0].c;
      const r = await runCall();
      check(`${label} status 502`, r.status === 502, { status: r.status, text: r.text });
      check(`${label} message is safe generic provider failure`, typeof r.body?.message === "string" && !r.body.message.includes("Across active campaigns") && !r.body.message.includes("Sandbox") && !r.text.includes(SECRET), r.body);
      eq(`${label} zero credit charged`, (await sql`select ai_credits_used from users where id = ${U_OWNER}`)[0].ai_credits_used, usedBefore);
      eq(`${label} zero chat rows persisted`, (await sql`select count(*)::int as c from chat_messages where user_id = ${U_OWNER}`)[0].c, chatsBefore);
      eq(`${label} zero credit tx rows persisted`, (await sql`select count(*)::int as c from ai_credit_transactions where user_id = ${U_OWNER}`)[0].c, txBefore);
      eq(`${label} zero success audit rows persisted`, (await sql`select count(*)::int as c from audit_logs where action = 'copilot.asked'`)[0].c, auditBefore);
    };
    await failChecks("invalid JSON", () => req(BASE, "POST", "/api/copilot/ask", { sess: owner, body: { workspaceId: W_LUMINA, content: "Trigger bad json" } }));
    const jbBad = await req(BASE, "POST", "/api/marketplace/brief", { sess: owner, body: { workspaceId: W_LUMINA } });
    expectStatus("jobBrief invalid JSON returns 502 (no fake brief)", jbBad, 502);

    httpSrv.state.scenario = "http500";
    const s500 = await req(BASE, "POST", "/api/copilot/ask", { sess: owner, body: { workspaceId: W_LUMINA, content: "Trigger 500" } });
    expectStatus("HTTP 500 from provider -> 502", s500, 502);
    check("HTTP 500 safe message contains HTTP 500", s500.body?.message?.includes("HTTP 500"), s500.body);

    // Timeout (DEEPSEEK_TIMEOUT=2s, HTTP server delays 5s)
    httpSrv.state.scenario = "timeout";
    const usedBeforeTimeout = (await sql`select ai_credits_used from users where id = ${U_OWNER}`)[0].ai_credits_used;
    const t0 = Date.now();
    const tRes = await req(BASE, "POST", "/api/copilot/ask", { sess: owner, body: { workspaceId: W_LUMINA, content: "Trigger timeout" } });
    const elapsed = Date.now() - t0;
    expectStatus("timeout returns 504", tRes, 504);
    eq("timeout code AI_TIMEOUT", tRes.body.code, "AI_TIMEOUT");
    check("timeout enforced near 2s (elapsed ms recorded)", elapsed >= 1500 && elapsed < 4200, { elapsed });
    eq("timeout charges zero credits", (await sql`select ai_credits_used from users where id = ${U_OWNER}`)[0].ai_credits_used, usedBeforeTimeout);
    check("timeout response contains no late/sandbox text", !tRes.text.includes("TOO LATE") && !tRes.text.includes("Across active campaigns"), tRes.text);

    // Credit limit pre-check: 0 HTTP calls to DeepSeek when out of credits
    httpSrv.state.scenario = "valid";
    await sql`update users set ai_credits_limit = ai_credits_used where id = ${U_OWNER}`;
    httpSrv.state.requests.length = 0;
    const limRes = await req(BASE, "POST", "/api/copilot/ask", { sess: owner, body: { workspaceId: W_LUMINA, content: "Should not call provider" } });
    expectStatus("DeepSeek mode credit limit 429", limRes, 429);
    eq("0 HTTP calls made to DeepSeek when credits exhausted", httpSrv.state.requests.length, 0);

    appInst.stop();
    appInst = null;
    await new Promise((r) => setTimeout(r, 800));

    console.log("== DS 3. Driver matrix: AI_PROVIDER=sandbox with key present never calls DeepSeek ==");
    await reseed();
    httpSrv.state.requests.length = 0;
    appInst = await startAppInstance(
      { AI_PROVIDER: "sandbox", DEEPSEEK_API_KEY: SECRET, DEEPSEEK_BASE_URL: httpSrv.url, DEEPSEEK_TIMEOUT: "2" },
      "sb-explicit",
    );
    const owner2 = await login(appInst.base, "owner@rawijli.com");
    const sbOverride = await req(appInst.base, "POST", "/api/copilot/ask", { sess: owner2, body: { workspaceId: W_LUMINA, content: "Give me a summary" } });
    expectStatus("AI_PROVIDER=sandbox ask 200", sbOverride, 200);
    eq("provider sandbox even with DEEPSEEK_API_KEY set", sbOverride.data.provider, "sandbox");
    eq("0 HTTP calls to DeepSeek base URL in sandbox mode", httpSrv.state.requests.length, 0);
    const stSb = await req(appInst.base, "GET", "/api/connections/status", { sess: owner2 });
    eq("status ai=true (key filled) & aiDriver=sandbox (raw AI_PROVIDER) per legacy", [stSb.data.ai, stSb.data.aiDriver], [true, "sandbox"]);
    appInst.stop();
    appInst = null;
    await new Promise((r) => setTimeout(r, 800));

    console.log("== DS 4. Driver matrix: AI_PROVIDER=deepseek without key -> explicit error, never silent fake ==");
    await reseed();
    httpSrv.state.requests.length = 0;
    appInst = await startAppInstance(
      { AI_PROVIDER: "deepseek", DEEPSEEK_API_KEY: null, DEEPSEEK_BASE_URL: httpSrv.url, AI_FALLBACK_TO_SANDBOX: "false" },
      "ds-nokey",
    );
    const owner3 = await login(appInst.base, "owner@rawijli.com");
    const ncRes = await req(appInst.base, "POST", "/api/copilot/ask", { sess: owner3, body: { workspaceId: W_LUMINA, content: "Give me a summary" } });
    expectStatus("missing key explicit deepseek returns 503", ncRes, 503);
    eq("code AI_NOT_CONFIGURED", ncRes.body.code, "AI_NOT_CONFIGURED");
    check("no sandbox content returned on missing key", !ncRes.text.includes("Across active campaigns"), ncRes.text);
    eq("missing key charges 0 credits", (await sql`select ai_credits_used from users where id = ${owner3.user.id}`)[0].ai_credits_used, 0);
    eq("missing key makes 0 outbound HTTP calls", httpSrv.state.requests.length, 0);
    const ncBrief = await req(appInst.base, "POST", "/api/marketplace/brief", { sess: owner3, body: { workspaceId: W_LUMINA } });
    expectStatus("jobBrief with missing key returns 503 (not fake sandbox brief)", ncBrief, 503);
    appInst.stop();
    appInst = null;
    await new Promise((r) => setTimeout(r, 800));

    console.log("== DS 5. Explicit opt-in AI_FALLBACK_TO_SANDBOX=true -> fallback is logged & labeled, never silent ==");
    await reseed();
    appInst = await startAppInstance(
      { AI_PROVIDER: "deepseek", DEEPSEEK_API_KEY: null, DEEPSEEK_BASE_URL: httpSrv.url, AI_FALLBACK_TO_SANDBOX: "true" },
      "ds-explicit-fb",
    );
    const owner4 = await login(appInst.base, "owner@rawijli.com");
    const fbRes = await req(appInst.base, "POST", "/api/copilot/ask", { sess: owner4, body: { workspaceId: W_LUMINA, content: "Give me a summary" } });
    expectStatus("explicit opt-in fallback returns 200", fbRes, 200);
    eq("response explicitly reports provider sandbox", fbRes.data.provider, "sandbox");
    const fbTx = await sql`select metadata from ai_credit_transactions where reference_id = ${fbRes.data.botMsg.id}`;
    eq("credit ledger metadata records fallbackUsed & fallbackFrom", [fbTx[0].metadata.fallbackUsed, fbTx[0].metadata.fallbackFrom], [true, "deepseek"]);
    await new Promise((r) => setTimeout(r, 500));
    const logContent = readFileSync(appInst.logPath, "utf8");
    check("server log explicitly records fallback warning", logContent.includes("AI_FALLBACK_TO_SANDBOX"), logContent.slice(-400));
    appInst.stop();
    appInst = null;
  } finally {
    if (appInst) appInst.stop();
    httpSrv.server.close();
  }
}

try {
  if (SUITE === "deepseek") {
    await runDeepSeekSuite();
  } else {
    await runSandboxSuite();
  }
} catch (err) {
  console.error("UNEXPECTED ERROR:", err);
  failures.push("unexpected:" + (err?.message || String(err)));
} finally {
  cleanupUploads();
  await sql.end({ timeout: 5 });
}

console.log(`\n===== AI SMOKE (${SUITE}) RESULT =====`);
console.log("passed:", passed, "failed:", failures.length);
if (failures.length > 0) {
  console.error("failed checks:", failures);
  process.exit(1);
}
console.log("AI_SMOKE_PASS");
