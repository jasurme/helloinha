import path from "node:path";
import { writeCorpusBundle } from "../src/lib/notice-corpus-builder";

async function main() {
  const root = process.cwd();
  const corpus = await writeCorpusBundle(
    path.join(root, "content", "notices"),
    path.join(root, "content", "coverage.json"),
    path.join(root, "src", "generated", "notices.json"),
  );
  console.log(`Bundled ${corpus.notices.length} verified notices (${corpus.health.status} coverage).`);
}

main().catch((error: unknown) => {
  console.error("Could not generate the notice corpus:", error instanceof Error ? error.message : "Unknown error");
  process.exitCode = 1;
});
