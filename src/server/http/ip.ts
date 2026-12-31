import { BlockList, isIP } from "node:net";

/**
 * Pure, proxy-safe client IP resolution (no server-only marker so both proxy.ts and route handlers can use it).
 *
 * Trust model (`TRUSTED_PROXIES` env or explicit `trustedProxies` option):
 * - Default when unset: loopback only (`127.0.0.1, ::1`) — local reverse proxy / local dev.
 * - Explicit `""`, `"none"` or `"false"`: trust NO proxies — all X-Forwarded-For / X-Real-IP headers ignored.
 * - Comma-separated IPs and CIDRs (IPv4 or IPv6, e.g. `10.0.0.0/8, 172.16.0.5, ::1`).
 *
 * Chain resolution walks X-Forwarded-For right-to-left (closest proxy first) and returns the first
 * non-trusted IP — so client-supplied leftmost spoof entries appended ahead of a real proxy's IP are ignored.
 * When an explicit `peerIp` (immediate socket peer) is supplied and is NOT a trusted proxy, all forwarded headers are ignored.
 */

export const DEFAULT_TRUSTED_PROXIES = "127.0.0.1, ::1";

export type TrustedProxyConfig = {
  enabled: boolean;
  blockList: BlockList;
};

export function normalizeIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let ip = raw.trim();
  if (ip.startsWith("[") && ip.endsWith("]")) ip = ip.slice(1, -1);
  // Unmap IPv4-mapped IPv6 addresses (::ffff:127.0.0.1 -> 127.0.0.1) so IPv4 CIDR rules match consistently.
  const lower = ip.toLowerCase();
  if (lower.startsWith("::ffff:")) {
    const mapped = ip.slice(7);
    if (isIP(mapped) === 4) return mapped;
  }
  return isIP(ip) ? ip : null;
}

function addRuleToBlockList(bl: BlockList, rule: string) {
  const trimmed = rule.trim();
  if (!trimmed) return;
  if (trimmed.includes("/")) {
    const [addrPart, prefixPart] = trimmed.split("/");
    const addr = normalizeIp(addrPart);
    const prefix = Number(prefixPart);
    if (!addr || !Number.isInteger(prefix) || !/^\d+$/.test(prefixPart.trim())) return;
    const maxBits = isIP(addr) === 6 ? 128 : 32;
    if (prefix < 0 || prefix > maxBits) return;
    if (isIP(addr) === 6) bl.addSubnet(addr, prefix, "ipv6");
    else bl.addSubnet(addr, prefix, "ipv4");
    return;
  }
  const ip = normalizeIp(trimmed);
  if (!ip) return;
  if (isIP(ip) === 6) bl.addAddress(ip, "ipv6");
  else bl.addAddress(ip, "ipv4");
}

export function parseTrustedProxies(raw?: string | string[] | null): TrustedProxyConfig {
  const bl = new BlockList();
  if (Array.isArray(raw)) {
    for (const item of raw) addRuleToBlockList(bl, item);
    return { enabled: true, blockList: bl };
  }

  const effective = raw === undefined || raw === null ? DEFAULT_TRUSTED_PROXIES : String(raw).trim();
  const lower = effective.toLowerCase();
  if (effective === "" || lower === "none" || lower === "false" || lower === "0") {
    return { enabled: false, blockList: bl };
  }

  for (const part of effective.split(/[,\s]+/)) {
    if (part.trim()) addRuleToBlockList(bl, part.trim());
  }
  return { enabled: true, blockList: bl };
}

function blockListHas(bl: BlockList, ip: string): boolean {
  try {
    return bl.check(ip, isIP(ip) === 6 ? "ipv6" : "ipv4");
  } catch {
    return false;
  }
}

export function isTrustedProxy(ip: string | null | undefined, cfg: TrustedProxyConfig): boolean {
  if (!cfg.enabled) return false;
  const norm = normalizeIp(ip);
  if (!norm) return false;
  return blockListHas(cfg.blockList, norm);
}

export function resolveClientIp(opts: {
  forwardedFor?: string | null;
  realIp?: string | null;
  peerIp?: string | null;
  trustedProxies?: string | string[] | null;
}): string {
  const cfg = parseTrustedProxies(opts.trustedProxies);
  const peerIp = normalizeIp(opts.peerIp ?? null);

  if (!cfg.enabled) {
    return peerIp ?? "unknown";
  }

  // When immediate socket peer is explicitly known and is NOT trusted, ignore all client-supplied forwarding headers.
  if (peerIp && !isTrustedProxy(peerIp, cfg)) {
    return peerIp;
  }

  const chain = String(opts.forwardedFor ?? "")
    .split(",")
    .map((part) => normalizeIp(part))
    .filter((ip): ip is string => ip !== null);

  // Walk from nearest proxy (rightmost) toward client (leftmost): first non-trusted hop is the real client IP.
  for (let i = chain.length - 1; i >= 0; i--) {
    if (!isTrustedProxy(chain[i], cfg)) {
      return chain[i];
    }
  }

  // All XFF hops were trusted proxies (or XFF empty): allow X-Real-IP supplied by trusted proxy.
  const realIp = normalizeIp(opts.realIp);
  if (realIp && (chain.length === 0 || cfg.enabled)) {
    return realIp;
  }
  return peerIp ?? "unknown";
}
