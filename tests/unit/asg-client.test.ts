import { describe, expect, it, vi } from "vitest";
import { AsgClient, AsgError } from "@/server/ingest/adspyglass/client";
import { asgUrl } from "../asg-form";

function fakeFetch(responses: (() => Response)[]) {
  const calls: string[] = [];
  const methods: string[] = [];
  const fn = vi.fn(async (url: URL | string, init?: RequestInit) => {
    calls.push(String(asgUrl(url, init))); // the form fields of the POST, read as a query
    methods.push(init?.method ?? "GET");
    const next = responses.shift();
    if (!next) throw new Error("unexpected request");
    return next();
  });
  return { fn: fn as unknown as typeof fetch, calls, methods };
}
const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status });
const opts = (f: typeof fetch, extra = {}) => ({ baseUrl: "https://api.test/api", email: "e", token: "t", fetchImpl: f, minIntervalMs: 5000, sleep: async () => {}, retryDelaysMs: [1, 1], ...extra });

describe("AsgClient", () => {
  it("builds the report URL and returns rows", async () => {
    const f = fakeFetch([json([{ name: "1. a.com", hits: 5 }])]);
    const c = new AsgClient(opts(f.fn));
    expect(await c.report({ from: "2026-09-22", to: "2026-09-22", groupBy: "country", websiteId: 7 })).toEqual([{ name: "1. a.com", hits: 5 }]);
    expect(f.calls[0]).toBe("https://api.test/api/v2/report?from=2026-09-22&to=2026-09-22&group_by=country&platforms_ids%5B%5D=7"); // ADOK ignores website_id
  });

  it("API V2: the report is a POST with the filters as form fields and both auth headers (V1 answers 403 since 2026-12-08)", async () => {
    const seen: { url: string; init?: RequestInit }[] = [];
    const fn = (async (url: URL | string, init?: RequestInit) => { seen.push({ url: String(url), init }); return new Response("[]"); }) as unknown as typeof fetch;
    await new AsgClient(opts(fn)).report({ from: "2026-12-07", to: "2026-12-07", groupBy: "website", extra: { "spots_ids[]": ["1", "2"] } });
    expect(seen[0].url).toBe("https://api.test/api/v2/report"); // nothing in the query
    expect(seen[0].init?.method).toBe("POST");
    expect(String(seen[0].init?.body)).toBe("from=2026-12-07&to=2026-12-07&group_by=website&spots_ids%5B%5D=1&spots_ids%5B%5D=2");
    expect(seen[0].init?.headers).toMatchObject({ "X-Asg-Auth-Email": "e", "X-Asg-Auth-Token": "t", "Content-Type": "application/x-www-form-urlencoded" });
  });

  it("a report that is not ready comes back as a job (202): it is polled at /v2/report/{id} until the rows arrive", async () => {
    const sleeps: number[] = [];
    let budget = 0;
    const f = fakeFetch([json({ id: 12345, state: "waiting" }, 202), json({ id: 12345, state: "in_progress" }, 202), json({}, 502), json([{ name: "1. a.com", hits: 5 }])]);
    const c = new AsgClient(opts(f.fn, { sleep: async (ms: number) => { sleeps.push(ms); }, pollIntervalMs: 3000, takeBudget: async () => { budget++; return true; } }));
    expect(await c.report({ from: "a", to: "a", groupBy: "website" })).toEqual([{ name: "1. a.com", hits: 5 }]);
    expect(f.methods).toEqual(["POST", "GET", "GET", "GET"]);
    expect(f.calls.slice(1)).toEqual(Array(3).fill("https://api.test/api/v2/report/12345")); // a 5xx on a status request is asked again, the report is not started twice
    expect(sleeps).toEqual([3000, 3000, 3000]);
    expect([c.requests, budget]).toEqual([1, 1]); // status requests are not reports: neither counted nor taken from the budget
  });

  it("a job that never finishes, has no id or fails to build stops with a clear error; auth and limits stop the polling like any request", async () => {
    let t = 0;
    const stuck = (async () => new Response(JSON.stringify({ id: 7, state: "in_progress" }), { status: 202 })) as unknown as typeof fetch;
    const late = await new AsgClient(opts(stuck, { now: () => t, sleep: async (ms: number) => { t += ms; }, pollTimeoutMs: 60_000 })).report({ from: "a", to: "a", groupBy: "w" }).catch((e) => e);
    expect([late.kind, late.message]).toEqual(["server", "Отчёт AdSpyglass №7 не готов за 1 мин"]);
    const run = (rs: (() => Response)[]) => new AsgClient(opts(fakeFetch(rs).fn)).report({ from: "a", to: "a", groupBy: "w" }).catch((e) => e);
    expect((await run([json({ state: "waiting" }, 202)])).message).toContain("не вернул номер задания");
    expect((await run([json({ id: 7 }, 202), () => new Response("report generation error", { status: 422 })]))).toMatchObject({ kind: "bad_request", message: "AdSpyglass вернул 422: report generation error" });
    expect((await run([json({ id: 7 }, 202), json({}, 429)])).kind).toBe("rate_limit");
    expect((await run([json({ id: 7 }, 202), () => new Response(null, { status: 302, headers: { location: "https://api.test/users/sign_in" } })])).kind).toBe("auth");
    expect((await run([json({ id: 7 }, 202), json({}, 500), json({}, 500), json({}, 500), json({}, 500)])).kind).toBe("server");
  });

  it("a job that answers 200 while it is still building is polled on, not taken for the report", async () => {
    // 21 Dec 2026: one request in a hundred ended «вернул не массив строк» about 13 s in — the time of the first status request
    // of a slow report. What the answer was is not known (it was not logged); a job that is still building is the likely one.
    // The start said 202; the first status request came back 200 with the same job in it.
    const f = fakeFetch([json({ id: 7, state: "waiting" }, 202), json({ id: 7, state: "in_progress" }), json({ id: 7, state: "waiting" }), json([{ name: "1. a.com", hits: 5 }])]);
    const c = new AsgClient(opts(f.fn));
    expect(await c.report({ from: "a", to: "a", groupBy: "website" })).toEqual([{ name: "1. a.com", hits: 5 }]);
    expect(f.methods).toEqual(["POST", "GET", "GET", "GET"]);
    expect(c.requests).toBe(1);
    // The start itself answered 200 with a job: it is asked about like any other.
    const g = fakeFetch([json({ id: 9, state: "in_progress" }), json([{ name: "2. b.com", hits: 1 }])]);
    expect(await new AsgClient(opts(g.fn)).report({ from: "a", to: "a", groupBy: "website" })).toEqual([{ name: "2. b.com", hits: 1 }]);
    expect(g.calls[1]).toBe("https://api.test/api/v2/report/9");
    // Still building after the time a job is given: the same clear error as a job that says 202 forever.
    let t = 0;
    const stuck = (async (_u: unknown, init?: RequestInit) => new Response(JSON.stringify({ id: 7, state: "in_progress" }), { status: init?.method === "POST" ? 202 : 200 })) as unknown as typeof fetch;
    const late = await new AsgClient(opts(stuck, { now: () => t, sleep: async (ms: number) => { t += ms; }, pollTimeoutMs: 60_000 })).report({ from: "a", to: "a", groupBy: "w" }).catch((e) => e);
    expect([late.kind, late.message]).toEqual(["server", "Отчёт AdSpyglass №7 не готов за 1 мин"]);
  });

  it("an answer that is not rows says what it was — ADOK's own words, cut short, without markup and without our keys", async () => {
    const run = (rs: (() => Response)[], extra = {}) => new AsgClient(opts(fakeFetch(rs).fn, extra)).report({ from: "a", to: "a", groupBy: "w" }).catch((e) => e);
    expect(await run([json({ id: 7, state: "failed", error: "report generation error" })])).toMatchObject({ kind: "bad_request", message: 'AdSpyglass вернул не массив строк: {"id":7,"state":"failed","error":"report generation error"}' });
    expect((await run([json({ id: 7 }, 202), json({ state: "failed" })])).message).toBe('AdSpyglass вернул не массив строк: {"state":"failed"}');
    expect((await run([() => new Response("", { status: 200 })])).message).toBe("AdSpyglass вернул не массив строк: пустой ответ");
    expect((await run([() => new Response("<html><head><style>b{}</style></head><body><h1>Bad  gateway</h1></body></html>", { status: 200 })])).message).toBe("AdSpyglass вернул не массив строк: Bad gateway");
    expect((await run([() => new Response(`{"note":"${"x".repeat(400)}"}`, { status: 200 })])).message).toHaveLength("AdSpyglass вернул не массив строк: ".length + 160);
    const echoed = await run([json({ error: "bad token secret-token for owner@site.test" })], { token: "secret-token", email: "owner@site.test" });
    expect(echoed.message).toBe('AdSpyglass вернул не массив строк: {"error":"bad token … for …"}');
  });

  it("treats a redirect to sign_in as an auth failure that pauses the queue", async () => {
    const f = fakeFetch([() => new Response(null, { status: 302, headers: { location: "https://api.test/users/sign_in?x=1" } })]);
    const err = await new AsgClient(opts(f.fn)).report({ from: "a", to: "a", groupBy: "website" }).catch((e) => e);
    expect(err).toBeInstanceOf(AsgError);
    expect(err.kind).toBe("auth");
    expect(err.pausesQueue).toBe(true);
    expect(err.message).toContain("/users/sign_in");
    expect(err.message).not.toContain("x=1");
  });

  it("a 403 says what the refusal said: ADOK's own error, or the firewall page in front of it (2026-12-08)", async () => {
    const run = (r: Response) => new AsgClient(opts(fakeFetch([() => r]).fn)).report({ from: "a", to: "a", groupBy: "website" }).catch((e) => e);
    const own = await run(new Response(JSON.stringify({ error: "Invalid authentication token" }), { status: 403, headers: { "content-type": "application/json" } }));
    expect(own.kind).toBe("auth");
    expect(own.message).toBe("AdSpyglass вернул 403: Invalid authentication token");
    const wall = await run(new Response(`<html><head><title>Attention Required!</title><style>b{color:red}</style></head><body><h1>Sorry, you have been blocked</h1>${"x".repeat(500)}</body></html>`, { status: 403, headers: { server: "cloudflare" } }));
    expect(wall.message).toMatch(/^AdSpyglass вернул 403 \(отвечает cloudflare, не API\): Attention Required! Sorry, you have been blocked/);
    expect(wall.message).not.toContain("color:red");
    expect(wall.message.length).toBeLessThan(260);
    expect((await run(new Response(null, { status: 401 }))).message).toBe("AdSpyglass вернул 401");
  });

  it("429 is a rate limit; 5xx is retried then fails", async () => {
    expect((await new AsgClient(opts(fakeFetch([json({}, 429)]).fn)).report({ from: "a", to: "a", groupBy: "w" }).catch((e) => e)).kind).toBe("rate_limit");
    const f = fakeFetch([json({}, 502), json({}, 503), json([{ name: "ok" }])]);
    expect(await new AsgClient(opts(f.fn)).report({ from: "a", to: "a", groupBy: "w" })).toEqual([{ name: "ok" }]);
    const g = fakeFetch([json({}, 500), json({}, 500), json({}, 500)]);
    expect((await new AsgClient(opts(g.fn)).report({ from: "a", to: "a", groupBy: "w" }).catch((e) => e)).kind).toBe("server");
  });

  it("serialises requests and waits the minimum interval", async () => {
    let t = 0;
    const sleeps: number[] = [];
    const f = fakeFetch([json([]), json([]), json([])]);
    const c = new AsgClient(opts(f.fn, { now: () => t, sleep: async (ms: number) => { sleeps.push(ms); t += ms; } }));
    await Promise.all([1, 2, 3].map((i) => c.report({ from: "a", to: "a", groupBy: String(i) })));
    expect(f.calls.map((u) => new URL(u).searchParams.get("group_by"))).toEqual(["1", "2", "3"]);
    expect(sleeps).toEqual([5000, 5000]);
    expect(c.requests).toBe(3);
  });

  it("with parallel > 1 keeps that many requests in flight, request starts still spaced by the interval", async () => {
    let active = 0, peak = 0;
    const starts: number[] = [];
    const f = (async () => {
      starts.push(Date.now()); active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 100)); // long enough that three overlap even on a loaded runner
      active--;
      return new Response("[]");
    }) as unknown as typeof fetch;
    const c = new AsgClient({ baseUrl: "https://api.test/api", email: "e", token: "t", fetchImpl: f, minIntervalMs: 10, parallel: 3 });
    await Promise.all(Array.from({ length: 9 }, (_, i) => c.report({ from: "a", to: "a", groupBy: String(i) })));
    expect(c.requests).toBe(9);
    expect(peak).toBe(3); // never more than three at once
    // Starts are reserved 10 ms apart; timers can only fire late, so the last start is ≥ 8 slots after the first (the first goes at once).
    const sorted = [...starts].sort((a, b) => a - b);
    expect(sorted[8] - sorted[0]).toBeGreaterThanOrEqual(8 * 10 - 2);
  });

  it("stops when the daily budget is exhausted", async () => {
    let left = 1;
    const f = fakeFetch([json([])]);
    const c = new AsgClient(opts(f.fn, { takeBudget: async () => left-- > 0 }));
    await c.report({ from: "a", to: "a", groupBy: "w" });
    expect((await c.report({ from: "a", to: "a", groupBy: "w" }).catch((e) => e)).kind).toBe("budget");
    expect(f.calls).toHaveLength(1);
  });

  it("connection errors are retried like a 5xx and reported only when they keep failing; one blip recovers", async () => {
    const fn = vi.fn(async () => { throw new Error("ECONNRESET"); }) as unknown as typeof fetch;
    const err = await new AsgClient(opts(fn)).report({ from: "a", to: "a", groupBy: "w" }).catch((e) => e);
    expect(err.kind).toBe("connection");
    expect(fn).toHaveBeenCalledTimes(3); // first try + two retries
    let n = 0;
    const flaky = vi.fn(async () => { if (n++ === 0) throw new Error("ETIMEDOUT"); return new Response("[1]", { status: 200 }); }) as unknown as typeof fetch;
    expect(await new AsgClient(opts(flaky)).report({ from: "a", to: "a", groupBy: "w" })).toEqual([1]);
  });

  it("an array filter is sent as repeated parameters, a string one once (ADR 0023)", async () => {
    const f = fakeFetch([json([])]);
    await new AsgClient(opts(f.fn)).report({ from: "a", to: "a", groupBy: "country", websiteId: 7, extra: { "spots_ids[]": ["11", "12"], tz: "UTC" } });
    const u = new URL(String(f.calls[0]));
    expect(u.searchParams.getAll("spots_ids[]")).toEqual(["11", "12"]);
    expect(u.searchParams.get("tz")).toBe("UTC");
    expect(u.searchParams.get("platforms_ids[]")).toBe("7");
  });
});
