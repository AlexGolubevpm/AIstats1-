// AdSpyglass (ADOK) report API client. ADOK blocks clients that send many requests, so this
// client is deliberately slow: one request at a time, a minimum interval between requests,
// a daily budget, and it refuses to continue after an auth failure or rate limit
// (docs/architecture/08-backend.md#asg-limits).

export interface AsgRow {
  name: string;
  hits?: number; impressions?: number; clicks?: number;
  broker_hits?: number; broker_income?: number; broker_clicks?: number;
  banner_view_rate?: number; fill_rate?: number; requests?: number;
  [k: string]: unknown;
}

export class AsgError extends Error {
  constructor(public kind: "auth" | "rate_limit" | "connection" | "server" | "bad_request" | "budget", message: string, public status?: number) {
    super(message);
  }
  /** Errors after which no more requests should be sent for a while. */
  get pausesQueue(): boolean { return this.kind === "auth" || this.kind === "rate_limit" || this.kind === "connection"; }
}

/**
 * What a 401/403 said, for the run log: ADOK's own error text tells a dead token from a block, and an
 * HTML page means a firewall answered instead of the API. Only the response is quoted, never the request.
 */
async function refusal(res: Response): Promise<string> {
  const body = await res.text().catch(() => "");
  let text = body;
  try { const j = JSON.parse(body) as { error?: unknown; message?: unknown }; text = String(j.error ?? j.message ?? body); } catch { /* not JSON */ }
  const html = /<html|<!doctype/i.test(body);
  text = text.replace(/<(style|script)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);
  const server = res.headers.get("server");
  return `${html ? ` (отвечает ${server || "не API"}${server ? ", не API" : ""})` : ""}${text ? `: ${text}` : ""}`;
}

export interface AsgClientOptions {
  baseUrl: string;
  email: string;
  token: string;
  minIntervalMs?: number;
  /** Requests in flight at once (default 1: strictly one after another). Starts stay `minIntervalMs` apart either way. */
  parallel?: number;
  /** Returns false when the daily budget is exhausted; called once per request. */
  takeBudget?: () => Promise<boolean>;
  retryDelaysMs?: number[];
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** `extra`: more filters; an array value is sent as repeated parameters (`spots_ids[]=1&spots_ids[]=2`). */
export interface ReportParams { from: string; to: string; groupBy: string; websiteId?: number; extra?: Record<string, string | string[]> }

export class AsgClient {
  private queue: Promise<unknown> = Promise.resolve();
  private nextAt: number | null = null;
  private active = 0;
  private waiters: (() => void)[] = [];
  requests = 0;
  constructor(private o: AsgClientOptions) {}

  private get fetch() { return this.o.fetchImpl ?? fetch; }
  private sleep(ms: number) { return (this.o.sleep ?? ((t) => new Promise((r) => setTimeout(r, t))))(ms); }
  private now() { return (this.o.now ?? Date.now)(); }

  /** Serialised by default: concurrent callers wait their turn. With `parallel` > 1, up to that many are in flight. */
  report(p: ReportParams): Promise<AsgRow[]> {
    const n = this.o.parallel ?? 1;
    if (n > 1) return this.inSlot(n, () => this.send(p));
    const run = this.queue.then(() => this.send(p), () => this.send(p));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async inSlot<T>(n: number, fn: () => Promise<T>): Promise<T> {
    while (this.active >= n) await new Promise<void>((r) => this.waiters.push(r));
    this.active++;
    try { return await fn(); } finally { this.active--; this.waiters.shift()?.(); }
  }

  private async send(p: ReportParams): Promise<AsgRow[]> {
    const url = new URL(`${this.o.baseUrl.replace(/\/$/, "")}/report`);
    url.searchParams.set("from", p.from);
    url.searchParams.set("to", p.to);
    url.searchParams.set("group_by", p.groupBy);
    // ADOK calls sites "platforms"; website_id and similar names are silently ignored.
    if (p.websiteId) url.searchParams.set("platforms_ids[]", String(p.websiteId));
    for (const [k, v] of Object.entries(p.extra ?? {})) {
      if (Array.isArray(v)) { url.searchParams.delete(k); for (const x of v) url.searchParams.append(k, x); } else url.searchParams.set(k, v);
    }

    const delays = this.o.retryDelaysMs ?? [60_000, 300_000];
    for (let attempt = 0; ; attempt++) {
      if (this.o.takeBudget && !(await this.o.takeBudget())) throw new AsgError("budget", "Дневной бюджет запросов к AdSpyglass исчерпан");
      // Each start takes the next free slot: starts stay minIntervalMs apart however many are in flight.
      const now = this.now();
      const at = this.nextAt == null ? now : Math.max(now, this.nextAt);
      this.nextAt = at + (this.o.minIntervalMs ?? 5_000);
      if (at > now) await this.sleep(at - now);
      this.requests++;
      let res: Response;
      try {
        res = await this.fetch(url, {
          headers: { "X-Asg-Auth-Email": this.o.email, "X-Asg-Auth-Token": this.o.token, Accept: "application/json" },
          redirect: "manual",
          signal: AbortSignal.timeout(60_000),
        });
      } catch (e) {
        // One timeout must not lose the whole night: retry like a 5xx, pause the queue only when it keeps failing.
        if (attempt < delays.length) { await this.sleep(delays[attempt]); continue; }
        throw new AsgError("connection", `Соединение с AdSpyglass не удалось: ${(e as Error).message}`);
      }
      if (res.status >= 300 && res.status < 400) {
        const to = (res.headers.get("location") ?? "").split("?")[0];
        throw new AsgError("auth", `AdSpyglass не принял авторизацию (HTTP ${res.status}${to ? ` → ${to}` : ""}). Проверьте ASG_AUTH_EMAIL / ASG_AUTH_TOKEN.`, res.status);
      }
      if (res.status === 401 || res.status === 403) throw new AsgError("auth", `AdSpyglass вернул ${res.status}${await refusal(res)}`, res.status);
      if (res.status === 429) throw new AsgError("rate_limit", "AdSpyglass ограничил частоту запросов (429)", 429);
      if (res.status >= 500) {
        if (attempt < delays.length) { await this.sleep(delays[attempt]); continue; }
        throw new AsgError("server", `AdSpyglass вернул ${res.status}`, res.status);
      }
      if (!res.ok) throw new AsgError("bad_request", `AdSpyglass вернул ${res.status}: ${(await res.text()).slice(0, 200)}`, res.status);
      const body = await res.json();
      if (!Array.isArray(body)) throw new AsgError("bad_request", "AdSpyglass вернул не массив строк");
      return body as AsgRow[];
    }
  }
}
