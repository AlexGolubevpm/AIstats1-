import { describe, expect, it } from "vitest";
import * as m from "@/lib/metrics";
import {
  LIMITS, bidAdvice, bidFinding, coverage, formatCells, formatTargets, heldPrice, levelValues, median, parseBidFile, placeFindings, priceFindings, rank, sag, siteViews, zoneFindings,
  type FormatDay, type SiteRef, type ZoneDay,
} from "@/server/domain/analysis";
import { RuleError } from "@/server/domain/errors";

const id = (f: string) => f;
const day = (i: number) => new Date(Date.UTC(2026, 10, 17 + i)).toISOString().slice(0, 10); // 35 days: 17 Nov — 21 Dec
const FROM = day(28), RECENT = day(32), HELD = day(21);
const site = (n: string, bundle = "b1"): SiteRef => ({ id: n, domain: `${n}.test`, bundles: [bundle] });
/** 35 days of a format at a price given per day. */
const days = (siteId: string, format: string, imps: number, cpm: (i: number) => number, loads = imps * 10): FormatDay[] =>
  Array.from({ length: 35 }, (_, i) => ({ siteId, format, date: day(i), imps, loads, revenue: (imps / 1000) * cpm(i) }));
const auction = (base: number) => (i: number) => base * (1 + ((i * 7) % 5) / 10);
const zone = (siteId: string, name: string, format: string, loads: number, fill = 0.8, per1k = 0.005): ZoneDay => ({ siteId, zoneId: `${siteId}${name}`, name, format, loads, imps: loads * fill, revenue: (loads / 1000) * per1k });

describe("formulas", () => {
  it("money between two prices, traffic left at a new bid and what the bid changes", () => {
    expect(m.gapMoney(65_000, 0.022, 0.097)).toBeCloseTo(4.875, 3);
    expect(m.gapMoney(0, 1, 2)).toBe(0);
    expect(m.bidVolume(1, 0.9)).toBeCloseTo(0.81, 6); // 10% lower bid — about 20% fewer visits
    expect(m.bidVolume(0, 1)).toBe(1);
    // 100 000 visits earning $0.40 at a $0.50 bid lose $10; at $0.40 nothing is lost, whatever is left.
    expect(m.bidEffect(100_000, 0.4, 0.5, 0.4)).toBeCloseTo(10, 6);
    expect(m.bidEffect(100_000, 0.4, 0.5, 0.45)).toBeCloseTo(10 - 81 * 0.05, 6);
  });
  it("median", () => { expect(median([3, 1, 2])).toBe(2); expect(median([1, 2, 3, 4])).toBe(2.5); expect(median([])).toBeNull(); });
});

describe("prices of formats", () => {
  it("a held price is one paid day after day; an auction, a short run and days without volume hold none", () => {
    const run = (n: number, f: (i: number) => number, imps = 1000) => Array.from({ length: n }, (_, i) => ({ imps, revenue: (imps / 1000) * f(i) }));
    expect(heldPrice(run(14, () => 0.8))).toEqual({ price: 0.8, held: true });
    expect(heldPrice(run(14, auction(0.3)))!.held).toBe(false);
    expect(heldPrice(run(7, () => 0.8))!.held).toBe(false); // a week of standing still is not a deal yet
    expect(heldPrice(run(14, () => 0.8, 10))).toBeNull();
    expect(heldPrice(run(14, (i) => (i === 3 ? 0.2 : 0.8)))!.held).toBe(true); // one odd day does not break it
  });

  it("the slider case: the price fell on one site, was never offered on another, and a site that has it is fine", () => {
    const sites = [site("fell"), site("cheap"), site("good"), site("other", "b2")];
    const rows = [...days("fell", "SLIDER", 60_000, (i) => (i < 30 ? 0.097 : 0.022)), ...days("cheap", "SLIDER", 12_000, auction(0.02)), ...days("good", "SLIDER", 50_000, () => 0.097), ...days("other", "SLIDER", 20_000, auction(0.02))];
    const cells = formatCells(sites, rows, FROM, RECENT, HELD), targets = formatTargets(cells);
    expect(targets).toMatchObject([{ bundle: "b1", format: "SLIDER", sites: ["fell.test", "good.test"] }]);
    expect(targets[0].price).toBeCloseTo(0.097, 6);
    const f = priceFindings(cells, targets, id);
    expect(f.map((x) => x.siteId).sort()).toEqual(["cheap", "fell"]); // «other» lives in a bundle where nobody pays a fixed price
    const fell = f.find((x) => x.siteId === "fell")!;
    expect(fell.title).toBe("SLIDER подешевел"); expect(fell.why).toContain("Здесь платили $0.097"); expect(fell.gain).toBeCloseTo(60 * 0.075, 2);
    expect(f.find((x) => x.siteId === "cheap")!.title).toBe("SLIDER продаётся дёшево");
  });

  it("the popunder case: $0.80 next to $1.00 is underpaid; one small site at $1.20 is not a benchmark", () => {
    const sites = ["a", "b", "c", "d", "e"].map((x) => site(x));
    const rows = [["a", 1.0, 26_000], ["b", 1.0, 27_000], ["c", 0.8, 24_000], ["d", 0.8, 12_000], ["e", 1.2, 6_000]].flatMap(([s, p, i]) => days(s as string, "POPUNDER", i as number, () => p as number));
    const cells = formatCells(sites, rows, FROM, RECENT, HELD), targets = formatTargets(cells);
    expect(targets[0].price).toBe(1);
    expect(priceFindings(cells, targets, id).map((x) => [x.siteId, Number(x.gain.toFixed(2))])).toEqual([["c", 4.8], ["d", 2.4]]);
  });

  it("no fixed price: only a format far below the bundle's median is broken; two sites are too few to judge", () => {
    const sites = ["a", "b", "c"].map((x) => site(x));
    const rows = [...days("a", "BANNER", 100_000, auction(0.009), 120_000), ...days("b", "BANNER", 100_000, auction(0.01), 120_000), ...days("c", "BANNER", 60_000, auction(0.0009), 150_000)];
    const f = priceFindings(formatCells(sites, rows, FROM, RECENT, HELD), [], id);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ siteId: "c", unit: "per1k", title: "BANNER почти ничего не приносит" });
    expect(priceFindings(formatCells(sites.slice(1), rows, FROM, RECENT, HELD), [], id)).toEqual([]);
  });

  it("a popunder is judged by its CPM: a second popunder on thumbnails loads often and does not make the site look broken", () => {
    const sites = ["a", "b", "c"].map((x) => site(x));
    const rows = [...days("a", "POPUNDER", 13_000, auction(0.38), 22_000), ...days("b", "POPUNDER", 13_000, auction(0.38), 22_000), ...days("c", "POPUNDER", 80_000, auction(0.3), 300_000)];
    expect(priceFindings(formatCells(sites, rows, FROM, RECENT, HELD), [], id)).toEqual([]);
  });
});

describe("places", () => {
  const ok = (s: string, views = 100_000): ZoneDay[] => [zone(s, "out", "OUTSTREAM", views), ...["f1", "f2"].map((n) => zone(s, n, "BANNER", views * 0.5))];
  const sites = ["a", "b", "c", "d"].map((x) => site(x));
  const zones = [...ok("a"), ...ok("b"), ...ok("c"), zone("d", "out", "OUTSTREAM", 360_000), zone("d", "f1", "BANNER", 22_000), zone("d", "f2", "BANNER", 22_000)];

  it("video views are outstream loads; where outstream is missing — the slider's", () => {
    expect(siteViews([zone("x", "o", "OUTSTREAM", 100), zone("x", "s", "SLIDER", 200)])).toBe(100);
    expect(siteViews([zone("x", "o", "OUTSTREAM", 3), zone("x", "s", "SLIDER", 140)])).toBe(140);
    expect(siteViews([])).toBe(0);
  });

  it("a footer on 6% of the pages against 50% elsewhere: how many loads there should be and what they bring", () => {
    expect(coverage(zones).filter((c) => c.low).map((c) => `${c.siteId}|${c.format}`)).toEqual(["d|BANNER"]);
    const [f] = placeFindings(sites, zones, id);
    expect(f).toMatchObject({ kind: "place", siteId: "d", zones: ["f1", "f2"], unit: "loads" });
    expect(f.target).toBeCloseTo(360_000 * 0.5 * LIMITS.coverageTarget, 0); // 162 000 a zone
    expect(f.gain).toBeCloseTo((2 * (162_000 - 22_000) / 1000) * 0.005, 3);
  });

  it("a site with hardly any traffic is not judged", () => {
    expect(coverage([...zones, zone("e", "out", "OUTSTREAM", 500), zone("e", "f1", "BANNER", 1)]).some((c) => c.siteId === "e")).toBe(false);
  });

  it("zones next to better ones: empty by fill, cheap by price; popunders and formats already named are skipped", () => {
    const z = [zone("a", "Footer_1", "BANNER", 60_000, 0.9, 0.0087), zone("a", "Footer_2", "BANNER", 50_000, 0.08, 0.0002), zone("a", "NTV_A", "NATIVE", 210_000, 0.7, 0.0039), zone("a", "NTV_B", "NATIVE", 216_000, 0.92, 0.0104),
      zone("a", "player", "POPUNDER", 124_000, 0.55, 0.17), zone("a", "thumbs", "POPUNDER", 176_000, 0.07, 0.018)];
    const f = zoneFindings([site("a")], z, new Set(), id);
    expect(f.map((x) => [x.title, x.zones])).toEqual([["BANNER: место пустое", ["Footer_2"]], ["NATIVE: место дешевле соседнего", ["NTV_A"]]]);
    expect(f[0].gain).toBeCloseTo(50 * 0.0085, 4);
    expect(zoneFindings([site("a")], z, new Set(["a|BANNER", "a|NATIVE"]), id)).toEqual([]);
  });
});

describe("bids", () => {
  const lvl = (level: "HQ" | "MQ" | "LQ", visits: number, value: number, bid: number, since: string | null = null) => ({ level, visits, value, bid, since });

  it("a visit dearer than it earns goes down, at most 15% at once; a level that pays back stays", () => {
    const a = bidAdvice([lvl("HQ", 7_000, 0.86, 0.8), lvl("MQ", 5_000, 0.88, 0.8), lvl("LQ", 200_000, 0.43, 0.5)], "2026-12-21");
    expect(a.map((x) => [x.move, x.next])).toEqual([["keep", 0.8], ["keep", 0.8], ["lower", 0.43]]);
    expect(a[2].effect).toBeCloseTo(14, 6); // $14 a day lost at $0.50, nothing at $0.43
    const big = bidAdvice([lvl("LQ", 12_000, 0.31, 0.62)], "2026-12-21")[0];
    expect(big.next).toBe(0.53); expect(big.why).toContain("не больше чем на 15%");
    expect(bidFinding(site("a"), a)).toMatchObject({ kind: "bid", action: "Поставить LQ 0.43", now: 0.5, target: 0.43 });
    expect(bidFinding(site("a"), a.slice(0, 2))).toBeNull();
  });

  it("a site that pays back as a whole keeps a level slightly above its value and raises the ones with room", () => {
    const a = bidAdvice([lvl("HQ", 1_000, 1.4, 1.2), lvl("MQ", 1_000, 1.1, 1.2), lvl("LQ", 25_000, 1.02, 1)], "2026-12-21");
    expect(a.map((x) => x.move)).toEqual(["raise", "keep", "keep"]); expect(a[0].next).toBe(1.26);
    // the same room on a losing site is not a reason to buy more
    expect(bidAdvice([lvl("HQ", 1_000, 1.4, 1.2), lvl("LQ", 25_000, 0.5, 1)], "2026-12-21")[0].move).toBe("keep");
  });

  it("a bid changed less than three full days ago waits for data", () => {
    expect(bidAdvice([lvl("LQ", 10_000, 0.3, 0.5, "2026-12-20")], "2026-12-21")[0]).toMatchObject({ move: "wait", next: 0.5 });
    expect(bidAdvice([lvl("LQ", 10_000, 0.3, 0.5, "2026-12-19")], "2026-12-21")[0].move).toBe("lower");
    expect(bidAdvice([lvl("LQ", 0, 0.3, 0.5)], "2026-12-21")).toEqual([]); // no visits — nothing to advise
  });

  it("what a visit earns by level: the source's revenue by cabinet visits × the site's rate; without them by the site's loads", () => {
    const levels = [{ level: "HQ" as const, loads: 100, siteRevenue: 2, visits: 10 }, { level: "MQ" as const, loads: 0, siteRevenue: 0, visits: 0 }, { level: "LQ" as const, loads: 900, siteRevenue: 9, visits: 90 }];
    const v = levelValues(110, 100_000, levels); // weights 10 × 0.02 and 90 × 0.01 → 0.2 : 0.9
    expect(v.map((x) => Math.round(x.visits))).toEqual([10_000, 0, 90_000]);
    expect(v[0].value).toBeCloseTo(2, 6); expect(v[2].value).toBeCloseTo(1, 6); expect(v[1].value).toBe(0);
    expect((v[0].value * v[0].visits + v[2].value * v[2].visits) / 1000).toBeCloseTo(110, 6); // nothing lost in the split
    const site_ = levelValues(110, 100_000, levels.map((l) => ({ ...l, visits: null })), 0.2);
    expect(Math.round(site_[0].visits)).toBe(10_000); expect(site_[2].value).toBeCloseTo(1.2, 6); // + $0.20 of in-video per 1000 visits
    expect(levelValues(10, 0, levels).every((x) => x.visits === 0)).toBe(true);
    // cabinet visits on a level the site shows no loads of: nothing is known about their price — no visits, so no advice
    const blind = levelValues(110, 100_000, levels.map((l) => (l.level === "MQ" ? { ...l, visits: 5 } : l)))[1];
    expect(blind).toMatchObject({ visits: 0, value: 0 }); expect(bidAdvice([{ ...blind, bid: 0.8, since: null }], "2026-12-21")).toEqual([]);
  });

  it("the bids file: tab, semicolon or comma, decimal comma, optional visits; bad lines are named, missing columns stop it", () => {
    const r = parseBidFile("domain;hq;mq;lq;hq_visits;mq_visits;lq_visits\nWWW.One.test;0,80;0.8;0.5;7300;5000;211000\ntwo.test;1;1;x;;;\nthree.test;1;1;1;;;\n;1;1;1");
    expect(r.rows).toEqual([{ domain: "one.test", bids: [0.8, 0.8, 0.5], visits: [7300, 5000, 211000] }, { domain: "three.test", bids: [1, 1, 1], visits: null }]);
    expect(r.errors.map((e) => e.line)).toEqual([3, 5]);
    expect(parseBidFile("domain\thq\tmq\tlq\none.test\t1\t1\t1").rows).toHaveLength(1);
    expect(() => parseBidFile("site,hq\na,1")).toThrow(RuleError);
    expect(() => parseBidFile("  ")).toThrow(RuleError);
  });
});

describe("what sags and the order", () => {
  it("a format down 15% names what moved more: the price or the volume", () => {
    expect(sag({ imps: 100, revenue: 5 }, { imps: 100, revenue: 10 })).toEqual({ delta: -50, cause: "price" });
    expect(sag({ imps: 50, revenue: 5 }, { imps: 100, revenue: 10 })).toEqual({ delta: -50, cause: "traffic" });
    expect(sag({ imps: 100, revenue: 9.5 }, { imps: 100, revenue: 10 }).cause).toBeNull();
    expect(sag({ imps: 1, revenue: 1 }, { imps: 0, revenue: 0 })).toEqual({ delta: null, cause: null });
  });
  it("small change is not shown, the dearest finding goes first", () => {
    const f = (key: string, gain: number) => ({ key, gain }) as never;
    expect(rank([f("a", 1), f("b", 0.1), f("c", 5)]).map((x) => x.key)).toEqual(["c", "a"]);
  });
});
