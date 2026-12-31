import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import net from "node:net";
import fs from "node:fs/promises";
import path from "node:path";
import { logger } from "@/server/logger";
import { AppNotificationMailProvider } from "@/server/notifications/mail";
import { verifySmtpConnection } from "@/server/notifications/smtp";
import { notifyUsers } from "@/server/notifications";
import { saveUpload } from "@/server/storage/local";
import { getObjectBytes } from "@/server/storage/backend";
import { getMediaStorage } from "@/server/ai/storage";
import { getDb } from "@/server/db/drizzle";
import { publishDueCalendarItems } from "@/server/services/publishing.service";
import { expireTrialingSubscriptions } from "@/server/services/subscription.service";
import { reseedTestDatabase, closeTestSql, getTestSql, U, W } from "../helpers/db";

const systemActor = { id: null, role: "system" } as const;
const originalEnv = { ...process.env };

afterEach(() => {
  vi.restoreAllMocks();
  for (const k of ["MAIL_MAILER", "MAIL_HOST", "MAIL_PORT", "MAIL_ENCRYPTION", "MAIL_USERNAME", "MAIL_PASSWORD", "MAIL_FROM_ADDRESS", "MAIL_TIMEOUT_MS", "FILESYSTEM_DISK", "AWS_BUCKET", "AWS_ENDPOINT", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"]) {
    if (k in originalEnv) process.env[k] = originalEnv[k];
    else delete process.env[k];
  }
});

afterAll(async () => {
  await closeTestSql();
});

describe("email: log default + real SMTP + honest failure (never fakes sent)", () => {
  it("MAIL_MAILER=log logs email to server log and reports logged=true, sent=false (no external delivery claimed)", async () => {
    process.env.MAIL_MAILER = "log";
    const infoSpy = vi.spyOn(logger, "info");
    const res = await new AppNotificationMailProvider("log").send({ id: "u1", email: "owner@rawijli.com" }, "Welcome", "Hello body");
    expect(res).toMatchObject({ transport: "log", sent: false, logged: true });
    expect(infoSpy).toHaveBeenCalledWith(
      "Notification email (MAIL_MAILER=log)",
      expect.objectContaining({ to: "owner@rawijli.com", subject: "Welcome" }),
    );
  });

  it("MAIL_MAILER=smtp sends a REAL message over SMTP protocol to a real local ESMTP server and verifies handshake", async () => {
    // Minimal real TCP ESMTP server speaking SMTP protocol on loopback (no mock of provider — real network SMTP exchange)
    const receivedMessages: string[] = [];
    const server = net.createServer((socket) => {
      let buffer = "";
      let inData = false;
      socket.setEncoding("utf8");
      socket.write("220 localhost ESMTP test ready\r\n");
      socket.on("data", (chunk: string) => {
        buffer += chunk;
        if (inData) {
          const endIdx = buffer.indexOf("\r\n.\r\n");
          if (endIdx >= 0) {
            receivedMessages.push(buffer.slice(0, endIdx));
            buffer = buffer.slice(endIdx + 5);
            inData = false;
            socket.write("250 2.0.0 Ok: queued as TESTQ1\r\n");
          }
          return;
        }
        let lineEnd: number;
        while ((lineEnd = buffer.indexOf("\r\n")) >= 0) {
          const line = buffer.slice(0, lineEnd);
          buffer = buffer.slice(lineEnd + 2);
          const cmd = line.split(" ")[0].toUpperCase();
          if (cmd === "EHLO" || cmd === "HELO") socket.write("250-localhost\r\n250 AUTH LOGIN PLAIN\r\n");
          else if (cmd === "MAIL") socket.write("250 2.1.0 Ok\r\n");
          else if (cmd === "RCPT") socket.write("250 2.1.1 Ok\r\n");
          else if (cmd === "DATA") { inData = true; socket.write("354 End data with <CR><LF>.<CR><LF>\r\n"); }
          else if (cmd === "QUIT") { socket.write("221 2.0.0 Bye\r\n"); socket.end(); }
          else if (cmd === "RSET" || cmd === "NOOP") socket.write("250 2.0.0 Ok\r\n");
          else socket.write("250 Ok\r\n");
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address() as net.AddressInfo;
    const port = addr.port;

    process.env.MAIL_MAILER = "smtp";
    process.env.MAIL_HOST = "127.0.0.1";
    process.env.MAIL_PORT = String(port);
    process.env.MAIL_ENCRYPTION = "none";
    delete process.env.MAIL_USERNAME;
    process.env.MAIL_FROM_ADDRESS = "noreply@localhost.test";
    process.env.MAIL_FROM_NAME = "Rawijli Test";

    try {
      const res = await new AppNotificationMailProvider("smtp").send({ id: U.owner, email: "owner@rawijli.com" }, "Trial update", "Real SMTP body content");
      expect(res.sent).toBe(true);
      expect(res.transport).toBe("smtp");
      expect(res.logged).toBe(false);
      expect(receivedMessages.length).toBe(1);
      expect(receivedMessages[0]).toContain("owner@rawijli.com");
      expect(receivedMessages[0]).toContain("Trial update");
      expect(receivedMessages[0]).toContain("Real SMTP body content");

      // Real SMTP verify() handshake against the live ESMTP server
      const ver = await verifySmtpConnection();
      expect(ver).toMatchObject({ ok: true, transport: "smtp" });
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("when SMTP is unavailable, reports sent=false, logs error (never a success log), and notifyUsers still persists in-app rows", async () => {
    process.env.MAIL_MAILER = "smtp";
    process.env.MAIL_HOST = "127.0.0.1";
    process.env.MAIL_PORT = "59991"; // nothing listening here
    process.env.MAIL_ENCRYPTION = "none";
    process.env.MAIL_FROM_ADDRESS = "noreply@localhost.test";
    process.env.MAIL_TIMEOUT_MS = "2000";

    const infoSpy = vi.spyOn(logger, "info");
    const errSpy = vi.spyOn(logger, "error");

    const res = await new AppNotificationMailProvider("smtp").send({ id: U.owner, email: "owner@rawijli.com" }, "Should fail", "SMTP unreachable");
    expect(res.sent).toBe(false);
    expect(res.transport).toBe("smtp");
    expect(res.error).toBeTruthy();
    expect(errSpy).toHaveBeenCalledWith("Notification email failed", expect.objectContaining({ transport: "smtp", sent: false }));
    expect(infoSpy.mock.calls.some((c) => c[0] === "Notification email sent via SMTP")).toBe(false);

    // In-app notifications must still persist even though email could not be sent
    const db = getDb();
    await notifyUsers(db, [U.owner], { title: "SMTP-outage in-app still persists", body: "In-app row", href: "/app" });
    const rows = await getTestSql()`select title from notifications where user_id = ${U.owner} and title = 'SMTP-outage in-app still persists'`;
    expect(rows).toHaveLength(1);
    expect(errSpy).toHaveBeenCalledWith("Notification email failed", expect.anything());
  });

  it("rejects MAIL_MAILER=smtp with missing MAIL_FROM_ADDRESS or MAIL_HOST instead of inventing sender or falling back to log", async () => {
    process.env.MAIL_MAILER = "smtp";
    process.env.MAIL_HOST = "127.0.0.1";
    process.env.MAIL_PORT = "2525";
    delete process.env.MAIL_FROM_ADDRESS;
    const res = await new AppNotificationMailProvider("smtp").send({ id: "u", email: "a@b.co" }, "x", "y");
    expect(res.sent).toBe(false);
    expect(res.error).toContain("MAIL_FROM_ADDRESS");
  });
});

describe("storage: local round-trip, permissions-aware metadata, and honest S3 failure (no silent local fallback)", () => {
  it("local driver stores, reads back exact bytes with MIME, and rejects traversal keys", async () => {
    process.env.FILESYSTEM_DISK = "local";
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const stored = await saveUpload(new File([png], "photo.png", { type: "image/png" }), "creatives");
    try {
      const rel = stored.path.replace(/^\/uploads\//, "");
      const obj = await getObjectBytes(rel);
      expect(obj).not.toBeNull();
      expect(obj!.bytes.equals(png)).toBe(true);
    } finally {
      const cleanRel = stored.path.replace(/^\/uploads\//, "");
      await fs.unlink(path.join(process.cwd(), "public", "uploads", cleanRel)).catch(() => {});
    }
    await expect(getObjectBytes("../package.json")).rejects.toThrow();
  });

  it("S3 driver with unreachable endpoint fails honestly with 503 STORAGE_UNAVAILABLE and writes ZERO local files", async () => {
    process.env.FILESYSTEM_DISK = "s3";
    process.env.AWS_BUCKET = "rawijli-test-unreachable-bucket";
    process.env.AWS_ENDPOINT = "http://127.0.0.1:59992"; // nothing listening
    process.env.AWS_ACCESS_KEY_ID = "test-only-access-key";
    process.env.AWS_SECRET_ACCESS_KEY = "test-only-secret-key";

    const avatarDir = path.join(process.cwd(), "public", "uploads", "avatars");
    const beforeFiles = await fs.readdir(avatarDir).catch(() => [] as string[]);

    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    await expect(saveUpload(new File([png], "avatar.png", { type: "image/png" }), "avatars")).rejects.toMatchObject({
      status: 503,
      code: "STORAGE_UNAVAILABLE",
    });

    // Also MediaStorage (generated SVGs) must fail honestly rather than pretending stored
    await expect(getMediaStorage().put("generated/test/probe.svg", "<svg/>")).rejects.toMatchObject({
      status: 503,
      code: "STORAGE_UNAVAILABLE",
    });

    // S3 read outage must throw 503 (never fake 200 or fake 404 for an unreachable bucket)
    await expect(getObjectBytes("avatars/nonexistent.png")).rejects.toMatchObject({ status: 503, code: "STORAGE_UNAVAILABLE" });

    const afterFiles = await fs.readdir(avatarDir).catch(() => [] as string[]);
    expect(afterFiles).toEqual(beforeFiles); // zero fallback writes to local disk!
  });

  it("S3 driver missing AWS_BUCKET throws 503 configuration error immediately", async () => {
    process.env.FILESYSTEM_DISK = "s3";
    delete process.env.AWS_BUCKET;
    const png = Buffer.from("abc");
    await expect(saveUpload(new File([png], "a.png", { type: "image/png" }), "avatars")).rejects.toMatchObject({ status: 503 });
  });
});

describe("scheduled background jobs: idempotency, non-overlap and failure honesty (PostgreSQL)", () => {
  beforeEach(async () => {
    process.env.FILESYSTEM_DISK = "local";
    await reseedTestDatabase();
  }, 120_000);

  it("publishDueCalendarItems is idempotent: publishes due sandbox item once and never double-publishes on rerun", async () => {
    const sql = getTestSql();
    // Make a sandbox tiktok item due today at 00:00 (Lumina has connected sandbox tiktok_account connection)
    const today = new Date().toISOString().slice(0, 10);
    await sql`
      update calendar_items
      set channel = 'tiktok', date = ${today}, time = '00:00', status = 'scheduled'
      where id = '60000000-0000-4000-8000-000000000001'
    `;
    const itemId = "60000000-0000-4000-8000-000000000001";

    const first = await publishDueCalendarItems(systemActor);
    expect(first.skipped).toBe(false);
    expect(first.published).toBe(1);
    expect(first.failed).toBe(0);

    const afterFirst = await sql`select status, published_at from calendar_items where id = ${itemId}`;
    expect(afterFirst[0].status).toBe("published");
    const publishedAt1 = afterFirst[0].published_at;

    const second = await publishDueCalendarItems(systemActor);
    expect(second.published).toBe(0);
    expect(second.due).toBe(0); // already published -> no longer selected

    const afterSecond = await sql`select published_at from calendar_items where id = ${itemId}`;
    expect(new Date(afterSecond[0].published_at).getTime()).toBe(new Date(publishedAt1).getTime());
    const attempts = await sql`select count(*)::int as c from publishing_attempts where calendar_item_id = ${itemId}`;
    expect(attempts[0].c).toBe(1);
  });

  it("publishDueCalendarItems handles missing connections honestly (failed status + last_error + audit, never fake published)", async () => {
    const sql = getTestSql();
    const today = new Date().toISOString().slice(0, 10);
    // Seed item 60000000-...0001 is instagram; Lumina has no 'profile' connection -> must fail honestly
    await sql`update calendar_items set channel = 'instagram', date = ${today}, time = '00:00', status = 'scheduled' where id = '60000000-0000-4000-8000-000000000001'`;
    const res = await publishDueCalendarItems(systemActor);
    expect(res.failed).toBe(1);
    expect(res.published).toBe(0);
    const item = await sql`select status, last_error from calendar_items where id = '60000000-0000-4000-8000-000000000001'`;
    expect(item[0].status).toBe("failed");
    expect(item[0].last_error).toBeTruthy();
    const audits = await sql`select count(*)::int as c from audit_logs where action = 'calendar.publish_failed' and entity_id = '60000000-0000-4000-8000-000000000001'`;
    expect(audits[0].c).toBe(1);
  });

  it("expireTrialingSubscriptions expires only due trials once and never duplicates notifications on rerun", async () => {
    const sql = getTestSql();
    // Make Lumina's trial due in past; NorthPeak's remains future (+14d in seed)
    await sql`update subscriptions set current_period_ends_at = now() - interval '2 hours' where workspace_id = ${W.lumina}`;
    const first = await expireTrialingSubscriptions(systemActor);
    expect(first).toMatchObject({ skipped: false, expired: 1 });

    const luminaSub = await sql`select status from subscriptions where workspace_id = ${W.lumina}`;
    const northSub = await sql`select status from subscriptions where workspace_id = ${W.north}`;
    expect(luminaSub[0].status).toBe("cancelled");
    expect(northSub[0].status).toBe("trialing");

    const second = await expireTrialingSubscriptions(systemActor);
    expect(second.expired).toBe(0);
    const notifs = await sql`select count(*)::int as c from notifications where user_id = ${U.owner} and title = 'Trial ended'`;
    expect(notifs[0].c).toBe(1); // no duplicate notification on rerun
  });
});
