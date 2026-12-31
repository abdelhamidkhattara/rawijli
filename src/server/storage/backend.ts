import "server-only";

import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import path from "node:path";
import { AppError } from "@/server/http/errors";
import { logger } from "@/server/logger";

export type StorageDriverName = "local" | "s3";

/** FILESYSTEM_DISK ('local' default, Laravel-compatible) or STORAGE_DRIVER alias. */
export function getStorageDriverName(): StorageDriverName {
  const raw = (process.env.FILESYSTEM_DISK || process.env.STORAGE_DRIVER || "local").trim().toLowerCase();
  if (raw === "local" || raw === "public") return "local";
  if (raw === "s3") return "s3";
  throw new AppError({
    message: `Unsupported storage driver (FILESYSTEM_DISK=${raw}). Use 'local' or 's3'.`,
    status: 500,
    code: "INTERNAL_ERROR",
  });
}

export function getLocalUploadRoot(): string {
  const custom = process.env.UPLOAD_LOCAL_ROOT?.trim();
  return custom ? path.resolve(custom) : path.resolve(process.cwd(), "public", "uploads");
}

/** Strict relative key validation shared by local and S3 operations (blocks traversal, backslashes, NULs). */
export function assertSafeRelKey(relRaw: string): string {
  const rel = String(relRaw ?? "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!rel || rel.length > 1024 || rel.includes("\0")) throw new Error("Invalid storage path");
  for (const seg of rel.split("/")) {
    if (!seg || seg === "." || seg === ".." || seg.includes(":")) throw new Error("Invalid storage path");
  }
  return rel;
}

export function localFullPathForKey(relRaw: string): string {
  const clean = assertSafeRelKey(relRaw);
  const root = getLocalUploadRoot();
  const full = path.resolve(root, clean);
  if (!full.startsWith(root + path.sep)) throw new Error("Invalid storage path");
  return full;
}

type S3ResolvedConfig = {
  bucket: string;
  region: string;
  endpoint?: string;
  forcePathStyle: boolean;
  credentials?: { accessKeyId: string; secretAccessKey: string };
  keyPrefix: string;
};

declare global {
  var __rawijliS3Client: S3Client | undefined;
  var __rawijliS3ClientSignature: string | undefined;
}

export function getS3Config(): S3ResolvedConfig {
  const bucket = (process.env.AWS_BUCKET || process.env.S3_BUCKET || "").trim();
  if (!bucket || !/^[a-z0-9][a-z0-9.-]{1,62}$/i.test(bucket)) {
    throw new AppError({
      message: "Object storage is not configured (set a valid AWS_BUCKET for FILESYSTEM_DISK=s3).",
      status: 503,
      code: "STORAGE_UNAVAILABLE",
      expose: true,
    });
  }
  const region = (process.env.AWS_DEFAULT_REGION || process.env.S3_REGION || "us-east-1").trim() || "us-east-1";
  const endpointRaw = (process.env.AWS_ENDPOINT || process.env.S3_ENDPOINT || "").trim();
  let endpoint: string | undefined;
  if (endpointRaw) {
    try {
      const u = new URL(endpointRaw);
      if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("bad protocol");
      endpoint = endpointRaw.replace(/\/+$/, "");
    } catch {
      throw new AppError({
        message: "Object storage endpoint URL is invalid (AWS_ENDPOINT).",
        status: 503,
        code: "STORAGE_UNAVAILABLE",
        expose: true,
      });
    }
  }

  const accessKeyId = (process.env.AWS_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = (process.env.AWS_SECRET_ACCESS_KEY || "").trim();
  if ((accessKeyId && !secretAccessKey) || (!accessKeyId && secretAccessKey)) {
    throw new AppError({
      message: "Object storage credentials are incomplete (set both AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY).",
      status: 503,
      code: "STORAGE_UNAVAILABLE",
      expose: true,
    });
  }

  const pathStyleRaw = (process.env.AWS_USE_PATH_STYLE_ENDPOINT || "").trim().toLowerCase();
  const forcePathStyle = pathStyleRaw === "true" || pathStyleRaw === "1" ? true : pathStyleRaw === "false" || pathStyleRaw === "0" ? false : Boolean(endpoint);

  const rawPrefix = (process.env.S3_KEY_PREFIX || "").trim().replace(/^\/+|\/+$/g, "");
  const keyPrefix = rawPrefix ? `${assertSafeRelKey(rawPrefix)}/` : "";

  return {
    bucket,
    region,
    ...(endpoint ? { endpoint } : {}),
    forcePathStyle,
    ...(accessKeyId && secretAccessKey ? { credentials: { accessKeyId, secretAccessKey } } : {}),
    keyPrefix,
  };
}

export function getS3Client(): S3Client {
  const cfg = getS3Config();
  const sig = JSON.stringify({
    region: cfg.region,
    endpoint: cfg.endpoint ?? null,
    forcePathStyle: cfg.forcePathStyle,
    ak: cfg.credentials?.accessKeyId ?? null,
    sk: cfg.credentials ? "set" : null,
  });
  if (!globalThis.__rawijliS3Client || globalThis.__rawijliS3ClientSignature !== sig) {
    globalThis.__rawijliS3Client = new S3Client({
      region: cfg.region,
      ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}),
      forcePathStyle: cfg.forcePathStyle,
      ...(cfg.credentials ? { credentials: cfg.credentials } : {}),
      // Bound network waits so an unreachable S3 endpoint fails fast and honestly instead of hanging requests.
      maxAttempts: 2,
      requestHandler: {
        connectionTimeout: 5_000,
        requestTimeout: 20_000,
      },
    });
    globalThis.__rawijliS3ClientSignature = sig;
  }
  return globalThis.__rawijliS3Client;
}

function toS3Key(rel: string): string {
  const cfg = getS3Config();
  return `${cfg.keyPrefix}uploads/${assertSafeRelKey(rel)}`;
}

/** Uploads bytes to active storage (local disk or S3). Never falls back silently to local when S3 fails. */
export async function putObjectBytes(relKey: string, bytes: Buffer, contentType: string): Promise<void> {
  const driver = getStorageDriverName();
  if (driver === "local") {
    const { mkdir, writeFile } = await import("node:fs/promises");
    const full = localFullPathForKey(relKey);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, bytes);
    return;
  }

  const clean = assertSafeRelKey(relKey);
  const cfg = getS3Config();
  const key = toS3Key(clean);
  try {
    await getS3Client().send(
      new PutObjectCommand({
        Bucket: cfg.bucket,
        Key: key,
        Body: bytes,
        ContentLength: bytes.byteLength,
        ContentType: contentType || "application/octet-stream",
        CacheControl: "private, max-age=3600",
      }),
    );
  } catch (err) {
    logger.error("S3 object upload failed", {
      driver: "s3",
      key,
      error: err instanceof Error ? err.name : "UnknownError",
    });
    throw new AppError({
      message: "Object storage upload failed. The file was not stored.",
      status: 503,
      code: "STORAGE_UNAVAILABLE",
      expose: true,
    });
  }
}

export type StoredObjectData = { bytes: Buffer; contentType: string | null };

/** Reads object bytes from active storage. Returns null only when the object genuinely does not exist (404). */
export async function getObjectBytes(relKey: string): Promise<StoredObjectData | null> {
  const driver = getStorageDriverName();
  if (driver === "local") {
    const full = localFullPathForKey(relKey);
    try {
      const { readFile, stat } = await import("node:fs/promises");
      const info = await stat(full);
      if (!info.isFile()) return null;
      const buf = await readFile(full);
      return { bytes: buf, contentType: null };
    } catch {
      return null;
    }
  }

  const clean = assertSafeRelKey(relKey);
  const cfg = getS3Config();
  const key = toS3Key(clean);
  try {
    const out = await getS3Client().send(new GetObjectCommand({ Bucket: cfg.bucket, Key: key }));
    if (!out.Body) return null;
    const bytes = Buffer.from(await out.Body.transformToByteArray());
    return { bytes, contentType: out.ContentType ?? null };
  } catch (err) {
    const e = err as { name?: string; $metadata?: { httpStatusCode?: number } } | null;
    const status = e?.$metadata?.httpStatusCode;
    if (e?.name === "NoSuchKey" || e?.name === "NotFound" || status === 404) return null;
    logger.error("S3 object read failed", { driver: "s3", key, error: e?.name ?? "UnknownError" });
    throw new AppError({
      message: "Object storage is temporarily unavailable.",
      status: 503,
      code: "STORAGE_UNAVAILABLE",
      expose: true,
    });
  }
}

/** Best-effort object deletion after DB commit — logs failure honestly, never claims deleted on error. */
export async function deleteObjectByRel(relKey: string): Promise<void> {
  try {
    const clean = assertSafeRelKey(relKey);
    if (getStorageDriverName() === "local") {
      const { unlink } = await import("node:fs/promises");
      await unlink(localFullPathForKey(clean));
      return;
    }
    const cfg = getS3Config();
    await getS3Client().send(new DeleteObjectCommand({ Bucket: cfg.bucket, Key: toS3Key(clean) }));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT") return; // local file already gone — nothing left to delete
    logger.warn("Object storage delete failed (orphan object may remain)", {
      driver: getStorageDriverName(),
      error: err instanceof Error ? err.name : "UnknownError",
    });
  }
}
