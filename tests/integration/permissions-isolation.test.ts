import { describe, it, expect, beforeEach, afterAll } from "vitest";
import {
  assertWorkspaceAccess,
  assertWorkspaceOwner,
  assertWorkspacePermission,
} from "@/server/authz/permissions";
import { listCampaigns, updateCampaignStatus, requestBudgetChange } from "@/server/services/campaign.service";
import { buildAnalytics } from "@/server/services/analytics.service";
import { getContract, listTransactions } from "@/server/services/marketplace.service";
import {
  reseedTestDatabase,
  closeTestSql,
  actorForUser,
  getTestSql,
  U,
  W,
  C,
  K1,
  K2,
} from "../helpers/db";

describe("workspace permissions, grants and isolation against real PostgreSQL", () => {
  beforeEach(async () => {
    await reseedTestDatabase();
  }, 120_000);

  afterAll(async () => {
    await closeTestSql();
  });

  it("enforces owner boundaries and workspace membership rules on every role", async () => {
    const owner = await actorForUser(U.owner);
    const marcus = await actorForUser(U.marcus);
    const leila = await actorForUser(U.leila);
    const admin = await actorForUser(U.admin);

    await expect(assertWorkspaceOwner(owner, W.lumina)).resolves.toMatchObject({ id: W.lumina });
    await expect(assertWorkspaceOwner(owner, W.north)).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
    await expect(assertWorkspaceAccess(marcus, W.lumina)).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });

    // Leila has enabled grants on both Lumina and NorthPeak
    await expect(assertWorkspaceAccess(leila, W.lumina)).resolves.toBeDefined();
    await expect(assertWorkspaceAccess(leila, W.north)).resolves.toBeDefined();

    // Admins are not workspace members by default (legacy WorkspaceAccess)
    await expect(assertWorkspaceAccess(admin, W.lumina)).rejects.toMatchObject({ status: 403, code: "FORBIDDEN" });
  });

  it("enforces per-workspace granular grant permissions (same freelancer, different rights per client)", async () => {
    const leila = await actorForUser(U.leila);

    // Lumina grant: view_analytics=true, adjust_budgets=true, draft_campaigns=false
    await expect(assertWorkspacePermission(leila, W.lumina, "view_analytics")).resolves.toBeDefined();
    await expect(assertWorkspacePermission(leila, W.lumina, "adjust_budgets")).resolves.toBeDefined();
    await expect(assertWorkspacePermission(leila, W.lumina, "draft_campaigns")).rejects.toMatchObject({ status: 403 });
    await expect(assertWorkspacePermission(leila, W.lumina, "upload_creatives")).resolves.toBeDefined();

    // NorthPeak grant: view_analytics=true, adjust_budgets=false, upload_creatives=false
    await expect(assertWorkspacePermission(leila, W.north, "view_analytics")).resolves.toBeDefined();
    await expect(assertWorkspacePermission(leila, W.north, "adjust_budgets")).rejects.toMatchObject({ status: 403 });
    await expect(assertWorkspacePermission(leila, W.north, "upload_creatives")).rejects.toMatchObject({ status: 403 });
  });

  it("revokes access IMMEDIATELY from PostgreSQL (permissions never cached in Redis)", async () => {
    const leila = await actorForUser(U.leila);
    const sql = getTestSql();

    await expect(assertWorkspacePermission(leila, W.lumina, "view_analytics")).resolves.toBeDefined();
    await sql`update grants set access_enabled = false where workspace_id = ${W.lumina} and freelancer_id = (select id from freelancer_profiles where user_id = ${U.leila})`;
    // Very next check fails without any cache clear or restart
    await expect(assertWorkspacePermission(leila, W.lumina, "view_analytics")).rejects.toMatchObject({ status: 403 });
    await expect(buildAnalytics(leila, W.lumina, { from: "2026-12-01", to: "2026-12-10" })).rejects.toMatchObject({ status: 403 });

    await sql`update grants set access_enabled = true where workspace_id = ${W.lumina} and freelancer_id = (select id from freelancer_profiles where user_id = ${U.leila})`;
    await expect(assertWorkspacePermission(leila, W.lumina, "view_analytics")).resolves.toBeDefined();
  });

  it("scopes listCampaigns and rejects cross-workspace query parameters and cross-owner status mutations", async () => {
    const owner = await actorForUser(U.owner);
    const marcus = await actorForUser(U.marcus);

    const luminaList = await listCampaigns(owner, new URLSearchParams());
    expect(luminaList.items.length).toBeGreaterThan(0);
    expect(luminaList.items.every((c) => c.workspaceId === W.lumina)).toBe(true);

    await expect(listCampaigns(marcus, new URLSearchParams(`workspaceId=${W.lumina}`))).rejects.toMatchObject({ status: 403 });

    // Marcus tries to pause Lumina's C1 -> 403 and C1 remains active in PostgreSQL
    await expect(updateCampaignStatus(marcus, C.c1, { status: "paused" })).rejects.toMatchObject({ status: 403 });
    const rows = await getTestSql()`select status from campaigns where id = ${C.c1}`;
    expect(rows[0].status).toBe("active");
  });

  it("distinguishes budget change REQUEST permission from owner-only instant approval", async () => {
    const leila = await actorForUser(U.leila);
    const marcus = await actorForUser(U.marcus);
    const sql = getTestSql();

    // Leila has adjust_budgets on Lumina -> creates a pending approval (does NOT directly change budget)
    const res = await requestBudgetChange(leila, C.c1, { dailyBudget: 210, reason: "Test budget request" });
    expect(res).toMatchObject({ status: "pending" });
    const afterReq = await sql`select daily_budget from campaigns where id = ${C.c1}`;
    expect(Number(afterReq[0].daily_budget)).toBe(150);

    // Marcus (other owner) has no grant on Lumina -> 403 and zero approval created
    await expect(requestBudgetChange(marcus, C.c1, { dailyBudget: 999 })).rejects.toMatchObject({ status: 403 });
    const countAfter = await sql`select count(*)::int as c from approvals where type = 'budget_change' and workspace_id = ${W.lumina}`;
    expect(countAfter[0].c).toBe(1);
  });

  it("isolates contracts and transaction ledgers to their owning workspace / parties", async () => {
    const owner = await actorForUser(U.owner);
    const marcus = await actorForUser(U.marcus);

    // K1 belongs to Lumina; Marcus is owner of NorthPeak -> 403
    await expect(getContract(marcus, K1)).rejects.toMatchObject({ status: 403 });
    // K2 belongs to NorthPeak; Lumina owner -> 403
    await expect(getContract(owner, K2)).rejects.toMatchObject({ status: 403 });
    // Owner CAN read K1 with its milestones
    const k1 = await getContract(owner, K1);
    expect(k1.id).toBe(K1);

    const marcusTx = await listTransactions(marcus, new URLSearchParams());
    expect(marcusTx.items.every((t) => t.workspaceId === W.north)).toBe(true);

    // Explicit cross-workspace transaction filter by Marcus on Lumina is blocked/scoped away
    await expect(listTransactions(marcus, new URLSearchParams(`workspaceId=${W.lumina}`))).rejects.toMatchObject({ status: 403 });
  });
});
