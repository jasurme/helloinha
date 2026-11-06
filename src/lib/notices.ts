import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import matter from "gray-matter";
import type { CorpusHealth, Source } from "./types";

export const NOTICE_BOARD_URL = "https://cis.inha.ac.kr/sgcs/9133/subview.do";
export type Notice = Source & { filename: string; reviewedAt: string; text: string };
export type Corpus = { notices: Notice[]; health: CorpusHealth };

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

export async function loadCorpus(directory = path.join(process.cwd(), "content", "notices"), coverageFile = path.join(process.cwd(), "content", "coverage.json")): Promise<Corpus> {
  // The production corpus is explicitly included in next.config.ts. Test paths
  // remain injectable without asking Turbopack to bundle the entire checkout.
  const files = await readdir(/* turbopackIgnore: true */ directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const markdownFiles = files.filter((file) => file.isFile() && file.name.endsWith(".md"));
  const notices: Notice[] = [];
  const ids = new Set<string>();
  for (const file of markdownFiles) {
    const { data, content } = matter(await readFile(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ directory, file.name), "utf8"));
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
  try { coverage = JSON.parse(await readFile(/* turbopackIgnore: true */ coverageFile, "utf8")); } catch { /* A missing ledger must never imply complete coverage. */ }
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

export function asSource(notice: Notice): Source {
  return { id: notice.id, title: notice.title, url: notice.url, publishedAt: notice.publishedAt };
}
