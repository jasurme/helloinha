import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";

// OpenNext compiles .env files into the Worker, even when Next's file tracing
// excludes them. Production secrets must come from Workers runtime bindings.
// Never move or rewrite a developer's local secret files as part of a build.
const envFiles = [
  ".env", ".env.local",
  ...["production", "development", "test"].flatMap((mode) => [`.env.${mode}`, `.env.${mode}.local`]),
];
const localEnvFiles = envFiles.filter((file) => existsSync(file));
if (localEnvFiles.length) {
  console.error("Worker build stopped: OpenNext would embed local .env files in the deployment.");
  console.error("Build from a clean checkout, as Cloudflare's GitHub integration does. Use pnpm run build:next for a local Node build.");
  console.error("For local Worker development, keep runtime secrets in ignored .dev.vars files instead.");
  process.exit(1);
}

const result = spawnSync("pnpm", ["exec", "opennextjs-cloudflare", "build"], {
  stdio: "inherit",
  env: process.env,
});
if (result.error) console.error(result.error.message);
process.exit(result.status ?? 1);
