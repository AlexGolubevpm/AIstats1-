// MCP tools as plain functions (tested without the transport). Read only: nothing here writes.
// Shaped tools reuse the page queries, so an answer in Claude matches the same block in the UI.
import type { PrismaClient } from "@/generated/prisma/client";
import type { Period } from "@/lib/period";
import { db as appDb } from "@/server/db";
import { analyse } from "@/server/queries/analysis";
import { bundleSiteIds } from "@/server/queries/common";
import { dealsList } from "@/server/queries/deals";
import { monthsForecast } from "@/server/queries/forecast";
import { taskBoard } from "@/server/queries/tasks";
import { TASK_STATUSES } from "@/server/domain/tasks";
import { termAccrual } from "@/server/domain/deals";
import { parseHorizon, parseLookback } from "@/lib/forecast";
import { bundlesTable, devicesTable, formatsTable, geoTable, networksTable, sitesTable, zonesTable } from "@/server/queries/reports";
import { rawStoreFromEnv, type RawStore } from "@/server/ingest/raw-store";
import { config, type Config } from "@/server/config";
import type { DigestKind } from "@/lib/digest";
import { digestReady } from "@/server/queries/digest";
import { REPORT_LABEL, SENT_KEY as TELEGRAM_SENT, digestTick, telegramView, yesterdayOf } from "@/server/services/telegram";
import { SENT_KEY as SLACK_SENT, slackTick } from "@/server/services/slack";
import { guardSql, MAX_ROWS } from "./sql-guard";

export class ToolError extends Error {}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
function period(from?: string, to?: string): Period {
  if (!from || !to || !ISO.test(from) || !ISO.test(to) || from > to) throw new ToolError("date_from / date_to: YYYY-MM-DD, date_from ≤ date_to");
  return { from, to };
}

async function siteId(domain: string): Promise<string> {
  const s = await appDb.site.findFirst({ where: { OR: [{ domain: domain.toLowerCase() }, { id: domain }] } });
  if (!s) throw new ToolError(`Сайт не найден: ${domain}`);
  return s.id;
}

async function bundleSites(slug: string): Promise<string[]> {
  const b = await appDb.bundle.findUnique({ where: { slug } });
  if (!b) throw new ToolError(`Бандл не найден: ${slug}`);
  return bundleSiteIds(b.id);
}

const plain = (v: unknown): unknown => {
  if (typeof v === "bigint") return Number(v);
  if (v instanceof Date) return v.toISOString().slice(0, v.getUTCHours() || v.getUTCMinutes() ? 19 : 10);
  if (v && typeof v === "object" && "toNumber" in v && typeof (v as { toNumber: unknown }).toNumber === "function") return (v as { toNumber(): number }).toNumber();
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
};

/** Universal read-only SQL over the reporting views. */
export async function queryTool(db: PrismaClient, sql: string): Promise<{ rows: unknown[]; truncated: boolean }> {
  const safe = guardSql(sql);
  const rows = await db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    await tx.$executeRawUnsafe("SET LOCAL statement_timeout = '10s'");
    await tx.$executeRawUnsafe("SET LOCAL ROLE mcp_reader");
    return tx.$queryRawUnsafe<Record<string, unknown>[]>(safe);
  }, { timeout: 15_000 });
  return { rows: plain(rows) as unknown[], truncated: rows.length >= MAX_ROWS };
}

export type PnlGroup = "bundle" | "site" | "country" | "device" | "format" | "network";

export async function getPnl(a: { date_from: string; date_to: string; group_by: PnlGroup; bundle?: string; site?: string; country?: string }) {
  const p = period(a.date_from, a.date_to);
  const siteIds = a.site ? [await siteId(a.site)] : a.bundle ? await bundleSites(a.bundle) : null;
  const scope = { siteIds, countryCode: a.country?.toUpperCase() ?? null };
  switch (a.group_by) {
    case "bundle": return (await bundlesTable(p)).filter((b) => !a.bundle || b.slug === a.bundle)
      .map(({ slug, title, sites, revenue, cost, margin, romi, uniques, rpm }) => ({ bundle: slug, title, sites, revenue, cost, margin, romi, uniques, rpm }));
    case "site": {
      const [sites, opex] = await Promise.all([sitesTable(p, scope), opexBySite(p)]);
      return sites.map(({ id, domain, revenue, cost, margin, romi, uniques, rpm, pageLoads }) =>
        ({ site: domain, revenue, cost, margin, opex: opex.get(id) ?? 0, margin_after_opex: margin - (opex.get(id) ?? 0), romi, uniques, rpm,
          rev_per_1k_loads: pageLoads ? (revenue / pageLoads) * 1000 : null, note: "margin — до опер. расходов; opex — только расходы, заведённые на этот сайт" }));
    }
    case "country": return (await geoTable(p, scope, 0)).filter((g) => !scope.countryCode || g.country === scope.countryCode)
      .map(({ country, name, tier, uniques, pageLoads, revenue, cost, margin, romi, revPer1k }) =>
        ({ country, name, tier, uniques, page_loads: pageLoads, revenue, cost, margin, romi, rev_per_1k_loads: revPer1k }));
    case "format": return (await formatsTable(p, scope)).map(({ format, pageLoads, imps, fillRate, cpm, viewRate, revenue, share }) =>
      ({ format, page_loads: pageLoads, imps, fill_rate: fillRate, cpm, view_rate: viewRate, revenue, share, note: "зонный разрез AdSpyglass: без own deals и фикс-дилов, без расхода" }));
    case "network": return (await networksTable(p, scope, scope.countryCode)).map(({ slug, network, pageLoads, volShare, fillRate, revPer1k, rank, discrepancy, revenue }) =>
      ({ network: slug, title: network, page_loads: pageLoads, vol_share: volShare, fill_rate: fillRate, rev_per_1k_loads: revPer1k, rank, discrepancy, revenue }));
    case "device": {
      if (!siteIds || siteIds.length !== 1) throw new ToolError("group_by=device требует site");
      return (await devicesTable(p, siteIds[0])).map((d) => ({ ...d, note: "расход по устройствам не известен" }));
    }
    default: throw new ToolError("group_by: bundle | site | country | device | format | network");
  }
}

/** Operating expenses booked to a site in the period (network-wide entries have no site). */
async function opexBySite(p: Period): Promise<Map<string, number>> {
  const rows = await appDb.$queryRaw<{ site_id: string | null; v: number }[]>`SELECT site_id, SUM(amount)::float8 v FROM v_opex_daily WHERE date BETWEEN ${new Date(`${p.from}T00:00:00Z`)} AND ${new Date(`${p.to}T00:00:00Z`)} GROUP BY 1`;
  return new Map(rows.filter((r) => r.site_id).map((r) => [r.site_id!, Number(r.v)]));
}

/** Networks of a site. ADOK has no network × country cut, so the matrix is per site; `country` is accepted for compatibility and noted. */
export async function getNetworkMatrix(a: { site: string; date_from: string; date_to: string; country?: string }) {
  const p = period(a.date_from, a.date_to);
  const id = await siteId(a.site);
  const nets = await networksTable(p, { siteIds: [id] });
  return nets.map((n) => ({ network: n.slug, page_loads: n.pageLoads, vol_share: n.volShare, fill_rate: n.fillRate, rev_per_1k_loads: n.revPer1k,
    rank: n.rank, discrepancy: n.discrepancy, floor_recommendation: n.floor, below_floor: n.belowFloor, waterfall_inversion: n.inverted,
    note: a.country ? `по сайту целиком: ADOK не отдаёт сетку × страну (${a.country.toUpperCase()} проигнорирована)` : "по сайту целиком: ADOK не отдаёт сетку × страну" }));
}

export async function getZones(a: { site: string; date_from: string; date_to: string }) {
  const p = period(a.date_from, a.date_to);
  return (await zonesTable(p, await siteId(a.site))).map((z) => ({ zone: z.zone, format: z.format, position: z.position, imps: z.imps, views: z.views,
    view_rate: z.viewRate, viewable_cpm: z.viewableCpm, cpm: z.cpm, revenue: z.revenue, share: z.share, invisible: z.invisible, candidate_remove: z.candidateRemove }));
}

export async function getAlerts(a: { level?: "WARNING" | "CRITICAL"; bundle?: string; site?: string }) {
  const siteIds = a.site ? [await siteId(a.site)] : a.bundle ? await bundleSites(a.bundle) : null;
  const rows = await appDb.alert.findMany({
    where: { resolvedAt: null, OR: [{ snoozedUntil: null }, { snoozedUntil: { lt: new Date() } }], ...(a.level ? { level: a.level } : {}), ...(siteIds ? { siteId: { in: siteIds } } : {}) },
    orderBy: [{ level: "desc" }, { moneyAtRisk: "desc" }],
  });
  const base = process.env.APP_URL?.replace(/\/$/, "") ?? "";
  return rows.map((r) => ({ level: r.level, rule: r.rule, title: r.title, message: r.message, money_at_risk: Number(r.moneyAtRisk),
    since: r.firstSeenAt.toISOString().slice(0, 10), link: `${base}${r.link}` }));
}

export async function getDeals(a: { status?: string; advertiser?: string; date_from?: string; date_to?: string }) {
  const today = new Date().toISOString().slice(0, 10);
  const p = a.date_from || a.date_to ? period(a.date_from, a.date_to) : { from: `${today.slice(0, 7)}-01`, to: today };
  const status = a.status ? a.status.toUpperCase() : undefined;
  const list = await dealsList(p, status === "ENDED" ? "archive" : status);
  const outstanding = await appDb.dealPeriod.groupBy({ by: ["dealId"], _sum: { amountInvoiced: true, amountPaid: true },
    where: { supersededById: null, status: { in: ["INVOICED", "PARTIAL", "DISPUTED"] } } });
  const rest = new Map(outstanding.map((o) => [o.dealId, Number(o._sum.amountInvoiced ?? 0) - Number(o._sum.amountPaid ?? 0)]));
  return list.filter((d) => !a.advertiser || d.advertiser.toLowerCase().includes(a.advertiser.toLowerCase())).map((d) => ({
    advertiser: d.advertiser, deal: d.title, status: d.status, format: d.format, places: d.places, payment_basis: d.basis, price: d.price, billed_via: d.billedVia, sites: d.sites,
    starts_at: d.startsAt, ends_at: d.endsAt, billing_period: d.billingPeriod, geo: d.geo,
    accrues_over_term: termAccrual(d.basis, String(d.price), d.billingPeriod, d.startsAt, d.endsAt)?.total.toDecimalPlaces(2).toNumber() ?? null,
    forecast: d.forecast, invoiced: d.invoiced, confirmed: d.confirmed, outstanding: rest.get(d.id) ?? 0, imps_multiplier: d.multiplier, period: p,
  }));
}

/** «Анализ» (ADR 0033) as the page shows it: totals, bundles, sites, formats with target prices, bids and the findings, $ a day. */
export async function getAnalysis(a: { bundle?: string; site?: string }) {
  const r = await analyse(), ids = a.site ? [await siteId(a.site)] : a.bundle ? await bundleSites(a.bundle) : null;
  const sites = ids ? r.sites.filter((x) => ids.includes(x.id)) : r.sites, mine = new Set(sites.map((x) => x.id));
  const c = (v: number | null, dp = 2) => (v == null ? null : Number(v.toFixed(dp)));
  return {
    from: r.from, to: r.to, unit: "USD per day", spend_not_loaded: r.noSpend, bids_loaded: !r.noBids,
    total: { rotation: c(r.total.rotation), cost: c(r.total.cost), net: c(r.total.net), fix_deals: c(r.total.deals), possible_gain: c(r.total.gain), losing_sites: r.total.losing },
    bundles: r.bundles.filter((b) => !a.bundle || b.slug === a.bundle).map((b) => ({ bundle: b.slug, sites: b.sites, losing: b.losing, rotation: c(b.rotation), cost: c(b.cost), net: c(b.net), fix_deals: c(b.deals), possible_gain: c(b.gain) })),
    sites: sites.map((x) => ({ site: x.domain, rotation: c(x.rotation), cost: c(x.cost), cost_assumed: x.costAssumed, net: c(x.net), fix_deals: c(x.deals), possible_gain: c(x.gain),
      bids: x.bids.map((b) => ({ level: b.level, visits: Math.round(b.visits), earns_per_1000: c(b.value), bid: c(b.bid), set: c(b.next), move: b.move, why: b.why, effect: c(b.effect) })) })),
    formats: r.formats.filter((f) => !a.bundle || f.bundle === a.bundle).map((f) => ({ bundle: f.bundle, format: f.format, revenue: c(f.revenue), week_over_week_pct: c(f.delta, 1), sagged_by: f.cause, cpm: c(f.cpm, 4), target_cpm: c(f.target, 4), paid_on: f.targetSites, possible_gain: c(f.gain) })),
    findings: r.findings.filter((f) => mine.has(f.siteId)).map((f) => ({ kind: f.kind, site: f.domain, format: f.format, zones: f.zones, title: f.title, why: f.why, action: f.action, now: c(f.now, 4), target: c(f.target, 4), unit: f.unit, gain: c(f.gain) })),
  };
}

export async function getHypotheses(a: { status?: string; bundle?: string; site?: string; scope?: string }) {
  const siteIds = a.site ? [await siteId(a.site)] : a.bundle ? await bundleSites(a.bundle) : null;
  const bundle = a.bundle ? await appDb.bundle.findUnique({ where: { slug: a.bundle } }) : null;
  const rows = await appDb.hypothesis.findMany({
    where: { status: a.status ? (a.status.toUpperCase() as "TESTING") : { in: ["TESTING", "ACCEPTED"] }, ...(a.scope ? { scope: a.scope } : {}),
      ...(siteIds ? { OR: [{ siteId: { in: siteIds } }, ...(bundle ? [{ bundleId: bundle.id }] : [])] } : {}) },
    include: { site: { select: { domain: true } }, bundle: { select: { title: true } } },
    orderBy: [{ level: "desc" }, { impactMonth: { sort: "desc", nulls: "last" } }],
  });
  const base = process.env.APP_URL?.replace(/\/$/, "") ?? "";
  return rows.map((h) => ({ id: h.id, status: h.status, source: h.source, level: h.level, scope: h.scope, rule: h.ruleKey, site: h.site?.domain ?? null, bundle: h.bundle?.title ?? null,
    format: h.format, country: h.countryCode, title: h.title, hypothesis: h.hypothesis, impact_month: h.impactMonth == null ? null : Number(h.impactMonth), metric: h.metric,
    baseline: h.baseline == null ? null : Number(h.baseline), result: h.result == null ? null : Number(h.result), result_note: h.resultNote, evidence: plain(h.evidence),
    since: h.firstSeenAt.toISOString().slice(0, 10), accepted_at: h.acceptedAt?.toISOString().slice(0, 10) ?? null, closed_at: h.closedAt?.toISOString().slice(0, 10) ?? null, link: `${base}${h.link}` }));
}

/** The plan for the months ahead as /forecast «На месяцы вперёд» shows it (ADR 0020): this month, then `horizon` months. */
export async function getForecast(a: { horizon?: number; lookback?: number }) {
  const f = await monthsForecast(new Date().toISOString().slice(0, 10), parseLookback(String(a.lookback ?? "")), a.horizon ? parseHorizon(a.horizon) : undefined);
  const r = (v: number) => Math.round(v * 100) / 100;
  return {
    scenario: { horizon: f.horizon, mode: f.plan.mode, revenue_growth_pct: f.plan.revenueGrowth * 100, cost_growth_pct: f.plan.costGrowth * 100, include_drafts: f.plan.includeDrafts },
    pace_per_day: { rotation: r(f.pace.rotation), traffic_cost: r(f.pace.cost), days_used: f.pace.daysUsed },
    month_rate_per_day: { rotation: r(f.monthRate.rotation), traffic_cost: r(f.monthRate.cost) },
    current: f.current && { month: f.current.month, revenue: r(f.current.revenue), cost: r(f.current.cost), opex: r(f.current.opex), margin: r(f.current.margin), base_margin: r(f.current.baseMargin), actual_revenue: r(f.current.actualRevenue) },
    months: f.months.map((m) => ({ month: m.month, rotation: r(m.rotation), fix_deals: r(m.deals), draft_deals: r(m.draftDeals), plan_revenue: r(m.itemsRevenue), plan_cost: r(m.itemsCost), plan_saving: r(m.itemsSaving), base_margin: r(m.baseMargin), edited: { rotation: m.edited.rotation, traffic_cost: m.edited.trafficCost },
      revenue: r(m.revenue), traffic_cost: r(m.trafficCost), cost: r(m.cost), opex: r(m.opex), opex_carried: m.opexCarried, margin: r(m.margin), romi: m.romi == null ? null : r(m.romi), cum_margin: r(m.cumMargin),
      deals: m.dealLines.map((d) => ({ id: d.id, title: d.title, sites: d.sites, amount: r(d.amount), default_amount: r(d.defaultAmount), edited: d.edited, draft: d.draft, estimate: d.estimate })) })),
  };
}

/** The team's board (ADR 0021): tasks by column with who, what it moves and where; read only. */
export async function getTasks(a: { status?: string; assignee?: string; site?: string; period?: string }) {
  const siteId = a.site ? (await appDb.site.findUnique({ where: { domain: a.site } }))?.id ?? "-" : null;
  const board = await taskBoard({ assignee: a.assignee ?? null, siteId, period: a.period ?? null });
  return TASK_STATUSES.filter((s) => !a.status || s === a.status).flatMap((s) => board[s].map((t) => ({
    id: t.id, status: t.status, title: t.title, assignee: t.assignee, impact: t.impact, impact_month: t.impactMonth, priority: t.priority,
    site: t.site?.domain ?? null, format: t.format, advertiser: t.advertiser?.name ?? null, hypothesis: t.hypothesis?.title ?? null,
    start_date: t.startDate, due_date: t.dueDate, done_at: t.doneAt,
  })));
}


/** AdSpyglass cuts as they are stored in the raw store: account-level ones and one folder per site. */
export const RAW_CUTS = ["website", "spot", "date", "country", "network", "device", "traffic_source", "ad_type", "hour", "platform", "browser", "popunder_geo", "source_t12"] as const;
export type RawCut = (typeof RAW_CUTS)[number];
const RAW_MAX_ROWS = 300;

/**
 * A stored AdSpyglass response as ADOK sent it (the latest run of the day, or an earlier one): the
 * field names and the first rows. For checking the field mapping when the figures look wrong —
 * the facts in the views are derived from these rows (ADR 0005: the network side is spread by
 * predicted_income). Read only; the store holds responses, never requests or credentials.
 */
export async function getAsgRaw(a: { cut: RawCut; date: string; site?: string; run?: number; limit?: number }, raw: RawStore = rawStoreFromEnv()) {
  if (!RAW_CUTS.includes(a.cut)) throw new ToolError(`cut: один из ${RAW_CUTS.join(", ")}`);
  if (!ISO.test(a.date ?? "")) throw new ToolError("date: YYYY-MM-DD");
  let folder: string = a.cut;
  if (a.site) {
    const s = await appDb.site.findFirst({ where: { OR: [{ domain: a.site.toLowerCase() }, { id: a.site }] } });
    if (!s) throw new ToolError(`Сайт не найден: ${a.site}`);
    if (s.adsgSiteId == null) throw new ToolError(`У сайта ${s.domain} нет ID AdSpyglass`);
    folder = `${a.cut}/${s.adsgSiteId}`;
  } else if (a.cut !== "website" && a.cut !== "spot") {
    // Without a site: the account-level copy stored by asg:account (the day's total, traffic sources, ad networks).
    const account = ({ date: "date", traffic_source: "traffic_source", network: "adnetwork_squashed" } as Record<string, string>)[a.cut];
    if (!account) throw new ToolError(`Разрез ${a.cut} по аккаунту не хранится: укажите site`);
    folder = `account/${account}`;
  }
  const keys = await raw.list(`raw/adspyglass/${folder}/${a.date}/`);
  if (!keys.length) throw new ToolError(`Сырого ответа нет: ${folder} за ${a.date} (хранится 90 дней, у старых дней — только последний прогон)`);
  // keys are ordered by run id (cuid), so the last is the latest run; run = 1 is the earliest stored
  const key = a.run ? keys[Math.min(keys.length, Math.max(1, Math.floor(a.run))) - 1] : keys.at(-1)!;
  const body = await raw.get(key);
  const rows = Array.isArray(body) ? (body as Record<string, unknown>[]) : [];
  const limit = Math.min(RAW_MAX_ROWS, Math.max(1, Math.floor(a.limit ?? 50)));
  return {
    key, runs: keys.length, run: keys.indexOf(key) + 1, total_rows: rows.length,
    fields: [...new Set(rows.flatMap((r) => (r && typeof r === "object" ? Object.keys(r) : [])))],
    rows: Array.isArray(body) ? rows.slice(0, limit) : body, truncated: rows.length > limit,
  };
}

const RUN_STATUSES = ["running", "ok", "partial", "failed"];
const RUNS_MAX = 200;

/**
 * The run log as «Интеграции» shows it — every load, recalculation and report sent, with its window,
 * outcome and error text — and what the next digest tick would do right now. For finding out why a
 * day was not loaded or a report did not come: a tick that skips leaves no run, so the log alone
 * does not say. Read only: the digest is asked what is due, nothing is sent. Error texts carry what
 * a service answered, never a token (the senders scrub them).
 */
export async function getRuns(a: { source?: string; job?: string; status?: string; since?: string; limit?: number }, cfg: Config = config(), now = new Date()) {
  if (a.since != null && !ISO.test(a.since)) throw new ToolError("since: YYYY-MM-DD");
  if (a.status != null && !RUN_STATUSES.includes(a.status)) throw new ToolError(`status: один из ${RUN_STATUSES.join(", ")}`);
  const limit = Math.min(RUNS_MAX, Math.max(1, Math.floor(a.limit ?? 50)));
  const since = a.since ? new Date(`${a.since}T00:00:00Z`) : new Date(now.getTime() - 3 * 86_400_000);
  const rows = await appDb.ingestRun.findMany({
    where: { startedAt: { gte: since }, ...(a.source ? { source: a.source } : {}), ...(a.job ? { job: a.job } : {}), ...(a.status ? { status: a.status } : {}) },
    orderBy: { startedAt: "desc" }, take: limit + 1,
  });
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const day = yesterdayOf(now);
  const marks = await appDb.appSetting.findMany({ where: { key: { in: [...Object.values(TELEGRAM_SENT), ...Object.values(SLACK_SENT)] } } });
  const sent = (keys: Record<DigestKind, string>) => Object.fromEntries((Object.keys(keys) as DigestKind[]).flatMap((k) => {
    const v = marks.find((m) => m.key === keys[k])?.value;
    return v ? [[k, v]] : [];
  }));
  const say = (r: { skipped?: string; error?: string; due?: DigestKind[] }) => (r.due ? `к отправке: ${r.due.map((k) => REPORT_LABEL[k].toLowerCase()).join(", ")}` : r.skipped ?? r.error ?? "");
  const [tg, sl, ready, view] = [await digestTick(appDb, cfg, undefined, now, true), await slackTick(appDb, cfg, undefined, now, true), await digestReady(appDb, day), await telegramView(appDb, cfg).catch(() => null)];
  return {
    runs: rows.slice(0, limit).map((r) => ({ source: r.source, job: r.job, from: iso(r.dateFrom), to: iso(r.dateTo), status: r.status, requests: r.requests, rows: r.rowsUpsert,
      started_at: r.startedAt.toISOString(), finished_at: r.finishedAt ? r.finishedAt.toISOString() : null, error: r.error })),
    truncated: rows.length > limit,
    digest: { day, ready, hour_msk: view?.hour ?? null, telegram: { next: say(tg), sent: sent(TELEGRAM_SENT) }, slack: { next: say(sl), sent: sent(SLACK_SENT) } },
  };
}
