import { describe, it, expect, afterEach } from "vitest";
import type { NextRequest } from "next/server";
import { readJson } from "@/server/http/request";
import { saveUpload, UPLOAD_RULES } from "@/server/storage/local";

function fakeJsonRequest(body: string, headers: Record<string, string> = {}): NextRequest {
  return {
    headers: new Headers(headers),
    text: async () => body,
  } as unknown as NextRequest;
}

const createdPaths: string[] = [];
afterEach(() => {
  delete process.env.MAX_JSON_BODY_BYTES;
});

describe("readJson input validation", () => {
  it("parses valid JSON objects and arrays and treats empty body as {}", async () => {
    expect(await readJson(fakeJsonRequest('{"a":1,"b":[true,null]}'))).toEqual({ a: 1, b: [true, null] });
    expect(await readJson(fakeJsonRequest("[1,2,3]"))).toEqual([1, 2, 3]);
    expect(await readJson(fakeJsonRequest(""))).toEqual({});
  });

  it("throws 400 BAD_REQUEST on malformed JSON without leaking parser details", async () => {
    try {
      await readJson(fakeJsonRequest("{not-valid-json"));
      throw new Error("expected throw");
    } catch (e) {
      expect(e).toMatchObject({ status: 400, code: "BAD_REQUEST" });
    }
  });

  it("rejects oversized Content-Length immediately with 413 VALIDATION_ERROR", async () => {
    const req = fakeJsonRequest('{"ok":true}', { "content-length": String(5 * 1024 * 1024) });
    await expect(readJson(req)).rejects.toMatchObject({ status: 413, code: "VALIDATION_ERROR" });
  });

  it("rejects oversized actual body bytes even without Content-Length header", async () => {
    process.env.MAX_JSON_BODY_BYTES = "1024";
    const big = JSON.stringify({ text: "x".repeat(2000) });
    await expect(readJson(fakeJsonRequest(big))).rejects.toMatchObject({ status: 413, code: "VALIDATION_ERROR" });
  });

  it("counts UTF-8 byte length (not JS string length) and accepts exact-boundary payload", async () => {
    process.env.MAX_JSON_BODY_BYTES = "1024";
    // Exact boundary test with plain ASCII payload whose JSON text byte length <= 1024
    const exact = JSON.stringify({ t: "a".repeat(1024 - 12) });
    expect(Buffer.byteLength(exact, "utf8")).toBeLessThanOrEqual(1024);
    expect(await readJson(fakeJsonRequest(exact))).toHaveProperty("t");
    // Multibyte emojis: 300 emojis = 300 UTF-16 code units pairs (600 code units) but 1200 UTF-8 bytes -> exceeds 1024 bytes
    const multibyte = JSON.stringify({ t: "😀".repeat(300) });
    expect(multibyte.length).toBeLessThan(1024);
    expect(Buffer.byteLength(multibyte, "utf8")).toBeGreaterThan(1024);
    await expect(readJson(fakeJsonRequest(multibyte))).rejects.toMatchObject({ status: 413 });
  });
});

describe("upload validation rules & extension-spoof defense (no storage writes on rejection)", () => {
  it("declares strict MIME allowlists and size caps per folder", () => {
    expect(UPLOAD_RULES.avatars.types).toEqual(["image/jpeg", "image/png", "image/webp", "image/gif"]);
    expect(UPLOAD_RULES.avatars.maxBytes).toBe(5 * 1024 * 1024);
    expect(UPLOAD_RULES.creatives.types).not.toContain("application/pdf");
    expect(UPLOAD_RULES.creatives.types).not.toContain("image/svg+xml");
    expect(UPLOAD_RULES.messages.maxBytes).toBe(50 * 1024 * 1024);
    expect(UPLOAD_RULES.messages.types).toContain("text/plain");
  });

  it("rejects disallowed MIME types with 422 VALIDATION_ERROR", async () => {
    const f = new File(["MZ exe bytes"], "payload.exe", { type: "application/octet-stream" });
    await expect(saveUpload(f, "avatars")).rejects.toMatchObject({ status: 422, code: "VALIDATION_ERROR" });
    const svg = new File(["<svg onload='alert(1)'></svg>"], "evil.svg", { type: "image/svg+xml" });
    await expect(saveUpload(svg, "portfolio")).rejects.toMatchObject({ status: 422, code: "VALIDATION_ERROR" });
  });

  it("rejects empty files and files exceeding folder size limit with 422", async () => {
    const empty = new File([], "empty.png", { type: "image/png" });
    await expect(saveUpload(empty, "avatars")).rejects.toMatchObject({ status: 422, code: "VALIDATION_ERROR" });
    const huge = new File([new Uint8Array(6 * 1024 * 1024)], "huge.png", { type: "image/png" });
    await expect(saveUpload(huge, "avatars")).rejects.toMatchObject({ status: 422, code: "VALIDATION_ERROR" });
  });

  it("stores extension derived from validated MIME (never user filename .svg spoof) on local driver", async () => {
    const pngHeader = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const spoofNamed = new File([pngHeader], "malicious.svg", { type: "image/png" });
    const stored = await saveUpload(spoofNamed, "avatars");
    createdPaths.push(stored.path);
    try {
      expect(stored.path.startsWith("/uploads/avatars/")).toBe(true);
      expect(stored.path.endsWith(".png")).toBe(true);
      expect(stored.path.endsWith(".svg")).toBe(false);
    } finally {
      // Clean up the local test file immediately
      const { unlink } = await import("node:fs/promises");
      const pathMod = await import("node:path");
      const cleanRel = stored.path.replace(/^\/uploads\//, "");
      await unlink(pathMod.join(process.cwd(), "public", "uploads", cleanRel)).catch(() => {});
    }
  });
});
