// Fixed deals: amount per payment basis, forecast, billing periods, and distribution of a
// period amount back to days so every page and MCP sees the same daily grain.
// Reference: docs/product/04-finance-and-deals.md.
import Decimal from "decimal.js";

export type PaymentBasis = "PER_1000_LOADS" | "CPM_ADVERTISER" | "CPM_OWN" | "FLAT_DAILY" | "FLAT_PERIOD";
export type BillingPeriod = "MONTH" | "WEEK" | "TERM";
export type PeriodStatus = "OPEN" | "INVOICED" | "PAID" | "PARTIAL" | "DISPUTED" | "WRITTEN_OFF";

export interface Counters { pageLoads: number; impsOwn: number; impsReported?: number | null; days: number }

/**
 * Amount due for counters under a payment basis. For CPM_ADVERTISER without advertiser numbers
 * (forecast) our own impressions are used as the best estimate.
 */
export function calcAmount(basis: PaymentBasis, price: Decimal.Value, c: Counters, periodDays?: number): Decimal {
  const p = new Decimal(price);
  switch (basis) {
    case "PER_1000_LOADS": return p.mul(c.pageLoads).div(1000).toDecimalPlaces(4);
    case "CPM_OWN": return p.mul(c.impsOwn).div(1000).toDecimalPlaces(4);
    case "CPM_ADVERTISER": return p.mul(c.impsReported ?? c.impsOwn).div(1000).toDecimalPlaces(4);
    case "FLAT_DAILY": return p.mul(c.days).toDecimalPlaces(4);
    case "FLAT_PERIOD": return periodDays ? p.mul(c.days).div(periodDays).toDecimalPlaces(4) : p;
  }
}

/** Days in the calendar month of an ISO date (or a YYYY-MM month). */
export function daysInMonth(date: string): number {
  return new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7), 0)).getUTCDate();
}

const DAY_MS = 86_400_000;
const plusDays = (s: string, n: number) => new Date(Date.parse(`${s}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const plusMonths = (m: string, k: number) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1 + k, 1)).toISOString().slice(0, 7);
const lastOf = (m: string) => `${m}-${String(daysInMonth(`${m}-01`)).padStart(2, "0")}`;

/**
 * The term of a copy of a deal (deals «Копировать на новый срок»): right after the source ends; a term of whole
 * calendar months moves by as many months (October → November, a quarter → the next quarter), any other term keeps
 * its length in days. An open-ended deal is copied from the 1st of next month, open-ended. `into` — a month the copy
 * must start in (from the plan's month panel).
 */
export function nextTerm(start: string, end: string | null, today: string, into?: string): { startsAt: string; endsAt: string | null } {
  const whole = end != null && start.endsWith("-01") && end === lastOf(end.slice(0, 7));
  const months = end ? (+end.slice(0, 4) - +start.slice(0, 4)) * 12 + (+end.slice(5, 7) - +start.slice(5, 7)) + 1 : 0;
  const length = end ? Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / DAY_MS) + 1 : 0;
  const startsAt = into ? `${into}-01` : end ? plusDays(end, 1) : `${plusMonths(today.slice(0, 7), 1)}-01`;
  if (!end) return { startsAt, endsAt: null };
  return { startsAt, endsAt: whole && startsAt.endsWith("-01") ? lastOf(plusMonths(startsAt.slice(0, 7), months - 1)) : plusDays(startsAt, length - 1) };
}

/**
 * Days a FLAT_PERIOD price covers: a month is the calendar month of `date` (September 30, October
 * 31 — so September of a $1000 deal is exactly $1000, ADR 0007), a week 7, a term its own length.
 * Without a date a month counts 30 days.
 */
export function flatPeriodDays(billing: BillingPeriod, termDays: number | null, date?: string): number {
  if (billing === "WEEK") return 7;
  if (billing === "TERM" && termDays) return termDays;
  return date ? daysInMonth(date) : 30;
}

/** Flat deals: the deal's amount on `date` (before splitting between its sites). */
export function flatPerDay(basis: PaymentBasis, price: Decimal.Value, billing: BillingPeriod, termDays: number | null, date?: string): Decimal {
  return basis === "FLAT_DAILY" ? new Decimal(price) : new Decimal(price).div(flatPeriodDays(billing, termDays, date));
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
/**
 * What a flat deal accrues over its whole term, day by day as the forecast counts it: a month's price over eight
 * days of December is 8/31 of it, not the price. Null for deals paid per thousand and without a full term or price.
 * The deal form shows it before saving, MCP get_deals after.
 */
export function termAccrual(basis: PaymentBasis, price: string, billing: BillingPeriod, startsAt: string, endsAt: string | null): { days: number; total: Decimal } | null {
  if (!isFlat(basis) || !endsAt || !ISO_DAY.test(startsAt) || !ISO_DAY.test(endsAt) || endsAt < startsAt || !/^\d+(\.\d+)?$/.test(price)) return null;
  const days = Math.round((Date.parse(`${endsAt}T00:00:00Z`) - Date.parse(`${startsAt}T00:00:00Z`)) / DAY_MS) + 1;
  if (days > 3660) return null; // a mistyped year
  let total = new Decimal(0);
  for (let i = 0; i < days; i++) total = total.add(flatPerDay(basis, price, billing, days, plusDays(startsAt, i)));
  return { days, total };
}

export const isFlat = (basis: PaymentBasis) => basis === "FLAT_DAILY" || basis === "FLAT_PERIOD";

/** Which counter the amount is proportional to: used to spread a period amount over days. */
export function weightOf(basis: PaymentBasis, c: { pageLoads: number; impsOwn: number }): number {
  switch (basis) {
    case "PER_1000_LOADS": return c.pageLoads;
    case "CPM_OWN":
    case "CPM_ADVERTISER": return c.impsOwn;
    default: return 1; // flat: evenly by day
  }
}

export interface Cell { date: string; siteId: string; countryCode: string; weight: number }

/**
 * Splits `amount` over cells proportionally to weight at 4 decimals; the rounding remainder
 * goes to the last day so the sum matches the period exactly. Zero total weight → even split.
 */
export function distribute(amount: Decimal.Value, cells: Cell[]): (Cell & { amount: Decimal })[] {
  if (!cells.length) return [];
  const total = new Decimal(amount);
  const w = cells.reduce((a, c) => a + Math.max(0, c.weight), 0);
  const sorted = [...cells].sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? -1 : 1));
  let assigned = new Decimal(0);
  const out = sorted.map((c) => {
    const share = w > 0 ? total.mul(Math.max(0, c.weight)).div(w) : total.div(cells.length);
    const v = share.toDecimalPlaces(4, Decimal.ROUND_DOWN);
    assigned = assigned.add(v);
    return { ...c, amount: v };
  });
  const rest = total.sub(assigned);
  if (!rest.isZero()) {
    const lastDate = out[out.length - 1].date;
    const target = out.filter((c) => c.date === lastDate).reduce((a, b) => (b.weight > a.weight ? b : a));
    target.amount = target.amount.add(rest);
  }
  return out;
}

export interface GeoScope { geoScope: string[]; geoExclude: boolean; geoTiers?: number[] }
/** Whether a country is in the deal's scope: listed, or of a listed tier (`tierOf`, ADR 0017); «все, кроме» inverts. Empty scope = everything. */
export function inGeoScope(d: GeoScope, country: string, tierOf?: (code: string) => number | null | undefined): boolean {
  const tiers = d.geoTiers ?? [];
  if (!d.geoScope.length && !tiers.length) return true;
  const tier = tierOf?.(country);
  const hit = d.geoScope.includes(country) || (tier != null && tier > 0 && tiers.includes(tier));
  return d.geoExclude ? !hit : hit;
}
/** «T1, T2 + JP, KR» / «все, кроме T3» / «все гео» — the scope as the cards print it. */
export function geoScopeLabel(d: GeoScope, maxCodes = 8): string {
  const tiers = [...(d.geoTiers ?? [])].sort().map((t) => `T${t}`);
  const codes = d.geoScope.length > maxCodes ? `${d.geoScope.slice(0, maxCodes).join(", ")} и ещё ${d.geoScope.length - maxCodes}` : d.geoScope.join(", ");
  const body = [tiers.join(", "), codes].filter(Boolean).join(" + ");
  if (!body) return "все гео";
  return d.geoExclude ? `все, кроме ${body}` : body;
}

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
const ms = (s: string) => Date.parse(`${s}T00:00:00Z`);

/** Billing periods that are fully closed on or before `today` (exclusive). */
export function closedPeriods(d: { startsAt: string; endsAt: string | null; billingPeriod: BillingPeriod }, today: string): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  const end = d.endsAt && d.endsAt < today ? d.endsAt : iso(ms(today) - DAY);
  if (d.billingPeriod === "TERM") {
    if (d.endsAt && d.endsAt < today) out.push({ from: d.startsAt, to: d.endsAt });
    return out;
  }
  let from = d.startsAt;
  while (from <= end) {
    const f = new Date(ms(from));
    const to = d.billingPeriod === "MONTH"
      ? iso(Date.UTC(f.getUTCFullYear(), f.getUTCMonth() + 1, 1) - DAY)
      : iso(ms(from) + (6 - ((f.getUTCDay() + 6) % 7)) * DAY); // week ends on Sunday
    const cut = d.endsAt && d.endsAt < to ? d.endsAt : to;
    if (cut > end) break;
    out.push({ from, to: cut });
    from = iso(ms(cut) + DAY);
  }
  return out;
}

export function periodsOverlap(a: { from: string; to: string }, b: { from: string; to: string }): boolean {
  return a.from <= b.to && b.from <= a.to;
}

export function addDays(s: string, n: number): string { return iso(ms(s) + n * DAY); }

/**
 * Revenue state a period gives to its days. A partly paid invoice is still an invoice: its days
 * stay INVOICED for the full amount (the paid part is in receivables) until it is settled, so
 * revenue does not dip by the unpaid remainder and jump back when it arrives (ADR 0011).
 */
export function revenueStateOf(status: PeriodStatus): "FORECAST" | "INVOICED" | "CONFIRMED" {
  if (status === "PAID" || status === "WRITTEN_OFF") return "CONFIRMED";
  if (status === "INVOICED" || status === "PARTIAL") return "INVOICED";
  return "FORECAST";
}

/** Amount that counts as revenue for a period in its current status. DISPUTED counts as forecast of the invoice; PARTIAL keeps the invoiced sum. */
export function effectiveAmount(p: { status: PeriodStatus; amountInvoiced: Decimal.Value | null; amountPaid: Decimal.Value | null; amountCalculated: Decimal.Value | null }): Decimal {
  const v = (x: Decimal.Value | null) => (x == null ? null : new Decimal(x));
  switch (p.status) {
    case "PAID": case "WRITTEN_OFF": return v(p.amountPaid) ?? v(p.amountInvoiced) ?? new Decimal(0);
    case "PARTIAL": return v(p.amountInvoiced) ?? v(p.amountPaid) ?? new Decimal(0);
    case "INVOICED": case "DISPUTED": return v(p.amountInvoiced) ?? v(p.amountCalculated) ?? new Decimal(0);
    default: return v(p.amountCalculated) ?? new Decimal(0);
  }
}

export { RuleError as DealRuleError } from "./errors";
import { RuleError as DealRuleError, parseDecimal } from "./errors";

/** Status after recording a payment; underpayment needs an explicit choice. */
export function statusAfterPayment(invoiced: Decimal.Value, paid: Decimal.Value, remainder: "open" | "write_off" | undefined, reason?: string): PeriodStatus {
  const inv = new Decimal(invoiced), got = new Decimal(paid);
  if (got.lessThan(0)) throw new DealRuleError("negative", "Сумма не может быть отрицательной", "amountPaid");
  if (got.greaterThanOrEqualTo(inv)) return "PAID";
  if (!remainder) throw new DealRuleError("remainder_required", "Сумма меньше выставленной: выберите, что делать с остатком", "remainder");
  if (remainder === "write_off" && !reason?.trim()) throw new DealRuleError("reason_required", "Укажите причину списания", "writeOffReason");
  return remainder === "write_off" ? "WRITTEN_OFF" : "PARTIAL";
}

/** Invoiced amount must match calculation unless a reason is given (becomes "overridden" in history). */
export function checkInvoiceAmount(calculated: Decimal.Value, invoiced: Decimal.Value, reason?: string | null): void {
  const diff = new Decimal(invoiced).sub(calculated).abs();
  if (diff.greaterThan("0.01") && !reason?.trim()) {
    throw new DealRuleError("override_reason", "Сумма отличается от расчёта — укажите причину", "overrideReason");
  }
}

/** An ad place on a site the deal occupies; `siteId|placementSlug` in forms. */
export interface DealPlaceRef { siteId: string; placementSlug: string }
export const placeKey = (p: DealPlaceRef) => `${p.siteId}|${p.placementSlug}`;
export function parsePlaceKey(k: string): DealPlaceRef | null {
  const i = k.indexOf("|");
  return i > 0 && i < k.length - 1 ? { siteId: k.slice(0, i), placementSlug: k.slice(i + 1) } : null;
}

export interface DealInput {
  title: string; advertiser: string; paymentBasis: PaymentBasis; price: string; siteIds: string[];
  geoScope: string[]; geoExclude: boolean; geoTiers?: number[]; startsAt: string; endsAt: string | null; billingPeriod: BillingPeriod; paymentTermsDays: number;
  counterSource: "ASG_ZONE" | "METRIKA" | "MANUAL"; billedVia: "DIRECT" | "VIA_ASG"; notes?: string | null; zoneBySite?: Record<string, string | null>;
  /** Places on the deal's sites; the format of the deal follows the zones mapped to them (ADR 0009). */
  places?: DealPlaceRef[];
  /** Legacy: set only by older callers; new deals derive it from their places. */
  format?: string;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
/** Validates the new-deal / edit-terms form; errors point at the field. */
export function validateDeal(i: DealInput): DealInput {
  if (!i.advertiser.trim()) throw new DealRuleError("advertiser", "Укажите рекламодателя", "advertiser");
  if (!i.title.trim()) throw new DealRuleError("title", "Укажите название", "title");
  const price = parseDecimal(i.price);
  if (!price.isFinite() || price.lessThanOrEqualTo(0)) throw new DealRuleError("price", "Цена должна быть больше нуля", "price");
  const dp = i.paymentBasis.startsWith("FLAT") ? 2 : 5;
  if (price.decimalPlaces() > dp) throw new DealRuleError("price", `Не больше ${dp === 2 ? "2" : "5"} знаков после запятой`, "price");
  if (!i.siteIds.length) throw new DealRuleError("sites", "Выберите хотя бы один сайт", "siteIds");
  if (!ISO.test(i.startsAt)) throw new DealRuleError("startsAt", "Укажите дату начала", "startsAt");
  if (i.endsAt && (!ISO.test(i.endsAt) || i.endsAt < i.startsAt)) throw new DealRuleError("endsAt", "Конец раньше начала", "endsAt");
  if (i.paymentBasis === "FLAT_PERIOD" && !i.endsAt && i.billingPeriod === "TERM") throw new DealRuleError("endsAt", "Для флэта за весь срок нужна дата конца", "endsAt");
  if (!Number.isInteger(i.paymentTermsDays) || i.paymentTermsDays < 0 || i.paymentTermsDays > 180) throw new DealRuleError("terms", "Срок оплаты — от 0 до 180 дней", "paymentTermsDays");
  const bad = i.geoScope.find((c) => !/^[A-Z]{2}$/.test(c));
  if (bad) throw new DealRuleError("geo", `Неизвестный код страны: ${bad}`, "geoScope");
  const badTier = (i.geoTiers ?? []).find((t) => !Number.isInteger(t) || t < 1 || t > 5);
  if (badTier != null) throw new DealRuleError("geo", `Тир должен быть от 1 до 5: ${badTier}`, "geoTiers");
  const stray = (i.places ?? []).find((p) => !i.siteIds.includes(p.siteId));
  if (stray) throw new DealRuleError("place", "Место выбрано на сайте, которого нет в диле", "place");
  const places = [...new Map((i.places ?? []).map((p) => [placeKey(p), p])).values()];
  return { ...i, title: i.title.trim(), advertiser: i.advertiser.trim(), price: price.toString(), places, geoTiers: [...new Set(i.geoTiers ?? [])].sort() };
}

/** «T1»…«T5» tokens typed into the geo field are tiers, kept apart from the codes (ADR 0017). */
export function parseGeoInput(s: string): { codes: string[]; tiers: number[] } {
  const all = parseGeoList(s);
  return { codes: all.filter((c) => !/^T[1-5]$/.test(c)), tiers: [...new Set(all.filter((c) => /^T[1-5]$/.test(c)).map((c) => Number(c.slice(1))))].sort() };
}
/** Parses "JP, us kr" into ISO codes. */
export const parseGeoList = (s: string) => [...new Set(s.toUpperCase().split(/[\s,;]+/).filter(Boolean))];
