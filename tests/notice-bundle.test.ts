import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadCorpusFromDirectory, writeCorpusBundle } from "../src/lib/notice-corpus-builder";
import { loadCorpus } from "../src/lib/notices";

const fixture = (id = "fixture-1", extra = "") => `---\nid: ${id}\ntitle: Fixture notice\nurl: https://cis.inha.ac.kr/notice/${id}\npublishedAt: '2026-10-01'\nreviewedAt: '2026-11-06'\nreviewStatus: verified\nreviewNote: 'The heading and date table disagree; the attachment could not be checked.'\n${extra}---\n| Action | Date |\n| --- | --- |\n| Apply | November 7 |\n\n[Original form](https://cis.inha.ac.kr/form.pdf)\n`;

test("build output preserves metadata, review caveats, tables and coverage deterministically", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "helloinha-bundle-"));
  const coverageFile = path.join(directory, "coverage.json");
  const outputFile = path.join(directory, "generated", "notices.json");
  try {
    await writeFile(path.join(directory, "fixture.md"), fixture());
    await writeFile(coverageFile, JSON.stringify({ status: "complete", totalNotices: 1, notes: ["Fixture coverage note."] }));
    const corpus = await writeCorpusBundle(directory, coverageFile, outputFile);
    const firstBytes = await readFile(outputFile, "utf8");
    assert.deepEqual(JSON.parse(firstBytes), corpus);
    assert.equal(corpus.notices[0].filename, "fixture.md");
    assert.equal(corpus.notices[0].publishedAt, "2026-10-01");
    assert.match(corpus.notices[0].text, /^## Source review note \(reviewer annotation\)/);
    assert.match(corpus.notices[0].text, /attachment could not be checked/);
    assert.match(corpus.notices[0].text, /\| Apply \| November 7 \|/);
    assert.match(corpus.notices[0].text, /\[Original form\]\(https:\/\/cis.inha.ac.kr\/form.pdf\)/);
    assert.equal(corpus.health.status, "complete");
    assert.deepEqual(corpus.health.notes, ["Fixture coverage note."]);
    await writeCorpusBundle(directory, coverageFile, outputFile);
    assert.equal(await readFile(outputFile, "utf8"), firstBytes);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("invalid verified metadata and duplicate IDs fail before replacing a valid bundle", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "helloinha-invalid-bundle-"));
  const coverageFile = path.join(directory, "coverage.json");
  const outputFile = path.join(directory, "generated.json");
  try {
    await writeFile(path.join(directory, "one.md"), fixture());
    await writeCorpusBundle(directory, coverageFile, outputFile);
    const original = await readFile(outputFile, "utf8");
    await writeFile(path.join(directory, "two.md"), fixture());
    await assert.rejects(writeCorpusBundle(directory, coverageFile, outputFile), /Duplicate notice ID/);
    assert.equal(await readFile(outputFile, "utf8"), original);
    await writeFile(path.join(directory, "two.md"), fixture("fixture-2").replace("https://cis.inha.ac.kr/notice/fixture-2", "https://untrusted.invalid/notice"));
    await assert.rejects(writeCorpusBundle(directory, coverageFile, outputFile), /Invalid verified notice metadata/);
    assert.equal(await readFile(outputFile, "utf8"), original);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("runtime bundle retains every verified source without depending on the working directory", async () => {
  const projectRoot = process.cwd();
  const expected = await loadCorpusFromDirectory(path.join(projectRoot, "content", "notices"), path.join(projectRoot, "content", "coverage.json"));
  const emptyDirectory = await mkdtemp(path.join(os.tmpdir(), "helloinha-no-runtime-disk-"));
  try {
    process.chdir(emptyDirectory);
    const actual = await loadCorpus();
    assert.deepEqual(actual, expected);
    assert.equal(actual.notices.length, actual.health.verifiedCount);
    assert.ok(actual.notices.length > 0);
    // Mutation by one request must not alter the shared imported artifact.
    actual.notices[0].text = "Changed by one caller";
    actual.notices.pop();
    actual.health.notes.push("Changed by one caller");
    assert.deepEqual(await loadCorpus(), expected);
  } finally {
    process.chdir(projectRoot);
    await rm(emptyDirectory, { recursive: true, force: true });
  }
});
