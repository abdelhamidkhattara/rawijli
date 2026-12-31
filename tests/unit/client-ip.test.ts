import { describe, it, expect } from "vitest";
import { normalizeIp, parseTrustedProxies, isTrustedProxy, resolveClientIp, DEFAULT_TRUSTED_PROXIES } from "@/server/http/ip";

describe("trusted proxy & X-Forwarded-For handling", () => {
  it("normalizes IPv4, IPv6 and IPv4-mapped IPv6, rejects non-IPs", () => {
    expect(normalizeIp(" 127.0.0.1 ")).toBe("127.0.0.1");
    expect(normalizeIp("::ffff:127.0.0.1")).toBe("127.0.0.1");
    expect(normalizeIp("[::1]")).toBe("::1");
    expect(normalizeIp("not-an-ip")).toBeNull();
    expect(normalizeIp("999.1.1.1")).toBeNull();
    expect(normalizeIp("1.2.3.4; DROP TABLE users")).toBeNull();
    expect(normalizeIp("")).toBeNull();
    expect(normalizeIp(null)).toBeNull();
  });

  it("matches IPv4 and IPv6 CIDR ranges via BlockList", () => {
    const cfg = parseTrustedProxies("10.0.0.0/8, 172.16.0.0/12, 192.168.1.5, ::1, fd00::/8");
    expect(isTrustedProxy("10.20.30.40", cfg)).toBe(true);
    expect(isTrustedProxy("11.0.0.1", cfg)).toBe(false);
    expect(isTrustedProxy("172.20.1.1", cfg)).toBe(true);
    expect(isTrustedProxy("172.32.1.1", cfg)).toBe(false);
    expect(isTrustedProxy("192.168.1.5", cfg)).toBe(true);
    expect(isTrustedProxy("192.168.1.6", cfg)).toBe(false);
    expect(isTrustedProxy("::1", cfg)).toBe(true);
    expect(isTrustedProxy("::ffff:10.1.2.3", cfg)).toBe(true);
    expect(isTrustedProxy("fd12::1", cfg)).toBe(true);
  });

  it("uses loopback-only trusted proxies by default (never public or RFC1918 ranges)", () => {
    expect(DEFAULT_TRUSTED_PROXIES).toContain("127.0.0.1");
    expect(DEFAULT_TRUSTED_PROXIES).toContain("::1");
    const cfg = parseTrustedProxies(undefined);
    expect(isTrustedProxy("127.0.0.1", cfg)).toBe(true);
    expect(isTrustedProxy("10.0.0.1", cfg)).toBe(false);
    expect(isTrustedProxy("203.0.113.1", cfg)).toBe(false);
  });

  it("walks XFF right-to-left and ignores spoofed leftmost entries", () => {
    // Real client 203.0.113.50 connected to trusted proxy 127.0.0.1; attacker injected 198.51.100.99 on the left.
    const ip = resolveClientIp({
      forwardedFor: "198.51.100.99, 203.0.113.50",
      peerIp: "127.0.0.1",
    });
    expect(ip).toBe("203.0.113.50");
  });

  it("skips trailing trusted proxy hops in XFF and returns nearest untrusted client", () => {
    const ip = resolveClientIp({
      forwardedFor: "203.0.113.10, 10.0.0.5",
      peerIp: "10.0.0.9",
      trustedProxies: "127.0.0.1, 10.0.0.0/8",
    });
    expect(ip).toBe("203.0.113.10");
  });

  it("ignores ALL forwarded headers when immediate peer IP is NOT a trusted proxy", () => {
    const ip = resolveClientIp({
      forwardedFor: "1.2.3.4",
      realIp: "5.6.7.8",
      peerIp: "198.51.100.77",
      trustedProxies: "10.0.0.0/8",
    });
    expect(ip).toBe("198.51.100.77");
  });

  it("ignores ALL forwarded headers when TRUSTED_PROXIES is explicitly empty", () => {
    expect(
      resolveClientIp({
        forwardedFor: "1.2.3.4",
        realIp: "5.6.7.8",
        peerIp: "127.0.0.1",
        trustedProxies: "",
      }),
    ).toBe("127.0.0.1");
    expect(
      resolveClientIp({
        forwardedFor: "1.2.3.4",
        peerIp: "10.1.2.3",
        trustedProxies: "false",
      }),
    ).toBe("10.1.2.3");
  });

  it("falls back to X-Real-IP when all XFF entries are trusted proxies or XFF is empty/invalid", () => {
    expect(
      resolveClientIp({
        forwardedFor: "127.0.0.1",
        realIp: "203.0.113.88",
        peerIp: "127.0.0.1",
      }),
    ).toBe("203.0.113.88");
    expect(
      resolveClientIp({
        forwardedFor: "garbage, not-ip",
        realIp: "203.0.113.89",
        peerIp: "127.0.0.1",
      }),
    ).toBe("203.0.113.89");
    expect(resolveClientIp({ forwardedFor: "", peerIp: "127.0.0.1", realIp: null })).toBe("127.0.0.1");
    expect(resolveClientIp({})).toBe("unknown");
  });

  it("ignores invalid TRUSTED_PROXIES entries rather than trusting garbage", () => {
    const cfg = parseTrustedProxies("10.0.0.0/99, nonsense, 10.1.0.0/16");
    expect(isTrustedProxy("10.1.5.5", cfg)).toBe(true);
    expect(isTrustedProxy("10.2.5.5", cfg)).toBe(false);
  });
});
