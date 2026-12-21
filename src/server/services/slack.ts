// The Slack bot of the digest (ADR 0022): the same daily digest, week and month reports as Telegram, in
// Slack mrkdwn. The owner's IT creates the app from the manifest (docs/product/05-settings.md) and pastes
// the bot token on /settings/integrations; it is stored in AppSetting `slack` encrypted with APP_SECRET.
// The bot only posts (chat.postMessage): no events, no commands. Schedule and thresholds are the digest's,
// set in the Telegram block (defaults without it).
import type { PrismaClient } from "@/generated/prisma/client";
import { DIGEST_DEFAULTS, digestToSlack, reportTitle, type DigestKind } from "@/lib/digest";
import { addDays } from "@/lib/period";
import type { Config } from "@/server/config";
import { decryptSecret, encryptSecret } from "@/server/crypto";
import { RuleError } from "@/server/domain/errors";
import { withIngestRun } from "@/server/ingest/run";
import { digestReady } from "@/server/queries/digest";
import {
  JOB, MSK_OFFSET_H, WAIT_FOR_DATA_H, defaultFetch, digestText, dual, ipv4, lastComplete, netCause, reportsDue, startOf, unfinishedReports, telegramView, yesterdayOf, type TgFetch,
} from "@/server/services/telegram";

export const SLACK_SETTING = "slack";
export const SENT_KEY: Record<DigestKind, string> = { day: "slack_digest_sent", week: "slack_weekly_sent", month: "slack_monthly_sent" };

interface Stored { token: string; team?: string; bot?: string; channelId?: string; channelName?: string; enabled?: boolean }
export interface SlackView { team: string | null; bot: string | null; channelId: string | null; channelName: string | null; enabled: boolean }

async function readStored(db: PrismaClient): Promise<Stored | null> {
  const row = await db.appSetting.findUnique({ where: { key: SLACK_SETTING } });
  if (!row) return null;
  try { return JSON.parse(row.value) as Stored; } catch { return null; }
}
const write = (db: PrismaClient, s: Stored) => db.appSetting.upsert({ where: { key: SLACK_SETTING }, create: { key: SLACK_SETTING, value: JSON.stringify(s) }, update: { value: JSON.stringify(s) } });
const view = (s: Stored): SlackView => ({ team: s.team ?? null, bot: s.bot ?? null, channelId: s.channelId ?? null, channelName: s.channelName ?? null, enabled: s.enabled !== false });

/** What the page shows: everything but the token. */
export async function slackView(db: PrismaClient): Promise<SlackView | null> {
  const s = await readStored(db);
  return s ? view(s) : null;
}
async function token(db: PrismaClient, cfg: Config): Promise<{ s: Stored; token: string } | null> {
  const s = await readStored(db);
  return s ? { s, token: decryptSecret(s.token, cfg.appSecret) } : null;
}

const RETRY_MS = [2_000, 5_000];
/** Slack's pacing: at most one message a second in a channel; on `ratelimited` wait as `Retry-After` says (capped), twice at most. Mutable for tests. */
export const SLACK_PACE = { betweenMs: 1_000, maxWaitMs: 30_000, rateRetries: 2 };
/** Characters of one message: a section block holds 3 000, longer text is shown cut. */
export const SLACK_MAX = 2_900;
/** Words for the Web API errors the owner can act on. */
const SLACK_ERROR: Record<string, string> = {
  invalid_auth: "токен не подошёл — возьмите Bot User OAuth Token (xoxb-…) на странице OAuth & Permissions",
  not_authed: "токен не подошёл", token_revoked: "токен отозван — переустановите приложение и вставьте новый", account_inactive: "приложение отключено в воркспейсе",
  not_in_channel: "бота нет в канале — пригласите его: /invite @бот", channel_not_found: "канал не найден — пригласите бота в приватный канал и выберите его снова",
  is_archived: "канал в архиве", missing_scope: "у приложения нет нужного права — создайте его из манифеста (chat:write, chat:write.public, channels:read, groups:read)",
  ratelimited: "Slack просит подождать (лимит запросов)",
};

/** One Web API call (Bearer token, IPv4 first, two retries on a network error). The token never gets into an error text. */
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function call<T>(cfg: Config, tok: string, method: string, body: Record<string, unknown> | null, query: Record<string, string> = {}, fetchImpl: TgFetch = defaultFetch,
  sleep: (ms: number) => Promise<void> = pause, rateLeft = SLACK_PACE.rateRetries): Promise<T> {
  const scrub = (s: string) => s.split(tok).join("<token>");
  const qs = new URLSearchParams(query).toString();
  let res: Response | null = null, last = "";
  for (let attempt = 0; attempt <= RETRY_MS.length && !res; attempt++) {
    if (attempt) await sleep(RETRY_MS[attempt - 1]);
    try {
      res = await fetchImpl(`${cfg.slack.apiBase}/${method}${qs ? `?${qs}` : ""}`, {
        method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${tok}`, ...(body ? { "Content-Type": "application/json; charset=utf-8" } : {}) },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000), dispatcher: attempt === 1 ? dual : ipv4,
      });
    } catch (e) { last = netCause(e); }
  }
  if (!res) throw new RuleError("slack", scrub(`Сервер не достучался до Slack (${last}, 3 попытки)`));
  if (res.status === 429 && rateLeft > 0) {
    // Slack's rate limit: wait as it says and try the same call again
    const wait = Math.min(SLACK_PACE.maxWaitMs, Math.max(1, Number(res.headers.get("retry-after")) || 1) * 1000);
    await sleep(wait);
    return call<T>(cfg, tok, method, body, query, fetchImpl, sleep, rateLeft - 1);
  }
  const json = (await res.json().catch(() => null)) as ({ ok: boolean; error?: string } & T) | null;
  if (!res.ok || !json?.ok) {
    const code = json?.error ?? `HTTP ${res.status}`;
    throw new RuleError("slack", scrub(`Slack: ${SLACK_ERROR[code] ?? code}`));
  }
  return json as T;
}

/** Step 1: the bot token. Checked with auth.test; a token of another workspace forgets the channel of the old one. */
export async function saveSlackToken(db: PrismaClient, cfg: Config, raw: string, fetchImpl: TgFetch = defaultFetch): Promise<string> {
  const tok = raw.trim();
  if (!/^xoxb-[A-Za-z0-9-]{20,}$/.test(tok)) throw new RuleError("token", "Нужен Bot User OAuth Token вида xoxb-… со страницы OAuth & Permissions", "token");
  const enc = encryptSecret(tok, cfg.appSecret);
  const me = await call<{ team?: string; user?: string }>(cfg, tok, "auth.test", {}, {}, fetchImpl);
  const prev = await readStored(db);
  const team = me.team ?? "Slack";
  await write(db, { ...(prev && prev.team === team ? prev : {}), token: enc, team, bot: me.user ?? "bot" });
  await db.auditLog.create({ data: { entity: "AppSetting", entityId: SLACK_SETTING, field: "workspace", before: prev?.team ?? null, after: team } });
  return team;
}

export interface SlackChannel { id: string; name: string; private: boolean; member: boolean }
/** Channels to pick from: public ones and the private ones the bot was invited to. */
export async function listSlackChannels(db: PrismaClient, cfg: Config, fetchImpl: TgFetch = defaultFetch): Promise<SlackChannel[]> {
  const t = await token(db, cfg);
  if (!t) throw new RuleError("token", "Сначала сохраните токен бота", "token");
  type Ch = { id: string; name: string; is_private?: boolean; is_member?: boolean };
  const out: SlackChannel[] = [];
  let cursor = "";
  for (let page = 0; page < 50; page++) {
    const r = await call<{ channels: Ch[]; response_metadata?: { next_cursor?: string } }>(cfg, t.token, "conversations.list", null,
      { types: "public_channel,private_channel", exclude_archived: "true", limit: "200", ...(cursor ? { cursor } : {}) }, fetchImpl);
    out.push(...r.channels.map((c) => ({ id: c.id, name: c.name, private: Boolean(c.is_private), member: Boolean(c.is_member) })));
    cursor = r.response_metadata?.next_cursor ?? "";
    if (!cursor) break;
  }
  return out.sort((a, b) => Number(b.member) - Number(a.member) || a.name.localeCompare(b.name));
}

/** A channel ID (C…/G…) or a channel link (…/archives/C…) typed by hand. */
export const parseSlackChannel = (raw: string): string | null => {
  const m = raw.trim().match(/(?:archives\/)?([CG][A-Z0-9]{6,})\b/);
  return m ? m[1] : null;
};

/** A channel typed by hand, checked with conversations.info: a private channel is visible only after the bot is invited. */
export async function checkSlackChannel(db: PrismaClient, cfg: Config, raw: string, fetchImpl: TgFetch = defaultFetch): Promise<SlackChannel> {
  const t = await token(db, cfg);
  if (!t) throw new RuleError("token", "Сначала сохраните токен бота", "token");
  const id = parseSlackChannel(raw);
  if (!id) throw new RuleError("channelId", "Нужен ID канала вида C0123ABCD (Slack: название канала → внизу «ID канала») или ссылка на канал", "channelId");
  type Ch = { id: string; name: string; is_private?: boolean; is_member?: boolean; is_archived?: boolean };
  const r = await call<{ channel: Ch }>(cfg, t.token, "conversations.info", null, { channel: id }, fetchImpl).catch((e: Error) => {
    throw new RuleError("channelId", /канал не найден/.test(e.message) ? "Slack: канал не найден — если он приватный, сначала пригласите бота: /invite @" + (t.s.bot ?? "бот") : e.message, "channelId");
  });
  if (r.channel.is_archived) throw new RuleError("channelId", "Slack: канал в архиве", "channelId");
  return { id: r.channel.id, name: r.channel.name, private: Boolean(r.channel.is_private), member: Boolean(r.channel.is_member) };
}

/** Step 2: the channel and on/off. */
export async function saveSlackSettings(db: PrismaClient, i: { channelId?: string | null; channelName?: string | null; enabled: boolean }): Promise<void> {
  const prev = await readStored(db);
  if (!prev) throw new RuleError("token", "Сначала сохраните токен бота", "token");
  if (i.channelId && !/^[CG][A-Z0-9]{6,}$/.test(i.channelId)) throw new RuleError("channel", "Выберите канал из списка", "channel");
  const channelId = i.channelId || prev.channelId, channelName = i.channelId ? i.channelName || i.channelId : prev.channelName;
  await write(db, { ...prev, channelId, channelName, enabled: i.enabled });
  await db.auditLog.create({ data: { entity: "AppSetting", entityId: SLACK_SETTING, field: "settings",
    before: prev.channelId ? `#${prev.channelName ?? prev.channelId} · ${prev.enabled === false ? "выкл" : "вкл"}` : null,
    after: `${channelId ? `#${channelName ?? channelId}` : "канал не выбран"} · ${i.enabled ? "вкл" : "выкл"}` } });
}

export async function disconnectSlack(db: PrismaClient): Promise<void> {
  await db.appSetting.deleteMany({ where: { key: { in: [SLACK_SETTING, ...Object.values(SENT_KEY)] } } });
  await db.auditLog.create({ data: { entity: "AppSetting", entityId: SLACK_SETTING, field: "workspace", after: null } });
}

/** The digest's schedule and thresholds: set in the Telegram block; defaults when Telegram is not connected. */
async function digestSettings(db: PrismaClient, cfg: Config) {
  const tg = await telegramView(db, cfg).catch(() => null);
  return { hour: tg?.hour ?? 9, minAmount: tg?.minAmount ?? DIGEST_DEFAULTS.minAmount, problemMin: tg?.problemMin ?? DIGEST_DEFAULTS.problemMin,
    weekly: tg?.weekly ?? true, monthly: tg?.monthly ?? true };
}

/** Posts a report ending on `day` to the chosen channel: the same messages as Telegram, in Slack mrkdwn. */
export async function sendSlackDigest(db: PrismaClient, cfg: Config, day: string, fetchImpl: TgFetch = defaultFetch, now = new Date(), kind: DigestKind = "day"): Promise<void> {
  const t = await token(db, cfg);
  if (!t) throw new RuleError("token", "Сначала сохраните токен бота", "token");
  if (!t.s.channelId) throw new RuleError("channel", "Выберите канал: «Найти каналы»", "channel");
  const set = await digestSettings(db, cfg);
  const parts = (await digestText(db, cfg, day, set.minAmount, now, set.problemMin, kind)).flatMap((x) => splitSlack(digestToSlack(x)));
  const title = reportTitle(kind, day);
  for (const [i, text] of parts.entries()) {
    if (i) await pause(SLACK_PACE.betweenMs); // one message a second in a channel
    // a week or a month stands out: its first message opens with a header block; the text is the same as in Telegram
    const blocks = i === 0 && title ? [{ type: "header", text: { type: "plain_text", text: title, emoji: true } }, { type: "section", text: { type: "mrkdwn", text } }] : undefined;
    await call(cfg, t.token, "chat.postMessage", { channel: t.s.channelId, text, ...(blocks ? { blocks } : {}), unfurl_links: false, unfurl_media: false }, {}, fetchImpl);
  }
}

/**
 * A message longer than SLACK_MAX goes in parts, split between lines; a code block (a table) cut in two is closed
 * at the end of a part and reopened at the start of the next, so the columns stay aligned.
 */
export function splitSlack(text: string, max = SLACK_MAX): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let cur = "", inCode = false;
  for (const line of text.split("\n")) {
    const fence = (line.match(/```/g) ?? []).length % 2 === 1;
    const closing = inCode ? "\n```" : "";
    if (cur && cur.length + 1 + line.length + closing.length > max) {
      out.push(cur + closing);
      cur = inCode ? "```" : "";
    }
    cur = cur ? `${cur}\n${line}` : line;
    if (fence) inCode = !inCode;
  }
  if (cur) out.push(cur);
  return out;
}

/** A short alert to the digest channel right away (a new DMCA notice), from Telegram HTML; nothing when Slack is not connected or is off. */
export async function notifySlack(db: PrismaClient, cfg: Config, html: string, fetchImpl: TgFetch = defaultFetch): Promise<boolean> {
  const t = await token(db, cfg).catch(() => null);
  if (!t?.s.channelId || t.s.enabled === false) return false;
  await call(cfg, t.token, "chat.postMessage", { channel: t.s.channelId, text: digestToSlack(html), unfurl_links: false, unfurl_media: false }, {}, fetchImpl);
  return true;
}

/** The half-hourly tick for Slack: the same rules as Telegram (hour, data ready, Mondays, the 1st, catching up a missed week or month), its own sent marks and runs. */
export async function slackTick(db: PrismaClient, cfg: Config, fetchImpl: TgFetch = defaultFetch, now = new Date(), dryRun = false): Promise<{ status: string; skipped?: string; error?: string; due?: DigestKind[] }> {
  let t: Awaited<ReturnType<typeof token>>;
  try { t = await token(db, cfg); } catch (e) { return { status: "skipped", skipped: `Slack: ${(e as Error).message}` }; }
  if (!t || !t.s.channelId) return { status: "skipped", skipped: "Slack не подключён" };
  if (t.s.enabled === false) return { status: "skipped", skipped: "сводка в Slack выключена" };
  const set = await digestSettings(db, cfg);
  const day = yesterdayOf(now);
  const marks = await db.appSetting.findMany({ where: { key: { in: Object.values(SENT_KEY) } } });
  const mark = (k: DigestKind) => marks.find((m) => m.key === SENT_KEY[k])?.value;
  const todo = reportsDue(now, set, { day: mark("day"), week: mark("week"), month: mark("month") }, await unfinishedReports(db, "slack", now));
  if (!todo.length) return { status: "skipped", skipped: `Slack: сводка за ${day} уже отправлена` };
  const due = new Date(`${addDays(day, 1)}T00:00:00Z`).getTime() + (set.hour - MSK_OFFSET_H) * 3_600_000;
  if (now.getTime() < due) return { status: "skipped", skipped: `Slack: сводка за ${day} — в ${set.hour}:00 МСК` };
  if (now.getTime() < due + WAIT_FOR_DATA_H * 3_600_000 && !(await digestReady(db, day))) return { status: "skipped", skipped: `Slack: сводка ждёт данные за ${day}` };
  if (dryRun) return { status: "due", due: todo }; // asked what is due, not to send (MCP get_runs)
  let result: { status: string; error?: string } = { status: "ok" };
  for (const kind of todo) {
    const end = lastComplete(kind, now);
    const r = await withIngestRun(db, { source: "slack", job: JOB[kind], from: startOf(kind, end), to: end }, async () => {
      await sendSlackDigest(db, cfg, end, fetchImpl, now, kind);
      await db.appSetting.upsert({ where: { key: SENT_KEY[kind] }, create: { key: SENT_KEY[kind], value: end }, update: { value: end } });
      return { rows: 1 };
    });
    if (r.status === "failed" && result.status !== "failed") result = r;
  }
  return result;
}

export interface SlackRun { kind: DigestKind; period: string; at: string; status: string; error: string | null }
/** The last send of each report to Slack (scheduled or by hand), for the block on /settings/integrations: when, for what period, ok or why not. */
export async function slackLastRuns(db: PrismaClient): Promise<SlackRun[]> {
  const out: SlackRun[] = [];
  for (const kind of ["day", "week", "month"] as const) {
    const r = await db.ingestRun.findFirst({ where: { source: "slack", job: JOB[kind] }, orderBy: { startedAt: "desc" } });
    if (r) out.push({ kind, period: r.dateTo.toISOString().slice(0, 10), at: r.startedAt.toISOString(), status: r.status, error: r.error });
  }
  return out;
}

/** «Отправить сейчас» to Slack: the last complete day, week or month at once; logged like the scheduled one. */
export async function sendSlackNow(db: PrismaClient, cfg: Config, fetchImpl: TgFetch = defaultFetch, now = new Date(), kind: DigestKind = "day"): Promise<string> {
  const end = lastComplete(kind, now);
  const r = await withIngestRun(db, { source: "slack", job: JOB[kind], from: startOf(kind, end), to: end }, async () => { await sendSlackDigest(db, cfg, end, fetchImpl, now, kind); return { rows: 1 }; });
  if (r.status === "failed") throw new RuleError("slack", r.error ?? "Не удалось отправить");
  return end;
}
