import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ChatMessage, ChatSession, SessionSummary } from "./types";

export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
export const OWNER_COOKIE = "helloinha_visitor";
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type StoredSession = ChatSession & { ownerHash: string };

export class SessionNotFoundError extends Error {}
export class SessionLimitError extends Error {}

export function newOwner(): string { return randomBytes(32).toString("hex"); }
export function validOwner(owner: unknown): owner is string { return typeof owner === "string" && /^[0-9a-f]{64}$/.test(owner); }
export function ownerHash(owner: string): string { return createHash("sha256").update(owner).digest("hex"); }
export function validSessionId(id: unknown): id is string { return typeof id === "string" && ID_PATTERN.test(id); }
function visible(session: StoredSession): ChatSession {
  const { ownerHash: _private, ...result } = session;
  return result;
}

export class SessionStore {
  private queue = new Map<string, Promise<void>>();
  private pendingSweep: Promise<void> | null = null;
  constructor(private directory = path.join(process.cwd(), ".data", "sessions"), private now: () => number = Date.now) {}

  private async ensureDirectory() { await mkdir(this.directory, { recursive: true, mode: 0o700 }); }
  private filename(id: string) {
    if (!validSessionId(id)) throw new SessionNotFoundError();
    return path.join(this.directory, `${id}.json`);
  }
  private async atomicWrite(session: StoredSession) {
    await this.ensureDirectory();
    const destination = this.filename(session.id);
    const temporary = `${destination}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(session), { encoding: "utf8", mode: 0o600 });
      await rename(temporary, destination);
    } finally { await unlink(temporary).catch(() => undefined); }
  }
  private async serialized<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.queue.get(id) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    this.queue.set(id, current);
    await previous;
    try { return await operation(); }
    finally { release(); if (this.queue.get(id) === current) this.queue.delete(id); }
  }
  private async read(id: string, owner: string): Promise<StoredSession> {
    if (!validOwner(owner)) throw new SessionNotFoundError();
    let session: StoredSession;
    try { session = JSON.parse(await readFile(this.filename(id), "utf8")); }
    catch (error) {
      if (error instanceof SessionNotFoundError || (error as NodeJS.ErrnoException).code === "ENOENT") throw new SessionNotFoundError();
      throw error;
    }
    if (Date.parse(session.expiresAt) <= this.now()) {
      await unlink(this.filename(id)).catch(() => undefined);
      throw new SessionNotFoundError();
    }
    if (session.ownerHash !== ownerHash(owner)) throw new SessionNotFoundError();
    return session;
  }
  async purgeExpired(): Promise<void> {
    if (this.pendingSweep) return this.pendingSweep;
    this.pendingSweep = (async () => {
      await this.ensureDirectory();
      const files = await readdir(this.directory);
      for (const filename of files.filter((file) => file.endsWith(".json"))) {
        const id = filename.slice(0, -5);
        if (!validSessionId(id)) continue;
        await this.serialized(id, async () => {
          try {
            const session = JSON.parse(await readFile(this.filename(id), "utf8")) as StoredSession;
            if (!Number.isFinite(Date.parse(session.expiresAt)) || Date.parse(session.expiresAt) <= this.now()) await unlink(this.filename(id));
          } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
        });
      }
    })();
    try { await this.pendingSweep; } finally { this.pendingSweep = null; }
  }
  async create(owner: string): Promise<ChatSession> {
    if (!validOwner(owner)) throw new SessionNotFoundError();
    return this.serialized(`owner:${ownerHash(owner)}`, async () => {
      const sessions = await this.list(owner);
      if (sessions.length >= 50) throw new SessionLimitError("You have reached today's limit of 50 chats. Delete an old chat to start another.");
      const timestamp = this.now();
      const session: StoredSession = {
        id: randomUUID(), ownerHash: ownerHash(owner), title: "New chat", createdAt: new Date(timestamp).toISOString(),
        updatedAt: new Date(timestamp).toISOString(), expiresAt: new Date(timestamp + SESSION_TTL_MS).toISOString(), messages: [],
      };
      await this.atomicWrite(session);
      return visible(session);
    });
  }
  async get(id: string, owner: string): Promise<ChatSession> { return visible(await this.read(id, owner)); }
  async list(owner: string): Promise<SessionSummary[]> {
    if (!validOwner(owner)) return [];
    await this.purgeExpired();
    const files = await readdir(this.directory);
    const sessions: SessionSummary[] = [];
    for (const filename of files.filter((file) => file.endsWith(".json"))) {
      try {
        const session = await this.read(filename.slice(0, -5), owner);
        const { messages: _messages, ...summary } = visible(session);
        sessions.push(summary);
      } catch (error) { if (!(error instanceof SessionNotFoundError)) throw error; }
    }
    return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  async append(id: string, owner: string, message: ChatMessage): Promise<ChatSession> {
    return this.serialized(id, async () => {
      const session = await this.read(id, owner);
      if (session.messages.length >= 100) throw new SessionLimitError("This chat is full. Please start a new chat.");
      session.messages.push(message);
      session.updatedAt = new Date(this.now()).toISOString();
      if (message.role === "user" && session.title === "New chat") session.title = message.content.replace(/\s+/g, " ").slice(0, 72);
      await this.atomicWrite(session);
      return visible(session);
    });
  }
  async delete(id: string, owner: string): Promise<void> {
    await this.serialized(id, async () => { await this.read(id, owner); await unlink(this.filename(id)); });
  }
}

const shared = globalThis as typeof globalThis & { __helloInhaSessionStore?: SessionStore; __helloInhaSessionSweeper?: ReturnType<typeof setInterval> };
export const sessionStore = shared.__helloInhaSessionStore ??= new SessionStore();
// The app is designed for a persistent Node server. Expiry is also enforced on every read/write.
if (!shared.__helloInhaSessionSweeper) {
  shared.__helloInhaSessionSweeper = setInterval(() => { void sessionStore.purgeExpired().catch(() => undefined); }, 60_000);
  shared.__helloInhaSessionSweeper.unref();
}
