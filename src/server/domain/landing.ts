// The public landing for advertisers (ADR 0025): how the network's own inventory reads to an outsider.
// Pure helpers: the ad places of the inventory grid fold into a few public format families, a site's
// places into one availability per family, and volumes are rounded — the landing shows scale, not books.
import type { PlaceUse } from "./inventory";

export type FormatKey = "popunder" | "banner" | "native" | "video" | "slider" | "links" | "bars" | "push" | "other";
export interface PublicFormat { key: FormatKey; title: string; tagline: string; description: string }

/** The format families the landing sells, in the order it shows them. */
export const PUBLIC_FORMATS: PublicFormat[] = [
  { key: "popunder", title: "Popunder", tagline: "Full-page reach", description: "A full-page tab that opens behind the session — the highest-reach format on video sites." },
  { key: "banner", title: "Banners", tagline: "Under player · footer", description: "Display placements under the player, on pause and in the footer." },
  { key: "native", title: "Native", tagline: "In the feed", description: "Thumbnail and title inside the video grid: your offer reads like content." },
  { key: "video", title: "In-video & Outstream", tagline: "Pre-roll · in-player", description: "Pre-roll and in-player units, and outstream video between the content." },
  { key: "slider", title: "Video slider", tagline: "Sticky corner unit", description: "A video unit that slides in at the corner of the page and stays in view." },
  { key: "links", title: "Tab & text links", tagline: "Menu · under video", description: "Named links in the site menu and under the video — a fixed spot with direct clicks." },
  { key: "bars", title: "Sticky bars", tagline: "Top · bottom", description: "A slim branded bar pinned above or below the content on every page." },
  { key: "push", title: "In-page push", tagline: "Notification style", description: "Notification-style units shown inside the page." },
  { key: "other", title: "Custom placements", tagline: "Built for you", description: "Takeovers, branded sections and anything else a campaign needs." },
];

/** Which public family an inventory place belongs to, by its title («Footer A», «NTV B», «Tablink 2», «Pop»…). */
export function publicFormat(placementTitle: string): FormatKey {
  const v = placementTitle.toLowerCase();
  const flat = v.replace(/[^a-z]/g, "");
  if (flat.startsWith("pop") || flat.includes("popunder") || flat.includes("tabunder")) return "popunder";
  if (flat.includes("ntv") || flat.includes("native")) return "native";
  if (flat.includes("invideo") || flat.includes("instream") || flat.includes("outstream") || flat.includes("preroll") || flat.includes("vast")) return "video";
  if (flat.includes("slider")) return "slider";
  if (flat.includes("push")) return "push";
  if (flat.includes("tablink") || /\blinks?\b/.test(v)) return "links";
  if (/\bbar\b/.test(v)) return "bars";
  if (flat.includes("banner") || flat.includes("footer") || flat.includes("underplayer") || flat.includes("header") || flat.includes("sidebar")) return "banner";
  return "other";
}

/** How a family stands on a site: open — a free place right now; rotation — runs in the open auction, a direct buyout is possible; booked — sold. */
export type Availability = "open" | "rotation" | "booked" | "none";
export function availability(uses: PlaceUse[]): Availability {
  if (uses.includes("FREE")) return "open";
  if (uses.includes("ROTATION")) return "rotation";
  if (uses.some((u) => u === "FIX" || u === "OWN_DEAL" || u === "CPA")) return "booked";
  return "none";
}

/** A public volume: three significant digits, so the page shows scale without publishing the exact counters. */
export function roundPublic(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 0;
  const p = 10 ** Math.max(0, Math.floor(Math.log10(n)) - 2);
  return Math.round(n / p) * p;
}

/**
 * The fourth number of the first screen. A Tier-1 share is a selling point only when it is large; a network
 * whose traffic is mostly elsewhere shows how many countries it reaches instead (the tier split stays in «Audience»).
 */
export const TIER1_HEADLINE = 0.4;
export function reachStat(tier1Share: number, countries: number): { kind: "tier1" | "countries"; value: number } | null {
  if (tier1Share >= TIER1_HEADLINE) return { kind: "tier1", value: tier1Share };
  return countries > 1 ? { kind: "countries", value: countries } : null;
}

/**
 * The CPM the landing shows for a format: what the places earned per 1,000 impressions while they ran in the
 * networks' rotation (never the money of a direct deal). Two significant digits, and nothing at all on a thin
 * sample — a rate read off a few thousand impressions is noise.
 */
export const CPM_MIN_IMPS = 10_000;
export function publicCpm(revenue: number, imps: number): number | null {
  if (!(revenue > 0) || !(imps >= CPM_MIN_IMPS)) return null;
  const v = (revenue / imps) * 1000;
  const p = 10 ** (Math.floor(Math.log10(v)) - 1);
  const r = Math.round(v / p) * p;
  return r > 0 ? Number(r.toPrecision(2)) : null;
}
/** "$0.72", "$1.40", "$12" — a rate the way a rate card writes it. */
export const cpmText = (v: number) => `$${v >= 10 ? Math.round(v) : v.toFixed(2)}`;

/** "12.4M", "850K", "1.05B" — the way a media kit writes volumes. */
export function compact(n: number): string {
  const v = roundPublic(n);
  const cut = (x: number) => String(Number(x.toPrecision(3)));
  if (v >= 1e9) return `${cut(v / 1e9)}B`;
  if (v >= 1e6) return `${cut(v / 1e6)}M`;
  if (v >= 1e3) return `${cut(v / 1e3)}K`;
  return String(v);
}

/** What the owner chose to show: niches (bundles) and sites can be hidden, a niche renamed for the public, contacts set. */
export interface LandingSettings { hiddenBundles: string[]; bundleTitles: Record<string, string>; hiddenSites: string[]; email: string | null; telegram: string | null; showCpm: boolean }
/** The network's ad desk: where the landing sends people unless the owner changes or clears it in the settings. */
export const DEFAULT_CONTACT = { email: "ads@xhubtraffic.com", telegram: "daniil_xhubtraffic" } as const;
export const DEFAULT_LANDING: LandingSettings = { hiddenBundles: [], bundleTitles: {}, hiddenSites: [], ...DEFAULT_CONTACT, showCpm: true };

/** A contact that was never set is the default one; one the owner cleared (saved empty) stays hidden. */
export function normalizeLanding(raw: unknown): LandingSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && x.length > 0))] : []);
  const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
  const titles = Object.fromEntries(Object.entries(r.bundleTitles && typeof r.bundleTitles === "object" ? (r.bundleTitles as Record<string, unknown>) : {})
    .filter(([, v]) => typeof v === "string" && v.trim()).map(([k, v]) => [k, String(v).trim().slice(0, 40)]));
  const tg = text(r.telegram, 64)?.replace(/^(https?:\/\/)?t\.me\//i, "").replace(/^@/, "") ?? null;
  return {
    hiddenBundles: list(r.hiddenBundles), bundleTitles: titles, hiddenSites: list(r.hiddenSites),
    email: "email" in r ? text(r.email, 254) : DEFAULT_CONTACT.email,
    telegram: "telegram" in r ? (tg && /^[A-Za-z0-9_]{3,64}$/.test(tg) ? tg : null) : DEFAULT_CONTACT.telegram,
    showCpm: r.showCpm !== false, // the owner asked for rates on the page; off only when switched off
  };
}

/** Links of a contact: a mail with the subject filled in, a Telegram chat. */
export function contactLinks(c: { email: string | null; telegram: string | null }, subject = "Advertising on XHub Traffic") {
  return {
    email: c.email ? { label: c.email, href: `mailto:${c.email}?subject=${encodeURIComponent(subject)}` } : null,
    telegram: c.telegram ? { label: `@${c.telegram}`, href: `https://t.me/${c.telegram}` } : null,
  };
}
