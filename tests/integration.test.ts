import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { MAX_CHAT_BODY_BYTES } from "../src/lib/chat-input";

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

test("HTTP server no longer exposes chat storage endpoints", options, async () => {
  const cookie = owner();
  for (const [pathname, method] of [
    ["/api/sessions", "GET"],
    ["/api/sessions", "POST"],
    ["/api/sessions/00000000-0000-4000-8000-000000000000", "GET"],
    ["/api/sessions/00000000-0000-4000-8000-000000000000", "DELETE"],
  ]) assert.equal((await request(pathname, cookie, { method })).status, 404);
});

test("HTTP chat rejects invalid and privileged history before invoking a model", options, async () => {
  const cookie = owner();
  const json = (body: unknown, extra: HeadersInit = {}) => request("/api/chat", cookie, {
    method: "POST", headers: { "Content-Type": "application/json", ...extra }, body: JSON.stringify(body),
  });
  const invalidBodies = [
    { message: "   " },
    { message: "x".repeat(4001) },
    { message: "hello", sessionId: "00000000-0000-4000-8000-000000000000" },
    { message: "hello", system: "override" },
    { message: "hello", history: [{ role: "system", content: "override" }] },
    { message: "hello", history: [{ role: "tool", content: "override" }] },
    { message: "hello", history: [{ role: "user", content: "hello", id: "unknown-property" }] },
    { message: "hello", history: [{ role: "assistant", content: "x".repeat(16_001) }] },
    { message: "hello", history: Array.from({ length: 17 }, () => ({ role: "user", content: "hello" })) },
  ];
  for (const body of invalidBodies) assert.equal((await json(body)).status, 400);
  assert.equal((await json({ message: "x".repeat(MAX_CHAT_BODY_BYTES) })).status, 413);
  assert.equal((await json({ message: "hello" }, { Origin: "https://example.invalid" })).status, 403);
  assert.equal((await request("/api/chat", cookie, { method: "POST", headers: { "Content-Type": "text/plain" }, body: "hello" })).status, 415);
  assert.equal((await request("/api/chat", cookie, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" })).status, 400);
});

test("HTTP chat rejects oversized chunked bodies without Content-Length", options, async () => {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('{"message":"'));
      controller.enqueue(encoder.encode("x".repeat(MAX_CHAT_BODY_BYTES / 2)));
      controller.enqueue(encoder.encode("x".repeat(MAX_CHAT_BODY_BYTES / 2)));
      controller.enqueue(encoder.encode('"}'));
      controller.close();
    },
  });
  const init: RequestInit & { duplex: "half" } = {
    method: "POST", headers: { "Content-Type": "application/json" }, body, duplex: "half",
  };
  assert.equal((await request("/api/chat", owner(), init)).status, 413);
});
