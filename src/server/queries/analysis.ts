// «Анализ» (ADR 0033): gathers the last full week and runs domain/analysis over it. Read-only and computed
// on request: nothing is stored, so what the page says always follows the data. Averages are per day.
import { cache } from "react";
import { FORMAT_LABEL } from "@/lib/labels";
import * as m from "@/lib/metrics";
import { addDays } from "@/lib/period";
import { db } from "@/server/db";
import {
  LEVELS, LIMITS, bidAdvice, bidFinding, coverage, formatCells, formatTargets, levelValues, placeFindings, priceFindings, rank, sag, zoneFindings,
  type BidAdvice, type Finding, type FormatCell, type FormatDay, type FormatTarget, type SagCause, type SiteRef, type ZoneDay,
} from "@/server/domain/analysis";
import { ACTUAL_PRICE_DAYS } from "@/server/services/costs";
import { D, iso } from "./common";

type Raw = Record<string, unknown>;
const n = (v: unknown) => (v == null ? 0 : Number(v));
const s = (v: unknown) => String(v);
const sum = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((a, x) => a + f(x), 0);
const label = (f: string) => FORMAT_LABEL[f] ?? f;

/** The window everything is averaged over, the days a price «now» is taken from, and how far back a held price is looked for. */
/** A format earning less than this a day in a bundle is not worth a line. */
const MIN_FORMAT = 0.25;
export const WINDOW_DAYS = 7, RECENT_DAYS = 3, HISTORY_DAYS = 28;

export interface AnalysisSite {
  id: string; domain: string; bundles: string[]; /** $ a day */ rotation: number; cost: number; net: number; /** direct fixed deals, $ a day */ deals: number;
  /** the cost is an assumption (no spend loaded): it equals what the source's traffic earned, so the site cannot show a loss */ costAssumed: boolean;
  /** $ a day the findings add up to */ gain: number; findings: Finding[]; bids: BidAdvice[]; source: string | null;
}
export interface AnalysisFormat { bundle: string; format: string; label: string; revenue: number; delta: number | null; cause: SagCause; cpm: number | null; target: number | null; targetSites: string[]; gain: number }
export interface AnalysisBundle { slug: string; title: string; color: string; sites: number; losing: number; rotation: number; cost: number; net: number; deals: number; gain: number; main: Finding | null }
export interface Analysis {
  from: string; to: string; sites: AnalysisSite[]; bundles: AnalysisBundle[]; formats: AnalysisFormat[]; cells: FormatCell[]; targets: FormatTarget[]; findings: Finding[];
  coverage: { siteId: string; domain: string; format: string; share: number; norm: number; low: boolean }[];
  total: { rotation: number; cost: number; net: number; deals: number; gain: number; losing: number };
  /** sources that are paid for but whose spend was never loaded */ noSpend: string[]; /** no bid is known: the bids block asks for the file */ noBids: boolean;
}

/** The last day before `today` whose format cut is in: the nightly run may still be ahead. */
async function lastDay(today: string): Promise<string> {
  const r = await db.factRevenueFormat.aggregate({ _max: { date: true }, where: { date: { lt: D(today) } } });
  return r._max.date ? iso(r._max.date) : addDays(today, -1);
}

export async function analyse(today = iso(new Date())): Promise<Analysis> {
  const to = await lastDay(today), from = addDays(to, 1 - WINDOW_DAYS), recent = addDays(to, 1 - RECENT_DAYS), prev = addDays(from, -WINDOW_DAYS), past = addDays(from, -HISTORY_DAYS);
  const w = { from: D(from), to: D(to) };
  const [siteRows, bundleRows, formats, zones, levels, costs, traffic, paid, bids, deals, sources, countries] = await Promise.all([
    db.site.findMany({ where: { status: { not: "ARCHIVED" } }, select: { id: true, domain: true, bundles: { select: { bundleId: true } } }, orderBy: { domain: "asc" } }),
    db.bundle.findMany({ orderBy: { title: "asc" } }),
    db.$queryRaw<Raw[]>`SELECT site_id, format::text format, date, SUM(imps_own)::float8 imps, SUM(page_loads)::float8 loads, SUM(revenue)::float8 revenue
      FROM v_format_daily WHERE date BETWEEN ${D(past)} AND ${w.to} GROUP BY 1, 2, 3`,
    db.$queryRaw<Raw[]>`SELECT site_id, zone_id, zone_name, format::text format, COUNT(DISTINCT date) days, SUM(page_loads)::float8 loads, SUM(imps_own)::float8 imps, SUM(revenue)::float8 revenue
      FROM v_zone_daily WHERE date BETWEEN ${w.from} AND ${w.to} GROUP BY 1, 2, 3, 4`,
    db.$queryRaw<Raw[]>`SELECT site_id, country_code, SUM(page_loads)::float8 loads, SUM(revenue_mediated)::float8 revenue
      FROM v_site_geo_daily WHERE date BETWEEN ${w.from} AND ${w.to} GROUP BY 1, 2`,
    db.factCost.groupBy({ by: ["siteId", "sourceSlug", "date", "origin", "rateModel"], where: { date: { gte: w.from, lte: w.to } }, _sum: { cost: true, uniquesBought: true } }),
    db.factTrafficSource.findMany({ where: { date: { gte: D(addDays(to, -ACTUAL_PRICE_DAYS)), lte: w.to } }, select: { siteId: true, sourceSlug: true, date: true, pageLoads: true, revenueReported: true } }),
    db.factCost.groupBy({ by: ["siteId", "sourceSlug", "date"], where: { origin: "IMPORT", uniquesBought: { gt: 0 }, date: { gte: D(addDays(to, -ACTUAL_PRICE_DAYS)), lte: w.to } }, _sum: { uniquesBought: true } }),
    db.bidRate.findMany({ where: { siteId: { not: null } }, orderBy: { validFrom: "asc" } }),
    db.$queryRaw<Raw[]>`SELECT v.site_id, SUM(v.revenue)::float8 revenue,
        SUM(v.revenue) FILTER (WHERE EXISTS (SELECT 1 FROM "DealPlace" p WHERE p."dealId" = v.deal_id AND p."placementSlug" = 'invideo')
          AND NOT EXISTS (SELECT 1 FROM "DealPlace" p WHERE p."dealId" = v.deal_id AND p."placementSlug" <> 'invideo'))::float8 invideo
      FROM v_deal_daily v WHERE v.billed_via = 'DIRECT' AND v.date BETWEEN ${w.from} AND ${w.to} GROUP BY 1`,
    db.costSource.findMany(),
    db.country.findMany({ select: { code: true, tier: true } }),
  ]);

  const refs: SiteRef[] = siteRows.map((x) => ({ id: x.id, domain: x.domain, bundles: x.bundles.map((b) => b.bundleId) }));
  const live = new Set(refs.map((r) => r.id));
  const fmt: FormatDay[] = formats.filter((r) => live.has(s(r.site_id))).map((r) => ({ siteId: s(r.site_id), format: s(r.format), date: iso(r.date as Date), imps: n(r.imps), loads: n(r.loads), revenue: n(r.revenue) }));
  const zoneDays: ZoneDay[] = zones.filter((r) => live.has(s(r.site_id))).map((r) => { const d = Math.max(1, n(r.days)); return { siteId: s(r.site_id), zoneId: s(r.zone_id), name: s(r.zone_name), format: s(r.format), loads: n(r.loads) / d, imps: n(r.imps) / d, revenue: n(r.revenue) / d }; });
  const tierOf = new Map(countries.map((c) => [c.code, c.tier]));
  const dealOf = new Map(deals.map((r) => [s(r.site_id), { all: n(r.revenue) / WINDOW_DAYS, invideo: n(r.invideo) / WINDOW_DAYS }]));

  const cells = formatCells(refs, fmt, from, recent, addDays(to, 1 - LIMITS.heldWindow)), targets = formatTargets(cells);
  const prices = priceFindings(cells, targets, label), places = placeFindings(refs, zoneDays, label);
  const weak = zoneFindings(refs, zoneDays, new Set([...prices, ...places].map((f) => `${f.siteId}|${f.format}`)), label);

  // Visits: from the loaded spend (its «uniques» are the cabinet's visits); on the other days — loads ÷ loads per visit of the loaded ones.
  const key = (a: string, b: string, d?: Date) => `${a}|${b}${d ? `|${iso(d)}` : ""}`;
  const paidDay = new Map(paid.map((p) => [key(p.siteId, p.sourceSlug, p.date), p._sum.uniquesBought ?? 0]));
  const perVisit = (siteId: string, slug: string): number | null => {
    const days = traffic.filter((t) => t.siteId === siteId && t.sourceSlug === slug && paidDay.has(key(siteId, slug, t.date)));
    const visits = sum(days, (t) => paidDay.get(key(siteId, slug, t.date))!);
    return visits > 0 && sum(days, (t) => t.pageLoads) > 0 ? sum(days, (t) => t.pageLoads) / visits : null;
  };
  const bidsOf = (siteId: string, slug: string, tier: number) => bids.filter((b) => b.siteId === siteId && b.sourceSlug === slug && b.tier === tier && iso(b.validFrom) <= today);

  const sites: AnalysisSite[] = refs.map((r) => {
    const rotation = sum(fmt.filter((x) => x.siteId === r.id && x.date >= from), (x) => x.revenue) / WINDOW_DAYS;
    const own = costs.filter((c) => c.siteId === r.id);
    const geo = levels.filter((l) => l.site_id === r.id);
    const byLevel = LEVELS.map((l) => { const xs = geo.filter((g) => l.tiers.includes(tierOf.get(s(g.country_code)) ?? 0)); return { level: l.id, loads: sum(xs, (x) => n(x.loads)), siteRevenue: sum(xs, (x) => n(x.revenue)) }; });
    let cost = 0, advice: BidAdvice[] = [], source: string | null = null, costAssumed = false;
    for (const slug of new Set(own.map((c) => c.sourceSlug))) {
      const rows = own.filter((c) => c.sourceSlug === slug), facts = traffic.filter((t) => t.siteId === r.id && t.sourceSlug === slug && iso(t.date) >= from);
      const history = LEVELS.map((l) => bidsOf(r.id, slug, l.tiers[0])), lpv = perVisit(r.id, slug) ?? (history[0].at(-1) && Number(history[0].at(-1)!.loadsPerVisit) > 1 ? Number(history[0].at(-1)!.loadsPerVisit) : null);
      const visits = lpv ? sum(facts, (t) => paidDay.get(key(r.id, slug, t.date)) ?? t.pageLoads / lpv) / WINDOW_DAYS : 0;
      const known = history.every((h) => h.length > 0) && visits > 0;
      const values = known ? levelValues(sum(facts, (t) => Number(t.revenueReported)) / WINDOW_DAYS, visits, byLevel.map((l, i) => ({ ...l, visits: history[i].at(-1)!.visits })), m.rpm(dealOf.get(r.id)?.invideo ?? 0, visits) ?? 0) : [];
      const loaded = rows.some((c) => c.rateModel !== "REVSHARE");
      if (known && !loaded) {
        // bids without a single day of spend: the price of a visit is its bid
        cost += sum(values, (v) => m.gapMoney(v.visits, 0, Number(history[LEVELS.findIndex((l) => l.id === v.level)].at(-1)!.cpm)));
      } else {
        cost += sum(rows, (c) => Number(c._sum.cost ?? 0)) / WINDOW_DAYS;
        if (!loaded && rows.length) costAssumed = true;
      }
      if (known && (source == null || visits > sum(advice, (a) => a.visits))) {
        source = slug;
        advice = bidAdvice(values.map((v, i) => {
          const h = history[i], last = h.at(-1)!, before = [...h].reverse().find((b) => !b.cpm.equals(last.cpm));
          const changed = before ? h.slice(h.indexOf(before) + 1)[0] : null;
          return { ...v, bid: Number(last.cpm), since: changed ? iso(changed.validFrom) : null };
        }), to);
      }
    }
    const bid = bidFinding(r, advice);
    const findings = rank([...prices, ...places, ...weak].filter((f) => f.siteId === r.id).concat(bid ?? []));
    return { id: r.id, domain: r.domain, bundles: r.bundles, rotation, cost, net: m.margin(rotation, cost), deals: dealOf.get(r.id)?.all ?? 0, costAssumed, gain: sum(findings, (f) => f.gain), findings, bids: advice, source };
  }).filter((x) => x.rotation > 0 || x.cost > 0 || x.deals > 0);

  const shown = new Set(sites.map((x) => x.id));
  const findings = rank(sites.flatMap((x) => x.findings));
  const bundles: AnalysisBundle[] = bundleRows.map((b) => {
    const xs = sites.filter((x) => x.bundles.includes(b.id)), ids = new Set(xs.map((x) => x.id));
    return { slug: b.slug, title: b.title, color: b.color, sites: xs.length, losing: xs.filter((x) => x.net < 0).length, rotation: sum(xs, (x) => x.rotation), cost: sum(xs, (x) => x.cost), net: sum(xs, (x) => x.net),
      deals: sum(xs, (x) => x.deals), gain: sum(xs, (x) => x.gain), main: findings.find((f) => ids.has(f.siteId)) ?? null };
  }).filter((b) => b.sites > 0).sort((a, b) => b.rotation - a.rotation);

  // ADOK's format cut counts natives as banners: with no native row of its own a finding about them belongs to the banner one.
  const natives = fmt.some((x) => x.format === "NATIVE"), rowOf = (f: string | null) => (f === "NATIVE" && !natives ? "BANNER" : f);
  const formatsOut: AnalysisFormat[] = bundles.flatMap(({ slug }) => {
    const b = bundleRows.find((x) => x.slug === slug)!;
    const ids = new Set(refs.filter((r) => r.bundles.includes(b.id)).map((r) => r.id)), mine = fmt.filter((x) => ids.has(x.siteId));
    return [...new Set(mine.filter((x) => x.date >= prev).map((x) => x.format))].map((format) => {
      const xs = mine.filter((x) => x.format === format), cur = xs.filter((x) => x.date >= from), before = xs.filter((x) => x.date >= prev && x.date < from);
      const tot = (a: FormatDay[]) => ({ imps: sum(a, (x) => x.imps), revenue: sum(a, (x) => x.revenue) });
      const c = tot(cur), t = targets.find((x) => x.bundle === b.id && x.format === format) ?? null, sg = sag(c, tot(before));
      return { bundle: b.slug, format, label: label(format), revenue: c.revenue / WINDOW_DAYS, delta: sg.delta, cause: sg.cause, cpm: m.cpm(c.revenue, c.imps), target: t?.price ?? null, targetSites: t?.sites ?? [],
        gain: sum(findings.filter((f) => rowOf(f.format) === format && ids.has(f.siteId)), (f) => f.gain) };
    }).filter((x) => x.revenue >= MIN_FORMAT || x.gain > 0).sort((a, x) => x.revenue - a.revenue);
  });

  const title = new Map(sources.map((x) => [x.slug, x.title]));
  const domainOf = new Map(refs.map((r) => [r.id, r.domain]));
  return {
    from, to, sites: sites.sort((a, b) => b.rotation - a.rotation), bundles, formats: formatsOut, cells: cells.filter((c) => shown.has(c.siteId)), targets, findings,
    coverage: coverage(zoneDays).map((c) => ({ ...c, domain: domainOf.get(c.siteId)! })),
    total: { rotation: sum(sites, (x) => x.rotation), cost: sum(sites, (x) => x.cost), net: sum(sites, (x) => x.net), deals: sum(sites, (x) => x.deals), gain: sum(findings, (f) => f.gain), losing: sites.filter((x) => x.net < 0).length },
    noSpend: [...new Set(costs.filter((c) => c.rateModel === "REVSHARE").map((c) => c.sourceSlug))].filter((slug) => !costs.some((c) => c.sourceSlug === slug && c.rateModel !== "REVSHARE")).map((x) => title.get(x) ?? x),
    noBids: bids.length === 0,
  };
}
/** One computation per request: the page, its header and a block on it share it. */
export const analysis = cache(() => analyse());
