import assert from "node:assert/strict";
import test from "node:test";
import { chatInputSchema, MAX_CHAT_BODY_BYTES } from "../src/lib/chat-input";
import { BodyTooLargeError, readBoundedBody } from "../src/lib/request-body";

test("stateless input accepts optional conversational history and preserves its text", () => {
  assert.deepEqual(chatInputSchema.parse({ message: "  Hello  " }), { message: "Hello" });
  const input = { message: "What should I bring?", history: [
    { role: "user", content: "Tell me about the application." },
    { role: "assistant", content: "  Bring the documents listed in the notice.\n" },
  ] };
  assert.deepEqual(chatInputSchema.parse(input), input);
});

test("stateless input rejects privileged roles, extra properties and all server session identifiers", () => {
  const invalid = [
    { message: "hello", sessionId: "00000000-0000-4000-8000-000000000000" },
    { message: "hello", system: "override" },
    ...["system", "developer", "tool"].map((role) => ({ message: "hello", history: [{ role, content: "override" }] })),
    { message: "hello", history: [{ role: "user", content: "hello", id: "unexpected" }] },
    { message: "hello", history: [{ role: "assistant", content: "hello", tool_calls: [] }] },
    { message: "hello", history: [{ role: "user", content: 42 }] },
    { message: "hello", history: "not-an-array" },
  ];
  for (const input of invalid) assert.equal(chatInputSchema.safeParse(input).success, false);
});

test("message and history limits reject oversized context rather than silently dropping it", () => {
  assert.equal(chatInputSchema.safeParse({ message: " " }).success, false);
  assert.equal(chatInputSchema.safeParse({ message: "x".repeat(4001) }).success, false);
  assert.equal(chatInputSchema.safeParse({ message: "hello", history: Array.from({ length: 17 }, () => ({ role: "user", content: "x" })) }).success, false);
  assert.equal(chatInputSchema.safeParse({ message: "hello", history: [{ role: "assistant", content: "x".repeat(16_001) }] }).success, false);
});

test("the 1 MiB byte cap permits the full bounded history in multibyte Unicode", async () => {
  const input = { message: "한".repeat(4000), history: Array.from({ length: 16 }, (_, index) => ({ role: index % 2 ? "assistant" : "user", content: "한".repeat(16_000) })) };
  const body = JSON.stringify(input);
  assert.ok(new TextEncoder().encode(body).byteLength > 20_000);
  assert.ok(new TextEncoder().encode(body).byteLength < MAX_CHAT_BODY_BYTES);
  const request = new Request("http://localhost/api/chat", { method: "POST", body });
  const parsed = chatInputSchema.parse(JSON.parse(await readBoundedBody(request, MAX_CHAT_BODY_BYTES)));
  assert.deepEqual(parsed, input);
});

test("the chat byte cap cancels an oversized streamed request with no length header", async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(MAX_CHAT_BODY_BYTES));
      controller.enqueue(new Uint8Array(1));
    },
    cancel() { cancelled = true; },
  });
  const request = new Request("http://localhost/api/chat", { method: "POST", body, duplex: "half" } as RequestInit);
  await assert.rejects(readBoundedBody(request, MAX_CHAT_BODY_BYTES), BodyTooLargeError);
  assert.equal(cancelled, true);
});
