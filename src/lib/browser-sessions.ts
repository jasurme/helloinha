/** Browser-owned chat history. No message content or session IDs are sent to a persistence API. */
export const CHAT_STORAGE_PREFIX = "helloinha:chat:v1:";
export const CHAT_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_BROWSER_CHATS = 50;
export const MAX_CHAT_MESSAGES = 100;
const TURN_LEASE_MS = 15_000;
const MAX_MESSAGE_CHARS = 64_000;
const MAX_RECORD_CHARS = 7_000_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type BrowserSource = { id: string; title: string; url: string; publishedAt: string };
export type BrowserMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  sources?: BrowserSource[];
  incomplete?: boolean;
};
export type BrowserSessionSummary = { id: string; title: string; createdAt: string; updatedAt: string; expiresAt: string };
export type BrowserSession = BrowserSessionSummary & { messages: BrowserMessage[] };
export type BrowserStorage = Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">;
export type BrowserLockManager = { request<T>(name: string, callback: () => T | Promise<T>): Promise<T> };
type StoredChat = { version: 1; session: BrowserSession; turn: { id: string; expiresAt: number } | null };
type Options = { storage: () => BrowserStorage | null; locks?: BrowserLockManager; now?: () => number; uuid?: () => string; onWarning?: (message: string) => void };

export class BrowserChatLimitError extends Error {}
export class BrowserChatBusyError extends Error {}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function timestamp(value: unknown): value is string {
  return typeof value === "string" && value.length <= 30 && Number.isFinite(Date.parse(value));
}

function validSource(value: unknown): value is BrowserSource {
  if (!object(value) || typeof value.id !== "string" || value.id.length > 150 || typeof value.title !== "string" || value.title.length > 1500 || typeof value.url !== "string" || value.url.length > 3000 || typeof value.publishedAt !== "string" || value.publishedAt.length > 100) return false;
  try { return ["http:", "https:"].includes(new URL(value.url).protocol); } catch { return false; }
}

function validMessage(value: unknown): value is BrowserMessage {
  return object(value) && typeof value.id === "string" && UUID.test(value.id)
    && (value.role === "user" || value.role === "assistant") && typeof value.content === "string" && value.content.length <= MAX_MESSAGE_CHARS
    && timestamp(value.createdAt) && (value.incomplete === undefined || typeof value.incomplete === "boolean")
    && (value.sources === undefined || (Array.isArray(value.sources) && value.sources.length <= 6 && value.sources.every(validSource)));
}

function parseRecord(raw: string, id: string): StoredChat | null {
  if (raw.length > MAX_RECORD_CHARS) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!object(value) || value.version !== 1 || !object(value.session)) return null;
    const s = value.session;
    if (s.id !== id || !UUID.test(id) || typeof s.title !== "string" || !s.title.trim() || s.title.length > 120
      || !timestamp(s.createdAt) || !timestamp(s.updatedAt) || !timestamp(s.expiresAt)
      || Date.parse(s.expiresAt) - Date.parse(s.createdAt) !== CHAT_TTL_MS || Date.parse(s.updatedAt) < Date.parse(s.createdAt)
      || !Array.isArray(s.messages) || s.messages.length > MAX_CHAT_MESSAGES || !s.messages.every(validMessage)
      || new Set(s.messages.map((message) => message.id)).size !== s.messages.length) return null;
    if (value.turn !== null && (!object(value.turn) || typeof value.turn.id !== "string" || !UUID.test(value.turn.id)
      || typeof value.turn.expiresAt !== "number" || !Number.isFinite(value.turn.expiresAt) || value.turn.expiresAt > Date.parse(s.expiresAt))) return null;
    return value as StoredChat;
  } catch { return null; }
}

function clone<T>(value: T): T { return structuredClone(value); }

/** Only completed, bounded prior messages become model history. The new question is sent separately. */
export function requestHistory(messages: BrowserMessage[]): { role: "user" | "assistant"; content: string }[] {
  return messages.filter((message) => !message.incomplete && message.content.trim().length > 0 && message.content.length <= 16_000)
    .slice(-16).map(({ role, content }) => ({ role, content }));
}

class BrowserSessionStoreCore {
  private storage: BrowserStorage | null = null;
  private removalStorage: BrowserStorage | null = null;
  private records = new Map<string, StoredChat>();
  private invalidated = new Set<string>();
  private warnings = new Set<string>();
  private now: () => number;
  private uuid: () => string;
  private onWarning?: Options["onWarning"];

  constructor(options: Options) {
    this.now = options.now ?? Date.now;
    this.uuid = options.uuid ?? (() => crypto.randomUUID());
    this.onWarning = options.onWarning;
    try { this.storage = options.storage(); } catch { this.storage = null; }
    this.removalStorage = this.storage;
    if (!this.storage) this.storageFailed();
  }

  private warn(kind: string, message: string) {
    if (this.warnings.has(kind)) return;
    this.warnings.add(kind);
    this.onWarning?.(message);
  }

  private storageFailed() {
    this.storage = null;
    this.warn("storage", "Browser storage isn’t available. Your chats will work in this tab, but new messages may be lost when you close or reload it.");
  }

  isolate() {
    this.storage = null;
    this.removalStorage = null;
    this.warn("lock", "Chat history can’t be saved in this browser. You can keep chatting in this tab, but chats will disappear when you close or reload it.");
  }

  private discard(id: string) {
    this.records.delete(id);
    this.invalidated.add(id);
    if (this.removalStorage) {
      try { this.removalStorage.removeItem(CHAT_STORAGE_PREFIX + id); } catch { this.storageFailed(); }
    }
  }

  private read(id: string): StoredChat | null {
    if (!UUID.test(id) || this.invalidated.has(id)) return null;
    let record = this.records.get(id) ?? null;
    if (this.storage) {
      try {
        const raw = this.storage.getItem(CHAT_STORAGE_PREFIX + id);
        if (raw === null) { this.records.delete(id); return null; }
        record = parseRecord(raw, id);
        if (!record) {
          this.discard(id);
          this.warn("corrupt", "A damaged saved chat was removed. Your other conversations are still available.");
          return null;
        }
      } catch { this.storageFailed(); }
    }
    if (!record) return null;
    if (Date.parse(record.session.expiresAt) <= this.now()) { this.discard(id); return null; }
    this.records.set(id, record);
    return record;
  }

  private write(record: StoredChat): BrowserSession {
    this.records.set(record.session.id, clone(record));
    if (this.storage) {
      try { this.storage.setItem(CHAT_STORAGE_PREFIX + record.session.id, JSON.stringify(record)); } catch { this.storageFailed(); }
    }
    return clone(record.session);
  }

  list(): BrowserSessionSummary[] {
    if (this.storage) {
      try {
        const ids: string[] = [];
        for (let index = 0; index < this.storage.length; index++) {
          const key = this.storage.key(index);
          if (key?.startsWith(CHAT_STORAGE_PREFIX)) ids.push(key.slice(CHAT_STORAGE_PREFIX.length));
        }
        for (const id of ids) this.read(id);
        if (this.storage) for (const id of this.records.keys()) if (!ids.includes(id)) this.records.delete(id);
      } catch { this.storageFailed(); }
    }
    for (const [id, record] of this.records) if (Date.parse(record.session.expiresAt) <= this.now()) this.discard(id);
    const records = [...this.records.values()].sort((a, b) => Date.parse(b.session.updatedAt) - Date.parse(a.session.updatedAt));
    for (const extra of records.slice(MAX_BROWSER_CHATS)) this.discard(extra.session.id);
    return records.slice(0, MAX_BROWSER_CHATS).map(({ session: { messages: _messages, ...summary } }) => clone(summary));
  }

  get(id: string): BrowserSession | null {
    const record = this.read(id);
    return record ? clone(record.session) : null;
  }

  create(title: string): BrowserSession {
    if (this.list().length >= MAX_BROWSER_CHATS) throw new BrowserChatLimitError("You have 50 saved chats. Delete an older chat to start a new one.");
    const now = this.now();
    const session: BrowserSession = { id: this.uuid(), title: title.trim().slice(0, 120) || "New conversation", createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), expiresAt: new Date(now + CHAT_TTL_MS).toISOString(), messages: [] };
    return this.write({ version: 1, session, turn: null });
  }

  delete(id: string) { this.discard(id); }

  beginTurn(id: string, token: string, user: BrowserMessage, assistant: BrowserMessage): BrowserSession | null {
    const record = this.read(id);
    if (!record) return null;
    if (record.turn && record.turn.expiresAt > this.now()) throw new BrowserChatBusyError("A response is already running in this chat in another tab. Wait a moment or start a new chat.");
    if (record.session.messages.length + 2 > MAX_CHAT_MESSAGES) throw new BrowserChatLimitError("This chat has reached 100 messages. Start a new chat to continue.");
    if (!UUID.test(token) || !validMessage(user) || !validMessage(assistant)) throw new Error("Invalid chat message.");
    record.session.messages.push(clone(user), { ...clone(assistant), incomplete: true });
    record.session.updatedAt = new Date(this.now()).toISOString();
    record.turn = { id: token, expiresAt: Math.min(this.now() + TURN_LEASE_MS, Date.parse(record.session.expiresAt)) };
    return this.write(record);
  }

  ownsTurn(id: string, token: string): boolean { return this.read(id)?.turn?.id === token; }

  renewTurn(id: string, token: string): boolean {
    const record = this.read(id);
    if (!record || record.turn?.id !== token) return false;
    record.turn.expiresAt = Math.min(this.now() + TURN_LEASE_MS, Date.parse(record.session.expiresAt));
    this.write(record);
    return true;
  }

  saveAnswer(id: string, token: string, answer: BrowserMessage, finished = false): BrowserSession | null {
    const record = this.read(id);
    if (!record || record.turn?.id !== token) return null;
    if (!validMessage(answer) || answer.role !== "assistant") throw new Error("Invalid chat answer.");
    const index = record.session.messages.findIndex((message) => message.id === answer.id && message.role === "assistant");
    if (index < 0) return null;
    record.session.messages[index] = clone(answer);
    record.session.updatedAt = new Date(this.now()).toISOString();
    if (finished) record.turn = null;
    return this.write(record);
  }

  /** Storage events also invalidate memory-only chats, so a late stream cannot recreate a deleted chat. */
  onStorageChange(key: string | null, newValue: string | null) {
    if (key === null) {
      for (const id of this.records.keys()) this.invalidated.add(id);
      this.records.clear();
      return;
    }
    if (!key.startsWith(CHAT_STORAGE_PREFIX)) return;
    const id = key.slice(CHAT_STORAGE_PREFIX.length);
    if (newValue === null) { this.records.delete(id); this.invalidated.add(id); return; }
    if (this.invalidated.has(id)) return;
    // Successful persistent reads remain authoritative. Memory-only edits are kept after a quota failure.
    if (this.storage) this.read(id);
  }
}

/** Every persistent read/modify/write, including cleanup, shares one short origin-wide lock. */
export class BrowserSessionStore {
  private core: BrowserSessionStoreCore;
  private locks?: BrowserLockManager;

  constructor(options: Options) {
    this.locks = options.locks;
    this.core = new BrowserSessionStoreCore(this.locks ? options : {
      ...options,
      storage: () => null,
      onWarning: () => options.onWarning?.("Chat history can’t be saved in this browser. You can keep chatting in this tab, but chats will disappear when you close or reload it."),
    });
  }

  private async exclusive<T>(operation: () => T): Promise<T> {
    if (!this.locks) return operation();
    let entered = false;
    try {
      return await this.locks.request("helloinha:chat-store:v1", () => { entered = true; return operation(); });
    } catch (error) {
      if (entered) throw error;
      this.locks = undefined;
      this.core.isolate();
      return operation();
    }
  }

  list() { return this.exclusive(() => this.core.list()); }
  get(id: string) { return this.exclusive(() => this.core.get(id)); }
  create(title: string) { return this.exclusive(() => this.core.create(title)); }
  delete(id: string) { return this.exclusive(() => this.core.delete(id)); }
  beginTurn(id: string, token: string, user: BrowserMessage, assistant: BrowserMessage) {
    return this.exclusive(() => this.core.beginTurn(id, token, user, assistant));
  }
  ownsTurn(id: string, token: string) { return this.exclusive(() => this.core.ownsTurn(id, token)); }
  renewTurn(id: string, token: string) { return this.exclusive(() => this.core.renewTurn(id, token)); }
  saveAnswer(id: string, token: string, answer: BrowserMessage, finished = false) {
    return this.exclusive(() => this.core.saveAnswer(id, token, answer, finished));
  }
  onStorageChange(key: string | null, newValue: string | null) { return this.exclusive(() => this.core.onStorageChange(key, newValue)); }
}
