import type { NextConfig } from "next";
import { valuationBuild } from "./valuation-build";

const nextConfig: NextConfig = {
  env: { VALUATION_BUILD_HASH: valuationBuild().id },
  outputFileTracingIncludes: {
    "/api/research/generate": ["./src/lib/**/*.ts", "./src/db/**/*.ts", "./filings/**/*.json",
      "./src/app/api/research/generate/route.ts","./scripts/replay-valuation.ts","./valuation-build.ts","./tsconfig.json","./package-lock.json","./package.json"],
  },
  experimental: {
    // Disabled: Turbopack's persistent dev cache (.next/dev) has no size cap
    // and grew to 870MB, causing a runaway rebuild loop that pegged CPU.
    // See scripts/trim-dev-cache.sh for the belt-and-suspenders cleanup job.
    turbopackFileSystemCacheForDev: false,
  },
};

export default nextConfig;
