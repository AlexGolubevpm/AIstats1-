"use client";
// The inventory, bundle by bundle: the niches stand in a rail on the left («All network» first), and the pane
// on the right shows what the chosen one holds — its formats with availability, monthly impressions and the
// average CPM, and its sites with their reach. Data comes from the server (queries/landing.ts); this only
// switches and animates (Motion: the marker slides along the rail, the pane cross-fades).
import { useEffect, useRef, useState } from "react";
import { withBase } from "@/lib/base-path";
import { AnimatePresence, LazyMotion, MotionConfig, domMax, m } from "motion/react";
import { compact, cpmText, type FormatKey } from "@/server/domain/landing";
import type { FormatLine, LandingNiche, LandingSite } from "@/server/queries/landing";
import { Ask } from "./ask";

const FIRST = 8;
export const ALL = "all";

/** The site's own icon over its initial: the letter shows until the icon loads, and stays if the site has none. */
function SiteIcon({ domain, name }: { domain: string; name: string }) {
  const [state, setState] = useState<"wait" | "ok" | "none">("wait");
  const img = useRef<HTMLImageElement>(null);
  useEffect(() => { const el = img.current; if (el?.complete) setState(el.naturalWidth > 0 ? "ok" : "none"); }, []);
  return (
    <span className="lp-sico" aria-hidden>{name.slice(0, 1).toUpperCase()}
      {/* eslint-disable-next-line @next/next/no-img-element -- a 32px favicon served by our own route */}
      {state !== "none" && <img ref={img} src={withBase(`/api/site-icon/${encodeURIComponent(domain)}`)} alt="" loading="lazy" className={state === "ok" ? "is-in" : undefined} onLoad={() => setState("ok")} onError={() => setState("none")} />}
    </span>
  );
}

function Status({ f }: { f: FormatLine }) {
  if (f.key === "other") return <span className="lp-badge">On request</span>;
  if (f.status === "open") return <span className="lp-badge is-open">Open · {f.openSites} {f.openSites === 1 ? "site" : "sites"}</span>;
  if (f.status === "rotation") return <span className="lp-badge is-rotation">Buyout · {f.rotationSites} {f.rotationSites === 1 ? "site" : "sites"}</span>;
  return <span className="lp-badge">Booked</span>;
}

export function Explorer({ niches, sites, all, meta, totals, geo }: {
  niches: LandingNiche[]; sites: LandingSite[]; all: FormatLine[]; meta: Record<FormatKey, { title: string; tagline: string }>;
  totals: { sites: number; pageViews: number }; geo: string[];
}) {
  const [sel, setSel] = useState(ALL);
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(false);
  const niche = niches.find((n) => n.slug === sel) ?? null;
  const lines = niche ? niche.formats : all;
  const list = sites.filter((s) => (!niche || s.niches.includes(niche.slug)) && (!open || s.open.length > 0));
  const shown = more ? list : list.slice(0, FIRST);
  const head = niche ? { title: niche.title, sites: niche.sites, views: niche.pageViews, geo: niche.topGeo } : { title: "All network", sites: totals.sites, views: totals.pageViews, geo };
  const rail: { slug: string; title: string; color?: string; sites: number; views: number }[] = [
    { slug: ALL, title: "All network", sites: totals.sites, views: totals.pageViews }, ...niches.map((n) => ({ slug: n.slug, title: n.title, color: n.color, sites: n.sites, views: n.pageViews })),
  ];
  const anyRate = lines.some((l) => l.rate), anyAvg = lines.some((l) => l.cpm != null && !l.rate), anyCpm = anyRate || anyAvg;
  const top = Math.max(1, ...lines.map((l) => l.impressions)); // the widest bar: the format that shows most
  return (
    <MotionConfig reducedMotion="user"><LazyMotion features={domMax}>
      <div className="lp-inv" data-reveal style={{ "--i": 2 } as React.CSSProperties}>
        <div className="lp-rail" role="tablist" aria-label="Bundles" data-testid="lp-bundles">
          {rail.map((r) => (
            <button key={r.slug} type="button" role="tab" aria-selected={sel === r.slug} className={`lp-rail-item${sel === r.slug ? " is-on" : ""}`} data-niche={r.slug}
              onClick={() => { setSel(r.slug); setMore(false); }} style={{ "--c": r.color } as React.CSSProperties}>
              {sel === r.slug && <m.span layoutId="lp-rail-on" className="lp-rail-on" transition={{ type: "spring", stiffness: 480, damping: 40 }} />}
              <b><i />{r.title}</b><em>{r.views > 0 ? compact(r.views) : "—"}</em>
              <small>{r.sites} {r.sites === 1 ? "site" : "sites"} · page views / mo</small>
            </button>
          ))}
        </div>
        <AnimatePresence mode="wait" initial={false}>
          <m.div key={sel} className="lp-pane" role="tabpanel" data-testid="lp-pane" style={niche ? ({ "--c": niche.color } as React.CSSProperties) : undefined} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}>
            <div className="lp-pane-head">
              <div>
                <h3>{head.title}</h3>
                <dl className="lp-kv">
                  <div><dt>Sites</dt><dd>{head.sites}</dd></div>
                  {head.views > 0 && <div><dt>Page views / mo</dt><dd>{compact(head.views)}</dd></div>}
                  {head.geo.length > 0 && <div><dt>Top geo</dt><dd>{head.geo.join(" · ")}</dd></div>}
                </dl>
              </div>
              <Ask pick={{ niche: niche?.slug }}>{niche ? `Request rates for ${niche.title}` : "Request rates"}</Ask>
            </div>

            <div className="lp-sub-h"><span>Formats</span></div>
            <div className="lp-tablewrap">
              <table className="lp-table" data-testid="lp-bundle-formats">
                <thead><tr><th>Format</th><th className="hide-sm">Availability</th><th className="r hide-sm">Sites</th><th className="r">Impr.<span className="hide-sm"> / mo</span></th><th className="r">CPM</th><th className="act hide-sm" aria-label="Request" /></tr></thead>
                <tbody>
                  {lines.map((f, k) => (
                    <tr key={f.key} data-format={f.key} data-status={f.status} style={{ "--i": k } as React.CSSProperties}>
                      <td><b>{meta[f.key].title}</b><small className="hide-sm">{meta[f.key].tagline}</small><span className="only-sm"><Status f={f} /></span></td>
                      <td className="hide-sm"><Status f={f} /></td>
                      <td className="r hide-sm">{f.sites}</td>
                      <td className="r">{f.impressions > 0 ? <>{compact(f.impressions)}<span className="lp-share" style={{ "--w": `${Math.max(4, Math.round((f.impressions / top) * 100))}%` } as React.CSSProperties}><i /></span></> : <span className="na">—</span>}</td>
                      <td className="r" data-cpm>{f.cpm != null ? <span className="lp-cpm">{f.rate && <small>from </small>}{cpmText(f.cpm)}</span> : <span className="na">on request</span>}</td>
                      <td className="act hide-sm"><Ask pick={{ format: f.key, niche: niche?.slug }}>Request</Ask></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {anyCpm && <p className="lp-foot-note">
              {anyRate && "«From» is our starting CPM for a direct deal. "}
              {anyAvg && (anyRate ? "A CPM without «from» is what the placements earned per 1,000 impressions in rotation over the last 30 days. " : "CPM is what the placements earned per 1,000 impressions in rotation over the last 30 days. ")}
              The final rate depends on geo and volume — ask for a quote.</p>}

            <div className="lp-sub-h">
              <span>Sites · {list.length}</span>
              <button type="button" className={`lp-chip${open ? " is-on" : ""}`} onClick={() => { setOpen((v) => !v); setMore(false); }} aria-pressed={open} data-testid="lp-open-only"><i />Open now</button>
            </div>
            {list.length === 0 ? <div className="lp-empty">No site here has a free placement today — a buyout is still possible.</div> : (
              <div className="lp-tablewrap">
                <table className="lp-table" data-testid="lp-bundle-sites">
                  <thead><tr><th>Site</th><th className="r">Page views / mo</th><th className="hide-sm">Top geo</th><th>Open now</th><th className="act hide-sm" aria-label="Request" /></tr></thead>
                  <tbody>
                    {shown.map((s, k) => (
                      <tr key={s.domain} data-site={s.domain} style={{ "--i": Math.min(k, 10) } as React.CSSProperties}>
                        <td><span className="lp-sitecell"><SiteIcon domain={s.domain} name={s.name} /><span><b>{s.name}</b><small className="site">{s.domain}</small></span></span></td>
                        <td className="r">{s.pageViews > 0 ? compact(s.pageViews) : <span className="na">—</span>}</td>
                        <td className="hide-sm lp-mono" style={{ fontSize: 12.5, color: "var(--fg-2)" }}>{s.topGeo.join(" · ") || "—"}</td>
                        <td>{s.open.length > 0
                          ? <span className="lp-fmts"><span className="lp-badge is-open">{s.open.length} {s.open.length === 1 ? "format" : "formats"}</span>{s.open.slice(0, 2).map((k) => <span key={k} className="lp-fmt hide-sm">{meta[k].title}</span>)}{s.open.length > 2 && <span className="lp-fmt hide-sm">+{s.open.length - 2}</span>}</span>
                          : <span className="lp-badge is-rotation">Buyout</span>}</td>
                        <td className="act hide-sm"><Ask pick={{ site: s.domain, niche: niche?.slug }}>Request</Ask></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {list.length > FIRST && !more && <div className="lp-more"><button type="button" className="lp-btn lp-btn-sm" onClick={() => setMore(true)}>Show all {list.length} sites</button></div>}
          </m.div>
        </AnimatePresence>
      </div>
    </LazyMotion></MotionConfig>
  );
}
