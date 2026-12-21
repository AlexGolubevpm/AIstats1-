// What a start of the worker has to read again (ADR 0031): the days whose last night's read did not
// happen, or left something unread. The stored raw responses are the record of what was read and
// when: every key carries the run that fetched it, and the run its start and how it ended.
import type { PrismaClient } from "@/generated/prisma/client";
import { addDays } from "@/lib/period";
import { ACCOUNT_CUTS } from "@/server/ingest/adspyglass/ingest";
import { DEFAULT_PLAN, enabledCuts, type AsgPlan, type CutKey } from "@/server/ingest/adspyglass/plan";
import type { RawStore } from "@/server/ingest/raw-store";
import { CATCHUP_LOOKBACK_DAYS, daysBetween } from "./backfill";

/** Nights the account copy of a day is read on (`asg:account`: T-2…T-1 at 03:50). */
const ACCOUNT_NIGHTS = 2;
/**
 * The per-site cuts whose response is stored whenever it comes, in a raw folder named like the cut.
 * The two filtered history cuts (popunder_geo, source_t12) are not among them: a site may have
 * nothing to ask them for, so their absence says nothing.
 */
const STORED_CUTS: CutKey[] = ["country", "network", "device", "traffic_source", "ad_type", "hour", "platform", "browser"];
/** Zones are stored as `spot`: per site, or one response for the whole account when they fall back to it. */
const ZONES = "spot";
const ACCOUNT = "*";

/**
 * Days of the last week whose last read never happened, or was left short (ADR 0031). A finished
 * day keeps growing in AdSpyglass, so the night reads it again: the per-site cuts on each of the
 * plan's `restateDays` nights after it (04:00 UTC), the account copy on two (03:50). A worker that
 * is down at that hour does not come back to the day by itself, and neither does a night whose
 * request for a cut was given up: the numbers stay as they stood hours after midnight, or are not
 * there at all. A response counts when its run started on the day's last night or later and
 * finished — a run that failed, or was killed with the worker, stopped somewhere in the middle:
 *  - `sites`: an active site that has a country response for the day lacks a response that counts
 *    for one of the plan's cuts, or for its zones (per site, or the account-level one they fall
 *    back to). A day without any country response is not listed: it is missing, and planCatchUp
 *    finds it in the facts;
 *  - `account`: one of the three account-level cuts has no response that counts.
 * A day is due once 04:00 of its last night has passed: until then the nightly job is still to come.
 */
export async function missedLastRead(db: PrismaClient, raw: RawStore, now: Date, plan: AsgPlan = DEFAULT_PLAN): Promise<{ sites: string[]; account: string[] }> {
  const today = now.toISOString().slice(0, 10);
  const due = (nights: number) => daysBetween(addDays(today, -CATCHUP_LOOKBACK_DAYS), addDays(today, -nights))
    .filter((d) => new Date(`${addDays(d, nights)}T04:00:00Z`) <= now);
  const [siteDays, accountDays] = [due(plan.restateDays), due(ACCOUNT_NIGHTS)];
  if (!siteDays.length && !accountDays.length) return { sites: [], account: [] };
  const active = (await db.site.findMany({ where: { status: "ACTIVE", adsgSiteId: { not: null } }, select: { adsgSiteId: true } })).map((s) => String(s.adsgSiteId));
  const cuts = [...enabledCuts(plan).map((c) => c.key).filter((k) => STORED_CUTS.includes(k)), ZONES];

  // folder | day | site (ACCOUNT: no site) → the runs that stored a response
  const read = new Map<string, string[]>();
  const list = async (folder: string, days: string[]) => {
    const key = new RegExp(`^raw/adspyglass/${folder}/(?:(\\d+)/)?(\\d{4}-\\d{2}-\\d{2})/([^/]+)\\.json$`);
    for (const k of await raw.list(`raw/adspyglass/${folder}/`)) {
      const m = key.exec(k);
      if (!m || !days.includes(m[2])) continue;
      const at = `${folder}|${m[2]}|${m[1] ?? ACCOUNT}`;
      read.set(at, [...(read.get(at) ?? []), m[3]]);
    }
  };
  for (const cut of cuts) await list(cut, siteDays);
  for (const cut of ACCOUNT_CUTS) await list(`account/${cut}`, accountDays);

  const runs = new Map((await db.ingestRun.findMany({ where: { id: { in: [...new Set([...read.values()].flat())] } }, select: { id: true, startedAt: true, status: true } })).map((r) => [r.id, r]));
  const counts = (folder: string, day: string, site: string, nights: number) => {
    const lastNight = new Date(`${addDays(day, nights)}T00:00:00Z`);
    return (read.get(`${folder}|${day}|${site}`) ?? []).some((id) => {
      const run = runs.get(id);
      return run != null && (run.status === "ok" || run.status === "partial") && run.startedAt >= lastNight;
    });
  };
  const complete = (day: string, site: string) => cuts.every((cut) => counts(cut, day, site, plan.restateDays) || (cut === ZONES && counts(ZONES, day, ACCOUNT, plan.restateDays)));
  return {
    sites: siteDays.filter((d) => active.some((site) => read.has(`country|${d}|${site}`) && !complete(d, site))),
    account: accountDays.filter((d) => !ACCOUNT_CUTS.every((cut) => counts(`account/${cut}`, d, ACCOUNT, ACCOUNT_NIGHTS))),
  };
}
