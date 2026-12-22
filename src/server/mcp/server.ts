// MCP server definition (docs/architecture/09-mcp.md). Stateless: a fresh server per request.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { db } from "@/server/db";
import { MCP_VIEWS, SqlRejected } from "./sql-guard";
import { getAlerts, getAnalysis, getAsgRaw, getDeals, getForecast, getHypotheses, getRuns, getTasks, getNetworkMatrix, getPnl, getZones, queryTool, RAW_CUTS, ToolError } from "./tools";

export const INSTRUCTIONS = `TubeStat — маржа по сети тьюб-сайтов. Только чтение. Все деньги в USD.
Правила анализа:
1. rCPM не используется: сравнивать сетки и источники только по rev_per_1k_loads (выручка на 1000 загрузок).
2. Own deals и фикс-дилы лежат отдельно (v_deal_daily) и НЕ входят в зонный и форматный разрезы AdSpyglass (v_zone_daily, v_format_daily). Выручка сайта в v_site_geo_daily уже включает прямые фикс-дилы (revenue_direct), дилы через AdSpyglass не задваиваются.
3. Сайт может входить в несколько бандлов: сумма по бандлам ≠ итог сети. Итог сети считать по сайтам.
4. revenue — включая прогноз; revenue_confirmed — только подтверждённое деньгами.
5. Метрики — отношение сумм (SUM(margin)/SUM(cost)), не среднее средних.
6. Операционные расходы (хостинг, люди, софт) лежат в v_opex_daily по дням календарного месяца; site_id NULL — расход всей сети. Маржа после опер. расходов = revenue − cost − opex. В margin вьюх v_site_geo_daily / v_bundle_daily их нет.
ROMI = маржа до опер. расходов / расход на трафик × 100.`;

let ddlCache: string | null = null;
async function viewsDdl(): Promise<string> {
  if (ddlCache) return ddlCache;
  const cols = await db.$queryRaw<{ t: string; c: string; ty: string }[]>`
    SELECT table_name t, column_name c, data_type ty FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ANY(${[...MCP_VIEWS]}) ORDER BY table_name, ordinal_position`;
  const by = new Map<string, string[]>();
  for (const r of cols) by.set(r.t, [...(by.get(r.t) ?? []), `${r.c} ${r.ty}`]);
  ddlCache = [...by].map(([t, c]) => `${t}(${c.join(", ")})`).join("\n");
  return ddlCache;
}

const json = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v) }] });

/** Wraps a tool: logs the call and turns rule errors into tool errors the model can read. */
function wrap<A>(name: string, fn: (a: A) => Promise<unknown>) {
  return async (a: A) => {
    const t0 = Date.now();
    try {
      const out = await fn(a);
      const rows = Array.isArray(out) ? out.length : Array.isArray((out as { rows?: unknown[] })?.rows) ? (out as { rows: unknown[] }).rows.length : 1;
      console.log(JSON.stringify({ mcp: name, args: a, ms: Date.now() - t0, rows }));
      return json(out);
    } catch (e) {
      const msg = e instanceof ToolError || e instanceof SqlRejected ? e.message : `Ошибка: ${(e as Error).message}`;
      console.log(JSON.stringify({ mcp: name, args: a, ms: Date.now() - t0, error: msg }));
      return { ...json({ error: msg }), isError: true };
    }
  };
}

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("YYYY-MM-DD");
const ro = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

export async function createMcpServer(): Promise<McpServer> {
  const server = new McpServer({ name: "tubestat", version: "1.0.0" }, { instructions: INSTRUCTIONS });
  server.registerTool("query", {
    description: `Произвольный SELECT по отчётным вьюхам (только они доступны; LIMIT ${1000} навязывается; таймаут 10 с).\nВьюхи:\n${await viewsDdl()}`,
    inputSchema: { sql: z.string().min(1).describe("Один SELECT или WITH … SELECT") }, annotations: ro,
  }, wrap("query", (a: { sql: string }) => queryTool(db, a.sql)));
  server.registerTool("get_pnl", {
    description: "P&L за период с группировкой. Итог сети — по сайтам. Поля: revenue, cost, margin, romi, uniques, rpm, rev_per_1k_loads.",
    inputSchema: { date_from: date, date_to: date, group_by: z.enum(["bundle", "site", "country", "device", "format", "network"]),
      bundle: z.string().optional().describe("слаг бандла"), site: z.string().optional().describe("домен"), country: z.string().length(2).optional().describe("ISO-код") },
    annotations: ro,
  }, wrap("get_pnl", getPnl));
  server.registerTool("get_network_matrix", {
    description: "Сетки × гео по сайту: объём, доля, fill rate, rev/1000 loads, ранг по цене, дискрепанси, рекомендация флора, инверсии waterfall.",
    inputSchema: { site: z.string(), date_from: date, date_to: date, country: z.string().length(2).optional() }, annotations: ro,
  }, wrap("get_network_matrix", getNetworkMatrix));
  server.registerTool("get_zones", {
    description: "Зоны сайта: view rate, viewable CPM, доля выручки, флаги «не видна» (<15% view rate) и «кандидат на снос» (порог алерта «мёртвая зона» внутри формата: <1% выручки зон формата при >5% их показов, ≥50 000 показов).",
    inputSchema: { site: z.string(), date_from: date, date_to: date }, annotations: ro,
  }, wrap("get_zones", getZones));
  server.registerTool("get_alerts", {
    description: "Активные алерты с деньгами под риском и ссылками на UI.",
    inputSchema: { level: z.enum(["WARNING", "CRITICAL"]).optional(), bundle: z.string().optional(), site: z.string().optional() }, annotations: ro,
  }, wrap("get_alerts", getAlerts));
  server.registerTool("get_deals", {
    description: "Фикс-дилы: прогноз, выставлено, подтверждено, остаток к оплате, множитель показов (рекламодатель / наш счётчик). Период по умолчанию — текущий месяц.",
    inputSchema: { status: z.enum(["ACTIVE", "PAUSED", "ENDED", "DRAFT"]).optional(), advertiser: z.string().optional(), date_from: date.optional(), date_to: date.optional() },
    annotations: ro,
  }, wrap("get_deals", getDeals));
  server.registerTool("get_forecast", {
    description: "План на месяцы вперёд, как на /forecast «На месяцы вперёд»: текущий месяц (факт + темп) и следующие месяцы — ротация по темпу последних полных дней с ростом сценария, прямые фикс-дилы по датам (черновики отдельно), плановые статьи, расход, опер. расходы (если на месяц не внесены — повтор последнего месяца, opex_carried), маржа и накопленная маржа.",
    inputSchema: { horizon: z.union([z.literal(3), z.literal(6), z.literal(12)]).optional().describe("месяцев вперёд, по умолчанию из сценария"), lookback: z.union([z.literal(3), z.literal(7), z.literal(14)]).optional().describe("дней для темпа, по умолчанию 7") },
    annotations: ro,
  }, wrap("get_forecast", getForecast));
  server.registerTool("get_tasks", {
    description: "Задачи команды с борды /tasks: колонка (BACKLOG, PLANNED, IN_PROGRESS, TESTING, DONE), исполнитель, на что влияет (REVENUE, COST, MARGIN, TRAFFIC, QUALITY, OTHER), эффект $/мес, сайт, формат, рекламодатель, гипотеза, сроки. period — week, month, next_month или YYYY-MM: задачи, чьи сроки с ним пересекаются.",
    inputSchema: { status: z.enum(["BACKLOG", "PLANNED", "IN_PROGRESS", "TESTING", "DONE"]).optional(), assignee: z.string().optional().describe("имя исполнителя"),
      site: z.string().optional().describe("домен"), period: z.string().optional() },
    annotations: ro,
  }, wrap("get_tasks", getTasks));
  server.registerTool("get_analysis", {
    description: "«Анализ», как на странице /analysis: где сеть теряет деньги и что поставить вместо. Средние за день за последние 7 полных дней: ротация, закупка, итог по сети, бандлам и сайтам; ставки по уровням HQ/MQ/LQ (сколько приносят 1000 визитов, текущая и какую держать); форматы с ценой сейчас и целевой; проблемные зоны с действием и эффектом $ в день.",
    inputSchema: { bundle: z.string().optional().describe("слаг бандла"), site: z.string().optional().describe("домен") }, annotations: ro,
  }, wrap("get_analysis", getAnalysis));
  server.registerTool("get_hypotheses", {
    description: "Гипотезы команды: статус, ожидаемый эффект $/мес, метрика проверки, база и итог. По умолчанию — на тесте и в работе. Система гипотез больше не предлагает: проблемные зоны — в get_analysis.",
    inputSchema: { status: z.enum(["PROPOSED", "TESTING", "ACCEPTED", "DONE", "REJECTED", "EXPIRED"]).optional(), bundle: z.string().optional().describe("слаг бандла"), site: z.string().optional().describe("домен"),
      scope: z.enum(["bundle", "site", "geo", "zone", "network", "format", "deal", "source", "system"]).optional() }, annotations: ro,
  }, wrap("get_hypotheses", getHypotheses));
  server.registerTool("get_asg_raw", {
    description: "Сырой ответ AdSpyglass, как его прислал ADOK (последний прогон дня): имена полей и первые строки. Для проверки маппинга, когда цифры в отчётах выглядят неверно. Разрезы website и spot — по аккаунту (site не нужен; spot по сайту — с site). date, traffic_source и network без site — копия по всему аккаунту (как в кабинете, для сверки с суммой по сайтам); остальные хранятся по сайтам. run — номер прогона за день (1 — самый ранний из сохранённых).",
    inputSchema: { cut: z.enum(RAW_CUTS), date, site: z.string().optional().describe("домен"), run: z.number().int().min(1).optional(), limit: z.number().int().min(1).max(300).optional().describe("строк, по умолчанию 50") },
    annotations: ro,
  }, wrap("get_asg_raw", (a: Parameters<typeof getAsgRaw>[0]) => getAsgRaw(a)));
  server.registerTool("get_runs", {
    description: "Журнал прогонов, как на «Интеграциях»: загрузки AdSpyglass и Метрики, пересчёт (derive), отправка сводок в Telegram и Slack — окно, статус, запросы, строки, текст ошибки; новые сверху, по умолчанию за 3 дня. Плюс digest: что сделал бы следующий тик сводки прямо сейчас (ждёт час, ждёт данные, уже отправлено, к отправке) и за какой день, неделю и месяц отчёты уже ушли. Ничего не отправляет. Для вопросов «почему не загрузился день» и «почему не пришёл отчёт».",
    inputSchema: { source: z.string().optional().describe("adspyglass | metrika | derive | telegram | slack | raw"), job: z.string().optional().describe("например asg:sites, asg:backfill, digest, digest:week"),
      status: z.enum(["running", "ok", "partial", "failed"]).optional(), since: date.optional().describe("с какого дня старта, по умолчанию 3 дня назад"), limit: z.number().int().min(1).max(200).optional().describe("строк, по умолчанию 50") },
    annotations: ro,
  }, wrap("get_runs", (a: Parameters<typeof getRuns>[0]) => getRuns(a)));
  return server;
}
