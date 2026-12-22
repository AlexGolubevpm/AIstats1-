// The minimum E2E scenarios from docs/engineering/10-testing.md.
import { expect, test } from "@playwright/test";
import { createServer } from "node:http";
import { E2E_SLACK_PORT, E2E_TELEGRAM_PORT } from "../../playwright.config";
import { login } from "./helpers";

test("1. password login at /login/admin → overview with non-empty KPIs; without a session the analytics is not there (404), the root is the landing", async ({ page, request }) => {
  expect((await request.get("/api/export/month?month=2026-09")).status()).toBe(401);
  for (const p of ["/finance", "/overview", "/login", "/complaints"]) expect((await request.get(p, { maxRedirects: 0 })).status()).toBe(404);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Adult traffic");
  await expect(page.locator("body")).not.toContainText(/TubeStat|Сводка|Войти|Выручка|Маржа/); // the landing shows reach, never the books
  await expect(page).toHaveTitle(/^XHub Traffic/);
  expect(await (await request.get("/robots.txt")).text()).toContain("Disallow: /");
  await login(page);
  await expect(page).toHaveURL(/\/overview$/);
  await expect(page.getByRole("heading", { name: "Сводка" })).toBeVisible();
  await expect(page.getByText("Выручка").first()).toBeVisible();
  await expect(page.locator("text=/\\$\\d/").first()).toBeVisible();
});

test("2. overview → bundle → site → geo; the URL keeps the cut and Back returns to it", async ({ page }) => {
  await login(page);
  await page.getByRole("link", { name: "JAV" }).first().click();
  await expect(page).toHaveURL(/\/bundles\/jav/);
  await page.locator("table a[href^='/sites/']").first().click();
  await expect(page).toHaveURL(/\/sites\/[^/?]+/);
  const siteUrl = page.url();
  await page.getByRole("link", { name: "Гео" }).last().click();
  await expect(page).toHaveURL(/by=geo/);
  await page.locator("table").getByRole("button", { name: "Развернуть" }).first().click();
  await expect(page.locator("table").getByRole("button", { name: "Свернуть" }).first()).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(siteUrl);
  await page.getByRole("link", { name: "Источники" }).last().click();
  await expect(page).toHaveURL(/by=sources/);
  await expect(page.getByText("Ошибка")).toHaveCount(0);
});

test("3. add a site in settings → it is listed", async ({ page }) => {
  await login(page, "/settings/sites");
  await page.getByRole("button", { name: "Добавить сайт" }).click();
  await page.locator("input[name=domain]").fill("https://www.New-E2E-Tube.com/");
  await page.locator("input[name=adsgSiteId]").fill("999001");
  await page.getByRole("button", { name: "Добавить сайт" }).last().click();
  await expect(page.getByText("Сайт сохранён")).toBeVisible();
  await expect(page.getByRole("button", { name: "new-e2e-tube.com" })).toBeVisible();
});

test("4. new deal → enter period → payment → paid in the payments register", async ({ page }) => {
  await login(page, "/deals");
  await page.getByRole("button", { name: "Новый дил" }).click();
  await page.locator("input[name=advertiser]").fill("E2E Media");
  await page.locator("input[name=title]").fill("E2E баннер");
  await page.locator("input[name=price]").fill("0.8");
  await page.getByRole("checkbox", { name: "japan-tube.demo" }).check();
  await page.locator("#place-tablink_1").check(); // zones are one list: the deal takes Tablink 1 on every chosen site
  await page.locator("input[name=startsAt]").fill("2026-08-01");
  await page.locator("input[name=endsAt]").fill("2026-08-31");
  await page.getByRole("button", { name: "Создать дил" }).click();
  await expect(page).toHaveURL(/\/deals\/[a-z0-9]+$/);
  const dealUrl = page.url();
  await expect(page.getByRole("heading", { name: /E2E Media · E2E баннер/ })).toBeVisible();
  await expect(page.getByText(/Tablink 1 · флэт|Tablink 1 · /).first()).toBeVisible();
  // The forecast is there at once (no night run): the deal card lists its August periods with money.
  await page.goto("/deals?preset=prev_month&from=2026-08-01&to=2026-08-31");
  await page.goto("/deals?from=2026-08-01&to=2026-08-31");
  await expect(page.getByRole("row", { name: /E2E Media · E2E баннер/ })).toContainText("01.08.2026 — 31.08.2026");
  await page.getByRole("button", { name: "Пересчитать прогноз" }).click();
  await expect(page.getByText(/Прогноз пересчитан/)).toBeVisible();
  await page.goto(dealUrl); // back to the card (two goBack() in a row could abort the first navigation)

  await page.getByRole("button", { name: "Внести", exact: true }).first().click();
  const amount = page.locator("input[name=amountInvoiced]");
  await expect(amount).not.toHaveValue("");
  await page.locator("input[name=impsReported]").fill("1000");
  await page.getByRole("button", { name: "Сохранить — Выставлено" }).click();
  await expect(page.getByText("Период внесён — Выставлено")).toBeVisible();

  await page.getByRole("button", { name: "Оплата" }).first().click();
  await page.getByRole("button", { name: "Сохранить — Подтверждено" }).click();
  await expect(page.getByText("Оплата подтверждена")).toBeVisible();
  await expect(page.getByText("оплачено").first()).toBeVisible();

  await page.goto("/deals?tab=payments");
  await expect(page.getByText("E2E Media").first()).toBeVisible();

  // Ending the deal keeps its August money on the site page, labelled: what the KPIs count is always listed.
  await page.goBack();
  await page.getByRole("button", { name: "Завершить" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Завершить" }).click();
  await expect(page.getByText(/завершён/i).first()).toBeVisible();
  await page.goto("/sites/japan-tube.demo?from=2026-08-01&to=2026-08-31");
  const onSite = page.locator("section", { hasText: "Фикс-дилы на сайте" });
  await expect(onSite.getByRole("link", { name: /E2E Media · E2E баннер/ })).toBeVisible();
  await expect(onSite.getByText(/^завершён/)).toBeVisible();
});

test("5. cost CSV import → preview → apply → listed in history, then revert", async ({ page }) => {
  await login(page, "/settings/costs");
  const csv = "date,domain,country,source,uniques,cost\n2026-09-20,japan-tube.demo,Japan,tubecrown,1000,99.5\n2026-09-20,ghost.demo,JP,tubecrown,1,1\n";
  await page.locator("input[type=file]").setInputFiles({ name: "e2e-costs.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(page.getByText("Распознано: 1")).toBeVisible();
  await expect(page.getByText("Домены не найдены: ghost.demo")).toBeVisible();
  await page.getByRole("button", { name: "Импортировать 1 строк" }).click();
  await expect(page.getByText("Импортировано строк: 1")).toBeVisible();
  await page.reload();
  await expect(page.getByText("e2e-costs.csv")).toBeVisible();
  await page.getByRole("button", { name: "Откатить импорт" }).first().click();
  await expect(page.getByText("Импорт откатан")).toBeVisible();
});

test("MCP answers with a token issued in settings", async ({ page, request }) => {
  await login(page, "/settings/access");
  await page.getByRole("button", { name: "Выпустить токен" }).click();
  const token = (await page.locator("code").filter({ hasText: "tsmcp_" }).textContent())!.trim();
  const r = await request.post("/api/mcp", {
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "query", arguments: { sql: "SELECT count(*) n FROM v_sites" } } },
  });
  expect(r.status()).toBe(200);
  expect(JSON.stringify(await r.json())).toContain("\\\"n\\\":");
});

test("readiness: a site page over 30 days renders in under a second", async ({ page }) => {
  await login(page, "/sites");
  const href = await page.locator("table a[href^='/sites/']").first().getAttribute("href");
  await page.request.get(`${href}?preset=30d`); // warm up the route
  const t0 = Date.now();
  const r = await page.request.get(`${href}?preset=30d`);
  const ms = Date.now() - t0;
  expect(r.status()).toBe(200);
  expect(ms, `server render took ${ms} ms`).toBeLessThan(1000);
});

test("formats: the inventory grid lists places; a free place can be marked CPA", async ({ page }) => {
  await login(page, "/inventory");
  await expect(page.getByRole("columnheader", { name: /Tablink 1/ })).toBeVisible();
  await page.locator("table").getByRole("button", { name: "свободно" }).first().click();
  await page.getByRole("dialog").locator("select[name=use]").selectOption("CPA");
  await page.getByRole("dialog").locator("input[name=note]").fill("e2e offer");
  await page.getByRole("dialog").getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText("Сохранено")).toBeVisible();
  await expect(page.locator("table").getByRole("button", { name: "CPA" }).first()).toBeVisible();
  await page.getByRole("link", { name: "Только со свободными" }).click();
  await expect(page).toHaveURL(/free=1/);
  // The deals table under the grid lists the demo deals with who / how much / until when.
  const deals = page.locator("section", { hasText: "Фикс-дилы" }).last();
  await expect(deals.getByRole("cell", { name: /Sakura Media/ }).first()).toBeVisible();
  await expect(deals.getByRole("columnheader", { name: "По" })).toBeVisible();
  await deals.getByRole("button", { name: "Без места" }).click();
  await expect(deals.getByRole("cell", { name: /Sakura Media/ }).first()).toBeVisible(); // demo deals have no place yet
});

test("formats: a cell panel attaches an existing deal, lists it, and names the network that buys the place", async ({ page }) => {
  await login(page, "/inventory");
  const grid = page.locator("table").first();
  await grid.getByRole("button", { name: "свободно" }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Фикс-дилы на этом месте · 0")).toBeVisible();
  await dialog.getByLabel("Поиск дила").fill("Sakura");
  await dialog.getByRole("checkbox").first().check();
  await dialog.getByRole("button", { name: "Привязать" }).click();
  await expect(page.getByText(/Дил привязан к месту|Привязано дилов/)).toBeVisible();
  // The panel lists the deal and lets us take it off or name the buying network; the cell itself now shows the advertiser.
  if (!(await dialog.isVisible())) await grid.getByRole("button", { name: "Sakura Media" }).first().click();
  await expect(dialog.getByText("Фикс-дилы на этом месте · 1")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Убрать с места" })).toBeVisible();
  await expect(dialog.getByRole("link", { name: /Новый дил на этом месте/ })).toHaveAttribute("href", /\/deals\?new=1&place=/);
  await dialog.locator("select[name=networkId]").selectOption({ index: 1 });
  await dialog.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText("Сохранено")).toBeVisible();
});

test("formats: period in the URL, bundle filter and grouping, a zone mapped by hand brings its revenue into the cell", async ({ page }) => {
  await login(page, "/inventory");
  // Period picker writes ?preset=; the sub-line carries the network revenue for it.
  await page.locator("button[aria-haspopup=dialog]", { hasText: "7 дней" }).click();
  await page.getByRole("button", { name: "30 дней", exact: true }).click();
  await expect(page).toHaveURL(/preset=30d/);
  // Bundle filter keeps only the bundle's sites; grouping adds a subtotal row per bundle.
  await page.getByLabel("Бандл", { exact: true }).selectOption("jav");
  await expect(page).toHaveURL(/bundle=jav/);
  await expect(page.locator("tbody a[href^='/sites/']")).toHaveCount(4);
  await page.getByLabel("Бандл", { exact: true }).selectOption("");
  await expect(page).not.toHaveURL(/bundle=/); // links on the page carry the current filters, so wait for the reset to render
  await expect(page.locator("tbody a[href^='/sites/']")).not.toHaveCount(4);
  await page.getByRole("link", { name: "Группировать по бандлам" }).click();
  await expect(page).toHaveURL(/group=bundle/);
  await expect(page.getByRole("cell", { name: /^JAV · 4 сайтов/ })).toBeVisible();
  await expect(page.getByRole("cell", { name: /^Топ-сайты · 3 сайтов/ })).toBeVisible();
  await page.getByRole("link", { name: "Без группировки" }).click();
  // Every AdSpyglass zone is a place: the grid has columns for the real zone names, nothing is "без формата".
  await expect(page.getByRole("columnheader", { name: /InVideo/ })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: /^Pop/ })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: /DM_/ })).toHaveCount(0); // site-prefixed zone names never become columns
  await expect(page.getByRole("button", { name: /зон без формата/ })).toHaveCount(0);
  // A zone can still be moved into another place by hand: DM_Footer_A's money then shows in "Under bar".
  const row = page.locator("tbody tr").first();
  const underBar = row.getByRole("cell").nth(1 + (await page.getByRole("columnheader").allInnerTexts()).findIndex((t) => /^Under bar/.test(t)) - 1);
  await expect(underBar.getByRole("button", { name: "свободно" })).toBeVisible();
  await row.getByRole("button", { name: /^\d+ зон$/ }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByRole("cell", { name: "DM_Footer_A", exact: true }).first()).toBeVisible(); // the name cell; the select cell reads its chosen option
  await sheet.getByLabel("Формат зоны DM_Footer_A").selectOption("under_bar");
  await expect(page.getByText("Формат зоны сохранён")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(underBar.getByRole("button", { name: /^\$[\d,.]+/ })).toBeVisible();
});

test("finance: an operating expense of a month lands in the month table, the KPIs and the P&L", async ({ page }) => {
  await login(page, "/finance?preset=prev_month");
  const prev = new Date(); prev.setUTCDate(1); prev.setUTCMonth(prev.getUTCMonth() - 1);
  const month = prev.toISOString().slice(0, 7);
  await page.getByRole("button", { name: "Добавить расход" }).click();
  const sheet = page.getByRole("dialog");
  await sheet.locator("input[name=month]").fill(month);
  await sheet.locator("input[name=title]").fill("E2E servers");
  await sheet.locator("select[name=category]").selectOption("HOSTING");
  await sheet.locator("input[name=amount]").fill("310");
  await sheet.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText("Расход сохранён")).toBeVisible();
  const opex = page.locator("section", { hasText: "Операционные расходы" }).last();
  await expect(opex.getByRole("cell", { name: /E2E servers/ })).toBeVisible();
  await expect(page.locator(`tr[data-month="${month}"]`)).toContainText("$310");
  await expect(page.getByText("Опер. расходы").first()).toBeVisible();
  await expect(page.locator("section", { hasText: "P&L по тьюбам" }).last().getByRole("columnheader", { name: "Опер. расходы" })).toBeVisible();
  await opex.getByRole("button", { name: "Удалить" }).first().click();
  await expect(page.getByText("Расход удалён")).toBeVisible();
});

test("forecast: the month is drawn day by day, the pace switch changes the URL, sites are projected", async ({ page }) => {
  await login(page, "/forecast");
  await expect(page.getByRole("heading", { name: "Прогноз" })).toBeVisible();
  await expect(page.getByText(/Прогноз выручки|Выручка за месяц/).first()).toBeVisible();
  await page.getByRole("link", { name: "3 дн." }).click();
  await expect(page).toHaveURL(/n=3/);
  // day by day: facts so far, the pace for the rest — on the 1st of a month there are no full days yet, only forecast rows
  await expect(page.locator(new Date().getUTCDate() === 1 ? "tr[data-kind=forecast]" : "tr[data-kind=actual]").first()).toBeVisible();
  await expect(page.locator("tbody a[href^='/sites/']").first()).toBeVisible();
  await page.getByRole("link", { name: /^← / }).click();
  await expect(page).toHaveURL(/month=\d{4}-\d{2}/);
  await expect(page.locator("tr[data-kind=forecast]")).toHaveCount(0); // a finished month has no forecast rows
});

test("forecast months ahead: horizon, a planned line and a future deal land in their month, the scenario saves", async ({ page }) => {
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 7);
  await login(page, "/forecast");
  await page.locator("a[data-view=months]").click();
  await expect(page).toHaveURL(/view=months/);
  const table = page.getByTestId("forecast-months");
  await expect(table.locator("tbody tr")).toHaveCount(7); // this month + 6 by default
  await page.locator("a[data-horizon='3']").click();
  await expect(page).toHaveURL(/h=3/);
  await expect(table.locator("tbody tr")).toHaveCount(4);
  // A planned line on next month: it shows in the month's details and in the row's «Статьи».
  await page.getByRole("button", { name: "Добавить статью" }).click();
  await page.getByRole("dialog").locator("input[name=month]").fill(next); // the month panel has hidden month fields of its own
  await page.locator("input[name=title]").fill("E2E новый сайт");
  await page.locator("input[name=amount]").fill("5000");
  await page.getByRole("button", { name: "Сохранить" }).last().click();
  await expect(page.getByText("Статья сохранена")).toBeVisible();
  await expect(page.locator("[data-item]", { hasText: "E2E новый сайт" })).toBeVisible(); // the panel opens on next month
  await expect(table.locator(`tr[data-month='${next}']`)).toContainText("5");
  // A deal that starts next month: created from the plan, it is counted in that month (an estimate until it accrues).
  await page.getByRole("button", { name: "Новый дил" }).click();
  await page.locator("input[name=advertiser]").fill("E2E Future");
  await page.locator("input[name=title]").fill("E2E будущий баннер");
  await page.locator("input[name=price]").fill("0.5");
  await page.getByRole("checkbox", { name: "japan-tube.demo" }).check();
  await expect(page.locator("input[name=startsAt]")).toHaveValue(`${next}-01`);
  await page.getByRole("button", { name: "Создать дил" }).click();
  await expect(page).toHaveURL(/\/deals\/[a-z0-9]+$/);
  await page.goto("/forecast?view=months&h=3");
  await expect(page.getByTestId("plan-month-form")).toContainText("E2E будущий баннер");
  await page.goto("/deals?status=future");
  await expect(page.getByRole("row", { name: /E2E Future · E2E будущий баннер/ })).toBeVisible();
  // The scenario: growth per month is saved and read back.
  await page.goto("/forecast?view=months&h=3");
  const sc = page.getByTestId("forecast-scenario");
  await sc.locator("input[name=revenueGrowth]").fill("10");
  await sc.getByRole("button", { name: "Сохранить сценарий" }).click();
  await expect(page.getByText("Сценарий сохранён")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("forecast-scenario").locator("input[name=revenueGrowth]")).toHaveValue("10");
  // «От текущего месяца»: next month = this month's whole revenue × 1.1, marketing × 1.05.
  await sc.getByTestId("forecast-mode").selectOption("carry");
  await sc.locator("input[name=costGrowth]").fill("5");
  await sc.getByRole("button", { name: "Сохранить сценарий" }).click();
  await expect(page.getByText("Сценарий сохранён")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("forecast-mode")).toHaveValue("carry");
  const usd = (t: string) => Number(t.replace(/[^\d.−-]/g, "").replace("−", "-"));
  const cur = table.locator("tbody tr").first(), nxt = table.locator(`tr[data-month='${next}']`);
  const curRevenue = usd(await cur.locator("td").nth(3).innerText()), curLines = usd(await cur.locator("td").nth(2).innerText()) || 0;
  const nextRevenue = usd(await nxt.locator("td").nth(4).innerText()), nextLines = usd(await nxt.locator("td").nth(3).innerText()) || 0;
  expect(nextRevenue - nextLines).toBeGreaterThan(0);
  expect(Math.abs((nextRevenue - nextLines) - (curRevenue - curLines) * 1.1)).toBeLessThan(2); // money is shown rounded to dollars
  await expect(nxt.locator("td").nth(2)).toHaveText("в выручке");
  // back to the default for other scenarios
  await sc.getByTestId("forecast-mode").selectOption("rate");
  await sc.locator("input[name=revenueGrowth]").fill("0");
  await sc.locator("input[name=costGrowth]").fill("0");
  await sc.getByRole("button", { name: "Сохранить сценарий" }).click();
  await expect(page.getByText("Сценарий сохранён")).toBeVisible();
});

test("plan effects: a hypothesis goes into the plan as a monthly cost cut and shows in the months ahead next to the AdSpyglass-only base", async ({ page }) => {
  await login(page, "/hypotheses");
  await page.getByRole("button", { name: "Новая гипотеза" }).click();
  await page.locator("select[name=siteId]").selectOption({ label: "japan-tube.demo" });
  await page.locator("input[name=title]").fill("E2E срезать дорогой источник");
  await page.locator("textarea[name=hypothesis]").fill("Если отключить дорогой источник, то расход упадёт на $700 в месяц");
  await page.locator("input[name=impactMonth]").fill("700");
  await page.locator("select[name=metric]").selectOption("cost_per_1k");
  await page.getByRole("button", { name: "Добавить" }).click();
  await expect(page.getByText(/Гипотеза добавлена/)).toBeVisible();
  await page.locator("a[data-kind=own]").click();
  await page.locator("li[data-scope]", { hasText: "E2E срезать дорогой источник" }).locator("a[data-open]").click();
  await page.getByRole("button", { name: "Добавить в план" }).click();
  // Prefilled from the hypothesis: a cost cut of its effect, every month from next one.
  await expect(page.locator("select[name=kind]")).toHaveValue("SAVING");
  await expect(page.locator("input[name=amount]")).toHaveValue("700.00");
  await expect(page.locator("input[name=recurring]")).toBeChecked();
  await page.getByRole("button", { name: "Сохранить" }).last().click();
  await expect(page.getByText("Статья сохранена")).toBeVisible();
  await expect(page.getByTestId("hypothesis-plan")).toContainText("Экономия расходов");
  await page.getByRole("link", { name: "Открыть план на месяцы →" }).click();
  await expect(page).toHaveURL(/view=months/);
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 7);
  await expect(page.locator("[data-item]", { hasText: "гипотеза: E2E срезать дорогой источник" })).toBeVisible();
  await expect(page.locator(`tr[data-month='${next}'] td[data-base]`)).toBeVisible(); // the base column sits next to the plan
  await expect(page.getByText("База: только ASG").first()).toBeVisible();
  // Planning a deal for a given future month right from that month.
  await expect(page.getByRole("button", { name: /^Дил с / })).toBeVisible();
});

test("month chain: pick a month, edit its rotation and a deal, the next month starts from it; opex copied from the month before", async ({ page }) => {
  const now = new Date();
  const m = (k: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + k, 1)).toISOString().slice(0, 7);
  const days = (k: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + k + 1, 0)).getUTCDate();
  await login(page, `/forecast?view=months&h=3&m=${m(2)}`);
  await expect(page.locator(`[data-month-chip='${m(2)}']`)).toHaveClass(/border-accent/);
  const form = page.getByTestId("plan-month-form");
  await form.locator("input[name='line:rotation']").fill(String(1000 * days(2)));
  const deal = form.locator("[data-line^='deal:']").first();
  await deal.getByRole("button", { name: "Не будет" }).click();
  await form.getByRole("button", { name: "Сохранить месяц" }).click();
  await expect(page.getByText(/Месяц сохранён/)).toBeVisible();
  await expect(page.locator(`tr[data-month='${m(2)}'] [data-edited]`)).toBeVisible();
  // The month after carries $1000/day and the deal at 0 as its defaults.
  await page.locator(`[data-month-chip='${m(3)}']`).click();
  await expect(page).toHaveURL(new RegExp(`m=${m(3)}`));
  const next = page.getByTestId("plan-month-form");
  await expect(next.locator("[data-line=rotation]")).toContainText(`как ${["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"][+m(2).slice(5, 7) - 1]}`);
  await expect(next.locator("input[name='line:rotation']")).toHaveAttribute("placeholder", new RegExp((1000 * days(3)).toLocaleString("ru-RU").replace(/\s/g, "\\s")));
  // Opex: none entered on that month → copy them from the month before (the demo has none: add one on the edited month first).
  await page.goto(`/forecast?view=months&h=3&m=${m(2)}`);
  await page.getByTestId("plan-month-opex").getByRole("button", { name: "Добавить расход" }).click();
  await page.locator("input[name=title]").fill("E2E серверы");
  await page.locator("input[name=amount]").fill("900");
  await page.getByRole("button", { name: "Сохранить" }).last().click();
  await expect(page.getByTestId("plan-month-opex")).toContainText("E2E серверы");
  await page.locator(`[data-month-chip='${m(3)}']`).click();
  await page.getByTestId("plan-month-opex").getByRole("button", { name: /^Скопировать из / }).click();
  await expect(page.getByText(/Скопировано 1 расход/)).toBeVisible();
  await expect(page.getByTestId("plan-month-opex")).toContainText("E2E серверы");
  // Back to «как прошлый месяц».
  await page.locator(`[data-month-chip='${m(2)}']`).click();
  await page.getByRole("button", { name: "Сбросить месяц" }).click();
  await expect(page.getByText("Месяц как прошлый")).toBeVisible();
});

test("analysis: old /recommendations links open it; totals, bundles, sites, formats and the map are there; a finding becomes a task; bids are loaded from a table", async ({ page }) => {
  await login(page, "/recommendations");
  await expect(page).toHaveURL(/\/analysis/);
  await expect(page.getByRole("heading", { name: "Анализ", exact: true })).toBeVisible();
  await expect(page.getByTestId("analysis-kpi")).toContainText("Ротация минус закупка");
  for (const id of ["analysis-bundles", "analysis-sites", "analysis-formats", "analysis-map"]) await expect(page.getByTestId(id).locator("tbody tr").first()).toBeVisible();
  // One bundle: its sites only, the bundles table goes.
  const all = await page.getByTestId("analysis-sites").locator("tbody tr").count();
  await page.locator("a[data-bundle]").first().click();
  await expect(page).toHaveURL(/bundle=/);
  await expect(page.getByTestId("analysis-bundles")).toHaveCount(0);
  expect(await page.getByTestId("analysis-sites").locator("tbody tr").count()).toBeLessThan(all);
  // The dearest finding goes to the board and says so.
  await page.goto("/analysis");
  const first = page.getByTestId("findings").locator("li").first(), key = await first.getAttribute("data-finding");
  await first.getByRole("button", { name: "В задачу" }).click();
  await expect(page.getByText("Задача добавлена")).toBeVisible();
  await expect(page.locator(`[data-finding="${key}"]`).getByRole("link", { name: "в задачах" })).toBeVisible();
  // Bids of the cabinet, pasted: an unknown site is named, the known one is saved and shows on «Окупаемость закупки».
  await page.getByRole("button", { name: "Загрузить ставки" }).click();
  await page.locator("input[name=validFrom]").fill(new Date(Date.now() - 10 * 86_400_000).toISOString().slice(0, 10)); // «Окупаемость закупки» shows the bids in force by yesterday
  await page.locator("textarea[name=text]").fill("domain;hq;mq;lq\njapan-tube.demo;0,80;0,80;0,50\nnobody.demo;1;1;1");
  await page.getByRole("button", { name: "Сохранить ставки" }).click();
  await expect(page.getByText(/Ставки сохранены, сайтов: 1.*nobody\.demo/)).toBeVisible();
  await page.goto("/buying");
  await expect(page.getByTestId("buying-bids-block")).toContainText("(5)");
});

test("hypotheses: ours only, own statuses Тест · В работе · Готово, the hypothesis page edits it", async ({ page }) => {
  await login(page, "/hypotheses");
  await expect(page.getByRole("heading", { name: "Наши гипотезы", exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "Новая гипотеза" }).click();
  await page.locator("select[name=siteId]").selectOption({ label: "japan-tube.demo" });
  await page.locator("input[name=title]").fill("E2E: поднять флор баннеров");
  await page.locator("textarea[name=hypothesis]").fill("Если поднять флор баннеров до $1, то rev/1000 loads вырастет на 10%");
  await page.locator("input[name=impactMonth]").fill("150");
  await page.getByRole("button", { name: "Добавить" }).click();
  await expect(page.getByText(/Гипотеза добавлена/)).toBeVisible();
  const own = page.locator("li[data-scope]", { hasText: "E2E: поднять флор баннеров" });
  await expect(own.locator("[data-own-status=TESTING]")).toHaveText("Тест");
  // Status in one click: «В работе», then it is under the «В работе» tab of ours.
  await own.getByTestId("own-status").getByRole("button", { name: "В работе" }).click();
  await expect(page.getByText("Статус: В работе")).toBeVisible();
  await page.locator("a[data-tab=work]").click();
  await expect(page.locator("li[data-status=ACCEPTED]", { hasText: "E2E: поднять флор баннеров" })).toBeVisible();
  // Into the hypothesis: edit the title and add a note; the history lists both, «Готово» closes it.
  await page.locator("li[data-scope]", { hasText: "E2E: поднять флор баннеров" }).locator("a[data-open]").click();
  await expect(page).toHaveURL(/\/hypotheses\/[a-z0-9]+$/);
  await expect(page.getByTestId("hypothesis-status")).toHaveText("В работе");
  const form = page.getByTestId("hypothesis-edit");
  await form.locator("input[name=title]").fill("E2E: флор баннеров $1");
  await form.locator("textarea[name=note]").fill("Подняли флор на JP");
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText("Сохранено")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "E2E: флор баннеров $1" })).toBeVisible();
  await expect(page.getByTestId("hypothesis-history")).toContainText("заголовок");
  await expect(page.getByTestId("hypothesis-history")).toContainText("Подняли флор на JP");
  await page.getByTestId("own-status").getByRole("button", { name: "Готово" }).click();
  await expect(page.getByText("Статус: Готово")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("hypothesis-status")).toHaveText("Готово");
});

test("a site page shows its alerts with an action and its part of the analysis; the overview — the dearest findings", async ({ page }) => {
  await login(page, "/alerts");
  const link = page.locator("a[href^='/sites/']").first();
  await expect(link).toBeVisible();
  await link.click();
  await expect(page).toHaveURL(/\/sites\//);
  await expect(page.getByTestId("site-alerts")).toBeVisible();
  await expect(page.getByTestId("site-alerts").getByRole("button", { name: "Принято к сведению" }).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Анализ · \d+$/ })).toBeVisible();
  await page.goto("/overview");
  await expect(page.getByRole("heading", { name: "Проблемные зоны" })).toBeVisible();
  await page.getByRole("link", { name: "Весь анализ →" }).click();
  await expect(page).toHaveURL(/\/analysis/);
});

test("integrations: the backfill block shows the window, queues the job and reports progress", async ({ page }) => {
  await login(page, "/settings/integrations");
  await expect(page.getByRole("heading", { name: "Бэкфилл AdSpyglass" })).toBeVisible();
  const from = page.locator("input[name=from]").first();
  const before = await from.inputValue();
  await page.locator("select[name=mode]").selectOption("totals"); // switches the default window to the previous month
  await expect(from).not.toHaveValue(before);
  await page.getByRole("button", { name: "Запустить бэкфилл" }).click();
  await expect(page.getByText(/Бэкфилл \(только итоги\): \d+ из \d+ дней/).first()).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("backfill-progress")).toContainText(/готово 0 из \d+ дней/);
  await page.getByRole("button", { name: "Отменить" }).click();
  await expect(page.getByText("Бэкфилл отменён")).toBeVisible();
});

test("integrations: the backfill offers «sites, networks, money and cost» first and shows the stage", async ({ page }) => {
  await login(page, "/settings/integrations");
  await page.locator("select[name=mode]").selectOption("core");
  const iso = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  await page.locator("input[name=from]").first().fill(iso(12));
  await page.locator("input[name=to]").first().fill(iso(5));
  await page.getByRole("button", { name: /Запустить бэкфилл|Изменить окно/ }).click();
  await expect(page.getByText(/Бэкфилл \(сайты, сетки, деньги и расход, затем остальные разрезы\): 8 из 8 дней/).first()).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("backfill-stage")).toHaveText("этап 1 из 2: сайты, сетки, деньги и расход");
  await expect(page.getByTestId("backfill-progress")).toContainText("готово 0 из 8 дней");
  await page.getByRole("button", { name: "Отменить" }).click();
  await expect(page.getByText("Бэкфилл отменён")).toBeVisible();
});

test("integrations: the Metrika block takes the OAuth app and refuses a nonsense id; the connection row links to it", async ({ page }) => {
  await login(page, "/settings/integrations");
  const block = page.getByTestId("metrika-block");
  await expect(block).toBeVisible();
  await expect(page.getByRole("link", { name: "Настроить" })).toHaveAttribute("href", "#metrika");
  await block.locator("input[name=clientId]").fill("not valid!");
  await block.locator("input[name=clientSecret]").fill("secret");
  await block.getByRole("button", { name: "Сохранить приложение" }).click();
  await expect(block.getByText("ID приложения — строка")).toBeVisible();
  // Nothing was stored: the page still offers the app form, not the code step.
  await page.reload();
  await expect(page.getByTestId("metrika-block").locator("input[name=clientId]")).toBeVisible();
  await expect(page.getByTestId("metrika-block").locator("input[name=code]")).toHaveCount(0);
});

test("integrations: the ADOK request plan shows its cost live, saves, and the backfill text follows it", async ({ page }) => {
  await login(page, "/settings/integrations");
  const cuts = page.getByTestId("asg-cuts");
  await expect(cuts).toBeVisible();
  await expect(cuts.locator("input[name='cut:country']")).toBeDisabled(); // countries are the base of the geo pages: always on
  await expect(page.getByTestId("asg-hourly-note")).toContainText("вчера и сегодня"); // not an option any more: yesterday is re-read every hour (ADR 0026)
  await expect(cuts.locator("input[name=hourlyToday]")).toHaveCount(0);
  const cost = page.getByTestId("asg-plan-cost");
  const before = await cost.locator(".text-2xl").innerText();
  await cuts.locator("input[name='cut:ad_type']").uncheck();
  await expect(cost.locator(".text-2xl")).not.toHaveText(before); // the total reacts before saving
  await cuts.locator("input[name='cut:ad_type']").check();
  await page.getByRole("button", { name: "Сохранить план" }).click();
  await expect(page.getByText(/План сохранён/)).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("asg-cuts").locator("input[name='cut:ad_type']")).toBeChecked();
  await expect(page.getByText(/запросов на день для/)).toBeVisible(); // the backfill paragraph quotes the plan's per-day cost
});

test("integrations: Telegram — the bot token, the chat found by the bot, a preview of the digest and «send now»", async ({ page }) => {
  // A fake Bot API on the port the app is pointed at (TELEGRAM_API_BASE): nothing leaves the machine.
  const sent: { chat_id: string; text: string }[] = [];
  const api = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const method = (req.url ?? "").split("/").pop();
      if (method === "sendMessage") sent.push(JSON.parse(body));
      const result = method === "getMe" ? { username: "tubestat_e2e_bot" }
        : method === "getUpdates" ? [{ message: { chat: { id: 4242, type: "private", first_name: "Owner" } } }, { my_chat_member: { chat: { id: -100777, type: "supergroup", title: "TubeStat team" } } }]
        : method === "getChat" ? { id: -100555, type: "supergroup", title: "Менеджеры" } : { message_id: 1 };
      res.setHeader("Content-Type", "application/json").end(JSON.stringify({ ok: true, result }));
    });
  });
  await new Promise<void>((r) => api.listen(E2E_TELEGRAM_PORT, "127.0.0.1", r));
  try {
    await login(page, "/settings/integrations");
    const block = page.getByTestId("telegram-block");
    await block.locator("input[name=token]").fill("123");
    await block.getByRole("button", { name: "Подключить бота" }).click();
    await expect(block.getByText(/скопируйте его целиком из @BotFather/)).toBeVisible();
    await block.locator("input[name=token]").fill("123456789:AAe2etokene2etokene2etokene2etoken_x");
    await block.getByRole("button", { name: "Подключить бота" }).click();
    await expect(page.getByTestId("telegram-bot")).toContainText("@tubestat_e2e_bot");
    await expect(page.getByTestId("telegram-chat")).toHaveText("чат не выбран");
    await expect(block.getByRole("button", { name: "Отправить сейчас" })).toBeDisabled();
    await expect(page.locator("body")).not.toContainText("AAe2etoken"); // the token is never shown back

    await block.getByRole("button", { name: "Найти чат" }).click();
    await block.locator("select[name=chat]").selectOption({ label: "TubeStat team · группа" });
    await block.locator("select[name=hour]").selectOption("10");
    await block.locator("input[name=problemMin]").fill("25");
    await block.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect(page.getByText("Настройки сводки сохранены")).toBeVisible();
    await expect(page.getByTestId("telegram-chat")).toHaveText("→ TubeStat team");
    await expect(block.locator("input[name=problemMin]")).toHaveValue("25");
    await block.locator("input[name=problemMin]").fill("10");

    // A chat typed by hand is checked with getChat and replaces the picked one.
    await block.locator("input[name=manualChat]").fill("-100555");
    await block.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect(page.getByTestId("telegram-chat")).toHaveText("→ Менеджеры");

    // Link check from the server, the proxy form refuses nonsense, the worker how-to opens.
    await expect(page.getByTestId("telegram-route")).toHaveText("напрямую");
    await block.getByRole("button", { name: "Проверить связь" }).click();
    await expect(page.getByTestId("telegram-link")).toContainText("HTTPS getMe напрямую");
    await expect(page.getByTestId("telegram-link")).toContainText("✅");
    await block.locator("input[name=proxy]").fill("tg-proxy.workers.dev");
    await block.getByRole("button", { name: "Сохранить прокси" }).click();
    await expect(block.getByText(/Адрес вида https:\/\/….workers.dev/).first()).toBeVisible();
    await block.getByRole("button", { name: /Как сделать воркер в Cloudflare/ }).click();
    await expect(page.getByTestId("telegram-worker")).toContainText('url.hostname = "api.telegram.org"');

    // A task taken into work on the board shows in the digest under «В работе».
    const taskTitle = `E2E задача в работе ${Date.now()}`;
    await page.goto("/tasks");
    await page.locator("[data-quick-add=IN_PROGRESS]").click();
    await page.locator("[data-column=IN_PROGRESS] input[name=title]").fill(taskTitle);
    await page.locator("[data-column=IN_PROGRESS]").getByRole("button", { name: "Добавить" }).click();
    await expect(page.locator("[data-column=IN_PROGRESS] [data-task]", { hasText: taskTitle })).toBeVisible();
    await page.goto("/settings/integrations");

    await block.getByRole("button", { name: "Предпросмотр" }).click();
    const preview = page.getByTestId("telegram-preview");
    await expect(preview).toContainText("🗒 Задачи");
    await expect(preview).toContainText(new RegExp(`⏳ В работе[\\s\\S]*${taskTitle}`));
    await expect(preview).toContainText("📊 TubeStat ·");
    await expect(preview).toContainText(/💰 Выручка \$[\d ]+/);
    await expect(preview).toContainText(/AdSpyglass +\$[\d ]+ [▓░]{10} +\d+%/);
    await expect(preview).toContainText(/Фикс-дилы +\$[\d ]+ [▓░]{10} +\d+%/);
    await expect(preview).toContainText("🗂 Бандлы");
    await expect(preview).toContainText("выруч.  маржа");
    await expect(preview).toContainText("🧩 Форматы (AdSpyglass, без фикс-дилов)");
    await expect(preview).toContainText("⚠️ Проблемы от $10/день"); // demo data has big alerts: grouped, in $ a day, with what to do
    await expect(preview).toContainText("/день");
    await expect(preview).toContainText("👉");
    await expect(preview).toContainText(/ℹ️ Ещё \d+ алерт/); // the small ones are one line
    await expect(preview).not.toContainText(/и ещё \d+$/m);

    await block.getByRole("button", { name: "Отправить сейчас" }).click();
    await expect(page.getByText(/Сводка за вчера \(по \d{4}-\d{2}-\d{2}\) отправлена в Telegram/)).toBeVisible();
    expect(sent.length).toBeGreaterThanOrEqual(1); // one message, or the numbers and then the problems
    expect(sent.every((m) => m.chat_id === "-100555" && m.text.length <= 4096)).toBe(true);
    expect(sent[0].text).toContain("<b>TubeStat ·");
    expect(sent.map((m) => m.text).join("")).toContain("<pre>");

    // The week and the month: their own preview and «send now»; the Monday / 1st switches are saved.
    await block.getByTestId("telegram-kind").selectOption("week");
    await block.getByRole("button", { name: "Предпросмотр" }).click();
    await expect(preview).toContainText(/📅 TubeStat · неделя \d+/);
    await expect(preview).toContainText("к прошлой неделе");
    await expect(preview).toContainText(/🔍 Почему выручка [+−]\$[\d ]+/); // the change explained: traffic, revenue per 1000 loads, where
    await expect(preview).toContainText(/Трафик [+−]?\d+%|доход на 1000 загрузок/);
    await block.getByTestId("telegram-kind").selectOption("month");
    await block.getByRole("button", { name: "Предпросмотр" }).click();
    await expect(preview).toContainText(/🗓 TubeStat · [а-я]+ \d{4}/);
    const before = sent.length;
    await block.getByRole("button", { name: "Отправить сейчас" }).click();
    await expect(page.getByText(/Отчёт за месяц \(по \d{4}-\d{2}-\d{2}\) отправлен в Telegram/)).toBeVisible();
    expect(sent.slice(before)[0].text).toContain("🗓 <b>TubeStat ·");
    await block.getByTestId("telegram-weekly").uncheck();
    await block.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect(page.getByText("Настройки сводки сохранены").last()).toBeVisible(); // a second toast after the first save
    await page.reload();
    await expect(page.getByTestId("telegram-weekly")).not.toBeChecked();
    await expect(page.getByTestId("telegram-monthly")).toBeChecked();

    await page.reload();
    await expect(page.getByRole("row", { name: /digest/ }).first()).toBeVisible(); // the send is in the 7-day log
    await page.getByTestId("telegram-block").getByRole("button", { name: "Отключить" }).click();
    await expect(page.getByText("Бот отключён, токен удалён")).toBeVisible();
    await expect(page.getByTestId("telegram-block").locator("input[name=token]")).toBeVisible();
  } finally { await new Promise((r) => api.close(r)); }
});

test("integrations: Slack — the bot token, a channel from the list, the week and the day sent in Slack mrkdwn", async ({ page }) => {
  const posts: { channel: string; text: string }[] = [];
  const api = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const method = (req.url ?? "").split("/").pop()!.split("?")[0];
      if (method === "chat.postMessage") posts.push(JSON.parse(body));
      const result = method === "auth.test" ? { team: "Mavs", user: "tubestat" }
        : method === "conversations.info" ? { channel: { id: "G0E2E0009", name: "stat-private", is_private: true, is_member: true } }
        : method === "conversations.list" ? { channels: [{ id: "C0E2E0001", name: "tube-stats", is_member: true }, { id: "G0E2E0002", name: "money", is_private: true }] } : { ts: "1.0" };
      res.setHeader("Content-Type", "application/json").end(JSON.stringify({ ok: true, ...result }));
    });
  });
  await new Promise<void>((r) => api.listen(E2E_SLACK_PORT, "127.0.0.1", r));
  try {
    await login(page, "/settings/integrations");
    const block = page.getByTestId("slack-block");
    await block.locator("input[name=token]").fill("xoxp-not-a-bot");
    await block.getByRole("button", { name: "Подключить Slack" }).click();
    await expect(block.getByText(/Нужен Bot User OAuth Token/)).toBeVisible();
    await block.locator("input[name=token]").fill(["xoxb", "1111111111", "2222222222222", "e2etoken".repeat(3)].join("-"));
    await block.getByRole("button", { name: "Подключить Slack" }).click();
    await expect(page.getByTestId("slack-team")).toHaveText("Mavs · бот tubestat");
    await expect(page.locator("body")).not.toContainText("e2etoken");
    await block.getByRole("button", { name: "Найти каналы" }).click();
    await block.locator("select[name=channel]").selectOption({ label: "#tube-stats · бот в канале" });
    await block.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect(page.getByTestId("slack-channel")).toHaveText("→ #tube-stats");
    await block.locator("input[name=channelId]").fill("https://mavs.slack.com/archives/G0E2E0009");
    await block.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect(page.getByTestId("slack-channel")).toHaveText("→ #stat-private");
    await block.getByRole("button", { name: "Найти каналы" }).click();
    await block.getByTestId("slack-search").fill("tube");
    await block.locator("select[name=channel]").selectOption({ label: "#tube-stats · бот в канале" });
    await block.getByRole("button", { name: "Сохранить", exact: true }).click();
    await expect(page.getByTestId("slack-channel")).toHaveText("→ #tube-stats");
    await block.getByTestId("slack-kind").selectOption("week");
    await block.getByRole("button", { name: "Отправить в Slack" }).click();
    await expect(page.getByText(/Отчёт за неделю \(по \d{4}-\d{2}-\d{2}\) отправлен в Slack/)).toBeVisible();
    await block.getByTestId("slack-kind").selectOption("day");
    await block.getByRole("button", { name: "Отправить в Slack" }).click();
    await expect(page.getByText(/Сводка за вчера \(по \d{4}-\d{2}-\d{2}\) отправлена в Slack/)).toBeVisible();
    expect(posts[0].text.startsWith("📅 *TubeStat · неделя")).toBe(true);
    expect(posts.slice(1).some((p) => p.text.startsWith("📊 *TubeStat · "))).toBe(true);
    expect(posts.every((p) => p.channel === "C0E2E0001" && !/<\/?(b|i|pre)>/.test(p.text))).toBe(true);
    // the week stands out with a header block; the block lists the last send of each report
    expect((posts[0] as unknown as { blocks?: { type: string; text: { text: string } }[] }).blocks?.[0]).toMatchObject({ type: "header", text: { text: expect.stringMatching(/^📅 Итоги недели · /) } });
    await page.reload();
    await expect(page.getByTestId("slack-runs")).toContainText(/Отчёт за неделю по \d{4}-\d{2}-\d{2}: отправлен/);
    await expect(page.getByTestId("slack-runs")).toContainText(/Сводка за день по \d{4}-\d{2}-\d{2}: отправлен/);
    expect(posts.filter((p) => p.text.startsWith("📅") || p.text.startsWith("📊")).every((p) => p.text.includes("```"))).toBe(true);
    await block.getByRole("button", { name: "Отключить" }).click();
    await expect(page.getByText("Slack отключён, токен удалён")).toBeVisible();
  } finally { await new Promise((r) => api.close(r)); }
});

test("integrations: the ADOK speed — «Максимум» shows 0.25 s and 8 in parallel, back to «Бережно»", async ({ page }) => {
  await login(page, "/settings/integrations");
  const form = page.getByTestId("asg-speed-form");
  await form.locator("select[name=preset]").selectOption("max");
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText(/Скорость: Максимум/)).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("asg-speed")).toHaveText("0.25 с между запросами · 8 параллельно");
  await page.getByTestId("asg-speed-form").locator("select[name=preset]").selectOption("careful");
  await page.getByTestId("asg-speed-form").getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText(/Скорость: Бережно/)).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("asg-speed")).toContainText("по одному");
});

test("integrations: the daily ADOK budget is ours to change — a number, or «без лимита» that drops the bar and the plan ceiling", async ({ page }) => {
  await login(page, "/settings/integrations");
  const form = page.getByTestId("asg-budget");
  await form.locator("input[name='daily']").fill("1200");
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText(/Суточный бюджет: 1200 запросов/)).toBeVisible();
  await expect(page.getByTestId("asg-used")).toContainText("/ 1200");
  await expect(page.getByTestId("asg-plan-cost")).toContainText("из 1200");
  await form.getByTestId("budget-unlimited").check();
  await form.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText(/Лимит снят/)).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("asg-used")).toContainText("без лимита");
  await expect(page.getByTestId("asg-plan-cost")).toContainText("без ограничения");
  await expect(page.getByTestId("budget-unlimited")).toBeChecked();
  await page.getByTestId("budget-unlimited").uncheck(); // back to the default for the other scenarios
  await page.getByTestId("asg-budget").locator("input[name='daily']").fill("800");
  await page.getByTestId("asg-budget").getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText(/Суточный бюджет: 800 запросов/)).toBeVisible();
});

test("buying: one tree site → tier → format with revenue, cost and CPM; tier and format chips in the URL; a bid changes the tier's cost", async ({ page }) => {
  await login(page, "/buying");
  await expect(page.getByRole("heading", { name: "Окупаемость закупки" })).toBeVisible();
  const tree = page.getByTestId("buying-tree");
  await expect(tree.locator("thead")).toContainText("ДоходРасходCPM");
  await expect(tree.getByTestId("buying-site-row").first()).toContainText("оценка");
  await expect(page.getByTestId("buying-computed")).toContainText(/точно посчитано 0 из \d+ сайтов/);
  // one site: opens to tiers, a tier opens to formats; the cost stays on the tier
  const sites = await page.getByTestId("buying-site").locator("option").allTextContents();
  await page.getByTestId("buying-site").selectOption(sites[1]);
  await expect(page).toHaveURL(new RegExp(`site=${sites[1].replace(/\./g, "\\.")}`));
  await expect(tree.getByTestId("buying-site-row")).toHaveCount(1);
  await expect(tree.getByTestId("buying-tier-row").first()).toContainText("T1");
  await tree.getByTestId("buying-tier-row").first().click();
  const fmtRow = tree.getByTestId("buying-format-row").first();
  await expect(fmtRow).toContainText("$");
  await expect(fmtRow.locator("td").nth(2)).toHaveText("—");
  // chips
  await page.getByTestId("buying-tiers").getByRole("button", { name: "T1" }).click();
  await expect(page).toHaveURL(/tiers=1(&|$)/);
  await expect(tree.getByTestId("buying-tier-row")).toHaveCount(1);
  await page.getByTestId("buying-formats").getByRole("button", { name: "Popunder" }).click();
  await expect(page).toHaveURL(/fmt=POPUNDER/);
  await tree.getByTestId("buying-tier-row").first().click();
  await expect(tree.getByTestId("buying-format-row")).toHaveCount(1);
  await expect(tree.getByTestId("buying-format-row")).toContainText("Popunder");
  // a bid for a source on T1 changes the tier's cost
  const costBefore = await tree.getByTestId("buying-tier-row").first().locator("td").nth(2).innerText();
  await page.getByTestId("buying-bids-block").locator("summary").click();
  const bids = page.getByTestId("buying-bids");
  await bids.locator("select[name=sourceSlug]").selectOption({ index: 1 });
  await bids.locator("input[name=cpm]").fill("50");
  await bids.locator("input[name=validFrom]").fill("2026-01-01");
  await bids.getByRole("button", { name: "Сохранить ставку" }).click();
  await expect(page.getByText("Ставка сохранена")).toBeVisible();
  await expect(bids.locator("tbody tr").first()).toContainText("$50.00");
  await expect(tree.getByTestId("buying-tier-row").first().locator("td").nth(2)).not.toHaveText(costBefore);
  await bids.getByRole("button", { name: "Удалить" }).click();
  await expect(page.getByText("Ставка удалена")).toBeVisible();
  // the exact run says why it cannot (no ADOK credentials in E2E); the estimate stays
  await tree.getByRole("button", { name: "Посчитать точно" }).click();
  await expect(page.getByText(/ASG_AUTH_EMAIL/).first()).toBeVisible();
  await expect(tree.getByTestId("buying-site-row").first()).toContainText("оценка");
  await page.getByTestId("buying-filters-block").locator("summary").click();
  await expect(page.getByTestId("buying-filters")).toContainText("фильтр не найден");
  await expect(page.getByTestId("buying-check")).toBeVisible();
});

test("DMCA: the form opens on the site the visitor came from, takes URLs, a file and the e-mail; the team sees it new, takes it, closes it", async ({ page, browser }) => {
  // a visitor without a session
  const visitor = await browser.newContext();
  const v = await visitor.newPage();
  await v.goto("/dmca?site=japan-tube.demo");
  await expect(v.getByRole("heading", { name: "DMCA notice" })).toBeVisible();
  await expect(v.locator(".lp .lp-nav").getByRole("link", { name: "XHub Traffic" })).toHaveAttribute("href", "/"); // the landing's own look and nav
  await expect(v.getByTestId("dmca-mail")).toHaveAttribute("href", /^mailto:ads@xhubtraffic\.com\?subject=DMCA/);
  const form = v.getByTestId("dmca-form");
  await expect(form.locator("select[name=domain]")).toHaveValue("japan-tube.demo");
  // the form helps as it is filled: tips, a live count of the links, a checklist on the side
  await expect(form.getByRole("note")).toHaveCount(3);
  await expect(v.getByTestId("dmca-checklist")).toContainText("1 of 6"); // the site came preselected
  await form.locator("textarea[name=urls]").fill("https://japan-tube.demo/video/1\njapan-tube.demo/video/2");
  await expect(form.getByTestId("dmca-url-hint")).toContainText("1 entry is not a link");
  await form.locator("textarea[name=urls]").fill("https://japan-tube.demo/video/1\nhttps://japan-tube.demo/video/2");
  await expect(form.getByTestId("dmca-url-hint")).toHaveText("2 links recognised");
  await form.locator("textarea[name=description]").fill("Our film «E2E» is uploaded without a licence");
  await v.waitForTimeout(3_100); // the form refuses posts faster than a person
  await form.getByRole("button", { name: "Send notice" }).click();
  await expect(form.getByText("Enter a valid e-mail: we reply there")).toBeVisible(); // the e-mail is required
  await form.locator("input[name=email]").fill("legal@e2e.test");
  await form.locator("input[name=name]").fill("E2E Legal");
  await form.getByTestId("dmca-files").setInputFiles({ name: "proof.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 e2e") });
  await expect(form.getByTestId("dmca-picked")).toContainText("proof.pdf");
  await form.getByRole("button", { name: "Send notice" }).click();
  await expect(form.getByText("Both statements are required for a DMCA notice")).toBeVisible();
  await form.locator("input[name=goodFaith]").check();
  await form.locator("input[name=accuracy]").check();
  await form.locator("input[name=signature]").fill("E2E Legal");
  await expect(v.getByTestId("dmca-checklist")).toContainText("6 of 6");
  await expect(form).toContainText("Everything is in place");
  await form.getByRole("button", { name: "Send notice" }).click();
  await expect(v.getByTestId("dmca-done")).toContainText(/DMCA-\d{4}/);
  await visitor.close();
  // the team
  await login(page, "/complaints");
  await expect(page.getByRole("link", { name: /DMCA/ }).first()).toBeVisible();
  const row = page.getByTestId("dmca-list").locator("tr", { hasText: "japan-tube.demo" }).first();
  await expect(row).toContainText("legal@e2e.test");
  await row.getByRole("link").click();
  await expect(page.getByTestId("dmca-urls")).toContainText("https://japan-tube.demo/video/2");
  await expect(page.getByTestId("dmca-file-list")).toContainText("proof.pdf");
  const download = page.waitForEvent("download");
  await page.getByTestId("dmca-file-list").getByRole("link", { name: "proof.pdf" }).click();
  expect((await download).suggestedFilename()).toBe("proof.pdf");
  const actions = page.getByTestId("dmca-actions");
  await actions.locator("input[name=assignee]").fill("Даниил");
  await actions.getByRole("button", { name: "Взять в работу" }).click();
  await expect(page.getByText("Жалоба в работе")).toBeVisible();
  await actions.locator("select[name=resolution]").selectOption("REMOVED");
  await actions.getByRole("button", { name: "Закрыть" }).click();
  await expect(page.getByText("Жалоба закрыта")).toBeVisible();
  await page.goto("/complaints?status=CLOSED");
  await expect(page.getByTestId("dmca-list")).toContainText("Контент удалён");
  await expect(page.getByTestId("dmca-tabs")).toContainText("Новые 0");
});

test("landing: bundles with their sites, formats, volumes and CPM come from the system; a request lands in «Заявки»; the owner hides a bundle, renames a niche, sets contacts", async ({ page, browser }) => {
  // an advertiser without a session
  const visitor = await browser.newContext();
  const v = await visitor.newPage();
  await v.goto("/");
  await expect(v.getByTestId("lp-live")).toContainText("Live inventory");
  await expect(v.getByTestId("lp-stats")).toContainText(/\d+(\.\d+)?[KMB]/); // monthly page views of the demo network
  // the first screen already shows the inventory: formats with what is open today
  await expect(v.getByTestId("lp-board")).toContainText("Popunder");
  await expect(v.getByTestId("lp-board")).toContainText(/Open · \d+ sites?|Buyout · \d+ sites?/);
  expect(await v.evaluate(() => getComputedStyle(document.querySelector(".lp")!).colorScheme)).toBe("light"); // a light page, by design
  // the owner's logo, served to visitors without a session
  await expect.poll(() => v.locator(".lp-nav .lp-logo img").evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  expect((await v.request.get("/brand/xhub-traffic.png")).headers()["content-type"]).toBe("image/png");
  // the inventory: pick a bundle — its sites, and its formats with availability, monthly volume and CPM
  const niches = v.getByTestId("lp-bundles");
  for (const slug of ["all", "jav", "hentai", "gay", "trans", "top"]) await expect(niches.locator(`[data-niche=${slug}]`)).toBeVisible();
  await expect(niches.locator("[data-niche=all]")).toHaveAttribute("aria-selected", "true");
  await niches.locator("[data-niche=trans]").click();
  await expect(v.getByTestId("lp-pane").getByRole("heading", { name: "Trans" })).toBeVisible();
  const sites = v.getByTestId("lp-bundle-sites");
  await expect(sites.locator("tbody tr")).toHaveCount(2);
  await expect(sites).toContainText("trans-tube.demo");
  await expect(sites.locator("tr[data-site='trans-tube.demo']")).toContainText("Trans Tube"); // a site is called by its name
  await expect(sites).not.toContainText("japan-tube.demo");
  const lines = v.getByTestId("lp-bundle-formats");
  await expect(lines.locator("[data-format=popunder]")).toContainText(/Open|Buyout|Booked/);
  await expect(lines.locator("[data-format=popunder]")).toContainText(/\d+(\.\d+)?[KMB]/); // impressions a month
  await expect(lines.locator("[data-format=popunder] [data-cpm]")).toHaveText(/^\$\d+(\.\d\d)?$/); // the average CPM in rotation
  await niches.locator("[data-niche=all]").click();
  await expect(sites).toContainText("japan-tube.demo");
  // formats of the inventory, each with what is free
  const formats = v.getByTestId("lp-formats");
  await expect(formats.locator("[data-format=popunder]")).toContainText("Popunder");
  await expect(formats.locator("[data-format=native]")).toHaveAttribute("data-status", /open|rotation|booked/);
  // the audience: the top countries grouped by tier with their monthly volume, and the tiers themselves
  await expect(v.getByTestId("lp-geo").locator("tbody tr").first()).toContainText(/Tier 1\s*\d+(\.\d+)?[KMB]/);
  await expect(v.getByTestId("lp-tiers")).toContainText(/Tier 1\s*\d+%/);
  await expect(v.getByTestId("lp-countries")).toContainText(/\d+\s*countries/);
  expect(await v.evaluate(() => getComputedStyle(document.querySelector(".lp")!).fontFamily)).toContain("Geist");
  // every road leads to the ad desk: the first screen, the contact block, the footer and the dock that follows the page
  await expect(v.getByTestId("lp-reach").getByRole("link", { name: "@daniil_xhubtraffic" })).toHaveAttribute("href", "https://t.me/daniil_xhubtraffic");
  await expect(v.getByTestId("lp-direct").getByRole("link", { name: /ads@xhubtraffic\.com/ })).toHaveAttribute("href", /^mailto:ads@xhubtraffic\.com\?subject=/);
  await expect(v.getByTestId("lp-foot-contacts")).toContainText("ads@xhubtraffic.com");
  await formats.scrollIntoViewIfNeeded();
  const dock = v.getByTestId("lp-dock");
  await dock.getByRole("button", { name: "Talk to us" }).click();
  await expect(dock.getByRole("link", { name: /Telegram · fastest/ })).toHaveAttribute("href", "https://t.me/daniil_xhubtraffic");
  await expect(dock.getByRole("link", { name: /Leave a brief/ })).toBeVisible();
  await v.keyboard.press("Escape");
  // «Request rates» on a site and on a format brings the choice into the form
  await niches.locator("[data-niche=trans]").click();
  await sites.locator("tr[data-site='trans-tube.demo']").getByRole("button", { name: "Request" }).click();
  await formats.locator("[data-format=native]").getByRole("button", { name: "Request rates" }).click();
  const form = v.getByTestId("lp-lead-form");
  await expect(form.getByTestId("lp-lead-sites")).toContainText("trans-tube.demo");
  await expect(form.getByRole("button", { name: "Native", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(form.getByRole("button", { name: "Trans", exact: true })).toHaveAttribute("aria-pressed", "true");
  await form.locator("input[name=name]").fill("E2E Buyer");
  await form.locator("input[name=company]").fill("E2E Media");
  await form.getByRole("button", { name: "Popunder", exact: true }).click();
  await form.locator("select[name=budget]").selectOption("$5k – $20k / mo");
  await form.locator("textarea[name=message]").fill("Dating offer, US and DE");
  await v.waitForTimeout(2_600); // the form drops posts faster than a person
  await form.getByRole("button", { name: "Get rates" }).click();
  await expect(form.getByText("Enter a valid e-mail: we reply there")).toBeVisible();
  await form.locator("input[name=email]").fill("buyer@e2e.test");
  await form.getByRole("button", { name: "Get rates" }).click();
  await expect(v.getByTestId("lp-lead-done")).toContainText(/REQ-\d{4}/);
  // the team
  await login(page, "/leads");
  await expect(page.locator("aside").getByRole("link", { name: /Заявки/ })).toBeVisible();
  const row = page.getByTestId("lead-list").locator("li", { hasText: "buyer@e2e.test" });
  await expect(row).toContainText("E2E Buyer, E2E Media");
  await expect(row).toContainText("Ниши: Trans");
  await expect(row).toContainText("Форматы: Native, Popunder");
  await expect(row).toContainText("Sites: trans-tube.demo");
  await expect(row).toContainText("Dating offer, US and DE");
  await row.locator("textarea[name=note]").fill("Отправили прайс");
  await row.getByRole("button", { name: "Обработана" }).click();
  await expect(page.getByText("Заявка обработана")).toBeVisible();
  await expect(page.getByTestId("lead-tabs")).toContainText("Новые 0");
  await page.goto("/leads?status=DONE");
  await expect(page.getByTestId("lead-list")).toContainText("Отправили прайс");
  // what the landing shows
  await page.goto("/settings/landing");
  await expect(page.getByTestId("landing-contacts").locator("input[name=email]")).toHaveValue("ads@xhubtraffic.com");
  await expect(page.getByTestId("landing-contacts").locator("input[name=telegram]")).toHaveValue("@daniil_xhubtraffic");
  await page.getByLabel("Показывать Топ-сайты").uncheck();
  await page.getByTestId("landing-cpm").locator("input").uncheck(); // rates off: the page says «on request»
  await page.getByTestId("landing-rates").locator("input[name='rate:native']").fill("1,25"); // …except the owner's own price
  await page.getByLabel("Название japan-tube.demo").fill("Japan Tube HD");
  await page.getByLabel("Публичное название JAV").fill("Japanese");
  await page.getByTestId("landing-contacts").locator("input[name=email]").fill("ads@e2e.test");
  await page.getByTestId("landing-contacts").locator("input[name=telegram]").fill("https://t.me/xhub_e2e");
  await page.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText("Лендинг обновлён")).toBeVisible();
  await v.reload();
  await expect(niches.locator("[data-niche=top]")).toHaveCount(0);
  await expect(niches.locator("[data-niche=jav]")).toContainText("Japanese");
  await expect(v.getByTestId("lp-bundle-formats").locator("[data-format=popunder] [data-cpm]")).toHaveText("on request");
  await expect(v.getByTestId("lp-bundle-formats").locator("[data-format=native] [data-cpm]")).toHaveText("from $1.25");
  await expect(v.getByTestId("lp-bundle-sites").locator("tr[data-site='japan-tube.demo']")).toContainText("Japan Tube HD");
  await expect(v.getByTestId("lp-direct")).toContainText("ads@e2e.test");
  await expect(v.getByTestId("lp-direct").getByRole("link", { name: /@xhub_e2e/ })).toHaveAttribute("href", "https://t.me/xhub_e2e");
  await visitor.close();
  // back to the default for the other scenarios
  await page.getByLabel("Показывать Топ-сайты").check();
  await page.getByTestId("landing-cpm").locator("input").check();
  await page.getByTestId("landing-rates").locator("input[name='rate:native']").fill("");
  await page.getByLabel("Название japan-tube.demo").fill("");
  await page.getByLabel("Публичное название JAV").fill("");
  await page.getByTestId("landing-contacts").locator("input[name=email]").fill("ads@xhubtraffic.com");
  await page.getByTestId("landing-contacts").locator("input[name=telegram]").fill("@daniil_xhubtraffic");
  await page.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText("Лендинг обновлён").first()).toBeVisible();
});

test("site page: KPI cards compare with the bundle and the network, «Динамика» draws the cut by day, «Качество данных» lists the sources", async ({ page }) => {
  await login(page, "/sites/japan-tube.demo?preset=30d");
  await expect(page.locator("[data-compare]").first()).toBeVisible();
  await expect(page.locator("[data-compare]").first()).toContainText(/медиана бандла|сети/);
  await expect(page.getByTestId("data-quality")).toBeVisible();
  await expect(page.getByTestId("data-quality").locator("li")).toHaveCount(5);
  await page.getByTestId("trend-toggle").click();
  await expect(page).toHaveURL(/trend=1/);
  await expect(page.getByTestId("trend-chart")).toBeVisible();
  await page.getByRole("link", { name: "Форматы" }).last().click();
  await expect(page).toHaveURL(/by=formats/);
  await expect(page.getByText("Fill rate форматов по дням")).toBeVisible();
});

test("tiers: the settings page changes a country's tier with an audit line, the geo page filters by tier, the deal form offers T1–T5", async ({ page }) => {
  await login(page, "/settings/geo");
  await expect(page.getByTestId("tiers-table")).toBeVisible();
  await page.locator("input[name=bulk]").fill("T2: JP");
  await page.getByRole("button", { name: "Применить" }).click();
  await expect(page.getByText(/Изменено стран: 1/)).toBeVisible();
  await expect(page.getByText(/JP: T1 → T2/)).toBeVisible();
  await page.goto("/geo?preset=30d&tier=2");
  await expect(page.getByTestId("tier-chips")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Страны · T2" })).toBeVisible();
  await expect(page.locator("section", { hasText: "Страны · T2" }).locator("table tbody").first()).toContainText("JP");
  await page.goto("/deals");
  await page.getByRole("button", { name: /Новый дил|Новый фикс-дил/ }).first().click();
  await expect(page.getByTestId("deal-tiers")).toBeVisible();
  await expect(page.getByTestId("deal-tiers").locator("input[name=geoTiers]")).toHaveCount(5);
});

test("deal copy: «Копировать на новый срок» fills the next term, ends an open-ended source the day before, links both", async ({ page }) => {
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
  await login(page, "/deals");
  await page.getByRole("row", { name: /JP спонсорский баннер/ }).first().getByRole("link").first().click();
  await expect(page).toHaveURL(/\/deals\/[a-z0-9]+$/);
  const source = page.url();
  await page.getByRole("button", { name: "Копировать на новый срок" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Копия дила на новый срок")).toBeVisible();
  await expect(dialog.locator("input[name=title]")).toHaveValue("JP спонсорский баннер");
  await expect(dialog.locator("input[name=startsAt]")).toHaveValue(next); // open-ended: from the 1st of next month
  await expect(dialog.getByTestId("end-source").locator("input")).toBeChecked();
  await dialog.locator("input[name=price]").fill("0.9");
  await dialog.getByRole("button", { name: "Создать копию" }).click();
  await page.waitForURL((u) => /\/deals\/[a-z0-9]+$/.test(u.pathname) && u.toString() !== source); // the new deal opens
  await expect(page.getByText("копия дила")).toBeVisible();
  await page.goto("/deals?status=future");
  await expect(page.getByRole("row", { name: /JP спонсорский баннер/ })).toBeVisible();
  await page.goto(source);
  await expect(page.getByText("скопирован на новый срок")).toBeVisible();
  await expect(page.getByText("копия на новый срок").first()).toBeVisible(); // the source's end, with its reason
});

test("tasks: add a card in «Бэклог», fill it like a Notion page, drag it to «В работе», filter by assignee and period, finish it", async ({ page }) => {
  const now = new Date();
  const mid = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 15)).toISOString().slice(0, 10);
  await login(page, "/tasks");
  await expect(page.getByRole("heading", { name: "Задачи", exact: true })).toBeVisible();
  const backlog = page.locator("[data-column=BACKLOG]");
  await page.locator("[data-quick-add=BACKLOG]").click();
  await backlog.locator("input[name=title]").fill("E2E поднять флор баннеров");
  await backlog.getByRole("button", { name: "Добавить" }).click();
  await expect(backlog.locator("[data-task]", { hasText: "E2E поднять флор баннеров" })).toBeVisible();
  // Open the card: every field, a new assignee joins the team.
  await backlog.locator("[data-task]", { hasText: "E2E поднять флор баннеров" }).getByRole("link").click();
  await expect(page).toHaveURL(/task=/);
  const panel = page.getByTestId("task-panel");
  await panel.locator("input[name=assignee]").fill("Даниил");
  await panel.locator("select[name=impact]").selectOption("REVENUE");
  await panel.locator("select[name=siteId]").selectOption({ label: "japan-tube.demo" });
  await panel.locator("select[name=format]").selectOption("BANNER");
  await panel.locator("input[name=advertiser]").fill("Sakura Media");
  await panel.locator("input[name=impactMonth]").fill("400");
  await panel.locator("input[name=dueDate]").fill(mid);
  await panel.getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText("Задача сохранена")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("task-history")).toContainText("исполнитель");
  await page.getByTestId("task-panel").getByRole("button", { name: "Закрыть" }).click();
  await expect(page).not.toHaveURL(/task=/);
  // Drag to «В работе».
  const card = page.locator("[data-column=BACKLOG] [data-task]", { hasText: "E2E поднять флор баннеров" });
  // The board moves the card at once and saves it in the background (a server action POST): wait for the save before reloading.
  const saved = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/tasks" && r.ok());
  await card.dragTo(page.locator("[data-column=IN_PROGRESS]"));
  await expect(page.locator("[data-column=IN_PROGRESS] [data-task]", { hasText: "E2E поднять флор баннеров" })).toBeVisible();
  await saved;
  await page.reload();
  const inWork = page.locator("[data-column=IN_PROGRESS] [data-task]", { hasText: "E2E поднять флор баннеров" });
  await expect(inWork).toContainText("Выручка");
  await expect(inWork).toContainText("japan-tube.demo");
  await expect(inWork).toContainText("Д"); // the assignee's initials
  // Filters and periods.
  await page.locator("select[data-filter=assignee]").selectOption("Даниил");
  await expect(page).toHaveURL(/assignee=/);
  await expect(page.locator("[data-task]")).toHaveCount(1);
  await page.locator("a[data-period=month]").click();
  await expect(page.locator("[data-task]", { hasText: "E2E поднять флор баннеров" })).toBeVisible();
  await page.locator("a[data-period=next_month]").click();
  await expect(page.locator("[data-task]")).toHaveCount(0);
  await page.locator("a[data-view=periods]").click();
  await expect(page.getByTestId("task-periods-view")).toBeVisible();
  // Finish it from its panel; the team page lists the new name.
  await page.goto("/tasks");
  await page.locator("[data-task]", { hasText: "E2E поднять флор баннеров" }).getByRole("link").click();
  await page.getByTestId("task-panel").locator("select[name=status]").selectOption("DONE");
  await page.getByTestId("task-panel").getByRole("button", { name: "Сохранить" }).click();
  await expect(page.getByText("Задача сохранена")).toBeVisible();
  await page.goto("/tasks");
  await expect(page.locator("[data-column=DONE] [data-task]", { hasText: "E2E поднять флор баннеров" })).toBeVisible();
  await page.goto("/settings/team");
  await expect(page.getByTestId("team").locator("input[name=name]")).toHaveValue("Даниил");
});

test("what if: a cost cut weighed next to the plan — the margin «если» shows the effect, the plan stays as is until «В план»", async ({ page }) => {
  await login(page, "/forecast?view=months&h=3");
  const block = page.getByTestId("what-if");
  await page.getByRole("button", { name: "Добавить вариант" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByTestId("what-if-pick").selectOption({ index: 1 }); // the first thing that costs money now
  await expect(dialog.locator("input[name=current]")).not.toHaveValue("");
  await dialog.locator("input[name=title]").fill("E2E срезать расход");
  await dialog.locator("input[name=target]").fill("0");
  await dialog.getByRole("button", { name: "Посчитать" }).click();
  await expect(page.getByText(/Вариант посчитан/)).toBeVisible();
  await expect(block.locator("[data-what-if]", { hasText: "E2E срезать расход" })).toContainText("+$");
  await expect(page.getByTestId("what-if-table")).toBeVisible();
  await expect(page.getByText(/Если сделать включённые варианты/)).toBeVisible();
  // Switched off it stops counting; «В план» turns it into a planned line.
  await block.locator("[data-what-if]", { hasText: "E2E срезать расход" }).getByRole("button", { name: "Выключить" }).click();
  await expect(page.getByTestId("what-if-table")).toHaveCount(0);
  await block.locator("[data-what-if]", { hasText: "E2E срезать расход" }).getByRole("button", { name: "В план" }).click();
  await expect(page.getByText(/Перенесено в план/)).toBeVisible();
  await expect(block.locator("[data-what-if]", { hasText: "E2E срезать расход" })).toContainText("в плане");
  await expect(page.locator("[data-item]", { hasText: "E2E срезать расход" })).toBeVisible(); // now a line of the month panel
});
