import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { acquireChat, apiError, getOwner, sameOrigin, takeRateLimit } from "@/lib/http";
import { loadCorpus } from "@/lib/notices";
import { createOpenAIModel, ModelRefusalError, ModelResponseError, runRetrieval, type RagModel } from "@/lib/rag";
import { sessionStore, SessionNotFoundError } from "@/lib/sessions";
import type { ChatEvent } from "@/lib/types";
import { BodyTooLargeError, readBoundedBody } from "@/lib/request-body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;
const inputSchema = z.object({ message: z.string().trim().min(1).max(4000), sessionId: z.string().uuid().optional() }).strict();

export async function POST(request: Request) {
  if (!sameOrigin(request)) return NextResponse.json({ error: "This request is not allowed." }, { status: 403 });
  if (!request.headers.get("content-type")?.includes("application/json")) return NextResponse.json({ error: "Send the message as JSON." }, { status: 415 });
  if (Number(request.headers.get("content-length")) > 20_000) return NextResponse.json({ error: "Your message is too long." }, { status: 413 });
  let parsed: z.infer<typeof inputSchema>;
  try {
    const body = await readBoundedBody(request);
    const result = inputSchema.safeParse(JSON.parse(body));
    if (!result.success) return NextResponse.json({ error: "Please enter a message of 1–4,000 characters." }, { status: 400 });
    parsed = result.data;
  } catch (error) {
    if (error instanceof BodyTooLargeError) return NextResponse.json({ error: "Your message is too long." }, { status: 413 });
    return NextResponse.json({ error: "This message could not be read. Please try again." }, { status: 400 });
  }

  let release: (() => void) | null = null;
  try {
    const owner = await getOwner();
    if (!takeRateLimit(owner)) return NextResponse.json({ error: "You're sending messages quickly. Please wait a minute and try again." }, { status: 429 });
    const corpus = await loadCorpus();
    if (corpus.notices.length && !process.env.OPENAI_API_KEY) return NextResponse.json({ error: "The assistant is not configured yet. Please ask the site administrator to connect OpenAI." }, { status: 503 });
    const session = parsed.sessionId ? await sessionStore.get(parsed.sessionId, owner) : await sessionStore.create(owner);
    if (session.messages.length >= 98) return NextResponse.json({ error: "This chat is full. Please start a new chat." }, { status: 409 });
    release = acquireChat(session.id);
    if (!release) return NextResponse.json({ error: "An answer is already being prepared, or the assistant is busy. Please try again shortly." }, { status: 409 });
    const current = await sessionStore.append(session.id, owner, { id: randomUUID(), role: "user", content: parsed.message, createdAt: new Date().toISOString() });
    const abortController = new AbortController();
    const abort = () => abortController.abort();
    request.signal.addEventListener("abort", abort, { once: true });
    if (request.signal.aborted) abort();
    const timeout = setTimeout(() => abortController.abort(new Error("Request timed out")), 170_000);
    const unlock = release;
    const encoder = new TextEncoder();
    let closed = false;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const emit = (event: ChatEvent) => {
          if (!closed) {
            try { controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)); }
            catch { closed = true; abort(); }
          }
        };
        const heartbeat = setInterval(() => { if (!closed) { try { controller.enqueue(encoder.encode(": heartbeat\n\n")); } catch { closed = true; abort(); } } }, 15_000);
        try {
          emit({ type: "session", sessionId: current.id, expiresAt: current.expiresAt });
          // The empty-library response does not need an API call or a credential.
          const model: RagModel = corpus.notices.length ? createOpenAIModel() : { select: async () => ({ done: true, fileIds: [] }), answer: async function* () {} };
          const result = await runRetrieval({ question: parsed.message, history: session.messages, corpus, model, signal: abortController.signal, emit });
          abortController.signal.throwIfAborted();
          await sessionStore.append(current.id, owner, { id: randomUUID(), role: "assistant", content: result.content, sources: result.sources, createdAt: new Date().toISOString() });
          emit({ type: "done", sessionId: current.id, expiresAt: current.expiresAt });
        } catch (error) {
          if (!request.signal.aborted) {
            let message = "I couldn't complete that answer. Please try again.";
            if (abortController.signal.aborted) message = "That took longer than expected. Please try again with a more specific question.";
            else if (error instanceof ModelRefusalError) message = "I can't help with that request. I can help you understand CIS notices, deadlines, and student services.";
            else if (error instanceof ModelResponseError) message = "I couldn't finish checking the notices. Please try again.";
            else if (error instanceof SessionNotFoundError) message = "This chat expired while I was answering. Please start a new chat.";
            else if (typeof error === "object" && error && "status" in error && error.status === 429) message = "The AI service is temporarily at its limit. Please try again later.";
            emit({ type: "error", message });
          }
        } finally {
          clearInterval(heartbeat); clearTimeout(timeout);
          request.signal.removeEventListener("abort", abort);
          unlock();
          if (!closed) { closed = true; controller.close(); }
        }
      },
      cancel() { closed = true; abort(); },
    });
    return new Response(stream, { headers: { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "Connection": "keep-alive", "X-Accel-Buffering": "no" } });
  } catch (error) { release?.(); return apiError(error); }
}
