// «Анализ» (ADR 0033): where the network loses money and what to set instead — by bundle, site, format
// and bid. Pure functions over per-day averages; queries/analysis.ts feeds them. Four findings, each on
// numbers one can check: a price below one that is really paid nearby, a place that hardly loads, a place
// that loads and earns nothing next to its neighbours, a bid above what the visit earns.
// Every gain is $ a day. Formulas live in lib/metrics.ts, thresholds here (docs/product/06-metrics.md#analysis).
import * as m from "@/lib/metrics";
import { RuleError, parseDecimal } from "./errors";

export const LIMITS = {
  /** a day counts for a price from this many impressions */ dayImps: 200,
  /** a price is «held»: at least this many days (an auction can stand still for a week, not for two) … */ heldDays: 10, /** … this share of them … */ heldShare: 0.85, /** … within this distance of the median */ heldBand: 0.02,
  /** how far back the price held now is looked at, in days */ heldWindow: 14,
  /** a held price is a benchmark when two sites have it or its sites carry this share of the format's impressions in the bundle */ benchShare: 0.15,
  /** below this part of the held price the format is underpaid */ priceGap: 0.85,
  /** no held price: below this part of the bundle's median the format is broken */ peerGap: 0.4, /** … with at least so many sites to compare */ peerSites: 3,
  /** a place loads on too few pages: below this part of the norm */ coverageGap: 0.4, /** the target is this part of the norm */ coverageTarget: 0.9,
  /** a site needs this many video page views a day to judge its places */ siteViews: 3_000,
  /** a zone earning under this part of its best neighbour is weak */ zoneGap: 0.5, /** … and showing ads in under this part of its fill is empty */ emptyFill: 0.4, /** loads a day a zone needs */ zoneLoads: 1_000,
  /** findings under this many $ a day are not shown */ minGain: 0.25,
  /** a bid goes down by at most this much at once */ bidStep: 0.15, /** and up by this much */ bidRaise: 0.05, /** when the visit earns this much more than the bid */ bidRoom: 1.1,
  /** a site that pays back as a whole keeps a level this much above its value */ bidSlack: 0.15, /** full days to wait after a change */ bidWait: 3,
} as const;

export type Level = "HQ" | "MQ" | "LQ";
/** How the traffic exchange names the tiers: HQ — tier 1, MQ — tier 2, LQ — tiers 3–5. */
export const LEVELS: { id: Level; label: string; tiers: number[] }[] = [{ id: "HQ", label: "HQ, тир 1", tiers: [1] }, { id: "MQ", label: "MQ, тир 2", tiers: [2] }, { id: "LQ", label: "LQ, тиры 3–5", tiers: [3, 4, 5] }];

export type FindingKind = "price" | "place" | "zone" | "bid";
export const KIND_LABEL: Record<FindingKind, string> = { price: "Цена", place: "Место не грузится", zone: "Слабое место", bid: "Ставка" };
export interface Finding {
  key: string; kind: FindingKind; siteId: string; domain: string; format: string | null; zones: string[];
  title: string; why: string; action: string; /** $ a day */ gain: number;
  /** now → target, in `unit` */ now: number; target: number; unit: "cpm" | "loads" | "per1k" | "bid";
}

export interface ZoneDay { siteId: string; zoneId: string; name: string; format: string; /** averages a day */ loads: number; imps: number; revenue: number }
export interface FormatDay { siteId: string; format: string; date: string; imps: number; loads: number; revenue: number }
export interface SiteRef { id: string; domain: string; /** one bundle or none; a site of several is compared within each */ bundles: string[] }

const sum = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((a, x) => a + f(x), 0);
export function median(values: number[]): number | null {
  const v = [...values].sort((a, b) => a - b);
  if (!v.length) return null;
  return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2;
}
const quantile = (values: number[], q: number): number | null => {
  const v = [...values].sort((a, b) => a - b);
  return v.length ? v[Math.min(v.length - 1, Math.floor(v.length * q))] : null;
};
const usd = (v: number) => `$${v < 0.01 ? v.toFixed(4) : v < 0.1 ? v.toFixed(3) : v.toFixed(2)}`;
const k = (v: number) => (v >= 1000 ? `${Math.round(v / 1000)} тыс.` : String(Math.round(v)));
const pct = (v: number) => `${Math.round(v * 100)}%`;

// ---------- prices of formats ----------

/** The median daily CPM of a format on a site, and whether it is held: a buyer paying one price every day, whatever the country mix. */
export function heldPrice(days: { imps: number; revenue: number }[]): { price: number; held: boolean } | null {
  const cpms = days.filter((d) => d.imps >= LIMITS.dayImps).map((d) => m.cpm(d.revenue, d.imps)!);
  const med = median(cpms);
  if (med == null) return null;
  const near = cpms.filter((c) => Math.abs(c - med) <= med * LIMITS.heldBand).length;
  return { price: med, held: med > 0 && cpms.length >= LIMITS.heldDays && near / cpms.length >= LIMITS.heldShare };
}

export interface FormatCell {
  siteId: string; domain: string; format: string; bundles: string[];
  /** the last three days, a day */ imps: number; loads: number; revenue: number; /** price now, $ per 1000 impressions */ cpm: number | null; /** $ per 1000 loads */ per1k: number | null;
  /** the price held now or before the window */ held: number | null; /** the price this site itself held before the window */ before: number | null;
}
/** One cell per site and format: the price now (last days of the window) and the prices that were held. */
export function formatCells(sites: SiteRef[], rows: FormatDay[], windowFrom: string, recentFrom: string, heldFrom: string): FormatCell[] {
  const by = new Map<string, FormatDay[]>();
  for (const r of rows) { const key = `${r.siteId}|${r.format}`; by.set(key, [...(by.get(key) ?? []), r]); }
  const out: FormatCell[] = [];
  for (const s of sites) for (const [key, all] of by) {
    if (!key.startsWith(`${s.id}|`)) continue;
    const recent = all.filter((r) => r.date >= recentFrom), days = new Set(recent.map((r) => r.date)).size;
    if (!days) continue;
    const imps = sum(recent, (r) => r.imps) / days, loads = sum(recent, (r) => r.loads) / days, revenue = sum(recent, (r) => r.revenue) / days;
    const now = heldPrice(all.filter((r) => r.date >= heldFrom)), past = heldPrice(all.filter((r) => r.date < windowFrom));
    out.push({ siteId: s.id, domain: s.domain, bundles: s.bundles, format: all[0].format, imps, loads, revenue, cpm: m.cpm(revenue, imps), per1k: m.revPer1kLoads(revenue, loads),
      held: Math.max(now?.held ? now.price : 0, past?.held ? past.price : 0) || null, before: past?.held ? past.price : null });
  }
  return out;
}

export interface FormatTarget { bundle: string; format: string; price: number; /** the sites that have it */ sites: string[] }
/**
 * The price to ask for a format in a bundle: the highest held price that is not one odd site — two sites
 * have it, or its sites carry LIMITS.benchShare of the format's impressions. Formats bought by auction
 * hold no price and get no target: their CPM follows the countries of the traffic.
 */
export function formatTargets(cells: FormatCell[]): FormatTarget[] {
  const groups = new Map<string, FormatCell[]>();
  for (const c of cells) for (const b of c.bundles) { const key = `${b}|${c.format}`; groups.set(key, [...(groups.get(key) ?? []), c]); }
  const out: FormatTarget[] = [];
  for (const [key, list] of groups) {
    const total = sum(list, (c) => c.imps);
    for (const price of [...new Set(list.map((c) => c.held).filter((p): p is number => p != null))].sort((a, b) => b - a)) {
      const have = list.filter((c) => c.held != null && c.held >= price * (1 - LIMITS.heldBand));
      if (have.length < 2 && !(total > 0 && sum(have, (c) => c.imps) / total >= LIMITS.benchShare)) continue;
      const [bundle, format] = key.split("|");
      out.push({ bundle, format, price, sites: have.map((c) => c.domain) });
      break;
    }
  }
  return out;
}
/** The target of a cell: the best one among its bundles. */
export const targetOf = (c: FormatCell, targets: FormatTarget[]): FormatTarget | null =>
  targets.filter((t) => t.format === c.format && c.bundles.includes(t.bundle)).sort((a, b) => b.price - a.price)[0] ?? null;

/** Popunders are compared by CPM: a second popunder on thumbnails loads often and fires rarely by design. The rest — by what 1000 loads of the place bring. */
const yieldOf = (c: FormatCell) => (c.format === "POPUNDER" ? c.cpm : c.per1k);

/** Formats paid below a price that is held next to them, or — with no held price — far below the bundle's median. */
export function priceFindings(cells: FormatCell[], targets: FormatTarget[], label: (f: string) => string): Finding[] {
  const out: Finding[] = [];
  for (const c of cells) {
    if (c.cpm == null || c.imps < LIMITS.dayImps) continue;
    const base = { key: `price|${c.siteId}|${c.format}`, kind: "price" as const, siteId: c.siteId, domain: c.domain, format: c.format, zones: [] };
    const t = targetOf(c, targets);
    if (t) {
      if (c.cpm >= t.price * LIMITS.priceGap) continue;
      const fell = c.before != null && c.before >= t.price * LIMITS.priceGap;
      out.push({ ...base, title: fell ? `${label(c.format)} подешевел` : `${label(c.format)} продаётся дёшево`, gain: m.gapMoney(c.imps, c.cpm, t.price), now: c.cpm, target: t.price, unit: "cpm",
        why: fell ? `Здесь платили ${usd(c.before!)} за 1000 показов, сейчас ${usd(c.cpm)}` : `Сейчас ${usd(c.cpm)} за 1000 показов, а твёрдая цена в бандле — ${usd(t.price)} (${t.sites.slice(0, 3).join(", ")})`,
        action: fell ? `Узнать у покупателя причину и вернуть ${usd(t.price)}` : `Предложить место покупателю по ${usd(t.price)}` });
      continue;
    }
    const y = yieldOf(c);
    const peers = cells.filter((x) => x.format === c.format && x.siteId !== c.siteId && x.bundles.some((b) => c.bundles.includes(b)) && x.imps >= LIMITS.dayImps).map(yieldOf).filter((v): v is number => v != null);
    const med = median(peers);
    if (y == null || med == null || peers.length < LIMITS.peerSites - 1 || y >= med * LIMITS.peerGap) continue;
    const volume = c.format === "POPUNDER" ? c.imps : c.loads;
    out.push({ ...base, title: `${label(c.format)} почти ничего не приносит`, gain: m.gapMoney(volume, y, med), now: y, target: med, unit: c.format === "POPUNDER" ? "cpm" : "per1k",
      why: `1000 ${c.format === "POPUNDER" ? "показов" : "загрузок"} дают ${usd(y)}, на соседних сайтах бандла — ${usd(med)}`, action: "Сравнить сетки и флоры места с соседним сайтом и настроить так же" });
  }
  return out;
}

// ---------- places ----------

const COVERED = ["BANNER", "NATIVE", "OUTSTREAM"];
/** Video page views of a site: its outstream loads, or the slider's where outstream itself is missing. */
export function siteViews(zones: ZoneDay[]): number {
  const of = (f: string) => Math.max(0, ...zones.filter((z) => z.format === f).map((z) => z.loads));
  const out = of("OUTSTREAM"), slider = of("SLIDER");
  return out >= slider * 0.2 ? out : slider;
}
export interface Coverage { siteId: string; format: string; /** loads of one zone / video page views */ share: number; norm: number; low: boolean }
/** On which share of the video pages a format's places load, against what the better quarter of the sites have. */
export function coverage(zones: ZoneDay[]): Coverage[] {
  const bySite = new Map<string, ZoneDay[]>();
  for (const z of zones) bySite.set(z.siteId, [...(bySite.get(z.siteId) ?? []), z]);
  const raw: { siteId: string; format: string; share: number }[] = [];
  for (const [siteId, zs] of bySite) {
    const views = siteViews(zs);
    if (views < LIMITS.siteViews) continue;
    for (const format of COVERED) {
      const own = zs.filter((z) => z.format === format);
      if (own.length) raw.push({ siteId, format, share: sum(own, (z) => z.loads) / own.length / views });
    }
  }
  const norm = new Map(COVERED.map((f) => [f, quantile(raw.filter((r) => r.format === f).map((r) => r.share), 0.75) ?? 0]));
  return raw.map((r) => ({ ...r, norm: norm.get(r.format)!, low: r.share < norm.get(r.format)! * LIMITS.coverageGap }));
}

/** Places that load on far fewer pages than on the other sites: usually not rendered on phones. */
export function placeFindings(sites: SiteRef[], zones: ZoneDay[], label: (f: string) => string): Finding[] {
  const cov = coverage(zones), low = new Set(cov.filter((c) => c.low).map((c) => `${c.siteId}|${c.format}`));
  const byId = new Map(sites.map((s) => [s.id, s]));
  const rate = (zs: ZoneDay[]) => m.revPer1kLoads(sum(zs, (z) => z.revenue), sum(zs, (z) => z.loads));
  return cov.filter((c) => c.low && byId.has(c.siteId)).flatMap((c) => {
    const s = byId.get(c.siteId)!, zs = zones.filter((z) => z.siteId === c.siteId), own = zs.filter((z) => z.format === c.format);
    const target = siteViews(zs) * c.norm * LIMITS.coverageTarget;
    // priced as on the bundle's sites where the place does load: the few loads here are not its usual visitors
    const peers = sites.filter((x) => x.id !== s.id && x.bundles.some((b) => s.bundles.includes(b)) && !low.has(`${x.id}|${c.format}`));
    const price = median(peers.map((x) => rate(zones.filter((z) => z.siteId === x.id && z.format === c.format))).filter((v): v is number => v != null)) ?? rate(own);
    if (price == null) return [];
    const loads = sum(own, (z) => z.loads) / own.length;
    return [{ key: `place|${s.id}|${c.format}`, kind: "place" as const, siteId: s.id, domain: s.domain, format: c.format, zones: own.map((z) => z.name).sort(), gain: m.gapMoney(sum(own, (z) => Math.max(0, target - z.loads)), 0, price),
      title: `${label(c.format)} почти не загружается`, now: loads, target, unit: "loads" as const,
      why: `Место есть на ${pct(c.share)} страниц с видео, на других сайтах — на ${pct(c.norm)}. Похоже, не выводится на телефонах`,
      action: `Проверить вывод на телефоне: должно быть около ${k(target)} загрузок в день, сейчас ${k(loads)}` }];
  });
}

/** Zones next to better ones of the same format on the same site: empty (no fill) or cheap. The target is the weakest of the good neighbours. */
export function zoneFindings(sites: SiteRef[], zones: ZoneDay[], skip: Set<string>, label: (f: string) => string): Finding[] {
  const out: Finding[] = [];
  for (const s of sites) for (const format of new Set(zones.filter((z) => z.siteId === s.id).map((z) => z.format))) {
    if (format === "POPUNDER" || skip.has(`${s.id}|${format}`)) continue;
    const zs = zones.filter((z) => z.siteId === s.id && z.format === format && z.loads >= LIMITS.zoneLoads);
    const best = Math.max(0, ...zs.map((z) => m.revPer1kLoads(z.revenue, z.loads)!)), bestFill = Math.max(0, ...zs.map((z) => m.fillRate(z.imps, z.loads)!));
    const weak = zs.filter((z) => m.revPer1kLoads(z.revenue, z.loads)! < best * LIMITS.zoneGap), good = zs.filter((z) => !weak.includes(z));
    if (!weak.length || !good.length) continue;
    const ref = [...good].sort((a, b) => m.revPer1kLoads(a.revenue, a.loads)! - m.revPer1kLoads(b.revenue, b.loads)!)[0], target = m.revPer1kLoads(ref.revenue, ref.loads)!;
    const now = m.revPer1kLoads(sum(weak, (z) => z.revenue), sum(weak, (z) => z.loads))!, fill = m.fillRate(sum(weak, (z) => z.imps), sum(weak, (z) => z.loads))!;
    const empty = fill < bestFill * LIMITS.emptyFill;
    out.push({ key: `zone|${s.id}|${format}`, kind: "zone", siteId: s.id, domain: s.domain, format, zones: weak.map((z) => z.name).sort(), gain: m.gapMoney(sum(weak, (z) => z.loads), now, target), now, target, unit: "per1k",
      title: empty ? `${label(format)}: место пустое` : `${label(format)}: место дешевле соседнего`,
      why: empty ? `Реклама показывается в ${pct(fill)} загрузок, у соседнего ${ref.name} — в ${pct(m.fillRate(ref.imps, ref.loads)!)}` : `1000 загрузок дают ${usd(now)}, у соседнего ${ref.name} — ${usd(target)}`,
      action: `Настроить как ${ref.name}: те же сетки и флоры` });
  }
  return out;
}

// ---------- bids ----------

export interface BidLevel { level: Level; /** visits a day */ visits: number; /** what 1000 visits earn, $ */ value: number; bid: number; /** the day the bid changed; null — it never did */ since: string | null }
export type BidMove = "lower" | "raise" | "keep" | "wait";
export interface BidAdvice extends BidLevel { next: number; move: BidMove; why: string; effect: number }
const round2 = (v: number) => Math.round(v * 100) / 100;

/**
 * The bid to set at every level of a site. A visit dearer than it earns goes down to its value, at most
 * LIMITS.bidStep at once (traffic answers twice as hard); one that earns clearly more goes up a little. A
 * bid changed less than LIMITS.bidWait full days before `to` waits for data; a site that pays back as a
 * whole keeps a level within LIMITS.bidSlack of its value.
 */
export function bidAdvice(levels: BidLevel[], to: string): BidAdvice[] {
  const known = levels.filter((l) => l.visits > 0 && l.bid > 0);
  const net = sum(known, (l) => m.gapMoney(l.visits, l.bid, l.value));
  return known.map((l) => {
    const set = (move: BidMove, next: number, why: string): BidAdvice => ({ ...l, move, next, why, effect: m.bidEffect(l.visits, l.value, l.bid, next) });
    const days = l.since == null ? Infinity : Math.round((Date.parse(to) - Date.parse(l.since)) / 86_400_000) + 1;
    if (days < LIMITS.bidWait) return set("wait", l.bid, "Ставка только что изменена, ждём три полных дня");
    if (l.value >= l.bid * LIMITS.bidRoom) return net >= 0 ? set("raise", round2(l.bid * (1 + LIMITS.bidRaise)), `Визит приносит ${usd(l.value)}, есть запас`) : set("keep", l.bid, `Визит окупается: приносит ${usd(l.value)}`);
    if (l.value >= l.bid) return set("keep", l.bid, `Визит окупается: приносит ${usd(l.value)}`);
    if (net >= 0 && l.value >= l.bid * (1 - LIMITS.bidSlack)) return set("keep", l.bid, "Уровень чуть дороже дохода, но сайт в целом окупается");
    const next = round2(Math.max(l.value, l.bid * (1 - LIMITS.bidStep)));
    if (next >= l.bid) return set("keep", l.bid, "На границе окупаемости");
    return set("lower", next, next > round2(l.value) ? `Визит приносит ${usd(l.value)}. Снижаем не больше чем на 15% за раз` : `Визит приносит ${usd(l.value)}, ставка до этого уровня`);
  });
}

/** The bids of a site as one finding: every level that should go down, together. */
export function bidFinding(site: SiteRef, advice: BidAdvice[]): Finding | null {
  const down = advice.filter((a) => a.move === "lower");
  if (!down.length) return null;
  const main = [...down].sort((a, b) => b.effect - a.effect)[0];
  return { key: `bid|${site.id}`, kind: "bid", siteId: site.id, domain: site.domain, format: null, zones: [], gain: sum(down, (a) => a.effect), now: main.bid, target: main.next, unit: "bid",
    title: "Ставка выше дохода с визита", why: down.map((a) => `${a.level}: платим ${usd(a.bid)}, визиты приносят ${usd(a.value)}`).join("; "),
    action: `Поставить ${down.map((a) => `${a.level} ${a.next.toFixed(2)}`).join(", ")}` };
}

/**
 * What 1000 visits of each level earn: the source's revenue on the site split by levels as visits × the
 * site's revenue per load there. The visits by level come from the exchange's cabinet; without them — by
 * the countries of the whole site, which misses where a site has much other traffic.
 */
export function levelValues(revenue: number, visits: number, levels: { level: Level; /** the site's own */ loads: number; siteRevenue: number; /** from the cabinet */ visits: number | null }[], extraPer1k = 0): { level: Level; visits: number; value: number }[] {
  const known = levels.every((l) => l.visits != null) && sum(levels, (l) => l.visits!) > 0;
  // a level the site has no loads of has no price either: it gets no visits, so no bid is advised on a guess
  const base = levels.map((l) => ({ level: l.level, w: l.loads <= 0 ? 0 : known ? l.visits! : l.loads, rate: l.loads > 0 ? l.siteRevenue / l.loads : 0 }));
  const w = sum(base, (b) => b.w), worth = sum(base, (b) => b.w * b.rate);
  return base.map((b) => {
    const v = w > 0 ? (visits * b.w) / w : 0;
    return { level: b.level, visits: v, value: (v > 0 && worth > 0 ? m.rpm((revenue * b.w * b.rate) / worth, v)! : 0) + extraPer1k };
  });
}

// ---------- what sags ----------

export type SagCause = "price" | "traffic" | null;
/** A format earning at least 15% less than the week before, and what moved more: the price or the volume. */
export function sag(cur: { imps: number; revenue: number }, prev: { imps: number; revenue: number }): { delta: number | null; cause: SagCause } {
  const delta = m.delta(cur.revenue, prev.revenue, "percent");
  if (delta == null || delta > -15) return { delta, cause: null };
  const price = m.delta(m.cpm(cur.revenue, cur.imps), m.cpm(prev.revenue, prev.imps), "percent") ?? 0, volume = m.delta(cur.imps, prev.imps, "percent") ?? 0;
  return { delta, cause: price < volume ? "price" : "traffic" };
}

/** Findings worth showing, the most expensive first. */
export const rank = (fs: Finding[]): Finding[] => fs.filter((f) => f.gain >= LIMITS.minGain).sort((a, b) => b.gain - a.gain);

// ---------- the bids file ----------

export interface BidFileRow { domain: string; bids: [number, number, number]; /** visits by level for one period, any length: only their ratio matters */ visits: [number, number, number] | null }
/**
 * The exchange's cabinet as a table: domain, hq, mq, lq and, better, hq_visits, mq_visits, lq_visits.
 * Separator — tab, `;` or `,`; a decimal comma is accepted unless the comma separates columns.
 */
export function parseBidFile(text: string): { rows: BidFileRow[]; errors: { line: number; reason: string }[] } {
  const lines = text.replace(/\r/g, "").split("\n").map((l) => l.trim()).filter(Boolean);
  if (!lines.length) throw new RuleError("file", "Пустая таблица", "text");
  const sep = lines[0].includes("\t") ? "\t" : lines[0].includes(";") ? ";" : ",";
  const head = lines[0].split(sep).map((h) => h.trim().toLowerCase());
  const at = (n: string) => head.indexOf(n);
  const missing = ["domain", "hq", "mq", "lq"].filter((n) => at(n) < 0);
  if (missing.length) throw new RuleError("file", `Нет колонок: ${missing.join(", ")}`, "text");
  const rows: BidFileRow[] = [], errors: { line: number; reason: string }[] = [];
  lines.slice(1).forEach((l, i) => {
    const c = l.split(sep).map((x) => x.trim());
    const num = (n: string) => { const raw = at(n) < 0 ? "" : c[at(n)] ?? ""; if (!raw) return null; const v = parseDecimal(raw.replace(/[\s$]/g, "").replace(",", ".")); return v.isFinite() && v.gte(0) ? v.toNumber() : NaN; };
    const domain = (c[at("domain")] ?? "").toLowerCase().replace(/^www\./, "");
    const bids = [num("hq"), num("mq"), num("lq")], visits = [num("hq_visits"), num("mq_visits"), num("lq_visits")];
    if (!domain) return errors.push({ line: i + 2, reason: "Пустой домен" });
    if (bids.some((v) => v == null || Number.isNaN(v) || v <= 0)) return errors.push({ line: i + 2, reason: `${domain}: ставка — число больше нуля` });
    if (visits.some((v) => Number.isNaN(v))) return errors.push({ line: i + 2, reason: `${domain}: визиты — число` });
    rows.push({ domain, bids: bids as [number, number, number], visits: visits.every((v) => v != null) && visits.some((v) => v! > 0) ? (visits as [number, number, number]) : null });
  });
  return { rows, errors };
}
