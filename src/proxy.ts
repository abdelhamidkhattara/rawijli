import { NextResponse, type NextRequest } from "next/server";
import { resolveClientIp } from "@/server/http/ip";

const API_429_HEADERS = {
  "Retry-After": "60",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

// Mirrors legacy React SPA catch-all route (`* -> <Navigate to="/" replace />`) at the HTTP edge.
const STATIC_PAGES = new Set([
  "/",
  "/login",
  "/register",
  "/pricing",
  "/freelancers",
  "/app",
  "/app/ads",
  "/app/approvals",
  "/app/calendar",
  "/app/connections",
  "/app/contracts",
  "/app/copilot",
  "/app/jobs",
  "/app/marketplace",
  "/app/messages",
  "/app/settings",
  "/app/team",
  "/pro",
  "/pro/contracts",
  "/pro/deliverables",
  "/pro/jobs",
  "/pro/messages",
  "/pro/profile",
  "/admin",
  "/admin/disputes",
  "/admin/users",
  "/admin/vetting",
]);

const DYNAMIC_PAGE_PATTERNS = [
  /^\/freelancers\/[^/]+$/,
  /^\/app\/marketplace\/[^/]+$/,
];

// Route handlers / non-page endpoints keep their own response codes (404 JSON, binary, redirects).
const NON_PAGE_PREFIX = /^\/(api|_next|storage|uploads|brand)(\/|$)/;
const NON_PAGE_EXACT = new Set(["/up", "/favicon.ico", "/robots.txt", "/sitemap.xml"]);

export async function proxy(request: NextRequest) {
  const rawPath = request.nextUrl.pathname;

  // Global shared Redis rate limit across all /api routes (per-IP ceiling using trusted-proxy IP resolution).
  if (rawPath === "/api" || rawPath.startsWith("/api/")) {
    const { checkRateLimit, getApiGlobalIpLimit } = await import("@/server/http/rate-limit");
    const ipLimit = getApiGlobalIpLimit();
    if (ipLimit > 0) {
      const ip = resolveClientIp({
        forwardedFor: request.headers.get("x-forwarded-for"),
        realIp: request.headers.get("x-real-ip"),
        trustedProxies: process.env.TRUSTED_PROXIES,
      });
      const check = await checkRateLimit(`api:ip:${ip}`, ipLimit, 60_000);
      if (!check.allowed) {
        return NextResponse.json(
          { message: "Too many requests", code: "RATE_LIMITED" },
          { status: 429, headers: { ...API_429_HEADERS, "Retry-After": String(check.retryAfterSeconds) } },
        );
      }
    }
    return NextResponse.next();
  }

  if (NON_PAGE_PREFIX.test(rawPath) || NON_PAGE_EXACT.has(rawPath)) {
    return NextResponse.next();
  }

  const clean = rawPath !== "/" && rawPath.endsWith("/") ? rawPath.slice(0, -1) : rawPath;
  const isKnownPage = STATIC_PAGES.has(clean) || DYNAMIC_PAGE_PATTERNS.some((re) => re.test(clean));
  if (isKnownPage) {
    return NextResponse.next();
  }

  const target = new URL("/", request.url);
  return NextResponse.redirect(target, 307);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image).*)"],
};
