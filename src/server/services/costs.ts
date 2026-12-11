// Cost facts: nightly calculation from default rates and CSV imports that override it.
import Decimal from "decimal.js";
import type { PrismaClient } from "@/generated/prisma/client";
import { computeCosts, parseCostCsv, type Rate } from "@/server/domain/costs";
import { CountryResolver } from "@/server/ingest/normalize";

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const isoOf = (x: Date) => x.toISOString().slice(0, 10);

function toRate(r: { id: string; siteId: string | null; countryCode: string | null; sourceSlug: string; rateModel: string; rate: unknown; validFrom: Date; validTo: Date | null }): Rate {
  return { id: r.id, siteId: r.siteId, countryCode: r.countryCode, sourceSlug: r.sourceSlug, rateModel: r.rateModel as Rate["rateModel"],
    rate: String(r.rate), validFrom: isoOf(r.validFrom), validTo: r.validTo ? isoOf(r.validTo) : null };
}

/** Recomputes RATE-origin costs in a window. Imported rows are left untouched and win. */
export async function recalcCosts(db: PrismaClient, from: string, to: string, siteId?: string): Promise<number> {
  // Sources that come from ADOK are costed by revshare (revshareCosts), never by rates as well.
  const asgSources = new Set((await db.costSource.findMany({ where: { asgName: { not: null } } })).map((s) => s.slug));
  const rates = (await db.costRate.findMany()).filter((r) => !asgSources.has(r.sourceSlug)).map(toRate);
  const sources = [...new Set(rates.map((r) => r.sourceSlug))];
  const traffic = await db.factTraffic.groupBy({
    by: ["date", "siteId", "countryCode"], _sum: { uniques: true },
    where: { date: { gte: d(from), lte: d(to) }, ...(siteId ? { siteId } : {}) },
  });
  const cells = traffic.map((t) => ({ date: isoOf(t.date), siteId: t.siteId, countryCode: t.countryCode, uniques: t._sum.uniques ?? 0 }));
  const imported = new Set((await db.factCost.findMany({
    where: { origin: "IMPORT", date: { gte: d(from), lte: d(to) }, ...(siteId ? { siteId } : {}) },
    select: { date: true, siteId: true, countryCode: true, sourceSlug: true },
  })).map((c) => `${isoOf(c.date)}|${c.siteId}|${c.countryCode}|${c.sourceSlug}`));
  const rows = sources.flatMap((s) => computeCosts(cells, rates, s))
    .filter((r) => !imported.has(`${r.date}|${r.siteId}|${r.countryCode}|${r.sourceSlug}`));
  await db.$transaction(async (tx) => {
    await tx.factCost.deleteMany({ where: { origin: "RATE", date: { gte: d(from), lte: d(to) }, ...(siteId ? { siteId } : {}) } });
    if (rows.length) await tx.factCost.createMany({ data: rows.map((r) => ({
      date: d(r.date), siteId: r.siteId, countryCode: r.countryCode, sourceSlug: r.sourceSlug, uniquesBought: r.uniquesBought,
      rateModel: r.rateModel, rate: r.rate.toString(), cost: r.cost.toString(), origin: "RATE" as const,
    })) });
  });
  return rows.length;
}

/** How far from a day with actual spend its price is still used for the days around it. */
export const ACTUAL_PRICE_DAYS = 30;
const DAY_MS = 86_400_000;
const shift = (iso: string, days: number) => new Date(new Date(`${iso}T00:00:00Z`).getTime() + days * DAY_MS).toISOString().slice(0, 10);

/**
 * ADOK traffic sources as cost, per site and day, country ZZ (ADOK has no source × country cut).
 * Recomputed for a window; imported rows win. ADR 0029:
 *  - a day with imported spend is that spend;
 *  - a day near one (same site and source, within ACTUAL_PRICE_DAYS) is the source's loads × the
 *    price per load of the nearest imported day — what the source really charged, `rateModel = CPM`,
 *    `rate` = $ per 1000 loads; a tie in distance goes to the earlier day;
 *  - a site and source with no imported spend nearby stays the assumption: the revenue the
 *    source's traffic earned × its revShare (`REVSHARE`). It is not what was paid.
 */
export async function revshareCosts(db: PrismaClient, from: string, to: string, siteId?: string): Promise<number> {
  const site = siteId ? { siteId } : {};
  const where = { date: { gte: d(from), lte: d(to) }, ...site };
  const around = { date: { gte: d(shift(from, -ACTUAL_PRICE_DAYS)), lte: d(shift(to, ACTUAL_PRICE_DAYS)) }, ...site };
  const [facts, sources, imported] = await Promise.all([
    db.factTrafficSource.findMany({ where }),
    db.costSource.findMany(),
    db.factCost.findMany({ where: { ...around, origin: "IMPORT" }, select: { date: true, siteId: true, sourceSlug: true, cost: true } }),
  ]);
  const share = new Map(sources.map((s) => [s.slug, new Decimal(s.revShare.toString())]));
  // An import for (day, site, source) in any country replaces the computed figure: the invoice knows better.
  const paid = new Map<string, Decimal>();
  for (const c of imported) { const k = `${isoOf(c.date)}|${c.siteId}|${c.sourceSlug}`; paid.set(k, (paid.get(k) ?? new Decimal(0)).add(c.cost.toString())); }
  // The price per load of every imported day that has the source's loads to divide by.
  const loaded = paid.size ? await db.factTrafficSource.findMany({ where: { ...around, sourceSlug: { in: [...new Set(imported.map((c) => c.sourceSlug))] } }, select: { date: true, siteId: true, sourceSlug: true, pageLoads: true } }) : [];
  const prices = new Map<string, { at: number; price: Decimal }[]>();
  for (const f of loaded) {
    const cost = paid.get(`${isoOf(f.date)}|${f.siteId}|${f.sourceSlug}`);
    if (!cost || f.pageLoads <= 0) continue;
    const k = `${f.siteId}|${f.sourceSlug}`;
    prices.set(k, [...(prices.get(k) ?? []), { at: f.date.getTime(), price: cost.div(f.pageLoads) }]);
  }
  const nearest = (k: string, at: number) => (prices.get(k) ?? [])
    .filter((p) => Math.abs(p.at - at) <= ACTUAL_PRICE_DAYS * DAY_MS)
    .sort((a, b) => Math.abs(a.at - at) - Math.abs(b.at - at) || a.at - b.at)[0];
  type Row = { date: Date; siteId: string; countryCode: string; sourceSlug: string; uniquesBought: number; origin: "ASG"; rateModel: "CPM" | "REVSHARE"; rate: string; cost: string };
  const rows = facts.flatMap((f): Row[] => {
    if (paid.has(`${isoOf(f.date)}|${f.siteId}|${f.sourceSlug}`)) return [];
    const base = { date: f.date, siteId: f.siteId, countryCode: "ZZ", sourceSlug: f.sourceSlug, uniquesBought: f.pageLoads, origin: "ASG" as const };
    const actual = nearest(`${f.siteId}|${f.sourceSlug}`, f.date.getTime());
    if (actual) return [{ ...base, rateModel: "CPM", rate: actual.price.mul(1000).toDecimalPlaces(5).toString(), cost: actual.price.mul(f.pageLoads).toDecimalPlaces(4).toString() }];
    const k = share.get(f.sourceSlug) ?? new Decimal(0);
    if (k.lte(0)) return [];
    return [{ ...base, rateModel: "REVSHARE", rate: k.toString(), cost: new Decimal(f.revenueReported.toString()).mul(k).toDecimalPlaces(4).toString() }];
  });
  await db.$transaction(async (tx) => {
    await tx.factCost.deleteMany({ where: { ...where, origin: "ASG" } });
    if (rows.length) await tx.factCost.createMany({ data: rows });
  });
  return rows.length;
}

/** After actual spend was loaded or removed: the days around it are priced again. */
async function repriceAround(db: PrismaClient, dates: string[]): Promise<void> {
  if (!dates.length) return;
  const ds = [...dates].sort();
  await revshareCosts(db, shift(ds[0], -ACTUAL_PRICE_DAYS), shift(ds[ds.length - 1], ACTUAL_PRICE_DAYS));
}

export interface ImportPreview {
  rows: number; recognised: number; total: string; overrides: number; from: string | null; to: string | null;
  unknownDomains: string[]; unknownCountries: string[]; unknownSources: string[]; errors: { line: number; reason: string }[];
}

async function prepareImport(db: PrismaClient, csv: string) {
  const parsed = parseCostCsv(csv);
  const [sites, countries, aliases, sources] = await Promise.all([db.site.findMany(), db.country.findMany(), db.countryAlias.findMany(), db.costSource.findMany()]);
  const resolver = new CountryResolver(countries, aliases);
  const byDomain = new Map(sites.map((s) => [s.domain, s]));
  const srcSet = new Set(sources.map((s) => s.slug));
  const unknownDomains = new Set<string>(), unknownSources = new Set<string>();
  const good: { date: string; siteId: string; countryCode: string; sourceSlug: string; uniques: number; cost: Decimal }[] = [];
  for (const r of parsed.rows) {
    const site = byDomain.get(r.domain);
    if (!site) { unknownDomains.add(r.domain); continue; }
    if (!srcSet.has(r.source)) { unknownSources.add(r.source); continue; }
    // Spend known for the site as a whole (a traffic exchange's cabinet): an empty cell, «ZZ», «all» or «*» — not an unknown country.
    const countryCode = /^(|zz|all|\*)$/i.test(r.country.trim()) ? "ZZ" : resolver.resolve(r.country, "csv");
    good.push({ date: r.date, siteId: site.id, countryCode, sourceSlug: r.source, uniques: r.uniques, cost: new Decimal(r.cost) });
  }
  return { parsed, good, unknownDomains, unknownSources, unknownCountries: [...resolver.unresolved.values()].map((u) => u.raw) };
}

/** Preview before writing: what is recognised, what is not, the total, how many computed rows get overridden. */
export async function previewCostImport(db: PrismaClient, csv: string): Promise<ImportPreview> {
  const p = await prepareImport(db, csv);
  const dates = p.good.map((g) => g.date).sort();
  let overrides = 0;
  for (const g of p.good) {
    const hit = await db.factCost.findUnique({ where: { date_siteId_countryCode_sourceSlug: { date: d(g.date), siteId: g.siteId, countryCode: g.countryCode, sourceSlug: g.sourceSlug } } });
    if (hit?.origin === "RATE") overrides++;
  }
  return {
    rows: p.parsed.rows.length + p.parsed.errors.length, recognised: p.good.length,
    total: p.good.reduce((a, g) => a.add(g.cost), new Decimal(0)).toFixed(2), overrides,
    from: dates[0] ?? null, to: dates[dates.length - 1] ?? null,
    unknownDomains: [...p.unknownDomains], unknownCountries: p.unknownCountries, unknownSources: [...p.unknownSources], errors: p.parsed.errors,
  };
}

export async function applyCostImport(db: PrismaClient, csv: string, fileName: string): Promise<{ batchId: string; rows: number }> {
  const p = await prepareImport(db, csv);
  const total = p.good.reduce((a, g) => a.add(g.cost), new Decimal(0));
  const batch = await db.importBatch.create({ data: { kind: "costs", fileName, rows: p.good.length, total: total.toString() } });
  await db.$transaction(async (tx) => {
    for (const g of p.good) {
      const key = { date: d(g.date), siteId: g.siteId, countryCode: g.countryCode, sourceSlug: g.sourceSlug };
      const data = { uniquesBought: g.uniques, rateModel: "FLAT" as const, rate: g.cost.toString(), cost: g.cost.toString(), origin: "IMPORT" as const, importBatchId: batch.id };
      await tx.factCost.upsert({ where: { date_siteId_countryCode_sourceSlug: key }, create: { ...key, ...data }, update: data });
    }
  });
  await repriceAround(db, p.good.map((g) => g.date)); // the loaded days price their neighbours, and the figure they replace goes
  return { batchId: batch.id, rows: p.good.length };
}

/** Removes an import and restores computed costs for its window. */
export async function revertCostImport(db: PrismaClient, batchId: string): Promise<void> {
  const rows = await db.factCost.findMany({ where: { importBatchId: batchId }, select: { date: true } });
  await db.factCost.deleteMany({ where: { importBatchId: batchId } });
  await db.importBatch.update({ where: { id: batchId }, data: { revertedAt: new Date() } });
  if (rows.length) {
    const ds = rows.map((r) => isoOf(r.date)).sort();
    await recalcCosts(db, ds[0], ds[ds.length - 1]);
    await repriceAround(db, ds); // the import had replaced the computed figure for those days and priced the ones around them
  }
}
