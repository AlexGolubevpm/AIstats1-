// What the public landing shows (ADR 0025), straight from the system: niches (bundles), sites, ad formats with
// what is free right now, and volumes of the last 30 full days. Only reach — no money, no deals, no buyers.
// Volumes are rounded (roundPublic). Hidden bundles and sites (Настройки → Лендинг) never leave the server.
import type { PrismaClient } from "@/generated/prisma/client";
import { PUBLIC_FORMATS, availability, publicFormat, roundPublic, type Availability, type FormatKey, type PublicFormat } from "@/server/domain/landing";
import type { PlaceUse } from "@/server/domain/inventory";
import { db as appDb } from "@/server/db";
import { readLandingSettings } from "@/server/services/landing";
import { inventoryGrid } from "./inventory";

export interface LandingNiche { slug: string; title: string; color: string; sites: number; pageViews: number; share: number; domains: string[] }
export interface LandingSite { domain: string; niches: string[]; pageViews: number; topGeo: string[]; formats: FormatKey[]; open: FormatKey[] }
export interface LandingFormat extends PublicFormat { sites: number; openSites: number; rotationSites: number; bookedSites: number; impressions: number; status: Availability }
export interface LandingData {
  period: { from: string; to: string };
  totals: { sites: number; pageViews: number; impressions: number; countries: number; tier1Share: number; openFormats: number };
  niches: LandingNiche[]; sites: LandingSite[]; formats: LandingFormat[];
  geo: { code: string; name: string; share: number }[];
  tiers: { tier: number; share: number }[];
  devices: { key: "mobile" | "desktop" | "tablet"; share: number }[];
  contact: { email: string | null; telegram: string | null };
}

const D = (s: string) => new Date(`${s}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const n = (v: unknown) => (v == null ? 0 : Number(v));

export async function landingData(db: PrismaClient, today = iso(new Date())): Promise<LandingData> {
  const to = iso(new Date(D(today).getTime() - 86_400_000)), from = iso(new Date(D(to).getTime() - 29 * 86_400_000));
  const [settings, grid, bundles, geoRows, deviceRows] = await Promise.all([
    readLandingSettings(db),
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

  // formats: each site's places fold into one availability per family
  const fam = new Map<FormatKey, { sites: number; open: number; rotation: number; booked: number; imps: number }>();
  const sites: LandingSite[] = rows.map((s) => {
    const uses = new Map<FormatKey, PlaceUse[]>();
    for (const [slug, cell] of Object.entries(s.cells)) {
      const k = familyOf.get(slug) ?? "other";
      uses.set(k, [...(uses.get(k) ?? []), cell.use]);
      const f = fam.get(k) ?? { sites: 0, open: 0, rotation: 0, booked: 0, imps: 0 };
      f.imps += cell.imps; fam.set(k, f);
    }
    const formats: FormatKey[] = [], open: FormatKey[] = [];
    for (const [k, us] of uses) {
      const a = availability(us);
      if (a === "none") continue;
      const f = fam.get(k)!;
      f.sites++; if (a === "open") { f.open++; open.push(k); } else if (a === "rotation") f.rotation++; else f.booked++;
      formats.push(k);
    }
    const order = (xs: FormatKey[]) => PUBLIC_FORMATS.map((p) => p.key).filter((k) => xs.includes(k));
    const top = [...(geoOf.get(s.id) ?? new Map<string, number>())].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([cc]) => cc);
    return { domain: s.domain, niches: s.bundles.filter((b) => !hiddenBundles.has(b)), pageViews: roundPublic(loadsOf.get(s.id) ?? 0), topGeo: top, formats: order(formats), open: order(open) };
  }).sort((a, b) => b.pageViews - a.pageViews || a.domain.localeCompare(b.domain));

  const formats: LandingFormat[] = PUBLIC_FORMATS.map((p) => {
    const f = fam.get(p.key) ?? { sites: 0, open: 0, rotation: 0, booked: 0, imps: 0 };
    return { ...p, sites: f.sites, openSites: f.open, rotationSites: f.rotation, bookedSites: f.booked, impressions: roundPublic(f.imps),
      status: (f.open ? "open" : f.rotation ? "rotation" : f.booked ? "booked" : "none") as Availability };
  }).filter((f) => f.status !== "none" && (f.key !== "other" || f.sites > 0));

  const niches: LandingNiche[] = bundles.filter((b) => !hiddenBundles.has(b.slug)).map((b) => {
    const mine = sites.filter((s) => s.niches.includes(b.slug));
    const views = rows.filter((s) => s.bundles.includes(b.slug)).reduce((a, s) => a + (loadsOf.get(s.id) ?? 0), 0);
    return { slug: b.slug, title: settings.bundleTitles[b.slug] ?? b.title, color: b.color, sites: mine.length, pageViews: roundPublic(views), share: pageViews > 0 ? views / pageViews : 0, domains: mine.map((s) => s.domain) };
  }).filter((x) => x.sites > 0).sort((a, b) => b.pageViews - a.pageViews || a.title.localeCompare(b.title));

  const dev = { mobile: 0, desktop: 0, tablet: 0 };
  for (const r of deviceRows) {
    if (!shown.has(r.site_id)) continue;
    if (r.device === "MOBILE") dev.mobile += n(r.loads); else if (r.device === "DESKTOP") dev.desktop += n(r.loads); else if (r.device === "TABLET") dev.tablet += n(r.loads);
  }
  const devTotal = dev.mobile + dev.desktop + dev.tablet;
  const tierLoads = new Map<number, number>();
  for (const c of country.values()) tierLoads.set(c.tier, (tierLoads.get(c.tier) ?? 0) + c.loads);

  return {
    period: { from, to },
    totals: { sites: sites.length, pageViews: roundPublic(pageViews), impressions: roundPublic([...fam.values()].reduce((a, f) => a + f.imps, 0)), countries: [...country.values()].filter((c) => c.loads >= 100).length,
      tier1Share: geoLoads > 0 ? (tierLoads.get(1) ?? 0) / geoLoads : 0, openFormats: formats.filter((f) => f.status === "open" && f.key !== "other").length }, // «custom» is on request, not a format to count
    niches, sites, formats,
    geo: [...country].sort((a, b) => b[1].loads - a[1].loads).slice(0, 8).map(([code, c]) => ({ code, name: c.name, share: geoLoads > 0 ? c.loads / geoLoads : 0 })),
    tiers: [...tierLoads].sort((a, b) => a[0] - b[0]).map(([tier, loads]) => ({ tier, share: geoLoads > 0 ? loads / geoLoads : 0 })),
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
