// This module is imported by server routes only. The JSON is a build artifact,
// not a public asset, and is bundled into the Worker instead of read from disk.
import generatedCorpus from "../generated/notices.json";
import type { Corpus } from "./notice-types";

export { asSource, NOTICE_BOARD_URL, type Corpus, type Notice } from "./notice-types";

// The build-only generator validates metadata before writing this artifact.
const bundledCorpus = generatedCorpus as Corpus;

export async function loadCorpus(): Promise<Corpus> {
  // Give each caller its own mutable containers, as the former filesystem loader
  // did. Text strings remain shared; a request cannot mutate another's corpus.
  return {
    notices: bundledCorpus.notices.map((notice) => ({ ...notice })),
    health: { ...bundledCorpus.health, notes: [...bundledCorpus.health.notes] },
  };
}
