import { NextResponse } from "next/server";
import { apiError, getOwner, sameOrigin, takeRateLimit } from "@/lib/http";
import { sessionStore } from "@/lib/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try { return NextResponse.json({ sessions: await sessionStore.list(await getOwner()) }, { headers: { "Cache-Control": "no-store" } }); }
  catch (error) { return apiError(error); }
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return NextResponse.json({ error: "This request is not allowed." }, { status: 403 });
  try {
    const owner = await getOwner();
    if (!takeRateLimit(owner)) return NextResponse.json({ error: "Please wait a moment before starting another chat." }, { status: 429 });
    return NextResponse.json({ session: await sessionStore.create(owner) }, { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}
