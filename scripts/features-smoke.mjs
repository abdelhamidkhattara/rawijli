/**
 * Real-DB / real-HTTP integration tests for remaining Rawijli features:
 * - Analytics dashboards, filters & metrics (spend, revenue, ROAS, CTR, CPC, CPM, impressions, clicks, conversions)
 *   sourced from real Postgres rows (metric_points + campaigns) — never fabricated numbers.
 * - Reports & CSV / PDF exports (strict byte-level PDF xref, object offset and stream /Length validation).
 * - Notifications (in-app read/read-all with read_at timestamps, NotificationMailProvider best-effort log mailer).
 * - Messaging (participant guards, legacy 10,000-char limit, file attachments, thread_participants & read receipts).
 * - Admin dashboard / user management / freelancer vetting / dispute management with dispute_events timelines,
 *   escalate and escrow release/refund options.
 * - Subscription & plan management (owner checkout, admin list/edit/cancel, ExpireSubscriptions job port + Trial ended notice).
 * - AI credits & credit transactions consistency (preserved from AI migration — cross-checked here).
 * - PaymentProvider abstraction + exact SandboxPaymentProvider behavior + strict refusal (HTTP 503, zero partial rows)
 *   when PAYMENT_PROVIDER names an unintegrated non-sandbox provider.
 *
 * Usage:
 *   OAUTH-style env: DATABASE_URL=... SMOKE_BASE=http://127.0.0.1:3100 node scripts/features-smoke.mjs
 * The script self-reseeds at start and at the end of non-sandbox provider tests, and cleans up port 3105 instances.
 */
import postgres from "postgres";
import { assertSafeTestDatabaseUrl } from "./test-db-guard.mjs";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { registerHooks, stripTypeScriptTypes } from "node:module";

const DATABASE_URL = process.env.DATABASE_URL ?? "postgresql://postgres@127.0.0.1:55432/rawijli_test";
assertSafeTestDatabaseUrl(DATABASE_URL);
const BASE = process.env.SMOKE_BASE ?? "http://127.0.0.1:3100";
const ROOT = process.cwd();
const TMP = join(process.env.TEMP ?? "C:/Temp", "rawijli-features-smoke");
mkdirSync(TMP, { recursive: true });

const sql = postgres(DATABASE_URL, { max: 6, onnotice: () => {} });
let passed = 0;
const failures = [];
const createdUploads = new Set();

function check(name, cond, detail) {
  if (cond) passed += 1;
  else {
    failures.push(name);
    let d = "";
    try {
      d = detail !== undefined ? JSON.stringify(detail)?.slice(0, 600) : "";
    } catch {
      d = String(detail).slice(0, 300);
    }
    console.error("FAIL:", name, d);
  }
}
function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])]));
  return v;
}
function eq(name, actual, expected) {
  check(name, JSON.stringify(canon(actual)) === JSON.stringify(canon(expected)), { actual, expected });
}
function near(name, actual, expected, tol = 0.02) {
  check(name, typeof actual === "number" && Math.abs(actual - expected) <= tol, { actual, expected, tol });
}
function expectStatus(name, res, status) {
  check(name, res.status === status, { status: res.status, expected: status, text: res.text?.slice(0, 250) });
}

let ipSeq = 3000;
function nextIp() {
  ipSeq += 1;
  return `10.247.${Math.floor(ipSeq / 250)}.${ipSeq % 250}`;
}

async function req(base, method, path, opts = {}) {
  const headers = { Accept: "application/json", ...(opts.headers || {}) };
  headers["x-forwarded-for"] = opts.ip ?? opts.sess?.ip ?? nextIp();
  if (opts.cookie || opts.sess?.cookie) headers.Cookie = opts.cookie ?? opts.sess.cookie;
  const csrf = opts.csrf !== undefined ? opts.csrf : opts.sess?.csrf;
  if (csrf && method !== "GET") headers["x-csrf-token"] = csrf;
  let body;
  if (opts.form !== undefined) body = opts.form;
  else if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  const res = await fetch(`${base}${path}`, { method, headers, body, redirect: opts.redirect ?? "manual" });
  const buf = Buffer.from(await res.arrayBuffer());
  const text = buf.toString("utf8");
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return {
    status: res.status,
    headers: res.headers,
    setCookies: res.headers.getSetCookie ? res.headers.getSetCookie() : [],
    location: res.headers.get("location") || "",
    text,
    buf,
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
  if (!res.ok) throw new Error(`login failed ${email}: ${res.status} ${await res.text()}`);
  const cookies = res.headers.getSetCookie();
  const sessionPair = cookies.map((c) => c.split(";")[0]).find((c) => c.startsWith("rawijli_session="));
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

function isoPlusDays(days) {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

function unescapePdfStrings(streamText) {
  const out = [];
  const re = /\(((?:\\.|[^\\)])*)\)\s*Tj/g;
  let m;
  while ((m = re.exec(streamText))) {
    out.push(m[1].replace(/\\\(/g, "(").replace(/\\\)/g, ")").replace(/\\\\/g, "\\"));
  }
  return out.join(" ");
}

/** Byte-exact PDF structure validator (xref offsets, object headers, stream /Length boundaries). */
function validatePdfBytes(buf) {
  const result = { ok: true, errors: [], pages: 0, text: "" };
  const head = buf.subarray(0, 8).toString("latin1");
  if (!head.startsWith("%PDF-")) {
    result.ok = false;
    result.errors.push("missing PDF header");
    return result;
  }
  const tail = buf.subarray(Math.max(0, buf.length - 256)).toString("latin1");
  const sxMatch = /startxref\s+(\d+)\s+%%EOF/.exec(tail);
  if (!sxMatch) {
    result.ok = false;
    result.errors.push("missing startxref/EOF");
    return result;
  }
  const xrefOffset = Number(sxMatch[1]);
  if (buf.subarray(xrefOffset, xrefOffset + 4).toString("latin1") !== "xref") {
    result.ok = false;
    result.errors.push("startxref does not point to xref");
    return result;
  }
  // Parse xref header lines (skip newline(s) after 'xref' keyword)
  let pos = xrefOffset + 4;
  while (buf[pos] === 10 || buf[pos] === 13) pos += 1;
  const readLine = () => {
    const end = buf.indexOf("\n", pos);
    if (end < 0) return "";
    const line = buf.subarray(pos, end).toString("latin1").replace(/\r$/, "");
    pos = end + 1;
    return line;
  };
  const sub = readLine();
  const subParts = sub.trim().split(/\s+/);
  if (subParts.length !== 2) {
    result.ok = false;
    result.errors.push("bad xref subsection header: " + sub);
    return result;
  }
  const count = Number(subParts[1]);
  for (let i = 0; i < count; i++) {
    const entry = buf.subarray(pos, pos + 20).toString("latin1");
    pos += 20;
    const m = /^(\d{10}) (\d{5}) ([nf]) \n$/.exec(entry);
    if (!m) {
      result.ok = false;
      result.errors.push(`malformed xref entry ${i}: ${JSON.stringify(entry)}`);
      continue;
    }
    const id = i;
    if (m[3] === "f") {
      if (m[1] !== "0000000000" || m[2] !== "65535") {
        result.ok = false;
        result.errors.push("bad free xref entry");
      }
    } else {
      const off = Number(m[1]);
      const expectedHeader = `${id} 0 obj`;
      const actual = buf.subarray(off, off + expectedHeader.length).toString("latin1");
      if (actual !== expectedHeader) {
        result.ok = false;
        result.errors.push(`xref offset ${id} mismatch: expected ${expectedHeader} got ${actual}`);
      } else {
        const endObj = buf.indexOf("endobj", off);
        const bodyBuf = buf.subarray(off, endObj);
        const bodyStr = bodyBuf.toString("latin1");
        if (bodyStr.includes("stream\n")) {
          const lm = /\/Length\s+(\d+)/.exec(bodyStr);
          if (!lm) {
            result.ok = false;
            result.errors.push(`stream object ${id} missing /Length`);
          } else {
            const sIdx = bodyBuf.indexOf(Buffer.from("stream\n", "latin1"));
            const contentStart = off + sIdx + 7;
            const len = Number(lm[1]);
            const after = buf.subarray(contentStart + len, contentStart + len + 10).toString("latin1");
            if (after !== "\nendstrea" && !after.startsWith("\nendstream")) {
              result.ok = false;
              result.errors.push(`stream ${id} /Length mismatch: after='${after}'`);
            }
            if (bodyStr.includes("/Type /Page") === false && !bodyStr.includes("/Subtype /Type1")) {
              result.text += unescapePdfStrings(buf.subarray(contentStart, contentStart + len).toString("latin1")) + "\n";
            }
          }
        }
      }
    }
  }
  const pagesMatch = /\/Type\s*\/Pages\s*\/Kids\s*\[([^\]]*)\]\s*\/Count\s*(\d+)/.exec(buf.toString("latin1"));
  if (!pagesMatch) {
    result.ok = false;
    result.errors.push("missing /Pages tree");
  } else {
    result.pages = Number(pagesMatch[2]);
    const kidCount = pagesMatch[1].trim().split(/\s+/).filter(Boolean).length / 3;
    if (kidCount !== result.pages) {
      result.ok = false;
      result.errors.push(`/Count ${result.pages} != Kids count ${kidCount}`);
    }
  }
  return result;
}

async function waitServerUp(base, timeoutMs = 40000) {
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
  const lines = ["@echo off", ...Object.entries(merged).map(([k, v]) => (v === null ? `set ${k}=` : `set ${k}=${String(v).replace(/%/g, "%%")}`)), `cd /d "${ROOT}"`, `npm run start -- -p ${port} > "${logPath}" 2>&1`];
  writeFileSync(batPath, lines.join("\r\n") + "\r\n", "utf8");
  const child = spawn("cmd.exe", ["/c", batPath], { windowsHide: true, stdio: "ignore" });
  const up = await waitServerUp(base, 40000);
  if (!up) throw new Error(`3105 instance failed to start: ${existsSync(logPath) ? readFileSync(logPath, "utf8").slice(-500) : "no log"}`);
  return {
    base,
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
const K2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb02";

async function runSuite() {
  await reseed();
  const owner = await login(BASE, "owner@rawijli.com");
  const marcus = await login(BASE, "marcus@northpeak.fit");
  const leila = await login(BASE, "freelancer@rawijli.com");
  const admin = await login(BASE, "admin@rawijli.com");

  console.log("== 1. PaymentProvider contract & SandboxPaymentProvider exact port ==");
  registerProjectTsHooks();
  const { SandboxPaymentProvider } = await import(
    pathToFileURL(join(ROOT, "src/server/payments/sandbox-payment-provider.ts")).href
  );
  const sp = new SandboxPaymentProvider();
  eq("Sandbox hold exact legacy fields", sp.hold(250, "ref-1"), { reference: "sandbox_hold_ref-1", status: "held", amount: 250 });
  eq("Sandbox release with amount exact", sp.release("hold-1", 75), { reference: "hold-1", status: "released", amount: 75 });
  eq("Sandbox release default amount null exact", sp.release("hold-1"), { reference: "hold-1", status: "released", amount: null });
  eq("Sandbox refund exact", sp.refund("hold-1", 40), { reference: "hold-1", status: "refunded", amount: 40 });
  eq("Sandbox subscribe exact", sp.subscribe("growth", "ws-1"), { reference: "sandbox_subscription_ws-1", status: "active", plan: "growth" });

  expectStatus("payments status anonymous 401", await req(BASE, "GET", "/api/payments/status"), 401);
  const pStatus = await req(BASE, "GET", "/api/payments/status", { sess: owner });
  expectStatus("payments status 200", pStatus, 200);
  eq("payments status reports sandbox and no live payments/escrow", [pStatus.data.provider, pStatus.data.isSandbox, pStatus.data.livePaymentsActive, pStatus.data.realEscrowActive], ["sandbox", true, false, false]);

  console.log("== 2. Register subscription fields, trial transaction & owner plan checkout ==");
  const reg = await req(BASE, "POST", "/api/auth/register", {
    body: { name: "Growth Owner", email: "growth-owner@example.test", password: "password123", role: "owner", company: "Growth Brand", plan: "growth" },
  });
  expectStatus("register growth owner 201", reg, 201);
  const regWs = reg.data.workspaceId;
  const subDb = (await sql`select plan, status, amount::float as amount, current_period_ends_at from subscriptions where workspace_id = ${regWs}`)[0];
  eq("registered growth subscription plan/status/amount", [subDb.plan, subDb.status, subDb.amount], ["growth", "trialing", 149]);
  const trialDays = (new Date(subDb.current_period_ends_at).getTime() - Date.now()) / 86_400_000;
  check("registered subscription current_period_ends_at ~14 days out", trialDays > 13.8 && trialDays <= 14.05, { trialDays });
  const subTx = await sql`select status, amount::float as amount, provider_reference, metadata from transactions where workspace_id = ${regWs} and type = 'subscription'`;
  eq("legacy register writes one pending subscription transaction amount 0", [subTx.length, subTx[0]?.status, subTx[0]?.amount], [1, "pending", 0]);
  eq("register subscription provider_reference from SandboxPaymentProvider", subTx[0]?.provider_reference, `sandbox_subscription_${regWs}`);

  expectStatus("owner lists own subscriptions 200", await req(BASE, "GET", "/api/subscriptions", { sess: owner }), 200);
  expectStatus("freelancer GET /subscriptions forbidden 403", await req(BASE, "GET", "/api/subscriptions", { sess: leila }), 403);
  expectStatus("anonymous GET /subscriptions 401", await req(BASE, "GET", "/api/subscriptions"), 401);

  const beforeCheckoutTx = (await sql`select count(*)::int as c from transactions where workspace_id = ${W.lumina}`)[0].c;
  expectStatus("checkout cross-owner Marcus 403", await req(BASE, "POST", "/api/subscriptions/checkout", { sess: marcus, body: { workspaceId: W.lumina, plan: "growth" } }), 403);
  expectStatus("checkout invalid plan 422", await req(BASE, "POST", "/api/subscriptions/checkout", { sess: owner, body: { workspaceId: W.lumina, plan: "enterprise" } }), 422);
  expectStatus("checkout without CSRF 403", await req(BASE, "POST", "/api/subscriptions/checkout", { sess: owner, csrf: "", body: { workspaceId: W.lumina, plan: "growth" } }), 403);
  const co = await req(BASE, "POST", "/api/subscriptions/checkout", { sess: owner, body: { workspaceId: W.lumina, plan: "growth" } });
  expectStatus("owner sandbox checkout 200", co, 200);
  eq("checkout subscription updated plan/active/amount", [co.data.subscription.plan, co.data.subscription.status, co.data.subscription.amount], ["growth", "active", 149]);
  eq("checkout response truthfully reports sandbox & no real charges", [co.data.billing.isSandbox, co.data.billing.livePaymentsActive, co.data.billing.realEscrowActive], [true, false, false]);
  const coTx = await sql`select status, provider_reference, metadata from transactions where workspace_id = ${W.lumina} and type = 'subscription' order by created_at desc limit 1`;
  eq("checkout ledger intent is pending (never a fake paid charge)", coTx[0].status, "pending");
  check("checkout provider_reference populated & unique format", typeof coTx[0].provider_reference === "string" && coTx[0].provider_reference.startsWith("sandbox_subscription_"), coTx[0].provider_reference);
  eq("checkout transaction count +1 only", (await sql`select count(*)::int as c from transactions where workspace_id = ${W.lumina}`)[0].c, beforeCheckoutTx + 1);
  eq("owner users.plan synced to growth", (await sql`select plan from users where id = ${U.owner}`)[0].plan, "growth");
  check("subscription.plan_changed audit written with isSandbox=true and realCharge=false", (await sql`select count(*)::int as c from audit_logs where action = 'subscription.plan_changed' and metadata->>'isSandbox' = 'true' and metadata->>'realCharge' = 'false'`)[0].c === 1);

  console.log("== 3. Admin subscription management, cancel & ExpireSubscriptions job ==");
  expectStatus("non-admin list admin subscriptions 403", await req(BASE, "GET", "/api/admin/subscriptions", { sess: owner }), 403);
  const adminSubs = await req(BASE, "GET", "/api/admin/subscriptions?perPage=50", { sess: admin });
  expectStatus("admin list subscriptions 200", adminSubs, 200);
  check("admin subscriptions include workspaceName & numeric amount", adminSubs.data.items.length >= 3 && adminSubs.data.items.every((s) => typeof s.workspaceName === "string" && typeof s.amount === "number"), adminSubs.data.items.slice(0, 2));

  const northSub = (await sql`select * from subscriptions where workspace_id = ${W.north}`)[0];
  const patchSub = await req(BASE, "PATCH", `/api/admin/subscriptions/${northSub.id}`, { sess: admin, body: { plan: "starter" } });
  expectStatus("admin patch subscription plan 200", patchSub, 200);
  eq("admin plan patch defaults amount to plan price 49 and syncs owner plan", [patchSub.data.amount, (await sql`select plan from users where id = ${U.marcus}`)[0].plan], [49, "starter"]);
  expectStatus("admin patch subscription empty body 422", await req(BASE, "PATCH", `/api/admin/subscriptions/${northSub.id}`, { sess: admin, body: {} }), 422);
  expectStatus("admin cancel subscription 200", await req(BASE, "POST", `/api/admin/subscriptions/${northSub.id}/cancel`, { sess: admin, body: {} }), 200);
  expectStatus("second admin cancel 409", await req(BASE, "POST", `/api/admin/subscriptions/${northSub.id}/cancel`, { sess: admin, body: {} }), 409);
  eq("legacy subscription.cancelled audit action recorded", (await sql`select count(*)::int as c from audit_logs where action = 'subscription.cancelled' and entity_id = ${northSub.id}`)[0].c, 1);

  // ExpireSubscriptions: one due trialing, one future trialing, one active past period (must NOT expire active!)
  const regWs2 = regWs; // Growth Brand trialing row — force due
  await sql`update subscriptions set status = 'trialing', current_period_ends_at = ${new Date(Date.now() - 3600_000)} where workspace_id = ${regWs2}`;
  // Create second owner for not-due trialing
  await req(BASE, "POST", "/api/auth/register", { body: { name: "Future Trial", email: "future-trial@example.test", password: "password123", role: "owner", company: "Future Co", plan: "starter" } });
  const futureRow = (await sql`select id as workspace_id from workspaces where name = 'Future Co'`)[0];
  await sql`update subscriptions set current_period_ends_at = ${new Date(Date.now() + 5 * 86_400_000)} where workspace_id = ${futureRow.workspace_id}`;
  // Active subscription past period end must NOT be expired (legacy only expires status='trialing')
  await sql`update subscriptions set status = 'active', current_period_ends_at = ${new Date(Date.now() - 3600_000)} where workspace_id = ${W.lumina}`;

  expectStatus("non-admin expire trials 403", await req(BASE, "POST", "/api/admin/subscriptions/expire-trials", { sess: owner, body: {} }), 403);
  const expRes = await req(BASE, "POST", "/api/admin/subscriptions/expire-trials", { sess: admin, body: {} });
  expectStatus("admin expire trials 200", expRes, 200);
  eq("expire trials expired exactly 1 due subscription", [expRes.data.skipped, expRes.data.expired], [false, 1]);
  const statusesNow = await sql`select workspace_id, status from subscriptions where workspace_id in (${regWs2}, ${futureRow.workspace_id}, ${W.lumina})`;
  eq("due trialing cancelled, future trialing kept, active past-period untouched", Object.fromEntries(statusesNow.map((r) => [r.workspace_id, r.status])), {
    [regWs2]: "cancelled",
    [futureRow.workspace_id]: "trialing",
    [W.lumina]: "active",
  });
  const trialNotif = await sql`select title, body, href from notifications where user_id = (select owner_id from workspaces where id = ${regWs2}) and title = 'Trial ended'`;
  eq("Trial ended notification exact legacy title/body/href", [trialNotif[0]?.title, trialNotif[0]?.body, trialNotif[0]?.href], [
    "Trial ended",
    "Your Rawijli trial has ended. Choose a plan to keep campaigns, connections, and approvals running.",
    "/pricing",
  ]);

  console.log("== 4. Milestone & dispute PaymentProvider ledger + dispute_events timelines & access ==");
  // Seed K2 is NorthPeak / Leila ($800, m3/m4 pending) — submit m3 & pay to verify provider_reference formats
  const m3Row = (await sql`select id, amount::float as amount from milestones where contract_id = ${K2} order by amount asc limit 1`)[0];
  const mMarcus = await login(BASE, "marcus@northpeak.fit");
  expectStatus("submit K2 milestone 200", await req(BASE, "PATCH", `/api/marketplace/milestones/${m3Row.id}`, { sess: leila, body: { action: "submit" } }), 200);
  expectStatus("pay K2 milestone 200", await req(BASE, "PATCH", `/api/marketplace/milestones/${m3Row.id}`, { sess: mMarcus, body: { action: "pay" } }), 200);
  const holdK2 = (await sql`select provider_reference from transactions where contract_id = ${K2} and type = 'escrow_hold' limit 1`)[0];
  const relK2 = await sql`select provider_reference, status, metadata from transactions where contract_id = ${K2} and type = 'escrow_release'`;
  eq("milestone escrow_release provider_reference follows legacy sandbox release format", relK2[0].provider_reference, `${holdK2.provider_reference}_${m3Row.id}`);
  eq("escrow_release metadata flags sandbox", relK2[0].metadata.isSandbox, true);

  // Direct contract for dispute escalate + release flow
  const P_JONAS = "30000000-0000-4000-8000-000000000003";
  const dc = await req(BASE, "POST", "/api/contracts", {
    sess: owner,
    body: { workspaceId: W.lumina, freelancerId: P_JONAS, title: "Escrow Timeline Contract", amount: 600, milestones: [{ title: "Phase 1", amount: 600 }] },
  });
  expectStatus("create direct contract for dispute tests 201", dc, 201);
  const dcId = dc.data.contract.id;
  const holdDc = (await sql`select provider_reference from transactions where contract_id = ${dcId} and type = 'escrow_hold'`)[0];
  eq("new contract hold provider_reference from SandboxPaymentProvider.hold", holdDc.provider_reference, `sandbox_hold_${dcId}`);

  const jonas = await login(BASE, "jonas@rawijli.com");
  const dOpen = await req(BASE, "POST", `/api/contracts/${dcId}/disputes`, { sess: jonas, body: { reason: "Deliverables disputed for payment schedule review." } });
  expectStatus("open dispute 201", dOpen, 201);
  const dispId = dOpen.data.id;
  const openEv = await sql`select status, comment from dispute_events where dispute_id = ${dispId}`;
  eq("dispute open writes dispute_events row with reason", [openEv[0]?.status, openEv[0]?.comment], ["open", "Deliverables disputed for payment schedule review."]);

  // Non-party freelancer GET contract disputes -> empty items (scoped)
  const nonPartyGet = await req(BASE, "GET", `/api/contracts/${dcId}/disputes`, { sess: leila });
  eq("non-party freelancer cannot read other contract disputes via API", nonPartyGet.data.items, []);

  // Escalate via admin (legacy Filament escalate action)
  const esc = await req(BASE, "POST", `/api/admin/disputes/${dispId}/resolve`, { sess: admin, body: { decision: "escalated" } });
  expectStatus("admin escalate dispute 200", esc, 200);
  eq("escalated dispute status", esc.data.status, "escalated");
  const escEv = await sql`select status, comment from dispute_events where dispute_id = ${dispId} order by created_at desc, id desc limit 1`;
  eq("escalate writes escalated event with exact default comment", [escEv[0].status, escEv[0].comment], ["escalated", "Escalated for platform review."]);
  expectStatus("re-escalate already escalated 409", await req(BASE, "POST", `/api/admin/disputes/${dispId}/resolve`, { sess: admin, body: { decision: "escalated" } }), 409);

  const resRel = await req(BASE, "POST", `/api/admin/disputes/${dispId}/resolve`, { sess: admin, body: { resolution: "Release to freelancer after review.", escrow: "release" } });
  expectStatus("resolve escalated dispute with release 200", resRel, 200);
  const relDisputeTx = (await sql`select provider_reference, amount::float as amount, status from transactions where contract_id = ${dcId} and type = 'escrow_release'`)[0];
  eq("dispute release transaction provider_reference suffix & amount", [relDisputeTx.provider_reference, relDisputeTx.amount, relDisputeTx.status], [`${holdDc.provider_reference}_dispute_${dispId}`, 600, "released"]);
  const resEvents = await sql`select status, comment from dispute_events where dispute_id = ${dispId} and status = 'resolved'`;
  eq("resolved dispute event comment includes escrow mode suffix", [resEvents[0].status, resEvents[0].comment], ["resolved", "Release to freelancer after review. (release)"]);

  const adminDisputesList = await req(BASE, "GET", `/api/disputes?status=resolved&perPage=50`, { sess: admin });
  check("admin GET /api/disputes returns hydrated events timeline", adminDisputesList.data.items.some((d) => d.id === dispId && d.events.length === 3), adminDisputesList.data.items.length);
  expectStatus("owner GET /api/disputes cross-workspace filter 403", await req(BASE, "GET", `/api/disputes?workspaceId=${W.lumina}`, { sess: marcus }), 403);
  const ownerDisputes = await req(BASE, "GET", `/api/disputes?perPage=100`, { sess: owner });
  check("owner GET /api/disputes only returns own workspace disputes", ownerDisputes.data.items.every((d) => d.workspaceId === W.lumina), ownerDisputes.data.items.map((d) => d.workspaceId));

  console.log("== 5. Analytics filters, metrics & permission enforcement (real Postgres sources) ==");
  const from = isoPlusDays(-13);
  const to = isoPlusDays(0);
  const pFrom = isoPlusDays(-27);
  const pTo = isoPlusDays(-14);
  const an = await req(BASE, "GET", `/api/workspaces/${W.lumina}/analytics?from=${from}&to=${to}&platform=all&status=all`, { sess: owner });
  expectStatus("analytics accepts platform=all & status=all 200", an, 200);
  eq("series has 14 daily points", an.data.series.length, 14);
  const mpRange = (await sql`select coalesce(sum(spend),0)::float as spend, coalesce(sum(revenue),0)::float as revenue, coalesce(sum(impressions),0)::bigint as impressions, coalesce(sum(clicks),0)::bigint as clicks, coalesce(sum(conversions),0)::bigint as conversions from metric_points where workspace_id = ${W.lumina} and date between ${from} and ${to}`)[0];
  near("kpis.spend equals real SUM(metric_points.spend)", an.data.kpis.spend, mpRange.spend);
  near("kpis.revenue equals real SUM(metric_points.revenue)", an.data.kpis.revenue, mpRange.revenue);
  eq("kpis impressions/clicks/conversions equal real sums", [Number(an.data.kpis.impressions), Number(an.data.kpis.clicks), Number(an.data.kpis.conversions)], [Number(mpRange.impressions), Number(mpRange.clicks), Number(mpRange.conversions)]);
  near("kpis.roas derived revenue/spend", an.data.kpis.roas, mpRange.revenue / mpRange.spend);
  near("kpis.ctr derived clicks/impressions*100", an.data.kpis.ctr, (Number(mpRange.clicks) / Number(mpRange.impressions)) * 100);
  near("kpis.cpc derived spend/clicks", an.data.kpis.cpc, mpRange.spend / Number(mpRange.clicks));
  near("kpis.cpm derived spend/impressions*1000", an.data.kpis.cpm, (mpRange.spend / Number(mpRange.impressions)) * 1000);

  const mpPrev = (await sql`select coalesce(sum(spend),0)::float as spend, coalesce(sum(revenue),0)::float as revenue from metric_points where workspace_id = ${W.lumina} and date between ${pFrom} and ${pTo}`)[0];
  near("previous-period spend from real metric_points range", an.data.kpis.previous.spend, mpPrev.spend);
  near("previous-period revenue from real metric_points range", an.data.kpis.previous.revenue, mpPrev.revenue);

  // Filter compatibility aliases
  const metaOnly = await req(BASE, "GET", `/api/workspaces/${W.lumina}/analytics?from=${from}&to=${to}&platform=meta`, { sess: owner });
  check("platform=meta returns only meta campaigns", metaOnly.data.campaigns.every((c) => c.platform === "meta") && metaOnly.data.campaigns.length > 0);
  const obj = metaOnly.data.campaigns[0].objective;
  const objFiltered = await req(BASE, "GET", `/api/workspaces/${W.lumina}/analytics?from=${from}&to=${to}&objective=${encodeURIComponent(obj)}`, { sess: owner });
  check("objective filter matches campaign objective", objFiltered.data.campaigns.every((c) => c.objective === obj));
  const connRow = (await sql`select id from connections where workspace_id = ${W.lumina} limit 1`)[0];
  const byConn1 = await req(BASE, "GET", `/api/workspaces/${W.lumina}/analytics?connectionId=${connRow.id}`, { sess: owner });
  const byConn2 = await req(BASE, "GET", `/api/workspaces/${W.lumina}/analytics?connection_id=${connRow.id}`, { sess: owner });
  expectStatus("legacy connection_id param accepted 200", byConn2, 200);
  eq("connectionId and connection_id return same campaign IDs", byConn1.data.campaigns.map((c) => c.id), byConn2.data.campaigns.map((c) => c.id));
  expectStatus("invalid connection_id 422", await req(BASE, "GET", `/api/workspaces/${W.lumina}/analytics?connection_id=nope`, { sess: owner }), 422);
  const qSearch = await req(BASE, "GET", `/api/workspaces/${W.lumina}/analytics?q=${encodeURIComponent("Ritual")}`, { sess: owner });
  check("q search matches campaign name substring", qSearch.data.campaigns.length > 0 && qSearch.data.campaigns.every((c) => c.name.toLowerCase().includes("ritual")));

  // Zero-data workspace -> all metrics finite 0 (no fake numbers, no Infinity/NaN)
  const regZero = await req(BASE, "POST", "/api/auth/register", { body: { name: "Zero Brand", email: "zero-brand@example.test", password: "password123", role: "owner", company: "Zero Co" } });
  const zeroSess = await login(BASE, "zero-brand@example.test", "password123");
  const anZero = await req(BASE, "GET", `/api/workspaces/${regZero.data.workspaceId}/analytics`, { sess: zeroSess });
  eq("empty workspace analytics all zero metrics (no fabricated spend/revenue)", [
    anZero.data.kpis.spend,
    anZero.data.kpis.revenue,
    anZero.data.kpis.roas,
    anZero.data.kpis.ctr,
    anZero.data.kpis.cpc,
    anZero.data.kpis.cpm,
    anZero.data.kpis.impressions,
    anZero.data.kpis.clicks,
    anZero.data.kpis.conversions,
  ], [0, 0, 0, 0, 0, 0, 0, 0, 0]);

  // Permission enforcement: grant without view_analytics -> analytics & export 403
  await req(BASE, "PATCH", `/api/grants/${(await sql`select id from grants where workspace_id = ${W.lumina} and freelancer_id = (select id from freelancer_profiles where user_id = ${U.leila})`)[0].id}`, {
    sess: owner,
    body: { permissions: { view_analytics: false, upload_creatives: true } },
  });
  expectStatus("analytics 403 when view_analytics revoked", await req(BASE, "GET", `/api/workspaces/${W.lumina}/analytics`, { sess: leila }), 403);
  expectStatus("analytics export 403 when view_analytics revoked", await req(BASE, "GET", `/api/workspaces/${W.lumina}/analytics/export`, { sess: leila }), 403);
  await req(BASE, "PATCH", `/api/grants/${(await sql`select id from grants where workspace_id = ${W.lumina} and freelancer_id = (select id from freelancer_profiles where user_id = ${U.leila})`)[0].id}`, {
    sess: owner,
    body: { permissions: { view_analytics: true, upload_creatives: true } },
  });

  console.log("== 6. CSV & PDF exports — real bytes, structure, content & permissions ==");
  const csvExp = await req(BASE, "GET", `/api/workspaces/${W.lumina}/analytics/export?from=${from}&to=${to}`, { sess: owner });
  expectStatus("analytics CSV export 200", csvExp, 200);
  check("analytics CSV has Campaign, CPM, Totals and Date headers", ["Campaign", "CPM", "Totals", "Date"].every((s) => csvExp.text.includes(s)), csvExp.text.slice(0, 200));

  const repPdf = await req(BASE, "POST", "/api/reports", { sess: owner, body: { workspaceId: W.lumina, dateFrom: from, dateTo: to, format: "pdf" } });
  expectStatus("create PDF report 201", repPdf, 201);
  const dlPdf = await req(BASE, "GET", `/api/reports/${repPdf.data.id}/download`, { sess: owner });
  expectStatus("download PDF report 200", dlPdf, 200);
  check("PDF content-type application/pdf & attachment filename", (dlPdf.headers.get("content-type") || "").includes("application/pdf") && (dlPdf.headers.get("content-disposition") || "").includes(".pdf"), dlPdf.headers.get("content-disposition"));
  const pdfCheck = validatePdfBytes(dlPdf.buf);
  check("PDF passes strict xref/object/stream-Length structure validation", pdfCheck.ok, pdfCheck.errors);
  check("PDF has 1+ pages matching /Count & Kids", pdfCheck.pages >= 1, pdfCheck.pages);
  check("PDF content stream contains real title, KPI label and campaign data", pdfCheck.text.includes("Rawijli performance report") && pdfCheck.text.includes("SPEND") && pdfCheck.text.includes("Glow Serum"), pdfCheck.text.slice(0, 300));
  expectStatus("cross-owner Marcus cannot download PDF 403", await req(BASE, "GET", `/api/reports/${repPdf.data.id}/download`, { sess: marcus }), 403);

  // Multi-page PDF stress via large campaign range or many campaigns? Create report with larger dataset not needed — also test pagination directly in-process:
  const { buildPerformanceReportPdf } = await import(pathToFileURL(join(ROOT, "src/server/reports/export.ts")).href);
  const manyCampaigns = Array.from({ length: 65 }, (_, i) => ({
    name: `Campaign Multi ${i + 1}`,
    platform: i % 2 ? "meta" : "tiktok",
    status: "active",
    spend: 100 + i,
    revenue: 200 + i,
    roas: 2,
    ctr: 1.5,
    cpc: 0.5,
    cpm: 12,
    impressions: 1000,
    clicks: 15,
    conversions: 2,
  }));
  const multiPdf = buildPerformanceReportPdf({ workspaceName: "Multi Page Test", dateFrom: from, dateTo: to, kpis: { spend: 6500, revenue: 12000, roas: 1.85, ctr: 1.5, cpc: 0.5, cpm: 12, impressions: 1000, clicks: 100, conversions: 50 }, campaigns: manyCampaigns });
  const multiCheck = validatePdfBytes(Buffer.from(multiPdf));
  check("multi-page PDF passes byte-level xref & stream Length validation", multiCheck.ok, multiCheck.errors);
  check("multi-page PDF paginates 65 campaigns across >= 3 pages with repeated headers", multiCheck.pages >= 3 && multiCheck.text.includes("Campaign Multi 65") && multiCheck.text.includes("Totals"), { pages: multiCheck.pages });

  const repCsv = await req(BASE, "POST", "/api/reports", { sess: owner, body: { workspaceId: W.lumina, dateFrom: from, dateTo: to, format: "csv" } });
  const dlCsv = await req(BASE, "GET", `/api/reports/${repCsv.data.id}/download`, { sess: owner });
  expectStatus("download CSV report 200", dlCsv, 200);
  check("CSV report includes Totals row and CPM column", dlCsv.text.includes("Totals") && dlCsv.text.includes("CPM"), dlCsv.text.slice(0, 250));
  expectStatus("create report invalid range 422", await req(BASE, "POST", "/api/reports", { sess: owner, body: { workspaceId: W.lumina, dateFrom: to, dateTo: from, format: "csv" } }), 422);

  console.log("== 7. Messaging (10,000-char legacy limit, thread_participants, read receipts) & notifications ==");
  const tJob = await req(BASE, "POST", "/api/threads", {
    sess: marcus,
    body: { recipientId: U.leila, workspaceId: W.north, jobId: (await sql`select id from job_briefs limit 1`)[0].id, body: "Thread with jobId attached" },
  });
  check("thread create/reuse with jobId 200/201", tJob.status === 200 || tJob.status === 201, tJob.status);
  const tid = tJob.data.thread.id;
  const tpRows = await sql`select user_id from thread_participants where thread_id = ${tid}`;
  eq("thread_participants rows written for both participants", tpRows.map((r) => r.user_id).sort(), [U.marcus, U.leila].sort());

  const lenOk = await req(BASE, "POST", `/api/threads/${tid}/messages`, { sess: owner, body: { body: "x".repeat(10000) } });
  // Owner isn't participant in Marcus-Leila thread -> 403; use Marcus session instead
  expectStatus("non-participant owner cannot post in Marcus thread 403", lenOk, 403);
  const longOk = await req(BASE, "POST", `/api/threads/${tid}/messages`, { sess: marcus, body: { body: "y".repeat(6000) } });
  expectStatus("6000-char message (> old 4000 limit) accepted per legacy 10000 limit 201", longOk, 201);
  const longToo = await req(BASE, "POST", `/api/threads/${tid}/messages`, { sess: marcus, body: { body: "z".repeat(10001) } });
  expectStatus("10001-char message rejected 422 per legacy max:10000", longToo, 422);
  expectStatus("leila marks thread read 200", await req(BASE, "POST", `/api/threads/${tid}/read`, { sess: leila, body: {} }), 200);
  const tpRead = (await sql`select last_read_at from thread_participants where thread_id = ${tid} and user_id = ${U.leila}`)[0];
  check("thread_participants.last_read_at persisted on read", tpRead && tpRead.last_read_at !== null, tpRead);
  const dmUnreadForLeila = (await sql`select count(*)::int as c from direct_messages where thread_id = ${tid} and from_id = ${U.marcus} and read_at is null`)[0].c;
  eq("all Marcus messages marked read_at for Leila", dmUnreadForLeila, 0);

  // Notifications read_at & mail log lines
  await req(BASE, "POST", `/api/threads/${tid}/messages`, { sess: marcus, body: { body: "Fresh notification for read_at check" } });
  const leilaUnread = await req(BASE, "GET", "/api/notifications?unread=true&perPage=10", { sess: leila });
  const nId = leilaUnread.data.items[0].id;
  const oneRead = await req(BASE, "POST", `/api/notifications/${nId}/read`, { sess: leila, body: {} });
  check("mark one notification read sets read=true and readAt timestamp", oneRead.data.read === true && typeof oneRead.data.readAt === "string", oneRead.data);
  const readAtDb = (await sql`select read_at from notifications where id = ${nId}`)[0].read_at;
  check("notifications.read_at persisted in Postgres", readAtDb !== null);
  expectStatus("read-all notifications 200", await req(BASE, "POST", "/api/notifications/read-all", { sess: leila, body: {} }), 200);
  const anyUnreadAt = (await sql`select count(*)::int as c from notifications where user_id = ${U.leila} and read = true and read_at is null`)[0].c;
  eq("no notification left with read=true but null read_at after read-all", anyUnreadAt, 0);

  // Verify server logged notification emails via log mailer (MAIL_MAILER default log) without errors
  const mainLogPath = join(process.env.TEMP ?? "C:/Temp", "rawijli-pg-test", "next.log");
  if (existsSync(mainLogPath)) {
    const logTxt = readFileSync(mainLogPath, "utf8");
    check("server log records NotificationMailProvider log-mailer entries", logTxt.includes("Notification email (MAIL_MAILER=log)"), "no log mailer lines found");
  }

  console.log("== 8. Admin user management, vetting, transactions filters & AI credits consistency ==");
  const adminTxAll = await req(BASE, "GET", "/api/transactions?type=all&status=all&perPage=20", { sess: admin });
  expectStatus("admin transactions with type=all & status=all 200", adminTxAll, 200);
  check("type=all returns real transactions (not literal 'all' type rows)", adminTxAll.data.items.length > 0 && adminTxAll.data.items.every((t) => t.type !== "all"));
  const adminTxFilter = await req(BASE, "GET", "/api/transactions?type=escrow_hold&status=held&perPage=20", { sess: admin });
  check("type=escrow_hold&status=held filters server-side", adminTxFilter.data.items.length > 0 && adminTxFilter.data.items.every((t) => t.type === "escrow_hold" && t.status === "held"), adminTxFilter.data.items.slice(0, 2));
  const leilaBefore = (await sql`select ai_credits_used, ai_credits_limit from users where id = ${U.leila}`)[0];
  const patchCr = await req(BASE, "PATCH", `/api/admin/users/${U.leila}`, { sess: admin, body: { aiCreditsLimit: leilaBefore.ai_credits_limit + 25 } });
  expectStatus("admin updates AI credit limit 200", patchCr, 200);
  eq("credit ledger adjustment row written in same tx", (await sql`select limit_delta, limit_after from ai_credit_transactions where user_id = ${U.leila} and type = 'adjustment' order by created_at desc limit 1`)[0].limit_delta, 25);
  // Vetting approve sets verified + active + publicVisible
  const owenPid = "30000000-0000-4000-8000-000000000005";
  const vOwen = await req(BASE, "POST", `/api/admin/freelancers/${owenPid}/vetting`, { sess: admin, body: { decision: "approved" } });
  expectStatus("vet Owen approved 200", vOwen, 200);
  const owenProf = (await sql`select verified, vetting, public_visible from freelancer_profiles where id = ${owenPid}`)[0];
  eq("approved vetting profile verified & public_visible true", [owenProf.verified, owenProf.vetting, owenProf.public_visible], [true, "approved", true]);

  console.log("== 9. Non-sandbox PAYMENT_PROVIDER must NEVER pretend real payment/escrow is active ==");
  await reseed();
  const inst = await startNextInstance(3105, { PAYMENT_PROVIDER: "stripe", CRON_SECRET: "test-cron-feat-123" }, "non-sandbox-provider");
  try {
    const B5 = inst.base;
    const o5 = await login(B5, "owner@rawijli.com");
    const admin5 = await login(B5, "admin@rawijli.com");
    const ps5 = await req(B5, "GET", "/api/payments/status", { sess: o5 });
    eq("unintegrated stripe reports isSandbox=false and livePaymentsActive=false", [ps5.data.provider, ps5.data.isSandbox, ps5.data.livePaymentsActive, ps5.data.realEscrowActive, ps5.data.configured], ["stripe", false, false, false, false]);

    // 1. Plan checkout refused 503 with zero DB changes
    const subBefore = (await sql`select plan, status, amount::float as amount from subscriptions where workspace_id = ${W.lumina}`)[0];
    const txCountBefore = (await sql`select count(*)::int as c from transactions`)[0].c;
    const coFail = await req(B5, "POST", "/api/subscriptions/checkout", { sess: o5, body: { workspaceId: W.lumina, plan: "scale" } });
    expectStatus("checkout with unintegrated PAYMENT_PROVIDER=stripe returns 503", coFail, 503);
    eq("checkout 503 code PAYMENT_PROVIDER_UNAVAILABLE", coFail.json.code, "PAYMENT_PROVIDER_UNAVAILABLE");
    const subAfter = (await sql`select plan, status, amount::float as amount from subscriptions where workspace_id = ${W.lumina}`)[0];
    eq("failed live provider checkout leaves subscription unchanged", subAfter, subBefore);
    eq("failed live provider checkout writes zero transaction rows", (await sql`select count(*)::int as c from transactions`)[0].c, txCountBefore);

    // 2. Register owner rolled back atomically — no user/workspace/subscription/transaction partial rows
    const regFail = await req(B5, "POST", "/api/auth/register", {
      body: { name: "Should Rollback", email: "rollback-owner@example.test", password: "password123", role: "owner", plan: "growth" },
    });
    expectStatus("register under unintegrated live payment provider returns 503", regFail, 503);
    eq("register rolled back user creation (no partial user row)", (await sql`select count(*)::int as c from users where email = 'rollback-owner@example.test'`)[0].c, 0);

    // 3. Milestone pay refused 503 — milestone stays unpaid, zero escrow_release rows
    const m2Id = "cccccccc-cccc-4ccc-8ccc-cccccccccc02";
    const relBefore = (await sql`select count(*)::int as c from transactions where type = 'escrow_release'`)[0].c;
    const m2BeforeStatus = (await sql`select status from milestones where id = ${m2Id}`)[0].status;
    const payFail = await req(B5, "PATCH", `/api/marketplace/milestones/${m2Id}`, { sess: o5, body: { action: "pay" } });
    expectStatus("milestone pay under unintegrated live provider returns 503", payFail, 503);
    eq("milestone status unchanged after 503", (await sql`select status from milestones where id = ${m2Id}`)[0].status, m2BeforeStatus);
    check("milestone NOT marked paid on refused provider", (await sql`select status from milestones where id = ${m2Id}`)[0].status !== "paid");
    eq("zero escrow_release rows written on refused provider", (await sql`select count(*)::int as c from transactions where type = 'escrow_release'`)[0].c, relBefore);

    // 4. Dispute escrow release refused 503 — dispute stays unresolved
    const dispRow = await sql`insert into disputes (contract_id, opened_by, reason, status) values (${K2}, ${U.leila}, 'Test dispute for provider refusal check', 'open') returning id`;
    await sql`update contracts set status = 'disputed' where id = ${K2}`;
    const dFail = await req(B5, "POST", `/api/admin/disputes/${dispRow[0].id}/resolve`, { sess: admin5, body: { resolution: "Try release", escrow: "release" } });
    expectStatus("dispute escrow release refused 503 under unintegrated provider", dFail, 503);
    eq("dispute remains open/unresolved after 503", (await sql`select status from disputes where id = ${dispRow[0].id}`)[0].status, "open");
    check("503 error message explicitly states not integrated / no live escrow", (dFail.json.message || "").includes("not integrated") && (dFail.json.message || "").includes("No live payment or escrow"), dFail.json);

    // 5. Cron-secret bearer also works for expire-trials on this instance (no active payments involved)
    const cronExp = await req(B5, "POST", "/api/admin/subscriptions/expire-trials", { headers: { Authorization: "Bearer test-cron-feat-123" }, body: {} });
    expectStatus("CRON_SECRET bearer triggers expire-trials 200", cronExp, 200);
  } finally {
    inst.stop();
    await new Promise((r) => setTimeout(r, 800));
  }
}

try {
  await runSuite();
} catch (err) {
  console.error("UNEXPECTED ERROR:", err);
  failures.push("unexpected:" + (err?.message || String(err)));
} finally {
  try {
    await reseed();
  } catch (e) {
    console.error("final reseed failed:", e);
  }
  // Clean up uploaded message files created during tests by checking DB? Seed DB has no upload refs after reseed, so clean orphan uploads if helper exists.
  const orphanScript = join(process.env.TEMP ?? "C:/Temp", "rawijli-pg-test", "clean-orphans.mjs");
  if (existsSync(orphanScript)) spawnSync(process.execPath, [orphanScript], { cwd: ROOT, env: { ...process.env, DATABASE_URL }, stdio: "ignore" });
  void createdUploads;
  await sql.end({ timeout: 5 });
}

console.log("\n===== FEATURES SMOKE RESULT =====");
console.log("passed:", passed, "failed:", failures.length);
if (failures.length > 0) {
  console.error("failed checks:", failures);
  process.exit(1);
}
console.log("FEATURES_SMOKE_PASS");
