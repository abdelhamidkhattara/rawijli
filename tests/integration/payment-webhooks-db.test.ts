import { describe, it, expect, beforeEach, afterEach, afterAll } from "vitest";
import { createHash } from "node:crypto";
import { hire } from "@/server/services/marketplace.service";
import { getDb } from "@/server/db/drizzle";
import { paymentWebhookEvents } from "@/server/db/schema";
import { recordVerifiedWebhookEvent } from "@/server/payments/webhooks";
import { reseedTestDatabase, closeTestSql, actorForUser, getTestSql, U, W, P } from "../helpers/db";

describe("payment sandbox block rollback + webhook idempotency ledger (real PostgreSQL rawijli_next_test)", () => {
  beforeEach(async () => {
    process.env.APP_ENV = "testing";
    process.env.PAYMENT_PROVIDER = "sandbox";
    await reseedTestDatabase();
    await getDb().delete(paymentWebhookEvents);
  }, 120_000);

  afterEach(() => {
    process.env.APP_ENV = "testing";
    process.env.PAYMENT_PROVIDER = "sandbox";
  });

  afterAll(async () => {
    await closeTestSql();
  });

  it("hire with APP_ENV=production and PAYMENT_PROVIDER=sandbox throws 503 and rolls back EVERY row (zero partial data)", async () => {
    const owner = await actorForUser(U.owner);
    const sql = getTestSql();
    const counts = async () => ({
      contracts: Number((await sql`select count(*)::int as c from contracts`)[0].c),
      milestones: Number((await sql`select count(*)::int as c from milestones`)[0].c),
      transactions: Number((await sql`select count(*)::int as c from transactions`)[0].c),
      grants: Number((await sql`select count(*)::int as c from grants`)[0].c),
    });
    const before = await counts();

    process.env.APP_ENV = "production";
    process.env.PAYMENT_PROVIDER = "sandbox"; // explicitly set sandbox — must still be refused in production!
    try {
      await hire(owner, { workspaceId: W.lumina, freelancerId: P.jonas, amount: 500, title: "Prod sandbox block test" });
      throw new Error("Expected sandbox payment to be blocked in production");
    } catch (e) {
      expect(e).toMatchObject({ status: 503, code: "PAYMENT_PROVIDER_UNAVAILABLE" });
    } finally {
      process.env.APP_ENV = "testing";
    }

    expect(await counts()).toEqual(before); // atomic rollback — zero rows created
  });

  it("payment_webhook_events deduplicates (provider, external_event_id) atomically and stores payload SHA-256 only", async () => {
    const db = getDb();
    const rawBody = JSON.stringify({ id: "evt_123", type: "payment.succeeded", secret: "sensitive-payload" });
    const sha = createHash("sha256").update(rawBody, "utf8").digest("hex");

    const first = await recordVerifiedWebhookEvent(db, { provider: "future_psp", eventId: "evt_123", type: "payment.succeeded", reference: "hold_abc" }, rawBody);
    expect(first.recorded).toBe(true);
    expect(first.duplicate).toBe(false);
    expect(first.id).toBeTruthy();

    // Retry delivery with identical provider+eventId -> duplicate=true, no new row
    const retry = await recordVerifiedWebhookEvent(db, { provider: "future_psp", eventId: "evt_123", type: "payment.succeeded", reference: "hold_abc" }, rawBody);
    expect(retry.recorded).toBe(false);
    expect(retry.duplicate).toBe(true);

    // Different provider with same external event id is a distinct namespace -> recorded separately
    const otherProvider = await recordVerifiedWebhookEvent(db, { provider: "other_psp", eventId: "evt_123", type: "payment.succeeded" }, rawBody);
    expect(otherProvider.recorded).toBe(true);

    const rows = await getTestSql()`select provider, external_event_id, payload_sha256, status from payment_webhook_events order by provider`;
    expect(rows).toHaveLength(2);
    expect(rows[0].payload_sha256).toBe(sha);
    expect(rows[0].status).toBe("received");
    // Raw sensitive body itself is NOT stored in the idempotency ledger (only SHA-256 digest + metadata)
    const rawText = JSON.stringify(rows);
    expect(rawText).not.toContain("sensitive-payload");
  });
});
