import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@evoting/shared-crypto"],
  serverExternalPackages: [
    "@prisma-ballot/client",
    "@prisma/client",
    "@cloudflare/blindrsa-ts",
    "sjcl",
    "shamir-secret-sharing",
  ],
  outputFileTracingRoot: path.join(__dirname, "../../"),
};

export default nextConfig;
