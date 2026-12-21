// AdSpyglass (ADOK) report API client, API V2 (ADR 0027): a report is started with POST /v2/report
// (filters as form fields) and either comes back at once (200) or as a job (202) that is polled at
// GET /v2/report/{id}. ADOK blocks clients that send many requests, so this client is deliberately
// slow: one report at a time, a minimum interval between report starts, a daily budget, and it
// refuses to continue after an auth failure or rate limit (docs/architecture/08-backend.md#asg-limits).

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

/** A job as ADOK describes one that is not ready: `{ id, state: waiting | in_progress }`. */
function building(body: unknown): body is { id?: unknown; state: string } {
  return typeof body === "object" && body !== null && !Array.isArray(body) && ["waiting", "in_progress"].includes(String((body as { state?: unknown }).state));
}
const parse = (text: string): unknown => { try { return JSON.parse(text); } catch { return null; } };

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
  /** A report that came back as a job (202): pause between status requests and how long to wait for it at most. */
  pollIntervalMs?: number;
  pollTimeoutMs?: number;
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

  private get headers() { return { "X-Asg-Auth-Email": this.o.email, "X-Asg-Auth-Token": this.o.token, Accept: "application/json" }; }

  /**
   * An answer that is not rows, for the run log: what ADOK said, cut short, without markup — and without
   * our keys, should the answer echo them. Until 21 Dec 2026 the error named no answer, and what came
   * instead of the rows on one request in a hundred could not be told.
   */
  private notRows(text: string): AsgError {
    const keys = [this.o.token, this.o.email].filter((k) => k && k.length >= 6); // a real key; anything shorter would only chew up the text
    const said = keys.reduce((t, k) => t.split(k).join("…"), text).replace(/<(style|script)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);
    return new AsgError("bad_request", `AdSpyglass вернул не массив строк: ${said || "пустой ответ"}`);
  }

  /** Answers that end the request whatever it was: the credentials were refused, the limit was hit, the report cannot be built. A 5xx is the caller's to retry. */
  private async refuse(res: Response): Promise<void> {
    if (res.status >= 300 && res.status < 400) {
      const to = (res.headers.get("location") ?? "").split("?")[0];
      throw new AsgError("auth", `AdSpyglass не принял авторизацию (HTTP ${res.status}${to ? ` → ${to}` : ""}). Проверьте ASG_AUTH_EMAIL / ASG_AUTH_TOKEN.`, res.status);
    }
    if (res.status === 401 || res.status === 403) throw new AsgError("auth", `AdSpyglass вернул ${res.status}${await refusal(res)}`, res.status);
    if (res.status === 429) throw new AsgError("rate_limit", "AdSpyglass ограничил частоту запросов (429)", 429);
    if (!res.ok && res.status < 500) throw new AsgError("bad_request", `AdSpyglass вернул ${res.status}: ${(await res.text()).slice(0, 200)}`, res.status);
  }

  private async send(p: ReportParams): Promise<AsgRow[]> {
    const base = this.o.baseUrl.replace(/\/$/, "");
    const form = new URLSearchParams({ from: p.from, to: p.to, group_by: p.groupBy });
    // ADOK calls sites "platforms"; website_id and similar names are silently ignored.
    if (p.websiteId) form.set("platforms_ids[]", String(p.websiteId));
    for (const [k, v] of Object.entries(p.extra ?? {})) {
      if (Array.isArray(v)) { form.delete(k); for (const x of v) form.append(k, x); } else form.set(k, v);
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
        res = await this.fetch(`${base}/v2/report`, {
          method: "POST",
          headers: { ...this.headers, "Content-Type": "application/x-www-form-urlencoded" },
          body: form.toString(),
          redirect: "manual",
          signal: AbortSignal.timeout(60_000),
        });
      } catch (e) {
        // One timeout must not lose the whole night: retry like a 5xx, pause the queue only when it keeps failing.
        if (attempt < delays.length) { await this.sleep(delays[attempt]); continue; }
        throw new AsgError("connection", `Соединение с AdSpyglass не удалось: ${(e as Error).message}`);
      }
      await this.refuse(res);
      if (res.status >= 500) {
        if (attempt < delays.length) { await this.sleep(delays[attempt]); continue; }
        throw new AsgError("server", `AdSpyglass вернул ${res.status}`, res.status);
      }
      const text = await res.text().catch(() => "");
      const body = parse(text);
      // ADOK waits up to 10 s for the report; a longer one comes back as a job to ask about — a 202, or a 200 with the job in it.
      if (res.status === 202 || building(body)) return this.awaitJob(base, body as { id?: unknown } | null);
      if (!Array.isArray(body)) throw this.notRows(text);
      return body as AsgRow[];
    }
  }

  /**
   * Polls a report job until it is ready. Status requests are not reports: they take neither the
   * daily budget nor a pacing slot, and `requests` does not count them. A few failed status
   * requests in a row are tolerated; the job itself is given `pollTimeoutMs` (10 minutes). Ready
   * means rows: an answer that still describes the job as waiting or in progress is not one,
   * whether it comes as a 202 or a 200.
   */
  private async awaitJob(base: string, job: { id?: unknown } | null): Promise<AsgRow[]> {
    const id = typeof job?.id === "number" || typeof job?.id === "string" ? String(job.id) : "";
    if (!/^[\w-]+$/.test(id)) throw new AsgError("bad_request", "AdSpyglass принял отчёт (202), но не вернул номер задания");
    const every = this.o.pollIntervalMs ?? 3_000, timeout = this.o.pollTimeoutMs ?? 600_000;
    const until = this.now() + timeout;
    for (let failures = 0; ;) {
      await this.sleep(every);
      if (this.now() > until) throw new AsgError("server", `Отчёт AdSpyglass №${id} не готов за ${Math.round(timeout / 60_000)} мин`);
      let res: Response;
      try {
        res = await this.fetch(`${base}/v2/report/${id}`, { headers: this.headers, redirect: "manual", signal: AbortSignal.timeout(60_000) });
      } catch (e) {
        if (++failures > 3) throw new AsgError("connection", `Соединение с AdSpyglass не удалось: ${(e as Error).message}`);
        continue;
      }
      await this.refuse(res);
      if (res.status >= 500) {
        if (++failures > 3) throw new AsgError("server", `AdSpyglass вернул ${res.status} на отчёт №${id}`, res.status);
        continue;
      }
      if (res.status === 202) { failures = 0; continue; }
      const text = await res.text().catch(() => "");
      const body = parse(text);
      if (building(body)) { failures = 0; continue; } // still building, whatever the status code says
      if (!Array.isArray(body)) throw this.notRows(text);
      return body as AsgRow[];
    }
  }
}
