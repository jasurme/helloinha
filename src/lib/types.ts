export type Source = {
  id: string;
  title: string;
  url: string;
  publishedAt: string;
};

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  sources?: Source[];
};

export type SessionSummary = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
};

export type ChatSession = SessionSummary & { messages: ChatMessage[] };

export type ChatEvent =
  | { type: "session"; sessionId: string; expiresAt: string }
  | { type: "status"; message: string; round?: number; files?: Source[] }
  | { type: "delta"; text: string }
  | { type: "sources"; sources: Source[] }
  | { type: "done"; sessionId: string; expiresAt: string }
  | { type: "error"; message: string };

export type CorpusHealth = {
  verifiedCount: number;
  totalCount: number;
  status: "empty" | "partial" | "complete";
  lastReviewedAt: string | null;
  sourceUrl: string;
  notes: string[];
};
