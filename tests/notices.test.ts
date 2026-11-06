import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadCorpusFromDirectory as loadCorpus } from "../src/lib/notice-corpus-builder";
import { runRetrieval, type RagModel } from "../src/lib/rag";

test("unreviewed notices stay out of retrieval; complete coverage requires matching counts", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "helloinha-corpus-"));
  const coverage = path.join(directory, "coverage.json");
  const header = "---\nid: notice-1\ntitle: Test notice\nurl: https://cis.inha.ac.kr/notice/1\npublishedAt: '2026-10-01'\nreviewedAt: '2026-11-06'\n";
  try {
    await writeFile(path.join(directory, "one.md"), `${header}reviewStatus: verified\n---\n| Date | Action |\n| --- | --- |\n| Nov 7 | Apply |`);
    await writeFile(path.join(directory, "two.md"), "---\nreviewStatus: pending\n---\nNot reviewed.");
    await writeFile(coverage, JSON.stringify({ status: "complete", totalNotices: 2 }));
    const corpus = await loadCorpus(directory, coverage);
    assert.equal(corpus.notices.length, 1);
    assert.equal(corpus.health.status, "partial");
    assert.match(corpus.notices[0].text, /\| Nov 7 \| Apply \|/);
    assert.equal(corpus.health.totalCount, 2);
    await writeFile(path.join(directory, "two.md"), `${header.replace("notice-1", "notice-2")}reviewStatus: verified\n---\nFull notice text.`);
    assert.equal((await loadCorpus(directory, coverage)).health.status, "complete");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("visual review caveats reach subsequent selection and the answer without entering the inventory", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "helloinha-review-note-"));
  const reviewNote = "The notice has conflicting years in its date table. The linked attachment was unavailable; do not infer its contents.";
  const body = "| Action | Date |\n| --- | --- |\n| Apply | November 7, 2024 |\n\nThe heading says 2025.";
  try {
    await writeFile(path.join(directory, "reviewed.md"), `---\nid: review-fixture\ntitle: Historical application notice\nurl: https://cis.inha.ac.kr/notice/review-fixture\npublishedAt: '2024-10-01'\nreviewedAt: '2026-11-06'\nreviewStatus: verified\nreviewNote: ${JSON.stringify(reviewNote)}\n---\n${body}`);
    const corpus = await loadCorpus(directory, path.join(directory, "coverage.json"));
    const expectedText = `## Source review note (reviewer annotation)\n\n${reviewNote}\n\n## Original notice text\n\n${body}`;
    assert.equal(corpus.notices[0].text, expectedText);
    let selectionCalls = 0;
    let answerCalled = false;
    const model: RagModel = {
      async select(request) {
        selectionCalls++;
        assert.deepEqual(Object.keys(request.inventory[0]).sort(), ["alreadyRead", "filename", "id", "publishedAt", "title", "url"]);
        if (request.round === 1) return { done: false, fileIds: ["review-fixture"] };
        assert.equal(request.documents[0].text, expectedText);
        return { done: true, fileIds: [] };
      },
      async *answer(request) {
        answerCalled = true;
        assert.equal(request.documents[0].text, expectedText);
        yield "The source contains conflicting years, and the attachment could not be verified.";
      },
    };
    await runRetrieval({ question: "When should I apply?", history: [], corpus, model, signal: new AbortController().signal, emit() {} });
    assert.equal(selectionCalls, 2);
    assert.equal(answerCalled, true);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
