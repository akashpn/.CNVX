import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false, // the dev badge sat on top of the footer line
  agentRules: false, // no generated AGENTS.md; CLAUDE.md is the project guide
  experimental: { agentUpgrade: false },
  // Loaded at runtime from node_modules instead of being bundled (BullMQ reads its own lua files).
  serverExternalPackages: ["bullmq", "ioredis"],
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

export default nextConfig;
