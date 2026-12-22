import { beforeEach, describe, expect, it } from "vitest";
import { buildNetwork } from "@tests/factories/network";
import { POST } from "@/app/api/mcp/route";
import { issueMcpToken } from "@/server/auth";
import { getAlerts, getDeals, getForecast, getNetworkMatrix, getPnl, getZones, queryTool } from "@/server/mcp/tools";
import { geoTable } from "@/server/queries/reports";
import { resetDb, testDb } from "./helpers";

const db = testDb();
beforeEach(async () => { await resetDb(); await buildNetwork(db); });
const P = { date_from: "2026-09-20", date_to: "2026-09-21" };

describe("MCP tools", () => {
  it("query runs over views as mcp_reader and enforces the limit", async () => {
    const r = await queryTool(db, "SELECT site_id, SUM(revenue) revenue FROM v_site_geo_daily GROUP BY 1 ORDER BY 1");
    expect(r.rows).toHaveLength(3);
    expect(r.rows[0]).toEqual({ site_id: "s1", revenue: 42 }); // 40 mediated + 2 own_deals, via-ASG deal not doubled
    const big = await queryTool(db, "SELECT * FROM v_site_geo_daily, generate_series(1, 200) g");
    expect([big.rows.length, big.truncated]).toEqual([1000, true]);
    await expect(queryTool(db, 'SELECT * FROM "FactCost"')).rejects.toThrow(/FactCost/);
  });

  it("the database role is the second line of defence", async () => {
    await expect(db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL ROLE mcp_reader");
      return tx.$queryRawUnsafe('SELECT * FROM "Site"');
    })).rejects.toThrow(/permission denied/);
  });

  it("get_pnl by country for a bundle equals the bundle page geo block", async () => {
    const bundle = await db.bundle.findUniqueOrThrow({ where: { slug: "jav" }, include: { sites: true } });
    const ui = await geoTable({ from: P.date_from, to: P.date_to }, { siteIds: bundle.sites.map((s) => s.siteId) }, 0);
    const mcp = (await getPnl({ ...P, group_by: "country", bundle: "jav" })) as { country: string; margin: number }[];
    const loss = (xs: { country: string; margin: number }[]) => xs.filter((x) => x.margin < 0).map((x) => [x.country, x.margin]).sort();
    expect(loss(mcp)).toEqual(loss(ui));
    expect(loss(mcp)).toEqual([["JP", -6]]); // 2 sites × 2 days × (10 − 12) + own_deals 2
  });

  it("get_pnl validates input and groups", async () => {
    await expect(getPnl({ date_from: "bad", date_to: "2026-09-21", group_by: "site" })).rejects.toThrow(/YYYY/);
    await expect(getPnl({ ...P, group_by: "site", bundle: "nope" })).rejects.toThrow(/Бандл/);
    await expect(getPnl({ ...P, group_by: "device" })).rejects.toThrow(/site/);
    const sites = await getPnl({ ...P, group_by: "site" });
    expect(sites.map((s) => (s as { site: string }).site).sort()).toEqual(["one.test", "three.test", "two.test"]);
    expect((await getPnl({ ...P, group_by: "bundle" })).length).toBe(2);
    expect((await getPnl({ ...P, group_by: "device", site: "one.test" }))[0]).toMatchObject({ device: "DESKTOP" });
  });

  it("network matrix, zones, alerts, deals", async () => {
    const m = await getNetworkMatrix({ site: "one.test", ...P });
    expect(m.map((x) => x.network)).toContain("own_deals");
    expect(m[0].note).toMatch(/по сайту целиком/);
    expect((await getPnl({ ...P, group_by: "site", site: "one.test" }))[0]).toMatchObject({ opex: 0, margin_after_opex: 42 - 34 }); // $40 + $2 own deal, cost $24 + $10
    const z = await getZones({ site: "one.test", ...P });
    expect(z[0]).toMatchObject({ zone: "Banners_Footer_A", view_rate: 0.1, invisible: true }); // 6000 views / 60000 imps
    await db.alert.create({ data: { rule: "loss_geo", entityKey: "s1:JP", level: "CRITICAL", title: "t", message: "m", link: "/sites/one.test", siteId: "s1", moneyAtRisk: "4", payload: {} } });
    expect(await getAlerts({ bundle: "hentai" })).toEqual([]);
    expect(await getAlerts({ site: "one.test" })).toHaveLength(1);
    const deals = await getDeals({ ...P });
    expect(deals.map((d) => d.deal).sort()).toEqual(["Own popunder", "Sponsor banner"]);
    // The terms a deal is counted by: without them a wrong date or billing period cannot be seen from outside (22 Dec 2026).
    expect(deals.find((d) => d.deal === "Sponsor banner")).toMatchObject({ starts_at: "2026-09-20", ends_at: null, billing_period: "MONTH", geo: "все гео", accrues_over_term: null });
    await db.deal.update({ where: { id: (await db.deal.findFirstOrThrow({ where: { title: "Sponsor banner" } })).id }, data: { paymentBasis: "FLAT_PERIOD", price: "1500", startsAt: new Date("2026-12-24"), endsAt: new Date("2026-12-31") } });
    expect((await getDeals({ advertiser: "acme" })).find((d) => d.deal === "Sponsor banner")).toMatchObject({ ends_at: "2026-12-31", accrues_over_term: 387.1 });
    // The plan ahead from the real today: the factory's days are long past, so no pace and no months — but the shape is there.
    const fc = await getForecast({ horizon: 3 });
    expect(fc.scenario).toMatchObject({ horizon: 3, revenue_growth_pct: 0, include_drafts: false });
    expect(fc.pace_per_day.days_used).toBe(0); expect(fc.months).toEqual([]);
  });
});

describe("get_asg_raw", () => {
  it("returns the latest stored response of a cut with its field names; per-site cuts by the site's ADOK id; an earlier run on request", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const { LocalRawStore, rawKey } = await import("@/server/ingest/raw-store");
    const { getAsgRaw } = await import("@/server/mcp/tools");
    const raw = new LocalRawStore(mkdtempSync(path.join(tmpdir(), "raw-")));
    const site = await db.site.findFirstOrThrow({ where: { adsgSiteId: { not: null } } });
    await raw.put(rawKey("adspyglass", "website", "2026-12-08", "run1"), [{ name: "1. one.test", hits: 5, broker_income: 1 }]);
    await raw.put(rawKey("adspyglass", "website", "2026-12-08", "run2"), [{ name: "1. one.test", hits: 9, broker_income: 2, income: 3 }, { name: "2. two.test", hits: 1 }]);
    await raw.put(rawKey("adspyglass", `ad_type/${site.adsgSiteId}`, "2026-12-08", "run2"), [{ name: "Popunder", predicted_income: 0.4 }]);

    const latest = await getAsgRaw({ cut: "website", date: "2026-12-08", limit: 1 }, raw);
    expect(latest).toMatchObject({ runs: 2, run: 2, total_rows: 2, truncated: true, fields: ["name", "hits", "broker_income", "income"], rows: [{ name: "1. one.test", hits: 9, broker_income: 2, income: 3 }] });
    expect((await getAsgRaw({ cut: "website", date: "2026-12-08", run: 1 }, raw)).rows).toEqual([{ name: "1. one.test", hits: 5, broker_income: 1 }]);
    expect((await getAsgRaw({ cut: "ad_type", date: "2026-12-08", site: site.domain }, raw)).rows).toEqual([{ name: "Popunder", predicted_income: 0.4 }]);

    // Without a site a per-site cut is read from the account-level copy (asg:account), when there is one.
    await expect(getAsgRaw({ cut: "ad_type", date: "2026-12-08" }, raw)).rejects.toThrow("по аккаунту не хранится");
    await raw.put(rawKey("adspyglass", "account/traffic_source", "2026-12-08", "run3"), [{ name: "Tubetraffic", broker_income: 360 }]);
    await raw.put(rawKey("adspyglass", "account/adnetwork_squashed", "2026-12-08", "run3"), [{ name: "ExoClick", broker_income: 50 }]);
    await raw.put(rawKey("adspyglass", "account/date", "2026-12-08", "run3"), [{ name: "2026-12-08", broker_income: 436.47 }]);
    expect((await getAsgRaw({ cut: "traffic_source", date: "2026-12-08" }, raw)).rows).toEqual([{ name: "Tubetraffic", broker_income: 360 }]);
    expect((await getAsgRaw({ cut: "network", date: "2026-12-08" }, raw)).rows).toEqual([{ name: "ExoClick", broker_income: 50 }]);
    expect((await getAsgRaw({ cut: "date", date: "2026-12-08" }, raw)).rows).toEqual([{ name: "2026-12-08", broker_income: 436.47 }]);
    await expect(getAsgRaw({ cut: "website", date: "2026-12-01" }, raw)).rejects.toThrow("Сырого ответа нет");
    await expect(getAsgRaw({ cut: "country", date: "2026-12-08", site: "nope.test" }, raw)).rejects.toThrow("Сайт не найден");
    await expect(getAsgRaw({ cut: "../secrets" as never, date: "2026-12-08" }, raw)).rejects.toThrow("cut:");
    await expect(getAsgRaw({ cut: "website", date: "2026-12-08/../.." }, raw)).rejects.toThrow("date:");
  });
});

describe("get_runs", () => {
  it("the run log newest first, filtered by source, job, status and start — and what the next digest tick would do, without sending", async () => {
    const { getRuns } = await import("@/server/mcp/tools");
    const { config } = await import("@/server/config");
    const { saveTelegramToken, saveTelegramSettings, DIGEST_SENT_KEY } = await import("@/server/services/telegram");
    const cfg = config({ APP_SECRET: "test-secret" });
    const D = (x: string) => new Date(`${x}T00:00:00Z`);
    const run = (source: string, job: string, status: string, at: string, error: string | null = null) => db.ingestRun.create({ data: { source, job, status, error,
      dateFrom: D("2026-09-14"), dateTo: D("2026-09-20"), startedAt: new Date(at), finishedAt: status === "running" ? null : new Date(at), requests: 3, rowsUpsert: 7 } });
    await run("adspyglass", "asg:sites", "ok", "2026-09-10T04:00:00Z");
    await run("adspyglass", "asg:totals", "running", "2026-09-21T05:05:00Z");
    await run("telegram", "digest", "ok", "2026-09-21T06:00:00Z");
    await run("telegram", "digest:week", "failed", "2026-09-21T06:00:05Z", "Telegram: Bad Request: message is too long");
    await run("slack", "digest:week", "ok", "2026-09-21T06:00:09Z");
    const now = new Date("2026-09-21T06:10:00Z"); // Monday; yesterday is Sunday 09-20, the factory's day with countries

    const all = await getRuns({}, cfg, now);
    expect(all.runs.map((r) => `${r.source} ${r.job} ${r.status}`)).toEqual(["slack digest:week ok", "telegram digest:week failed", "telegram digest ok", "adspyglass asg:totals running"]); // the last three days
    expect(all.runs[1]).toEqual({ source: "telegram", job: "digest:week", from: "2026-09-14", to: "2026-09-20", status: "failed", requests: 3, rows: 7,
      started_at: "2026-09-21T06:00:05.000Z", finished_at: "2026-09-21T06:00:05.000Z", error: "Telegram: Bad Request: message is too long" });
    expect(all.runs[3].finished_at).toBeNull();
    expect(all.truncated).toBe(false);
    expect((await getRuns({ source: "telegram", status: "failed" }, cfg, now)).runs.map((r) => r.job)).toEqual(["digest:week"]);
    expect((await getRuns({ job: "digest:week" }, cfg, now)).runs).toHaveLength(2);
    expect((await getRuns({ since: "2026-09-01", source: "adspyglass" }, cfg, now)).runs.map((r) => r.job)).toEqual(["asg:totals", "asg:sites"]);
    expect(await getRuns({ limit: 2 }, cfg, now)).toMatchObject({ truncated: true, runs: [{ source: "slack" }, { source: "telegram" }] });
    await expect(getRuns({ since: "yesterday" }, cfg, now)).rejects.toThrow("since:");
    await expect(getRuns({ status: "broken" }, cfg, now)).rejects.toThrow("status:");

    // The digest: nothing is connected — both channels say so; the day and whether its data is in.
    expect(all.digest).toEqual({ day: "2026-09-20", ready: false, hour_msk: null,
      telegram: { next: "Telegram не подключён (Настройки → Интеграции)", sent: {} }, slack: { next: "Slack не подключён", sent: {} } });
    // Telegram connected, the hour has come, the data is in: on a Monday the day and the week are due. Asking does not send.
    const tg = (async () => Response.json({ ok: true, result: { username: "tubestat_bot" } })) as unknown as typeof fetch;
    await saveTelegramToken(db, cfg, "123456789:AAtesttokentesttokentesttokentest_x", tg as never);
    await saveTelegramSettings(db, { chatId: "4242", chatTitle: "Alex G", hour: 9, minAmount: 30, enabled: true });
    expect((await getRuns({}, cfg, new Date("2026-09-21T05:30:00Z"))).digest.telegram.next).toBe("сводка за 2026-09-20 — в 9:00 МСК");
    expect((await getRuns({}, cfg, now)).digest).toMatchObject({ ready: false, hour_msk: 9, telegram: { next: "сводка ждёт данные за 2026-09-20" } });
    await db.ingestRun.create({ data: { source: "derive", job: "derive", status: "ok", dateFrom: D("2026-09-17"), dateTo: D("2026-09-20"), startedAt: new Date("2026-09-21T04:45:00Z") } });
    expect((await getRuns({}, cfg, now)).digest).toMatchObject({ ready: true, telegram: { next: "к отправке: сводка за вчера, отчёт за неделю", sent: {} } });
    await db.appSetting.create({ data: { key: DIGEST_SENT_KEY, value: "2026-09-20" } });
    expect((await getRuns({}, cfg, now)).digest.telegram).toEqual({ next: "к отправке: отчёт за неделю", sent: { day: "2026-09-20" } });
    expect(await db.ingestRun.count({ where: { source: "telegram" } })).toBe(2); // nothing was sent or logged by asking
    expect(await db.appSetting.findUnique({ where: { key: "telegram_weekly_sent" } })).toBeNull();
  });
});

describe("MCP route", () => {
  const rpc = (body: unknown, token?: string) => POST(new Request("http://t/api/mcp", {
    method: "POST", body: JSON.stringify(body),
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}) },
  }));

  it("rejects without a token", async () => {
    expect((await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(401);
    expect((await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "wrong")).status).toBe(401);
  });

  it("lists tools and calls one with a valid token", async () => {
    const token = await issueMcpToken(db);
    const init = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }, token);
    expect(init.status).toBe(200);
    expect((await init.json()).result.instructions).toContain("rev_per_1k_loads");
    const list = await (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }, token)).json();
    expect(list.result.tools.map((t: { name: string }) => t.name).sort()).toEqual(["get_alerts", "get_analysis", "get_asg_raw", "get_deals", "get_forecast", "get_hypotheses", "get_network_matrix", "get_pnl", "get_runs", "get_tasks", "get_zones", "query"]);
    expect(list.result.tools.find((t: { name: string }) => t.name === "query").description).toContain("v_site_geo_daily(");
    const call = await (await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "query", arguments: { sql: 'SELECT * FROM "Site"' } } }, token)).json();
    expect(call.result.isError).toBe(true);
    expect(call.result.content[0].text).toContain("недоступная таблица");
  });
});
