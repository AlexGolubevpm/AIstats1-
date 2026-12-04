"use client";
// Niches and sites of the network: a niche card filters the site list, «Open now» keeps the sites that have a
// free placement. Data comes from the server (queries/landing.ts) — this only filters and animates: the cards
// that stay glide to their new places, the others fade (Motion's layout animation).
import { useMemo, useState } from "react";
import { AnimatePresence, LazyMotion, MotionConfig, domMax, m } from "motion/react";
import { compact, type FormatKey } from "@/server/domain/landing";
import type { LandingNiche, LandingSite } from "@/server/queries/landing";
import { Ask } from "./ask";

const FIRST = 9;
/** Columns of the niche grid: full rows when the count allows (6 → 3 + 3, 9 → 3 × 3, 10 → 5 + 5), and never one lonely card in the last row (7 → 4 + 3, 13 → 5 + 5 + 3). */
export function nicheCols(n: number): number {
  if (n <= 5) return Math.max(1, n);
  const tries = [4, 3, 5];
  return tries.find((c) => n % c === 0) ?? tries.find((c) => n % c !== 1) ?? 4;
}

export function Explorer({ niches, sites, formatTitle }: { niches: LandingNiche[]; sites: LandingSite[]; formatTitle: Record<FormatKey, string> }) {
  const [niche, setNiche] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const color = useMemo(() => new Map(niches.map((n) => [n.slug, n])), [niches]);
  const list = sites.filter((s) => (!niche || s.niches.includes(niche)) && (!open || s.open.length > 0));
  const shown = all ? list : list.slice(0, FIRST);
  const pick = (slug: string | null, scroll = false) => {
    setNiche((cur) => (cur === slug ? null : slug)); setAll(false);
    if (scroll) document.getElementById("sites")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  return (
    <>
      {niches.length > 0 && (
        <section className="lp-sec lp-wrap" id="niches">
          <div className="lp-head2">
            <div>
              <span className="lp-eyebrow" data-reveal>Niches</span>
              <h2 className="lp-h2" data-reveal style={{ "--i": 1 } as React.CSSProperties}>Audiences that know <span className="lp-soft">exactly</span> what they came for.</h2>
            </div>
            <p className="lp-lead" data-reveal style={{ "--i": 2 } as React.CSSProperties}>Every niche is a cluster of sites with one audience. Pick one to see its sites.</p>
          </div>
          <div className="lp-niches" data-testid="lp-niches" style={{ "--cols": nicheCols(niches.length) } as React.CSSProperties}>
            {niches.map((n, i) => (
              <div key={n.slug} className={`lp-card${niche === n.slug ? " is-on" : ""}`} data-spot data-reveal style={{ "--c": n.color, "--i": i } as React.CSSProperties}>
                <button type="button" className="lp-niche" onClick={() => pick(n.slug, true)} aria-pressed={niche === n.slug} data-niche={n.slug}>
                  <span className="lp-niche-orb" />
                  <span className="lp-niche-top"><i />{n.sites} {n.sites === 1 ? "site" : "sites"}</span>
                  <h3>{n.title}</h3>
                  <span className="lp-niche-meta">{n.pageViews > 0 ? <><b className="lp-num">{compact(n.pageViews)}</b> page views / mo</> : "Volumes on request"}</span>
                  <span className="lp-bar" style={{ "--w": `${Math.max(4, Math.round(n.share * 100))}%` } as React.CSSProperties}><i /></span>
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="lp-sec lp-wrap" id="sites">
        <div className="lp-head">
          <div>
            <span className="lp-eyebrow" data-reveal>Sites</span>
            <h2 className="lp-h2" data-reveal style={{ "--i": 1 } as React.CSSProperties}>{sites.length} sites, <span className="lp-soft">one</span> desk.</h2>
          </div>
        </div>
        <div className="lp-filter" data-reveal data-testid="lp-filter">
          <button type="button" className={`lp-chip${!niche ? " is-on" : ""}`} onClick={() => pick(null)}>All niches</button>
          {niches.map((n) => (
            <button key={n.slug} type="button" className={`lp-chip${niche === n.slug ? " is-on" : ""}`} onClick={() => pick(n.slug)} style={{ "--c": n.color } as React.CSSProperties}><i />{n.title}</button>
          ))}
          <button type="button" className={`lp-chip${open ? " is-on" : ""}`} onClick={() => { setOpen((v) => !v); setAll(false); }} style={{ marginLeft: "auto" }} aria-pressed={open} data-testid="lp-open-only"><i />Open now</button>
        </div>
        <p className="lp-count" aria-live="polite">{list.length} {list.length === 1 ? "site" : "sites"}{niche && color.get(niche) ? ` in ${color.get(niche)!.title}` : ""}{open ? " with an open placement" : ""} · formats marked <span className="lp-fmt is-open">like this</span> are open now</p>
        {list.length === 0 ? <div className="lp-empty">No sites match — try another niche.</div> : (
          <MotionConfig reducedMotion="user"><LazyMotion features={domMax}>
          <div className="lp-sites" data-testid="lp-sites">
            <AnimatePresence mode="popLayout" initial={false}>
            {shown.map((s) => (
              <m.article layout key={s.domain} className="lp-card lp-site" data-spot initial={{ opacity: 0, scale: 0.96 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.96 }}
                transition={{ type: "spring", stiffness: 380, damping: 34, mass: 0.9 }}>
                <div className="lp-site-top">
                  <div>
                    <h3>{s.domain}</h3>
                    <div className="lp-tags">{s.niches.map((slug) => color.get(slug) && <span key={slug} style={{ "--c": color.get(slug)!.color } as React.CSSProperties}><i />{color.get(slug)!.title}</span>)}
                      {s.topGeo.length > 0 && <span className="lp-geo" title="Top countries">{s.topGeo.join(" · ")}</span>}</div>
                  </div>
                  {s.pageViews > 0 && <div className="lp-site-views"><b className="lp-num">{compact(s.pageViews)}</b><span>views / mo</span></div>}
                </div>
                <div className="lp-site-row">
                  {s.formats.map((k) => <span key={k} className={`lp-fmt${s.open.includes(k) ? " is-open" : ""}`} title={s.open.includes(k) ? "Open now" : undefined}>{formatTitle[k]}</span>)}
                </div>
                <div className="lp-site-foot">
                  <span>{s.open.length > 0 ? `${s.open.length} ${s.open.length === 1 ? "format" : "formats"} open now` : "Buyout on request"}</span>
                  <Ask pick={{ site: s.domain, niche: niche ?? undefined }} />
                </div>
              </m.article>
            ))}
            </AnimatePresence>
          </div>
          </LazyMotion></MotionConfig>
        )}
        {list.length > FIRST && !all && (
          <div className="lp-more"><button type="button" className="lp-btn lp-btn-sm" onClick={() => setAll(true)}>Show all {list.length} sites</button></div>
        )}
      </section>
    </>
  );
}
