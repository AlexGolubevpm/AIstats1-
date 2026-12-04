// xhubtraffic.com — the landing for advertisers (ADR 0025). Everything on it is read from the system: niches are
// the bundles, sites the live sites, formats the places of the inventory grid with what is free right now, volumes
// the last 30 days of traffic (rounded). No money, no deals, no word about the analytics behind /login/admin.
import type { CSSProperties } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { compact, type FormatKey } from "@/server/domain/landing";
import { cachedLandingData } from "@/server/queries/landing";
import { FormatArt } from "./_landing/art";
import { CountUp } from "./_landing/count-up";
import { Explorer } from "./_landing/explorer";
import { LeadForm } from "./_landing/lead-form";
import { Motion } from "./_landing/motion";
import "./_landing/landing.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "XHub Traffic — adult traffic, direct from the publisher",
  description: "XHub Traffic is the in-house ad desk of a network of owned video sites. Live inventory: niches, sites, ad formats and volumes — buy direct.",
  openGraph: { title: "XHub Traffic — adult traffic, direct from the publisher", description: "Niches, sites, ad formats and volumes of the network — live. Buy direct from the publisher.", type: "website" },
};

const i = (n: number) => ({ "--i": n }) as CSSProperties;
const TIER_COLOR = ["#8b7bff", "#c06bff", "#ff6bcb", "#ff9a8b", "#ffb86b"];
const Arrow = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>;

export default async function Landing() {
  const d = await cachedLandingData();
  const t = d.totals;
  const formatTitle = Object.fromEntries(d.formats.map((f) => [f.key, f.title])) as Record<FormatKey, string>;
  const stats = [
    t.pageViews > 0 && { v: <CountUp value={t.pageViews} />, l: "page views a month" },
    t.impressions > 0 && { v: <CountUp value={t.impressions} />, l: "ad impressions a month" },
    { v: <CountUp value={t.sites} kind="int" ms={900} />, l: "owned & operated sites" },
    t.tier1Share > 0 ? { v: <CountUp value={t.tier1Share} kind="percent" />, l: "of traffic from Tier-1 countries" } : t.countries > 0 && { v: <CountUp value={t.countries} kind="int" />, l: "countries" },
  ].filter(Boolean) as { v: React.ReactNode; l: string }[];
  const marquee = d.sites.map((s) => s.domain);
  const openNow = d.formats.filter((f) => f.status === "open").length;
  return (
    <div className="lp" lang="en">
      <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden><defs><linearGradient id="lp-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#8b7bff" /><stop offset="0.55" stopColor="#ff6bcb" /><stop offset="1" stopColor="#ffb86b" /></linearGradient></defs></svg>
      <noscript><style>{`.lp [data-reveal]{opacity:1;transform:none;filter:none}.lp-bar i,.lp-tiers i{transform:none}`}</style></noscript>
      <Motion />

      <header className="lp-nav">
        <div className="lp-wrap"><div className="lp-nav-in">
          <a href="#top" className="lp-logo"><i />XHub Traffic</a>
          <nav className="lp-links" aria-label="Sections">
            {d.niches.length > 0 && <a href="#niches">Niches</a>}<a href="#sites">Sites</a><a href="#formats">Formats</a>{d.geo.length > 0 && <a href="#audience">Audience</a>}
          </nav>
          <a href="#contact" className="lp-btn lp-btn-primary lp-btn-sm">Get rates</a>
        </div></div>
      </header>

      <main id="top">
        <section className="lp-hero">
          <div className="lp-aurora"><b /><b /><b /></div>
          <div className="lp-grid" />
          <div className="lp-wrap">
            <span className="lp-pill" data-reveal data-testid="lp-live"><span className="lp-dot" />Live inventory{openNow > 0 && <> · <b>{openNow} {openNow === 1 ? "format" : "formats"} open now</b></>}</span>
            <h1 className="lp-h1" data-reveal style={i(1)}>Adult traffic,<br />bought <span className="lp-serif lp-grad">direct.</span></h1>
            <p className="lp-sub" data-reveal style={i(2)}>
              XHub Traffic is the in-house ad desk of {t.sites} owned video {t.sites === 1 ? "site" : "sites"}{d.niches.length > 1 ? ` across ${d.niches.length} niches` : ""}.
              Pick the niche, the format and the geo — and buy straight from the publisher.
            </p>
            <div className="lp-cta" data-reveal style={i(3)}>
              <a href="#contact" className="lp-btn lp-btn-primary">Get rates <Arrow /></a>
              <a href="#formats" className="lp-btn">See what&apos;s open</a>
            </div>
            <dl className="lp-stats" data-reveal style={i(4)} data-testid="lp-stats">
              {stats.map((s) => <div key={s.l} className="lp-stat"><dd>{s.v}</dd><dt>{s.l}</dt></div>)}
            </dl>
          </div>
          {marquee.length >= 4 && (
            <div className="lp-marquee" aria-hidden data-reveal style={i(5)}>
              <div className="lp-marquee-track" style={{ "--dur": `${Math.max(30, marquee.length * 5)}s` } as CSSProperties}>
                {[...marquee, ...marquee, ...marquee, ...marquee].map((m, k) => <span key={k}>{m}</span>)}
              </div>
            </div>
          )}
        </section>

        <section className="lp-sec lp-wrap" id="about">
          <span className="lp-eyebrow" data-reveal>Why direct</span>
          <h2 className="lp-h2" data-reveal style={i(1)}>No resellers between you and <span className="lp-serif lp-grad">the audience.</span></h2>
          <div className="lp-why">
            <div className="lp-card" data-spot data-reveal style={i(0)}>
              <span className="lp-ico"><svg viewBox="0 0 24 24" fill="none" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M3 10.5 12 4l9 6.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" /></svg></span>
              <h3>Owned &amp; operated</h3>
              <p>We run every site ourselves. You talk to the people who actually place the ad, not to a reseller.</p>
            </div>
            <div className="lp-card" data-spot data-reveal style={i(1)}>
              <span className="lp-ico"><svg viewBox="0 0 24 24" fill="none" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12h4l3-8 4 16 3-8h4" /></svg></span>
              <h3>Live availability</h3>
              <p>This page reads our own ad system. A placement marked open is open right now — no back-and-forth to find out.</p>
            </div>
            <div className="lp-card" data-spot data-reveal style={i(2)}>
              <span className="lp-ico"><svg viewBox="0 0 24 24" fill="none" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M4 7h16M4 12h10M4 17h13" /><circle cx="18" cy="12" r="2" /></svg></span>
              <h3>Buy your way</h3>
              <p>A fixed placement for a flat rate, or by volume — CPM or per 1,000 visits. One site, one niche or the whole network.</p>
            </div>
          </div>
        </section>

        <Explorer niches={d.niches} sites={d.sites} formatTitle={formatTitle} />

        <section className="lp-sec lp-wrap" id="formats">
          <span className="lp-eyebrow" data-reveal>Formats</span>
          <h2 className="lp-h2" data-reveal style={i(1)}>Every placement on the page, <span className="lp-serif lp-grad">yours to book.</span></h2>
          <p className="lp-lead" data-reveal style={i(2)}>Availability comes straight from our inventory. <b style={{ color: "var(--fg)" }}>Open</b> is free today; <b style={{ color: "var(--fg)" }}>buyout</b> runs in rotation and can be taken over by a direct deal.</p>
          <div className="lp-formats" data-testid="lp-formats">
            {d.formats.map((f, k) => (
              <article key={f.key} className="lp-card lp-format" data-spot data-reveal style={i(k % 3)} data-format={f.key} data-status={f.status}>
                <FormatArt kind={f.key} />
                <h3>{f.title}<small>{f.tagline}</small></h3>
                <p>{f.description}</p>
                <div className="lp-format-foot">
                  {f.status === "open" && <span className="lp-badge is-open"><span className="lp-dot" />Open on {f.openSites} {f.openSites === 1 ? "site" : "sites"}</span>}
                  {f.status === "rotation" && <span className="lp-badge is-rotation"><i />Buyout on {f.rotationSites} {f.rotationSites === 1 ? "site" : "sites"}</span>}
                  {f.status === "booked" && <span className="lp-badge">Fully booked · join the waitlist</span>}
                  {f.impressions > 0 && <span className="lp-vol"><b className="lp-num">{compact(f.impressions)}</b> impressions / mo</span>}
                </div>
              </article>
            ))}
          </div>
        </section>

        {d.geo.length > 0 && (
          <section className="lp-sec lp-wrap" id="audience">
            <span className="lp-eyebrow" data-reveal>Audience</span>
            <h2 className="lp-h2" data-reveal style={i(1)}>Where the traffic <span className="lp-serif lp-grad">comes from.</span></h2>
            <div className="lp-aud">
              <div className="lp-card" data-spot data-reveal>
                <h3>Top countries · share of page views, last 30 days</h3>
                <div className="lp-geos" data-testid="lp-geo">
                  {d.geo.map((g) => (
                    <div key={g.code} className="lp-georow">
                      <code>{g.code}</code>
                      <div>{g.name}<div className="lp-bar" style={{ "--w": `${Math.max(2, (g.share / d.geo[0].share) * 100)}%` } as CSSProperties}><i /></div></div>
                      <em className="lp-num">{(g.share * 100).toFixed(g.share < 0.1 ? 1 : 0)}%</em>
                    </div>
                  ))}
                </div>
              </div>
              <div className="lp-side">
                <div className="lp-card" data-spot data-reveal style={i(1)}>
                  <h3>By tier</h3>
                  <div className="lp-tiers">{d.tiers.map((x, k) => <i key={x.tier} style={{ "--w": x.share, "--c": TIER_COLOR[x.tier - 1] ?? "#666", "--i": k } as CSSProperties} />)}</div>
                  <div className="lp-legend">{d.tiers.map((x) => <span key={x.tier} style={{ "--c": TIER_COLOR[x.tier - 1] ?? "#666" } as CSSProperties}><i />Tier {x.tier} <b className="lp-num">{Math.round(x.share * 100)}%</b></span>)}</div>
                </div>
                {d.devices.length > 0 && (
                  <div className="lp-card" data-spot data-reveal style={i(2)}>
                    <h3>Devices</h3>
                    <div className="lp-big"><CountUp value={d.devices[0].share} kind="percent" /><small>{d.devices[0].key}</small></div>
                    <div className="lp-legend">{d.devices.slice(1).map((x) => <span key={x.key}>{x.key} <b className="lp-num">{Math.round(x.share * 100)}%</b></span>)}</div>
                  </div>
                )}
              </div>
            </div>
          </section>
        )}

        <section className="lp-sec lp-wrap">
          <span className="lp-eyebrow" data-reveal>How it works</span>
          <h2 className="lp-h2" data-reveal style={i(1)}>From brief to live <span className="lp-serif lp-grad">in three steps.</span></h2>
          <div className="lp-steps" data-reveal style={i(2)}>
            <div className="lp-step"><h3>Tell us the goal</h3><p>The offer, the geos and the formats you have in mind. A few lines are enough.</p></div>
            <div className="lp-step"><h3>Get a plan</h3><p>We match sites and placements to it and send rates and volumes for exactly that set.</p></div>
            <div className="lp-step"><h3>Go live</h3><p>We place the creatives ourselves and stay on the line while the campaign runs.</p></div>
          </div>
        </section>

        <section className="lp-wrap" id="contact">
          <div className="lp-contact" data-reveal>
            <div className="lp-contact-in">
              <div>
                <span className="lp-eyebrow">Contact</span>
                <h2 className="lp-h2" style={{ fontSize: "clamp(30px, 3.8vw, 48px)" }}>Let&apos;s find your <span className="lp-serif lp-grad">placement.</span></h2>
                <p className="lp-lead">Tell us what you are promoting and where. We come back with a plan built for it:</p>
                <ul className="lp-gets">
                  {["Rates for the exact sites and formats", "Monthly volumes by country", "What is open now and what can be bought out"].map((x) => (
                    <li key={x}><svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>{x}</li>
                  ))}
                </ul>
                {(d.contact.telegram || d.contact.email) && (
                  <div className="lp-direct" data-testid="lp-direct">
                    {d.contact.telegram && <a href={`https://t.me/${d.contact.telegram}`} target="_blank" rel="noopener noreferrer"><span><small>Telegram</small>@{d.contact.telegram}</span></a>}
                    {d.contact.email && <a href={`mailto:${d.contact.email}`}><span><small>E-mail</small>{d.contact.email}</span></a>}
                  </div>
                )}
              </div>
              <LeadForm niches={d.niches.map((n) => ({ slug: n.slug, title: n.title, color: n.color }))} formats={d.formats.map((f) => ({ key: f.key, title: f.title }))} />
            </div>
          </div>
        </section>
      </main>

      <footer className="lp-wrap lp-foot">
        <span className="lp-logo" style={{ fontSize: 15 }}><i />XHub Traffic</span>
        <span>© {new Date().getUTCFullYear()} · Adult traffic network · 18+</span>
        <nav aria-label="Footer"><a href="#contact">Advertise</a><Link href="/dmca">DMCA</Link></nav>
      </footer>
    </div>
  );
}
