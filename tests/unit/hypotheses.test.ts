import { describe, expect, it } from "vitest";
import { evidenceLine } from "@/server/domain/hypotheses";

// The rules left with ADR 0033; the evidence of proposals taken into work before that still reads.
describe("evidence line", () => {
  it("reads the stored numbers of a rule into one line; nothing for unknown rules or broken evidence", () => {
    expect(evidenceLine("site_below_bundle", { days: 7, revPer1k: 0.5, bundleMedian: 1.2, leader: "top.test", leaderRevPer1k: 2, pageLoads: 100_000, sites: 4 }))
      .toBe("у вас $0.5000 · медиана бандла $1.2000 · лидер top.test $2.0000 · 4 сайта за 7 дн.");
    expect(evidenceLine("geo_below_network", { days: 7, revPer1k: 0.5, networkMedian: 1, pageLoads: 1, sites: 21 })).toBe("у вас $0.5000 · медиана сети $1.0000 · 21 сайт за 7 дн.");
    expect(evidenceLine("margin_drop", { days: 7, margin: 10, prevMargin: 20, drops: [{ kind: "гео", name: "JP", delta: -6 }, { kind: "сетка", name: "Net", delta: -2 }] }))
      .toBe("маржа $10.00 против $20.00 неделей раньше · просели: гео JP $-6.00, сетка Net $-2.00");
    expect(evidenceLine("margin_drop", { days: 7, margin: 10, prevMargin: 20, drops: [] })).toBe("маржа $10.00 против $20.00 неделей раньше");
    expect(evidenceLine("free_places", { days: 7, free: 3, places: 21, rank: 2, placeMedian: 10 })).toBe("3 из 21 мест свободны · сайт №2 по выручке · занятое место в медиане $10.00 за 7 дн.");
    expect(evidenceLine("invisible_zone", { days: 7, viewRate: 0.09, imps: 60_000, revenue: 1.2 })).toContain("view rate 9.0%");
    expect(evidenceLine("invisible_zone", { days: 7 })).toBeNull();
    expect(evidenceLine("loss_geo", { why: "x" })).toBeNull(); // alerts carry their numbers in the text
    expect(evidenceLine("site_loss", null)).toBeNull();
    expect(evidenceLine("site_loss", "garbage")).toBeNull();
  });
});
