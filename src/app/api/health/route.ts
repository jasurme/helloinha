import { NextResponse } from "next/server";
import { loadCorpus } from "@/lib/notices";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const { health } = await loadCorpus();
    return NextResponse.json({ ok: true, configured: Boolean(process.env.OPENAI_API_KEY), corpus: health }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ ok: false, error: "The notice library could not be loaded." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
