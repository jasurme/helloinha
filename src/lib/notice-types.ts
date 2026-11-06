import type { CorpusHealth, Source } from "./types";

export const NOTICE_BOARD_URL = "https://cis.inha.ac.kr/sgcs/9133/subview.do";
export type Notice = Source & { filename: string; reviewedAt: string; text: string };
export type Corpus = { notices: Notice[]; health: CorpusHealth };

export function asSource(notice: Notice): Source {
  return { id: notice.id, title: notice.title, url: notice.url, publishedAt: notice.publishedAt };
}
