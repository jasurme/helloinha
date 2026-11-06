import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import staticAssetsIncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/static-assets-incremental-cache";

const config = defineCloudflareConfig({
  // The page shell is static; chat routes are dynamic and never cached.
  // Static Assets provide the prerender cache without R2 or a database.
  incrementalCache: staticAssetsIncrementalCache,
  enableCacheInterception: true,
});

// `build` creates the complete Worker; the adapter invokes only the Next stage.
config.buildCommand = "pnpm run build:next";

export default config;
