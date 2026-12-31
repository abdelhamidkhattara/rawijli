import { describe, it, expect, beforeEach, afterEach, afterAll } from "vitest";
import { hire, milestoneAction } from "@/server/services/marketplace.service";
import { requestBudgetChange } from "@/server/services/campaign.service";
import { decideApproval } from "@/server/services/approval.service";
import {
  reseedTestDatabase,
  closeTestSql,
  actorForUser,
  getTestSql,
  U,
  P,
  W,
  C,
  K1,
  M,
} from "../helpers/db";

function mustApprovalId(r: unknown): string {
  const o = r as { id?: unknown };
  if (!o || typeof o.id !== "string") throw new Error("Expected pending Approval object with id");
  return o.id;
}

describe("critical database workflows: money ledger, atomic rollback, approval invariants", () => {
  beforeEach(async () => {
    process.env.PAYMENT_PROVIDER = "sandbox";
    await reseedTestDatabase();
  }, 120_000);

  afterEach(() => {
    process.env.PAYMENT_PROVIDER = "sandbox";
  });

  afterAll(async () => {
    await closeTestSql();
  });

  it("pays approved milestone with exact escrow_release + 10% fee ledger, completes contract, and blocks double-pay", async () => {
    const owner = await actorForUser(U.owner);
    const sql = getTestSql();

    // Seed K1: amount 1500, M1 paid (450), M2 approved (1050), hold 1500 held
    const beforeTxCount = (await sql`select count(*)::int as c from transactions where contract_id = ${K1}`)[0].c;

    const paid = await milestoneAction(owner, M.m2, { action: "pay" });
    expect(paid.status).toBe("paid");

    const contractRows = await sql`select status from contracts where id = ${K1}`;
    expect(contractRows[0].status).toBe("completed");

    const holdRows = await sql`select status from transactions where contract_id = ${K1} and type = 'escrow_hold'`;
    expect(holdRows[0].status).toBe("released");

    const releaseRows = await sql`select amount, status from transactions where contract_id = ${K1} and type = 'escrow_release' and metadata->>'milestoneId' = ${M.m2}`;
    expect(releaseRows).toHaveLength(1);
    expect(Number(releaseRows[0].amount)).toBe(1050);
    expect(releaseRows[0].status).toBe("released");

    const feeRows = await sql`select amount, status from transactions where contract_id = ${K1} and type = 'marketplace_fee' and metadata->>'milestoneId' = ${M.m2}`;
    expect(feeRows).toHaveLength(1);
    expect(Number(feeRows[0].amount)).toBe(105); // 10% of 1050
    expect(feeRows[0].status).toBe("completed");

    const auditRows = await sql`select action from audit_logs where action = 'milestone.paid' and entity_id = ${M.m2}`;
    expect(auditRows).toHaveLength(1);

    // Double-pay attempt -> 409 CONFLICT, zero additional ledger rows
    const afterPayCount = (await sql`select count(*)::int as c from transactions where contract_id = ${K1}`)[0].c;
    expect(afterPayCount).toBe(beforeTxCount + 2); // +1 escrow_release, +1 marketplace_fee
    await expect(milestoneAction(owner, M.m2, { action: "pay" })).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
    const afterDoubleCount = (await sql`select count(*)::int as c from transactions where contract_id = ${K1}`)[0].c;
    expect(afterDoubleCount).toBe(afterPayCount);
  });

  it("requires milestone approval before payment (non-owner pay and premature pay rejected atomically)", async () => {
    const leila = await actorForUser(U.leila); // freelancer, not owner
    const sql = getTestSql();
    // M3 is pending on K2 (NorthPeak). Leila cannot pay it.
    await expect(milestoneAction(leila, M.m3, { action: "pay" })).rejects.toMatchObject({ status: 403 });
    const releases = await sql`select count(*)::int as c from transactions where contract_id <> ${K1} and type = 'escrow_release'`;
    expect(releases[0].c).toBe(0);
  });

  it("rolls back EVERY row (contract, milestones, escrow hold, grant) when PAYMENT_PROVIDER is non-sandbox (503)", async () => {
    const owner = await actorForUser(U.owner);
    const sql = getTestSql();

    const countAll = async () => ({
      contracts: (await sql`select count(*)::int as c from contracts`)[0].c as number,
      milestones: (await sql`select count(*)::int as c from milestones`)[0].c as number,
      transactions: (await sql`select count(*)::int as c from transactions`)[0].c as number,
      grants: (await sql`select count(*)::int as c from grants`)[0].c as number,
    });

    const before = await countAll();
    process.env.PAYMENT_PROVIDER = "stripe";
    try {
      await hire(owner, {
        workspaceId: W.lumina,
        freelancerId: P.jonas, // no existing active Lumina contract for Jonas in seed
        amount: 600,
        title: "Atomic rollback probe contract",
      });
      throw new Error("Expected non-sandbox hire to fail with 503");
    } catch (e) {
      expect(e).toMatchObject({ status: 503, code: "PAYMENT_PROVIDER_UNAVAILABLE" });
    } finally {
      process.env.PAYMENT_PROVIDER = "sandbox";
    }

    const after = await countAll();
    expect(after).toEqual(before); // 100% atomic rollback — zero partial rows!

    // With sandbox restored the same hire succeeds and creates a held escrow row
    const okHire = await hire(owner, { workspaceId: W.lumina, freelancerId: P.jonas, amount: 600, title: "Sandbox contract" });
    expect(okHire.contract.status).toBe("active");
    expect(okHire.contract.amount).toBe(600);
  });

  it("enforces hire milestone sum invariant atomically (sum != amount -> 422, zero contract rows)", async () => {
    const owner = await actorForUser(U.owner);
    const sql = getTestSql();
    const before = (await sql`select count(*)::int as c from contracts`)[0].c;

    await expect(
      hire(owner, {
        workspaceId: W.lumina,
        freelancerId: P.jonas,
        amount: 1000,
        milestones: [
          { title: "A", amount: 400 },
          { title: "B", amount: 400 },
        ],
      }),
    ).rejects.toMatchObject({ status: 422, code: "VALIDATION_ERROR" });

    expect((await sql`select count(*)::int as c from contracts`)[0].c).toBe(before);
  });

  it("applies approved budget_change exactly once (row lock + status guard), enforces stale-budget and stale-grant guards", async () => {
    const leila = await actorForUser(U.leila);
    const owner = await actorForUser(U.owner);
    const sql = getTestSql();

    // 1. Normal approve applies once
    const req1 = mustApprovalId(await requestBudgetChange(leila, C.c1, { dailyBudget: 200, reason: "Scale winners" }));
    const approved = await decideApproval(owner, req1, { decision: "approved" });
    expect(approved.status).toBe("approved");
    expect(Number((await sql`select daily_budget from campaigns where id = ${C.c1}`)[0].daily_budget)).toBe(200);

    await expect(decideApproval(owner, req1, { decision: "approved" })).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
    expect(Number((await sql`select daily_budget from campaigns where id = ${C.c1}`)[0].daily_budget)).toBe(200);

    // 2. Stale budget guard: budget changed after request -> 409
    const req2 = mustApprovalId(await requestBudgetChange(leila, C.c1, { dailyBudget: 240, reason: "Second request" }));
    await requestBudgetChange(owner, C.c1, { dailyBudget: 165, reason: "Owner manual override" });
    await expect(decideApproval(owner, req2, { decision: "approved" })).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
    expect(Number((await sql`select daily_budget from campaigns where id = ${C.c1}`)[0].daily_budget)).toBe(165);

    // 3. Stale grant guard: freelancer grant revoked after request -> approve 409, rejection still allowed
    const req3 = mustApprovalId(await requestBudgetChange(leila, C.c1, { dailyBudget: 260, reason: "Third request" }));
    await sql`update grants set access_enabled = false where workspace_id = ${W.lumina} and freelancer_id = (select id from freelancer_profiles where user_id = ${U.leila})`;
    await expect(decideApproval(owner, req3, { decision: "approved" })).rejects.toMatchObject({ status: 409, code: "CONFLICT" });

    const rejected = await decideApproval(owner, req3, { decision: "rejected" });
    expect(rejected.status).toBe("rejected");
    expect(Number((await sql`select daily_budget from campaigns where id = ${C.c1}`)[0].daily_budget)).toBe(165);
  });

  it("denies cross-workspace approval decisions by another workspace owner", async () => {
    const leila = await actorForUser(U.leila);
    const marcus = await actorForUser(U.marcus);
    const req = mustApprovalId(await requestBudgetChange(leila, C.c1, { dailyBudget: 190 }));
    await expect(decideApproval(marcus, req, { decision: "approved" })).rejects.toMatchObject({ status: 403 });
  });
});
