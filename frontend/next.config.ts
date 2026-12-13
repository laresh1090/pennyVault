import type { NextConfig } from "next";

// Where the Express API runs. The browser never calls it directly: every
// request goes to /api/* on this site and Next forwards it (see rewrites).
// That keeps the login cookie first-party and means no CORS setup locally.
const API_ORIGIN = process.env.API_ORIGIN ?? "http://localhost:4000";

const nextConfig: NextConfig = {
  experimental: {
    agentFeedback: true,
  },
  cacheComponents: true,
  partialPrefetching: true,

  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API_ORIGIN}/:path*` }];
  },
};

export default nextConfig;
