import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";

export const OWNER_COOKIE = "helloinha_visitor";
const VISITOR_COOKIE_MAX_AGE_SECONDS = 24 * 60 * 60;
export function newOwner(): string { return randomBytes(32).toString("hex"); }
export function validOwner(owner: unknown): owner is string { return typeof owner === "string" && /^[0-9a-f]{64}$/.test(owner); }

export async function getOwner(): Promise<string> {
  const jar = await cookies();
  const existing = jar.get(OWNER_COOKIE)?.value;
  const owner = validOwner(existing) ? existing : newOwner();
  // This cookie identifies only an anonymous rate-limit bucket, never a chat.
  jar.set(OWNER_COOKIE, owner, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: VISITOR_COOKIE_MAX_AGE_SECONDS });
  return owner;
}

export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return request.headers.get("sec-fetch-site") !== "cross-site";
  try {
    const requestUrl = new URL(request.url);
    // Next may normalize the URL hostname to localhost. Host is the actual HTTP
    // authority; never accept an arbitrary X-Forwarded-Host from the caller.
    const host = request.headers.get("host") ?? requestUrl.host;
    if (!/^[a-zA-Z0-9.:[\]-]+$/.test(host)) return false;
    const expected = process.env.APP_ORIGIN ? new URL(process.env.APP_ORIGIN).origin : new URL(`${requestUrl.protocol}//${host}`).origin;
    return new URL(origin).origin === expected;
  } catch { return false; }
}

export function apiError(): NextResponse {
  return NextResponse.json({ error: "Something went wrong. Please try again." }, { status: 500, headers: { "Cache-Control": "no-store" } });
}

type GuardState = { active: Set<string>; activeCount: number; requests: Map<string, number[]> };
const shared = globalThis as typeof globalThis & { __helloInhaGuard?: GuardState };
const guard: GuardState = shared.__helloInhaGuard ??= { active: new Set<string>(), activeCount: 0, requests: new Map<string, number[]>() };

export function takeRateLimit(owner: string, now = Date.now()): boolean {
  for (const [key, timestamps] of guard.requests) {
    if (!timestamps.some((timestamp) => now - timestamp < 60_000)) guard.requests.delete(key);
  }
  // The process-wide budget remains effective when someone clears their cookie.
  const globalKey = "__global__";
  const globalTimestamps = (guard.requests.get(globalKey) ?? []).filter((timestamp) => now - timestamp < 60_000);
  if (globalTimestamps.length >= 60) return false;
  const timestamps = (guard.requests.get(owner) ?? []).filter((timestamp) => now - timestamp < 60_000);
  if (timestamps.length >= 10) return false;
  globalTimestamps.push(now);
  guard.requests.set(globalKey, globalTimestamps);
  timestamps.push(now);
  guard.requests.set(owner, timestamps);
  return true;
}

export function acquireChat(owner: string): (() => void) | null {
  if (guard.active.has(owner) || guard.activeCount >= 8) return null;
  guard.active.add(owner); guard.activeCount++;
  let released = false;
  return () => { if (!released) { released = true; guard.active.delete(owner); guard.activeCount--; } };
}
