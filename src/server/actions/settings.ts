"use server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { SESSION_COOKIE, changePassword, issueMcpToken } from "@/server/auth";
import { config } from "@/server/config";
import { db } from "@/server/db";
import { RuleError } from "@/server/domain/errors";
import { checkSite, withAsg } from "@/server/ingest/probe";
import { digestPlain, type DigestKind } from "@/lib/digest";
import { checkSlackChannel, disconnectSlack, listSlackChannels, saveSlackSettings, saveSlackToken, sendSlackNow } from "@/server/services/slack";
import { REPORT_LABEL, checkTelegramLink, digestText, lastComplete, disconnectTelegram, findTelegramChats, resolveTelegramChat, saveTelegramProxy, saveTelegramSettings, saveTelegramToken, sendDigestNow, telegramView } from "@/server/services/telegram";
import { SPEEDS, asgBudget, resumeAsg, setAsgBudget, setAsgSpeed, type AsgSpeedPreset } from "@/server/ingest/run";
import { JOB_NAMES, type JobName } from "@/server/jobs/handlers";
import { BACKFILL_MODES, cancelBackfill, daysBetween, requestsPerDay, startBackfill, type BackfillMode } from "@/server/jobs/backfill";
import { CUTS, normalizePlan, planCost, readPlan, savePlan, type CutKey } from "@/server/ingest/adspyglass/plan";
import { clearData } from "@/server/seed/demo";
import { loadDemo } from "@/server/seed/load-demo";
import { applyCostImport, previewCostImport, revertCostImport, type ImportPreview } from "@/server/services/costs";
import {
  addCostRate, addCostSource, addSitesToBundle, setSourceShare, deleteBundle, mapAlias, missingAsgSites, removeSitesFromBundle, saveBundle, saveNetwork, saveSite,
  setBundleSites, setCountryTiers, setSitesStatus, type RateInput,
} from "@/server/services/settings";
import { applyMetrikaCounters, connectMetrika, disconnectMetrika, metrikaCounters, saveMetrikaApp } from "@/server/services/metrika-connection";
import { requireSession } from "@/server/session";
import { guarded, int, money, opt, str, type ActionResult } from "./result";

const yesterday = () => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

// ---------- sites ----------

export async function saveSiteAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    await saveSite(db, { id: opt(f, "id") ?? undefined, domain: str(f, "domain"), title: opt(f, "title") ?? undefined, adsgSiteId: int(f, "adsgSiteId"),
      metrikaId: opt(f, "metrikaId"), status: (opt(f, "status") ?? "ACTIVE") as "ACTIVE", launchedAt: opt(f, "launchedAt") });
    revalidatePath("/settings/sites");
    return { ok: true, message: "Сайт сохранён" };
  });
}

export async function bulkSitesAction(ids: string[], op: string, arg: string): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    if (!ids.length) throw new RuleError("empty", "Не выбраны сайты");
    const n = op === "status" ? await setSitesStatus(db, ids, arg as "ACTIVE")
      : op === "add" ? await addSitesToBundle(db, ids, arg) : await removeSitesFromBundle(db, ids, arg);
    revalidatePath("/settings/sites"); revalidatePath("/", "layout");
    return { ok: true, message: `Изменено: ${n}` };
  });
}

export async function checkSiteAction(siteId: string): Promise<ActionResult> {
  await requireSession();
  const day = yesterday();
  const r = await checkSite(db, config(), siteId, day);
  const asg = r.asg.ok ? `AdSpyglass: ${r.asg.value.pageLoads.toLocaleString("ru")} загрузок` : `AdSpyglass: ${r.asg.error}`;
  const met = r.metrika.ok ? `Метрика: ${r.metrika.value.uniques.toLocaleString("ru")} уников` : `Метрика: ${r.metrika.error}`;
  return r.asg.ok || r.metrika.ok ? { ok: true, message: `${day} · ${asg} · ${met}` } : { error: `${day} · ${asg} · ${met}` };
}

export async function asgSitesAction(): Promise<ActionResult> {
  await requireSession();
  const day = yesterday();
  const r = await withAsg(db, config(), (c) => c.report({ from: day, to: day, groupBy: "website" }));
  if (!r.ok) return { error: r.error };
  const missing = await missingAsgSites(db, r.value);
  return { ok: true, message: missing.length ? `Найдено новых: ${missing.length}` : "Все сайты AdSpyglass уже добавлены", data: { missing } };
}

export async function importAsgSitesAction(rows: { adsgSiteId: number; domain: string }[]): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    for (const r of rows) await saveSite(db, { domain: r.domain, adsgSiteId: r.adsgSiteId });
    revalidatePath("/settings/sites");
    return { ok: true, message: `Добавлено сайтов: ${rows.length}` };
  });
}

// ---------- bundles ----------

export async function saveBundleAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    const id = await saveBundle(db, { id: opt(f, "id") ?? undefined, slug: str(f, "slug"), title: str(f, "title"), color: str(f, "color") });
    if (f.has("members")) await setBundleSites(db, id, f.getAll("siteIds").map(String));
    revalidatePath("/settings/bundles"); revalidatePath("/", "layout");
    return { ok: true, message: "Бандл сохранён" };
  });
}

export async function deleteBundleAction(id: string): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    await deleteBundle(db, id);
    revalidatePath("/settings/bundles"); revalidatePath("/", "layout");
    return { ok: true, message: "Бандл удалён, сайты и данные остались" };
  });
}

// ---------- costs ----------

export async function addRateAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    const r = await addCostRate(db, { sourceSlug: str(f, "sourceSlug"), siteId: opt(f, "siteId"), countryCode: opt(f, "countryCode")?.toUpperCase() ?? null,
      rateModel: str(f, "rateModel") as RateInput["rateModel"], rate: str(f, "rate").replace(",", "."), validFrom: str(f, "validFrom"), validTo: opt(f, "validTo") });
    revalidatePath("/settings/costs");
    return { ok: true, message: r.closed ? `Ставка добавлена, предыдущая закрыта (${r.closed})` : "Ставка добавлена" };
  });
}

export async function deleteRateAction(id: string): Promise<ActionResult> {
  await requireSession();
  await db.costRate.delete({ where: { id } });
  revalidatePath("/settings/costs");
  return { ok: true, message: "Ставка удалена. Пересчитайте расход за затронутый период" };
}

export async function addSourceAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    await addCostSource(db, str(f, "slug"), str(f, "title"));
    revalidatePath("/settings/costs");
    return { ok: true, message: "Источник добавлен" };
  });
}

export async function sourceShareAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    const rows = await setSourceShare(db, str(f, "slug"), str(f, "revShare"));
    revalidatePath("/settings/costs"); revalidatePath("/finance"); revalidatePath("/overview");
    return { ok: true, message: `Доля сохранена, расход за 2 месяца пересчитан (${rows} строк)` };
  });
}

export async function previewImportAction(csv: string): Promise<ImportPreview | { error: string }> {
  await requireSession();
  try { return await previewCostImport(db, csv); } catch (e) { return { error: (e as Error).message }; }
}

export async function applyImportAction(csv: string, fileName: string): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    const r = await applyCostImport(db, csv, fileName || "import.csv");
    revalidatePath("/settings/costs");
    return { ok: true, message: `Импортировано строк: ${r.rows}` };
  });
}

export async function revertImportAction(batchId: string): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    await revertCostImport(db, batchId);
    revalidatePath("/settings/costs");
    return { ok: true, message: "Импорт откатан, расход пересчитан по ставкам" };
  });
}

// ---------- networks ----------

export async function saveNetworkAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    await saveNetwork(db, { id: str(f, "id"), title: str(f, "title"), color: str(f, "color"), kind: str(f, "kind") as "MEDIATED", showInLegend: str(f, "showInLegend") === "1" });
    revalidatePath("/settings/networks");
    return { ok: true, message: "Сетка сохранена" };
  });
}

// ---------- integrations ----------

/** Puts a job on the queue. The worker applies the same limits as scheduled runs. */
export async function runJobAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  const job = str(f, "job") as JobName;
  if (!JOB_NAMES.includes(job)) return { error: "Неизвестный джоб", field: "job" };
  const from = opt(f, "from"), to = opt(f, "to");
  if ((from && !to) || (to && !from) || (from && to && from > to)) return { error: "Проверьте диапазон дат", field: "from" };
  if (job === "asg:sites" && from && to) {
    const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
    const sites = await db.site.count({ where: { status: "ACTIVE", adsgSiteId: { not: null }, ...(opt(f, "siteId") ? { id: opt(f, "siteId")! } : {}) } });
    const requests = days * requestsPerDay(sites, "full", await readPlan(db));
    const budget = (await asgBudget(db, config().asg.dailyBudget)).limit;
    if (requests > budget && str(f, "confirm") !== "1") {
      return { error: `Бэкфилл потребует ~${requests} запросов к AdSpyglass при дневном бюджете ${budget}. Сократите диапазон или отметьте подтверждение — джоб продолжит на следующий день.`, field: "confirm" };
    }
  }
  try {
    const { enqueue } = await import("@/server/jobs/queue");
    const id = await enqueue(job, { ...(from && to ? { from, to } : {}), ...(opt(f, "siteId") ? { siteId: opt(f, "siteId")! } : {}) });
    revalidatePath("/settings/integrations");
    return { ok: true, message: `Джоб ${job} поставлен в очередь (#${id})` };
  } catch (e) {
    return { error: `Очередь недоступна: ${(e as Error).message}` };
  }
}

export async function resumeAsgAction(): Promise<ActionResult> {
  await requireSession();
  await resumeAsg(db);
  revalidatePath("/settings/integrations");
  return { ok: true, message: "Пауза снята. Следующий запрос уйдёт по расписанию" };
}

export async function testAsgAction(): Promise<ActionResult> {
  await requireSession();
  const day = yesterday();
  const r = await withAsg(db, config(), (c) => c.report({ from: day, to: day, groupBy: "date" }));
  revalidatePath("/settings/integrations");
  return r.ok ? { ok: true, message: `AdSpyglass отвечает: ${r.value.length} строк за ${day}` } : { error: r.error };
}

export async function mapAliasAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    await mapAlias(db, str(f, "source"), str(f, "raw"), str(f, "countryCode"));
    revalidatePath("/settings/integrations");
    return { ok: true, message: "Сопоставлено. Нажмите «Пересчитать», чтобы переписать строки из сырья" };
  });
}

export async function demoAction(op: "load" | "clear"): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    const demo = await db.appSetting.findUnique({ where: { key: "demo_data" } });
    const sites = await db.site.count();
    if (op === "load" && sites > 0 && !demo) throw new RuleError("real_data", "В базе уже есть настоящие сайты — демо-данные не загружаются поверх них");
    if (op === "clear" && !demo) throw new RuleError("not_demo", "Сейчас в базе не демо-данные — очистка отсюда запрещена");
    if (op === "load") await loadDemo(db); else await clearData(db);
    revalidatePath("/", "layout");
    return { ok: true, message: op === "load" ? "Демо-данные загружены" : "Демо-данные удалены" };
  });
}

// ---------- access ----------

export async function changePasswordAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  const next = str(f, "next");
  if (next.length < 10) return { error: "Не короче 10 символов", field: "next" };
  if (next !== str(f, "repeat")) return { error: "Пароли не совпадают", field: "repeat" };
  const r = await changePassword(db, str(f, "current"), next, (await cookies()).get(SESSION_COOKIE)?.value, config().appPassword);
  return r.ok ? { ok: true, message: "Пароль изменён, остальные сессии сброшены" } : { error: r.error, field: "current" };
}

export async function issueMcpTokenAction(): Promise<ActionResult> {
  await requireSession();
  const token = await issueMcpToken(db);
  revalidatePath("/settings/access");
  return { ok: true, message: "Новый токен выпущен, старый больше не работает", data: { token } };
}

/** «Бэкфилл AdSpyglass»: writes the window, queues the first chunk; the job re-queues itself day by day. */
export async function startBackfillAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  const from = str(f, "from"), to = str(f, "to"), siteId = opt(f, "siteId");
  const mode: BackfillMode = BACKFILL_MODES.find((m) => m === str(f, "mode")) ?? "full";
  const today = new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) return { error: "Проверьте диапазон дат", field: "from" };
  if (to >= today) return { error: "Бэкфилл — для прошлых дней: сегодня и вчера грузят почасовой и ночной джобы", field: "to" };
  return guarded(async () => {
    const state = await startBackfill(db, { from, to, siteId, mode });
    const sites = await db.site.count({ where: { status: "ACTIVE", adsgSiteId: { not: null }, ...(siteId ? { id: siteId } : {}) } });
    const cfg = config();
    const plan = await readPlan(db);
    const perDay = Math.floor(planCost(plan, sites, (await asgBudget(db, cfg.asg.dailyBudget)).limit).backfill / requestsPerDay(sites, mode, plan));
    const nights = perDay > 0 ? Math.ceil(state.pending.length / perDay) : null;
    revalidatePath("/settings/integrations");
    return { ok: true, message: `Бэкфилл (${{ totals: "только итоги", core: "сайты, сетки, деньги и расход, затем остальные разрезы", full: "все разрезы" }[mode]}): ${state.pending.length} из ${daysBetween(from, to).length} дней — первая порция в ближайшие 30 минут${nights ? `, всего ≈ ${nights} сут. при ${perDay} дн./сутки` : ""}` };
  });
}

export async function cancelBackfillAction(): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => { await cancelBackfill(db); revalidatePath("/settings/integrations"); return { ok: true, message: "Бэкфилл отменён" }; });
}

// ---------- Yandex Metrika (ADR 0018) ----------

const integrations = () => { revalidatePath("/settings/integrations"); revalidatePath("/settings/sites"); };

export async function saveMetrikaAppAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    await saveMetrikaApp(db, config(), { clientId: str(f, "clientId"), clientSecret: str(f, "clientSecret") });
    integrations();
    return { ok: true, message: "Приложение сохранено — теперь получите код в Яндексе" };
  });
}

/** The pasted confirmation code → tokens; answers with the counters matched to our sites right away. */
export async function connectMetrikaAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    const cfg = config();
    await connectMetrika(db, cfg, str(f, "code"));
    const rows = await metrikaCounters(db, cfg).catch((e: Error) => ({ error: e.message }));
    integrations();
    if (!Array.isArray(rows)) return { ok: true, message: `Метрика подключена, но счётчики не прочитались: ${rows.error}` };
    const n = rows.filter((r) => r.decision === "matched").length;
    return { ok: true, message: n ? `Метрика подключена · совпало счётчиков: ${n}` : "Метрика подключена · новых совпадений по доменам нет", data: { rows } };
  });
}

export async function metrikaCountersAction(): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    const rows = await metrikaCounters(db, config());
    const n = rows.filter((r) => r.decision === "matched").length;
    return { ok: true, message: n ? `Совпало счётчиков: ${n}` : "Новых совпадений по доменам нет", data: { rows } };
  });
}

/** Writes the matched counters and queues the Metrika ingest for the last 30 days. */
export async function applyMetrikaCountersAction(rows: { siteId: string; counterId: string }[]): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    const n = await applyMetrikaCounters(db, rows);
    if (n) {
      const { enqueue } = await import("@/server/jobs/queue");
      const to = new Date().toISOString().slice(0, 10), from = new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10);
      await enqueue("metrika", { from, to }).catch(() => null); // without Redis (tests) the nightly job picks the counters up
    }
    integrations();
    return { ok: true, message: n ? `Привязано счётчиков: ${n} · трафик за 30 дней поставлен в очередь` : "Нечего привязывать" };
  });
}

export async function disconnectMetrikaAction(): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    await disconnectMetrika(db);
    integrations();
    return { ok: true, message: "Метрика отключена" };
  });
}

// ---------- ADOK request plan (ADR 0016) ----------

/** Which per-site cuts the nightly job pulls, how many days it restates, whether the hourly totals re-read yesterday. */
export async function saveAsgPlanAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    const cuts = Object.fromEntries(CUTS.map((c) => [c.key, c.required || f.get(`cut:${c.key}`) === "1"])) as Record<CutKey, boolean>;
    const plan = await savePlan(db, normalizePlan({ cuts, restateDays: Number(str(f, "restateDays")), hourlyToday: f.get("hourlyToday") === "1" }));
    const sites = await db.site.count({ where: { status: "ACTIVE", adsgSiteId: { not: null } } });
    const cost = planCost(plan, Math.max(1, sites), (await asgBudget(db, config().asg.dailyBudget)).limit);
    revalidatePath("/settings/integrations");
    return { ok: true, message: cost.over ? `План сохранён, но не влезает в бюджет: ${cost.total} запросов в сутки` : `План сохранён: ${cost.total} запросов в сутки, бэкфиллу остаётся ${cost.backfill}` };
  });
}

// ---------- country tiers (ADR 0017) ----------

export async function setCountryTierAction(code: string, tier: number): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    const n = await setCountryTiers(db, { [code]: tier });
    revalidatePath("/settings/geo");
    return { ok: true, message: n ? `${code.toUpperCase()} → T${tier}` : "Без изменений" };
  });
}

/** Bulk paste «T2: IT, ES; T3 BR MX». */
export async function bulkTiersAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    const { parseTierBulk } = await import("@/server/domain/tiers");
    const { tiers, bad } = parseTierBulk(str(f, "bulk"));
    if (bad.length) throw new RuleError("bulk", `Не понял: ${bad.slice(0, 5).join(", ")}${bad.length > 5 ? "…" : ""} — формат «T2: IT, ES; T3: BR»`, "bulk");
    if (!Object.keys(tiers).length) throw new RuleError("bulk", "Ни одной страны не указано", "bulk");
    const n = await setCountryTiers(db, tiers, opt(f, "reason"));
    revalidatePath("/settings/geo");
    return { ok: true, message: n ? `Изменено стран: ${n}` : "Все указанные страны уже в этих тирах" };
  });
}

/** Our daily ceiling on ADOK requests; empty or 0 = no ceiling. ADOK itself sets none. */
export async function saveAsgBudgetAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  const raw = str(f, "daily").replace(/\s/g, "");
  const daily = f.get("unlimited") === "1" || raw === "" ? 0 : Number(raw);
  if (!Number.isInteger(daily) || daily < 0 || daily > 100_000) return { error: "Целое число от 1 до 100 000 или «без лимита»", field: "daily" };
  return guarded(async () => {
    await setAsgBudget(db, daily);
    revalidatePath("/settings/integrations");
    return { ok: true, message: daily === 0 ? "Лимит снят — пауза между запросами остаётся" : `Суточный бюджет: ${daily} запросов` };
  });
}

/** «Лимиты AdSpyglass» → speed: pause between request starts and requests in flight (backfill days in parallel). */
export async function saveAsgSpeedAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  const preset = str(f, "preset");
  if (!(preset in SPEEDS)) return { error: "Выберите скорость", field: "preset" };
  return guarded(async () => {
    await setAsgSpeed(db, preset);
    revalidatePath("/settings/integrations");
    return { ok: true, message: `Скорость: ${SPEEDS[preset as AsgSpeedPreset].title}. Действует со следующего запуска джоба` };
  });
}

/** «Telegram» step 1: the bot token from @BotFather (checked with getMe, stored encrypted). */
export async function saveTelegramTokenAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    const bot = await saveTelegramToken(db, config(), str(f, "token"));
    revalidatePath("/settings/integrations");
    return { ok: true, message: `Бот @${bot} подключён. Напишите ему в Telegram (Start) или добавьте в группу, затем «Найти чат»` };
  });
}

/** «Найти чат»: the chats the bot has heard from. */
export async function findTelegramChatsAction(): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    const chats = await findTelegramChats(db, config());
    return chats.length ? { ok: true, message: `Найдено чатов: ${chats.length}`, data: { chats } }
      : { error: "Бот ещё ничего не получал: откройте его в Telegram и нажмите Start (или напишите в группе, куда он добавлен), затем повторите" };
  });
}

/** «Telegram» step 2: chat (picked from the list or typed: id / @username, checked with getChat), hour (MSK), noise threshold, on/off. */
export async function saveTelegramSettingsAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    let [chatId, chatTitle]: (string | null)[] = str(f, "chat") ? [str(f, "chat").split("|")[0], str(f, "chat").split("|").slice(1).join("|")] : [null, null];
    if (str(f, "manualChat")) { const c = await resolveTelegramChat(db, config(), str(f, "manualChat")); [chatId, chatTitle] = [c.id, c.title]; }
    await saveTelegramSettings(db, { chatId, chatTitle, hour: Number(str(f, "hour")), minAmount: Number(money(f, "minAmount") || "0"),
      problemMin: money(f, "problemMin") === "" ? undefined : Number(money(f, "problemMin")), enabled: f.get("enabled") === "1",
      weekly: f.get("weekly") === "1", monthly: f.get("monthly") === "1" });
    revalidatePath("/settings/integrations");
    return { ok: true, message: "Настройки сводки сохранены" };
  });
}

const kindOf = (v: unknown): DigestKind => (v === "week" || v === "month" ? v : "day");

/** Preview: the last complete day / week / month as it would be sent now (plain text). */
export async function previewDigestAction(kind?: string): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    const k = kindOf(kind), v = await telegramView(db, config());
    const day = lastComplete(k, new Date());
    return { ok: true, data: { text: digestPlain(await digestText(db, config(), day, v?.minAmount, new Date(), v?.problemMin, k)) } };
  });
}

export async function sendDigestNowAction(kind?: string): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    const k = kindOf(kind);
    const day = await sendDigestNow(db, config(), undefined, new Date(), k);
    revalidatePath("/settings/integrations");
    return { ok: true, message: `${REPORT_LABEL[k]} (по ${day}) отправлен${k === "day" ? "а" : ""} в Telegram` };
  });
}

export async function disconnectTelegramAction(): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => { await disconnectTelegram(db); revalidatePath("/settings/integrations"); return { ok: true, message: "Бот отключён, токен удалён" }; });
}

/** «Прокси к Telegram»: a Cloudflare Worker address or an HTTP proxy, checked with getMe through it; empty — direct. */
export async function saveTelegramProxyAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    const label = await saveTelegramProxy(db, config(), str(f, "proxy"));
    revalidatePath("/settings/integrations");
    return { ok: true, message: label ? `Прокси работает: ${label}` : "Прокси убран — запросы идут напрямую" };
  });
}

/** «Проверить связь»: DNS, TCP :443, getMe — from the server. */
export async function checkTelegramLinkAction(): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => ({ ok: true, data: { rows: await checkTelegramLink(db, config()) } }));
}

/** «Slack» step 1: the bot token (xoxb-…), checked with auth.test, stored encrypted. */
export async function saveSlackTokenAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    const team = await saveSlackToken(db, config(), str(f, "token"));
    revalidatePath("/settings/integrations");
    return { ok: true, message: `Slack подключён: ${team}. Нажмите «Найти каналы» и выберите канал` };
  });
}

export async function listSlackChannelsAction(): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    const channels = await listSlackChannels(db, config());
    return channels.length ? { ok: true, message: `Каналов: ${channels.length}`, data: { channels } } : { error: "Каналов не найдено: пригласите бота в канал (/invite @бот) и повторите" };
  });
}

export async function saveSlackSettingsAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    let [channelId, channelName]: (string | null)[] = str(f, "channel") ? [str(f, "channel").split("|")[0], str(f, "channel").split("|").slice(1).join("|")] : [null, null];
    if (str(f, "channelId")) {
      const ch = await checkSlackChannel(db, config(), str(f, "channelId"));
      [channelId, channelName] = [ch.id, ch.name];
    }
    await saveSlackSettings(db, { channelId, channelName, enabled: f.get("enabled") === "1" });
    revalidatePath("/settings/integrations");
    return { ok: true, message: channelId ? `Настройки Slack сохранены: #${channelName}` : "Настройки Slack сохранены" };
  });
}

export async function sendSlackNowAction(kind?: string): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    const k = kindOf(kind);
    const day = await sendSlackNow(db, config(), undefined, new Date(), k);
    revalidatePath("/settings/integrations");
    return { ok: true, message: `${REPORT_LABEL[k]} (по ${day}) отправлен${k === "day" ? "а" : ""} в Slack` };
  });
}

export async function disconnectSlackAction(): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => { await disconnectSlack(db); revalidatePath("/settings/integrations"); return { ok: true, message: "Slack отключён, токен удалён" }; });
}
