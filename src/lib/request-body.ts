export class BodyTooLargeError extends Error {}

/** Enforce the byte cap even when Content-Length is absent or dishonest. */
export async function readBoundedBody(request: Request, maxBytes = 20_000): Promise<string> {
  if (Number(request.headers.get("content-length")) > maxBytes) throw new BodyTooLargeError();
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let body = "";
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      bytes += result.value.byteLength;
      if (bytes > maxBytes) { await reader.cancel(); throw new BodyTooLargeError(); }
      body += decoder.decode(result.value, { stream: true });
    }
    return body + decoder.decode();
  } finally { reader.releaseLock(); }
}
