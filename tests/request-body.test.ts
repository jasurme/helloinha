import assert from "node:assert/strict";
import test from "node:test";
import { BodyTooLargeError, readBoundedBody } from "../src/lib/request-body";

function requestFor(chunks: Uint8Array[], headers: HeadersInit = {}) {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { chunks.forEach((chunk) => controller.enqueue(chunk)); },
    cancel() { cancelled = true; },
  });
  const request = new Request("http://localhost/api/chat", { method: "POST", headers, body: stream, duplex: "half" } as RequestInit);
  return { request, wasCancelled: () => cancelled };
}

test("chunked body limit is enforced by bytes without trusting Content-Length", async () => {
  const { request, wasCancelled } = requestFor([new Uint8Array(15_000), new Uint8Array(15_000)], { "content-length": "1" });
  await assert.rejects(readBoundedBody(request), BodyTooLargeError);
  assert.equal(wasCancelled(), true);
});

test("bounded decoder preserves multibyte characters split across chunks", async () => {
  const bytes = new TextEncoder().encode('{"message":"안녕하세요"}');
  const stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes.slice(0, 14)); controller.enqueue(bytes.slice(14)); controller.close(); } });
  const request = new Request("http://localhost/api/chat", { method: "POST", body: stream, duplex: "half" } as RequestInit);
  assert.equal(await readBoundedBody(request), '{"message":"안녕하세요"}');
});
