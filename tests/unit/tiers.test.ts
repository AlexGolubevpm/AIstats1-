import { describe, expect, it } from "vitest";
import countries from "../../prisma/data/countries.json";
import { DEFAULT_TIERS, TIERS, defaultTier, parseTierBulk, tierLabel } from "@/server/domain/tiers";
import { geoScopeLabel, inGeoScope, parseGeoInput } from "@/server/domain/deals";

describe("tiers 1–5 (ADR 0017)", () => {
  it("the default map lists real ISO codes once; the seed file follows it; XX/ZZ stay 0", () => {
    const all = TIERS.flatMap((t) => DEFAULT_TIERS[t]);
    expect(new Set(all).size).toBe(all.length);
    expect(all.every((c) => /^[A-Z]{2}$/.test(c))).toBe(true);
    const known = new Set((countries as { code: string }[]).map((c) => c.code));
    expect(all.filter((c) => !known.has(c))).toEqual(["XK"]); // Kosovo is in the map but not in the seed: harmless
    for (const c of countries as { code: string; tier: number }[]) expect(c.tier).toBe(defaultTier(c.code));
    expect([defaultTier("US"), defaultTier("IT"), defaultTier("BR"), defaultTier("IN"), defaultTier("TV"), defaultTier("ZZ")]).toEqual([1, 2, 3, 4, 5, 0]);
    expect([tierLabel(3), tierLabel(0)]).toEqual(["T3", "—"]);
  });
  it("bulk paste: «T2: IT, ES; T3 BR» → codes with tiers; stray tokens and service codes are reported", () => {
    expect(parseTierBulk("T2: IT, ES; T3 br mx")).toEqual({ tiers: { IT: 2, ES: 2, BR: 3, MX: 3 }, bad: [] });
    expect(parseTierBulk("IT T1 US").bad).toEqual(["IT"]); // a code before any tier
    expect(parseTierBulk("T9: IT").bad).toEqual(["T9", "IT"]);
    expect(parseTierBulk("T1: ZZ, USA")).toEqual({ tiers: {}, bad: ["ZZ", "USA"] });
    expect(parseTierBulk("T1: JP\nT2: JP").tiers).toEqual({ JP: 2 }); // the last wins
  });
});

describe("deal geo scope by tier", () => {
  const tierOf = (c: string) => ({ US: 1, JP: 1, IT: 2, BR: 3 } as Record<string, number>)[c];
  it("a country is in scope when listed or of a listed tier; «все, кроме» inverts; nothing listed = everything", () => {
    const d = { geoScope: ["BR"], geoExclude: false, geoTiers: [1] };
    expect(["US", "JP", "BR", "IT", "ZZ"].map((c) => inGeoScope(d, c, tierOf))).toEqual([true, true, true, false, false]);
    expect(["US", "IT"].map((c) => inGeoScope({ ...d, geoExclude: true }, c, tierOf))).toEqual([false, true]);
    expect(inGeoScope({ geoScope: [], geoExclude: false, geoTiers: [] }, "IT", tierOf)).toBe(true);
    expect(inGeoScope({ geoScope: [], geoExclude: false, geoTiers: [2] }, "IT")).toBe(false); // no tier lookup → tiers cannot match
    expect(inGeoScope({ geoScope: ["IT"], geoExclude: false }, "IT")).toBe(true); // deals from before tiers keep working
  });
  it("labels and parsing", () => {
    expect(geoScopeLabel({ geoScope: ["JP", "KR"], geoExclude: false, geoTiers: [2, 1] })).toBe("T1, T2 + JP, KR");
    expect(geoScopeLabel({ geoScope: [], geoExclude: true, geoTiers: [3] })).toBe("все, кроме T3");
    expect(geoScopeLabel({ geoScope: [], geoExclude: false })).toBe("все гео");
    expect(geoScopeLabel({ geoScope: "ABCDEFGHIJ".split("").map((x) => x + "X"), geoExclude: false }, 3)).toBe("AX, BX, CX и ещё 7");
    expect(parseGeoInput("jp, T1 kr t2 T9")).toEqual({ codes: ["JP", "KR", "T9"], tiers: [1, 2] }); // T9 is not a tier: validation rejects it as a code
  });
});
