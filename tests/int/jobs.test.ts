import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { buildNetwork } from "@tests/factories/network";
import { config } from "@/server/config";
import { DEFAULT_PLAN } from "@/server/ingest/adspyglass/plan";
import { runJob, windowFor } from "@/server/jobs/handlers";
import { LocalRawStore } from "@/server/ingest/raw-store";
import { pauseAsg } from "@/server/ingest/run";
import { asgUrl } from "../asg-form";
import { resetDb, testDb } from "./helpers";

const db = testDb();
const raw = new LocalRawStore(mkdtempSync(path.join(tmpdir(), "raw-")));
const today = "2026-09-22";

beforeEach(async () => {
  await resetDb();
  await buildNetwork(db);
});

describe("job handlers", () => {
  it("windows", () => {
    const cfg = config({});
    // The hourly totals read yesterday and today (a finished day keeps growing in AdSpyglass, ADR 0026); the night restates the plan's days.
    expect(windowFor("asg:totals", { db, cfg, raw, today }, {})).toEqual({ from: "2026-09-21", to: "2026-09-22" });
    expect(windowFor("asg:sites", { db, cfg, raw, today }, {})).toEqual({ from: "2026-09-19", to: "2026-09-21" });
    const plan = { cuts: DEFAULT_PLAN.cuts, restateDays: 2 };
    expect(windowFor("asg:sites", { db, cfg, raw, today }, {}, plan)).toEqual({ from: "2026-09-20", to: "2026-09-21" });
    expect(windowFor("derive", { db, cfg, raw, today }, {})).toEqual({ from: "2026-09-18", to: "2026-09-21" });
    expect(windowFor("metrika", { db, cfg, raw, today }, { from: "2026-09-01", to: "2026-09-02" })).toEqual({ from: "2026-09-01", to: "2026-09-02" });
  });

  it("asg:account stores the account-level cuts of the last two days and says how far the cabinet total is from the sum over sites (2026-12-09: $436 against $400)", async () => {
    const { SCHEDULES } = await import("@/server/jobs/handlers");
    expect(SCHEDULES).toContainEqual({ name: "asg:account", pattern: "50 3 * * *", queue: "asg" });
    const cfg = config({ ASG_AUTH_EMAIL: "e", ASG_AUTH_TOKEN: "t", ASG_MIN_INTERVAL_MS: "0" });
    expect(windowFor("asg:account", { db, cfg, raw, today }, {})).toEqual({ from: "2026-09-20", to: "2026-09-21" });
    const store = new LocalRawStore(mkdtempSync(path.join(tmpdir(), "raw-")));
    const [sites] = await db.$queryRaw<{ r: number }[]>`SELECT SUM("revenueReported")::float8 r FROM "FactRevenueGeo" WHERE date = '2026-09-21'`;
    const urls: URL[] = [];
    const fetchImpl = (async (u: URL | string, init?: RequestInit) => {
      const url = asgUrl(u, init); urls.push(url);
      const g = url.searchParams.get("group_by"), day = url.searchParams.get("from");
      // the 21st: the account earned 10% more than the sites add up to; the 20th matches
      const total = day === "2026-09-21" ? sites.r * 1.1 : null;
      if (g === "date") return new Response(JSON.stringify(total == null ? [] : [{ name: day, hits: 100, broker_income: total }]));
      if (g === "traffic_source") return new Response(JSON.stringify([{ name: "Tubetraffic", hits: 90, broker_income: 5 }, { name: "Direct", hits: 10, broker_income: 1 }]));
      return new Response(JSON.stringify([{ name: "ExoClick", hits: 100, broker_income: 6 }]));
    }) as typeof fetch;
    const r = await runJob("asg:account", { db, cfg, raw: store, today, fetchImpl }, {});
    expect(r.status).toBe("partial");
    const run = await db.ingestRun.findFirstOrThrow({ where: { job: "asg:account" } });
    expect(run.error).toMatch(/^21\.09: в кабинете \$[\d.]+, по сайтам \$[\d.]+ — 9\.1% выручки не привязано к сайтам$/);
    // the 20th has no account total to compare with: nothing is said about it
    expect(urls).toHaveLength(6); // three cuts × two days
    expect(urls.every((u) => !u.searchParams.has("platforms_ids[]"))).toBe(true); // the whole account
    expect([...new Set(urls.map((u) => u.searchParams.get("group_by")))].sort()).toEqual(["adnetwork_squashed", "date", "traffic_source"]);
    expect((await store.list("raw/adspyglass/account/")).map((k) => k.split("/").slice(3, 5).join("/")).sort()).toEqual(
      ["adnetwork_squashed/2026-09-20", "adnetwork_squashed/2026-09-21", "date/2026-09-20", "date/2026-09-21", "traffic_source/2026-09-20", "traffic_source/2026-09-21"]);
    expect(run.rowsUpsert).toBe(7);
  });

  it("raw:prune runs nightly as its own IngestRun and reports what it deleted", async () => {
    const { rawKey } = await import("@/server/ingest/raw-store");
    const { SCHEDULES } = await import("@/server/jobs/handlers");
    expect(SCHEDULES).toContainEqual({ name: "raw:prune", pattern: "30 5 * * *", queue: "main" });
    const store = new LocalRawStore(mkdtempSync(path.join(tmpdir(), "raw-")));
    await store.put(rawKey("adspyglass", "website", "2026-01-01", "c1"), {});
    await store.put(rawKey("adspyglass", "website", "2026-09-21", "c1"), {});
    expect((await runJob("raw:prune", { db, cfg: config({}), raw: store, today })).status).toBe("ok");
    expect(await db.ingestRun.findFirstOrThrow({ where: { job: "raw:prune" } })).toMatchObject({ source: "raw", status: "ok", rowsUpsert: 1 });
    expect(await store.list("raw/")).toEqual([rawKey("adspyglass", "website", "2026-09-21", "c1")]);
  });

  it("skips unconfigured sources and a paused AdSpyglass without sending requests", async () => {
    let calls = 0;
    const fetchImpl = (async () => { calls++; return new Response("[]"); }) as typeof fetch;
    expect((await runJob("asg:totals", { db, cfg: config({}), raw, today, fetchImpl })).status).toBe("skipped");
    expect((await runJob("metrika", { db, cfg: config({}), raw, today, fetchImpl })).skipped).toContain("Метрика не подключена");
    await pauseAsg(db, 60, "тест");
    const cfg = config({ ASG_AUTH_EMAIL: "e", ASG_AUTH_TOKEN: "t" });
    expect((await runJob("asg:totals", { db, cfg, raw, today, fetchImpl })).skipped).toContain("паузе");
    expect(calls).toBe(0);
  });

  it("asg:totals sends one request per day and respects the daily budget", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (u: URL | string) => { urls.push(String(u)); return new Response(JSON.stringify([{ name: "1. one.test", hits: 1, broker_income: 1 }])); }) as typeof fetch;
    const cfg = config({ ASG_AUTH_EMAIL: "e", ASG_AUTH_TOKEN: "t", ASG_MIN_INTERVAL_MS: "0", ASG_DAILY_BUDGET: "1" });
    const r = await runJob("asg:totals", { db, cfg, raw, today, fetchImpl }, { from: "2026-09-21", to: "2026-09-22" }); // two days, budget for one
    expect(urls).toHaveLength(1);
    expect(r.status).toBe("failed");
    expect(r.error).toContain("бюджет");
  });

  it("derive recalculates costs, forecasts deals and evaluates alerts", async () => {
    await db.costRate.create({ data: { sourceSlug: "tubecrown", rateModel: "CPU", rate: "0.012", validFrom: new Date("2026-01-01T00:00:00Z") } });
    const r = await runJob("derive", { db, cfg: config({}), raw, today }, {});
    expect(r.status).toBe("ok");
    const run = await db.ingestRun.findFirstOrThrow({ where: { source: "derive" } });
    expect(run.rowsUpsert).toBeGreaterThan(0);
    expect(await db.alert.count({ where: { rule: "loss_geo" } })).toBeGreaterThan(0);
  });

  it("a week-long skip of the per-site cuts shows as partial, never as ok", async () => {
    const { FILTER_IGNORED_KEY } = await import("@/server/ingest/adspyglass/ingest");
    await db.appSetting.create({ data: { key: FILTER_IGNORED_KEY, value: "AdSpyglass игнорирует website_id (test)" } });
    const fetchImpl = (async () => new Response("[]")) as typeof fetch;
    const cfg = config({ ASG_AUTH_EMAIL: "e", ASG_AUTH_TOKEN: "t", ASG_MIN_INTERVAL_MS: "0" });
    const r = await runJob("asg:sites", { db, cfg, raw, today, fetchImpl }, {});
    expect(r.status).toBe("partial");
    const run = await db.ingestRun.findFirstOrThrow({ where: { job: "asg:sites" }, orderBy: { startedAt: "desc" } });
    expect(run.error).toContain("пропущено");
  });

  it("geo:reprocess rewrites XX rows from raw after mapping, without API calls", async () => {
    const date = "2026-09-20";
    const s1 = await db.site.findUniqueOrThrow({ where: { id: "s1" } });
    const runId = "rp1";
    await raw.put(`raw/adspyglass/country/${s1.adsgSiteId}/${date}/${runId}.json`, [{ name: "Atlantis", hits: 10, impressions: 5, broker_income: 4 }]);
    await db.countryAlias.create({ data: { source: "adspyglass", raw: "Atlantis", countryCode: "GR" } });
    let calls = 0;
    const fetchImpl = (async () => { calls++; return new Response("[]"); }) as typeof fetch;
    const r = await runJob("geo:reprocess", { db, cfg: config({}), raw, today, fetchImpl });
    expect(r.status).toBe("ok");
    const gr = await db.factRevenueGeo.findMany({ where: { siteId: "s1", date: new Date(`${date}T00:00:00Z`), countryCode: "GR" } });
    expect(gr.map((x) => Number(x.revenueReported))).toEqual([4]);
    expect(calls).toBe(0);
  });
});

describe("asg:backfill", () => {
  // Factory sites s1..s3 have adsgSiteId 1..3; one day = 1 + 8 × 3 = 25 requests (the default plan: eight per-site cuts, zones per site).
  // The backfill keeps the plan's own reserve: 3 nights × 25 + 48 hourly + 30 margin = 153.
  const fakeApi = (() => {
    const fetchImpl = (async (u: URL | string, init?: RequestInit) => {
      const url = asgUrl(u, init), g = url.searchParams.get("group_by"), site = url.searchParams.get("platforms_ids[]");
      if (g === "website") return new Response(JSON.stringify([1, 2, 3].map((i) => ({ name: `${i}. ${["one", "two", "three"][i - 1]}.test`, hits: 1000, broker_income: 10, predicted_income: 10 }))));
      if (g === "country") return new Response(JSON.stringify([{ name: "Japan", iso: "JP", hits: 1000, broker_income: 10, predicted_income: 10 }]));
      if (g === "adnetwork_squashed") return new Response(JSON.stringify([{ name: "AdPulsar", hits: 1000, broker_income: 10 }]));
      if (g === "device") return new Response(JSON.stringify([{ name: "Desktop", hits: 1000, impressions: 500, broker_income: 10, predicted_income: 10 }]));
      if (g === "traffic_source") return new Response(JSON.stringify([{ name: "TubeCrown", hits: 1000, broker_income: 4 }, { name: "Direct", hits: 0, broker_income: 6 }]));
      if (g === "ad_type") return new Response(JSON.stringify([{ name: "Popunder", hits: 1000, impressions: 500, requests: 900, fill_rate: 50, broker_income: 10, predicted_income: 10 }]));
      if (g === "spot") return new Response(JSON.stringify([{ name: `49${site ?? "1"}. Footer (${["one", "two", "three"][Number(site ?? 1) - 1]}.test)`, hits: 100, broker_income: 1 }]));
      if (g === "hour") return new Response(JSON.stringify([{ name: "13:00", hits: 600, broker_income: 6 }, { name: "14:00", hits: 400, broker_income: 4 }]));
      if (g === "platform") return new Response(JSON.stringify([{ name: "Android", hits: 700, broker_income: 7 }, { name: "Windows", hits: 300, broker_income: 3 }]));
      return new Response("[]");
    }) as typeof fetch;
    return fetchImpl;
  })();
  const cfg = (budget: number) => config({ ASG_AUTH_EMAIL: "e", ASG_AUTH_TOKEN: "t", ASG_MIN_INTERVAL_MS: "0", ASG_DAILY_BUDGET: String(budget) });
  const RESERVE = 3 * 25 + 48 + 30;

  it("ingests the newest pending days that fit the budget minus the reserve, stops, continues next day and finishes with derive", async () => {
    const ctx = { db, cfg: cfg(RESERVE + 25 * 2 + 1), raw, today, fetchImpl: fakeApi };
    expect((await runJob("asg:backfill", ctx, {})).skipped).toContain("нечего"); // no window set: the half-hourly tick is a no-op
    const r1 = await runJob("asg:backfill", ctx, { from: "2026-09-01", to: "2026-09-03" });
    expect(r1.status).toBe("partial"); // stopped on the budget with one day left
    const { readBackfill } = await import("@/server/jobs/backfill");
    let s = (await readBackfill(db))!;
    expect(s.done).toEqual(["2026-09-03", "2026-09-02"]);
    expect(s.pending).toEqual(["2026-09-01"]);
    expect(s.lastStop).toContain("бюджет");
    expect((await runJob("asg:backfill", ctx, {})).status).toBe("partial"); // same day: nothing fits, stops at once without requests
    expect((await db.ingestRun.findFirstOrThrow({ where: { job: "asg:backfill" }, orderBy: { startedAt: "desc" } })).requests).toBe(0);
    const run = await db.ingestRun.findFirstOrThrow({ where: { job: "asg:backfill" }, orderBy: { startedAt: "asc" } });
    expect([run.dateFrom.toISOString().slice(0, 10), run.dateTo.toISOString().slice(0, 10), run.requests]).toEqual(["2026-09-02", "2026-09-03", 50]);
    expect(await db.factRevenueGeo.count({ where: { date: new Date("2026-09-03T00:00:00Z"), countryCode: "JP" } })).toBe(3);
    expect(await db.factRevenueFormat.count({ where: { date: new Date("2026-09-03T00:00:00Z"), format: "POPUNDER", requests: 900 } })).toBe(3); // the ad_type cut per site
    expect(await db.factRevenueHour.count({ where: { date: new Date("2026-09-03T00:00:00Z"), hour: 13 } })).toBe(3);
    expect(await db.factRevenueTech.count({ where: { date: new Date("2026-09-03T00:00:00Z"), kind: "PLATFORM", name: "Android" } })).toBe(3);
    expect(await db.factRevenueZone.count({ where: { date: new Date("2026-09-03T00:00:00Z") } })).toBe(3); // zones per site: one per site
    expect(await db.factCost.count({ where: { date: new Date("2026-09-03T00:00:00Z"), origin: "ASG" } })).toBe(3); // TubeCrown cost per site
    // Next UTC day: the budget counter is fresh, the last day lands and derive runs over the window.
    await db.appSetting.deleteMany({ where: { key: { startsWith: "asg_requests:" } } });
    const r2 = await runJob("asg:backfill", ctx, {}); // the scheduled tick picks the stored window up
    expect(r2.status).toBe("ok");
    s = (await readBackfill(db))!;
    expect([s.pending, s.done.length]).toEqual([[], 3]);
    expect(await db.ingestRun.count({ where: { source: "derive" } })).toBe(1);
    expect((await runJob("asg:backfill", ctx, {})).skipped).toContain("нечего");
  });

  it("planCatchUp queues the days of the month without a country cut as core then full, newest first, and yields to a running backfill", async () => {
    const { planCatchUp, readBackfill, startBackfill, cancelBackfill } = await import("@/server/jobs/backfill");
    // Factory data: JP/US rows on 09-20 and 09-21. Totals-only day 09-22 has just ZZ.
    const s1 = await db.site.findFirstOrThrow();
    const net = await db.network.findFirstOrThrow({ where: { slug: { not: "own_deals" } } });
    await db.factRevenueGeo.create({ data: { date: new Date("2026-09-22T00:00:00Z"), siteId: s1.id, networkId: net.id, countryCode: "ZZ", device: "DESKTOP", pageLoads: 1, revenueReported: "1" } });
    expect(await planCatchUp(db, "2026-09-23")).toEqual([...Array.from({ length: 19 }, (_, i) => `2026-09-${String(i + 1).padStart(2, "0")}`), "2026-09-22"]);
    const s = (await readBackfill(db))!;
    expect([s.from, s.to, s.mode, s.stage, s.then, s.pending[0], s.pending.at(-1)]).toEqual(["2026-09-01", "2026-09-22", "core", 1, { mode: "full", skip: [] }, "2026-09-22", "2026-09-01"]);
    expect(await planCatchUp(db, "2026-09-23")).toEqual([]); // already pending: no second plan
    await cancelBackfill(db);
    await startBackfill(db, { from: "2026-09-10", to: "2026-09-12" });
    expect(await planCatchUp(db, "2026-09-23")).toEqual([]); // a backfill set by hand is left alone
    await cancelBackfill(db);
    expect(await planCatchUp(db, "2026-09-01")).toEqual([]); // the 1st: nothing before today
  });

  it("core: website + countries, networks, traffic sources per site and the cost; then derive, then stage 2 with the remaining cuts over the same window in the same job", async () => {
    const groups: string[] = [];
    const fetchImpl = (async (u: URL | string, init?: RequestInit) => { groups.push(asgUrl(u, init).searchParams.get("group_by") ?? ""); return fakeApi(u, init); }) as typeof fetch;
    const ctx = { db, cfg: cfg(1_000_000), raw, today, fetchImpl };
    const { readBackfill, requestsPerDay } = await import("@/server/jobs/backfill");
    expect(requestsPerDay(3, "core")).toBe(1 + 3 * 3);
    const r1 = await runJob("asg:backfill", ctx, { from: "2026-09-02", to: "2026-09-03", mode: "core" });
    expect(r1.status).toBe("ok");
    expect(new Set(groups.slice(0, 2 * (1 + 3 * 3)))).toEqual(new Set(["website", "country", "adnetwork_squashed", "traffic_source"]));
    const D3 = new Date("2026-09-03T00:00:00Z");
    expect(await db.factRevenueGeo.count({ where: { date: D3, countryCode: "JP" } })).toBe(3); // money per site
    expect(await db.factCost.count({ where: { date: D3, origin: "ASG" } })).toBe(3); // traffic purchase cost per site
    // Stage 2 follows in the same job: its own IngestRun, the remaining cuts and zones, a second derive.
    expect(groups).toContain("ad_type");
    expect(await db.factRevenueZone.count({ where: { date: D3 } })).toBe(3);
    const runs = await db.ingestRun.findMany({ where: { job: "asg:backfill" }, orderBy: { startedAt: "asc" } });
    expect(runs.map((r) => [r.status, r.requests])).toEqual([["ok", 2 * (1 + 3 * 3)], ["ok", 2 * (1 + 8 * 3)]]);
    expect(await db.ingestRun.count({ where: { source: "derive" } })).toBe(2); // money, cost, deals and alerts right after stage 1, then again
    const s = (await readBackfill(db))!;
    expect([s.mode, s.stage, s.pending, s.done.length]).toEqual(["full", 2, [], 2]);
    expect((await runJob("asg:backfill", ctx, {})).skipped).toContain("нечего"); // no stage 3
  });

  it("speed «max»: days in parallel, both stages in one job; a 429 steps the speed down and pauses the queue for an hour", async () => {
    const { setAsgSpeed, asgSpeed, asgPause } = await import("@/server/ingest/run");
    const { readBackfill } = await import("@/server/jobs/backfill");
    await setAsgSpeed(db, "max");
    expect(await asgSpeed(db, 5000)).toEqual({ preset: "max", intervalMs: 250, parallel: 8 });
    let active = 0, peak = 0;
    const slow = (async (u: URL | string, init?: RequestInit) => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 5)); active--; return fakeApi(u, init); }) as typeof fetch;
    const fast = config({ ASG_AUTH_EMAIL: "e", ASG_AUTH_TOKEN: "t", ASG_MIN_INTERVAL_MS: "0", ASG_DAILY_BUDGET: "0" });
    // max starts requests 250 ms apart: patched to 0 here so the test stays fast.
    const { SPEEDS } = await import("@/server/ingest/run");
    const saved = SPEEDS.max.intervalMs;
    SPEEDS.max.intervalMs = 0;
    try {
      const r = await runJob("asg:backfill", { db, cfg: fast, raw, today, fetchImpl: slow }, { from: "2026-09-01", to: "2026-09-04", mode: "core" });
      expect(r.status).toBe("ok");
      expect(peak).toBeGreaterThan(1); // several days at once
      expect((await readBackfill(db))!).toMatchObject({ mode: "full", stage: 2, pending: [] });
      expect(await db.factRevenueGeo.count({ where: { date: { gte: new Date("2026-09-01T00:00:00Z"), lte: new Date("2026-09-04T00:00:00Z") }, countryCode: "JP" } })).toBe(4 * 3);
      // ADOK answers 429: the speed drops one step and the queue pauses; the days stay pending for the next tick.
      const limited = (async () => new Response("slow down", { status: 429 })) as unknown as typeof fetch;
      await runJob("asg:backfill", { db, cfg: fast, raw, today, fetchImpl: limited }, { from: "2026-08-20", to: "2026-08-21", mode: "core" });
      expect((await asgSpeed(db, 5000)).preset).toBe("fast");
      expect((await asgPause(db))?.reason).toContain("429");
      expect((await readBackfill(db))!.pending).toHaveLength(2);
    } finally { SPEEDS.max.intervalMs = saved; }
  });

  it("planCatchUp turns a full catch-up saved before the stages (no origin) into core for its pending days, then full for them; a manual full is left alone", async () => {
    const { planCatchUp, readBackfill, saveBackfill, nextStage, startBackfill, cancelBackfill } = await import("@/server/jobs/backfill");
    const t = new Date().toISOString();
    await saveBackfill(db, { from: "2026-09-04", to: "2026-09-08", mode: "full", pending: ["2026-09-06", "2026-09-05", "2026-09-04"], done: ["2026-09-08", "2026-09-07"], failed: [], startedAt: t, updatedAt: t });
    expect(await planCatchUp(db, "2026-09-16")).toEqual(["2026-09-04", "2026-09-05", "2026-09-06"]);
    const s = (await readBackfill(db))!;
    expect([s.mode, s.stage, s.origin, s.pending, s.done, s.then]).toEqual(["core", 1, "catchup", ["2026-09-06", "2026-09-05", "2026-09-04"], [], { mode: "full", skip: ["2026-09-08", "2026-09-07"] }]);
    const next = (await nextStage(db, { ...s, pending: [], done: s.pending }))!;
    expect([next.mode, next.stage, next.pending, next.done]).toEqual(["full", 2, ["2026-09-06", "2026-09-05", "2026-09-04"], ["2026-09-08", "2026-09-07"]]);
    await cancelBackfill(db);
    await startBackfill(db, { from: "2026-09-10", to: "2026-09-12" });
    expect(await planCatchUp(db, "2026-09-16")).toEqual([]);
    expect((await readBackfill(db))!.mode).toBe("full");
  });

  it("a cancelled backfill does nothing; a new window keeps the days already done", async () => {
    const { startBackfill, cancelBackfill, readBackfill } = await import("@/server/jobs/backfill");
    await startBackfill(db, { from: "2026-09-01", to: "2026-09-02" });
    await cancelBackfill(db);
    expect((await readBackfill(db))!.pending).toEqual([]);
    const s = await startBackfill(db, { from: "2026-09-01", to: "2026-09-04" });
    expect(s.pending).toEqual(["2026-09-04", "2026-09-03", "2026-09-02", "2026-09-01"]);
    const widened = await startBackfill(db, { from: "2026-08-30", to: "2026-09-04" });
    expect(widened.pending).toHaveLength(6);
    expect(widened.startedAt).toBe(s.startedAt);
  });
});

describe("asg:backfill — только итоги", () => {
  it("one website request per day writes ZZ site totals, leaves days with a country cut alone, and ends with derive", async () => {
    const urls: string[] = [];
    const fetchImpl = (async (u: URL | string, init?: RequestInit) => {
      urls.push(String(asgUrl(u, init)));
      return new Response(JSON.stringify([1, 2, 3].map((i) => ({ name: `${i}. ${["one", "two", "three"][i - 1]}.test`, hits: 500, broker_income: 7 }))));
    }) as typeof fetch;
    const cfg = config({ ASG_AUTH_EMAIL: "e", ASG_AUTH_TOKEN: "t", ASG_MIN_INTERVAL_MS: "0", ASG_DAILY_BUDGET: "200" }); // the plan's reserve on 3 sites is 153
    const ctx = { db, cfg, raw, today, fetchImpl };
    // 2026-09-20 already has JP/US rows from the factory; 09-18 and 09-19 are empty.
    const r = await runJob("asg:backfill", ctx, { from: "2026-09-18", to: "2026-09-20", mode: "totals" });
    expect(r.status).toBe("ok");
    expect(urls).toHaveLength(3);
    expect(urls.every((u) => new URL(u).searchParams.get("group_by") === "website" && !new URL(u).searchParams.has("platforms_ids[]"))).toBe(true);
    const zz = await db.factRevenueGeo.findMany({ where: { countryCode: "ZZ" }, orderBy: [{ date: "asc" }, { siteId: "asc" }] });
    expect(zz.map((x) => [x.date.toISOString().slice(0, 10), Number(x.revenueReported)])).toEqual([
      ["2026-09-18", 7], ["2026-09-18", 7], ["2026-09-18", 7], ["2026-09-19", 7], ["2026-09-19", 7], ["2026-09-19", 7]]);
    expect(await db.factRevenueGeo.count({ where: { date: new Date("2026-09-20T00:00:00Z"), countryCode: "JP" } })).toBe(4); // untouched: 3 sites + the own-deals row on s1
    const { readBackfill } = await import("@/server/jobs/backfill");
    expect((await readBackfill(db))!).toMatchObject({ mode: "totals", pending: [], done: ["2026-09-20", "2026-09-19", "2026-09-18"] });
    expect(await db.ingestRun.count({ where: { source: "derive" } })).toBe(1);
  });
});
