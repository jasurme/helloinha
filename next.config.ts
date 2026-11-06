import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  distDir: process.env.NEXT_BUILD_DIR || ".next",
  outputFileTracingIncludes: {
    "/api/chat": ["content/notices/**/*.md", "content/coverage.json"],
    "/api/health": ["content/notices/**/*.md", "content/coverage.json"],
  },
  outputFileTracingExcludes: {
    "/*": [".env", ".env.*", ".data/**/*", "artifacts/**/*", ".git/**/*"],
  },
};

export default nextConfig;
