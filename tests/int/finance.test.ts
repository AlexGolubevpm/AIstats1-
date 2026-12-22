import Decimal from "decimal.js";
import { beforeEach, describe, expect, it } from "vitest";
import { buildNetwork } from "@tests/factories/network";
import { applyPayout, payoutDiff, reapplyPayouts, recordAsgPayout } from "@/server/services/finance";
import { writeGeo } from "@/server/ingest/adspyglass/ingest";
import { checkDealCopy, closeRenewedDeals, linkDealCopy, saveDeal, deleteDeal, setDealStatus } from "@/server/services/deals";
import { resetDb, testDb } from "./helpers";

const db = testDb();
beforeEach(async () => { await resetDb(); await buildNetwork(db); });

describe("AdSpyglass payouts", () => {
  it("spreads the received sum pro rata and sums exactly", async () => {
    // Factory: 12 cells × $10 + own_deals $2 = $122 reported in September.
    const r = await recordAsgPayout(db, { month: "2026-09", amountReceived: "100.01", receivedAt: "2026-10-05" });
    expect(r.reported).toBe("122");
    const rows = await db.factRevenueGeo.findMany();
    const sum = rows.reduce((a, x) => a.add(x.revenueConfirmed?.toString() ?? 0), new Decimal(0));
    expect(sum.toString()).toBe("100.01");
    expect(rows.every((x) => x.revenueConfirmed != null)).toBe(true);
    const [v] = await db.$queryRaw<{ c: number }[]>`SELECT SUM(revenue_confirmed)::float8 c FROM v_site_geo_daily`;
    expect(v.c).toBeCloseTo(100.01 + 3, 4); // + confirmed direct deal day
    expect((await db.asgPayout.findFirstOrThrow()).amountReported.toString()).toBe("122");
  });

  it("rejects empty months and bad amounts", async () => {
    await expect(recordAsgPayout(db, { month: "2025-01", amountReceived: "1", receivedAt: "2025-02-01" })).rejects.toMatchObject({ field: "month" });
    await expect(recordAsgPayout(db, { month: "2026-09", amountReceived: "abc", receivedAt: "2026-10-01" })).rejects.toMatchObject({ field: "amountReceived" });
  });

  it("diff", () => {
    expect(payoutDiff("100", "97")).toBeCloseTo(-0.03);
    expect(payoutDiff("0", "1")).toBeNull();
  });
});

describe("deal terms", () => {
  const base = { title: "Header banner", advertiser: "  NewAdv ", format: "BANNER", paymentBasis: "PER_1000_LOADS" as const, price: "0.8",
    siteIds: ["s1"], geoScope: [], geoExclude: false, startsAt: "2026-09-01", endsAt: null, billingPeriod: "MONTH" as const, paymentTermsDays: 30,
    counterSource: "ASG_ZONE" as const, billedVia: "DIRECT" as const };

  it("creates the advertiser, logs changes and protects entered periods", async () => {
    const id = await saveDeal(db, base);
    const deal = await db.deal.findUniqueOrThrow({ where: { id }, include: { advertiser: true, sites: true } });
    expect([deal.advertiser.name, deal.sites.length, deal.status]).toEqual(["NewAdv", 1, "ACTIVE"]);
    await saveDeal(db, { ...base, price: "0.9" }, id);
    expect(await db.auditLog.count({ where: { entity: "Deal", entityId: id, field: "price" } })).toBe(1);
    await db.dealPeriod.create({ data: { dealId: id, from: new Date("2026-09-01"), to: new Date("2026-09-30"), status: "INVOICED", amountInvoiced: "5" } });
    await expect(saveDeal(db, { ...base, price: "1" }, id)).rejects.toMatchObject({ field: "reason" });
    await saveDeal(db, { ...base, price: "1" }, id, "новый прайс с октября");
    await expect(deleteDeal(db, id)).rejects.toMatchObject({ code: "delete" });
    await setDealStatus(db, id, "ENDED", "2026-09-30");
    expect((await db.deal.findUniqueOrThrow({ where: { id } })).endsAt?.toISOString().slice(0, 10)).toBe("2026-09-30");
  });

  it("validates input", async () => {
    await expect(saveDeal(db, { ...base, price: "0" })).rejects.toMatchObject({ field: "price" });
    await expect(saveDeal(db, { ...base, siteIds: [] })).rejects.toMatchObject({ field: "siteIds" });
    await expect(saveDeal(db, { ...base, endsAt: "2026-08-01" })).rejects.toMatchObject({ field: "endsAt" });
    await expect(saveDeal(db, { ...base, geoScope: ["JPN"] })).rejects.toMatchObject({ field: "geoScope" });
    await expect(saveDeal(db, { ...base, siteIds: ["ghost"] })).rejects.toMatchObject({ field: "siteIds" });
  });
});

describe("month report", () => {
  it("lists site × source × status with costs negative", async () => {
    const { monthReport } = await import("@/server/queries/month-report");
    const csv = (await monthReport("2026-09")).split("\n");
    expect(csv[0]).toBe("month,site,source,status,amount_usd");
    expect(csv).toContain("2026-09,one.test,adspyglass,forecast,42.0000");
    expect(csv).toContain("2026-09,three.test,deal:Acme Ads / Sponsor banner,confirmed,3.0000");
    expect(csv.some((l) => l.startsWith("2026-09,one.test,cost:tubecrown,rate,-34"))).toBe(true);
    expect(csv.some((l) => l.includes("Own popunder"))).toBe(false); // via ASG: already in adspyglass
  });
});

describe("payouts survive a re-ingest", () => {
  it("rewriting a day's geo rows keeps the month confirmed: the payout is re-applied over the new rows", async () => {
    await recordAsgPayout(db, { month: "2026-09", amountReceived: "122", receivedAt: "2026-10-05" });
    const net = await db.network.findUniqueOrThrow({ where: { slug: "adpulsar" } });
    // The nightly job replaces s1's rows for 2026-09-20 with a new country cut (revenue 12 + 10 instead of 10 + 10 + 2 own).
    await writeGeo(db, "2026-09-20", "s1", [
      { countryCode: "JP", m: { pageLoads: 10_000, impsOwn: 8_000, impsNetwork: 7_600, clicks: 0, revenue: 12, predicted: 0 } },
      { countryCode: "US", m: { pageLoads: 10_000, impsOwn: 8_000, impsNetwork: 7_600, clicks: 0, revenue: 10, predicted: 0 } }], "country", net.id);
    expect((await db.factRevenueGeo.findMany({ where: { siteId: "s1", date: new Date("2026-09-20T00:00:00Z") } })).every((r) => r.revenueConfirmed == null)).toBe(true);
    expect(await reapplyPayouts(db, ["2026-09-20"])).toBe(1);
    const [v] = await db.$queryRaw<{ c: number }[]>`SELECT SUM("revenueConfirmed")::float8 c FROM "FactRevenueGeo"`;
    expect(v.c).toBeCloseTo(122, 4);
    expect(await applyPayout(db, "2026-08")).toBe(false); // no payout for August
  });
});

describe("copy of a deal on a new term", () => {
  const base = { title: "Header flat", advertiser: "CopyAdv", format: "BANNER", paymentBasis: "FLAT_PERIOD" as const, price: "300",
    siteIds: ["s1"], geoScope: [], geoExclude: false, startsAt: "2026-09-01", endsAt: "2026-09-30" as string | null, billingPeriod: "MONTH" as const, paymentTermsDays: 30,
    counterSource: "ASG_ZONE" as const, billedVia: "DIRECT" as const };

  it("a source with an end stays as it is; both histories link the two", async () => {
    const src = await saveDeal(db, base);
    await checkDealCopy(db, src, "2026-10-01", true);
    const copy = await saveDeal(db, { ...base, startsAt: "2026-10-01", endsAt: "2026-10-31" });
    expect(await linkDealCopy(db, src, copy, true, "2026-11-03")).toEqual({ endedAt: null });
    expect((await db.deal.findUniqueOrThrow({ where: { id: src } })).endsAt?.toISOString().slice(0, 10)).toBe("2026-09-30");
    const c = await db.deal.findUniqueOrThrow({ where: { id: copy }, include: { sites: true } });
    expect([c.title, c.price.toString(), c.paymentBasis, c.sites.map((s) => s.siteId)]).toEqual(["Header flat", "300", "FLAT_PERIOD", ["s1"]]);
    expect((await db.auditLog.findFirstOrThrow({ where: { entityId: copy, field: "copiedFrom" } })).reason).toBe(src);
    expect((await db.auditLog.findFirstOrThrow({ where: { entityId: src, field: "copiedTo" } })).reason).toBe(copy);
  });

  it("an open-ended source ends the day before the copy when asked, its facts after that go; without the tick both run; a copy starting first is refused", async () => {
    const src = await saveDeal(db, { ...base, endsAt: null });
    await db.factFixDeal.create({ data: { date: new Date("2026-10-05T00:00:00Z"), dealId: src, siteId: "s1", countryCode: "US", pageLoads: 1, impsOwn: 1, revenue: "10", revenueState: "FORECAST" } });
    const copy = await saveDeal(db, { ...base, endsAt: null, startsAt: "2026-10-01" });
    expect(await linkDealCopy(db, src, copy, true, "2026-11-03")).toEqual({ endedAt: "2026-09-30" });
    expect((await db.deal.findUniqueOrThrow({ where: { id: src } })).endsAt?.toISOString().slice(0, 10)).toBe("2026-09-30");
    expect(await db.factFixDeal.count({ where: { dealId: src, date: { gt: new Date("2026-09-30T00:00:00Z") } } })).toBe(0);
    expect(await db.auditLog.findFirst({ where: { entityId: src, field: "endsAt", reason: "копия на новый срок" } })).not.toBeNull();

    const other = await saveDeal(db, { ...base, title: "Other", endsAt: null });
    const kept = await saveDeal(db, { ...base, title: "Other", endsAt: null, startsAt: "2026-11-01" });
    await linkDealCopy(db, other, kept, false, "2026-11-03");
    expect((await db.deal.findUniqueOrThrow({ where: { id: other } })).endsAt).toBeNull();
    await expect(checkDealCopy(db, other, "2026-09-01", true)).rejects.toMatchObject({ field: "startsAt" });
    await expect(checkDealCopy(db, "nope", "2026-11-01", true)).rejects.toMatchObject({ field: "copyOf" });
  });
});

describe("closing renewed deals", () => {
  const base = { title: "Underplayer", advertiser: "Adv", format: "OTHER", paymentBasis: "FLAT_PERIOD" as const, price: "310", siteIds: ["s1"], geoScope: [], geoExclude: false,
    startsAt: "2026-08-01", endsAt: "2026-08-31" as string | null, billingPeriod: "MONTH" as const, paymentTermsDays: 30, counterSource: "ASG_ZONE" as const, billedVia: "DIRECT" as const };
  const next = { startsAt: "2026-09-01", endsAt: "2026-09-30" };
  const statusOf = async (id: string) => (await db.deal.findUniqueOrThrow({ where: { id } })).status;

  it("a deal past its end with a successor (same advertiser and title, starting later) is ended; its dates and accruals stay; the history says by what", async () => {
    const old = await saveDeal(db, base);
    const renewed = await saveDeal(db, { ...base, ...next, title: "  underplayer ", price: "200" }); // a new price and a typo in the case are still the same deal
    await db.factFixDeal.create({ data: { date: new Date("2026-08-31T00:00:00Z"), dealId: old, siteId: "s1", countryCode: "ZZ", pageLoads: 0, impsOwn: 0, revenue: "10", revenueState: "FORECAST" } }).catch(() => null);
    const sum = async () => Number((await db.factFixDeal.aggregate({ _sum: { revenue: true }, where: { dealId: old } }))._sum.revenue ?? 0);
    const before = await sum();
    expect(await closeRenewedDeals(db, "2026-08-31")).toBe(0); // its last day: still running
    expect(await closeRenewedDeals(db, "2026-09-02")).toBe(1);
    expect([await statusOf(old), await statusOf(renewed)]).toEqual(["ENDED", "ACTIVE"]);
    expect((await db.deal.findUniqueOrThrow({ where: { id: old } })).endsAt?.toISOString().slice(0, 10)).toBe("2026-08-31");
    expect(await sum()).toBe(before);
    expect(await db.auditLog.findFirst({ where: { entityId: old, field: "status", after: "ENDED" } })).toMatchObject({ before: "ACTIVE", reason: "продлён: underplayer с 2026-09-01" });
    expect(await closeRenewedDeals(db, "2026-09-03")).toBe(0);
  });

  it("is left alone: no successor, a successor that is only a draft or overlaps it, another advertiser, a paused deal", async () => {
    const alone = await saveDeal(db, base);
    const drafted = await saveDeal(db, { ...base, title: "Drafted" });
    const draft = await saveDeal(db, { ...base, ...next, title: "Drafted" });
    await db.deal.update({ where: { id: draft }, data: { status: "DRAFT" } });
    const overlapped = await saveDeal(db, { ...base, title: "Overlapped" });
    await saveDeal(db, { ...base, title: "Overlapped", startsAt: "2026-08-20", endsAt: "2026-09-30" });
    const other = await saveDeal(db, { ...base, title: "Other" });
    await saveDeal(db, { ...base, ...next, title: "Other", advertiser: "Someone else" });
    const paused = await saveDeal(db, { ...base, title: "Paused" });
    await saveDeal(db, { ...base, ...next, title: "Paused" });
    await setDealStatus(db, paused, "PAUSED");
    expect(await closeRenewedDeals(db, "2026-09-02")).toBe(0);
    expect(await Promise.all([alone, drafted, overlapped, other, paused].map(statusOf))).toEqual(["ACTIVE", "ACTIVE", "ACTIVE", "ACTIVE", "PAUSED"]);
  });

  it("the nightly derive does it before the alerts: a renewed deal no longer asks to be renewed", async () => {
    const { runJob } = await import("@/server/jobs/handlers");
    const { config } = await import("@/server/config");
    const old = await saveDeal(db, base), alone = await saveDeal(db, { ...base, title: "Not renewed" });
    await saveDeal(db, { ...base, ...next });
    expect((await runJob("derive", { db, cfg: config({}), raw: null as never, today: "2026-09-22" }, {})).status).toBe("ok");
    expect([await statusOf(old), await statusOf(alone)]).toEqual(["ENDED", "ACTIVE"]);
    const alerts = await db.alert.findMany({ where: { rule: "deal_ending", resolvedAt: null }, select: { link: true } });
    expect(alerts.map((a) => a.link)).toContain(`/deals/${alone}`);
    expect(alerts.map((a) => a.link)).not.toContain(`/deals/${old}`);
  });
});
