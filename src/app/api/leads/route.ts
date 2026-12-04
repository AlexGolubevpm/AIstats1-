// POST /api/leads — an advertiser's request from the landing (JSON). Public. A honeypot field and a minimum fill
// time keep simple bots out; the service limits requests per address. Answers { ok, number } or { error, field }.
import { config } from "@/server/config";
import { db } from "@/server/db";
import { RuleError } from "@/server/domain/errors";
import { leadNo, submitLead } from "@/server/services/landing";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (Number(req.headers.get("content-length") ?? 0) > 64 * 1024) return Response.json({ error: "Too long", field: "form" }, { status: 413 });
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b || typeof b !== "object") return Response.json({ error: "Could not read the form", field: "form" }, { status: 400 });
  const str = (k: string) => (typeof b[k] === "string" ? (b[k] as string) : "");
  const list = (k: string) => (Array.isArray(b[k]) ? (b[k] as unknown[]).filter((x): x is string => typeof x === "string") : []);
  // a bot fills every field and posts at once: answer as if it went through, store nothing
  if (str("website") || (Number(b.t) && Date.now() - Number(b.t) < 2_500)) return Response.json({ ok: true, number: leadNo(0) });
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || req.headers.get("x-real-ip") || "unknown";
  try {
    const r = await submitLead(db, config(), { name: str("name"), company: str("company"), email: str("email"), contact: str("contact"), niches: list("niches"), formats: list("formats"),
      budget: str("budget"), message: str("message") }, { ip });
    return Response.json({ ok: true, number: leadNo(r.number) });
  } catch (e) {
    if (e instanceof RuleError) return Response.json({ error: e.message, field: e.field ?? "form" }, { status: 400 });
    console.error(e);
    return Response.json({ error: "Something went wrong. Please try again", field: "form" }, { status: 500 });
  }
}
