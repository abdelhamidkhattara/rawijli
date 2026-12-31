/**
 * Pure crypto helpers for Laravel -> Next cutover (plain Node crypto, no external deps, no server-only marker).
 *
 * - Laravel Crypt payload: base64(JSON { iv: base64, value: base64, mac: hex, tag: "" })
 *   MAC = HMAC-SHA256(key, ivBase64 + valueBase64) — MAC computed over the BASE64 STRINGS, verified timing-safe BEFORE decrypt.
 * - Next token format (src/server/crypto/secrets.ts): AES-256-GCM, key = SHA256("rawijli:token:" + secret),
 *   output "v1.<iv.base64url>.<tag.base64url>.<ciphertext.base64url>".
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export function parseLaravelAppKey(appKeyRaw, cipher = "AES-256-CBC") {
  const raw = String(appKeyRaw || "").trim();
  if (!raw) throw new Error("LARAVEL_APP_KEY is missing (required to decrypt Laravel Crypt tokens)");
  const key = raw.startsWith("base64:") ? Buffer.from(raw.slice("base64:".length), "base64") : Buffer.from(raw, "utf8");
  const expected = cipher === "AES-128-CBC" ? 16 : 32;
  if (key.length !== expected) {
    throw new Error(`Laravel APP_KEY decoded to ${key.length} bytes; expected ${expected} bytes for ${cipher}`);
  }
  return key;
}

export function decryptLaravelPayload(payloadB64, appKey, cipher = "AES-256-CBC") {
  const key = parseLaravelAppKey(appKey, cipher);
  let decoded;
  try {
    decoded = JSON.parse(Buffer.from(String(payloadB64), "base64").toString("utf8"));
  } catch {
    throw new Error("Laravel payload is not valid base64 JSON");
  }
  const { iv, value, mac } = decoded || {};
  if (typeof iv !== "string" || typeof value !== "string" || typeof mac !== "string" || !iv || !value || !mac) {
    throw new Error("Laravel payload missing iv/value/mac fields");
  }
  const expectedMac = createHmac("sha256", key).update(iv + value, "utf8").digest("hex");
  const a = Buffer.from(expectedMac, "hex");
  let b;
  try { b = Buffer.from(mac, "hex"); } catch { throw new Error("Invalid MAC hex"); }
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    throw new Error("Laravel MAC verification failed (wrong APP_KEY or tampered ciphertext)");
  }

  const algo = cipher === "AES-128-CBC" ? "aes-128-cbc" : "aes-256-cbc";
  const decipher = createDecipheriv(algo, key, Buffer.from(iv, "base64"));
  const plain = Buffer.concat([decipher.update(Buffer.from(value, "base64")), decipher.final()]).toString("utf8");
  // Laravel Crypt::encrypt (serialize=true) wraps strings as s:LEN:"..."; unwrap only exact string serialization safely.
  const serMatch = /^s:(\d+):"([\s\S]*)";$/.exec(plain);
  if (serMatch && Buffer.byteLength(serMatch[2], "utf8") === Number(serMatch[1])) return serMatch[2];
  return plain;
}

/** Exact Laravel Encrypter encrypt format (used to build authentic legacy fixtures for rehearsal). */
export function encryptLaravelPayloadForFixture(plainText, appKey, cipher = "AES-256-CBC") {
  const key = parseLaravelAppKey(appKey, cipher);
  const algo = cipher === "AES-128-CBC" ? "aes-128-cbc" : "aes-256-cbc";
  const iv = randomBytes(16);
  const ivB64 = iv.toString("base64");
  const cipherObj = createCipheriv(algo, key, iv);
  const ct = Buffer.concat([cipherObj.update(String(plainText), "utf8"), cipherObj.final()]);
  const valueB64 = ct.toString("base64");
  const mac = createHmac("sha256", key).update(ivB64 + valueB64, "utf8").digest("hex");
  return Buffer.from(JSON.stringify({ iv: ivB64, value: valueB64, mac, tag: "" }), "utf8").toString("base64");
}

function nextKey(secret) {
  const s = String(secret || "").trim();
  if (!s) throw new Error("TOKEN_ENCRYPTION_KEY (or fallback secret) is required for Next token encryption");
  return createHash("sha256").update(`rawijli:token:${s}`).digest();
}

export function encryptNextSecret(plain, secret) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", nextKey(secret), iv);
  const encrypted = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), encrypted.toString("base64url")].join(".");
}

export function decryptNextSecret(payload, secret) {
  try {
    const [version, ivB64, tagB64, dataB64] = String(payload || "").split(".");
    if (version !== "v1" || !ivB64 || !tagB64 || !dataB64) return null;
    const decipher = createDecipheriv("aes-256-gcm", nextKey(secret), Buffer.from(ivB64, "base64url"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(dataB64, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
