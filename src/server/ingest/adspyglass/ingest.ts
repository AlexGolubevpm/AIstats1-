// AdSpyglass ingest. Request plan is built for ADOK's limits and set on /settings/integrations (plan.ts, ADR 0016):
//  - hourly: ONE account-level request per day in the window (yesterday + today, group_by=website) → site totals
//    (country ZZ); a day that already has its cuts gets the fresh total's network side spread over them (ADR 0026);
//  - nightly: zones from the spot cut — per site with platforms_ids[] when the plan says so (the
//    domain in the spot name is then only a check), otherwise ONE account-level request per day —
//    and per site the enabled cuts: country (always), network (adnetwork_squashed), device, traffic
//    source, ad_type (format), hour, platform (OS), browser.
// In the per-site country and device cuts ADOK scopes only the site's own fields; the ad network
// side (broker_income, broker_hits) is not per site there, so the site total from the website cut
// is spread over the cells instead (map.ts allocateBroker). The network cut is per site as is.
// The country cut's own revenue estimate is reconciled with the site total: > 2% apart is
// reported (spec readiness check "revenue matches the AdSpyglass cabinet ±2%").
// ADOK scopes a report to a site only with platforms_ids[] (website_id is silently ignored).
// Each per-site response is still checked against the site's own hits and rejected when it is
// larger, so account data is never written into a site (docs/architecture/08-backend.md#asg-limits).
// Country-level rows for a (date, site) replace its site-total row, never add to it,
// so a day is never counted twice whichever job ran last. A later site total does not bring the
// ZZ row back: it restates the network side of the stored rows (restateBroker).
import Decimal from "decimal.js";
import { addDays } from "@/lib/period";
import { reapplyPayouts } from "@/server/services/finance";
import type { PrismaClient } from "@/generated/prisma/client";
import { matchPlacement } from "@/server/domain/inventory";
import { matchZonesToPlacements } from "@/server/services/inventory";
import { CountryResolver } from "@/server/ingest/normalize";
import { rawKey, type RawStore } from "@/server/ingest/raw-store";
import { AsgClient, AsgError, type AsgRow, type ReportParams } from "./client";
import { BY_LOADS, BY_STORED, allocateBroker, allocateFormats, mapCountryRows, mapDeviceRows, mapFormatRows, mapHourRows, mapNetworkRows, mapSpotRows, mapTechRows, mapTrafficSourceRows, mapWebsiteRows, optionalFields,
  type DeviceCell, type FormatCell, type GeoCell, type HourCell, type Measures, type NetworkCell, type TechCell, type TrafficSourceCell } from "./map";
import { DEFAULT_PLAN, type AsgPlan } from "./plan";
import { T12, T12_TIERS, countryValues, popunderScoped, readBuyingFilters, spotValues, t12Revenue, t12Scoped } from "./filters";

export interface AsgIngestDeps { db: PrismaClient; client: AsgClient; raw: RawStore; runId: string }

/** How many more times a report ADOK could not build is asked for. */
export const BUILD_RETRIES = 2;
/**
 * A report ADOK could not build is asked for again (ADR 0031): the client's `bad_request` — an answer that is not
 * rows, or a 422, which ADOK also gives when the build itself fails. The error is on their side and passes. On
 * 21 Dec 2026 one request in fifty to a hundred ended «вернул не массив строк», without pausing the queue, while
 * the same request seconds later came back; each failure cost a cut of a site, the zones of a whole day or a run.
 * Every attempt is a request like any other: it waits its turn and takes the daily budget. A refusal that pauses
 * the queue (keys, 429, connection), the budget stop and a 5xx the client has already waited out are not asked again.
 */
async function ask(client: AsgClient, p: ReportParams): Promise<AsgRow[]> {
  for (let attempt = 0; ; attempt++) {
    try { return await client.report(p); } catch (e) {
      if (!(e instanceof AsgError) || e.kind !== "bad_request" || attempt >= BUILD_RETRIES) throw e;
    }
  }
}

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const dec = (v: number) => new Decimal(v).toDecimalPlaces(4).toString();

export async function loadResolver(db: PrismaClient): Promise<CountryResolver> {
  const [countries, aliases] = await Promise.all([db.country.findMany(), db.countryAlias.findMany()]);
  return new CountryResolver(countries, aliases);
}

export async function saveUnresolved(db: PrismaClient, r: CountryResolver): Promise<void> {
  for (const u of r.unresolved.values()) {
    await db.unresolvedAlias.upsert({
      where: { source_raw: { source: u.source, raw: u.raw } },
      create: { source: u.source, raw: u.raw, rows: u.rows },
      update: { rows: { increment: u.rows }, lastSeenAt: new Date() },
    });
  }
}

async function networkId(db: PrismaClient, slug = "asg_all"): Promise<string> {
  return (await db.network.findUniqueOrThrow({ where: { slug } })).id;
}

/** Replaces all geo rows of (date, site). `level = site` never overwrites country-level data. */
export async function writeGeo(db: PrismaClient, date: string, siteId: string, cells: GeoCell[], level: "site" | "country", netId: string): Promise<number> {
  return db.$transaction(async (tx) => {
    if (level === "site") {
      const detailed = await tx.factRevenueGeo.count({ where: { date: d(date), siteId, countryCode: { not: "ZZ" } } });
      if (detailed > 0) return 0;
    }
    await tx.factRevenueGeo.deleteMany({ where: { date: d(date), siteId } });
    const data = cells.filter((c) => c.m.pageLoads || c.m.impsOwn || c.m.revenue).map((c) => ({
      date: d(date), siteId, networkId: netId, countryCode: c.countryCode, device: "UNKNOWN" as const,
      pageLoads: c.m.pageLoads, impsOwn: c.m.impsOwn, impsNetwork: c.m.impsNetwork, clicks: c.m.clicks, revenueReported: dec(c.m.revenue), ...optionalFields(c.m),
    }));
    if (data.length) await tx.factRevenueGeo.createMany({ data });
    return data.length;
  });
}

type StoredRow = { pageLoads: number; impsOwn: number; impsNetwork: number; clicks: number; revenueReported: unknown; predictedIncome: unknown };
const units = (v: unknown) => Math.round(Number(v ?? 0) * 10_000);

/** Stored rows of one cut whose network side changes when the site total is spread over them again; none when the cut already adds up to it. */
function respread<T extends StoredRow>(rows: T[], total: Measures): { row: T; data: { revenueReported: string; impsNetwork: number } }[] {
  if (!rows.length) return [];
  if (rows.reduce((a, r) => a + units(r.revenueReported), 0) === units(total.revenue) && rows.reduce((a, r) => a + r.impsNetwork, 0) === total.impsNetwork) return [];
  const cells = rows.map((row) => ({ row, m: { pageLoads: row.pageLoads, impsOwn: row.impsOwn, impsNetwork: row.impsNetwork, clicks: row.clicks, revenue: Number(row.revenueReported), predicted: Number(row.predictedIncome ?? 0) } }));
  return allocateBroker(cells, total, BY_STORED) // the split the cut was written with, scaled to the new total
    .filter((c) => units(c.m.revenue) !== units(c.row.revenueReported) || c.m.impsNetwork !== c.row.impsNetwork)
    .map((c) => ({ row: c.row, data: { revenueReported: dec(c.m.revenue), impsNetwork: c.m.impsNetwork } }));
}

/**
 * A fresh site total over a day that already has its cuts (ADR 0026). Networks report to AdSpyglass
 * with a delay, so a finished day keeps growing after the nightly run. The cuts whose network side
 * is spread from the site total anyway (countries, devices, formats, hours, platforms and browsers)
 * keep the split they were stored with, scaled to the new total; the site's own figures (loads,
 * impressions, clicks) stay as the cut reported them. No API calls. Networks, traffic sources and
 * zones come from ADOK per site as they are and wait for the nightly run.
 */
export async function restateBroker(db: PrismaClient, date: string, siteId: string, total: Measures): Promise<number> {
  const where = { date: d(date), siteId };
  return db.$transaction(async (tx) => {
    let n = 0;
    const put = async <T extends StoredRow>(rows: T[], save: (row: T, data: { revenueReported: string; impsNetwork: number }) => Promise<unknown>) => {
      for (const x of respread(rows, total)) { await save(x.row, x.data); n++; }
    };
    await put(await tx.factRevenueGeo.findMany({ where }), (r, data) => tx.factRevenueGeo.updateMany({ where: { ...where, networkId: r.networkId, countryCode: r.countryCode, device: r.device }, data }));
    await put(await tx.factRevenueDevice.findMany({ where }), (r, data) => tx.factRevenueDevice.updateMany({ where: { ...where, device: r.device }, data }));
    await put(await tx.factRevenueFormat.findMany({ where }), (r, data) => tx.factRevenueFormat.updateMany({ where: { ...where, format: r.format }, data }));
    await put(await tx.factRevenueHour.findMany({ where }), (r, data) => tx.factRevenueHour.updateMany({ where: { ...where, hour: r.hour }, data }));
    for (const kind of ["PLATFORM", "BROWSER"] as const) {
      await put(await tx.factRevenueTech.findMany({ where: { ...where, kind } }), (r, data) => tx.factRevenueTech.updateMany({ where: { ...where, kind, name: r.name }, data }));
    }
    return n;
  });
}

/** Hourly: account-level totals per site. Unknown sites are recorded for /settings/sites. */
export async function ingestSiteTotals(deps: AsgIngestDeps, dates: string[]): Promise<{ rows: number; unknown: string[] }> {
  const { db, client, raw, runId } = deps;
  const sites = await db.site.findMany({ where: { status: "ACTIVE" } });
  const byId = new Map(sites.filter((s) => s.adsgSiteId).map((s) => [s.adsgSiteId!, s]));
  const byDomain = new Map(sites.map((s) => [s.domain, s]));
  const netId = await networkId(db);
  const unknown = new Set<string>();
  let rows = 0;
  for (const date of dates) {
    const body = await ask(client, { from: date, to: date, groupBy: "website" });
    await raw.put(rawKey("adspyglass", "website", date, runId), body);
    for (const t of mapWebsiteRows(body)) {
      const site = (t.adsgSiteId && byId.get(t.adsgSiteId)) || byDomain.get(t.domain);
      if (!site) { unknown.add(`${t.adsgSiteId ?? ""}|${t.domain}`); continue; }
      rows += await writeGeo(db, date, site.id, [{ countryCode: "ZZ", m: t.m }], "site", netId);
      rows += await restateBroker(db, date, site.id, t.m); // a day with its cuts in: the total's network side goes over them
    }
  }
  if (unknown.size) {
    await db.appSetting.upsert({ where: { key: "asg_unknown_sites" }, create: { key: "asg_unknown_sites", value: JSON.stringify([...unknown]) },
      update: { value: JSON.stringify([...unknown]) } });
  }
  await reapplyPayouts(db, dates); // a paid month keeps its confirmed amounts after the rows were rewritten
  return { rows, unknown: [...unknown] };
}

/** Cuts over the whole account, as the cabinet shows a day: the day's total, traffic sources, ad networks. */
export const ACCOUNT_CUTS = ["date", "traffic_source", "adnetwork_squashed"] as const;

/**
 * Daily (asg:account, ADR 0030): the account-level cuts of each day are stored as they came —
 * nothing is written to the facts. The cabinet's total of a day can be larger than the sum over
 * sites: ADOK does not tie every network's revenue to a site, and the service reads per site.
 * A day where the two are more than 2% apart is reported, so the gap is seen and can be traced
 * to a source or a network in the stored responses (MCP get_asg_raw).
 */
export async function ingestAccountCuts(deps: AsgIngestDeps, dates: string[]): Promise<{ rows: number; failed: string[] }> {
  const { db, client, raw, runId } = deps;
  const money = (v: number) => `$${v.toFixed(2)}`;
  let rows = 0;
  const failed: string[] = [];
  for (const date of dates) {
    for (const cut of ACCOUNT_CUTS) {
      try {
        const body = await ask(client, { from: date, to: date, groupBy: cut });
        await raw.put(rawKey("adspyglass", `account/${cut}`, date, runId), body);
        rows += body.length;
        if (cut !== "date" || !body.length) continue;
        const account = body.reduce((a, r) => a + (Number(r.broker_income) || 0), 0);
        const stored = await db.factRevenueGeo.aggregate({ _sum: { revenueReported: true }, where: { date: d(date) } });
        const sites = Number(stored._sum.revenueReported ?? 0);
        if (reconcile(sites, account) != null) {
          failed.push(`${date.slice(8, 10)}.${date.slice(5, 7)}: в кабинете ${money(account)}, по сайтам ${money(sites)} — ${(Math.abs(account - sites) / account * 100).toFixed(1)}% выручки не привязано к сайтам`);
        }
      } catch (e) {
        if (e instanceof AsgError && (e.pausesQueue || e.kind === "budget")) throw e;
        failed.push(`${date} ${cut} по аккаунту: ${(e as Error).message}`);
      }
    }
  }
  return { rows, failed };
}

// Versioned by filter name: a flag raised while website_id was used does not block platforms_ids.
export const FILTER_IGNORED_KEY = "asg_site_filter_ignored:platforms_ids";
const RECHECK_DAYS = 7;

/** A per-site response larger than the site itself means the filter was ignored. */
export function scopedToSite(cellsHits: number, siteHits: number | undefined): boolean {
  if (siteHits == null) return true; // no reference: cannot tell, trust it
  return cellsHits <= siteHits * 1.05 + 10;
}

async function filterIgnoredRecently(db: PrismaClient): Promise<string | null> {
  const s = await db.appSetting.findUnique({ where: { key: FILTER_IGNORED_KEY } });
  if (!s) return null;
  return Date.now() - s.updatedAt.getTime() < RECHECK_DAYS * 86_400_000 ? s.value : null;
}

/**
 * Nightly: country cut per site. One account-level website request per day gives each site's
 * hits to check the per-site responses against; the first unscoped response stops the cut
 * for the whole run (and for a week), since every further request would be wasted.
 */
export async function ingestSiteGeo(deps: AsgIngestDeps, dates: string[], siteFilter?: string, plan: AsgPlan = DEFAULT_PLAN): Promise<{ rows: number; failed: string[]; skipped?: string }> {
  const { db, client, raw, runId } = deps;
  const on = plan.cuts;
  const ignored = await filterIgnoredRecently(db);
  if (ignored) return { rows: 0, failed: [], skipped: `гео по сайтам пропущено: ${ignored}` };
  const sites = await db.site.findMany({ where: { status: "ACTIVE", adsgSiteId: { not: null }, ...(siteFilter ? { id: siteFilter } : {}) } });
  const resolver = await loadResolver(db);
  const netId = await networkId(db);
  // the daily history cuts of ADR 0023: only with the filters «Проверить фильтры» found.
  const filters = on.popunder_geo || on.source_t12 ? await readBuyingFilters(db) : {};
  const t12 = new Set(on.source_t12 ? (await db.country.findMany({ where: { tier: { in: T12_TIERS } }, select: { code: true } })).map((c) => c.code) : []);
  let rows = 0;
  const failed: string[] = [];
  try {
  for (const date of dates) {
    const websiteBody = await ask(client, { from: date, to: date, groupBy: "website" });
    await raw.put(rawKey("adspyglass", "website", date, runId), websiteBody); // the split's reference, kept for reprocessing
    const siteRows = mapWebsiteRows(websiteBody).filter((t) => t.adsgSiteId != null);
    const siteTotal = new Map(siteRows.map((t) => [t.adsgSiteId!, t.m]));
    const totals = new Map(siteRows.map((t) => [t.adsgSiteId!, t.m.pageLoads]));
    for (const s of sites) {
      try {
        let fmtsOfDay: FormatCell[] | null = null, srcsOfDay: TrafficSourceCell[] | null = null;
        const body = await ask(client, { from: date, to: date, groupBy: "country", websiteId: s.adsgSiteId! });
        const rawCells = mapCountryRows(body, resolver);
        const cells = allocateBroker(rawCells, siteTotal.get(s.adsgSiteId!));
        const hits = cells.reduce((a, c) => a + c.m.pageLoads, 0);
        if (!scopedToSite(hits, totals.get(s.adsgSiteId!))) {
          const why = `AdSpyglass игнорирует website_id (${s.domain} ${date}: ответ в ${(hits / Math.max(1, totals.get(s.adsgSiteId!) ?? 1)).toFixed(1)}× больше сайта)`;
          await db.appSetting.upsert({ where: { key: FILTER_IGNORED_KEY }, create: { key: FILTER_IGNORED_KEY, value: why }, update: { value: why } });
          failed.push(why);
          return { rows, failed };
        }
        await raw.put(rawKey("adspyglass", `country/${s.adsgSiteId}`, date, runId), body);
        const total = siteTotal.get(s.adsgSiteId!);
        if (!cells.length && total && (total.pageLoads > 0 || total.revenue > 0)) {
          // An empty country response must not wipe the day: keep (or write) the site total as ZZ.
          rows += await writeGeo(db, date, s.id, [{ countryCode: "ZZ", m: total }], "site", netId);
          failed.push(`${s.domain} ${date}: разрез по странам пуст — оставлен итог сайта`);
        } else rows += await writeGeo(db, date, s.id, cells, "country", netId);
        if (on.network) {
          const netBody = await ask(client, { from: date, to: date, groupBy: "adnetwork_squashed", websiteId: s.adsgSiteId! });
          const nets = mapNetworkRows(netBody);
          if (scopedToSite(nets.reduce((a, c) => a + c.m.pageLoads, 0), totals.get(s.adsgSiteId!))) {
            await raw.put(rawKey("adspyglass", `network/${s.adsgSiteId}`, date, runId), netBody);
            rows += await writeNetworks(db, date, s.id, nets);
          } else failed.push(`${s.domain} ${date}: сетки не по сайту — пропущены`);
        }
        if (on.device) {
          const devBody = await ask(client, { from: date, to: date, groupBy: "device", websiteId: s.adsgSiteId! });
          const devs = allocateBroker(mapDeviceRows(devBody), siteTotal.get(s.adsgSiteId!), BY_LOADS);
          if (scopedToSite(devs.reduce((a, c) => a + c.m.pageLoads, 0), totals.get(s.adsgSiteId!))) {
            await raw.put(rawKey("adspyglass", `device/${s.adsgSiteId}`, date, runId), devBody);
            rows += await writeDevices(db, date, s.id, devs);
          } else failed.push(`${s.domain} ${date}: устройства не по сайту — пропущены`);
        }
        if (on.traffic_source) {
          const srcBody = await ask(client, { from: date, to: date, groupBy: "traffic_source", websiteId: s.adsgSiteId! });
          const srcs = mapTrafficSourceRows(srcBody);
          if (scopedToSite(srcs.reduce((a, c) => a + c.m.pageLoads, 0), totals.get(s.adsgSiteId!))) {
            await raw.put(rawKey("adspyglass", `traffic_source/${s.adsgSiteId}`, date, runId), srcBody);
            rows += await writeTrafficSources(db, date, s.id, srcs);
            srcsOfDay = srcs;
          } else failed.push(`${s.domain} ${date}: источники трафика не по сайту — пропущены`);
        }
        if (on.ad_type) {
          // The format cut: its network side is the site's own, so the formats keep their split, scaled to the site total (ADR 0028).
          const fmtBody = await ask(client, { from: date, to: date, groupBy: "ad_type", websiteId: s.adsgSiteId! });
          const fmts = allocateFormats(mapFormatRows(fmtBody), siteTotal.get(s.adsgSiteId!));
          if (scopedToSite(fmts.reduce((a, c) => a + c.m.pageLoads, 0), totals.get(s.adsgSiteId!))) {
            await raw.put(rawKey("adspyglass", `ad_type/${s.adsgSiteId}`, date, runId), fmtBody);
            rows += await writeFormats(db, date, s.id, fmts);
            fmtsOfDay = fmts;
          } else failed.push(`${s.domain} ${date}: форматы не по сайту — пропущены`);
        }
        if (on.popunder_geo && filters.spots) {
          const zoneIds = (await db.zone.findMany({ where: { siteId: s.id, format: "POPUNDER", isActive: true }, select: { adsgZoneId: true } })).map((z) => z.adsgZoneId);
          const values = spotValues(filters.spots, zoneIds);
          if (values.length) {
            const popBody = await ask(client, { from: date, to: date, groupBy: "country", websiteId: s.adsgSiteId!, extra: { [filters.spots.param]: values } });
            const popTotal = fmtsOfDay?.find((f) => f.format === "POPUNDER")?.m ?? (await popunderTotal(db, date, s.id));
            const v = popunderScoped(popBody, popTotal, siteTotal.get(s.adsgSiteId!) ?? null);
            if (v.ok) {
              await raw.put(rawKey("adspyglass", `popunder_geo/${s.adsgSiteId}`, date, runId), popBody);
              const cells = mapCountryRows(popBody, resolver);
              // broker_income is spread from the popunder total by predicted_income; without a total ADOK's own estimate stands in.
              rows += await writeFormatGeo(db, date, s.id, "POPUNDER", popTotal ? allocateBroker(cells, popTotal) : cells.map((c) => ({ ...c, m: { ...c.m, revenue: c.m.predicted } })));
            } else failed.push(`${s.domain} ${date}: попсы по странам — ${v.why}, пропущено`);
          } else failed.push(`${s.domain} ${date}: попсы по странам — у сайта нет зон попсов`);
        }
        if (on.source_t12 && filters.countries) {
          const values = countryValues(filters.countries, body, t12);
          if (values.length) {
            const tBody = await ask(client, { from: date, to: date, groupBy: "traffic_source", websiteId: s.adsgSiteId!, extra: { [filters.countries.param]: values } });
            const t12Loads = cells.filter((c) => t12.has(c.countryCode)).reduce((a, c) => a + c.m.pageLoads, 0);
            const v = t12Scoped(tBody, t12Loads, totals.get(s.adsgSiteId!) ?? null);
            if (v.ok) {
              await raw.put(rawKey("adspyglass", `source_t12/${s.adsgSiteId}`, date, runId), tBody);
              const all = new Map((srcsOfDay ?? []).map((x) => [x.slug, x.m]));
              const srcs = mapTrafficSourceRows(tBody).map((x) => ({ ...x, m: { ...x.m, revenue: t12Revenue(x.m, all.get(x.slug)) } }));
              rows += await writeTrafficSourceTier(db, date, s.id, T12, srcs);
            } else failed.push(`${s.domain} ${date}: источники T1/T2 — ${v.why}, пропущено`);
          }
        }
        if (on.hour) {
          const hourBody = await ask(client, { from: date, to: date, groupBy: "hour", websiteId: s.adsgSiteId! });
          const hours = allocateBroker(mapHourRows(hourBody), siteTotal.get(s.adsgSiteId!), BY_LOADS);
          if (scopedToSite(hours.reduce((a, c) => a + c.m.pageLoads, 0), totals.get(s.adsgSiteId!))) {
            await raw.put(rawKey("adspyglass", `hour/${s.adsgSiteId}`, date, runId), hourBody);
            rows += await writeHours(db, date, s.id, hours);
          } else failed.push(`${s.domain} ${date}: часы не по сайту — пропущены`);
        }
        for (const kind of ["PLATFORM", "BROWSER"] as const) {
          if (!(kind === "PLATFORM" ? on.platform : on.browser)) continue;
          const groupBy = kind === "PLATFORM" ? "platform" : "browser";
          const techBody = await ask(client, { from: date, to: date, groupBy, websiteId: s.adsgSiteId! });
          const tech = allocateBroker(mapTechRows(techBody), siteTotal.get(s.adsgSiteId!), BY_LOADS);
          if (scopedToSite(tech.reduce((a, c) => a + c.m.pageLoads, 0), totals.get(s.adsgSiteId!))) {
            await raw.put(rawKey("adspyglass", `${groupBy}/${s.adsgSiteId}`, date, runId), techBody);
            rows += await writeTech(db, date, s.id, kind, tech);
          } else failed.push(`${s.domain} ${date}: ${kind === "PLATFORM" ? "платформы" : "браузеры"} не по сайту — пропущены`);
        }
        const gap = reconcile(rawCells.reduce((a, c) => a + c.m.predicted, 0), siteTotal.get(s.adsgSiteId!)?.predicted);
        if (gap != null) failed.push(`${s.domain} ${date}: сверка с итогом ADOK — выручка по странам расходится на ${(gap * 100).toFixed(1)}%`);
    } catch (e) {
        if (e instanceof AsgError && (e.pausesQueue || e.kind === "budget")) throw e; // stop the whole run
        failed.push(`${s.domain} ${date}: ${(e as Error).message}`);
      }
    }
  }
  } finally {
    // Even a run stopped by the budget or a pause must leave a paid month confirmed over the rows it rewrote.
    await saveUnresolved(db, resolver);
    await reapplyPayouts(db, dates);
  }
  return { rows, failed };
}

/** Relative gap between a cut's revenue and the site total, or null when within 2% (or $0.05). */
export function reconcile(cutRevenue: number, siteRevenue: number | undefined): number | null {
  if (siteRevenue == null) return null;
  const diff = Math.abs(cutRevenue - siteRevenue);
  if (diff <= 0.05 || diff <= Math.abs(siteRevenue) * 0.02) return null;
  return siteRevenue ? (cutRevenue - siteRevenue) / siteRevenue : 1;
}

/** Replaces the device rows of (date, site). */
export async function writeDevices(db: PrismaClient, date: string, siteId: string, cells: DeviceCell[]): Promise<number> {
  const data = cells.filter((c) => c.m.pageLoads || c.m.impsOwn || c.m.revenue).map((c) => ({
    date: d(date), siteId, device: c.device, pageLoads: c.m.pageLoads, impsOwn: c.m.impsOwn, impsNetwork: c.m.impsNetwork,
    clicks: c.m.clicks, revenueReported: dec(c.m.revenue), ...optionalFields(c.m),
  }));
  await db.$transaction([
    db.factRevenueDevice.deleteMany({ where: { date: d(date), siteId } }),
    db.factRevenueDevice.createMany({ data }),
  ]);
  return data.length;
}

/** Replaces the hour rows of (date, site): the day's profile (ADR 0016). */
export async function writeHours(db: PrismaClient, date: string, siteId: string, cells: HourCell[]): Promise<number> {
  const data = cells.filter((c) => c.m.pageLoads || c.m.impsOwn || c.m.revenue).map((c) => ({
    date: d(date), siteId, hour: c.hour, pageLoads: c.m.pageLoads, impsOwn: c.m.impsOwn, impsNetwork: c.m.impsNetwork,
    clicks: c.m.clicks, revenueReported: dec(c.m.revenue), ...optionalFields(c.m),
  }));
  await db.$transaction([db.factRevenueHour.deleteMany({ where: { date: d(date), siteId } }), db.factRevenueHour.createMany({ data })]);
  return data.length;
}

/** Replaces the platform (OS) or browser rows of (date, site). */
export async function writeTech(db: PrismaClient, date: string, siteId: string, kind: "PLATFORM" | "BROWSER", cells: TechCell[]): Promise<number> {
  const data = cells.filter((c) => c.m.pageLoads || c.m.impsOwn || c.m.revenue).map((c) => ({
    date: d(date), siteId, kind, name: c.name, pageLoads: c.m.pageLoads, impsOwn: c.m.impsOwn, impsNetwork: c.m.impsNetwork,
    clicks: c.m.clicks, revenueReported: dec(c.m.revenue), ...optionalFields(c.m),
  }));
  await db.$transaction([db.factRevenueTech.deleteMany({ where: { date: d(date), siteId, kind } }), db.factRevenueTech.createMany({ data })]);
  return data.length;
}

/** Replaces the format rows of (date, site): the ad_type cut (ADR 0016). */
export async function writeFormats(db: PrismaClient, date: string, siteId: string, cells: FormatCell[]): Promise<number> {
  const data = cells.filter((c) => c.m.pageLoads || c.m.impsOwn || c.m.revenue || c.m.requests).map((c) => ({
    date: d(date), siteId, format: c.format, pageLoads: c.m.pageLoads, impsOwn: c.m.impsOwn, impsNetwork: c.m.impsNetwork,
    clicks: c.m.clicks, revenueReported: dec(c.m.revenue), ...optionalFields(c.m),
  }));
  await db.$transaction([
    db.factRevenueFormat.deleteMany({ where: { date: d(date), siteId } }),
    db.factRevenueFormat.createMany({ data }),
  ]);
  return data.length;
}

/** ADOK sources that are not bought traffic: Direct, organic search, no referrer. No cost. */
export const FREE_SOURCES = new Set(["direct", "organic_se", "no_source"]);

/**
 * ADOK traffic sources map to CostSource by their ADOK name; a seeded source with the same slug
 * is linked. New ones are created paid (revShare 1), except the free ones (FREE_SOURCES).
 */
export async function sourceSlugs(db: PrismaClient, cells: TrafficSourceCell[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const c of cells) {
    const byName = await db.costSource.findUnique({ where: { asgName: c.name } });
    if (byName) { out.set(c.slug, byName.slug); continue; }
    const s = await db.costSource.upsert({ where: { slug: c.slug }, update: { asgName: c.name },
      create: { slug: c.slug, title: c.name, asgName: c.name, revShare: FREE_SOURCES.has(c.slug) ? 0 : 1, confirmed: FREE_SOURCES.has(c.slug) } });
    out.set(c.slug, s.slug);
  }
  return out;
}

/** The format's own total of a day, for spreading its revenue over countries when the ad_type cut is not in this run. */
async function popunderTotal(db: PrismaClient, date: string, siteId: string): Promise<Measures | null> {
  const f = await db.factRevenueFormat.findUnique({ where: { date_siteId_format: { date: d(date), siteId, format: "POPUNDER" } } });
  return f ? { pageLoads: f.pageLoads, impsOwn: f.impsOwn, impsNetwork: f.impsNetwork, clicks: f.clicks, revenue: Number(f.revenueReported), predicted: Number(f.predictedIncome ?? 0) } : null;
}

/** Replaces one format's country rows of (date, site): ADR 0023. */
export async function writeFormatGeo(db: PrismaClient, date: string, siteId: string, format: FormatCell["format"], cells: GeoCell[]): Promise<number> {
  const data = cells.filter((c) => c.m.pageLoads || c.m.impsOwn || c.m.revenue).map((c) => ({
    date: d(date), siteId, format, countryCode: c.countryCode, pageLoads: c.m.pageLoads, impsOwn: c.m.impsOwn, clicks: c.m.clicks,
    revenueReported: dec(c.m.revenue), predictedIncome: c.m.predicted ? dec(c.m.predicted) : null,
  }));
  await db.$transaction([
    db.factRevenueFormatGeo.deleteMany({ where: { date: d(date), siteId, format } }),
    db.factRevenueFormatGeo.createMany({ data }),
  ]);
  return data.length;
}

/** Replaces the traffic source rows of a tier group of (date, site): ADR 0023. */
export async function writeTrafficSourceTier(db: PrismaClient, date: string, siteId: string, tierGroup: string, cells: TrafficSourceCell[]): Promise<number> {
  const slugs = await sourceSlugs(db, cells);
  const data = cells.filter((c) => c.m.pageLoads || c.m.revenue).map((c) => ({
    date: d(date), siteId, sourceSlug: slugs.get(c.slug)!, tierGroup, pageLoads: c.m.pageLoads, revenueReported: dec(c.m.revenue),
    predictedIncome: c.m.predicted ? dec(c.m.predicted) : null,
  }));
  await db.$transaction([
    db.factTrafficSourceTier.deleteMany({ where: { date: d(date), siteId, tierGroup } }),
    db.factTrafficSourceTier.createMany({ data }),
  ]);
  return data.length;
}

/** Replaces the traffic source rows of (date, site). */
export async function writeTrafficSources(db: PrismaClient, date: string, siteId: string, cells: TrafficSourceCell[]): Promise<number> {
  const slugs = await sourceSlugs(db, cells);
  const data = cells.filter((c) => c.m.pageLoads || c.m.impsOwn || c.m.revenue).map((c) => ({
    date: d(date), siteId, sourceSlug: slugs.get(c.slug)!, pageLoads: c.m.pageLoads, impsOwn: c.m.impsOwn, impsNetwork: c.m.impsNetwork, clicks: c.m.clicks, revenueReported: dec(c.m.revenue),
    ...optionalFields(c.m),
  }));
  await db.$transaction([
    db.factTrafficSource.deleteMany({ where: { date: d(date), siteId } }),
    db.factTrafficSource.createMany({ data }),
  ]);
  return data.length;
}

/** Networks unknown so far are created grey, outside the legend ("Прочее" until coloured). */
async function networkIds(db: PrismaClient, cells: NetworkCell[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const c of cells) {
    const n = await db.network.upsert({ where: { slug: c.slug }, update: {},
      create: { slug: c.slug, title: c.title, color: "#94A3B8", kind: "MEDIATED", showInLegend: false, sortOrder: 100 } });
    out.set(c.slug, n.id);
  }
  return out;
}

/** Replaces the network rows of (date, site). */
export async function writeNetworks(db: PrismaClient, date: string, siteId: string, cells: NetworkCell[]): Promise<number> {
  const ids = await networkIds(db, cells);
  const data = cells.filter((c) => c.m.pageLoads || c.m.impsOwn || c.m.revenue).map((c) => ({
    date: d(date), siteId, networkId: ids.get(c.slug)!, pageLoads: c.m.pageLoads, impsOwn: c.m.impsOwn, impsNetwork: c.m.impsNetwork,
    clicks: c.m.clicks, revenueReported: dec(c.m.revenue), ...optionalFields(c.m),
  }));
  await db.$transaction([
    db.factRevenueNetwork.deleteMany({ where: { date: d(date), siteId } }),
    db.factRevenueNetwork.createMany({ data }),
  ]);
  return data.length;
}

/**
 * Nightly: zones from the spot cut. With `plan.cuts.spot_site` one request per site with
 * platforms_ids[] (zones belong to the filtered site; a response naming other domains means the
 * filter was ignored — that day falls back to the account request). A site whose report ADOK
 * keeps refusing is said and left with the zones it has: the other sites are written. Otherwise
 * ONE account-level request per day: "491410. Name (domain.com)" — the domain assigns the zone
 * to a site; spots of unknown domains are skipped.
 */
export async function ingestSiteZones(deps: AsgIngestDeps, dates: string[], siteFilter?: string, plan: AsgPlan = DEFAULT_PLAN): Promise<{ rows: number; failed: string[] }> {
  const { db, client, raw, runId } = deps;
  const sites = await db.site.findMany({ where: { status: "ACTIVE", ...(siteFilter ? { id: siteFilter } : {}) } });
  const byDomain = new Map(sites.map((s) => [s.domain, s]));
  const places = await db.placement.findMany();
  let rows = 0;
  const failed: string[] = [];
  for (const date of dates) {
    try {
      const bySite = new Map<string, ReturnType<typeof mapSpotRows>>();
      let perSiteOk = false;
      if (plan.cuts.spot_site) {
        perSiteOk = true;
        for (const s of sites.filter((x) => x.adsgSiteId != null)) {
          let body: AsgRow[];
          try { body = await ask(client, { from: date, to: date, groupBy: "spot", websiteId: s.adsgSiteId! }); } catch (e) {
            if (e instanceof AsgError && (e.pausesQueue || e.kind === "budget")) throw e;
            failed.push(`${s.domain} ${date}: зоны — ${(e as Error).message}`); // this site keeps the zones it has; the others are written
            continue;
          }
          const cells = mapSpotRows(body);
          const foreign = cells.filter((c) => c.domain && c.domain !== s.domain).length;
          if (foreign > 0 && foreign >= cells.length / 2) { // the account came back: the filter was ignored
            failed.push(`${s.domain} ${date}: зоны не по сайту — взят общий запрос`);
            perSiteOk = false; bySite.clear(); break;
          }
          await raw.put(rawKey("adspyglass", `spot/${s.adsgSiteId}`, date, runId), body);
          bySite.set(s.id, cells);
        }
      }
      if (!perSiteOk) {
        const body = await ask(client, { from: date, to: date, groupBy: "spot" });
        await raw.put(rawKey("adspyglass", "spot", date, runId), body);
        for (const c of mapSpotRows(body)) {
          const site = c.domain ? byDomain.get(c.domain) : undefined;
          if (!site) continue;
          bySite.set(site.id, [...(bySite.get(site.id) ?? []), c]);
        }
      }
      for (const [siteId, cells] of bySite) {
        await db.$transaction(async (tx) => {
          await tx.factRevenueZone.deleteMany({ where: { date: d(date), siteId } });
          for (const c of cells) {
            const zone = await tx.zone.upsert({
              where: { adsgZoneId: c.adsgZoneId },
              create: { adsgZoneId: c.adsgZoneId, siteId, name: c.name, format: c.format, position: c.position, placementSlug: matchPlacement(c.name, places) },
              update: { name: c.name, format: c.format, position: c.position },
            });
            await tx.factRevenueZone.upsert({
              where: { date_zoneId: { date: d(date), zoneId: zone.id } },
              create: { date: d(date), siteId, zoneId: zone.id, format: zone.format, pageLoads: c.m.pageLoads, impsOwn: c.m.impsOwn,
                impsNetwork: c.m.impsNetwork, views: c.views, clicks: c.m.clicks, revenueReported: dec(c.m.revenue), ...optionalFields(c.m) },
              update: { pageLoads: c.m.pageLoads, impsOwn: c.m.impsOwn, impsNetwork: c.m.impsNetwork, views: c.views, clicks: c.m.clicks, revenueReported: dec(c.m.revenue), ...optionalFields(c.m) },
            });
            rows++;
          }
        });
      }
      await matchZonesToPlacements(db); // new zone names become places at once (ADR 0010)
    } catch (e) {
      if (e instanceof AsgError && (e.pausesQueue || e.kind === "budget")) throw e;
      failed.push(`зоны ${date}: ${(e as Error).message}`);
    }
  }
  return { rows, failed };
}

/** Site totals of a day from the latest stored website response (adsgSiteId → measures). */
export async function siteTotalsFromRaw(raw: RawStore, date: string): Promise<Map<number, Measures> | null> {
  const keys = await raw.list(`raw/adspyglass/website/${date}/`);
  if (!keys.length) return null;
  const rows = mapWebsiteRows((await raw.get(keys.at(-1)!)) as never).filter((t) => t.adsgSiteId != null);
  return new Map(rows.map((t) => [t.adsgSiteId!, t.m]));
}

/**
 * Rewrites the rows of the cuts spread from the site total from stored raw responses — no API calls.
 * Used after an alias was mapped (countries, devices) and to re-apply a changed split to days already
 * ingested (ADR 0005, ADR 0028). A day without a stored website response has no site total to split
 * by: its countries and devices are written as the cut reported them (the behaviour before the
 * split existed), the other cuts are left as they are.
 */
export async function reprocessGeoFromRaw(db: PrismaClient, raw: RawStore, keys: RawCutKey[]): Promise<number> {
  const resolver = await loadResolver(db);
  const netId = await networkId(db);
  const totals = new Map<string, Map<number, Measures> | null>();
  let rows = 0;
  for (const k of keys) {
    if (!totals.has(k.date)) totals.set(k.date, await siteTotalsFromRaw(raw, k.date));
    const day = totals.get(k.date);
    const total = day?.get(k.adsgSiteId);
    const body = (await raw.get(k.key)) as never;
    if (k.cut === "country") rows += await writeGeo(db, k.date, k.siteId, day ? allocateBroker(mapCountryRows(body, resolver), total) : mapCountryRows(body, resolver), "country", netId);
    else if (k.cut === "device") rows += await writeDevices(db, k.date, k.siteId, day ? allocateBroker(mapDeviceRows(body), total, BY_LOADS) : mapDeviceRows(body));
    else if (!day) continue;
    else if (k.cut === "ad_type") rows += await writeFormats(db, k.date, k.siteId, allocateFormats(mapFormatRows(body), total));
    else if (k.cut === "hour") rows += await writeHours(db, k.date, k.siteId, allocateBroker(mapHourRows(body), total, BY_LOADS));
    else rows += await writeTech(db, k.date, k.siteId, k.cut === "platform" ? "PLATFORM" : "BROWSER", allocateBroker(mapTechRows(body), total, BY_LOADS));
  }
  await reapplyPayouts(db, [...new Set(keys.map((k) => k.date))]);
  return rows;
}

export type RawCut = "country" | "device" | "ad_type" | "hour" | "platform" | "browser";
export interface RawCutKey { key: string; date: string; siteId: string; adsgSiteId: number; cut: RawCut }

/**
 * Latest stored response per cut × site × day in a window (runs are ordered by cuid, so the
 * lexicographically last key of a day is the latest run). Countries and devices unless asked otherwise.
 */
export async function rawGeoKeys(db: PrismaClient, raw: RawStore, from: string, to: string, cuts: RawCut[] = ["country", "device"]): Promise<RawCutKey[]> {
  const sites = new Map((await db.site.findMany({ where: { adsgSiteId: { not: null } } })).map((s) => [String(s.adsgSiteId), s.id]));
  const latest = new Map<string, RawCutKey>();
  for (const cut of cuts) {
    for (const key of await raw.list(`raw/adspyglass/${cut}/`)) {
      const m = new RegExp(`^raw/adspyglass/${cut}/(\\d+)/(\\d{4}-\\d{2}-\\d{2})/`).exec(key);
      if (!m || m[2] < from || m[2] > to || !sites.has(m[1])) continue;
      latest.set(`${cut}|${m[1]}|${m[2]}`, { key, date: m[2], siteId: sites.get(m[1])!, adsgSiteId: Number(m[1]), cut });
    }
  }
  return [...latest.values()];
}

/** ADOK sent no predicted_income from this day on (ADR 0028). */
export const NO_PREDICTED_SINCE = "2026-12-07";
const NO_PREDICTED_DONE = "asg_no_predicted_reprocessed";

/**
 * One-off, at the worker's start: the days ingested between ADOK dropping predicted_income and the
 * fix had their formats, devices, hours and platforms spread by impressions (popunder money landed
 * on banners). They are written again from the stored responses, without API calls. Runs once.
 */
export async function reprocessNoPredicted(db: PrismaClient, raw: RawStore, today: string): Promise<number | null> {
  if (await db.appSetting.findUnique({ where: { key: NO_PREDICTED_DONE } })) return null;
  const keys = await rawGeoKeys(db, raw, NO_PREDICTED_SINCE, addDays(today, -1), ["device", "ad_type", "hour", "platform", "browser"]);
  const rows = await reprocessGeoFromRaw(db, raw, keys);
  await db.appSetting.create({ data: { key: NO_PREDICTED_DONE, value: `${today}: ${rows}` } });
  return rows;
}
