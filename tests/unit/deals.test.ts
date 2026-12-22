import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import {
  DealRuleError, calcAmount, checkInvoiceAmount, closedPeriods, daysInMonth, distribute, effectiveAmount, flatPerDay, flatPeriodDays, inGeoScope, isFlat,
  nextTerm, termAccrual, periodsOverlap, revenueStateOf, statusAfterPayment, weightOf,
} from "@/server/domain/deals";

describe("termAccrual: what a flat deal accrues over its term (22 Dec 2026: a $1500 deal for 24–31 December)", () => {
  const f = (basis: "FLAT_DAILY" | "FLAT_PERIOD" | "CPM_OWN", price: string, billing: "MONTH" | "WEEK" | "TERM", from: string, to: string) => {
    const r = termAccrual(basis, price, billing, from, to);
    return r && [r.days, r.total.toFixed(2)];
  };
  it("a month's price over eight days is eight days of the month; the whole term is the price itself; a daily price is multiplied", () => {
    expect(f("FLAT_PERIOD", "1500", "MONTH", "2026-12-24", "2026-12-31")).toEqual([8, "387.10"]);
    expect(f("FLAT_PERIOD", "1500", "TERM", "2026-12-24", "2026-12-31")).toEqual([8, "1500.00"]);
    expect(f("FLAT_DAILY", "1500", "MONTH", "2026-12-24", "2026-12-31")).toEqual([8, "12000.00"]);
    expect(f("FLAT_PERIOD", "300", "MONTH", "2026-11-01", "2026-12-31")).toEqual([61, "600.00"]); // two whole months of different length
    expect(f("FLAT_PERIOD", "70", "WEEK", "2026-12-01", "2026-12-10")).toEqual([10, "100.00"]);
  });
  it("says nothing without an end, a price or a valid term, and for deals paid per thousand", () => {
    for (const r of [f("CPM_OWN", "1", "MONTH", "2026-12-01", "2026-12-31"), f("FLAT_PERIOD", "1500", "MONTH", "2026-12-24", ""), f("FLAT_PERIOD", "", "MONTH", "2026-12-01", "2026-12-31"),
      f("FLAT_PERIOD", "abc", "MONTH", "2026-12-01", "2026-12-31"), f("FLAT_DAILY", "5", "MONTH", "2026-12-31", "2026-12-01")]) expect(r).toBeNull();
  });
});

describe("calcAmount", () => {
  const c = { pageLoads: 2_910_004, impsOwn: 1_284_320, impsReported: 1_402_110, days: 30 };
  it("per payment basis", () => {
    expect(calcAmount("PER_1000_LOADS", "0.8", c).toString()).toBe("2328.0032");
    expect(calcAmount("CPM_OWN", "0.8", c).toString()).toBe("1027.456");
    expect(calcAmount("CPM_ADVERTISER", "0.8", c).toString()).toBe("1121.688");
    expect(calcAmount("CPM_ADVERTISER", "0.8", { ...c, impsReported: null }).toString()).toBe("1027.456");
    expect(calcAmount("FLAT_DAILY", "15", c).toString()).toBe("450");
    expect(calcAmount("FLAT_PERIOD", "300", { ...c, days: 10 }, 30).toString()).toBe("100");
  });
  it("weight follows the basis", () => {
    expect(weightOf("PER_1000_LOADS", { pageLoads: 5, impsOwn: 3 })).toBe(5);
    expect(weightOf("CPM_ADVERTISER", { pageLoads: 5, impsOwn: 3 })).toBe(3);
    expect(weightOf("FLAT_DAILY", { pageLoads: 5, impsOwn: 3 })).toBe(1);
  });
});

describe("distribute", () => {
  const cells = ["2026-09-01", "2026-09-02", "2026-09-03"].map((date) => ({ date, siteId: "s", countryCode: "JP", weight: 1 }));
  it("sums exactly to the period amount; remainder on the last day", () => {
    const out = distribute("100", cells);
    expect(out.reduce((a, c) => a.add(c.amount), new Decimal(0)).toString()).toBe("100");
    expect(out[0].amount.toString()).toBe("33.3333");
    expect(out[2].amount.toString()).toBe("33.3334");
  });
  it("proportional to weights", () => {
    const out = distribute("10", [{ ...cells[0], weight: 3 }, { ...cells[1], weight: 1 }]);
    expect(out.map((c) => c.amount.toString())).toEqual(["7.5", "2.5"]);
  });
  it("even split when all weights are zero; empty input", () => {
    expect(distribute("9", cells.map((c) => ({ ...c, weight: 0 }))).map((c) => c.amount.toString())).toEqual(["3", "3", "3"]);
    expect(distribute("9", [])).toEqual([]);
  });
});

describe("geo scope", () => {
  it("list, all, all-except", () => {
    expect(inGeoScope({ geoScope: [], geoExclude: false }, "JP")).toBe(true);
    expect(inGeoScope({ geoScope: ["JP"], geoExclude: false }, "US")).toBe(false);
    expect(inGeoScope({ geoScope: ["JP"], geoExclude: true }, "US")).toBe(true);
    expect(inGeoScope({ geoScope: ["JP"], geoExclude: true }, "JP")).toBe(false);
  });
});

describe("closedPeriods", () => {
  it("monthly periods up to yesterday", () => {
    expect(closedPeriods({ startsAt: "2026-07-15", endsAt: null, billingPeriod: "MONTH" }, "2026-09-23"))
      .toEqual([{ from: "2026-07-15", to: "2026-07-31" }, { from: "2026-08-01", to: "2026-08-31" }]);
  });
  it("weekly periods end on Sunday; ended deals cut at endsAt", () => {
    expect(closedPeriods({ startsAt: "2026-09-02", endsAt: "2026-09-10", billingPeriod: "WEEK" }, "2026-09-23"))
      .toEqual([{ from: "2026-09-02", to: "2026-09-06" }, { from: "2026-09-07", to: "2026-09-10" }]);
  });
  it("term billing closes only after the deal ends", () => {
    expect(closedPeriods({ startsAt: "2026-09-01", endsAt: null, billingPeriod: "TERM" }, "2026-09-23")).toEqual([]);
    expect(closedPeriods({ startsAt: "2026-09-01", endsAt: "2026-09-20", billingPeriod: "TERM" }, "2026-09-23"))
      .toEqual([{ from: "2026-09-01", to: "2026-09-20" }]);
  });
  it("overlap", () => {
    expect(periodsOverlap({ from: "2026-09-01", to: "2026-09-30" }, { from: "2026-09-30", to: "2026-10-31" })).toBe(true);
    expect(periodsOverlap({ from: "2026-09-01", to: "2026-09-29" }, { from: "2026-09-30", to: "2026-10-31" })).toBe(false);
  });
});

describe("statuses", () => {
  it("revenue state and effective amount", () => {
    expect(revenueStateOf("OPEN")).toBe("FORECAST");
    expect(revenueStateOf("INVOICED")).toBe("INVOICED");
    expect(revenueStateOf("PARTIAL")).toBe("INVOICED"); // partly paid is still an open invoice for the full sum (ADR 0011)
    expect(revenueStateOf("PAID")).toBe("CONFIRMED");
    expect(effectiveAmount({ status: "PARTIAL", amountInvoiced: "100", amountPaid: "80", amountCalculated: "90" }).toString()).toBe("100");
    expect(effectiveAmount({ status: "PAID", amountInvoiced: "100", amountPaid: "80", amountCalculated: "90" }).toString()).toBe("80");
    expect(effectiveAmount({ status: "INVOICED", amountInvoiced: "100", amountPaid: null, amountCalculated: "90" }).toString()).toBe("100");
    expect(effectiveAmount({ status: "OPEN", amountInvoiced: null, amountPaid: null, amountCalculated: "90" }).toString()).toBe("90");
  });
  it("payment rules", () => {
    expect(statusAfterPayment("100", "100", undefined)).toBe("PAID");
    expect(statusAfterPayment("100", "120", undefined)).toBe("PAID");
    expect(statusAfterPayment("100", "60", "open")).toBe("PARTIAL");
    expect(statusAfterPayment("100", "60", "write_off", "скидка за простой")).toBe("WRITTEN_OFF");
    expect(() => statusAfterPayment("100", "60", undefined)).toThrow(DealRuleError);
    expect(() => statusAfterPayment("100", "60", "write_off", " ")).toThrow(/причину/);
  });
  it("invoice override needs a reason", () => {
    expect(() => checkInvoiceAmount("100", "100.005")).not.toThrow();
    expect(() => checkInvoiceAmount("100", "110")).toThrow(/причину/);
    expect(() => checkInvoiceAmount("100", "110", "доп. размещение")).not.toThrow();
  });
});

describe("deal form validation", async () => {
  const { validateDeal, parseGeoList } = await import("@/server/domain/deals");
  const { parseDecimal } = await import("@/server/domain/errors");
  const base = { title: " T ", advertiser: " A ", paymentBasis: "PER_1000_LOADS" as const, price: "0.80", siteIds: ["s"], geoScope: [],
    geoExclude: false, startsAt: "2026-09-01", endsAt: null, billingPeriod: "MONTH" as const, paymentTermsDays: 30, counterSource: "ASG_ZONE" as const, billedVia: "DIRECT" as const };
  it("trims and normalises", () => expect(validateDeal(base)).toMatchObject({ title: "T", advertiser: "A", price: "0.8" }));
  it("price precision depends on the model", () => {
    expect(() => validateDeal({ ...base, price: "0.123456" })).toThrow(/5/);
    expect(() => validateDeal({ ...base, paymentBasis: "FLAT_DAILY", price: "10.555" })).toThrow(/2/);
    expect(() => validateDeal({ ...base, price: "abc" })).toThrow(/больше нуля/);
  });
  it("places must sit on the deal's sites and are de-duplicated", () => {
    expect(() => validateDeal({ ...base, places: [{ siteId: "x", placementSlug: "tablink_1" }] })).toThrow(/нет в диле/);
    const p = { siteId: "s", placementSlug: "tablink_1" };
    expect(validateDeal({ ...base, places: [p, { ...p }] }).places).toEqual([p]);
    expect(validateDeal(base).places).toEqual([]);
  });
  it("flat for the whole term needs an end date", () =>
    expect(() => validateDeal({ ...base, paymentBasis: "FLAT_PERIOD", billingPeriod: "TERM" })).toThrow(/конца/));
  it("terms and geo", () => {
    expect(() => validateDeal({ ...base, paymentTermsDays: 400 })).toThrow(/180/);
    expect(parseGeoList("jp, US;kr  jp")).toEqual(["JP", "US", "KR"]);
  });
  it("parseDecimal never throws", () => {
    expect(parseDecimal("abc").isNaN()).toBe(true);
    expect(parseDecimal("").isNaN()).toBe(true);
    expect(parseDecimal("1.5").toString()).toBe("1.5");
  });
});

describe("flat deals", () => {
  it("a month is the calendar month of the day (30 days without a date), a week 7, a term its length", () => {
    expect(flatPeriodDays("MONTH", 365)).toBe(30);
    expect(flatPeriodDays("MONTH", null, "2026-10-15")).toBe(31);
    expect(flatPeriodDays("MONTH", null, "2026-02-01")).toBe(28);
    expect(flatPeriodDays("WEEK", null, "2026-10-15")).toBe(7);
    expect(flatPeriodDays("TERM", 45)).toBe(45);
    expect(flatPeriodDays("TERM", null)).toBe(30);
    expect([daysInMonth("2026-09"), daysInMonth("2028-02-10"), daysInMonth("2026-12-31")]).toEqual([30, 29, 31]);
  });
  it("amount per day before the split between sites: September of a $1000 deal is $1000, so is October", () => {
    expect(flatPerDay("FLAT_PERIOD", "1000", "MONTH", null).div(10).toDecimalPlaces(4).toString()).toBe("3.3333");
    expect(flatPerDay("FLAT_PERIOD", "1000", "MONTH", null, "2026-09-05").div(10).toDecimalPlaces(4).toString()).toBe("3.3333");
    expect(flatPerDay("FLAT_PERIOD", "1000", "MONTH", null, "2026-10-05").div(10).toDecimalPlaces(4).toString()).toBe("3.2258");
    expect(flatPerDay("FLAT_PERIOD", "1000", "MONTH", null, "2026-10-05").mul(31).toNumber()).toBeCloseTo(1000, 6);
    expect(flatPerDay("FLAT_DAILY", "20", "MONTH", null).toString()).toBe("20");
    expect(isFlat("FLAT_PERIOD") && isFlat("FLAT_DAILY") && !isFlat("CPM_OWN")).toBe(true);
  });
});

describe("nextTerm — the term of a copy", () => {
  it("whole calendar months move by as many months; other terms keep their length; open-ended starts next month; a month can be asked for", () => {
    expect(nextTerm("2026-10-01", "2026-10-31", "2026-11-03")).toEqual({ startsAt: "2026-11-01", endsAt: "2026-11-30" });
    expect(nextTerm("2026-10-01", "2026-12-31", "2026-11-03")).toEqual({ startsAt: "2027-01-01", endsAt: "2027-03-31" }); // a quarter → the next
    expect(nextTerm("2026-12-01", "2026-12-31", "2026-11-03")).toEqual({ startsAt: "2027-01-01", endsAt: "2027-01-31" });
    expect(nextTerm("2026-01-01", "2026-01-31", "2026-11-03")).toEqual({ startsAt: "2026-02-01", endsAt: "2026-02-28" });
    expect(nextTerm("2026-10-15", "2026-11-14", "2026-11-03")).toEqual({ startsAt: "2026-11-15", endsAt: "2026-12-15" }); // 31 days
    expect(nextTerm("2026-09-01", null, "2026-11-03")).toEqual({ startsAt: "2026-12-01", endsAt: null });
    expect(nextTerm("2026-10-01", "2026-10-31", "2026-11-03", "2027-02")).toEqual({ startsAt: "2027-02-01", endsAt: "2027-02-28" });
    expect(nextTerm("2026-10-10", "2026-10-19", "2026-11-03", "2027-02")).toEqual({ startsAt: "2027-02-01", endsAt: "2027-02-10" });
  });
});

