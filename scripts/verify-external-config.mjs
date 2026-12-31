/**
 * Production readiness verification for Email and Storage configuration.
 * Performs REAL checks only — never simulates or claims external success:
 * - Email: MAIL_MAILER=log -> reports local log-only mode (ok=true, externalDelivery=false).
 *          MAIL_MAILER=smtp -> real nodemailer transporter.verify() handshake against MAIL_HOST:MAIL_PORT.
 * - Storage: FILESYSTEM_DISK=local -> writes+reads+deletes a real temp probe file in upload root.
 *            FILESYSTEM_DISK=s3 -> real S3 HeadBucketCommand against configured AWS_BUCKET / endpoint.
 * Exits 0 only if all configured checks succeed; exits 1 on any failure (safe for CI / deploy gates).
 */
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import nodemailer from "nodemailer";
import { S3Client, HeadBucketCommand } from "@aws-sdk/client-s3";

// Load .env.local without overriding already-defined process env (secrets never printed).
const envLocalPath = path.resolve(process.cwd(), ".env.local");
if (fs && (await fs.stat(envLocalPath).catch(() => null))) {
  const txt = await fs.readFile(envLocalPath, "utf8");
  for (const line of txt.split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && typeof process.env[m[1]] === "undefined") process.env[m[1]] = m[2];
  }
}

const report = { mail: null, storage: null };
let okAll = true;

// ---- Mail check ----
const mailer = (process.env.MAIL_MAILER || "log").trim().toLowerCase();
if (mailer === "log") {
  report.mail = { ok: true, mode: "log", externalDelivery: false, note: "Emails are written to server logs (local development only)." };
} else if (mailer === "smtp") {
  const host = (process.env.MAIL_HOST || "").trim();
  const port = Number(process.env.MAIL_PORT || 587);
  const enc = (process.env.MAIL_ENCRYPTION || "").trim().toLowerCase();
  const from = (process.env.MAIL_FROM_ADDRESS || "").trim();
  if (!host || !Number.isInteger(port) || !from) {
    okAll = false;
    report.mail = { ok: false, mode: "smtp", error: "Missing MAIL_HOST, valid MAIL_PORT or MAIL_FROM_ADDRESS" };
  } else {
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure: enc === "ssl",
      requireTLS: enc === "tls",
      ...(process.env.MAIL_USERNAME ? { auth: { user: process.env.MAIL_USERNAME, pass: process.env.MAIL_PASSWORD || "" } } : {}),
      connectionTimeout: Number(process.env.MAIL_TIMEOUT_MS || 10_000),
      greetingTimeout: Number(process.env.MAIL_TIMEOUT_MS || 10_000),
      socketTimeout: Number(process.env.MAIL_TIMEOUT_MS || 10_000) * 2,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    try {
      await transporter.verify();
      report.mail = { ok: true, mode: "smtp", verified: true, host, port, note: "SMTP handshake and authentication verified (no test email sent)." };
    } catch (err) {
      okAll = false;
      let msg = err instanceof Error ? err.message : String(err);
      if (process.env.MAIL_PASSWORD) msg = msg.split(process.env.MAIL_PASSWORD).join("***");
      report.mail = { ok: false, mode: "smtp", verified: false, error: msg.slice(0, 300) };
    } finally {
      transporter.close();
    }
  }
} else {
  okAll = false;
  report.mail = { ok: false, mode: mailer, error: `Unsupported MAIL_MAILER=${mailer}` };
}

// ---- Storage check ----
const disk = (process.env.FILESYSTEM_DISK || process.env.STORAGE_DRIVER || "local").trim().toLowerCase();
if (disk === "local" || disk === "public") {
  const root = process.env.UPLOAD_LOCAL_ROOT ? path.resolve(process.env.UPLOAD_LOCAL_ROOT) : path.resolve(process.cwd(), "public", "uploads");
  const probeRel = `.storage-check-${crypto.randomUUID()}.tmp`;
  const probeFull = path.join(root, probeRel);
  try {
    await fs.mkdir(root, { recursive: true });
    const payload = Buffer.from("rawijli-storage-probe");
    await fs.writeFile(probeFull, payload);
    const readBack = await fs.readFile(probeFull);
    if (!readBack.equals(payload)) throw new Error("Readback mismatch");
    await fs.unlink(probeFull);
    report.storage = { ok: true, mode: "local", root, writable: true };
  } catch (err) {
    okAll = false;
    report.storage = { ok: false, mode: "local", error: err instanceof Error ? err.message.slice(0, 200) : "write failed" };
    await fs.unlink(probeFull).catch(() => {});
  }
} else if (disk === "s3") {
  const bucket = (process.env.AWS_BUCKET || process.env.S3_BUCKET || "").trim();
  const endpoint = (process.env.AWS_ENDPOINT || process.env.S3_ENDPOINT || "").trim() || undefined;
  if (!bucket) {
    okAll = false;
    report.storage = { ok: false, mode: "s3", error: "AWS_BUCKET is not set" };
  } else {
    const client = new S3Client({
      region: process.env.AWS_DEFAULT_REGION || process.env.S3_REGION || "us-east-1",
      ...(endpoint ? { endpoint } : {}),
      forcePathStyle: endpoint ? (process.env.AWS_USE_PATH_STYLE_ENDPOINT || "true") !== "false" : false,
      ...(process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY
        ? { credentials: { accessKeyId: process.env.AWS_ACCESS_KEY_ID, secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY } }
        : {}),
      maxAttempts: 1,
      requestHandler: { connectionTimeout: 5000, requestTimeout: 10000 },
    });
    try {
      await client.send(new HeadBucketCommand({ Bucket: bucket }));
      report.storage = { ok: true, mode: "s3", bucketReachable: true, note: "HeadBucket succeeded (no objects written)." };
    } catch (err) {
      okAll = false;
      report.storage = { ok: false, mode: "s3", bucketReachable: false, error: (err instanceof Error ? err.name : "S3Error") };
    }
  }
} else {
  okAll = false;
  report.storage = { ok: false, mode: disk, error: `Unsupported FILESYSTEM_DISK=${disk}` };
}

console.log(JSON.stringify({ ok: okAll, ...report }, null, 2));
process.exit(okAll ? 0 : 1);
