import { beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "@/server/config";
import { cachedLandingData, dropLandingCache, landingData } from "@/server/queries/landing";
import { listLeads, readLandingSettings, saveLandingSettings, submitLead, unknownPlaces, updateLead } from "@/server/services/landing";
import { saveSlackSettings, saveSlackToken } from "@/server/services/slack";
import { saveTelegramSettings, saveTelegramToken } from "@/server/services/telegram";
import { seedReference } from "@/server/seed/reference";
import { resetDb, testDb } from "./helpers";

const db = testDb();
const cfg = config({ APP_SECRET: "test-secret", APP_URL: "https://xhubtraffic.com" });
const TODAY = "2026-12-05";
const D = (s: string) => new Date(`${s}T00:00:00Z`);

/** Two niches, three sites (one in both niches' cross bundle), one paused; traffic by country for 2 of the last 30 days. */
async function network() {
  await seedReference(db);
  const net = await db.network.create({ data: { slug: "asg_total", title: "ASG", color: "#000" } });
  const mk = async (id: string, domain: string, status: "ACTIVE" | "PAUSED" = "ACTIVE") => db.site.create({ data: { id, domain, title: domain, status } });
  await mk("a", "alpha.test"); await mk("b", "beta.test"); await mk("c", "gamma.test"); await mk("p", "paused.test", "PAUSED");
  const bundle = async (slug: string, title: string, sites: string[]) => db.bundle.create({ data: { slug, title, color: "#4F8DF7", sites: { create: sites.map((siteId) => ({ siteId })) } } });
  await bundle("jav", "JAV", ["a", "b"]); await bundle("gay", "Gay", ["c"]); await bundle("top", "Топ-сайты", ["a", "c"]);
  const geo = (siteId: string, cc: string, loads: number, imps: number) => ({ date: D("2026-12-03"), siteId, networkId: net.id, countryCode: cc, device: "UNKNOWN" as const, pageLoads: loads, impsOwn: imps, revenueReported: "10" });
  await db.factRevenueGeo.createMany({ data: [geo("a", "US", 600_123, 900_000), geo("a", "IN", 200_000, 300_000), geo("b", "DE", 150_000, 200_000), geo("c", "US", 50_000, 60_000), geo("p", "US", 999_999, 1)] });
  await db.factRevenueGeo.create({ data: { ...geo("a", "US", 1_000_000, 1), date: D("2026-10-01") } }); // older than 30 days: out
  await db.factRevenueDevice.createMany({ data: [{ date: D("2026-12-03"), siteId: "a", device: "MOBILE", pageLoads: 750 }, { date: D("2026-12-03"), siteId: "a", device: "DESKTOP", pageLoads: 250 }] });
  // inventory: on alpha the popunder runs in rotation (a zone) and Footer A is sold; on beta the popunder is sold, natives do not exist; everything else is free
  const pop = await db.zone.create({ data: { adsgZoneId: 1, siteId: "a", name: "alpha.test POP", format: "POPUNDER", placementSlug: "pop" } });
  await db.factRevenueZone.create({ data: { date: D("2026-12-03"), siteId: "a", zoneId: pop.id, format: "POPUNDER", impsOwn: 400_444, revenueReported: "5" } });
  const adv = await db.advertiser.create({ data: { name: "Buyer" } });
  const deal = (title: string, siteId: string, slug: string) => db.deal.create({ data: { advertiserId: adv.id, title, format: "BANNER", price: "100", paymentBasis: "FLAT_PERIOD", billingPeriod: "MONTH", billedVia: "DIRECT", status: "ACTIVE", startsAt: D("2026-11-01"),
    sites: { create: [{ siteId }] }, places: { create: [{ siteId, placementSlug: slug }] } } });
  await deal("Footer", "a", "footer_a"); await deal("Pop", "b", "pop");
  for (const slug of ["ntv_a", "ntv_b"]) await db.sitePlacement.create({ data: { siteId: "b", placementSlug: slug, use: "NONE" } });
}

beforeEach(async () => { await resetDb(); await network(); });

describe("landing data (ADR 0025)", () => {
  it("niches, sites, formats and volumes come from the system; paused sites and old days stay out; nothing about money", async () => {
    const d = await landingData(db, TODAY);
    expect(d.period).toEqual({ from: "2026-11-05", to: "2026-12-04" });
    expect(d.totals).toMatchObject({ sites: 3, pageViews: 1_000_000, countries: 3 });
    expect(d.totals.tier1Share).toBeCloseTo(0.8, 3); // US + DE of the traffic with a country
    expect(d.sites.map((s) => [s.domain, s.pageViews, s.topGeo])).toEqual([["alpha.test", 800_000, ["US", "IN"]], ["beta.test", 150_000, ["DE"]], ["gamma.test", 50_000, ["US"]]]);
    expect(d.niches.map((n) => [n.slug, n.title, n.sites, n.pageViews])).toEqual([["jav", "JAV", 2, 950_000], ["top", "Топ-сайты", 2, 850_000], ["gay", "Gay", 1, 50_000]]);
    // formats: the popunder is in rotation on alpha, sold on beta, free on gamma → open on 1, buyout on 1, booked on 1
    const pop = d.formats.find((f) => f.key === "popunder")!;
    expect(pop).toMatchObject({ status: "open", sites: 3, openSites: 1, rotationSites: 1, bookedSites: 1, impressions: 400_000 });
    // natives: beta has no such place → two sites
    expect(d.formats.find((f) => f.key === "native")).toMatchObject({ sites: 2, openSites: 2 });
    // banners on alpha: Footer A is sold, the other footers are free → still open there
    expect(d.sites[0].open).toContain("banner");
    expect(d.sites[0].open).not.toContain("popunder");
    expect(d.sites[1].formats).not.toContain("native");
    expect(d.geo.map((g) => g.code)).toEqual(["US", "IN", "DE"]);
    expect(d.devices.map((x) => [x.key, x.share])).toEqual([["mobile", 0.75], ["desktop", 0.25]]);
    expect(d.contact).toEqual({ email: "ads@xhubtraffic.com", telegram: "daniil_xhubtraffic" }); // nothing saved yet: the ad desk's own
    expect(JSON.stringify(d)).not.toMatch(/revenue|price|Buyer|deal/i);
  });

  it("the owner hides a bundle and a site, renames a niche, sets contacts — audited; the hidden never reach the page", async () => {
    await saveLandingSettings(db, { hiddenBundles: ["top"], bundleTitles: { jav: "Japanese" }, hiddenSites: ["gamma.test"], email: "ads@x.co", telegram: "@xhub_ads" });
    expect(await readLandingSettings(db)).toEqual({ hiddenBundles: ["top"], bundleTitles: { jav: "Japanese" }, hiddenSites: ["gamma.test"], email: "ads@x.co", telegram: "xhub_ads", showCpm: true });
    expect(await db.auditLog.count({ where: { entityId: "landing" } })).toBe(1);
    const d = await landingData(db, TODAY);
    expect(d.niches.map((n) => n.title)).toEqual(["Japanese"]); // «gay» has no shown site left
    expect(d.sites.map((s) => s.domain)).toEqual(["alpha.test", "beta.test"]);
    expect(d.sites[0].niches).toEqual(["jav"]);
    expect(d.totals).toMatchObject({ sites: 2, pageViews: 950_000 });
    expect(d.contact).toEqual({ email: "ads@x.co", telegram: "xhub_ads" });
    expect(JSON.stringify(d)).not.toContain("gamma.test");
    await saveLandingSettings(db, { hiddenBundles: ["top"], email: "", telegram: "" }); // cleared: no contact block at all
    expect((await landingData(db, TODAY)).contact).toEqual({ email: null, telegram: null });
    await expect(saveLandingSettings(db, { email: "nope" })).rejects.toMatchObject({ field: "email" });
    await expect(saveLandingSettings(db, { telegram: "bad name!" })).rejects.toMatchObject({ field: "telegram" });
  });

  it("a bundle holds its own sites, formats, volumes and CPM; the CPM is read off rotation only, never off a deal, and can be switched off", async () => {
    // alpha's popunder ran in rotation: 400,444 impressions for $5 → $0.012 CPM; beta's popunder is sold for $100 a month — that money must not show
    const d = await landingData(db, TODAY);
    const jav = d.niches.find((n) => n.slug === "jav")!;
    expect(jav).toMatchObject({ sites: 2, domains: ["alpha.test", "beta.test"], topGeo: ["US", "IN", "DE"] });
    expect(jav.formats.find((f) => f.key === "popunder")).toMatchObject({ sites: 2, openSites: 0, rotationSites: 1, bookedSites: 1, status: "rotation", impressions: 400_000, cpm: 0.012 });
    expect(jav.formats.find((f) => f.key === "native")).toMatchObject({ sites: 1, openSites: 1, cpm: null }); // free places earned nothing: no rate
    const gay = d.niches.find((n) => n.slug === "gay")!;
    expect(gay.formats.find((f) => f.key === "popunder")).toMatchObject({ sites: 1, openSites: 1, status: "open", impressions: 0, cpm: null });
    expect(d.formats.find((f) => f.key === "popunder")!.cpm).toBe(0.012); // the network line: the same rotation, the deal still out
    // had beta's deal counted, the bundle's rate would be (5 + 100) / 400,444 × 1000 ≈ 0.26
    expect(jav.formats.find((f) => f.key === "popunder")!.cpm).toBeLessThan(0.05);
    await saveLandingSettings(db, { showCpm: false });
    const off = await landingData(db, TODAY);
    expect(off.formats.every((f) => f.cpm === null)).toBe(true);
    expect(off.niches.every((n) => n.formats.every((f) => f.cpm === null))).toBe(true);
    expect(off.formats.find((f) => f.key === "popunder")!.impressions).toBe(400_000); // volumes stay
  });

  it("a place whose name fits no format is «custom»: shown on request, never counted as open, listed for the owner", async () => {
    expect(await unknownPlaces(db)).toEqual([]);
    const before = (await landingData(db, TODAY)).totals.openFormats;
    await db.placement.create({ data: { slug: "takeover", title: "Branded takeover", sortOrder: 999 } }); // free on every site
    const d = await landingData(db, TODAY);
    expect(d.formats.find((f) => f.key === "other")).toMatchObject({ title: "Custom placements", sites: 3, status: "open" });
    expect(d.totals.openFormats).toBe(before);
    expect(await unknownPlaces(db)).toEqual(["Branded takeover"]);
  });

  it("one snapshot serves the page for ten minutes; a settings save or a new day rebuilds it", async () => {
    dropLandingCache();
    const t0 = new Date("2026-12-05T10:00:00Z");
    expect((await cachedLandingData(t0, db)).totals.sites).toBe(3);
    await db.site.update({ where: { id: "c" }, data: { status: "PAUSED" } });
    expect((await cachedLandingData(new Date("2026-12-05T10:09:00Z"), db)).totals.sites).toBe(3); // the snapshot
    expect((await cachedLandingData(new Date("2026-12-05T10:11:00Z"), db)).totals.sites).toBe(2); // older than ten minutes
    await db.site.update({ where: { id: "c" }, data: { status: "ACTIVE" } });
    expect((await cachedLandingData(new Date("2026-12-05T10:12:00Z"), db)).totals.sites).toBe(2);
    dropLandingCache(); // what the settings action does
    expect((await cachedLandingData(new Date("2026-12-05T10:12:00Z"), db)).totals.sites).toBe(3);
    await db.site.update({ where: { id: "c" }, data: { status: "PAUSED" } });
    expect((await cachedLandingData(new Date("2026-12-06T00:01:00Z"), db))).toMatchObject({ totals: { sites: 2 }, period: { to: "2026-12-05" } }); // a new day
    dropLandingCache();
  });

  it("an empty system still renders: no sites, no numbers, no formats", async () => {
    await resetDb();
    const d = await landingData(db, TODAY);
    expect(d).toMatchObject({ totals: { sites: 0, pageViews: 0 }, niches: [], sites: [], formats: [], geo: [] });
  });
});

describe("advertiser requests", () => {
  const input = { name: "Ann Lee", company: "Ads Co", email: "ann@ads.co", contact: "@ann", niches: ["jav", "unknown"], formats: ["popunder", "nope"], budget: "$1k – $5k / mo", message: "Dating, US and DE" };
  it("a request is stored with only known niches and formats, announced in Telegram, handled with a note; five an hour per address", async () => {
    const sent: string[] = [];
    const tg = (async (u: URL | string, init?: RequestInit) => { if (!String(u).endsWith("getMe")) sent.push(JSON.parse(String(init!.body)).text); return Response.json({ ok: true, result: { username: "b", message_id: 1 } }); }) as typeof fetch;
    await saveTelegramToken(db, cfg, "123456789:AAtesttokentesttokentesttokentest_x", tg);
    await saveTelegramSettings(db, { chatId: "4242", chatTitle: "x", hour: 9, minAmount: 30, enabled: true });
    const r = await submitLead(db, cfg, input, { ip: "1.2.3.4" }, tg);
    expect(r.number).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("💼 <b>Заявка рекламодателя REQ-0001</b>");
    expect(sent[0]).toContain("https://xhubtraffic.com/leads");
    const [lead] = await listLeads(db, "NEW");
    expect(lead).toMatchObject({ name: "Ann Lee", email: "ann@ads.co", niches: ["jav"], formats: ["popunder"], status: "NEW" });
    expect(lead.ipHash).not.toContain("1.2.3.4");
    await updateLead(db, r.id, { done: true, note: "Отправили прайс" });
    expect(await listLeads(db, "NEW")).toEqual([]);
    expect((await listLeads(db, "DONE"))[0]).toMatchObject({ note: "Отправили прайс" });
    expect(await db.auditLog.count({ where: { entity: "Lead" } })).toBe(1);
    await expect(submitLead(db, cfg, { ...input, email: "x" }, { ip: "2.2.2.2" }, tg)).rejects.toMatchObject({ field: "email" });
    await expect(submitLead(db, cfg, { ...input, name: "" }, { ip: "2.2.2.2" }, tg)).rejects.toMatchObject({ field: "name" });
    for (let k = 0; k < 4; k++) await submitLead(db, cfg, input, { ip: "1.2.3.4" }, tg);
    await expect(submitLead(db, cfg, input, { ip: "1.2.3.4" }, tg)).rejects.toMatchObject({ field: "form" });
  });

  it("the request goes to Slack too; a chat that refuses is written to the run log and the request is kept", async () => {
    const tgSent: string[] = [], slSent: string[] = [];
    const chats = (fail: boolean) => (async (u: URL | string, init?: RequestInit) => {
      const url = String(u), body = init?.body ? JSON.parse(String(init.body)) : {};
      if (url.includes("slack")) { if (url.endsWith("auth.test")) return Response.json({ ok: true, team: "T", user: "bot" }); slSent.push(body.text); return Response.json({ ok: true, ts: "1" }); }
      if (url.endsWith("getMe")) return Response.json({ ok: true, result: { username: "b" } });
      if (fail) return Response.json({ ok: false, description: "Forbidden" }, { status: 403 });
      tgSent.push(body.text); return Response.json({ ok: true, result: { message_id: 1 } });
    }) as typeof fetch;
    await saveTelegramToken(db, cfg, "123456789:AAtesttokentesttokentesttokentest_x", chats(false));
    await saveTelegramSettings(db, { chatId: "4242", chatTitle: "x", hour: 9, minAmount: 30, enabled: true });
    await saveSlackToken(db, cfg, ["xoxb", "1111111111", "2222222222222", "a".repeat(24)].join("-"), chats(false));
    await saveSlackSettings(db, { channelId: "C0AAAAAA1", channelName: "x", enabled: true });
    await submitLead(db, cfg, input, { ip: "3.3.3.3" }, chats(false));
    expect(tgSent).toHaveLength(1);
    expect(slSent).toHaveLength(1);
    expect(slSent[0]).toContain("*Заявка рекламодателя REQ-0001*"); // Slack's own markup, not HTML
    expect(slSent[0]).toContain("<https://xhubtraffic.com/leads|Открыть заявки>");
    const r = await submitLead(db, cfg, input, { ip: "3.3.3.3" }, chats(true)); // Telegram refuses
    expect(r.number).toBe(2);
    expect(slSent).toHaveLength(2);
    expect(await db.lead.count()).toBe(2);
    expect(await db.ingestRun.findMany({ where: { job: "lead:alert" }, select: { source: true, status: true } })).toEqual([{ source: "telegram", status: "failed" }]);
  });

  it("POST /api/leads takes JSON; a honeypot or a too-fast post stores nothing", async () => {
    vi.stubEnv("APP_SECRET", "test-secret");
    const { POST } = await import("@/app/api/leads/route");
    const post = (body: unknown) => POST(new Request("https://xhubtraffic.com/api/leads", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "x-forwarded-for": "7.7.7.7" } }));
    const ok = { ...input, t: Date.now() - 60_000 };
    expect(await (await post(ok)).json()).toEqual({ ok: true, number: "REQ-0001" });
    const bad = await post({ ...ok, email: "" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ field: "email" });
    expect(await (await post({ ...ok, website: "spam" })).json()).toEqual({ ok: true, number: "REQ-0000" });
    expect(await (await post({ ...ok, t: Date.now() })).json()).toEqual({ ok: true, number: "REQ-0000" });
    expect(await db.lead.count()).toBe(1);
    vi.unstubAllEnvs();
  });
});
