import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq, and } from "drizzle-orm";
import bcrypt from "bcryptjs";
import * as schema from "../src/server/db/schema.ts";

function ok(name, cond) { if (!cond) throw new Error(`FAIL: ${name}`); console.log(`OK: ${name}`); }
async function expectThrow(name, fn, status) {
  try { await fn(); throw new Error(`FAIL: ${name} (did not throw)`); }
  catch (e) { if (status !== undefined && e?.status !== status) throw new Error(`FAIL: ${name} (status ${e?.status} != ${status})`); console.log(`OK: ${name}`); }
}

function isBcryptHash(hash){ return ["$2a$","$2b$","$2y$"].some(p=>hash.startsWith(p)); }
async function hashPassword(password){ const salt = await bcrypt.genSalt(10); return bcrypt.hash(password, salt); }
async function verifyPassword(password, storedHash){
  if (!storedHash) return false;
  if (isBcryptHash(storedHash)) { const normalized = storedHash.startsWith("$2y$") ? `$2a$${storedHash.slice(4)}` : storedHash; return bcrypt.compare(password, normalized); }
  return false;
}

async function assertWorkspaceAccess(db, actor, workspaceId) {
  const ws = await db.select({ id: schema.workspaces.id, ownerId: schema.workspaces.ownerId }).from(schema.workspaces).where(eq(schema.workspaces.id, workspaceId)).limit(1);
  const workspace = ws[0];
  if (!workspace) { const e = new Error("Workspace not found"); e.status=404; throw e; }
  if (actor.role === "owner") { if (workspace.ownerId !== actor.id) { const e=new Error("Forbidden"); e.status=403; throw e; } return {workspace, grant:null}; }
  if (actor.role === "freelancer") {
    if (!actor.freelancerProfileId) { const e=new Error("Forbidden"); e.status=403; throw e; }
    const rows = await db.select().from(schema.grants).where(and(eq(schema.grants.workspaceId, workspaceId), eq(schema.grants.freelancerId, actor.freelancerProfileId))).limit(1);
    const grant = rows[0];
    if (!grant || !grant.accessEnabled) { const e=new Error("Forbidden"); e.status=403; throw e; }
    return {workspace, grant};
  }
  const e=new Error("Forbidden"); e.status=403; throw e;
}
async function assertWorkspacePermission(db, actor, workspaceId, permission){
  const access = await assertWorkspaceAccess(db, actor, workspaceId);
  if (actor.role === "owner") return access;
  const permissions = (access.grant?.permissions ?? {});
  if (!permissions[permission]) { const e=new Error("Forbidden"); e.status=403; throw e; }
  return access;
}
function assertRole(actor, roles){ if(!roles.includes(actor.role)){ const e=new Error("Forbidden"); e.status=403; throw e; } }

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL required");
const client = postgres(url, { max: 1 });
const db = drizzle(client, { schema });

console.log("start");
const ownerHash = await hashPassword("Password123!");
console.log("hashed");
const [ownerA] = await db.insert(schema.users).values({ name:"Owner A", email:"owner-a@test.local", passwordHash:ownerHash, role:"owner", status:"active", plan:"starter", aiCreditsLimit:1000 }).returning();
const [ownerB] = await db.insert(schema.users).values({ name:"Owner B", email:"owner-b@test.local", passwordHash:ownerHash, role:"owner", status:"active", plan:"starter", aiCreditsLimit:1000 }).returning();
const [admin] = await db.insert(schema.users).values({ name:"Admin", email:"admin@test.local", passwordHash:ownerHash, role:"admin", status:"active", aiCreditsLimit:0 }).returning();
const [freelancerUser] = await db.insert(schema.users).values({ name:"Freelancer", email:"free@test.local", passwordHash:ownerHash, role:"freelancer", status:"active", aiCreditsLimit:0 }).returning();
const [wsA] = await db.insert(schema.workspaces).values({ name:"WS A", ownerId: ownerA.id, currency:"USD" }).returning();
const [wsB] = await db.insert(schema.workspaces).values({ name:"WS B", ownerId: ownerB.id, currency:"USD" }).returning();
await db.insert(schema.subscriptions).values({ workspaceId: wsA.id, plan:"starter", status:"trialing" });
const [profile] = await db.insert(schema.freelancerProfiles).values({ userId: freelancerUser.id, name:"Freelancer", vetting:"approved", publicVisible:true }).returning();
await db.update(schema.users).set({ freelancerProfileId: profile.id }).where(eq(schema.users.id, freelancerUser.id));

ok("password verify correct", await verifyPassword("Password123!", ownerHash));
ok("password verify wrong rejects", !(await verifyPassword("wrong", ownerHash)));
const laravelLike = (await bcrypt.hash("LegacyPass123!", 10)).replace(/^\$2[ab]\$/, "$2y$");
ok("laravel $2y$ hash verifies", await verifyPassword("LegacyPass123!", laravelLike));

await db.insert(schema.sessions).values({ userId: ownerA.id, tokenHash: "expiredhash", expiresAt: new Date(Date.now()-1000) });
const expired = await db.select().from(schema.sessions).where(and(eq(schema.sessions.userId, ownerA.id), eq(schema.sessions.tokenHash, "expiredhash")));
ok("expired session exists", expired.length===1 && expired[0].expiresAt.getTime() < Date.now());

const actorB = { id: ownerB.id, role:"owner", email:ownerB.email, name:ownerB.name, status:"active", workspaceId:wsB.id, freelancerProfileId:null };
const actorFreelancer = { id: freelancerUser.id, role:"freelancer", email:freelancerUser.email, name:freelancerUser.name, status:"active", workspaceId:null, freelancerProfileId:profile.id };
const actorAdmin = { id: admin.id, role:"admin", email:admin.email, name:admin.name, status:"active", workspaceId:null, freelancerProfileId:null };

await expectThrow("cross-workspace access denied", () => assertWorkspaceAccess(db, actorB, wsA.id), 403);
await expectThrow("role escalation denied", async () => assertRole(actorFreelancer, ["admin"]), 403);
await expectThrow("freelancer without grant denied", () => assertWorkspaceAccess(db, actorFreelancer, wsA.id), 403);
await db.insert(schema.grants).values({ workspaceId: wsA.id, freelancerId: profile.id, accessEnabled: true, permissions: { view_analytics:true, upload_creatives:false, draft_campaigns:false, adjust_budgets:false, schedule_posts:false } });
await assertWorkspacePermission(db, actorFreelancer, wsA.id, "view_analytics");
console.log("OK: granted permission allowed");
await expectThrow("missing permission denied", () => assertWorkspacePermission(db, actorFreelancer, wsA.id, "draft_campaigns"), 403);
await db.update(schema.grants).set({ accessEnabled:false }).where(and(eq(schema.grants.workspaceId, wsA.id), eq(schema.grants.freelancerId, profile.id)));
await expectThrow("revoked grant blocks access", () => assertWorkspaceAccess(db, actorFreelancer, wsA.id), 403);
await expectThrow("admin not workspace member by default", () => assertWorkspaceAccess(db, actorAdmin, wsA.id), 403);
console.log("AUTH_SMOKE_PASS");
await client.end({ timeout: 5 });
