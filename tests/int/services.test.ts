import Decimal from "decimal.js";
import { beforeEach, describe, expect, it } from "vitest";
import { buildNetwork, D1, D2 } from "@tests/factories/network";
import { applyCostImport, previewCostImport, recalcCosts, revertCostImport, revshareCosts } from "@/server/services/costs";
import { setSourceShare, setCountryTiers } from "@/server/services/settings";
import { RuleError } from "@/server/domain/errors";
import { correctPeriod, enterPeriod, forecastDeals, markDisputed, recordPayment } from "@/server/services/deals";
import { resetDb, testDb } from "./helpers";

const db = testDb();
let net: Awaited<ReturnType<typeof buildNetwork>>;

beforeEach(async () => {
  await resetDb();
  net = await buildNetwork(db);
});

const sumRevenue = async (dealId: string) =>
  new Decimal((await db.factFixDeal.aggregate({ _sum: { revenue: true }, where: { dealId } }))._sum.revenue?.toString() ?? 0).toString();

describe("ADOK traffic sources as cost (revshare)", () => {
  const traffic = async () => {
    await db.factCost.deleteMany();
    await db.costSource.update({ where: { slug: "tubecrown" }, data: { asgName: "TubeCrown" } });
    await db.costSource.create({ data: { slug: "direct", title: "Direct", asgName: "Direct", revShare: 0 } });
    await db.factTrafficSource.createMany({ data: [
      { date: D1, siteId: "s1", sourceSlug: "tubecrown", pageLoads: 800, revenueReported: "6" },
      { date: D1, siteId: "s1", sourceSlug: "direct", pageLoads: 200, revenueReported: "4" },
    ] });
  };

  it("costs each paid source at the revenue its traffic earned × revShare; Direct is free", async () => {
    await traffic();
    expect(await revshareCosts(db, "2026-09-20", "2026-09-21")).toBe(1);
    const c = await db.factCost.findFirstOrThrow({ where: { siteId: "s1", date: D1, sourceSlug: "tubecrown" } });
    expect([c.countryCode, c.origin, c.rateModel, Number(c.cost), c.uniquesBought]).toEqual(["ZZ", "ASG", "REVSHARE", 6, 800]);
    await setSourceShare(db, "tubecrown", "50");
    await revshareCosts(db, "2026-09-20", "2026-09-21");
    expect(Number((await db.factCost.findFirstOrThrow({ where: { sourceSlug: "tubecrown", date: D1 } })).cost)).toBe(3);
    const [site] = await db.$queryRaw<{ cost: number }[]>`SELECT SUM(cost)::float8 cost FROM v_site_geo_daily WHERE site_id = 's1' AND date = ${D1}`;
    expect(site.cost).toBe(3); // the view's margin now includes it
  });

  it("an imported cost wins; rates of ADOK sources are not applied on top", async () => {
    await traffic();
    await db.costRate.create({ data: { sourceSlug: "tubecrown", rateModel: "CPM", rate: "2", validFrom: D1 } });
    expect(await recalcCosts(db, "2026-09-20", "2026-09-21")).toBe(0);
    await db.factCost.create({ data: { date: D1, siteId: "s1", countryCode: "ZZ", sourceSlug: "tubecrown", rateModel: "FLAT", rate: "1", cost: "5", origin: "IMPORT" } });
    expect(await revshareCosts(db, "2026-09-20", "2026-09-21")).toBe(0);
    expect((await db.factCost.findMany()).map((c) => [c.origin, Number(c.cost)])).toEqual([["IMPORT", 5]]);
  });

  it("an import for a country replaces the revshare figure of that day, site and source (no stacking); a revert brings it back", async () => {
    await traffic();
    expect(await revshareCosts(db, "2026-09-20", "2026-09-21")).toBe(1); // tubecrown $6 as ZZ
    const batch = await db.importBatch.create({ data: { kind: "costs", fileName: "de.csv", rows: 1, total: "500" } });
    await db.factCost.create({ data: { date: D1, siteId: "s1", countryCode: "DE", sourceSlug: "tubecrown", rateModel: "FLAT", rate: "1", cost: "500", origin: "IMPORT", importBatchId: batch.id } });
    expect(await revshareCosts(db, "2026-09-20", "2026-09-21")).toBe(0);
    const [site] = await db.$queryRaw<{ cost: number }[]>`SELECT SUM(cost)::float8 cost FROM v_site_geo_daily WHERE site_id = 's1' AND date = ${D1} AND "country_code" IN ('DE', 'ZZ')`;
    expect(site.cost).toBe(500); // not 506
    const { revertCostImport } = await import("@/server/services/costs");
    await revertCostImport(db, batch.id);
    const back = await db.factCost.findMany({ where: { siteId: "s1", date: D1, sourceSlug: "tubecrown" } });
    expect(back.map((c) => [c.origin, c.countryCode, Number(c.cost)])).toEqual([["ASG", "ZZ", 6]]);
  });

  it("actual spend loaded for a day prices the days around it: loads × the price of the nearest loaded day, per site and source (2026-12-10: $317 assumed, $415 paid)", async () => {
    await db.factCost.deleteMany();
    await db.costSource.upsert({ where: { slug: "tubetraffic" }, update: { asgName: "Tubetraffic", revShare: 1 }, create: { slug: "tubetraffic", title: "TubeTraffic", asgName: "Tubetraffic", revShare: 1, confirmed: true } });
    const day = (i: number) => new Date(Date.UTC(2026, 11, i));
    const iso = (i: number) => `2026-12-${String(i).padStart(2, "0")}`;
    // s1: five days of bought traffic that earned $10 per 1000 loads; s2 buys from the same source and has no actual figures.
    await db.factTrafficSource.createMany({ data: [[6, 1000], [7, 1200], [8, 1000], [9, 2000], [10, 1500]].flatMap(([i, loads]) => [
      { date: day(i), siteId: "s1", sourceSlug: "tubetraffic", pageLoads: loads, revenueReported: String(loads / 100) },
      { date: day(i), siteId: "s2", sourceSlug: "tubetraffic", pageLoads: 500, revenueReported: "5" },
    ]) });
    await revshareCosts(db, iso(6), iso(10));
    const costs = async (siteId: string) => (await db.factCost.findMany({ where: { siteId, sourceSlug: "tubetraffic" }, orderBy: [{ date: "asc" }, { countryCode: "asc" }] }))
      .map((c) => [c.date.getUTCDate(), c.countryCode, c.origin, c.rateModel, Number(c.cost)]);
    expect((await costs("s1")).map((c) => c[4])).toEqual([10, 12, 10, 20, 15]); // the assumption: all the traffic earned

    // The cabinet says the 8th cost $14 for the whole site: «ZZ», an empty cell or «all» in the country column mean the site, not an unknown country.
    const one = await applyCostImport(db, `date,domain,country,source,uniques,cost\n${iso(8)},one.test,ZZ,tubetraffic,70,14\n`, "tt-8.csv");
    expect(await costs("s1")).toEqual([[6, "ZZ", "ASG", "CPM", 14], [7, "ZZ", "ASG", "CPM", 16.8], [8, "ZZ", "IMPORT", "FLAT", 14], [9, "ZZ", "ASG", "CPM", 28], [10, "ZZ", "ASG", "CPM", 21]]);
    expect(Number((await db.factCost.findFirstOrThrow({ where: { siteId: "s1", date: day(9) } })).rate)).toBe(14); // $ per 1000 loads, from the 8th
    expect((await costs("s2")).map((c) => [c[3], c[4]])).toEqual(Array(5).fill(["REVSHARE", 5])); // no actual figures for the site: the assumption stays
    expect(await db.unresolvedAlias.count({ where: { source: "csv" } })).toBe(0);

    // A second loaded day at another price: each day takes the nearest loaded one (a tie goes to the earlier).
    await applyCostImport(db, `date;domain;country;source;uniques;cost\n${iso(10)};one.test;;tubetraffic;90;30\n`, "tt-10.csv");
    expect((await costs("s1")).map((c) => [c[0], c[2], c[4]])).toEqual([[6, "ASG", 14], [7, "ASG", 16.8], [8, "IMPORT", 14], [9, "ASG", 28], [10, "IMPORT", 30]]);
    await db.factTrafficSource.create({ data: { date: day(11), siteId: "s1", sourceSlug: "tubetraffic", pageLoads: 1000, revenueReported: "10" } });
    await revshareCosts(db, iso(11), iso(11));
    expect((await costs("s1")).at(-1)).toEqual([11, "ZZ", "ASG", "CPM", 20]); // 1000 loads × $30 / 1500 loads of the 10th

    // Reverting the first file: the days before go back to the price of what is still loaded.
    await revertCostImport(db, one.batchId);
    expect((await costs("s1")).map((c) => [c[0], c[2], c[4]])).toEqual([[6, "ASG", 20], [7, "ASG", 24], [8, "ASG", 20], [9, "ASG", 40], [10, "IMPORT", 30], [11, "ASG", 20]]);
  });

  it("a loaded day prices only the month around it; without loads on the loaded day the assumption stays", async () => {
    await db.factCost.deleteMany();
    await db.costSource.upsert({ where: { slug: "tubetraffic" }, update: { asgName: "Tubetraffic", revShare: 1 }, create: { slug: "tubetraffic", title: "TubeTraffic", asgName: "Tubetraffic", revShare: 1, confirmed: true } });
    await db.factTrafficSource.createMany({ data: [
      { date: new Date(Date.UTC(2026, 9, 1)), siteId: "s1", sourceSlug: "tubetraffic", pageLoads: 1000, revenueReported: "10" },
      { date: new Date(Date.UTC(2026, 11, 1)), siteId: "s1", sourceSlug: "tubetraffic", pageLoads: 1000, revenueReported: "10" },
      { date: new Date(Date.UTC(2026, 11, 2)), siteId: "s1", sourceSlug: "tubetraffic", pageLoads: 1000, revenueReported: "10" },
    ] });
    await applyCostImport(db, "date,domain,country,source,uniques,cost\n2026-12-01,one.test,ZZ,tubetraffic,70,25\n2026-12-03,one.test,ZZ,tubetraffic,70,99\n", "tt.csv");
    await revshareCosts(db, "2026-10-01", "2026-12-03");
    const rows = (await db.factCost.findMany({ where: { siteId: "s1", sourceSlug: "tubetraffic" }, orderBy: { date: "asc" } })).map((c) => [c.date.toISOString().slice(0, 10), c.rateModel, Number(c.cost)]);
    // 1 Oct is two months away: the assumption. 2 Dec is next to both loaded days, but the 3rd has no loads to price by: the 1st it is.
    expect(rows).toEqual([["2026-10-01", "REVSHARE", 10], ["2026-12-01", "FLAT", 25], ["2026-12-02", "CPM", 25], ["2026-12-03", "FLAT", 99]]);
  });

  it("validates the share", async () => {
    await expect(setSourceShare(db, "tubecrown", "120")).rejects.toBeInstanceOf(RuleError);
    await expect(setSourceShare(db, "tubecrown", "abc")).rejects.toBeInstanceOf(RuleError);
    await setSourceShare(db, "tubecrown", "12,5");
    expect(Number((await db.costSource.findUniqueOrThrow({ where: { slug: "tubecrown" } })).revShare)).toBe(0.125);
  });
});

describe("costs service", () => {
  it("recalculates from rates, keeping imported rows", async () => {
    await db.factCost.deleteMany();
    await db.costRate.create({ data: { sourceSlug: "tubecrown", rateModel: "CPM", rate: "2", validFrom: D1 } });
    expect(await recalcCosts(db, "2026-09-20", "2026-09-21")).toBe(12);
    const one = await db.factCost.findFirstOrThrow({ where: { siteId: "s1", countryCode: "JP", date: D1 } });
    expect(Number(one.cost)).toBe(2); // 1000 uniques / 1000 × $2

    const csv = "date,domain,country,source,uniques,cost\n2026-09-20,one.test,Japan,tubecrown,900,7.5\n2026-09-20,nope.test,JP,tubecrown,1,1\n";
    const preview = await previewCostImport(db, csv);
    expect(preview).toMatchObject({ recognised: 1, total: "7.50", overrides: 1, unknownDomains: ["nope.test"] });
    const { batchId } = await applyCostImport(db, csv, "sept.csv");
    await recalcCosts(db, "2026-09-20", "2026-09-21");
    const after = await db.factCost.findFirstOrThrow({ where: { siteId: "s1", countryCode: "JP", date: D1 } });
    expect([after.origin, Number(after.cost)]).toEqual(["IMPORT", 7.5]);

    await revertCostImport(db, batchId);
    const back = await db.factCost.findFirstOrThrow({ where: { siteId: "s1", countryCode: "JP", date: D1 } });
    expect([back.origin, Number(back.cost)]).toEqual(["RATE", 2]);
  });
});

describe("deals service", () => {
  it("forecast from ASG counters for DIRECT deals, per-1000-loads by default", async () => {
    await db.factFixDeal.deleteMany();
    await forecastDeals(db, "2026-09-20", "2026-09-21");
    // s3 geo: 10 000 loads × 2 countries × 2 days at $1 per 1000 loads
    expect(await sumRevenue(net.direct.id)).toBe("40");
    const states = await db.factFixDeal.findMany({ where: { dealId: net.direct.id }, select: { revenueState: true } });
    expect(new Set(states.map((s) => s.revenueState))).toEqual(new Set(["FORECAST"]));
  });

  it("enter → pay → correct: amounts distributed exactly, states follow, history kept", async () => {
    await db.factFixDeal.deleteMany();
    await forecastDeals(db, "2026-09-20", "2026-09-21");
    await expect(enterPeriod(db, net.direct.id, { from: "2026-09-20", to: "2026-09-21", amountInvoiced: "50", impsReported: 4000 }))
      .rejects.toThrow(/причину/);
    const id = await enterPeriod(db, net.direct.id, { from: "2026-09-20", to: "2026-09-21", amountInvoiced: "40.01", impsReported: 4001, invoiceNo: "INV-9" });
    expect(await sumRevenue(net.direct.id)).toBe("40.01");
    const facts = await db.factFixDeal.findMany({ where: { dealId: net.direct.id } });
    expect(facts.reduce((a, f) => a + f.impsReported, 0)).toBe(4001);
    expect(new Set(facts.map((f) => f.revenueState))).toEqual(new Set(["INVOICED"]));
    await expect(enterPeriod(db, net.direct.id, { from: "2026-09-21", to: "2026-09-25", amountInvoiced: "1", overrideReason: "x" })).rejects.toThrow(/пересекается/);

    // Forecast afterwards must not overwrite the invoiced days.
    await forecastDeals(db, "2026-09-20", "2026-09-21");
    expect(await sumRevenue(net.direct.id)).toBe("40.01");

    await expect(recordPayment(db, id, { amountPaid: "30", paidAt: "2026-10-05" })).rejects.toThrow(/остатком/);
    expect(await recordPayment(db, id, { amountPaid: "30", paidAt: "2026-10-05", remainder: "open" })).toBe("PARTIAL");
    expect(await sumRevenue(net.direct.id)).toBe("40.01"); // the unpaid $10.01 is still owed revenue, not a loss
    expect(new Set((await db.factFixDeal.findMany({ where: { dealId: net.direct.id } })).map((f) => f.revenueState))).toEqual(new Set(["INVOICED"]));

    const v2 = await correctPeriod(db, id, { from: "2026-09-20", to: "2026-09-21", amountInvoiced: "35", overrideReason: "скидка", impsReported: 4001 }, "пересчёт по акту");
    const old = await db.dealPeriod.findUniqueOrThrow({ where: { id } });
    expect(old.supersededById).toBe(v2);
    expect((await db.dealPeriod.findUniqueOrThrow({ where: { id: v2 } })).version).toBe(2);
    expect(await db.auditLog.count({ where: { entity: "DealPeriod" } })).toBe(3);
  });

  it("an invoice for one site leaves the other sites' forecast alone; a paused deal stops earning from its pause day", async () => {
    await db.factFixDeal.deleteMany();
    // Put the direct deal on two sites: s3 (factory) and s1.
    await db.dealSite.create({ data: { dealId: net.direct.id, siteId: "s1" } });
    await forecastDeals(db, "2026-09-20", "2026-09-21");
    const s1Before = Number((await db.factFixDeal.aggregate({ _sum: { revenue: true }, where: { dealId: net.direct.id, siteId: "s1" } }))._sum.revenue);
    expect(s1Before).toBeGreaterThan(0);
    await enterPeriod(db, net.direct.id, { from: "2026-09-20", to: "2026-09-21", siteId: "s3", amountInvoiced: "3", overrideReason: "акт", impsReported: 100 });
    await forecastDeals(db, "2026-09-20", "2026-09-21");
    const s1After = Number((await db.factFixDeal.aggregate({ _sum: { revenue: true }, where: { dealId: net.direct.id, siteId: "s1" } }))._sum.revenue);
    expect(s1After).toBeCloseTo(s1Before, 4); // not wiped by s3's invoice
    expect(Number((await db.factFixDeal.aggregate({ _sum: { revenue: true }, where: { dealId: net.direct.id, siteId: "s3" } }))._sum.revenue)).toBe(3);
    // Pause on 09-21: 09-21 earns nothing, 09-20 keeps its forecast.
    const { setDealStatus } = await import("@/server/services/deals");
    await db.dealPeriod.deleteMany(); await db.factFixDeal.deleteMany();
    await setDealStatus(db, net.direct.id, "PAUSED");
    await db.auditLog.updateMany({ where: { entityId: net.direct.id, field: "status", after: "PAUSED" }, data: { at: new Date("2026-09-21T10:00:00Z") } });
    await forecastDeals(db, "2026-09-20", "2026-09-21");
    const days = (await db.factFixDeal.findMany({ where: { dealId: net.direct.id } })).map((f) => f.date.toISOString().slice(0, 10));
    expect(new Set(days)).toEqual(new Set(["2026-09-20"]));
  });

  it("a deal without a zone is counted on the zones of its places, not on every impression of the site", async () => {
    await db.factFixDeal.deleteMany();
    // Site s1 has the factory banner zone (60 000 imps on D1). Add a second zone with 1M imps and put the deal on the banner's place only.
    await db.zone.update({ where: { id: net.zone.id }, data: { placementSlug: "under_bar" } });
    await db.placement.create({ data: { slug: "pop_player", title: "POP player", sortOrder: 500 } });
    const big = await db.zone.create({ data: { adsgZoneId: 777, siteId: "s1", name: "POP player", format: "POPUNDER", placementSlug: "pop_player" } });
    await db.factRevenueZone.create({ data: { date: D1, siteId: "s1", zoneId: big.id, format: "POPUNDER", pageLoads: 10_000, impsOwn: 1_000_000, revenueReported: "100" } });
    const id = await db.deal.create({ data: { title: "Banner CPM", advertiserId: net.direct.advertiserId, format: "BANNER", price: "1", paymentBasis: "CPM_OWN", startsAt: D1,
      billedVia: "DIRECT", counterSource: "ASG_ZONE", sites: { create: [{ siteId: "s1" }] }, places: { create: [{ siteId: "s1", placementSlug: "under_bar" }] } } });
    await forecastDeals(db, "2026-09-20", "2026-09-20", id.id);
    const f = await db.factFixDeal.findMany({ where: { dealId: id.id } });
    expect(f.reduce((a, x) => a + x.impsOwn, 0)).toBe(60_000); // the banner's impressions, not 1 060 000 (or the site's geo imps)
    expect(Number(f.reduce((a, x) => a + Number(x.revenue), 0).toFixed(4))).toBe(60); // $1 CPM × 60 000
  });

  it("a deal per 1000 loads on several places counts the site's loads once, not every zone; a geo-scoped deal keeps its country counters", async () => {
    await db.factFixDeal.deleteMany();
    await db.placement.createMany({ data: [{ slug: "pop_player", title: "POP player", sortOrder: 500 }, { slug: "ntv_1", title: "ntv_1", sortOrder: 510 }] });
    await db.zone.update({ where: { id: net.zone.id }, data: { placementSlug: "under_bar" } });
    for (const [i, slug] of ["pop_player", "ntv_1"].entries()) {
      const z = await db.zone.create({ data: { adsgZoneId: 800 + i, siteId: "s1", name: slug, format: "POPUNDER", placementSlug: slug } });
      await db.factRevenueZone.create({ data: { date: D1, siteId: "s1", zoneId: z.id, format: "POPUNDER", pageLoads: 10_000, impsOwn: 500_000, revenueReported: "10" } });
    }
    const places = { create: ["under_bar", "pop_player", "ntv_1"].map((placementSlug) => ({ siteId: "s1", placementSlug })) };
    const perLoads = await db.deal.create({ data: { title: "Loads", advertiserId: net.direct.advertiserId, format: "BANNER", price: "1", paymentBasis: "PER_1000_LOADS", startsAt: D1,
      billedVia: "DIRECT", counterSource: "ASG_ZONE", sites: { create: [{ siteId: "s1" }] }, places } });
    await forecastDeals(db, "2026-09-20", "2026-09-20", perLoads.id);
    const loads = (await db.factFixDeal.findMany({ where: { dealId: perLoads.id } })).reduce((a, x) => a + x.pageLoads, 0);
    expect(loads).toBe(20_000); // the site's geo loads for the day (JP + US), not 10 000 × 3 zones
    const scoped = await db.deal.create({ data: { title: "JP CPM", advertiserId: net.direct.advertiserId, format: "BANNER", price: "1", paymentBasis: "CPM_OWN", startsAt: D1,
      billedVia: "DIRECT", counterSource: "ASG_ZONE", geoScope: ["JP"], sites: { create: [{ siteId: "s1" }] }, places } });
    await forecastDeals(db, "2026-09-20", "2026-09-20", scoped.id);
    const rows = await db.factFixDeal.findMany({ where: { dealId: scoped.id } });
    expect(rows.map((r) => r.countryCode)).toEqual(["JP"]); // zones have no country: a scoped deal stays on the site's country counters
  });

  it("a 12-day window × 3 sites × 200 countries forecasts in set-based writes (no 5 s transaction timeout), amounts unchanged; an entered period keeps its amount", async () => {
    await db.factFixDeal.deleteMany();
    await db.factRevenueGeo.deleteMany();
    const D = (s: string) => new Date(`${s}T00:00:00Z`);
    const codes = (await db.country.findMany({ where: { code: { notIn: ["XX", "ZZ"] } }, select: { code: true }, take: 200, orderBy: { code: "asc" } })).map((c) => c.code);
    const days = Array.from({ length: 12 }, (_, i) => `2026-11-${String(i + 4).padStart(2, "0")}`);
    const geo = days.flatMap((day) => ["s1", "s2", "s3"].flatMap((siteId) => codes.map((countryCode) => (
      { date: D(day), siteId, networkId: net.net.id, countryCode, device: "DESKTOP" as const, pageLoads: 1_000, revenueReported: "1" }))));
    await db.factRevenueGeo.createMany({ data: geo });
    const deal = await db.deal.create({ data: { title: "Loads", advertiserId: net.direct.advertiserId, format: "BANNER", price: "2", paymentBasis: "PER_1000_LOADS",
      startsAt: D("2026-11-01"), billedVia: "DIRECT", counterSource: "ASG_ZONE", sites: { create: [{ siteId: "s1" }, { siteId: "s2" }, { siteId: "s3" }] } } });
    await enterPeriod(db, deal.id, { from: "2026-11-04", to: "2026-11-04", siteId: "s1", amountInvoiced: "100", overrideReason: "акт" });
    const rows = await forecastDeals(db, "2026-11-04", "2026-11-15", deal.id); // the old row-by-row transaction threw «timeout 5000 ms» here
    expect(rows).toBe((12 * 3 - 1) * codes.length); // every forecast cell; s1 on 11-04 is inside the period
    expect(await db.factFixDeal.count({ where: { dealId: deal.id } })).toBe(12 * 3 * codes.length);
    const fc = await db.factFixDeal.aggregate({ _sum: { revenue: true, pageLoads: true }, where: { dealId: deal.id, revenueState: "FORECAST" } });
    expect(Number(fc._sum.revenue)).toBeCloseTo((12 * 3 - 1) * codes.length * 2, 4); // 1 000 loads × $2 / 1000 a cell
    const period = await db.factFixDeal.aggregate({ _sum: { revenue: true }, where: { dealId: deal.id, dealPeriodId: { not: null } } });
    expect(Number(period._sum.revenue)).toBeCloseTo(100, 4);
    // A second run over the same window (counters corrected) updates in place: same rows, new counters, the period amount untouched.
    await db.factRevenueGeo.updateMany({ where: { siteId: "s1" }, data: { pageLoads: 2_000 } });
    await forecastDeals(db, "2026-11-04", "2026-11-15", deal.id);
    expect(await db.factFixDeal.count({ where: { dealId: deal.id } })).toBe(12 * 3 * codes.length);
    const s1p = await db.factFixDeal.findMany({ where: { dealId: deal.id, siteId: "s1", date: D("2026-11-04") } });
    expect(s1p.every((r) => r.pageLoads === 2_000 && r.dealPeriodId)).toBe(true);
    expect(Number((await db.factFixDeal.aggregate({ _sum: { revenue: true }, where: { dealId: deal.id, dealPeriodId: { not: null } } }))._sum.revenue)).toBeCloseTo(100, 4);
    const s1f = await db.factFixDeal.findFirstOrThrow({ where: { dealId: deal.id, siteId: "s1", date: D("2026-11-05") } });
    expect([s1f.pageLoads, Number(s1f.revenue), s1f.revenueState]).toEqual([2_000, 4, "FORECAST"]);
  }, 60_000);

  it("disputed period counts as invoiced amount, needs a reason", async () => {
    const id = await enterPeriod(db, net.direct.id, { from: "2026-09-20", to: "2026-09-21", amountInvoiced: "40" });
    await expect(markDisputed(db, id, " ")).rejects.toThrow(/причину/);
    await markDisputed(db, id, "не согласны с показами");
    expect((await db.dealPeriod.findUniqueOrThrow({ where: { id } })).status).toBe("DISPUTED");
    expect(await sumRevenue(net.direct.id)).toBe("40");
  });

  it("an invoice never lands on one day: no counters → evenly over the period; counters only on one day → re-spread when the others arrive", async () => {
    await db.factFixDeal.deleteMany();
    const D = (s: string) => new Date(`${s}T00:00:00Z`);
    const deal = await db.deal.create({ data: { title: "Loads", advertiserId: net.direct.advertiserId, format: "BANNER", price: "1", paymentBasis: "PER_1000_LOADS",
      startsAt: D("2026-09-18"), billedVia: "DIRECT", counterSource: "ASG_ZONE", sites: { create: [{ siteId: "s1" }] } } });
    // Counters exist only for 09-20 and 09-21 (factory); the period runs 09-18 … 09-21.
    await enterPeriod(db, deal.id, { from: "2026-09-18", to: "2026-09-21", amountInvoiced: "400", overrideReason: "акт" });
    let rows = await db.factFixDeal.findMany({ where: { dealId: deal.id }, orderBy: { date: "asc" } });
    const byDay = (rs: typeof rows) => rs.reduce<Record<string, number>>((acc, r) => { const d = r.date.toISOString().slice(0, 10); acc[d] = (acc[d] ?? 0) + Number(r.revenue); return acc; }, {});
    expect(Object.keys(byDay(rows)).sort()).toEqual(["2026-09-20", "2026-09-21"]); // by loads: the two days with data
    // Data for 09-18 and 09-19 arrives (a backfill): the nightly forecast spreads the invoice again over all four days.
    for (const day of ["2026-09-18", "2026-09-19"]) await db.factRevenueGeo.create({ data: { date: D(day), siteId: "s1", networkId: net.net.id, countryCode: "JP", device: "DESKTOP", pageLoads: 20_000, revenueReported: "1" } });
    await forecastDeals(db, "2026-09-18", "2026-09-21");
    rows = await db.factFixDeal.findMany({ where: { dealId: deal.id } });
    const days = byDay(rows);
    expect(Object.keys(days).sort()).toEqual(["2026-09-18", "2026-09-19", "2026-09-20", "2026-09-21"]);
    expect(Object.values(days).reduce((a, b) => a + b, 0)).toBeCloseTo(400, 3);
    expect(days["2026-09-18"]).toBeCloseTo(100, 3); // equal loads → equal shares
    // No counters at all for a counter-based deal: even by day and site, not the whole sum on the last day.
    const empty = await db.deal.create({ data: { title: "Empty", advertiserId: net.direct.advertiserId, format: "BANNER", price: "1", paymentBasis: "PER_1000_LOADS",
      startsAt: D("2026-08-01"), billedVia: "DIRECT", counterSource: "ASG_ZONE", sites: { create: [{ siteId: "s1" }, { siteId: "s2" }] } } });
    await enterPeriod(db, empty.id, { from: "2026-08-01", to: "2026-08-04", amountInvoiced: "80", overrideReason: "акт" });
    const e = await db.factFixDeal.findMany({ where: { dealId: empty.id } });
    expect(e).toHaveLength(8); // 4 days × 2 sites
    expect(new Set(e.map((r) => Number(r.revenue)))).toEqual(new Set([10]));
  });

  it("an entered flat period is spread evenly over its days, even without counters", async () => {
    const manual = await db.deal.create({ data: { title: "Flat", advertiserId: net.direct.advertiserId, format: "BANNER", price: "100",
      paymentBasis: "FLAT_PERIOD", billingPeriod: "TERM", counterSource: "MANUAL", startsAt: D1, endsAt: D2, sites: { create: [{ siteId: "s1" }] } } });
    await enterPeriod(db, manual.id, { from: "2026-09-20", to: "2026-09-21", amountInvoiced: "100" });
    const rows = await db.factFixDeal.findMany({ where: { dealId: manual.id }, orderBy: { date: "asc" } });
    expect(rows.map((r) => [r.date.toISOString().slice(0, 10), r.siteId, r.countryCode, Number(r.revenue)])).toEqual([
      ["2026-09-20", "s1", "ZZ", 50], ["2026-09-21", "s1", "ZZ", 50]]);
  });
});

describe("flat deals: evenly per site and day", () => {
  const D = (s: string) => new Date(`${s}T00:00:00Z`);
  async function sites(n: number) {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) { const s = await db.site.create({ data: { domain: `flat${i}.test`, title: `F${i}` } }); ids.push(s.id); }
    return ids;
  }

  it("$1000 a month on 10 sites = 1000 / 10 / 30 per site per day, whatever the traffic", async () => {
    const ids = await sites(10);
    const deal = await db.deal.create({ data: { title: "Sponsor", advertiserId: net.direct.advertiserId, format: "BANNER", price: "1000",
      paymentBasis: "FLAT_PERIOD", billingPeriod: "MONTH", startsAt: D("2026-09-01"), endsAt: D("2027-08-31"), sites: { create: ids.map((siteId) => ({ siteId })) } } });
    await forecastDeals(db, "2026-09-01", "2026-09-30");
    const rows = await db.factFixDeal.findMany({ where: { dealId: deal.id } });
    expect(rows).toHaveLength(300); // 10 sites × 30 days, none of them has traffic
    expect(new Set(rows.map((r) => Number(r.revenue)))).toEqual(new Set([3.3333]));
    expect(new Set(rows.map((r) => r.countryCode))).toEqual(new Set(["ZZ"]));
    const total = rows.reduce((a, r) => a.add(r.revenue.toString()), new Decimal(0));
    expect(total.toNumber()).toBeCloseTo(1000, 1);
  });

  it("a monthly flat deal follows the calendar month: October of $1000 on 10 sites is 1000 / 10 / 31 a day and $1000 in total", async () => {
    const ids = await sites(10);
    const deal = await db.deal.create({ data: { title: "Sponsor", advertiserId: net.direct.advertiserId, format: "BANNER", price: "1000",
      paymentBasis: "FLAT_PERIOD", billingPeriod: "MONTH", startsAt: D("2026-09-01"), sites: { create: ids.map((siteId) => ({ siteId })) } } });
    await forecastDeals(db, "2026-10-01", "2026-10-31");
    const rows = await db.factFixDeal.findMany({ where: { dealId: deal.id } });
    expect(rows).toHaveLength(310);
    expect(new Set(rows.map((r) => Number(r.revenue)))).toEqual(new Set([3.2258]));
    const total = rows.reduce((a, r) => a.add(r.revenue.toString()), new Decimal(0));
    expect(total.toNumber()).toBeCloseTo(1000, 0);
    const [m] = await db.$queryRaw<{ s: number }[]>`SELECT SUM(revenue_direct)::float8 s FROM v_site_geo_daily WHERE date >= '2026-10-01' AND date <= '2026-10-31'`;
    expect(m.s).toBeCloseTo(1000, 0);
  });

  it("flat per day is split between sites; a weekly price covers 7 days", async () => {
    const ids = await sites(4);
    const daily = await db.deal.create({ data: { title: "Daily", advertiserId: net.direct.advertiserId, format: "OTHER", price: "20",
      paymentBasis: "FLAT_DAILY", startsAt: D("2026-09-20"), endsAt: D("2026-09-21"), sites: { create: ids.map((siteId) => ({ siteId })) } } });
    const weekly = await db.deal.create({ data: { title: "Weekly", advertiserId: net.direct.advertiserId, format: "OTHER", price: "70",
      paymentBasis: "FLAT_PERIOD", billingPeriod: "WEEK", startsAt: D("2026-09-20"), sites: { create: [{ siteId: ids[0] }, { siteId: ids[1] }] } } });
    await forecastDeals(db, "2026-09-20", "2026-09-21");
    const by = async (dealId: string) => (await db.factFixDeal.findMany({ where: { dealId } })).map((r) => Number(r.revenue));
    expect(await by(daily.id)).toEqual(Array(8).fill(5)); // $20 a day / 4 sites, 2 days
    expect(await by(weekly.id)).toEqual(Array(4).fill(5)); // $70 / 7 days / 2 sites
  });

  it("an entered flat period of several sites is spread evenly per site and day", async () => {
    const ids = await sites(2);
    const deal = await db.deal.create({ data: { title: "Two", advertiserId: net.direct.advertiserId, format: "OTHER", price: "100",
      paymentBasis: "FLAT_PERIOD", billingPeriod: "MONTH", startsAt: D("2026-09-01"), sites: { create: ids.map((siteId) => ({ siteId })) } } });
    await enterPeriod(db, deal.id, { from: "2026-09-01", to: "2026-09-30", amountInvoiced: "100" });
    const rows = await db.factFixDeal.findMany({ where: { dealId: deal.id } });
    expect(rows).toHaveLength(60);
    const total = rows.reduce((a, r) => a.add(r.revenue.toString()), new Decimal(0));
    expect(total.toString()).toBe("100"); // exact: the rounding remainder lands on the last day
    expect(Math.max(...rows.map((r) => Number(r.revenue))) - Math.min(...rows.map((r) => Number(r.revenue)))).toBeLessThan(0.01);
  });
});

describe("deal forecast runs on save", () => {
  const D = (s: string) => new Date(`${s}T00:00:00Z`);
  const today = new Date().toISOString().slice(0, 10);
  const monthAgo = new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10);

  it("a flat deal saved today has forecast rows from its start up to today without waiting for the night", async () => {
    const { saveDeal, setDealStatus } = await import("@/server/services/deals");
    const id = await saveDeal(db, { title: "Now", advertiser: "Acme", paymentBasis: "FLAT_PERIOD", price: "310", siteIds: ["s1"], geoScope: [], geoExclude: false,
      startsAt: monthAgo, endsAt: null, billingPeriod: "MONTH", paymentTermsDays: 30, counterSource: "MANUAL", billedVia: "DIRECT" } as never);
    const rows = await db.factFixDeal.findMany({ where: { dealId: id }, orderBy: { date: "asc" } });
    expect(rows).toHaveLength(21); // 20 days ago … today inclusive
    expect(rows[0].date).toEqual(D(monthAgo));
    expect(rows.at(-1)!.date).toEqual(D(today));
    expect(rows.every((r) => r.revenueState === "FORECAST" && Number(r.revenue) > 0)).toBe(true);
    // Ending the deal yesterday drops the rows after the new end date.
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    await setDealStatus(db, id, "ENDED", yesterday);
    expect((await db.factFixDeal.findMany({ where: { dealId: id, date: { gt: D(yesterday) } } })).length).toBe(0);
  });

  it("a scoped deal on a site that only has ZZ site totals still gets counters", async () => {
    await db.factRevenueGeo.deleteMany({ where: { siteId: "s3" } });
    await db.factRevenueGeo.create({ data: { date: D1, siteId: "s3", networkId: net.net.id, countryCode: "ZZ", device: "UNKNOWN", pageLoads: 20_000, impsOwn: 15_000, revenueReported: "10" } });
    await db.factRevenueGeo.create({ data: { date: D2, siteId: "s3", networkId: net.net.id, countryCode: "US", device: "DESKTOP", pageLoads: 5_000, impsOwn: 4_000, revenueReported: "4" } });
    await db.factRevenueGeo.create({ data: { date: D2, siteId: "s3", networkId: net.net.id, countryCode: "JP", device: "DESKTOP", pageLoads: 3_000, impsOwn: 2_000, revenueReported: "3" } });
    const deal = await db.deal.create({ data: { title: "US only", advertiserId: net.direct.advertiserId, format: "BANNER", price: "1", paymentBasis: "PER_1000_LOADS",
      geoScope: ["US"], startsAt: D1, counterSource: "ASG_ZONE", sites: { create: [{ siteId: "s3" }] } } });
    await forecastDeals(db, "2026-09-20", "2026-09-21", deal.id);
    const rows = await db.factFixDeal.findMany({ where: { dealId: deal.id }, orderBy: [{ date: "asc" }, { countryCode: "asc" }] });
    expect(rows.map((r) => [r.date.toISOString().slice(0, 10), r.countryCode, r.pageLoads])).toEqual([["2026-09-20", "ZZ", 20_000], ["2026-09-21", "US", 5_000]]);
  });
});

describe("accrual rows outside the deal are removed by every forecast", () => {
  const D = (s: string) => new Date(`${s}T00:00:00Z`);
  const today = new Date().toISOString().slice(0, 10);
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  const dates = (rows: { date: Date }[]) => rows.map((r) => r.date.toISOString().slice(0, 10)).sort();

  it("a site removed from the deal loses its rows, including those of a period entered for that site", async () => {
    const { saveDeal, reconcileDealFacts } = await import("@/server/services/deals");
    const id = await saveDeal(db, { title: "Two sites", advertiser: "Acme", paymentBasis: "FLAT_DAILY", price: "20", siteIds: ["s1", "s2"], geoScope: [], geoExclude: false,
      startsAt: daysAgo(5), endsAt: null, billingPeriod: "MONTH", paymentTermsDays: 30, counterSource: "MANUAL", billedVia: "DIRECT" } as never);
    await enterPeriod(db, id, { from: daysAgo(5), to: daysAgo(3), siteId: "s2", amountInvoiced: "30", overrideReason: "акт" });
    expect(await db.factFixDeal.count({ where: { dealId: id, siteId: "s2" } })).toBeGreaterThan(0);
    // The owner takes s2 off the deal.
    await saveDeal(db, { title: "Two sites", advertiser: "Acme", paymentBasis: "FLAT_DAILY", price: "20", siteIds: ["s1"], geoScope: [], geoExclude: false,
      startsAt: daysAgo(5), endsAt: null, billingPeriod: "MONTH", paymentTermsDays: 30, counterSource: "MANUAL", billedVia: "DIRECT" } as never, id);
    expect(await db.factFixDeal.count({ where: { dealId: id, siteId: "s2" } })).toBe(0);
    expect(await db.factFixDeal.count({ where: { dealId: id, siteId: "s1" } })).toBe(6);
    // The nightly re-spread of the period must not bring s2 back.
    await forecastDeals(db, daysAgo(10), today);
    expect(await db.factFixDeal.count({ where: { dealId: id, siteId: "s2" } })).toBe(0);
    expect(await reconcileDealFacts(db, { ...(await db.deal.findUniqueOrThrow({ where: { id } })), sites: [{ siteId: "s1" }] }, today)).toBe(0);
  });

  it("ending a deal that had a later end date closes it today; a later start drops the rows before it", async () => {
    const { saveDeal, setDealStatus } = await import("@/server/services/deals");
    const id = await saveDeal(db, { title: "Planned", advertiser: "Acme", paymentBasis: "FLAT_DAILY", price: "10", siteIds: ["s1"], geoScope: [], geoExclude: false,
      startsAt: daysAgo(6), endsAt: daysAgo(-20), billingPeriod: "MONTH", paymentTermsDays: 30, counterSource: "MANUAL", billedVia: "DIRECT" } as never);
    expect(dates(await db.factFixDeal.findMany({ where: { dealId: id } }))).toEqual([6, 5, 4, 3, 2, 1, 0].map(daysAgo).sort());
    await setDealStatus(db, id, "ENDED");
    expect((await db.deal.findUniqueOrThrow({ where: { id } })).endsAt).toEqual(D(today));
    // Rows after today never existed here; simulate a stale one and a pre-start one, then move the start later.
    await db.factFixDeal.create({ data: { date: D(daysAgo(-1)), dealId: id, siteId: "s1", countryCode: "ZZ", revenue: "10", revenueState: "FORECAST" } });
    await db.factFixDeal.create({ data: { date: D(daysAgo(9)), dealId: id, siteId: "s1", countryCode: "ZZ", revenue: "10", revenueState: "FORECAST" } });
    await saveDeal(db, { title: "Planned", advertiser: "Acme", paymentBasis: "FLAT_DAILY", price: "10", siteIds: ["s1"], geoScope: [], geoExclude: false,
      startsAt: daysAgo(2), endsAt: today, billingPeriod: "MONTH", paymentTermsDays: 30, counterSource: "MANUAL", billedVia: "DIRECT" } as never, id);
    expect(dates(await db.factFixDeal.findMany({ where: { dealId: id } }))).toEqual([2, 1, 0].map(daysAgo).sort());
  });

  it("a correction that narrows the dates leaves no rows of the old version; a draft keeps no rows", async () => {
    await db.factFixDeal.deleteMany();
    const deal = await db.deal.create({ data: { title: "Narrow", advertiserId: net.direct.advertiserId, format: "BANNER", price: "1", paymentBasis: "FLAT_DAILY",
      startsAt: D("2026-09-18"), billedVia: "DIRECT", counterSource: "MANUAL", sites: { create: [{ siteId: "s1" }] } } });
    const v1 = await enterPeriod(db, deal.id, { from: "2026-09-18", to: "2026-09-21", amountInvoiced: "40", overrideReason: "акт" });
    expect(await db.factFixDeal.count({ where: { dealId: deal.id } })).toBe(4);
    await correctPeriod(db, v1, { from: "2026-09-20", to: "2026-09-21", amountInvoiced: "20", overrideReason: "акт короче" }, "даты");
    await forecastDeals(db, "2026-09-18", "2026-09-21", deal.id);
    const rows = await db.factFixDeal.findMany({ where: { dealId: deal.id } });
    expect(rows.filter((r) => r.dealPeriodId === v1)).toHaveLength(0);
    expect(rows.filter((r) => r.dealPeriodId && r.date <= D("2026-09-19"))).toHaveLength(0); // 18–19 are forecast again, not invoiced
    expect(rows.filter((r) => r.dealPeriodId).map((r) => Number(r.revenue)).reduce((a, b) => a + b, 0)).toBeCloseTo(20, 3);
    const draft = await db.deal.create({ data: { title: "Draft", advertiserId: net.direct.advertiserId, format: "BANNER", price: "1", status: "DRAFT",
      startsAt: D("2026-09-18"), billedVia: "DIRECT", sites: { create: [{ siteId: "s1" }] } } });
    await db.factFixDeal.create({ data: { date: D("2026-09-20"), dealId: draft.id, siteId: "s1", countryCode: "ZZ", revenue: "99", revenueState: "FORECAST" } });
    await forecastDeals(db, "2026-09-18", "2026-09-21");
    expect(await db.factFixDeal.count({ where: { dealId: draft.id } })).toBe(0);
  });
});

describe("reforecastAll", () => {
  it("recomputes every deal over the last 92 days up to today and leaves older rows alone", async () => {
    const { reforecastAll } = await import("@/server/services/deals");
    const D = (s: string) => new Date(`${s}T00:00:00Z`);
    const today = "2026-10-03";
    const a = await db.deal.create({ data: { title: "A", advertiserId: net.direct.advertiserId, format: "BANNER", price: "310", paymentBasis: "FLAT_PERIOD", billingPeriod: "MONTH",
      startsAt: D("2026-06-01"), billedVia: "DIRECT", sites: { create: [{ siteId: "s1" }] } } });
    const b = await db.deal.create({ data: { title: "B", advertiserId: net.direct.advertiserId, format: "BANNER", price: "20", paymentBasis: "FLAT_DAILY",
      startsAt: D("2026-10-01"), billedVia: "DIRECT", sites: { create: [{ siteId: "s2" }] } } });
    // A stale row from the old 30-day rule and one far in the past.
    await db.factFixDeal.createMany({ data: [
      { date: D("2026-10-01"), dealId: a.id, siteId: "s1", countryCode: "ZZ", revenue: "10.3333", revenueState: "FORECAST" },
      { date: D("2026-06-10"), dealId: a.id, siteId: "s1", countryCode: "ZZ", revenue: "9.99", revenueState: "FORECAST" }] });
    await reforecastAll(db, today);
    expect(await db.factFixDeal.count({ where: { dealId: a.id, date: { gte: D("2026-07-04") } } })).toBe(92); // 92 days up to today
    expect(await db.factFixDeal.count({ where: { dealId: a.id } })).toBe(93); // + the untouched June row
    const oct1 = await db.factFixDeal.findUniqueOrThrow({ where: { date_dealId_siteId_countryCode: { date: D("2026-10-01"), dealId: a.id, siteId: "s1", countryCode: "ZZ" } } });
    expect(Number(oct1.revenue)).toBe(10); // 310 / 31
    expect(Number((await db.factFixDeal.findUniqueOrThrow({ where: { date_dealId_siteId_countryCode: { date: D("2026-06-10"), dealId: a.id, siteId: "s1", countryCode: "ZZ" } } })).revenue)).toBe(9.99);
    expect(await db.factFixDeal.count({ where: { dealId: b.id } })).toBe(3);
  });
});

describe("deal geo scope by tier (ADR 0017)", () => {
  it("a deal on T1 counts JP and US (both tier 1); on T2 nothing but the ZZ fallback; a tier edit reaches the deal at the next forecast", async () => {
    const mk = (geoTiers: number[], title: string) => db.deal.create({ data: { title, advertiserId: net.direct.advertiserId, format: "BANNER", price: "1", paymentBasis: "CPM_OWN", startsAt: D1,
      billedVia: "DIRECT", counterSource: "ASG_ZONE", geoTiers, sites: { create: [{ siteId: "s1" }] } } });
    const t1 = await mk([1], "T1 deal");
    await forecastDeals(db, "2026-09-20", "2026-09-21", t1.id);
    expect([...new Set((await db.factFixDeal.findMany({ where: { dealId: t1.id } })).map((r) => r.countryCode))].sort()).toEqual(["JP", "US"]);
    const t2 = await mk([2], "T2 deal");
    await forecastDeals(db, "2026-09-20", "2026-09-21", t2.id);
    expect(await db.factFixDeal.count({ where: { dealId: t2.id } })).toBe(0); // no tier-2 traffic on s1, and the days have a country cut (no ZZ fallback)
    // JP moves to tier 2 by hand: the T2 deal picks it up on the next forecast, the T1 deal loses it.
    await setCountryTiers(db, { JP: 2 }, "тест");
    await forecastDeals(db, "2026-09-20", "2026-09-21", t2.id);
    await forecastDeals(db, "2026-09-20", "2026-09-21", t1.id);
    expect([...new Set((await db.factFixDeal.findMany({ where: { dealId: t2.id } })).map((r) => r.countryCode))]).toEqual(["JP"]);
    expect([...new Set((await db.factFixDeal.findMany({ where: { dealId: t1.id } })).map((r) => r.countryCode))]).toEqual(["US"]);
    expect(await db.auditLog.count({ where: { entity: "Country", entityId: "JP", field: "tier" } })).toBe(1);
  });
});
