import "server-only";

import bcrypt from "bcryptjs";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const BCRYPT_PREFIXES = ["$2a$", "$2b$", "$2y$"];

export function isBcryptHash(hash: string) {
  return BCRYPT_PREFIXES.some((p) => hash.startsWith(p));
}

export async function hashPassword(password: string): Promise<string> {
  const salt = await bcrypt.genSalt(12);
  return bcrypt.hash(password, salt);
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (!storedHash) return false;
  if (isBcryptHash(storedHash)) {
    // Laravel uses $2y$ bcrypt hashes; bcryptjs accepts $2a/$2b, so normalize prefix.
    const normalized = storedHash.startsWith("$2y$") ? `$2a$${storedHash.slice(4)}` : storedHash;
    return bcrypt.compare(password, normalized);
  }
  // Support a simple scrypt format: scrypt$N$r$p$saltBase64$hashBase64
  if (storedHash.startsWith("scrypt$")) {
    const [, nStr, rStr, pStr, saltB64, hashB64] = storedHash.split("$");
    const N = Number(nStr);
    const r = Number(rStr);
    const p = Number(pStr);
    if (!N || !r || !p || !saltB64 || !hashB64) return false;
    const salt = Buffer.from(saltB64, "base64");
    const expected = Buffer.from(hashB64, "base64");
    const actual = scryptSync(password, salt, expected.length, { N, r, p });
    return timingSafeEqual(actual, expected);
  }
  return false;
}

export function needsRehash(storedHash: string): boolean {
  // Rehash legacy Laravel ($2y$) or lower-cost hashes once to bcrypt cost 12.
  // bcryptjs emits $2b$12$ hashes, so accept $2a/$2b at cost 12 as current to avoid rehashing on every login.
  return isBcryptHash(storedHash) && !/^\$2[ab]\$12\$/.test(storedHash);
}

export function generateOpaqueToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}
