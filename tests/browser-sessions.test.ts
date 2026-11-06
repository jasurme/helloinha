import assert from "node:assert/strict";
import { test } from "node:test";
import { BrowserChatBusyError, BrowserChatLimitError, BrowserSessionStore, CHAT_STORAGE_PREFIX, CHAT_TTL_MS, requestHistory, type BrowserMessage, type BrowserStorage, type BrowserLockManager } from "../src/lib/browser-sessions";

class FakeStorage implements BrowserStorage {
  values = new Map<string, string>();
  denyReads = false;
  denyWrites = false;
  get length() { if (this.denyReads) throw new Error("SecurityError"); return this.values.size; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  getItem(key: string) { if (this.denyReads) throw new Error("SecurityError"); return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { if (this.denyWrites) throw new Error("QuotaExceededError"); this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}

class FakeLockManager implements BrowserLockManager {
  private tail: Promise<unknown> = Promise.resolve();
  calls: string[] = [];
  active = 0;
  maxActive = 0;
  request<T>(name: string, callback: () => T | Promise<T>): Promise<T> {
    this.calls.push(name);
    const result = this.tail.then(async () => {
      this.active++;
      this.maxActive = Math.max(this.maxActive, this.active);
      try { return await callback(); } finally { this.active--; }
    });
    this.tail = result.catch(() => {});
    return result;
  }
  hold() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    this.tail = this.tail.then(() => gate);
    return release;
  }
}

function setup() {
  const storage = new FakeStorage();
  const locks = new FakeLockManager();
  let now = Date.parse("2026-11-06T00:00:00.000Z");
  let sequence = 0;
  const uuid = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`;
  const warnings: string[] = [];
  const createStore = () => new BrowserSessionStore({ storage: () => storage, locks, now: () => now, uuid, onWarning: (message) => warnings.push(message) });
  const message = (role: "user" | "assistant", content: string, incomplete = false): BrowserMessage => ({ id: uuid(), role, content, createdAt: new Date(now).toISOString(), ...(incomplete ? { incomplete } : {}) });
  return { storage, locks, uuid, warnings, createStore, message, now: () => now, advance: (ms: number) => { now += ms; } };
}

test("reload retains chats until their fixed creation-time expiry; writes and renewals do not extend it", async () => {
  const f = setup(); const store = f.createStore();
  const chat = (await store.create("Registration")); const token = f.uuid(); const answer = f.message("assistant", "", true);
  (await store.beginTurn(chat.id, token, f.message("user", "When is registration?"), answer));
  f.advance(2 * 60 * 60 * 1000);
  assert.equal((await store.renewTurn(chat.id, token)), true);
  (await store.saveAnswer(chat.id, token, { ...answer, content: "Read the registration notice.", incomplete: false }, true));
  const reloaded = f.createStore();
  assert.equal((await reloaded.get(chat.id))?.expiresAt, chat.expiresAt);
  assert.equal((await reloaded.get(chat.id))?.messages[1].content, "Read the registration notice.");
  f.advance(22 * 60 * 60 * 1000 - 1);
  assert.equal((await reloaded.list()).length, 1);
  f.advance(1);
  assert.deepEqual((await reloaded.list()), []);
  assert.equal(f.storage.getItem(CHAT_STORAGE_PREFIX + chat.id), null);
});

test("partial answers survive reload as incomplete and cannot enter model history", async () => {
  const f = setup(); const store = f.createStore(); const chat = (await store.create("Partial answer"));
  const token = f.uuid(); const question = f.message("user", "Explain the deadline"); const answer = f.message("assistant", "", true);
  (await store.beginTurn(chat.id, token, question, answer));
  (await store.saveAnswer(chat.id, token, { ...answer, content: "The deadline is" }));
  const reloaded = (await f.createStore().get(chat.id))!;
  assert.equal(reloaded.messages[1].incomplete, true);
  assert.equal(reloaded.messages[1].content, "The deadline is");
  assert.deepEqual(requestHistory(reloaded.messages), [{ role: "user", content: question.content }]);
});

test("malformed records are removed without losing valid chats or throwing", async () => {
  const f = setup(); const good = (await f.createStore().create("Keep this chat"));
  const invalidIds = [f.uuid(), f.uuid(), f.uuid()];
  f.storage.setItem(CHAT_STORAGE_PREFIX + invalidIds[0], "not json");
  const record = JSON.parse(f.storage.getItem(CHAT_STORAGE_PREFIX + good.id)!);
  record.session.id = invalidIds[1]; record.session.expiresAt = new Date(f.now() + CHAT_TTL_MS + 1).toISOString();
  f.storage.setItem(CHAT_STORAGE_PREFIX + invalidIds[1], JSON.stringify(record));
  f.storage.setItem(CHAT_STORAGE_PREFIX + invalidIds[2], JSON.stringify({ version: 999, session: {} }));
  const store = f.createStore();
  assert.deepEqual((await store.list()).map((chat) => chat.id), [good.id]);
  for (const id of invalidIds) assert.equal(f.storage.getItem(CHAT_STORAGE_PREFIX + id), null);
  assert.equal(f.warnings.length, 1);
});

test("blocked localStorage falls back to usable memory and warns only once", async () => {
  const f = setup(); const warnings: string[] = [];
  const store = new BrowserSessionStore({ storage: () => { throw new Error("SecurityError"); }, locks: f.locks, now: f.now, uuid: f.uuid, onWarning: (message) => warnings.push(message) });
  const chat = (await store.create("Memory chat")); const token = f.uuid(); const answer = f.message("assistant", "", true);
  (await store.beginTurn(chat.id, token, f.message("user", "Hello"), answer));
  (await store.saveAnswer(chat.id, token, { ...answer, content: "Hello!", incomplete: false }, true));
  assert.equal((await store.get(chat.id))?.messages[1].content, "Hello!");
  assert.equal((await store.list()).length, 1);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /close or reload/);
  (await store.delete(chat.id));
  assert.equal((await store.get(chat.id)), null);
});

test("quota failure preserves current conversation in memory and deletion still removes the persisted copy", async () => {
  const f = setup(); const store = f.createStore(); const chat = (await store.create("Quota test"));
  const token = f.uuid(); const answer = f.message("assistant", "", true);
  (await store.beginTurn(chat.id, token, f.message("user", "Question"), answer));
  f.storage.denyWrites = true;
  (await store.saveAnswer(chat.id, token, { ...answer, content: "A response after the quota error", incomplete: false }, true));
  assert.equal((await store.get(chat.id))?.messages[1].content, "A response after the quota error");
  assert.equal(f.warnings.length, 1);
  (await store.delete(chat.id));
  assert.equal(f.storage.getItem(CHAT_STORAGE_PREFIX + chat.id), null);
  assert.equal((await f.createStore().get(chat.id)), null);
});

test("another tab deleting a chat prevents late stream saves from recreating it", async () => {
  const f = setup(); const first = f.createStore(); const second = f.createStore(); const chat = (await first.create("Delete during response"));
  const token = f.uuid(); const answer = f.message("assistant", "", true);
  (await first.beginTurn(chat.id, token, f.message("user", "Hello"), answer));
  (await second.delete(chat.id));
  (await first.onStorageChange(CHAT_STORAGE_PREFIX + chat.id, null));
  assert.equal((await first.saveAnswer(chat.id, token, { ...answer, content: "Late response" }, true)), null);
  assert.equal((await first.renewTurn(chat.id, token)), false);
  assert.equal((await first.beginTurn(chat.id, f.uuid(), f.message("user", "Again"), answer)), null);
  assert.deepEqual((await f.createStore().list()), []);
});

test("expired chats cannot be resurrected by stream completion even before the next cleanup timer", async () => {
  const f = setup(); const store = f.createStore(); const chat = (await store.create("Expires midstream"));
  const token = f.uuid(); const answer = f.message("assistant", "", true);
  (await store.beginTurn(chat.id, token, f.message("user", "Hello"), answer));
  f.advance(CHAT_TTL_MS);
  assert.equal((await store.saveAnswer(chat.id, token, { ...answer, content: "Too late", incomplete: false }, true)), null);
  assert.equal((await store.get(chat.id)), null);
  assert.equal(f.storage.getItem(CHAT_STORAGE_PREFIX + chat.id), null);
});

test("a clear-storage event invalidates active memory fallback chats", async () => {
  const f = setup(); const store = f.createStore(); const chat = (await store.create("Cleared"));
  const token = f.uuid(); const answer = f.message("assistant", "", true);
  (await store.beginTurn(chat.id, token, f.message("user", "Question"), answer));
  f.storage.denyWrites = true;
  (await store.saveAnswer(chat.id, token, { ...answer, content: "Partial" }));
  f.storage.values.clear();
  (await store.onStorageChange(null, null));
  assert.equal((await store.saveAnswer(chat.id, token, { ...answer, content: "Late completion" }, true)), null);
  assert.deepEqual((await store.list()), []);
});

test("turn leases prevent concurrent sends and stale writers lose ownership after recovery", async () => {
  const f = setup(); const first = f.createStore(); const second = f.createStore(); const chat = (await first.create("Two tabs"));
  const token = f.uuid(); const answer = f.message("assistant", "", true);
  (await first.beginTurn(chat.id, token, f.message("user", "Question"), answer));
  const nextToken = f.uuid(); const nextAnswer = f.message("assistant", "", true);
  await assert.rejects(async () => (await second.beginTurn(chat.id, nextToken, f.message("user", "Other tab"), nextAnswer)), BrowserChatBusyError);
  f.advance(15_001);
  assert.ok((await second.beginTurn(chat.id, nextToken, f.message("user", "After reload"), nextAnswer)));
  assert.equal((await first.ownsTurn(chat.id, token)), false);
  assert.equal((await first.saveAnswer(chat.id, token, { ...answer, content: "Stale write" }, true)), null);
  assert.equal((await second.get(chat.id))?.messages[1].incomplete, true);
});

test("per-chat storage keeps independent tabs from overwriting unrelated histories", async () => {
  const f = setup(); const first = f.createStore(); const second = f.createStore();
  const one = (await first.create("One")); const two = (await second.create("Two"));
  const token = f.uuid(); const answer = f.message("assistant", "", true);
  (await first.beginTurn(one.id, token, f.message("user", "One question"), answer));
  (await first.saveAnswer(one.id, token, { ...answer, content: "One answer", incomplete: false }, true));
  assert.deepEqual(new Set((await second.list()).map((chat) => chat.id)), new Set([one.id, two.id]));
  assert.equal((await second.get(one.id))?.messages.length, 2);
  assert.equal((await second.get(two.id))?.messages.length, 0);
});

test("history sends only the most recent 16 complete bounded messages and no source or ID metadata", async () => {
  const f = setup(); const messages = Array.from({ length: 20 }, (_, index) => f.message(index % 2 ? "assistant" : "user", `Message ${index}`));
  messages.push(f.message("assistant", "Partial", true), f.message("assistant", " "), f.message("assistant", "x".repeat(16_001)));
  const history = requestHistory(messages);
  assert.equal(history.length, 16);
  assert.equal(history[0].content, "Message 4");
  assert.equal(history.at(-1)?.content, "Message 19");
  assert.deepEqual(Object.keys(history[0]).sort(), ["content", "role"]);
});

test("chat and message limits retain existing history and ask for a new chat or deletion", async () => {
  const f = setup(); const store = f.createStore(); const first = (await store.create("First"));
  for (let index = 1; index < 50; index++) (await store.create(`Chat ${index}`));
  await assert.rejects(async () => (await store.create("Too many")), BrowserChatLimitError);
  for (let index = 0; index < 50; index++) {
    const token = f.uuid(); const answer = f.message("assistant", "", true);
    (await store.beginTurn(first.id, token, f.message("user", `Question ${index}`), answer));
    (await store.saveAnswer(first.id, token, { ...answer, content: `Answer ${index}`, incomplete: false }, true));
  }
  await assert.rejects(async () => (await store.beginTurn(first.id, f.uuid(), f.message("user", "Too many"), f.message("assistant", "", true))), BrowserChatLimitError);
  assert.equal((await store.get(first.id))?.messages.length, 100);
  (await store.delete(first.id));
  assert.ok((await store.create("Room for one more")));
});

test("simultaneous starts are serialized so the losing tab cannot overwrite the winning question", async () => {
  const f = setup(); const first = f.createStore(); const second = f.createStore();
  const chat = await first.create("Concurrent start");
  const release = f.locks.hold();
  const one = first.beginTurn(chat.id, f.uuid(), f.message("user", "First tab question"), f.message("assistant", "", true));
  const two = second.beginTurn(chat.id, f.uuid(), f.message("user", "Second tab question"), f.message("assistant", "", true));
  release();
  const results = await Promise.allSettled([one, two]);
  assert.equal(results[0].status, "fulfilled");
  assert.equal(results[1].status, "rejected");
  if (results[1].status === "rejected") assert.ok(results[1].reason instanceof BrowserChatBusyError);
  assert.deepEqual((await second.get(chat.id))?.messages.map((message) => message.content), ["First tab question", ""]);
  assert.equal(f.locks.maxActive, 1);
  assert.equal(new Set(f.locks.calls).size, 1);
  assert.deepEqual(f.warnings, []);
});

test("deletion queued alongside completion prevents a late save from resurrecting the record", async () => {
  const f = setup(); const first = f.createStore(); const second = f.createStore();
  const chat = await first.create("Delete and complete"); const token = f.uuid(); const answer = f.message("assistant", "", true);
  await first.beginTurn(chat.id, token, f.message("user", "Question"), answer);
  const release = f.locks.hold();
  const deletion = second.delete(chat.id);
  const completion = first.saveAnswer(chat.id, token, { ...answer, content: "Late completion", incomplete: false }, true);
  release();
  await deletion;
  assert.equal(await completion, null);
  assert.equal(await f.createStore().get(chat.id), null);
});

test("a delayed partial save cannot overwrite an already finalized answer", async () => {
  const f = setup(); const store = f.createStore(); const chat = await store.create("Finalize and partial");
  const token = f.uuid(); const answer = f.message("assistant", "", true);
  await store.beginTurn(chat.id, token, f.message("user", "Question"), answer);
  const release = f.locks.hold();
  const final = store.saveAnswer(chat.id, token, { ...answer, content: "Complete answer", incomplete: false }, true);
  const latePartial = store.saveAnswer(chat.id, token, { ...answer, content: "Complete", incomplete: true });
  release();
  assert.ok(await final);
  assert.equal(await latePartial, null);
  assert.equal((await store.get(chat.id))?.messages[1].content, "Complete answer");
  assert.equal((await store.get(chat.id))?.messages[1].incomplete, false);
});

test("simultaneous chat creation enforces the shared 50-chat limit inside the lock", async () => {
  const f = setup(); const first = f.createStore(); const second = f.createStore();
  for (let index = 0; index < 49; index++) await first.create(`Chat ${index}`);
  const release = f.locks.hold();
  const one = first.create("Last available chat"); const two = second.create("Over limit");
  release();
  const results = await Promise.allSettled([one, two]);
  assert.equal(results[0].status, "fulfilled");
  assert.equal(results[1].status, "rejected");
  if (results[1].status === "rejected") assert.ok(results[1].reason instanceof BrowserChatLimitError);
  assert.equal((await first.list()).length, 50);
});

test("without Web Locks, tabs are isolated in memory and never touch shared storage", async () => {
  const f = setup(); let storageAccesses = 0; const warnings: string[] = [];
  const options = { storage: () => { storageAccesses++; return f.storage; }, now: f.now, uuid: f.uuid, onWarning: (message: string) => warnings.push(message) };
  const first = new BrowserSessionStore(options); const second = new BrowserSessionStore(options);
  const chat = await first.create("Private to this tab");
  assert.ok(await first.get(chat.id));
  assert.equal(await second.get(chat.id), null);
  await first.delete(chat.id);
  assert.equal(storageAccesses, 0);
  assert.equal(f.storage.values.size, 0);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /close or reload/);
});

test("a rejected lock request falls back before accessing storage and warns once", async () => {
  const f = setup(); const warnings: string[] = [];
  const locks: BrowserLockManager = { request: async () => { throw new Error("SecurityError"); } };
  const store = new BrowserSessionStore({ storage: () => f.storage, locks, now: f.now, uuid: f.uuid, onWarning: (message) => warnings.push(message) });
  const chat = await store.create("Lock denied"); const token = f.uuid(); const answer = f.message("assistant", "", true);
  await store.beginTurn(chat.id, token, f.message("user", "Hello"), answer);
  await store.saveAnswer(chat.id, token, { ...answer, content: "Hello!", incomplete: false }, true);
  assert.equal((await store.get(chat.id))?.messages[1].content, "Hello!");
  assert.equal(f.storage.values.size, 0);
  assert.equal(warnings.length, 1);
});
