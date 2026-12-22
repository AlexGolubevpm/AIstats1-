import { beforeEach, describe, expect, it } from "vitest";
import { buildNetwork, D1, D2 } from "@tests/factories/network";
import { hypothesesList, hypothesisCounts, siteHypotheses } from "@/server/queries/hypotheses";
import { createHypothesis, measureMetric, retireSystemProposals, setHypothesisStatus, setOwnStatus, updateHypothesis } from "@/server/services/hypotheses";
import { RuleError } from "@/server/domain/errors";
import { resetDb, testDb } from "./helpers";

const db = testDb();
let net: Awaited<ReturnType<typeof buildNetwork>>;
const TODAY = "2026-09-22";

beforeEach(async () => { await resetDb(); net = await buildNetwork(db); });

describe("the end of system proposals (ADR 0033)", () => {
  it("open proposals of the old rules and alerts leave the list; what is in work, finished or ours stays; the second run changes nothing", async () => {
    const mk = (source: "AUTO" | "ALERT" | "MANUAL", status: "PROPOSED" | "ACCEPTED" | "DONE" | "TESTING", objectKey: string) =>
      db.hypothesis.create({ data: { source, status, ruleKey: source === "MANUAL" ? null : "site_loss", objectKey: source === "MANUAL" ? null : objectKey, scope: "site", siteId: "s1", title: objectKey, hypothesis: "если так, то этак" } });
    const [auto, alert, work, done, own] = [await mk("AUTO", "PROPOSED", "a"), await mk("ALERT", "PROPOSED", "b"), await mk("AUTO", "ACCEPTED", "c"), await mk("AUTO", "DONE", "d"), await mk("MANUAL", "TESTING", "e")];
    expect(await retireSystemProposals(db)).toBe(2);
    const status = async (id: string) => (await db.hypothesis.findUniqueOrThrow({ where: { id } })).status;
    expect(await Promise.all([auto, alert, work, done, own].map((h) => status(h.id)))).toEqual(["EXPIRED", "EXPIRED", "ACCEPTED", "DONE", "TESTING"]);
    expect(await retireSystemProposals(db)).toBe(0);
    expect((await hypothesesList({ tab: "accepted" })).map((h) => h.id)).toEqual([work.id]);
    expect((await hypothesesList({ tab: "done" })).map((h) => h.id)).toEqual([done.id]);
  });
});

describe("own hypotheses and statuses", () => {
  it("needs a bundle or a site and a real sentence; the site must belong to the chosen bundle", async () => {
    await expect(createHypothesis(db, { title: "x", hypothesis: "если поднять флор, то вырастет" })).rejects.toBeInstanceOf(RuleError);
    await expect(createHypothesis(db, { title: "x", hypothesis: "коротко", siteId: "s1" })).rejects.toMatchObject({ field: "hypothesis" });
    await expect(createHypothesis(db, { title: "x", hypothesis: "если поднять флор, то вырастет", siteId: "s3", bundleId: net.jav.id })).rejects.toMatchObject({ field: "bundleId" }); // s3 is not in JAV
    const id = await createHypothesis(db, { title: "Флор баннеров", hypothesis: "Если поднять флор баннеров до $1, то rev/1k вырастет", siteId: "s1", bundleId: net.jav.id, format: "BANNER", countryCode: "jp", impactMonth: "120", metric: "rev_per_1k" });
    const h = await db.hypothesis.findUniqueOrThrow({ where: { id } });
    expect(h).toMatchObject({ source: "MANUAL", status: "TESTING", scope: "format", format: "BANNER", countryCode: "JP", link: "/sites/one.test", metric: "rev_per_1k" });
    expect(h.acceptedAt).not.toBeNull(); // ours from the start: the baseline window ends the day before it was added
    await expect(createHypothesis(db, { title: "x", hypothesis: "если поднять флор, то вырастет", siteId: "s1", countryCode: "Japan" })).rejects.toMatchObject({ field: "countryCode" });
    expect(Number(h.impactMonth)).toBe(120);
    expect(await db.auditLog.count({ where: { entity: "Hypothesis", entityId: id } })).toBe(1);
  });

  it("accepting freezes the baseline over the 14 days before; finishing measures the result; transitions are checked", async () => {
    // Site s1 earns $1 per 1000 loads on the factory's two days (09-20, 09-21). A system proposal on s1, measured by rev/1k.
    const id = (await db.hypothesis.create({ data: { source: "AUTO", status: "PROPOSED", ruleKey: "test_rule", objectKey: "site:s1", scope: "site", siteId: "s1", title: "Флор", hypothesis: "Если поднять флор, то rev/1k вырастет", metric: "rev_per_1k" } })).id;
    await expect(setHypothesisStatus(db, id, "DONE", null, TODAY)).rejects.toBeInstanceOf(RuleError); // not accepted yet
    // Two days of data are under the 7-day minimum: the baseline stays empty, the acceptance still happens.
    await setHypothesisStatus(db, id, "ACCEPTED", null, TODAY);
    let h = await db.hypothesis.findUniqueOrThrow({ where: { id } });
    expect(h.status).toBe("ACCEPTED"); expect(h.acceptedAt).not.toBeNull(); expect(h.baseline).toBeNull();
    // Fill 14 days of history at $1/1k, accept again from scratch, improve to $2/1k and finish.
    await setHypothesisStatus(db, id, "REJECTED", null, TODAY);
    await setHypothesisStatus(db, id, "PROPOSED", null, TODAY);
    for (let i = 2; i <= 15; i++) await db.factRevenueGeo.create({ data: { date: new Date(`2026-09-${String(22 - i).padStart(2, "0")}T00:00:00Z`), siteId: "s1", networkId: net.net.id, countryCode: "US", device: "DESKTOP", pageLoads: 10_000, revenueReported: "10" } }).catch(() => null);
    await setHypothesisStatus(db, id, "ACCEPTED", null, TODAY);
    h = await db.hypothesis.findUniqueOrThrow({ where: { id } });
    expect(Number(h.baseline)).toBeGreaterThan(1); expect(Number(h.baseline)).toBeLessThan(1.1); // $1/1k plus the factory's two richer days
    const later = "2026-10-10";
    for (let day = 1; day <= 9; day++) await db.factRevenueGeo.create({ data: { date: new Date(`2026-10-0${day}T00:00:00Z`), siteId: "s1", networkId: net.net.id, countryCode: "US", device: "DESKTOP", pageLoads: 10_000, revenueReported: "20" } });
    await db.hypothesis.update({ where: { id }, data: { acceptedAt: new Date("2026-09-25T00:00:00Z") } });
    await setHypothesisStatus(db, id, "DONE", "подняли флор", later);
    h = await db.hypothesis.findUniqueOrThrow({ where: { id } });
    expect(h.status).toBe("DONE"); expect(h.resultNote).toBe("подняли флор");
    expect(Number(h.result)).toBeCloseTo(2, 3);
    expect(await db.auditLog.count({ where: { entity: "Hypothesis", entityId: id, field: "status" } })).toBe(5);
  });

  it("own hypotheses: Тест → В работе → Готово in any order; «Готово» measures the result from the start day, leaving it clears it; system statuses do not apply", async () => {
    for (let i = 2; i <= 15; i++) await db.factRevenueGeo.create({ data: { date: new Date(`2026-09-${String(22 - i).padStart(2, "0")}T00:00:00Z`), siteId: "s1", networkId: net.net.id, countryCode: "US", device: "DESKTOP", pageLoads: 10_000, revenueReported: "10" } }).catch(() => null);
    const id = await createHypothesis(db, { title: "Флор", hypothesis: "Если поднять флор, то rev/1k вырастет", siteId: "s1", metric: "rev_per_1k" }, TODAY);
    let h = await db.hypothesis.findUniqueOrThrow({ where: { id } });
    expect(h.status).toBe("TESTING"); expect(Number(h.baseline)).toBeGreaterThan(1); expect(Number(h.baseline)).toBeLessThan(1.1);
    await expect(setHypothesisStatus(db, id, "ACCEPTED", null, TODAY)).rejects.toBeInstanceOf(RuleError);
    await setOwnStatus(db, id, "ACCEPTED", TODAY);
    expect((await db.hypothesis.findUniqueOrThrow({ where: { id } })).status).toBe("ACCEPTED");
    const later = "2026-10-10";
    for (let day = 1; day <= 9; day++) await db.factRevenueGeo.create({ data: { date: new Date(`2026-10-0${day}T00:00:00Z`), siteId: "s1", networkId: net.net.id, countryCode: "US", device: "DESKTOP", pageLoads: 10_000, revenueReported: "20" } });
    await db.hypothesis.update({ where: { id }, data: { acceptedAt: new Date("2026-09-25T00:00:00Z") } });
    await setOwnStatus(db, id, "DONE", later);
    h = await db.hypothesis.findUniqueOrThrow({ where: { id } });
    expect(h.status).toBe("DONE"); expect(Number(h.result)).toBeCloseTo(2, 3); expect(h.closedAt).not.toBeNull();
    await setOwnStatus(db, id, "TESTING", later); // back to test: the result goes, the baseline and start stay
    h = await db.hypothesis.findUniqueOrThrow({ where: { id } });
    expect(h).toMatchObject({ status: "TESTING", result: null, closedAt: null }); expect(h.baseline).not.toBeNull();
    await setOwnStatus(db, id, "REJECTED", later);
    expect((await db.hypothesis.findUniqueOrThrow({ where: { id } })).status).toBe("REJECTED");
    expect((await db.auditLog.findMany({ where: { entity: "Hypothesis", entityId: id, field: "status" }, orderBy: { at: "asc" } })).map((a) => a.after))
      .toEqual(["TESTING", "ACCEPTED", "DONE", "TESTING", "REJECTED"]);
    const auto = (await db.hypothesis.create({ data: { source: "AUTO", status: "PROPOSED", ruleKey: "r", objectKey: "o", scope: "site", siteId: "s1", title: "t", hypothesis: "если так, то этак" } })).id;
    await expect(setOwnStatus(db, auto, "TESTING", TODAY)).rejects.toBeInstanceOf(RuleError);
  });

  it("editing: own ones change every field with an audit line per field and a re-measured baseline on a new object; system ones keep their text and take a note", async () => {
    const id = await createHypothesis(db, { title: "Флор", hypothesis: "Если поднять флор, то rev/1k вырастет", siteId: "s1", metric: "rev_per_1k", impactMonth: "50" }, TODAY);
    await updateHypothesis(db, id, { title: "Флор баннеров", hypothesis: "Если поднять флор, то rev/1k вырастет", siteId: "s2", metric: "rev_per_1k", impactMonth: "50", note: "начали с японского гео" }, TODAY);
    const h = await db.hypothesis.findUniqueOrThrow({ where: { id } });
    expect(h).toMatchObject({ title: "Флор баннеров", siteId: "s2", link: "/sites/two.test", resultNote: "начали с японского гео", status: "TESTING" });
    const fields = (await db.auditLog.findMany({ where: { entity: "Hypothesis", entityId: id, reason: "правка" } })).map((a) => a.field).sort();
    expect(fields).toEqual(["resultNote", "siteId", "title"]); // impact 50 → "50" is no change
    await updateHypothesis(db, id, { title: "Флор баннеров", hypothesis: "Если поднять флор, то rev/1k вырастет", siteId: "s2", metric: "rev_per_1k", impactMonth: "50", note: "начали с японского гео" }, TODAY);
    expect(await db.auditLog.count({ where: { entity: "Hypothesis", entityId: id, reason: "правка" } })).toBe(3); // nothing changed, nothing written
    await expect(updateHypothesis(db, id, { title: "", hypothesis: "Если поднять флор, то rev/1k вырастет", siteId: "s2" })).rejects.toMatchObject({ field: "title" });

    const auto = (await db.hypothesis.create({ data: { source: "AUTO", status: "PROPOSED", ruleKey: "r", objectKey: "o", scope: "site", siteId: "s1", title: "Системная", hypothesis: "если так, то этак" } })).id;
    await updateHypothesis(db, auto, { title: "Переименовал", hypothesis: "другой текст гипотезы", siteId: "s2", note: "смотрим после релиза" });
    expect(await db.hypothesis.findUniqueOrThrow({ where: { id: auto } })).toMatchObject({ title: "Системная", siteId: "s1", resultNote: "смотрим после релиза" });
  });

  it("measureMetric reads the right slice: zone view rate, network rev/1k, format revenue, source cost per 1k, bundle cost share", async () => {
    const base = { id: "x", metric: null, siteId: null, bundleId: null, countryCode: null, zoneId: null, networkId: null, format: null, sourceSlug: null, dealId: null };
    expect(await measureMetric(db, { ...base, metric: "view_rate", zoneId: net.zone.id }, "2026-09-20", "2026-09-21")).toEqual({ value: 0.1, days: 1 });
    expect((await measureMetric(db, { ...base, metric: "rev_per_1k", siteId: "s1", networkId: net.net.id }, "2026-09-20", "2026-09-21")).value).toBeCloseTo(1, 3);
    expect(await measureMetric(db, { ...base, metric: "revenue", siteId: "s1", format: "BANNER" }, "2026-09-20", "2026-09-21")).toEqual({ value: 1.2, days: 1 });
    // The factory already bills tubecrown $34 on s1 over the two days (JP $12 + US $5, twice); one more cell makes $40 over 10 000 loads.
    await db.factCost.create({ data: { date: D1, siteId: "s1", countryCode: "DE", sourceSlug: "tubecrown", rateModel: "CPM", rate: "1", cost: "6" } });
    await db.factTrafficSource.create({ data: { date: D1, siteId: "s1", sourceSlug: "tubecrown", pageLoads: 10_000, revenueReported: "6" } });
    expect((await measureMetric(db, { ...base, metric: "cost_per_1k", siteId: "s1", sourceSlug: "tubecrown" }, "2026-09-20", "2026-09-21")).value).toBeCloseTo(4, 3);
    const share = await measureMetric(db, { ...base, metric: "cost_share", bundleId: net.jav.id }, "2026-09-20", "2026-09-21");
    expect(share.days).toBe(2); expect(share.value).toBeGreaterThan(0);
    expect(await measureMetric(db, { ...base, metric: "margin", countryCode: "JP" }, "2026-09-20", "2026-09-21")).toEqual({ value: null, days: 0 }); // no object
  });

  it("the page list filters by tab, scope, bundle and site; counts follow; the site page shows what is open", async () => {
    const own = await createHypothesis(db, { title: "Своя", hypothesis: "Если сделать X, то будет Y", bundleId: net.hentai.id, impactMonth: "9999" });
    const s1 = await createHypothesis(db, { title: "Баннеры", hypothesis: "Если сделать X, то будет Y", siteId: "s1", format: "BANNER" });
    expect((await hypothesesList({ tab: "test" })).map((h) => h.id).sort()).toEqual([own, s1].sort());
    expect((await hypothesesList({ tab: "mine", scope: "format" })).map((h) => h.id)).toEqual([s1]);
    expect((await hypothesesList({ tab: "mine", bundleSiteIds: ["s2", "s3"], bundleId: net.hentai.id })).map((h) => h.id)).toEqual([own]);
    expect((await hypothesesList({ tab: "mine", siteId: "s1" })).map((h) => h.id)).toEqual([s1]);
    const counts = await hypothesisCounts({});
    expect(counts.tabs).toMatchObject({ test: 2, mine: 2, work: 0, accepted: 0, done: 0 });
    expect((await siteHypotheses("s1", 2)).map((h) => h.id)).toEqual([s1]);
    await setOwnStatus(db, s1, "REJECTED");
    expect(await siteHypotheses("s1")).toEqual([]);
  });
});
