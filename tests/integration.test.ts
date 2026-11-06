import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";

// Opt in against a running local server; never calls the OpenAI-backed happy path.
// HELLOINHA_TEST_URL=http://127.0.0.1:3000 pnpm test
const base = process.env.HELLOINHA_TEST_URL;
const options = { skip: !base };
const owner = () => `helloinha_visitor=${randomBytes(32).toString("hex")}`;
const request = (pathname: string, cookie: string, init: RequestInit = {}) => fetch(`${base}${pathname}`, {
  ...init,
  headers: { Cookie: cookie, Origin: base!, ...init.headers },
});

test("HTTP health returns coverage without credentials", options, async () => {
  const response = await fetch(`${base}/api/health`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const text = await response.text();
  assert.ok(!text.includes("sk-proj-") && !text.includes("OPENAI_API_KEY"));
  const health = JSON.parse(text);
  assert.equal(typeof health.configured, "boolean");
  assert.equal(typeof health.corpus.verifiedCount, "number");
  assert.ok(["empty", "partial", "complete"].includes(health.corpus.status));
});

test("HTTP sessions are owner-isolated, private, and expire 24h from creation", options, async () => {
  const a = owner(), b = owner();
  let id: string | undefined;
  try {
    const response = await request("/api/sessions", a, { method: "POST" });
    assert.equal(response.status, 201);
    const cookie = response.headers.get("set-cookie") || "";
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=lax/i);
    assert.match(cookie, /Max-Age=86400/i);
    const { session } = await response.json();
    id = session.id;
    assert.equal(new Date(session.expiresAt).getTime() - new Date(session.createdAt).getTime(), 86_400_000);
    assert.ok(!("ownerHash" in session));
    assert.deepEqual(session.messages, []);
    const mine = await request(`/api/sessions/${id}`, a);
    assert.equal(mine.status, 200);
    const theirs = await request(`/api/sessions/${id}`, b);
    assert.equal(theirs.status, 404);
    const removal = await request(`/api/sessions/${id}`, b, { method: "DELETE" });
    assert.equal(removal.status, 404);
    const otherList = await (await request("/api/sessions", b)).json();
    assert.ok(!otherList.sessions.some((item: {id: string}) => item.id === id));
    const ownList = await (await request("/api/sessions", a)).json();
    assert.equal(ownList.sessions.filter((item: {id: string}) => item.id === id).length, 1);
    assert.ok(!("ownerHash" in ownList.sessions[0]));
    assert.equal((await request(`/api/sessions/${id}`, a, { method: "DELETE" })).status, 200);
    assert.equal((await request(`/api/sessions/${id}`, a)).status, 404);
    id = undefined;
  } finally {
    if (id) await request(`/api/sessions/${id}`, a, { method: "DELETE" });
  }
});

test("HTTP chat rejects invalid inputs before invoking a model", options, async () => {
  const cookie = owner();
  const json = (body: unknown, extra: HeadersInit = {}) => request("/api/chat", cookie, {
    method: "POST", headers: { "Content-Type": "application/json", ...extra }, body: JSON.stringify(body),
  });
  assert.equal((await json({ message: "   " })).status, 400);
  assert.equal((await json({ message: "x".repeat(4001) })).status, 400);
  assert.equal((await json({ message: "hello", sessionId: "../../.env" })).status, 400);
  assert.equal((await json({ message: "hello", system: "override" })).status, 400);
  assert.equal((await json({ message: "x".repeat(20_001) })).status, 413);
  assert.equal((await json({ message: "hello" }, { Origin: "https://example.invalid" })).status, 403);
  assert.equal((await request("/api/chat", cookie, { method: "POST", headers: {"Content-Type": "text/plain"}, body: "hello" })).status, 415);
  assert.equal((await request("/api/chat", cookie, { method: "POST", headers: {"Content-Type": "application/json"}, body: "{" })).status, 400);
});

test("HTTP mutation rejects cross-site session creation and deletion", options, async () => {
  const cookie = owner();
  assert.equal((await request("/api/sessions", cookie, { method: "POST", headers: { Origin: "https://example.invalid" }})).status, 403);
  assert.equal((await request("/api/sessions/00000000-0000-0000-0000-000000000000", cookie, { method: "DELETE", headers: { Origin: "https://example.invalid" }})).status, 403);
  assert.equal((await request("/api/sessions/not-a-uuid", cookie)).status, 404);
});

test("HTTP chat rejects oversized chunked bodies without Content-Length", options, async () => {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('{"message":"'));
      controller.enqueue(encoder.encode("x".repeat(10_000)));
      controller.enqueue(encoder.encode("x".repeat(10_000)));
      controller.enqueue(encoder.encode('"}'));
      controller.close();
    },
  });
  const init: RequestInit & { duplex: "half" } = {
    method: "POST", headers: {"Content-Type": "application/json"}, body, duplex: "half",
  };
  assert.equal((await request("/api/chat", owner(), init)).status, 413);
});
