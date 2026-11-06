import { NextResponse } from "next/server";
import { apiError, getOwner, sameOrigin } from "@/lib/http";
import { sessionStore } from "@/lib/sessions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, context: Context) {
  try {
    const { id } = await context.params;
    return NextResponse.json({ session: await sessionStore.get(id, await getOwner()) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return apiError(error); }
}

export async function DELETE(request: Request, context: Context) {
  if (!sameOrigin(request)) return NextResponse.json({ error: "This request is not allowed." }, { status: 403 });
  try {
    const { id } = await context.params;
    await sessionStore.delete(id, await getOwner());
    return NextResponse.json({ ok: true });
  } catch (error) { return apiError(error); }
}
