import { beforeEach, describe, expect, it } from "vitest";
import { seedReference } from "@/server/seed/reference";
import { analyse } from "@/server/queries/analysis";
import { openTaskTitles } from "@/server/queries/tasks";
import { importBids } from "@/server/services/buying";
import { applyCostImport, revshareCosts } from "@/server/services/costs";
import { createTask } from "@/server/services/tasks";
import { taskTitle } from "@/components/pages/findings";
import { getAnalysis } from "@/server/mcp/tools";
import { RuleError } from "@/server/domain/errors";
import { resetDb, testDb } from "./helpers";

// A bundle in miniature, 35 days: «good» holds $0.10 on the slider, «cheap» sells it by auction, «dark» hides its
// footer on phones. Every site buys 10 000 visits a day (20 loads each) from TubeTraffic.
const db = testDb();
const TODAY = "2026-12-22", LAST = Date.parse("2026-12-21T00:00:00Z");
const DAYS = Array.from({ length: 35 }, (_, i) => new Date(LAST - (34 - i) * 86_400_000));
const SITES = ["good", "cheap", "dark"];
let bundleId: string;

beforeEach(async () => {
  await resetDb();
  await seedReference(db);
  await db.costSource.upsert({ where: { slug: "tubetraffic" }, create: { slug: "tubetraffic", title: "TubeTraffic", asgName: "Tubetraffic" }, update: {} });
  const net = await db.network.findUniqueOrThrow({ where: { slug: "adpulsar" } });
  bundleId = (await db.bundle.create({ data: { slug: "jav", title: "JAV", color: "#4F8DF7", sites: { create: [] } } })).id;
  let zoneNo = 1;
  for (const [i, s] of SITES.entries()) {
    await db.site.create({ data: { id: s, domain: `${s}.test`, title: s, adsgSiteId: i + 1, bundles: { create: { bundleId } } } });
    const fmt = (format: "SLIDER" | "OUTSTREAM" | "BANNER", imps: number, pageLoads: number, cpm: (d: number) => number) =>
      DAYS.map((date, d) => ({ date, siteId: s, format, pageLoads, impsOwn: imps, impsNetwork: imps, revenueReported: ((imps / 1000) * cpm(d)).toFixed(4) }));
    const auction = (base: number) => (d: number) => base * (1 + ((d * 7) % 5) / 10);
    const footer = s === "dark" ? 6_000 : 50_000;
    await db.factRevenueFormat.createMany({ data: [
      ...fmt("SLIDER", 10_000, 100_000, s === "good" ? () => 0.1 : auction(0.02)), ...fmt("OUTSTREAM", 10_000, 100_000, auction(0.04)), ...fmt("BANNER", footer * 0.8, footer, auction(0.01)),
    ] });
    for (const [name, format, loads, rev] of [["slider", "SLIDER", 100_000, 0.3], ["out", "OUTSTREAM", 100_000, 0.4], ["Footer_1", "BANNER", footer, footer * 0.00001]] as const) {
      const zone = await db.zone.create({ data: { adsgZoneId: zoneNo++, siteId: s, name, format } });
      await db.factRevenueZone.createMany({ data: DAYS.slice(-7).map((date) => ({ date, siteId: s, zoneId: zone.id, format, pageLoads: loads, impsOwn: Math.round(loads * 0.8), revenueReported: rev.toFixed(4) })) });
    }
    // US (tier 1) earns twice as much per load as India (tier 4); the source brings all of the traffic.
    await db.factRevenueGeo.createMany({ data: DAYS.slice(-7).flatMap((date) => [["US", 20_000, "0.8"], ["IN", 180_000, "3.6"]].map(([cc, l, r]) => ({ date, siteId: s, networkId: net.id, countryCode: String(cc), device: "MOBILE" as const, pageLoads: Number(l), impsOwn: Number(l), revenueReported: String(r) }))) });
    await db.factTrafficSource.createMany({ data: DAYS.map((date) => ({ date, siteId: s, sourceSlug: "tubetraffic", pageLoads: 200_000, revenueReported: "4.4" })) });
  }
  await revshareCosts(db, "2026-12-01", "2026-12-21");
});

const spend = (cost: number, days = DAYS.slice(-7)) => ["date,domain,country,source,uniques,cost", ...SITES.flatMap((s) => days.map((d) => `${d.toISOString().slice(0, 10)},${s}.test,ZZ,tubetraffic,10000,${cost}`))].join("\n");
const BIDS = "domain;hq;mq;lq;hq_visits;mq_visits;lq_visits\ngood.test;0,80;0.80;0.50;1000;0;9000\ncheap.test;0.80;0.80;0.50;1000;0;9000\nnobody.test;1;1;1;;;";

describe("analyse", () => {
  it("finds the underpaid slider and the hidden footer, names the target price and adds them up by site, bundle and format", async () => {
    const a = await analyse(TODAY);
    expect([a.from, a.to]).toEqual(["2026-12-15", "2026-12-21"]);
    expect(a.targets).toMatchObject([{ bundle: bundleId, format: "SLIDER", sites: ["good.test"] }]);
    const keys = a.findings.map((f) => f.key);
    expect(keys).toEqual(expect.arrayContaining(["price|cheap|SLIDER", "price|dark|SLIDER", "place|dark|BANNER"])); expect(keys).toHaveLength(3);
    const place = a.findings.find((f) => f.kind === "place")!;
    expect(place).toMatchObject({ zones: ["Footer_1"], now: 6_000 }); expect(place.target).toBeCloseTo(45_000, 0);
    const dark = a.sites.find((s) => s.id === "dark")!;
    expect(dark.gain).toBeCloseTo(a.findings.filter((f) => f.siteId === "dark").reduce((x, f) => x + f.gain, 0), 6);
    expect(a.bundles).toMatchObject([{ slug: "jav", sites: 3 }]); expect(a.bundles[0].gain).toBeCloseTo(a.total.gain, 6); expect(a.bundles[0].main?.key).toBe(a.findings[0].key);
    const slider = a.formats.find((f) => f.format === "SLIDER")!;
    expect(slider.target).toBeCloseTo(0.1, 6); expect(slider.targetSites).toEqual(["good.test"]); expect(slider.gain).toBeGreaterThan(1);
    expect(a.formats.find((f) => f.format === "OUTSTREAM")!.target).toBeNull(); // auction: no price to hold
  });

  it("without loaded spend the cost is the source's own revenue: said aloud, no bids, no invented loss", async () => {
    const a = await analyse(TODAY);
    expect(a.noSpend).toEqual([(await db.costSource.findUniqueOrThrow({ where: { slug: "tubetraffic" } })).title]); expect(a.noBids).toBe(true);
    expect(a.sites.every((s) => s.costAssumed && s.bids.length === 0)).toBe(true);
    expect(a.sites[0].cost).toBeCloseTo(4.4, 2);
  });

  it("spend and bids: the loss is real, LQ goes to what the visit earns, HQ that pays back stays", async () => {
    await applyCostImport(db, spend(5.3), "tt.csv");
    const r = await importBids(db, { sourceSlug: "tubetraffic", validFrom: "2026-12-01", text: BIDS });
    expect(r).toEqual({ sites: 2, errors: ["nobody.test: нет такого сайта"] });
    expect(await db.bidRate.count({ where: { siteId: "good" } })).toBe(5); // tiers 1–5
    expect(Number((await db.bidRate.findFirstOrThrow({ where: { siteId: "good" } })).loadsPerVisit)).toBe(20); // 200 000 loads / 10 000 visits of the loaded days
    const a = await analyse(TODAY), good = a.sites.find((s) => s.id === "good")!;
    expect(a.noSpend).toEqual([]); expect(a.noBids).toBe(false);
    expect(good.cost).toBeCloseTo(5.3, 4); expect(good.source).toBe("tubetraffic"); expect(good.costAssumed).toBe(false);
    // $4.40 over 1 000 HQ visits at rate 0.00004 and 9 000 LQ at 0.00002: 4.4 × 4/22 = $0.80 and 4.4 × 18/22 = $3.60
    expect(good.bids.map((b) => [b.level, Number(b.value.toFixed(2)), b.next, b.move])).toEqual([["HQ", 0.8, 0.8, "keep"], ["LQ", 0.4, 0.43, "lower"]]);
    const bid = a.findings.find((f) => f.key === "bid|good")!;
    expect(bid.action).toBe("Поставить LQ 0.43"); expect(bid.gain).toBeGreaterThan(0);
    expect(a.sites.find((s) => s.id === "dark")!.bids).toEqual([]); // not in the file
  });

  it("a new bid waits three full days; the same day loaded again replaces it; bids with no spend at all price the visits themselves", async () => {
    await applyCostImport(db, spend(5.3), "tt.csv");
    await importBids(db, { sourceSlug: "tubetraffic", validFrom: "2026-12-01", text: BIDS });
    for (const lq of ["0.44", "0.43"]) await importBids(db, { sourceSlug: "tubetraffic", validFrom: "2026-12-20", text: `domain,hq,mq,lq\ngood.test,0.80,0.80,${lq}` });
    expect(await db.bidRate.count({ where: { siteId: "good" } })).toBe(10);
    const good = (await analyse(TODAY)).sites.find((s) => s.id === "good")!;
    expect(good.bids.find((b) => b.level === "LQ")).toMatchObject({ bid: 0.43, move: "wait" });
    expect(good.bids.find((b) => b.level === "HQ")!.move).toBe("keep"); // its bid did not change
    await db.factCost.deleteMany({}); await revshareCosts(db, "2026-12-01", "2026-12-21");
    const bare = (await analyse(TODAY)).sites.find((s) => s.id === "good")!;
    expect(bare.costAssumed).toBe(false); expect(bare.cost).toBeCloseTo(1 * 0.8 + 9 * 0.43, 1); // loads / 20 a visit × the bid
  });

  it("the in-video deal of a site belongs to what a visit brings; an untouched database and a site without data do not break the page", async () => {
    await applyCostImport(db, spend(5.3), "tt.csv");
    await importBids(db, { sourceSlug: "tubetraffic", validFrom: "2026-12-01", text: BIDS });
    const adv = await db.advertiser.create({ data: { name: "Acme" } });
    const deal = await db.deal.create({ data: { title: "In-video", advertiserId: adv.id, format: "INVIDEO", price: "1", startsAt: DAYS[0], places: { create: [{ siteId: "good", placementSlug: "invideo" }] }, sites: { create: [{ siteId: "good" }] } } });
    await db.factFixDeal.createMany({ data: DAYS.slice(-7).map((date) => ({ date, dealId: deal.id, siteId: "good", countryCode: "ZZ", revenue: "2", revenueState: "FORECAST" as const })) });
    await db.site.create({ data: { id: "empty", domain: "empty.test", title: "e" } });
    const a = await analyse(TODAY), good = a.sites.find((s) => s.id === "good")!;
    expect(good.deals).toBeCloseTo(2, 4); expect(good.bids.find((b) => b.level === "LQ")!.value).toBeCloseTo(0.6, 2); // $0.40 + $2 over 10 000 visits
    expect(good.findings.some((f) => f.kind === "bid")).toBe(false);
    expect(a.sites.some((s) => s.id === "empty")).toBe(false);
    await resetDb();
    expect(await analyse(TODAY)).toMatchObject({ sites: [], findings: [], total: { gain: 0 }, noBids: true });
  });

  it("a finding on the board is known by its title until the card is done; MCP gives the same numbers", async () => {
    const f = (await analyse(TODAY)).findings[0];
    const id = await createTask(db, { title: taskTitle(f), siteId: f.siteId, format: f.format, impact: "REVENUE", impactMonth: (f.gain * 30).toFixed(2) });
    expect((await openTaskTitles()).has(taskTitle(f))).toBe(true);
    await db.task.update({ where: { id }, data: { status: "DONE" } });
    expect((await openTaskTitles()).has(taskTitle(f))).toBe(false);
    const m = await getAnalysis({ site: "dark.test" });
    expect(m.sites.map((s) => s.site)).toEqual(["dark.test"]); expect(m.findings.every((x) => x.site === "dark.test")).toBe(true); expect(m.findings.length).toBe(2);
    expect((await getAnalysis({ bundle: "jav" })).sites).toHaveLength(3);
  });

  it("the bids file: an unknown source, a bad date and a file with no known site are refused", async () => {
    const ok = { sourceSlug: "tubetraffic", validFrom: "2026-12-01", text: BIDS };
    await expect(importBids(db, { ...ok, sourceSlug: "nope" })).rejects.toMatchObject({ field: "sourceSlug" });
    await expect(importBids(db, { ...ok, validFrom: "вчера" })).rejects.toMatchObject({ field: "validFrom" });
    await expect(importBids(db, { ...ok, text: "domain;hq;mq;lq\nx.test;1;1;1" })).rejects.toBeInstanceOf(RuleError);
    expect(await db.bidRate.count()).toBe(0);
  });
});
