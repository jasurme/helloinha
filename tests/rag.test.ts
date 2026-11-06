import assert from "node:assert/strict";
import test from "node:test";
import { ModelRefusalError, ModelResponseError, runRetrieval, selectionSchema, validateSelection, type RagModel } from "../src/lib/rag";
import { NOTICE_BOARD_URL, type Corpus, type Notice } from "../src/lib/notices";
import type { ChatEvent } from "../src/lib/types";

const notices: Notice[] = Array.from({ length: 8 }, (_, i) => ({ id: `notice-${i}`, title: `Notice ${i}`, filename: `${i}.md`, url: `https://cis.inha.ac.kr/notice/${i}`, publishedAt: "2026-10-01", reviewedAt: "2026-11-06", text: `The complete text of notice ${i}.\n\n| Item | Date |\n| --- | --- |\n| Application | November 7 |` }));
const corpus: Corpus = { notices, health: { verifiedCount: 8, totalCount: 8, status: "complete", lastReviewedAt: "2026-11-06", sourceUrl: NOTICE_BOARD_URL, notes: [] } };
const signal = new AbortController().signal;

test("retrieval gives the entire inventory each time and opens at most 2 files in each of 3 rounds", async () => {
  const selections: number[] = [];
  const events: ChatEvent[] = [];
  const model: RagModel = {
    async select(request) {
      selections.push(request.round);
      assert.equal(request.inventory.length, 8);
      assert.equal(request.documents.length, (request.round - 1) * 2);
      assert.equal(request.inventory.filter((item) => item.alreadyRead).length, (request.round - 1) * 2);
      const offset = (request.round - 1) * 2;
      return { done: false, fileIds: [`notice-${offset}`, `notice-${offset + 1}`] };
    },
    async *answer(request) {
      assert.equal(request.documents.length, 6);
      assert.deepEqual(request.documents.map((notice) => notice.text), notices.slice(0, 6).map((notice) => notice.text));
      yield "The application deadline is "; yield "November 7.";
    },
  };
  const result = await runRetrieval({ question: "When?", history: [], corpus, model, signal, emit: (event) => events.push(event) });
  assert.deepEqual(selections, [1, 2, 3]);
  assert.equal(result.rounds, 3);
  assert.equal(result.sources.length, 6);
  assert.ok(result.content.endsWith("[Notice 5](https://cis.inha.ac.kr/notice/5) (2026-10-01)"));
  assert.equal(events.filter((event) => event.type === "status" && event.files).length, 3);
  assert.equal(selectionSchema.properties.fileIds.maxItems, 2);
});

test("unknown IDs, traversal, duplicate IDs, rereads and too many selections are rejected", () => {
  const inventory = new Map(notices.map((notice) => [notice.id, notice]));
  for (const value of [
    { done: false, fileIds: ["missing"] },
    { done: false, fileIds: ["../../.env"] },
    { done: false, fileIds: ["notice-0", "notice-0"] },
    { done: false, fileIds: ["notice-0", "notice-1", "notice-2"] },
    { done: true, fileIds: ["notice-0"] },
    { done: true, fileIds: [], extra: "field" },
  ]) assert.throws(() => validateSelection(value, inventory, new Set()), ModelResponseError);
  assert.throws(() => validateSelection({ done: false, fileIds: ["notice-0"] }, inventory, new Set(["notice-0"])), ModelResponseError);
});

test("retrieval stops early and does not invent sources", async () => {
  let calls = 0;
  const model: RagModel = {
    async select() { calls++; return { done: true, fileIds: [] }; },
    async *answer(request) { assert.deepEqual(request.documents, []); yield "I couldn't find a notice about that."; },
  };
  const result = await runRetrieval({ question: "Unknown", history: [], corpus, model, signal, emit() {} });
  assert.equal(calls, 1); assert.equal(result.rounds, 0); assert.deepEqual(result.sources, []);
  assert.ok(!result.content.includes("**Sources**"));
});

test("an empty verified corpus makes no model calls and reports the coverage gap", async () => {
  const model: RagModel = { async select() { throw new Error("Must not call"); }, async *answer() { throw new Error("Must not call"); } };
  const result = await runRetrieval({ question: "When is registration?", history: [], corpus: { ...corpus, notices: [] }, model, signal, emit() {} });
  assert.match(result.content, /has not been verified/); assert.match(result.content, /official CIS notice board/);
  assert.deepEqual(result.sources, []);
});

test("refusal and cancellation end retrieval without a final answer", async () => {
  let answerCalled = false;
  const model: RagModel = { async select() { throw new ModelRefusalError(); }, async *answer() { answerCalled = true; yield "no"; } };
  await assert.rejects(runRetrieval({ question: "test", history: [], corpus, model, signal, emit() {} }), ModelRefusalError);
  assert.equal(answerCalled, false);
  const aborted = new AbortController(); aborted.abort();
  await assert.rejects(runRetrieval({ question: "test", history: [], corpus, model, signal: aborted.signal, emit() {} }), { name: "AbortError" });
});
