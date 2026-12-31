import { describe, it, expect } from "vitest";
import { makeCsrfToken, verifyCsrfToken } from "@/server/auth/session";
import { hashPassword, verifyPassword, isBcryptHash, needsRehash, generateOpaqueToken } from "@/server/auth/password";
import { normalizePermissions, isWorkspacePermission } from "@/server/authz/permissions";
import { SCHEDULED_JOBS, nextCronOccurrence, matchesCronExpression } from "@/shared/cron-schedule.mjs";

describe("CSRF token HMAC primitives", () => {
  it("generates deterministic token-bound CSRF tokens and verifies exact matches only", () => {
    const s1 = "session-token-aaaaaaaaaaaaaaaaaaaaaaaa";
    const s2 = "session-token-bbbbbbbbbbbbbbbbbbbbbbbb";
    const c1 = makeCsrfToken(s1);
    expect(c1).toBe(makeCsrfToken(s1));
    expect(c1).not.toBe(makeCsrfToken(s2));
    expect(verifyCsrfToken(s1, c1)).toBe(true);
    expect(verifyCsrfToken(s2, c1)).toBe(false);
  });

  it("rejects missing, null, empty, tampered or differently-sized CSRF tokens without throwing", () => {
    const s = "session-token-cccccccccccccccccccccccc";
    const c = makeCsrfToken(s);
    expect(verifyCsrfToken(s, null)).toBe(false);
    expect(verifyCsrfToken(s, undefined)).toBe(false);
    expect(verifyCsrfToken(s, "")).toBe(false);
    expect(verifyCsrfToken(s, "short")).toBe(false);
    expect(verifyCsrfToken(s, c + "x")).toBe(false);
    const tampered = (c[0] === "A" ? "B" : "A") + c.slice(1);
    expect(verifyCsrfToken(s, tampered)).toBe(false);
  });
});

describe("password hashing & Laravel bcrypt compatibility", () => {
  it("hashes and verifies bcrypt passwords and rejects wrong passwords", async () => {
    const h = await hashPassword("CorrectHorse9!");
    expect(isBcryptHash(h)).toBe(true);
    expect(h.startsWith("$2")).toBe(true);
    expect(await verifyPassword("CorrectHorse9!", h)).toBe(true);
    expect(await verifyPassword("wrong-password", h)).toBe(false);
  });

  it("verifies legacy $2y$ hashes by normalizing prefix", async () => {
    const h = await hashPassword("LegacyPass123!");
    const laravelStyle = h.replace(/^\$2[ab]\$/, "$2y$");
    expect(isBcryptHash(laravelStyle)).toBe(true);
    expect(await verifyPassword("LegacyPass123!", laravelStyle)).toBe(true);
  });

  it("reports needsRehash false for current cost and handles malformed/empty hashes safely", async () => {
    const h = await hashPassword("Passw0rd!");
    expect(needsRehash(h)).toBe(false);
    expect(await verifyPassword("anything", "not-a-hash")).toBe(false);
    expect(isBcryptHash("plain-text")).toBe(false);
  });

  it("generates unique opaque URL-safe tokens", () => {
    const a = generateOpaqueToken(32);
    const b = generateOpaqueToken(32);
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(40);
    expect(/^[A-Za-z0-9_-]+$/.test(a)).toBe(true);
  });
});

describe("permission normalization (least privilege defaults)", () => {
  it("accepts only known permission keys and boolean true", () => {
    const norm = normalizePermissions({ view_analytics: true, adjust_budgets: false, unknown_perm: true, schedule_posts: "yes" });
    expect(Object.keys(norm).sort()).toEqual(["adjust_budgets", "draft_campaigns", "schedule_posts", "upload_creatives", "view_analytics"].sort());
    expect(norm.view_analytics).toBe(true);
    expect(norm.adjust_budgets).toBe(false);
    expect(norm.schedule_posts).toBe(false);
    expect("unknown_perm" in norm).toBe(false);
    expect(normalizePermissions(null).view_analytics).toBe(false);
    expect(isWorkspacePermission("view_analytics")).toBe(true);
    expect(isWorkspacePermission("is_admin")).toBe(false);
  });
});

describe("cron schedule definitions and next-occurrence math (UTC)", () => {
  it("defines the exact 5 legacy job endpoints and cron cadences", () => {
    expect(SCHEDULED_JOBS.map((j) => [j.key, j.cron, j.path])).toEqual([
      ["publish-due", "* * * * *", "/api/admin/calendar/publish-due"],
      ["sync-accounts", "*/30 * * * *", "/api/admin/integrations/sync"],
      ["refresh-tokens", "0 2 * * *", "/api/admin/integrations/tokens/refresh"],
      ["expire-trials", "0 3 * * *", "/api/admin/subscriptions/expire-trials"],
      ["reset-monthly-credits", "10 0 1 * *", "/api/admin/ai/credits/reset-monthly"],
    ]);
  });

  it("computes next occurrence for minute, 30-minute, daily and monthly schedules", () => {
    expect(nextCronOccurrence("* * * * *", new Date("2026-12-29T10:05:10Z")).toISOString()).toBe("2026-12-29T10:06:00.000Z");
    expect(nextCronOccurrence("*/30 * * * *", new Date("2026-12-29T10:05:00Z")).toISOString()).toBe("2026-12-29T10:30:00.000Z");
    expect(nextCronOccurrence("*/30 * * * *", new Date("2026-12-29T10:30:00Z")).toISOString()).toBe("2026-12-29T11:00:00.000Z");
    expect(nextCronOccurrence("0 2 * * *", new Date("2026-12-29T03:00:00Z")).toISOString()).toBe("2026-12-30T02:00:00.000Z");
    expect(nextCronOccurrence("0 3 * * *", new Date("2026-12-29T01:00:00Z")).toISOString()).toBe("2026-12-29T03:00:00.000Z");
    expect(nextCronOccurrence("10 0 1 * *", new Date("2026-12-15T00:00:00Z")).toISOString()).toBe("2027-01-01T00:10:00.000Z");
  });

  it("respects configured cron timezone (e.g. Asia/Dubai UTC+4 daily 02:00 = 22:00 UTC)", () => {
    const next = nextCronOccurrence("0 2 * * *", new Date("2026-12-29T12:00:00Z"), "Asia/Dubai");
    expect(next.toISOString()).toBe("2026-12-29T22:00:00.000Z");
  });

  it("rejects malformed cron expressions", () => {
    expect(() => nextCronOccurrence("* * *", new Date())).toThrow();
    expect(() => nextCronOccurrence("99 * * * *", new Date())).toThrow();
    expect(() => matchesCronExpression("* *", new Date())).toThrow();
  });
});
