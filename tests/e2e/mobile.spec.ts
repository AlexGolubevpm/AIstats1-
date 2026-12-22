import { expect, test } from "@playwright/test";
import { login } from "./helpers";

// Phone layout: the sidebar is a drawer behind a top bar, nothing overflows the viewport sideways.
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

const PAGES = ["/overview", "/finance", "/forecast", "/sites", "/geo", "/buying", "/deals", "/deals?tab=payments", "/inventory", "/alerts", "/analysis", "/hypotheses", "/settings/sites", "/settings/bundles", "/settings/networks", "/settings/costs", "/settings/integrations", "/settings/access", "/settings/landing", "/leads"];

test("mobile: drawer menu, no horizontal overflow on every page", async ({ page }) => {
  await login(page, "/sites");
  // The desktop sidebar is off-canvas; the top bar with the burger is visible.
  const aside = page.locator("aside");
  await expect(page.getByRole("button", { name: "Открыть меню" })).toBeVisible();
  await expect(aside.getByRole("link", { name: "Финансы" })).not.toBeInViewport();
  for (const path of PAGES) {
    await page.goto(path);
    await expect(page.locator("h1").first()).toBeVisible();
    const { vw, over } = await page.evaluate(() => ({ vw: window.innerWidth, over: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth }));
    expect(vw, `${path}: a block wider than the phone made the browser zoom the layout out`).toBe(390);
    expect(over, `${path} overflows by ${over}px`).toBeLessThanOrEqual(1);
    // Nothing fixed hides the page title: the header starts below the top bar.
    const top = await page.locator("h1").first().evaluate((el) => el.getBoundingClientRect().top);
    expect(top, `${path} title under the top bar`).toBeGreaterThanOrEqual(56);
  }
  // Detail pages too: a site, a bundle, a deal card.
  for (const [list, link] of [["/sites", "tbody a[href^='/sites/']"], ["/bundles", "a[href^='/bundles/']"], ["/deals", "tbody tr a[href^='/deals/'], a[href^='/deals/c']"]] as const) {
    await page.goto(list);
    const href = await page.locator(link).first().getAttribute("href");
    if (!href) continue;
    await page.goto(href);
    const { vw, over } = await page.evaluate(() => ({ vw: window.innerWidth, over: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth }));
    expect(vw, `${href}: layout zoomed out`).toBe(390);
    expect(over, `${href} overflows by ${over}px`).toBeLessThanOrEqual(1);
  }
  // Burger opens the drawer; a tap on an item navigates and closes it.
  await page.goto("/sites");
  await page.getByRole("button", { name: "Открыть меню" }).click();
  await expect(aside.getByRole("link", { name: "Алерты" })).toBeInViewport();
  await aside.getByRole("link", { name: "Алерты" }).click();
  await expect(page).toHaveURL(/\/alerts/);
  await expect(aside.getByRole("link", { name: "Финансы" })).not.toBeInViewport();
  // The period picker fits the width and still opens.
  await page.goto("/overview");
  await page.getByRole("button", { name: /\d{2}\.\d{2}\.\d{4} — \d{2}\.\d{2}\.\d{4}/ }).click();
  await expect(page.getByRole("button", { name: "Применить" })).toBeVisible();
});

test("mobile: the landing fits the phone — nothing overflows, a bundle opens with its sites and rates, the request form is reachable", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Adult traffic");
  const fits = async (where: string) => {
    const { vw, over } = await page.evaluate(() => ({ vw: window.innerWidth, over: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth }));
    expect(vw, `${where}: layout zoomed out`).toBe(390);
    expect(over, `${where} overflows by ${over}px`).toBeLessThanOrEqual(1);
  };
  await fits("landing");
  // the sections live behind the burger; a tap on one closes the sheet
  const menu = page.locator(".lp-menu");
  await menu.locator("summary").tap();
  await expect(menu.getByRole("link", { name: "@daniil_xhubtraffic" })).toBeVisible();
  await menu.getByRole("link", { name: "Formats" }).tap();
  await expect(menu.locator(".lp-sheet")).toBeHidden();
  await expect(page.getByTestId("lp-formats")).toBeInViewport();
  await page.getByTestId("lp-bundles").locator("[data-niche=gay]").tap();
  await expect(page.getByTestId("lp-bundle-sites").locator("tbody tr")).toHaveCount(3);
  // the bundle's formats fit the phone with their volume and CPM in sight
  await expect(page.getByTestId("lp-bundle-formats").locator("[data-format=popunder] [data-cpm]")).toBeInViewport({ ratio: 1 });
  await fits("landing, a bundle open");
  await page.getByTestId("lp-lead-form").scrollIntoViewIfNeeded();
  await expect(page.getByTestId("lp-lead-form").getByRole("button", { name: "Get rates" })).toBeVisible();
  await fits("landing after scroll");
  // the DMCA form speaks the same language and fits too
  await page.goto("/dmca");
  await expect(page.getByRole("heading", { name: "DMCA notice" })).toBeVisible();
  await fits("dmca");
  await page.getByTestId("dmca-form").getByRole("button", { name: "Send notice" }).scrollIntoViewIfNeeded();
  await fits("dmca after scroll");
});
