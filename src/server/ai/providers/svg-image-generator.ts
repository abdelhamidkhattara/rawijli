import "server-only";

import { randomUUID } from "node:crypto";
import type { ImageGenerator, MediaStorage } from "../contracts";
import { phpCrc32 } from "../format";
import type { GeneratedImage } from "../types";

function escapeXmlEntQuote(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Laravel Str::limit($value, $limit, '...') with mb_strlen / mb_substr semantics. */
function strLimit(value: string, limit: number): string {
  const chars = Array.from(value);
  if (chars.length <= limit) return value;
  return chars.slice(0, limit).join("").trimEnd() + "...";
}

/** Exact port of App\Providers\Sandbox\SvgImageGenerator SVG template. */
export function renderSandboxSvg(headline: string, aspectRatio = "4:5") {
  const hue = 250 + (phpCrc32(headline) % 90);
  const safe = escapeXmlEntQuote(headline);
  const height = aspectRatio === "9:16" ? 960 : aspectRatio === "1:1" ? 540 : 675;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="540" height="${height}" viewBox="0 0 540 ${height}">` +
    `<defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="hsl(${hue} 80% 22%)"/>` +
    `<stop offset="1" stop-color="hsl(${hue + 40} 85% 62%)"/></linearGradient></defs>` +
    `<rect width="100%" height="100%" fill="url(#g)"/><circle cx="440" cy="130" r="150" fill="white" opacity=".09"/>` +
    `<text x="42" y="${height - 90}" fill="white" font-family="Arial" font-size="30" font-weight="700">${strLimit(safe, 42)}</text>` +
    `<text x="42" y="${height - 52}" fill="white" opacity=".8" font-family="Arial" font-size="15">RAWIJLI · SANDBOX GENERATED</text></svg>`;
  return { svg, hue };
}

export class SvgImageGenerator implements ImageGenerator {
  constructor(private readonly storage: MediaStorage) {}

  async generate(workspaceId: string, headline: string, aspectRatio = "4:5"): Promise<GeneratedImage> {
    const { svg, hue } = renderSandboxSvg(headline, aspectRatio);
    const path = await this.storage.put(`generated/${workspaceId}/${randomUUID()}.svg`, svg);
    return { path, hue, provider: "sandbox-svg" };
  }
}
