import postgres from "postgres";
import bcrypt from "bcryptjs";
import { assertSafeTestDatabaseUrl } from "./test-db-guard.mjs";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL required");
assertSafeTestDatabaseUrl(url);
const sql = postgres(url, { max: 1 });

function snake(key) {
  return key.replace(/[A-Z]/g, (m) => "_" + m.toLowerCase());
}
async function insert(table, row) {
  const cols = Object.keys(row);
  const vals = [];
  const ph = Object.values(row).map((v, i) => {
    if (v !== null && typeof v === "object" && !(v instanceof Date)) {
      vals.push(v);
      return "$" + (i + 1) + "::jsonb";
    }
    vals.push(v);
    return "$" + (i + 1);
  });
  const q = `insert into "${table}" (${cols.map((c) => `"${snake(c)}"`).join(", ")}) values (${ph.join(", ")})`;
  await sql.unsafe(q, vals);
}

function iso(d) {
  return d.toISOString().slice(0, 10);
}
function addDays(base, days) {
  const d = new Date(base);
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}
const now = new Date();
const today = iso(now);
const passwordHash = await bcrypt.hash("password", 10);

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

await insert("users", { id: U.owner, name: "Lumina Owner", email: "owner@rawijli.com", passwordHash, role: "owner", title: "Founder", company: "Lumina Skincare", plan: "scale", status: "active", aiCreditsUsed: 0, aiCreditsLimit: 200 });
await insert("users", { id: U.marcus, name: "Marcus Reed", email: "marcus@northpeak.fit", passwordHash, role: "owner", title: "Founder", company: "NorthPeak Fitness", plan: "growth", status: "active", aiCreditsLimit: 100 });
await insert("users", { id: U.jonas, name: "Jonas Weber", email: "jonas@rawijli.com", passwordHash, role: "freelancer", title: "Performance marketer", status: "active", aiCreditsLimit: 100 });
await insert("users", { id: U.leila, name: "Leila Haddad", email: "freelancer@rawijli.com", passwordHash, role: "freelancer", title: "Senior media buyer", status: "active", aiCreditsLimit: 100 });
await insert("users", { id: U.owen, name: "Owen Park", email: "owen@rawijli.com", passwordHash, role: "freelancer", title: "Graphic designer", status: "pending", aiCreditsLimit: 100 });
await insert("users", { id: U.admin, name: "Rawijli Admin", email: "admin@rawijli.com", passwordHash, role: "admin", status: "active", aiCreditsLimit: 0 });

await insert("workspaces", { id: W.lumina, name: "Lumina Skincare", ownerId: U.owner, industry: "Skincare", timezone: "UTC", currency: "USD" });
await insert("workspaces", { id: W.north, name: "NorthPeak Fitness", ownerId: U.marcus, industry: "Fitness", timezone: "UTC", currency: "USD" });
await insert("subscriptions", { workspaceId: W.lumina, plan: "scale", status: "trialing", amount: "399.00", currentPeriodEndsAt: addDays(now, 14) });
await insert("subscriptions", { workspaceId: W.north, plan: "growth", status: "trialing", amount: "149.00", currentPeriodEndsAt: addDays(now, 14) });

await insert("freelancer_profiles", { id: P.leila, userId: U.leila, name: "Leila Haddad", headline: "Senior media buyer · Meta & TikTok", bio: "I scale skincare and wellness brands with tight feedback loops and clean creative testing.", skills: ["media_buying", "graphic_design"], platforms: ["meta", "tiktok"], hourlyRate: "85.00", rating: "4.90", reviews: 32, completedJobs: 18, location: "Dubai", availability: "available", verified: true, publicVisible: true, vetting: "approved", badges: ["Top rated"], });
await insert("freelancer_profiles", { id: P.jonas, userId: U.jonas, name: "Jonas Weber", headline: "Performance marketer · Meta", bio: "Full-funnel Meta buyer for DTC brands.", skills: ["media_buying"], platforms: ["meta"], hourlyRate: "70.00", rating: "4.60", reviews: 12, completedJobs: 7, location: "Berlin", availability: "available", verified: true, publicVisible: true, vetting: "approved", badges: [] });
await insert("freelancer_profiles", { id: P.owen, userId: U.owen, name: "Owen Park", headline: "Graphic designer · paid social", bio: "Static and motion creative for paid social.", skills: ["graphic_design"], platforms: ["meta"], hourlyRate: "60.00", rating: "0.00", reviews: 0, completedJobs: 0, location: "Seoul", availability: "available", verified: false, publicVisible: true, vetting: "pending", badges: [] });

// Link denormalized user -> workspace / freelancer_profile FK columns after parent rows exist.
await sql`update users set workspace_id = ${W.lumina} where id = ${U.owner}`;
await sql`update users set workspace_id = ${W.north} where id = ${U.marcus}`;
await sql`update users set freelancer_profile_id = ${P.jonas} where id = ${U.jonas}`;
await sql`update users set freelancer_profile_id = ${P.leila} where id = ${U.leila}`;
await sql`update users set freelancer_profile_id = ${P.owen} where id = ${U.owen}`;

await insert("freelancer_packages", { freelancerProfileId: P.leila, name: "Ad account audit & 14-day action plan", price: "450.00", detail: "Deep-dive audit of structure, creative and tracking with a prioritized 14-day plan." });
await insert("freelancer_packages", { freelancerProfileId: P.leila, name: "Full-funnel management retainer", price: "1800.00", detail: "Hands-on media buying with weekly testing cadence and approval-queue workflow." });
await insert("freelancer_portfolio_items", { freelancerProfileId: P.leila, title: "Glow Serum launch · Meta", kind: "image", hue: 258, caption: "Prospecting and retargeting creative for a skincare launch." });
await insert("freelancer_portfolio_items", { freelancerProfileId: P.leila, title: "Night Serum · TikTok Spark Ads", kind: "video", hue: 322, caption: "UGC-style Spark Ads with creator whitelisting." });

await insert("grants", { workspaceId: W.lumina, freelancerId: P.leila, accessEnabled: true, permissions: { view_analytics: true, upload_creatives: true, draft_campaigns: false, adjust_budgets: true, schedule_posts: true } });
await insert("grants", { workspaceId: W.north, freelancerId: P.leila, accessEnabled: true, permissions: { view_analytics: true, upload_creatives: false, draft_campaigns: false, adjust_budgets: false, schedule_posts: false } });

const K = {
  live: "41000000-0000-4000-8000-000000000001",
  expired: "41000000-0000-4000-8000-000000000002",
  page: "41000000-0000-4000-8000-000000000003",
  tiktok: "41000000-0000-4000-8000-000000000004",
};
await insert("connections", { id: K.live, workspaceId: W.lumina, platform: "meta", kind: "ad_account", name: "Live ad account", externalId: "act_123", status: "connected", driver: "live", accessTokenEncrypted: "super-secret-token", refreshTokenEncrypted: "super-secret-refresh", spend_30d: "1240.50" });
await insert("connections", { id: K.expired, workspaceId: W.lumina, platform: "meta", kind: "ad_account", name: "Expired live account", externalId: "act_expired", status: "connected", driver: "live", accessTokenEncrypted: "expired-secret", tokenExpiresAt: addDays(now, -2) });
await insert("connections", { id: K.page, workspaceId: W.lumina, platform: "meta", kind: "page", name: "Lumina Facebook Page", externalId: "page_sandbox_fb_001", status: "connected", driver: "sandbox" });
await insert("connections", { id: K.tiktok, workspaceId: W.lumina, platform: "tiktok", kind: "tiktok_account", name: "Lumina TikTok", externalId: "tt_sandbox_account_001", status: "connected", driver: "sandbox" });

const C = {
  c1: "40000000-0000-4000-8000-000000000001",
  c2: "40000000-0000-4000-8000-000000000002",
  c3: "40000000-0000-4000-8000-000000000003",
  north: "40000000-0000-4000-8000-000000000004",
};
await insert("campaigns", { id: C.c1, workspaceId: W.lumina, connectionId: K.live, platform: "meta", name: "Prospecting — Glow Serum Launch", objective: "Conversions", status: "active", dailyBudget: "150.00", spend: "1240.50", revenue: "1860.75", impressions: 124050, clicks: 2481, conversions: 95, ctr: "2.0000", cpc: "0.5000", roas: "1.5000", createdBy: "owner", createdById: U.owner });
await insert("campaigns", { id: C.c2, workspaceId: W.lumina, connectionId: K.live, platform: "meta", name: "Retargeting — Ritual Kit", objective: "Conversions", status: "active", dailyBudget: "90.00", spend: "640.00", revenue: "520.00", impressions: 64000, clicks: 960, conversions: 32, ctr: "1.5000", cpc: "0.6667", roas: "0.8125", createdBy: "owner", createdById: U.owner });
await insert("campaigns", { id: C.c3, workspaceId: W.lumina, platform: "tiktok", name: "TikTok Spark — Night Serum", objective: "Traffic", status: "paused", dailyBudget: "60.00", spend: "300.00", revenue: "520.00", impressions: 40000, clicks: 800, conversions: 18, ctr: "2.0000", cpc: "0.3750", roas: "1.7333", createdBy: "owner", createdById: U.owner });
await insert("campaigns", { id: C.north, workspaceId: W.north, platform: "meta", name: "NorthPeak — January Push", objective: "Leads", status: "active", dailyBudget: "80.00", spend: "500.00", revenue: "800.00", impressions: 58000, clicks: 1160, conversions: 46, ctr: "2.0000", cpc: "0.4310", roas: "1.6000", createdBy: "owner", createdById: U.marcus });

const S = { s1: "42000000-0000-4000-8000-000000000001", s2: "42000000-0000-4000-8000-000000000002", s3: "42000000-0000-4000-8000-000000000003" };
await insert("ad_sets", { id: S.s1, campaignId: C.c1, name: "Lumina · prospecting broad", targeting: "Broad, 18-44, skincare interests", dailyBudget: "100.00", status: "active", spend: "800.00", roas: "1.6100" });
await insert("ad_sets", { id: S.s2, campaignId: C.c1, name: "Lumina · lookalike 1%", targeting: "Lookalike 1% of purchasers", dailyBudget: "50.00", status: "active", spend: "440.50", roas: "1.3000" });
await insert("ad_sets", { id: S.s3, campaignId: C.c2, name: "Ritual Kit · cart abandoners", targeting: "Cart abandoners 14d", dailyBudget: "90.00", status: "active", spend: "640.00", roas: "0.8125" });
await insert("ads", { id: "43000000-0000-4000-8000-000000000001", adSetId: S.s1, name: "Glow Serum · hero static", format: "image", headline: "Your glow, simplified", primaryText: "The Glow Serum ritual — three steps, visible results.", destinationUrl: "https://lumina.example/glow", spend: "520.00", ctr: "2.1000", roas: "1.7000", status: "active" });
await insert("ads", { id: "43000000-0000-4000-8000-000000000002", adSetId: S.s1, name: "Glow Serum · UGC reel", format: "video", headline: "Three steps. One glow.", primaryText: "See why 12,000 customers switched.", destinationUrl: "https://lumina.example/glow", spend: "280.00", ctr: "1.9000", roas: "1.4500", status: "active" });
await insert("ads", { id: "43000000-0000-4000-8000-000000000003", adSetId: S.s2, name: "Glow Serum · LAL carousel", format: "carousel", headline: "Build your ritual", primaryText: "Shop the full Glow Serum range.", destinationUrl: "https://lumina.example/ritual", spend: "440.50", ctr: "1.8000", roas: "1.3000", status: "active" });
await insert("ads", { id: "43000000-0000-4000-8000-000000000004", adSetId: S.s3, name: "Ritual Kit · reminder static", format: "image", headline: "Still thinking about it?", primaryText: "Your ritual kit is waiting.", destinationUrl: "https://lumina.example/ritual", spend: "640.00", ctr: "1.5000", roas: "0.8125", status: "active" });

for (let i = 0; i < 30; i++) {
  const spend = 55 + (i % 6) * 7;
  const revenue = Math.round(spend * (1.3 + (i % 8) * 0.12) * 100) / 100;
  await insert("metric_points", { workspaceId: W.lumina, date: iso(addDays(now, -i)), spend: spend.toFixed(2), revenue: revenue.toFixed(2), impressions: 9000 + i * 150, clicks: 180 + (i % 5) * 12, conversions: 8 + (i % 5) + (i % 3) });
}
for (let i = 0; i < 20; i++) {
  const spend = 30 + (i % 4) * 5;
  const revenue = Math.round(spend * 1.6 * 100) / 100;
  await insert("metric_points", { workspaceId: W.north, date: iso(addDays(now, -i)), spend: spend.toFixed(2), revenue: revenue.toFixed(2), impressions: 4200 + i * 90, clicks: 90 + (i % 3) * 8, conversions: 4 + (i % 4) });
}

await insert("calendar_items", { id: "60000000-0000-4000-8000-000000000001", workspaceId: W.lumina, date: iso(addDays(now, 1)), time: "10:00", channel: "instagram", kind: "organic", title: "Glow Serum behind the scenes", caption: "How the Glow Serum is made — three quick shots.", status: "scheduled", createdBy: U.owner });
await insert("calendar_items", { id: "60000000-0000-4000-8000-000000000002", workspaceId: W.lumina, date: iso(addDays(now, 3)), time: "18:30", channel: "tiktok", kind: "organic", title: "Ritual Kit unboxing", caption: "Phone-first unboxing with captions.", status: "draft", createdBy: U.owner });

await insert("creatives", { id: "61000000-0000-4000-8000-000000000001", workspaceId: W.lumina, title: "Instagram creative · Glow Serum Launch", caption: "Lumina Skincare: Glow Serum Launch. Tap to shop. #LuminaSkincare", headline: "Your Lumina Skincare ritual, simplified", hue: 258, platform: "instagram", kind: "generated", createdBy: U.owner });
await insert("creatives", { id: "61000000-0000-4000-8000-000000000002", workspaceId: W.lumina, title: "TikTok upload · ritual demo", caption: "Fifteen-second ritual demo.", headline: "The 15-second glow", hue: 322, platform: "tiktok", kind: "upload", path: "/uploads/creatives/demo-ritual.mp4", mimeType: "video/mp4", originalName: "demo-ritual.mp4", sizeBytes: 1048576, createdBy: U.leila });

const J = { j1: "50000000-0000-4000-8000-000000000001", j2: "50000000-0000-4000-8000-000000000002" };
await insert("job_briefs", { id: J.j1, workspaceId: W.lumina, ownerId: U.owner, title: "Glow Serum Launch — media buyer", description: "Own Meta prospecting and retargeting for the Glow Serum launch inside our approval queue.", skills: ["media_buying"], platforms: ["meta"], budget: "1500.00", durationDays: 14, status: "open", aiGenerated: false });
await insert("job_briefs", { id: J.j2, workspaceId: W.north, ownerId: U.marcus, title: "NorthPeak January creative refresh", description: "Refresh static and motion creative for the January push.", skills: ["graphic_design", "video_editing"], platforms: ["meta", "tiktok"], budget: "900.00", durationDays: 10, status: "open", aiGenerated: false });

const K1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb01";
const K2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbb02";
const M = {
  m1: "cccccccc-cccc-4ccc-8ccc-cccccccccc01",
  m2: "cccccccc-cccc-4ccc-8ccc-cccccccccc02",
  m3: "cccccccc-cccc-4ccc-8ccc-cccccccccc03",
  m4: "cccccccc-cccc-4ccc-8ccc-cccccccccc04",
};
await insert("contracts", { id: K1, workspaceId: W.lumina, freelancerId: P.leila, title: "Glow Serum Launch — media buying sprint", amount: "1500.00", status: "active", startedAt: addDays(now, -10) });
await insert("milestones", { id: M.m1, contractId: K1, title: "Kickoff", amount: "450.00", status: "paid", done: true });
await insert("milestones", { id: M.m2, contractId: K1, title: "Delivery", amount: "1050.00", status: "approved", done: false });
await insert("transactions", { contractId: K1, workspaceId: W.lumina, type: "escrow_hold", status: "held", amount: "1500.00", currency: "USD", providerReference: `sandbox_hold_${K1}`, metadata: { freelancerId: P.leila, providerReference: `sandbox_hold_${K1}`, paymentDriver: "sandbox", isSandbox: true } });
await insert("transactions", { contractId: K1, workspaceId: W.lumina, type: "marketplace_fee", status: "completed", amount: "45.00", currency: "USD", metadata: { milestoneId: M.m1, rate: 0.1, basis: 450 } });

await insert("contracts", { id: K2, workspaceId: W.north, freelancerId: P.leila, title: "NorthPeak creative retainer", amount: "800.00", status: "active", startedAt: addDays(now, -4) });
await insert("milestones", { id: M.m3, contractId: K2, title: "Concept", amount: "400.00", status: "pending", done: false });
await insert("milestones", { id: M.m4, contractId: K2, title: "Delivery", amount: "400.00", status: "pending", done: false });
await insert("transactions", { contractId: K2, workspaceId: W.north, type: "escrow_hold", status: "held", amount: "800.00", currency: "USD", providerReference: `sandbox_hold_${K2}`, metadata: { freelancerId: P.leila, providerReference: `sandbox_hold_${K2}`, paymentDriver: "sandbox", isSandbox: true } });

const D1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
await insert("deliverables", { id: D1, contractId: K1, workspaceId: W.lumina, freelancerId: P.leila, title: "Glow Serum launch concepts", notes: "First round: three static directions and a caption matrix.", status: "submitted", submittedAt: now, currentVersion: 1 });
await insert("deliverable_versions", { deliverableId: D1, version: 1, notes: "First round: three static directions and a caption matrix.", link: "https://example.com/glow-concepts" });

console.log("SEED_DONE", today, "users=6 workspaces=2 campaigns=4 contracts=2");
await sql.end({ timeout: 5 });
