// AdSpyglass backfill state: a window of days ingested newest-first in chunks that fit the daily
// request budget, continued on the next UTC day. docs/architecture/08-backend.md#jobs.
import type { PrismaClient } from "@/generated/prisma/client";
import { addDays } from "@/lib/period";
import { DEFAULT_PLAN, coreDayRequests, perDayRequests, type AsgPlan } from "@/server/ingest/adspyglass/plan";
import type { RawStore } from "@/server/ingest/raw-store";

export const BACKFILL_KEY = "asg_backfill";

/**
 * full — the planned per-site cuts, zones and cost (plan.ts: 2 + cuts × sites requests a day);
 * core — site money by country, networks and traffic sources + cost (1 + 3 × sites), the first stage after downtime;
 * totals — site totals only (1 request a day).
 */
export type BackfillMode = "full" | "core" | "totals";
export const BACKFILL_MODES: BackfillMode[] = ["full", "core", "totals"];

export interface BackfillState {
  from: string; to: string; siteId?: string; mode: BackfillMode;
  pending: string[]; done: string[]; failed: string[];
  startedAt: string; updatedAt: string; cancelled?: boolean; lastStop?: string;
  /** Two-stage catch-up: stage 1 (core) → stage 2 (full) over the same window. `skip` — days the full stage already has. */
  stage?: 1 | 2; then?: { mode: "full"; skip: string[] };
  /** Who set the window: the owner on the UI / a manual run, or the downtime catch-up. Absent on states saved before 2026-11. */
  origin?: "manual" | "catchup";
}

export const daysBetween = (from: string, to: string): string[] => {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
};

/** Requests one day costs: website + spot for the account plus the plan's cuts per site; core — website + core cuts per site; totals — one website request. */
export const requestsPerDay = (sites: number, mode: BackfillMode = "full", plan: AsgPlan = DEFAULT_PLAN) =>
  mode === "totals" ? 1 : mode === "core" ? coreDayRequests(plan, sites) : perDayRequests(plan, sites);

/** How many whole days still fit today once the nightly reserve is kept. */
export const daysThatFit = (used: number, budget: number, reserve: number, perDay: number) => Math.max(0, Math.floor((budget - reserve - used) / perDay));

/**
 * Default window up to T-3 (the nightly job covers T-2 and T-1): full cuts from the first day of
 * the current month (analysis starts with the month the cuts exist for); totals from the first
 * day of the previous month (one request a day buys the month-over-month comparison).
 */
export function defaultWindow(today: string, mode: BackfillMode = "full"): { from: string; to: string } {
  const t = new Date(`${today}T00:00:00Z`);
  const from = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - (mode === "totals" ? 1 : 0), 1)).toISOString().slice(0, 10);
  return { from, to: addDays(today, -3) };
}

export async function readBackfill(db: PrismaClient): Promise<BackfillState | null> {
  const s = await db.appSetting.findUnique({ where: { key: BACKFILL_KEY } });
  if (!s) return null;
  try { return JSON.parse(s.value) as BackfillState; } catch { return null; }
}

export async function saveBackfill(db: PrismaClient, state: BackfillState): Promise<void> {
  const value = JSON.stringify({ ...state, updatedAt: new Date().toISOString() });
  await db.appSetting.upsert({ where: { key: BACKFILL_KEY }, create: { key: BACKFILL_KEY, value }, update: { value } });
}

/**
 * Starts a backfill or widens the running one: days already done for the same site filter are
 * kept, everything else in the window is pending, newest first.
 */
export async function startBackfill(db: PrismaClient, w: { from: string; to: string; siteId?: string | null; mode?: BackfillMode; skip?: string[] }): Promise<BackfillState> {
  const prev = await readBackfill(db);
  const mode = w.mode ?? "full";
  const same = prev && !prev.cancelled && (prev.siteId ?? null) === (w.siteId ?? null) && (prev.mode ?? "full") === mode;
  const done = same ? prev.done.filter((d) => d >= w.from && d <= w.to) : [];
  const skip = new Set(w.skip ?? []);
  const pending = daysBetween(w.from, w.to).filter((d) => !done.includes(d) && !skip.has(d)).sort().reverse();
  // Core started from the UI is stage 1 too: the full cuts follow over the same window.
  const staged: Partial<BackfillState> = mode === "core" ? { stage: 1, then: { mode: "full", skip: [] } } : {};
  const state: BackfillState = { from: w.from, to: w.to, ...(w.siteId ? { siteId: w.siteId } : {}), mode, pending, done, failed: [],
    startedAt: same ? prev.startedAt : new Date().toISOString(), updatedAt: new Date().toISOString(), origin: "manual", ...staged };
  await saveBackfill(db, state);
  return state;
}

/**
 * How far back the worker's start looks, whatever the day of the month: a week. The raw retention
 * calls a day final after the same seven days (ADR 0019); older gaps are left to a manual backfill.
 */
export const CATCHUP_LOOKBACK_DAYS = 7;
/** Nights the account copy of a day is read on (`asg:account`: T-2…T-1 at 03:50). */
const ACCOUNT_NIGHTS = 2;

/**
 * Days of the last week whose last read never happened (ADR 0031). A finished day keeps growing in
 * AdSpyglass, so the night reads it again: the per-site cuts on each of the plan's `restateDays`
 * nights after it (04:00 UTC), the account copy on two (03:50). A worker that is down at that hour
 * does not come back to the day by itself: its numbers stay as they stood hours after midnight.
 * The stored responses tell when a day was read — every key carries the run that fetched it. A read
 * counts when its run started on the day's last night or later and finished (a run that failed, or
 * was killed with the worker, stopped somewhere in the middle):
 *  - `sites`: the day has per-site country responses, and no more than half of its active sites have
 *    one that counts. Half, not all: a site whose request keeps failing must not send the day round
 *    again at every start, and a reload of a single site is not the night's read. A day without any
 *    response is not listed: it is missing, and planCatchUp finds it in the facts;
 *  - `account`: the account-level copy has no response that counts.
 * A day is due once 04:00 of its last night has passed: until then the nightly job is still to come.
 */
export async function missedLastRead(db: PrismaClient, raw: RawStore, now: Date, plan: AsgPlan = DEFAULT_PLAN): Promise<{ sites: string[]; account: string[] }> {
  const today = now.toISOString().slice(0, 10);
  const due = (nights: number) => daysBetween(addDays(today, -CATCHUP_LOOKBACK_DAYS), addDays(today, -nights))
    .filter((d) => new Date(`${addDays(d, nights)}T04:00:00Z`) <= now);
  const [siteDays, accountDays] = [due(plan.restateDays), due(ACCOUNT_NIGHTS)];
  if (!siteDays.length && !accountDays.length) return { sites: [], account: [] };
  const active = new Set((await db.site.findMany({ where: { status: "ACTIVE", adsgSiteId: { not: null } }, select: { adsgSiteId: true } })).map((s) => String(s.adsgSiteId)));
  // day → site → the runs that stored a response; the account copy is one "site" of its own
  const read = { sites: new Map<string, Map<string, string[]>>(), account: new Map<string, Map<string, string[]>>() };
  const note = (of: Map<string, Map<string, string[]>>, day: string, site: string, run: string) => {
    const bySite = of.get(day) ?? of.set(day, new Map()).get(day)!;
    bySite.set(site, [...(bySite.get(site) ?? []), run]);
  };
  for (const key of await raw.list("raw/adspyglass/country/")) {
    const m = /^raw\/adspyglass\/country\/(\d+)\/(\d{4}-\d{2}-\d{2})\/([^/]+)\.json$/.exec(key);
    if (m && active.has(m[1]) && siteDays.includes(m[2])) note(read.sites, m[2], m[1], m[3]);
  }
  for (const key of await raw.list("raw/adspyglass/account/date/")) {
    const m = /^raw\/adspyglass\/account\/date\/(\d{4}-\d{2}-\d{2})\/([^/]+)\.json$/.exec(key);
    if (m && accountDays.includes(m[1])) note(read.account, m[1], "", m[2]);
  }
  const ids = [...read.sites.values(), ...read.account.values()].flatMap((bySite) => [...bySite.values()].flat());
  const runs = new Map((await db.ingestRun.findMany({ where: { id: { in: [...new Set(ids)] } }, select: { id: true, startedAt: true, status: true } })).map((r) => [r.id, r]));
  const counts = (ids: string[] | undefined, day: string, nights: number) => {
    const lastNight = new Date(`${addDays(day, nights)}T00:00:00Z`);
    return (ids ?? []).some((id) => {
      const run = runs.get(id);
      return run != null && (run.status === "ok" || run.status === "partial") && run.startedAt >= lastNight;
    });
  };
  return {
    sites: siteDays.filter((d) => {
      const bySite = [...(read.sites.get(d)?.values() ?? [])];
      return bySite.length > 0 && bySite.filter((ids) => counts(ids, d, plan.restateDays)).length * 2 <= bySite.length;
    }),
    account: accountDays.filter((d) => !counts(read.account.get(d)?.get(""), d, ACCOUNT_NIGHTS)),
  };
}

/**
 * Catch-up after downtime (ADR 0016, ADR 0031). Two kinds of days are queued:
 *  - missing: no per-site country cut (only ZZ totals, or nothing at all) — the days of the current
 *    month and of the last week up to yesterday. They go in two stages: core (sites, networks, money,
 *    cost), newest first, then the full cuts;
 *  - `reread`: loaded, but never read on their last night (missedLastRead). They have their money: the
 *    full cuts once, in the second stage — or as a plain full backfill when nothing is missing.
 * The second stage is for these days only: the loaded and final days in between are skipped.
 * A running backfill is left alone — except a full one saved before the stages existed (no origin:
 * what this function queued then), in the current month: it becomes core for its pending days, then
 * full for them. Returns the days queued, oldest first.
 */
export async function planCatchUp(db: PrismaClient, today: string, reread: string[] = []): Promise<string[]> {
  const prev = await readBackfill(db);
  if (prev && !prev.cancelled && prev.pending.length) {
    if ((prev.mode ?? "full") !== "full" || prev.origin || prev.stage || prev.siteId || prev.from < `${today.slice(0, 7)}-01`) return [];
    const days = [...prev.pending].sort();
    await saveBackfill(db, { ...prev, mode: "core", pending: [...days].reverse(), done: [], failed: [], stage: 1, origin: "catchup",
      then: { mode: "full", skip: prev.done }, lastStop: undefined });
    return days;
  }
  const yesterday = addDays(today, -1);
  const first = [`${today.slice(0, 7)}-01`, addDays(today, -CATCHUP_LOOKBACK_DAYS)].sort()[0];
  const rows = await db.$queryRaw<{ day: string }[]>`
    SELECT DISTINCT to_char(date, 'YYYY-MM-DD') AS day FROM "FactRevenueGeo"
    WHERE date BETWEEN ${first}::date AND ${yesterday}::date AND "countryCode" <> 'ZZ'`;
  const have = new Set(rows.map((r) => r.day));
  const missing = daysBetween(first, yesterday).filter((d) => !have.has(d));
  const again = [...new Set(reread)].filter((d) => d < today && !missing.includes(d)).sort();
  const days = [...missing, ...again].sort();
  if (!days.length) return [];
  const [from, to] = [days[0], days[days.length - 1]];
  const stamp = new Date().toISOString();
  const base = { from, to, done: [], failed: [], startedAt: stamp, updatedAt: stamp, origin: "catchup" as const };
  const state: BackfillState = missing.length
    ? { ...base, mode: "core", pending: [...missing].reverse(), stage: 1, then: { mode: "full", skip: daysBetween(from, to).filter((d) => !days.includes(d)) } }
    : { ...base, mode: "full", pending: [...again].reverse() };
  await saveBackfill(db, state);
  return days;
}

export async function cancelBackfill(db: PrismaClient): Promise<void> {
  const s = await readBackfill(db);
  if (s) await saveBackfill(db, { ...s, cancelled: true, pending: [] });
}

/**
 * After stage 1 (core) is done: stage 2 — the full cuts over the same window, minus the days the
 * full cuts already have. Returns null when there is no next stage (or nothing left for it).
 */
export async function nextStage(db: PrismaClient, state: BackfillState): Promise<BackfillState | null> {
  if (state.mode !== "core" || !state.then) return null;
  const skip = new Set(state.then.skip);
  const pending = daysBetween(state.from, state.to).filter((d) => !skip.has(d)).reverse();
  if (!pending.length) return null;
  const next: BackfillState = { from: state.from, to: state.to, ...(state.siteId ? { siteId: state.siteId } : {}), mode: state.then.mode, pending,
    done: [...skip].filter((d) => d >= state.from && d <= state.to), failed: [], startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), stage: 2, ...(state.origin ? { origin: state.origin } : {}) };
  await saveBackfill(db, next);
  return next;
}
