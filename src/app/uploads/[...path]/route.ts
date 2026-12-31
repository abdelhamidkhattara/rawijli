import { connection, NextRequest, NextResponse } from "next/server";
import path from "node:path";
import { isAppError } from "@/server/http/errors";
import { getObjectBytes } from "@/server/storage/backend";

const MIME: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".csv": "text/csv; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

function notFound() {
  return new NextResponse("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
}

export async function GET(_request: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  await connection();
  const { path: parts } = await params;
  if (!Array.isArray(parts) || parts.length === 0) return notFound();
  if (parts.some((p) => !p || p === "." || p === ".." || p.includes("/") || p.includes("\\") || p.includes("\0") || p.includes(":"))) {
    return notFound();
  }

  const rel = parts.join("/");
  const ext = path.extname(rel).toLowerCase();
  const fallbackType = MIME[ext] ?? "application/octet-stream";

  try {
    const obj = await getObjectBytes(rel);
    if (!obj) return notFound();
    const type = obj.contentType && obj.contentType !== "application/octet-stream" ? obj.contentType : fallbackType;
    const headers: Record<string, string> = {
      "Content-Type": type,
      "Content-Length": String(obj.bytes.byteLength),
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    };
    // Extra defense on generated SVG documents when opened directly (bytes unchanged).
    if (type === "image/svg+xml") headers["Content-Security-Policy"] = "sandbox";
    return new NextResponse(new Uint8Array(obj.bytes), { status: 200, headers });
  } catch (err) {
    if (isAppError(err) && err.status === 503) {
      return NextResponse.json({ message: err.message, code: err.code }, { status: 503 });
    }
    return notFound();
  }
}
