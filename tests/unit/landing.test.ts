import { describe, expect, it } from "vitest";
import { DEFAULT_PLACEMENTS } from "@/server/domain/inventory";
import { PUBLIC_FORMATS, availability, compact, contactLinks, cpmText, nicheName, normalizeLanding, publicCpm, publicFormat, reachStat, roundPublic, siteName } from "@/server/domain/landing";
import { leadAlert } from "@/server/services/landing";

describe("the landing reads the inventory as an advertiser would", () => {
  it("every default place folds into a public format family, none into «custom»", () => {
    const by = Object.fromEntries(DEFAULT_PLACEMENTS.map((p) => [p.title, publicFormat(p.title)]));
    expect(by).toMatchObject({ Pop: "popunder", "NTV A": "native", "Footer C": "banner", Underplayer: "banner", "Video pause banner": "banner", Slider: "slider",
      "Tablink 2": "links", "Video link 1": "links", "Welcome bar": "bars", "Under bar": "bars", OutStream: "video", InVideo: "video", Push: "push" });
    expect(Object.values(by)).not.toContain("other");
    expect(publicFormat("Branded takeover")).toBe("other");
    expect(new Set(PUBLIC_FORMATS.map((f) => f.key)).size).toBe(PUBLIC_FORMATS.length);
  });
  it("a family on a site: open when any place is free, else buyout when in rotation, else booked; no place — none", () => {
    expect(availability(["FIX", "FREE", "ROTATION"])).toBe("open");
    expect(availability(["FIX", "ROTATION"])).toBe("rotation");
    expect(availability(["FIX", "OWN_DEAL", "CPA"])).toBe("booked");
    expect(availability(["NONE", "NONE"])).toBe("none");
    expect(availability([])).toBe("none");
  });
  it("volumes are rounded to three digits and written like a media kit", () => {
    expect(roundPublic(115_432_198)).toBe(115_000_000);
    expect(roundPublic(8_584_321)).toBe(8_580_000);
    expect(roundPublic(999)).toBe(999);
    expect(roundPublic(0)).toBe(0);
    expect([compact(115_432_198), compact(8_584_321), compact(1_049_000_000), compact(12_340), compact(640)]).toEqual(["115M", "8.58M", "1.05B", "12.3K", "640"]);
  });
  it("the first screen boasts of Tier-1 only when it is large; otherwise of how many countries the network reaches", () => {
    expect(reachStat(0.68, 150)).toEqual({ kind: "tier1", value: 0.68 });
    expect(reachStat(0.4, 150)).toEqual({ kind: "tier1", value: 0.4 });
    expect(reachStat(0.11, 187)).toEqual({ kind: "countries", value: 187 });
    expect(reachStat(0, 1)).toBeNull();
    expect(reachStat(0, 0)).toBeNull();
  });
  it("the CPM of a format: two digits, nothing on a thin sample or without earnings; written like a rate card", () => {
    expect(publicCpm(712.4, 1_000_000)).toBe(0.71);
    expect(publicCpm(1_384, 1_000_000)).toBe(1.4);
    expect(publicCpm(12_600, 1_000_000)).toBe(13);
    expect(publicCpm(5, 9_999)).toBeNull(); // too few impressions to call it a rate
    expect(publicCpm(0, 5_000_000)).toBeNull();
    expect(publicCpm(60, 1_000_000)).toBeNull(); // six cents per 1,000: not a rate anyone quotes — «on request»
    expect(publicCpm(100, 1_000_000)).toBe(0.1);
    expect([cpmText(0.71), cpmText(1.4), cpmText(13)]).toEqual(["$0.71", "$1.40", "$13"]);
  });
  it("sites are called by name, not by domain; bundles by what they hold", () => {
    const names: Record<string, string> = { "japan-whores.com": "Japan Whores", "hentaismile.com": "Hentai Smile", "18tokyo.com": "18 Tokyo", "japanesematures.com": "Japanese Matures", "gayxxxworld.com": "Gay XXX World",
      "prideboysxhub.com": "Pride Boys XHub", "animehentaixhub.com": "Anime Hentai XHub", "povjp.com": "POV JP", "jpmilfs.com": "JP MILFs", "wierdjapan.com": "Wierd Japan", "ihentaiporn.com": "iHentai Porn",
      "javmix.com": "JAV Mix", "bigtitstokyo.com": "Big Tits Tokyo", "authenticjav.com": "Authentic JAV", "loveforboysxhub.com": "Love For Boys XHub", "asianmuffin.com": "Asian Muffin", "javgg.com": "JAV GG", "www.transxhub.com": "Trans XHub" };
    for (const [domain, name] of Object.entries(names)) expect(siteName(domain), domain).toBe(name);
    expect(siteName("japan-whores.com", "Japan Whores HD")).toBe("Japan Whores HD"); // the owner's own title wins
    expect(siteName("japan-whores.com", "japan-whores.com")).toBe("Japan Whores"); // a title that is just the domain is no title
    expect(siteName("japan-whores.com", "japan whores")).toBe("Japan Whores"); // …nor one that only re-spells it
    expect(siteName("zzqk.net")).toBe("Zzqk"); // nothing recognised: the host, capitalised
    expect([nicheName("Jav1"), nicheName("Hentai"), nicheName("Gay"), nicheName("Топ-сайты"), nicheName("pov_2")]).toEqual(["JAV", "Hentai", "Gay", "Топ-сайты", "POV"]);
    // one site alone: a working code or the site's own host gives way to the site's name; a real word stays
    expect(nicheName("CJ", { domain: "authenticjav.com", name: "Authentic JAV" })).toBe("Authentic JAV");
    expect(nicheName("Javgg", { domain: "javgg.com", name: "JAV GG" })).toBe("JAV GG");
    expect(nicheName("Trans", { domain: "transxhub.com", name: "Trans XHub" })).toBe("Trans");
    expect(nicheName("Gay", { domain: "gayxhub.com", name: "Gay XHub" })).toBe("Gay");
  });
  it("settings: lists deduplicated, empty names dropped, Telegram as a bare username or nothing", () => {
    expect(normalizeLanding({ hiddenBundles: ["top", "top", 5], bundleTitles: { jav: " Japanese ", gay: "" }, hiddenSites: "x", email: " a@b.co ", telegram: "https://t.me/xhub_ads" }))
      .toEqual({ hiddenBundles: ["top"], bundleTitles: { jav: "Japanese" }, hiddenSites: [], email: "a@b.co", telegram: "xhub_ads", showCpm: true, siteTitles: {}, rates: {} });
    expect(normalizeLanding({ showCpm: false }).showCpm).toBe(false);
    // the owner's names and rates: empty ones dropped, a rate is a positive price of a known format, to the cent
    expect(normalizeLanding({ siteTitles: { "a.com": " Alpha ", "b.com": "" }, rates: { popunder: "1.256", banner: 0, native: "x", bogus: 2, video: -1 } }))
      .toMatchObject({ siteTitles: { "a.com": "Alpha" }, rates: { popunder: 1.26 } });
    expect(normalizeLanding({ telegram: "@ok_name" }).telegram).toBe("ok_name");
    expect(normalizeLanding({ telegram: "bad name!" }).telegram).toBeNull();
  });
  it("contacts: the ad desk's own by default, the owner's once set, hidden once cleared; links carry the subject", () => {
    expect(normalizeLanding(null)).toEqual({ hiddenBundles: [], bundleTitles: {}, hiddenSites: [], email: "ads@xhubtraffic.com", telegram: "daniil_xhubtraffic", showCpm: true, siteTitles: {}, rates: {} });
    expect(normalizeLanding({ hiddenBundles: ["top"] })).toMatchObject({ email: "ads@xhubtraffic.com", telegram: "daniil_xhubtraffic" }); // saved before contacts existed
    expect(normalizeLanding({ email: "", telegram: null })).toMatchObject({ email: null, telegram: null }); // cleared on purpose
    expect(contactLinks({ email: "ads@xhubtraffic.com", telegram: "daniil_xhubtraffic" })).toEqual({
      email: { label: "ads@xhubtraffic.com", href: "mailto:ads@xhubtraffic.com?subject=Advertising%20on%20XHub%20Traffic" },
      telegram: { label: "@daniil_xhubtraffic", href: "https://t.me/daniil_xhubtraffic" } });
    expect(contactLinks({ email: null, telegram: null }, "DMCA notice")).toEqual({ email: null, telegram: null });
    expect(contactLinks({ email: "a@b.co", telegram: null }, "DMCA notice").email?.href).toBe("mailto:a@b.co?subject=DMCA%20notice");
  });
  it("the alert of a request: who, what they want, the text; public input escaped", () => {
    const t = leadAlert({ number: 3, name: "<i>Ann</i>", company: "Ads & Co", email: "a@b.co", contact: "@ann", niches: ["jav"], formats: ["popunder", "native"], budget: "$1k – $5k / mo", message: "Dating offer, US" }, "https://x.test");
    expect(t).toBe(["💼 <b>Заявка рекламодателя REQ-0003</b>", "&lt;i&gt;Ann&lt;/i&gt;, Ads &amp; Co · a@b.co · @ann", "Ниши: jav", "Форматы: Popunder, Native", "Бюджет: $1k – $5k / mo", "<i>Dating offer, US</i>",
      '<a href="https://x.test/leads">Открыть заявки</a>'].join("\n"));
  });
});
