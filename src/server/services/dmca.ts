// DMCA takedown notices (ADR 0024). Anyone can file one at xhubtraffic.com/dmca: the site, the URLs, what is
// infringed, files, contact e-mail, the statements a notice needs and a typed signature. The team sees them on
// /complaints (new → in progress → closed); a new one is announced at once in Telegram and Slack, and the
// morning digest lists what is new and what is still open.
import type { DmcaResolution, DmcaStatus, PrismaClient } from "@/generated/prisma/client";
import type { Config } from "@/server/config";
import { sha256 } from "@/server/auth";
import { RuleError } from "@/server/domain/errors";
import { notifySlack } from "@/server/services/slack";
import { notifyTelegram, type TgFetch } from "@/server/services/telegram";

export const DMCA_LIMITS = { files: 5, fileBytes: 10 * 1024 * 1024, totalBytes: 25 * 1024 * 1024, urls: 200, text: 5_000, perIpHour: 5 };
/** What can be attached: evidence and the notice itself. */
export const DMCA_FILE_TYPES: Record<string, string> = {
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif",
  txt: "text/plain", eml: "message/rfc822", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};
/** Hours a notice may stay open before the digest calls it overdue: takedowns are expected to be expeditious. */
export const DMCA_SLA_H = 48;
export const dmcaNo = (n: number) => `DMCA-${String(n).padStart(4, "0")}`;
export const DMCA_STATUS_LABEL: Record<DmcaStatus, string> = { NEW: "Новые", IN_PROGRESS: "В работе", CLOSED: "Закрытые" };
export const DMCA_RESOLUTION_LABEL: Record<DmcaResolution, string> = { REMOVED: "Контент удалён", REJECTED: "Отклонена", DUPLICATE: "Дубль", OTHER: "Другое" };

/** The domains the form offers: the network's live sites. */
export async function dmcaDomains(db: PrismaClient): Promise<string[]> {
  return (await db.site.findMany({ where: { status: { not: "ARCHIVED" } }, select: { domain: true }, orderBy: { domain: "asc" } })).map((s) => s.domain);
}

const host = (u: string) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ""); } catch { return null; } };
/** The domain to preselect: `?site=` when it is ours, else the site the visitor came from (Referer), else none. */
export function pickDomain(domains: string[], site?: string | null, referrer?: string | null): string | null {
  const ours = (h: string | null) => (h ? domains.find((d) => h === d || h.endsWith(`.${d}`)) ?? null : null);
  return ours(site ? site.toLowerCase().replace(/^www\./, "") : null) ?? ours(referrer ? host(referrer) : null);
}

export interface DmcaInput {
  domain: string; urls: string; description: string; email: string; name: string; company?: string; phone?: string;
  signature: string; goodFaith: boolean; accuracy: boolean;
}
export interface DmcaUpload { name: string; type: string; size: number; data: Buffer }
export interface DmcaMeta { ip: string; userAgent?: string | null; referrer?: string | null }

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const field = (f: string, msg: string) => new RuleError(f, msg, f);

/** The URLs as typed: one per line (or separated by spaces / commas), http(s) only, no duplicates. */
export function parseUrls(raw: string): { urls: string[]; bad: string[] } {
  const items = raw.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
  const urls: string[] = [], bad: string[] = [];
  for (const x of items) {
    try { const u = new URL(x); if (u.protocol === "http:" || u.protocol === "https:") { if (!urls.includes(u.toString())) urls.push(u.toString()); continue; } } catch { /* below */ }
    bad.push(x);
  }
  return { urls, bad };
}

function checkFiles(files: DmcaUpload[]): DmcaUpload[] {
  const real = files.filter((f) => f.size > 0);
  if (real.length > DMCA_LIMITS.files) throw field("files", `Attach at most ${DMCA_LIMITS.files} files`);
  let total = 0;
  for (const f of real) {
    const ext = f.name.toLowerCase().split(".").pop() ?? "";
    if (!DMCA_FILE_TYPES[ext]) throw field("files", `${f.name}: allowed types are ${Object.keys(DMCA_FILE_TYPES).join(", ")}`);
    if (f.size > DMCA_LIMITS.fileBytes) throw field("files", `${f.name}: a file may be up to 10 MB`);
    total += f.size;
  }
  if (total > DMCA_LIMITS.totalBytes) throw field("files", "All files together may be up to 25 MB");
  return real;
}

/**
 * Files a notice. Everything a valid notice needs is required (17 U.S.C. § 512(c)(3)): the work and the URLs, contact
 * e-mail, the good-faith and accuracy statements, a signature. An address filing more than five an hour is refused.
 * The team is told at once; a failed alert never loses the notice.
 */
export async function submitComplaint(db: PrismaClient, cfg: Config, i: DmcaInput, files: DmcaUpload[], meta: DmcaMeta, fetchImpl?: TgFetch): Promise<{ id: string; number: number }> {
  const domains = await dmcaDomains(db);
  const domain = i.domain.trim().toLowerCase();
  if (!domains.includes(domain)) throw field("domain", "Choose the site from the list");
  const { urls, bad } = parseUrls(i.urls ?? "");
  if (bad.length) throw field("urls", `Not a URL: ${bad.slice(0, 3).join(", ")}${bad.length > 3 ? "…" : ""}`);
  if (!urls.length) throw field("urls", "List at least one URL of the infringing material");
  if (urls.length > DMCA_LIMITS.urls) throw field("urls", `At most ${DMCA_LIMITS.urls} URLs in one notice`);
  const description = (i.description ?? "").trim();
  if (description.length < 10) throw field("description", "Describe the copyrighted work and the infringement");
  if (description.length > DMCA_LIMITS.text) throw field("description", `Up to ${DMCA_LIMITS.text} characters`);
  const email = (i.email ?? "").trim();
  if (!EMAIL.test(email) || email.length > 254) throw field("email", "Enter a valid e-mail: we reply there");
  const name = (i.name ?? "").trim();
  if (name.length < 2 || name.length > 200) throw field("name", "Enter your full name");
  if (!i.goodFaith || !i.accuracy) throw field("statements", "Both statements are required for a DMCA notice");
  const signature = (i.signature ?? "").trim();
  if (signature.length < 2 || signature.length > 200) throw field("signature", "Type your full name as your electronic signature");
  const real = checkFiles(files);
  const ipHash = sha256(`${meta.ip}|${cfg.appSecret}`);
  const recent = await db.dmcaComplaint.count({ where: { ipHash, createdAt: { gte: new Date(Date.now() - 3_600_000) } } });
  if (recent >= DMCA_LIMITS.perIpHour) throw field("form", "Too many notices from your address. Please try again in an hour");
  const site = await db.site.findUnique({ where: { domain }, select: { id: true } });
  const clip = (v: string | null | undefined, n: number) => (v ? v.trim().slice(0, n) || null : null);
  const c = await db.dmcaComplaint.create({
    data: {
      domain, siteId: site?.id ?? null, urls, description, email, name, company: clip(i.company, 200), phone: clip(i.phone, 50), signature, statements: true,
      referrer: clip(meta.referrer, 500), ipHash, userAgent: clip(meta.userAgent, 300),
      files: { create: real.map((f) => ({ name: f.name.slice(0, 200), mime: DMCA_FILE_TYPES[f.name.toLowerCase().split(".").pop()!] ?? f.type, size: f.size, data: new Uint8Array(f.data) })) },
    },
  });
  await db.auditLog.create({ data: { entity: "DmcaComplaint", entityId: c.id, field: "status", after: "NEW", reason: `${dmcaNo(c.number)} · ${domain} · ${urls.length} URL` } });
  await announce(db, cfg, c.id, fetchImpl);
  return { id: c.id, number: c.number };
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The alert of a new notice, Telegram HTML (Slack gets it converted). */
export function dmcaAlert(c: { number: number; domain: string; urls: unknown; email: string; name: string; company: string | null; description: string; files: number }, appUrl?: string): string {
  const urls = Array.isArray(c.urls) ? (c.urls as string[]) : [];
  const lines = [
    `🚨 <b>DMCA ${dmcaNo(c.number)} · ${esc(c.domain)}</b>`,
    `${urls.length} URL · ${esc(c.name)}${c.company ? `, ${esc(c.company)}` : ""} · ${esc(c.email)}${c.files ? ` · файлов ${c.files}` : ""}`,
    ...urls.slice(0, 3).map((u) => `• ${esc(u)}`),
    ...(urls.length > 3 ? [`• …ещё ${urls.length - 3}`] : []),
    `<i>${esc(c.description.slice(0, 300))}${c.description.length > 300 ? "…" : ""}</i>`,
    `Ответить в течение ${DMCA_SLA_H} ч.`,
  ];
  if (appUrl) lines.push(`<a href="${appUrl}/complaints">Открыть жалобу</a>`);
  return lines.join("\n");
}

/** Tells the team about a new notice in Telegram and Slack; an error is logged, never thrown at the complainant. */
async function announce(db: PrismaClient, cfg: Config, id: string, fetchImpl?: TgFetch) {
  const c = await db.dmcaComplaint.findUniqueOrThrow({ where: { id }, include: { _count: { select: { files: true } } } });
  const text = dmcaAlert({ ...c, files: c._count.files }, cfg.appUrl || undefined);
  for (const [name, send] of [["telegram", notifyTelegram], ["slack", notifySlack]] as const) {
    try { await send(db, cfg, text, fetchImpl); } catch (e) {
      await db.ingestRun.create({ data: { source: name, job: "dmca:alert", dateFrom: new Date(), dateTo: new Date(), status: "failed", error: (e as Error).message.slice(0, 2000), finishedAt: new Date() } });
    }
  }
}

// ---------- the team's side ----------

export async function dmcaCounts(db: PrismaClient): Promise<Record<DmcaStatus, number>> {
  const rows = await db.dmcaComplaint.groupBy({ by: ["status"], _count: { _all: true } });
  return { NEW: 0, IN_PROGRESS: 0, CLOSED: 0, ...Object.fromEntries(rows.map((r) => [r.status, r._count._all])) };
}

export async function listComplaints(db: PrismaClient, status: DmcaStatus) {
  const rows = await db.dmcaComplaint.findMany({ where: { status }, orderBy: status === "CLOSED" ? { closedAt: "desc" } : { createdAt: "asc" }, take: 200,
    include: { _count: { select: { files: true } } } });
  return rows.map(({ _count, ...r }) => ({ ...r, urls: (r.urls as string[]) ?? [], files: _count.files }));
}

export async function getComplaint(db: PrismaClient, id: string) {
  const c = await db.dmcaComplaint.findUnique({ where: { id }, include: { files: { select: { id: true, name: true, mime: true, size: true } } } });
  if (!c) return null;
  const history = await db.auditLog.findMany({ where: { entity: "DmcaComplaint", entityId: id }, orderBy: { at: "asc" } });
  return { ...c, urls: (c.urls as string[]) ?? [], history };
}

/** Status changes, each in the journal: take in work (with who), close (with how), reopen; the note is saved with any. */
export async function updateComplaint(db: PrismaClient, id: string, i: { action: "take" | "close" | "reopen" | "note"; assignee?: string | null; resolution?: string | null; note?: string | null }) {
  const c = await db.dmcaComplaint.findUniqueOrThrow({ where: { id } });
  const note = i.note?.trim() ? i.note.trim().slice(0, 5_000) : c.note;
  const data: Record<string, unknown> = { note };
  let after = c.status as string;
  if (i.action === "take") {
    if (c.status === "CLOSED") throw new RuleError("status", "Жалоба закрыта — сначала откройте её заново");
    data.status = "IN_PROGRESS"; data.takenAt = c.takenAt ?? new Date(); data.assignee = i.assignee?.trim() || c.assignee; after = "IN_PROGRESS";
  } else if (i.action === "close") {
    if (!i.resolution || !(i.resolution in DMCA_RESOLUTION_LABEL)) throw new RuleError("resolution", "Выберите итог: удалено, отклонена, дубль или другое", "resolution");
    data.status = "CLOSED"; data.resolution = i.resolution; data.closedAt = new Date(); after = `CLOSED · ${i.resolution}`;
  } else if (i.action === "reopen") {
    data.status = "IN_PROGRESS"; data.closedAt = null; data.resolution = null; after = "IN_PROGRESS";
  }
  await db.dmcaComplaint.update({ where: { id }, data });
  await db.auditLog.create({ data: { entity: "DmcaComplaint", entityId: id, field: i.action === "note" ? "note" : "status",
    before: i.action === "note" ? c.note : c.status, after: i.action === "note" ? note : after, reason: i.action === "close" || i.action === "note" ? note : null } });
}

export async function complaintFile(db: PrismaClient, id: string) {
  return db.dmcaFile.findUnique({ where: { id } });
}

// ---------- for the morning digest ----------

export interface DmcaDigest { fresh: { number: number; domain: string; urls: number; at: string }[]; newOpen: number; inProgress: number; overdue: { number: number; domain: string; hours: number; status: DmcaStatus }[] }
/** New notices of the report's period, what is open, and what has been open longer than DMCA_SLA_H. Null when there is nothing. */
export async function dmcaDigest(db: PrismaClient, from: string, to: string, now = new Date()): Promise<DmcaDigest | null> {
  const [fresh, open] = await Promise.all([
    db.dmcaComplaint.findMany({ where: { createdAt: { gte: new Date(`${from}T00:00:00Z`), lt: new Date(new Date(`${to}T00:00:00Z`).getTime() + 86_400_000) } }, orderBy: { createdAt: "asc" } }),
    db.dmcaComplaint.findMany({ where: { status: { in: ["NEW", "IN_PROGRESS"] } }, orderBy: { createdAt: "asc" } }),
  ]);
  if (!fresh.length && !open.length) return null;
  const hours = (d: Date) => Math.floor((now.getTime() - d.getTime()) / 3_600_000);
  return {
    fresh: fresh.map((c) => ({ number: c.number, domain: c.domain, urls: Array.isArray(c.urls) ? (c.urls as string[]).length : 0, at: c.createdAt.toISOString() })),
    newOpen: open.filter((c) => c.status === "NEW").length, inProgress: open.filter((c) => c.status === "IN_PROGRESS").length,
    overdue: open.filter((c) => hours(c.createdAt) >= DMCA_SLA_H).map((c) => ({ number: c.number, domain: c.domain, hours: hours(c.createdAt), status: c.status })),
  };
}
