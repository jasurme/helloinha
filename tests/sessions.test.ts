import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { newOwner, SESSION_TTL_MS, SessionNotFoundError, SessionStore } from "../src/lib/sessions";

test("sessions expire exactly 24 hours after creation; activity never extends expiry", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "helloinha-session-"));
  let now = Date.parse("2026-11-06T00:00:00Z");
  const store = new SessionStore(directory, () => now);
  try {
    const owner = newOwner();
    const session = await store.create(owner);
    now += SESSION_TTL_MS - 1;
    const updated = await store.append(session.id, owner, { id: randomUUID(), role: "user", content: "Hello", createdAt: new Date(now).toISOString() });
    assert.equal(updated.expiresAt, session.expiresAt);
    assert.equal((await store.list(owner)).length, 1);
    now++;
    await assert.rejects(store.get(session.id, owner), SessionNotFoundError);
    assert.deepEqual(await readdir(directory), []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("owner isolation applies to reads, listing, append and delete", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "helloinha-isolation-"));
  const store = new SessionStore(directory);
  try {
    const owner = newOwner(); const stranger = newOwner();
    const session = await store.create(owner);
    assert.ok(!("ownerHash" in session));
    assert.deepEqual(await store.list(stranger), []);
    await assert.rejects(store.get(session.id, stranger), SessionNotFoundError);
    await assert.rejects(store.append(session.id, stranger, { id: randomUUID(), role: "user", content: "No", createdAt: new Date().toISOString() }), SessionNotFoundError);
    await assert.rejects(store.delete(session.id, stranger), SessionNotFoundError);
    await assert.rejects(store.get("../../.env", owner), SessionNotFoundError);
    assert.equal((await store.get(session.id, owner)).messages.length, 0);
    await store.delete(session.id, owner);
    assert.deepEqual(await store.list(owner), []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("concurrent writes preserve all messages and cleanup removes expired files without a read", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "helloinha-concurrency-"));
  let now = Date.now();
  const store = new SessionStore(directory, () => now);
  try {
    const owner = newOwner(); const session = await store.create(owner);
    await Promise.all(Array.from({ length: 10 }, (_, i) => store.append(session.id, owner, { id: randomUUID(), role: "user", content: `Message ${i}`, createdAt: new Date().toISOString() })));
    assert.equal((await store.get(session.id, owner)).messages.length, 10);
    now += SESSION_TTL_MS;
    await store.purgeExpired();
    assert.deepEqual(await readdir(directory), []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
