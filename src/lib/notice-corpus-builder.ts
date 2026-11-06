// Build/test-only module. Runtime routes import ./notices, never this file.
import { mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import matter from "gray-matter";
import { NOTICE_BOARD_URL, type Corpus, type Notice } from "./notice-types";

function dateString(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return typeof value === "string" ? value : "";
}

function sourceUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && (url.hostname === "cis.inha.ac.kr" || url.hostname === "sgcs.inha.ac.kr") ? url.href : null;
  } catch { return null; }
}

export async function loadCorpusFromDirectory(directory: string, coverageFile: string): Promise<Corpus> {
  const files = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const markdownFiles = files.filter((file) => file.isFile() && file.name.endsWith(".md"));
  const notices: Notice[] = [];
  const ids = new Set<string>();
  for (const file of markdownFiles) {
    const { data, content } = matter(await readFile(path.join(directory, file.name), "utf8"));
    if (data.reviewStatus !== "verified") continue;
    const url = sourceUrl(data.url);
    if (!url || typeof data.id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(data.id) || typeof data.title !== "string" || !data.title.trim() || !content.trim() || !dateString(data.reviewedAt)) {
      throw new Error(`Invalid verified notice metadata: ${file.name}`);
    }
    if (ids.has(data.id)) throw new Error(`Duplicate notice ID: ${data.id}`);
    ids.add(data.id);
    const reviewNote = typeof data.reviewNote === "string" ? data.reviewNote.trim() : "";
    // Review caveats are evidence about the source's limitations. Keep them in
    // the selected full text so both later selection rounds and the answer see
    // them, without expanding the file inventory or changing the source body.
    const text = reviewNote
      ? `## Source review note (reviewer annotation)\n\n${reviewNote}\n\n## Original notice text\n\n${content.trim()}`
      : content.trim();
    notices.push({ id: data.id, title: data.title, url, publishedAt: dateString(data.publishedAt), reviewedAt: dateString(data.reviewedAt), filename: file.name, text });
  }
  notices.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || a.id.localeCompare(b.id));
  let coverage: Record<string, unknown> = {};
  try { coverage = JSON.parse(await readFile(coverageFile, "utf8")); } catch { /* A missing ledger must never imply complete coverage. */ }
  const complete = coverage.status === "complete" && coverage.totalNotices === notices.length && markdownFiles.length === notices.length;
  const notes = Array.isArray(coverage.notes) ? coverage.notes.filter((note): note is string => typeof note === "string") : [];
  return {
    notices,
    health: {
      verifiedCount: notices.length,
      totalCount: typeof coverage.totalNotices === "number" ? Math.max(coverage.totalNotices, markdownFiles.length) : markdownFiles.length,
      status: notices.length === 0 ? "empty" : complete ? "complete" : "partial",
      lastReviewedAt: notices.map((notice) => notice.reviewedAt).sort().at(-1) ?? null,
      sourceUrl: NOTICE_BOARD_URL,
      notes,
    },
  };
}

/** Compile the reviewed Markdown into one deterministic, bundled runtime asset. */
export async function writeCorpusBundle(directory: string, coverageFile: string, outputFile: string): Promise<Corpus> {
  const corpus = await loadCorpusFromDirectory(directory, coverageFile);
  await mkdir(path.dirname(outputFile), { recursive: true });
  const temporaryFile = `${outputFile}.${process.pid}.tmp`;
  try {
    await writeFile(temporaryFile, `${JSON.stringify(corpus)}\n`, "utf8");
    await rename(temporaryFile, outputFile);
  } finally {
    await unlink(temporaryFile).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
  }
  return corpus;
}
