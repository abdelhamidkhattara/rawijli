import { describe, it, expect } from "vitest";
import crypto from "node:crypto";
import { encryptSecret, decryptSecret } from "@/server/crypto/secrets";
import {
  decryptLaravelPayload,
  encryptLaravelPayloadForFixture,
  encryptNextSecret,
  decryptNextSecret,
  parseLaravelAppKey,
} from "../../scripts/cutover/crypto.mjs";
import { mapLegacyToNext, normalizeMediaPath, deterministicUuid } from "../../scripts/cutover/mappers.mjs";
import { loadTargetMeta } from "../../scripts/cutover/target-meta.mjs";
import { assertSafeCutoverTargetUrl } from "../../scripts/cutover/safety.mjs";

describe("cutover crypto: Laravel Crypt -> Next AES-256-GCM re-encryption compatibility", () => {
  const appKey = "base64:" + crypto.randomBytes(32).toString("base64");
  const nextKey = crypto.randomBytes(32).toString("hex");

  it("decrypts authentic Laravel Crypt AES-256-CBC payloads including UTF-8 and verifies HMAC-SHA256 MAC", () => {
    const original = "EAAG-توكن-اختبار-12345🔐-utf8-payload";
    const enc = encryptLaravelPayloadForFixture(original, appKey);
    expect(decryptLaravelPayload(enc, appKey)).toBe(original);
  });

  it("supports AES-128-CBC 16-byte APP_KEY variant", () => {
    const key128 = "base64:" + crypto.randomBytes(16).toString("base64");
    const enc = encryptLaravelPayloadForFixture("short-key-token", key128, "AES-128-CBC");
    expect(decryptLaravelPayload(enc, key128, "AES-128-CBC")).toBe("short-key-token");
    expect(() => parseLaravelAppKey(key128, "AES-256-CBC")).toThrow();
  });

  it("rejects tampered ciphertext and wrong APP_KEY via timing-safe MAC check (never decrypts unauthenticated data)", () => {
    const enc = encryptLaravelPayloadForFixture("secret-value", appKey);
    const obj = JSON.parse(Buffer.from(enc, "base64").toString("utf8"));
    obj.value = Buffer.from("evil-tampered-bytes").toString("base64");
    const tampered = Buffer.from(JSON.stringify(obj)).toString("base64");
    expect(() => decryptLaravelPayload(tampered, appKey)).toThrow(/MAC/);

    const wrongKey = "base64:" + crypto.randomBytes(32).toString("base64");
    expect(() => decryptLaravelPayload(enc, wrongKey)).toThrow(/MAC/);
  });

  it("produces Next token ciphertext that decrypts identically with REAL app secrets.ts encryptSecret/decryptSecret", () => {
    const origKey = process.env.TOKEN_ENCRYPTION_KEY;
    try {
      process.env.TOKEN_ENCRYPTION_KEY = nextKey;
      const plain = "live-token-from-cutover-XYZ";
      const cutoverEnc = encryptNextSecret(plain, nextKey);
      expect(cutoverEnc.startsWith("v1.")).toBe(true);
      expect(decryptSecret(cutoverEnc)).toBe(plain);
      const appEnc = encryptSecret(plain);
      expect(decryptNextSecret(appEnc, nextKey)).toBe(plain);
    } finally {
      if (origKey === undefined) delete process.env.TOKEN_ENCRYPTION_KEY;
      else process.env.TOKEN_ENCRYPTION_KEY = origKey;
    }
  });

  it("media path normalization maps legacy forms to canonical /uploads and blocks traversal", () => {
    expect(normalizeMediaPath("creatives/a.png").path).toBe("/uploads/creatives/a.png");
    expect(normalizeMediaPath("/storage/avatars/a.png").path).toBe("/uploads/avatars/a.png");
    expect(normalizeMediaPath("storage/messages/a.txt").path).toBe("/uploads/messages/a.txt");
    expect(normalizeMediaPath("/uploads/creatives/x.png").path).toBe("/uploads/creatives/x.png");
    expect(normalizeMediaPath("../secrets.txt").invalid).toBe(true);
    expect(deterministicUuid("x")).toBe(deterministicUuid("x"));
    expect(deterministicUuid("x")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("safety guard hard-blocks protected target DBs and non-cutover/rehearsal names, never reads DATABASE_URL", () => {
    expect(() => assertSafeCutoverTargetUrl("postgresql://postgres@127.0.0.1:5432/rawijli_next")).toThrow(/protected/i);
    expect(() => assertSafeCutoverTargetUrl("postgresql://postgres@127.0.0.1:5432/karivo")).toThrow(/protected/i);
    expect(() => assertSafeCutoverTargetUrl("postgresql://postgres@127.0.0.1:5432/some_random_db")).toThrow(/cutover.*rehearsal/i);
    expect(() => assertSafeCutoverTargetUrl("")).toThrow(/NEVER reads app DATABASE_URL/i);
    const ok = assertSafeCutoverTargetUrl("postgresql://postgres@127.0.0.1:5432/rawijli_cutover_staging_demo");
    expect(ok.dbName).toBe("rawijli_cutover_staging_demo");
  });
});

describe("cutover mapper preflight against real target schema metadata (rawijli_next_test)", () => {
  it("maps minimal valid legacy rows cleanly and flags duplicate emails / NOT NULL nulls in preflight", async () => {
    const meta = await loadTargetMeta(process.env.DATABASE_URL, process.env.PGPASSWORD);
    const u1 = "c1000000-0000-4000-8000-000000000001";
    const ws1 = "c2000000-0000-4000-8000-000000000001";
    const fp1 = "c3000000-0000-4000-8000-000000000001";
    const c1 = "c4000000-0000-4000-8000-000000000001";

    const baseSource = (email = "a@legacy.test") => ({
      rowCounts: {},
      domainTableNames: [],
      rowsByTable: {
        users: [{ id: u1, name: "Owner Name", email, password: "$2y$10$abcdefghijklmnopqrstuu1234567890ABCDEFGHIJKLMNO", role: "owner", status: "active", created_at: "2026-01-01 00:00:00", updated_at: "2026-01-01 00:00:00" }],
        workspaces: [{ id: ws1, name: "WS", owner_id: u1, industry: "Other", timezone: "UTC", currency: "USD", created_at: "2026-01-01 00:00:00" }],
        freelancer_profiles: [{ id: fp1, user_id: u1, headline: "H", skills: '["media_buying"]', platforms: null, vetting: "approved", public_visible: 1, verified: 1, created_at: "2026-01-01 00:00:00" }],
        notifications: [{ id: "c5000000-0000-4000-8000-000000000001", user_id: u1, title: "N", read_at: null, created_at: "2026-01-01 00:00:00" }],
        grants: [
          { id: "g1", workspace_id: ws1, freelancer_id: fp1, contract_id: c1, access_enabled: 1, permissions: '{"view_analytics":true,"upload_creatives":true}', created_at: "2026-01-01 00:00:00" },
          { id: "g2", workspace_id: ws1, freelancer_id: fp1, contract_id: "c4000000-0000-4000-8000-000000000002", access_enabled: 1, permissions: '{"schedule_posts":true}', created_at: "2026-01-01 00:00:00" },
        ],
        contracts: [
          { id: c1, workspace_id: ws1, freelancer_id: fp1, title: "C1", amount: "100.00", status: "active", started_at: "2026-01-01 00:00:00", created_at: "2026-01-01 00:00:00" },
          { id: "c4000000-0000-4000-8000-000000000002", workspace_id: ws1, freelancer_id: fp1, title: "C2 done", amount: "50.00", status: "completed", started_at: "2026-01-01 00:00:00", created_at: "2026-01-01 00:00:00" },
        ],
      },
    });

    const okMapped = mapLegacyToNext({ sourceData: baseSource(), targetMeta: meta, laravelAppKey: "", tokenEncryptionKey: crypto.randomBytes(32).toString("hex") });
    expect(okMapped.preflight.ok).toBe(true);
    expect(okMapped.tables.users[0].password_hash.startsWith("$2y$")).toBe(true);
    expect(okMapped.tables.freelancer_profiles[0].name).toBe("Owner Name"); // from users.name
    expect(okMapped.tables.notifications[0].read).toBe(false);
    expect(okMapped.tables.grants).toHaveLength(1);
    expect(okMapped.tables.grants[0].permissions.upload_creatives).toBe(true); // on active grant g1
    expect(okMapped.tables.grants[0].permissions.schedule_posts).toBe(false); // on g2 which belongs to completed contract -> excluded!
    expect(okMapped.tables.grants[0].permissions.view_analytics).toBe(true);

    // Duplicate emails (case-insensitive) -> preflight blocks commit
    const dupSource = baseSource("a@legacy.test");
    dupSource.rowsByTable.users.push({ id: "c1000000-0000-4000-8000-000000000099", name: "Dup", email: "A@Legacy.test", password: "$2y$10$hash", role: "owner", status: "active" });
    const dupMapped = mapLegacyToNext({ sourceData: dupSource, targetMeta: meta, tokenEncryptionKey: crypto.randomBytes(32).toString("hex") });
    expect(dupMapped.preflight.ok).toBe(false);
    expect(dupMapped.preflight.errors.some((e) => e.type === "duplicate_email_case_insensitive")).toBe(true);
  });
});
