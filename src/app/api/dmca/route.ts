// POST /api/dmca — a DMCA notice from the public form (multipart: the fields and up to 5 files). Public, outside the
// proxy (it would buffer the upload). A honeypot field and a minimum fill time keep simple bots out; the service
// limits notices per address. Answers JSON: { ok, number } or { error, field }.
import { config } from "@/server/config";
import { db } from "@/server/db";
import { RuleError } from "@/server/domain/errors";
import { DMCA_LIMITS, dmcaNo, submitComplaint, type DmcaUpload } from "@/server/services/dmca";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > DMCA_LIMITS.totalBytes + 1024 * 1024) return Response.json({ error: "All files together may be up to 25 MB", field: "files" }, { status: 413 });
  let f: FormData;
  try { f = await req.formData(); } catch { return Response.json({ error: "Could not read the form", field: "form" }, { status: 400 }); }
  const str = (k: string) => String(f.get(k) ?? "");
  // a bot fills every field and posts at once: answer as if it went through, store nothing
  if (str("website") || (Number(str("t")) && Date.now() - Number(str("t")) < 3_000)) return Response.json({ ok: true, number: dmcaNo(0) });
  const files: DmcaUpload[] = [];
  for (const v of f.getAll("files")) {
    if (typeof v === "string") continue;
    files.push({ name: v.name, type: v.type, size: v.size, data: Buffer.from(await v.arrayBuffer()) });
  }
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || req.headers.get("x-real-ip") || "unknown";
  try {
    const r = await submitComplaint(db, config(), {
      domain: str("domain"), urls: str("urls"), description: str("description"), email: str("email"), name: str("name"), company: str("company"), phone: str("phone"),
      signature: str("signature"), goodFaith: f.get("goodFaith") === "1", accuracy: f.get("accuracy") === "1",
    }, files, { ip, userAgent: req.headers.get("user-agent"), referrer: str("referrer") || null });
    return Response.json({ ok: true, number: dmcaNo(r.number) });
  } catch (e) {
    if (e instanceof RuleError) return Response.json({ error: e.message, field: e.field ?? "form" }, { status: 400 });
    console.error(e);
    return Response.json({ error: "Something went wrong. Please try again or write to us by e-mail", field: "form" }, { status: 500 });
  }
}
