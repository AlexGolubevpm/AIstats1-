import { describe, expect, it, vi } from "vitest";
import { AsgClient, AsgError } from "@/server/ingest/adspyglass/client";

function fakeFetch(responses: (() => Response)[]) {
  const calls: string[] = [];
  const fn = vi.fn(async (url: URL | string) => {
    calls.push(String(url));
    const next = responses.shift();
    if (!next) throw new Error("unexpected request");
    return next();
  });
  return { fn: fn as unknown as typeof fetch, calls };
}
const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status });
const opts = (f: typeof fetch, extra = {}) => ({ baseUrl: "https://api.test/api", email: "e", token: "t", fetchImpl: f, minIntervalMs: 5000, sleep: async () => {}, retryDelaysMs: [1, 1], ...extra });

describe("AsgClient", () => {
  it("builds the report URL and returns rows", async () => {
    const f = fakeFetch([json([{ name: "1. a.com", hits: 5 }])]);
    const c = new AsgClient(opts(f.fn));
    expect(await c.report({ from: "2026-09-22", to: "2026-09-22", groupBy: "country", websiteId: 7 })).toEqual([{ name: "1. a.com", hits: 5 }]);
    expect(f.calls[0]).toBe("https://api.test/api/report?from=2026-09-22&to=2026-09-22&group_by=country&platforms_ids%5B%5D=7"); // ADOK ignores website_id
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
