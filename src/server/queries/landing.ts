// What the public landing shows (ADR 0025), straight from the system: niches (bundles), sites, ad formats with
// what is free right now, and volumes of the last 30 full days. Only reach — no money, no deals, no buyers.
// Volumes are rounded (roundPublic). Hidden bundles and sites (Настройки → Лендинг) never leave the server.
import type { PrismaClient } from "@/generated/prisma/client";
import { PUBLIC_FORMATS, availability, nicheName, publicCpm, publicFormat, roundPublic, siteName, type Availability, type FormatKey, type PublicFormat } from "@/server/domain/landing";
import type { PlaceUse } from "@/server/domain/inventory";
import { db as appDb } from "@/server/db";
import { readLandingSettings } from "@/server/services/landing";
import { inventoryGrid } from "./inventory";

/** A format inside one set of sites (a niche or the whole network): where it stands, how much it shows, what it earns per 1,000. */
export interface FormatLine {
  key: FormatKey; sites: number; openSites: number; rotationSites: number; bookedSites: number; impressions: number; status: Availability;
  /** The CPM to show: the owner's own rate when set (`rate`), else the measured average of rotation; null — «on request». */
  cpm: number | null; rate: boolean;
}
export interface LandingNiche { slug: string; title: string; color: string; sites: number; pageViews: number; share: number; domains: string[]; topGeo: string[]; formats: FormatLine[] }
export interface LandingSite { domain: string; name: string; niches: string[]; pageViews: number; topGeo: string[]; formats: FormatKey[]; open: FormatKey[] }
export interface LandingCountry { code: string; name: string; tier: number; pageViews: number }
export interface LandingTier { tier: number; share: number; pageViews: number; countries: LandingCountry[] }
export interface LandingFormat extends PublicFormat, FormatLine {}
export interface LandingData {
  period: { from: string; to: string };
  totals: { sites: number; pageViews: number; impressions: number; countries: number; tier1Share: number; openFormats: number };
  niches: LandingNiche[]; sites: LandingSite[]; formats: LandingFormat[];
  /** The ten countries with most traffic, grouped by tier (Tier 1 first), with monthly page views — volumes, not shares. */
  geo: LandingCountry[];
  tiers: LandingTier[];
  devices: { key: "mobile" | "desktop" | "tablet"; share: number }[];
  contact: { email: string | null; telegram: string | null };
}

const D = (s: string) => new Date(`${s}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const n = (v: unknown) => (v == null ? 0 : Number(v));

export async function landingData(db: PrismaClient, today = iso(new Date())): Promise<LandingData> {
  const to = iso(new Date(D(today).getTime() - 86_400_000)), from = iso(new Date(D(to).getTime() - 29 * 86_400_000));
  const [settings, titles, grid, bundles, geoRows, deviceRows] = await Promise.all([
    readLandingSettings(db), db.site.findMany({ select: { domain: true, title: true } }),
    inventoryGrid(today, { from, to }),
    db.bundle.findMany({ orderBy: { title: "asc" } }),
    db.$queryRaw<{ site_id: string; cc: string; name: string | null; tier: number | null; loads: number }[]>`
      SELECT g.site_id, g.country_code cc, c."nameEn" name, c.tier, SUM(g.page_loads)::float8 loads
      FROM v_site_geo_daily g LEFT JOIN "Country" c ON c.code = g.country_code
      WHERE g.date BETWEEN ${D(from)} AND ${D(to)} GROUP BY 1, 2, 3, 4 HAVING SUM(g.page_loads) > 0`,
    db.$queryRaw<{ site_id: string; device: string; loads: number }[]>`
      SELECT "siteId" site_id, device::text, SUM("pageLoads")::float8 loads FROM "FactRevenueDevice"
      WHERE date BETWEEN ${D(from)} AND ${D(to)} GROUP BY 1, 2`,
  ]);
  const hiddenSites = new Set(settings.hiddenSites), hiddenBundles = new Set(settings.hiddenBundles);
  const rows = grid.sites.filter((s) => !hiddenSites.has(s.domain));
  const shown = new Set(rows.map((s) => s.id));
  const familyOf = new Map(grid.places.map((p) => [p.slug, publicFormat(p.title)]));
  const titleOf = new Map(titles.map((x) => [x.domain, x.title]));
  const nameOf = (domain: string) => settings.siteTitles[domain] ?? siteName(domain, titleOf.get(domain));

  // traffic
  const loadsOf = new Map<string, number>(), geoOf = new Map<string, Map<string, number>>();
  const country = new Map<string, { name: string; tier: number; loads: number }>();
  for (const r of geoRows) {
    if (!shown.has(r.site_id)) continue;
    loadsOf.set(r.site_id, (loadsOf.get(r.site_id) ?? 0) + n(r.loads));
    if (!r.tier || r.cc === "ZZ" || r.cc === "XX") continue; // no-country rows count in the totals only
    const g = geoOf.get(r.site_id) ?? new Map<string, number>();
    g.set(r.cc, (g.get(r.cc) ?? 0) + n(r.loads)); geoOf.set(r.site_id, g);
    const c = country.get(r.cc) ?? { name: r.name ?? r.cc, tier: r.tier, loads: 0 };
    c.loads += n(r.loads); country.set(r.cc, c);
  }
  const pageViews = [...loadsOf.values()].reduce((a, x) => a + x, 0);
  const geoLoads = [...country.values()].reduce((a, c) => a + c.loads, 0);

  // formats: each site's places fold into one availability per family; the CPM is read off the places that ran in
  // the networks' rotation only — a place sold to a direct deal carries that deal's money, which is nobody's business
  interface SiteFormat { a: Availability; imps: number; rotImps: number; rotRev: number }
  const perSite = new Map<string, Map<FormatKey, SiteFormat>>();
  const sites: LandingSite[] = rows.map((s) => {
    const uses = new Map<FormatKey, PlaceUse[]>(), sum = new Map<FormatKey, SiteFormat>();
    for (const [slug, cell] of Object.entries(s.cells)) {
      const k = familyOf.get(slug) ?? "other";
      uses.set(k, [...(uses.get(k) ?? []), cell.use]);
      const f = sum.get(k) ?? { a: "none" as Availability, imps: 0, rotImps: 0, rotRev: 0 };
      f.imps += cell.imps;
      if (cell.use === "ROTATION") { f.rotImps += cell.imps; f.rotRev += cell.revenue; }
      sum.set(k, f);
    }
    for (const [k, us] of uses) sum.get(k)!.a = availability(us);
    for (const [k, f] of sum) if (f.a === "none") sum.delete(k);
    perSite.set(s.domain, sum);
    const order = (xs: FormatKey[]) => PUBLIC_FORMATS.map((p) => p.key).filter((k) => xs.includes(k));
    const top = [...(geoOf.get(s.id) ?? new Map<string, number>())].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([cc]) => cc);
    return { domain: s.domain, name: nameOf(s.domain), niches: s.bundles.filter((b) => !hiddenBundles.has(b)), pageViews: roundPublic(loadsOf.get(s.id) ?? 0), topGeo: top,
      formats: order([...sum.keys()]), open: order([...sum].filter(([, f]) => f.a === "open").map(([k]) => k)) };
  }).sort((a, b) => b.pageViews - a.pageViews || a.domain.localeCompare(b.domain));

  /** The formats of a set of sites, in the landing's order; «custom» places are on request and carry no figures. */
  const linesOf = (domains: string[]): FormatLine[] => PUBLIC_FORMATS.flatMap((p) => {
    const xs = domains.map((d) => perSite.get(d)?.get(p.key)).filter((x): x is SiteFormat => !!x);
    if (!xs.length) return [];
    const open = xs.filter((x) => x.a === "open").length, rotation = xs.filter((x) => x.a === "rotation").length, booked = xs.length - open - rotation;
    const custom = p.key === "other", own = settings.rates[p.key];
    return [{ key: p.key, sites: xs.length, openSites: open, rotationSites: rotation, bookedSites: booked,
      impressions: custom ? 0 : roundPublic(xs.reduce((a, x) => a + x.imps, 0)),
      // the owner's rate is a price and stands as typed; without one — the measured average, if it is shown at all
      cpm: custom ? null : own != null ? own : settings.showCpm ? publicCpm(xs.reduce((a, x) => a + x.rotRev, 0), xs.reduce((a, x) => a + x.rotImps, 0)) : null,
      rate: !custom && own != null,
      status: (open ? "open" : rotation ? "rotation" : "booked") as Availability }];
  });
  const allLines = linesOf(sites.map((s) => s.domain));
  const formats: LandingFormat[] = allLines.map((l) => ({ ...PUBLIC_FORMATS.find((p) => p.key === l.key)!, ...l }));
  const impressionsAll = [...perSite.values()].reduce((a, m) => a + [...m.values()].reduce((x, f) => x + f.imps, 0), 0);

  const niches: LandingNiche[] = bundles.filter((b) => !hiddenBundles.has(b.slug)).map((b) => {
    const mine = sites.filter((s) => s.niches.includes(b.slug));
    const views = rows.filter((s) => s.bundles.includes(b.slug)).reduce((a, s) => a + (loadsOf.get(s.id) ?? 0), 0);
    const geo = new Map<string, number>();
    for (const r of rows.filter((x) => x.bundles.includes(b.slug))) for (const [cc, v] of geoOf.get(r.id) ?? []) geo.set(cc, (geo.get(cc) ?? 0) + v);
    // a bundle is called by the owner's public name, else by its own title, tidied (nicheName)
    return { slug: b.slug, title: settings.bundleTitles[b.slug] ?? nicheName(b.title, mine.length === 1 ? mine[0] : undefined), color: b.color, sites: mine.length, pageViews: roundPublic(views), share: pageViews > 0 ? views / pageViews : 0,
      domains: mine.map((s) => s.domain), topGeo: [...geo].sort((x, y) => y[1] - x[1]).slice(0, 4).map(([cc]) => cc), formats: linesOf(mine.map((s) => s.domain)) };
  }).filter((x) => x.sites > 0).sort((a, b) => b.pageViews - a.pageViews || a.title.localeCompare(b.title));

  const dev = { mobile: 0, desktop: 0, tablet: 0 };
  for (const r of deviceRows) {
    if (!shown.has(r.site_id)) continue;
    if (r.device === "MOBILE") dev.mobile += n(r.loads); else if (r.device === "DESKTOP") dev.desktop += n(r.loads); else if (r.device === "TABLET") dev.tablet += n(r.loads);
  }
  const devTotal = dev.mobile + dev.desktop + dev.tablet;
  const tierLoads = new Map<number, number>();
  for (const c of country.values()) tierLoads.set(c.tier, (tierLoads.get(c.tier) ?? 0) + c.loads);

  const countries: LandingCountry[] = [...country].sort((a, b) => b[1].loads - a[1].loads).map(([code, c]) => ({ code, name: c.name, tier: c.tier, pageViews: roundPublic(c.loads) }));

  return {
    period: { from, to },
    totals: { sites: sites.length, pageViews: roundPublic(pageViews), impressions: roundPublic(impressionsAll), countries: [...country.values()].filter((c) => c.loads >= 100).length,
      tier1Share: geoLoads > 0 ? (tierLoads.get(1) ?? 0) / geoLoads : 0, openFormats: formats.filter((f) => f.status === "open" && f.key !== "other").length }, // «custom» is on request, not a format to count
    niches, sites, formats,
    geo: countries.slice(0, 10).sort((a, b) => a.tier - b.tier || b.pageViews - a.pageViews),
    tiers: [...tierLoads].sort((a, b) => a[0] - b[0]).map(([tier, loads]) => ({ tier, share: geoLoads > 0 ? loads / geoLoads : 0, pageViews: roundPublic(loads), countries: countries.filter((c) => c.tier === tier).slice(0, 5) })),
    devices: devTotal > 0 ? (["mobile", "desktop", "tablet"] as const).map((key) => ({ key, share: dev[key] / devTotal })).filter((d) => d.share >= 0.005) : [],
    contact: { email: settings.email, telegram: settings.telegram },
  };
}

// The page is public and the queries are not free: one snapshot serves everyone for ten minutes.
// It lives on globalThis: Next compiles pages and server actions into separate module graphs, and the
// settings action must drop the very snapshot the page reads.
const TTL_MS = 10 * 60_000;
const store = globalThis as unknown as { __landingSnapshot?: { at: number; day: string; data: LandingData } | null };
export async function cachedLandingData(now = new Date(), db: PrismaClient = appDb): Promise<LandingData> {
  const day = iso(now), hit = store.__landingSnapshot;
  if (hit && hit.day === day && now.getTime() - hit.at < TTL_MS) return hit.data;
  const data = await landingData(db, day);
  store.__landingSnapshot = { at: now.getTime(), day, data };
  return data;
}
/** After the owner changes what the landing shows. */
export function dropLandingCache() { store.__landingSnapshot = null; }
