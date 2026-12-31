import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR || ".next",
  poweredByHeader: false,
  cacheComponents: true,
  partialPrefetching: true,
  serverExternalPackages: ["ioredis", "bullmq"],
  webpack(config, { nextRuntime, webpack }) {
    // Next dev also compiles instrumentation.ts in the Edge compiler, where webpack traces dynamic
    // imports even behind `process.env.NEXT_RUNTIME !== "nodejs"` guards. The Node-only bootstrap lives
    // in instrumentation-node.ts and never executes in Edge — exclude that single module from Edge
    // bundles so ioredis/bullmq/nodemailer/stream never enter the Edge graph.
    if (nextRuntime === "edge") {
      config.plugins = config.plugins || [];
      config.plugins.push(
        new webpack.IgnorePlugin({
          resourceRegExp: /(^|[/\\])instrumentation-node$/,
        }),
      );
    }
    return config;
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
