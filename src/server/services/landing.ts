// The landing's back office (ADR 0025): what the owner shows on it (AppSetting `landing`) and the advertiser
// requests it brings («Get rates»): stored, announced at once in Telegram and Slack, handled on /leads.
import type { PrismaClient } from "@/generated/prisma/client";
import { sha256 } from "@/server/auth";
import type { Config } from "@/server/config";
import { RuleError } from "@/server/domain/errors";
import { DEFAULT_LANDING, PUBLIC_FORMATS, normalizeLanding, type LandingSettings, publicFormat } from "@/server/domain/landing";
import { notifySlack } from "@/server/services/slack";
import { notifyTelegram, type TgFetch } from "@/server/services/telegram";

export const LANDING_KEY = "landing";

export async function readLandingSettings(db: PrismaClient): Promise<LandingSettings> {
  const row = await db.appSetting.findUnique({ where: { key: LANDING_KEY } });
  if (!row) return DEFAULT_LANDING;
  try { return normalizeLanding(JSON.parse(row.value)); } catch { return DEFAULT_LANDING; }
}

// ---- site icons: the favicon of each of our own sites, fetched by the server once a day and served from our domain ----
export interface SiteIcon { body: Uint8Array; type: string }
const ICON_MAX = 300_000, ICON_OK_MS = 24 * 3_600_000, ICON_MISS_MS = 3_600_000;
const iconStore = globalThis as unknown as { __siteIcons?: Map<string, { at: number; icon: SiteIcon | null }> };
const sameSite = (url: string, domain: string) => { try { const h = new URL(url).hostname.toLowerCase(); return h === domain || h === `www.${domain}` || h.endsWith(`.${domain}`); } catch { return false; } };

async function grab(url: string, domain: string, fetchImpl: typeof fetch): Promise<SiteIcon | null> {
  const r = await fetchImpl(url, { redirect: "follow", signal: AbortSignal.timeout(5_000), headers: { accept: "image/*,*/*;q=0.5", "user-agent": "Mozilla/5.0 (compatible; site-icon)" } });
  if (!r.ok || !sameSite(r.url || url, domain)) return null; // a redirect off the site is not its icon
  const type = (r.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const body = new Uint8Array(await r.arrayBuffer());
  if (!body.length || body.length > ICON_MAX) return null;
  const ico = body[0] === 0 && body[1] === 0 && body[2] === 1 && body[3] === 0;
  if (type.startsWith("image/") && type !== "image/svg+xml") return { body, type };
  return ico ? { body, type: "image/x-icon" } : null; // SVG is left out: it can carry script
}
/** The icon of one of our sites: /favicon.ico, else the one its home page names. Cached for a day (an hour when there is none). */
export async function siteIcon(domain: string, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<SiteIcon | null> {
  const cache = (iconStore.__siteIcons ??= new Map());
  const hit = cache.get(domain);
  if (hit && now - hit.at < (hit.icon ? ICON_OK_MS : ICON_MISS_MS)) return hit.icon;
  let icon: SiteIcon | null = null;
  try {
    icon = await grab(`https://${domain}/favicon.ico`, domain, fetchImpl);
    if (!icon) {
      const page = await fetchImpl(`https://${domain}/`, { redirect: "follow", signal: AbortSignal.timeout(5_000), headers: { accept: "text/html" } });
      const html = page.ok && sameSite(page.url || `https://${domain}/`, domain) ? (await page.text()).slice(0, 200_000) : "";
      const tag = html.match(/<link\b[^>]*\brel=["'][^"']*\bicon\b[^"']*["'][^>]*>/i)?.[0];
      const href = tag?.match(/\bhref=["']([^"']+)["']/i)?.[1];
      if (href) { const url = new URL(href, `https://${domain}/`).toString(); if (url.startsWith("https://") && sameSite(url, domain)) icon = await grab(url, domain, fetchImpl); }
    }
  } catch { icon = null; }
  cache.set(domain, { at: now, icon });
  return icon;
}
export function dropSiteIcons() { iconStore.__siteIcons = new Map(); }

/** Places of the inventory whose name fits no public format: the landing shows them as «Custom placements». */
export async function unknownPlaces(db: PrismaClient): Promise<string[]> {
  const rows = await db.placement.findMany({ orderBy: { sortOrder: "asc" }, select: { title: true } });
  return rows.map((p) => p.title).filter((t) => publicFormat(t) === "other");
}

export async function saveLandingSettings(db: PrismaClient, raw: unknown): Promise<LandingSettings> {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (typeof r.email === "string" && r.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(r.email.trim())) throw new RuleError("email", "Проверьте e-mail", "email");
  const s = normalizeLanding(raw);
  if (typeof r.telegram === "string" && r.telegram.trim() && !s.telegram) throw new RuleError("telegram", "Telegram: имя пользователя вида @name или ссылка t.me/name", "telegram");
  const before = await db.appSetting.findUnique({ where: { key: LANDING_KEY } });
  const value = JSON.stringify(s);
  await db.$transaction([
    db.appSetting.upsert({ where: { key: LANDING_KEY }, create: { key: LANDING_KEY, value }, update: { value } }),
    db.auditLog.create({ data: { entity: "AppSetting", entityId: LANDING_KEY, field: "landing", before: before?.value ?? null, after: value } }),
  ]);
  return s;
}

// ---------- advertiser requests ----------

export const LEAD_LIMITS = { perIpHour: 5, text: 3_000 };
export const leadNo = (n: number) => `REQ-${String(n).padStart(4, "0")}`;
export interface LeadInput { name: string; company?: string; email: string; contact?: string; niches?: string[]; formats?: string[]; budget?: string; message?: string }

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const field = (f: string, msg: string) => new RuleError(f, msg, f);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const clip = (v: string | null | undefined, n: number) => (v && v.trim() ? v.trim().slice(0, n) : null);

/** The alert of a new request, Telegram HTML (Slack gets it converted). */
export function leadAlert(l: { number: number; name: string; company: string | null; email: string; contact: string | null; niches: string[]; formats: string[]; budget: string | null; message: string }, appUrl?: string): string {
  const title = (k: string) => PUBLIC_FORMATS.find((f) => f.key === k)?.title ?? k;
  const lines = [
    `💼 <b>Заявка рекламодателя ${leadNo(l.number)}</b>`,
    `${esc(l.name)}${l.company ? `, ${esc(l.company)}` : ""} · ${esc(l.email)}${l.contact ? ` · ${esc(l.contact)}` : ""}`,
    ...(l.niches.length ? [`Ниши: ${l.niches.map(esc).join(", ")}`] : []),
    ...(l.formats.length ? [`Форматы: ${l.formats.map((k) => esc(title(k))).join(", ")}`] : []),
    ...(l.budget ? [`Бюджет: ${esc(l.budget)}`] : []),
    ...(l.message ? [`<i>${esc(l.message.slice(0, 400))}${l.message.length > 400 ? "…" : ""}</i>`] : []),
  ];
  if (appUrl) lines.push(`<a href="${appUrl}/leads">Открыть заявки</a>`);
  return lines.join("\n");
}

/** Stores a request from the landing and tells the team at once; a failed alert never loses the request. */
export async function submitLead(db: PrismaClient, cfg: Config, i: LeadInput, meta: { ip: string }, fetchImpl?: TgFetch): Promise<{ id: string; number: number }> {
  const name = (i.name ?? "").trim(), email = (i.email ?? "").trim(), message = (i.message ?? "").trim();
  if (name.length < 2 || name.length > 200) throw field("name", "Tell us your name");
  if (!EMAIL.test(email) || email.length > 254) throw field("email", "Enter a valid e-mail: we reply there");
  if (message.length > LEAD_LIMITS.text) throw field("message", `Up to ${LEAD_LIMITS.text} characters`);
  const formats = (i.formats ?? []).filter((k) => PUBLIC_FORMATS.some((f) => f.key === k)).slice(0, 20);
  const slugs = new Set((await db.bundle.findMany({ select: { slug: true } })).map((b) => b.slug));
  const niches = (i.niches ?? []).filter((s) => slugs.has(s)).slice(0, 30);
  const ipHash = sha256(`${meta.ip}|${cfg.appSecret}`);
  if (await db.lead.count({ where: { ipHash, createdAt: { gte: new Date(Date.now() - 3_600_000) } } }) >= LEAD_LIMITS.perIpHour) throw field("form", "Too many requests from your address. Please try again in an hour");
  const lead = await db.lead.create({ data: { name, email, company: clip(i.company, 200), contact: clip(i.contact, 100), niches, formats, budget: clip(i.budget, 60), message, ipHash } });
  const text = leadAlert({ ...lead, niches, formats }, cfg.appUrl || undefined);
  for (const [source, send] of [["telegram", notifyTelegram], ["slack", notifySlack]] as const) {
    try { await send(db, cfg, text, fetchImpl); } catch (e) {
      await db.ingestRun.create({ data: { source, job: "lead:alert", dateFrom: new Date(), dateTo: new Date(), status: "failed", error: (e as Error).message.slice(0, 2000), finishedAt: new Date() } });
    }
  }
  return { id: lead.id, number: lead.number };
}

export async function listLeads(db: PrismaClient, status: "NEW" | "DONE") {
  const rows = await db.lead.findMany({ where: { status }, orderBy: { createdAt: status === "NEW" ? "asc" : "desc" }, take: 200 });
  return rows.map((r) => ({ ...r, niches: (r.niches as string[]) ?? [], formats: (r.formats as string[]) ?? [] }));
}

/** Marks a request handled (with a note) or brings it back; in the journal. */
export async function updateLead(db: PrismaClient, id: string, i: { done: boolean; note?: string | null }) {
  const l = await db.lead.findUniqueOrThrow({ where: { id } });
  const note = i.note?.trim() ? i.note.trim().slice(0, 2_000) : l.note;
  await db.lead.update({ where: { id }, data: { status: i.done ? "DONE" : "NEW", handledAt: i.done ? new Date() : null, note } });
  await db.auditLog.create({ data: { entity: "Lead", entityId: id, field: "status", before: l.status, after: i.done ? "DONE" : "NEW", reason: note } });
}
