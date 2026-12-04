// xhubtraffic.com — the landing for advertisers (ADR 0025). Everything on it is read from the system: niches are
// the bundles, sites the live sites, formats the places of the inventory grid with what is free right now, volumes
// the last 30 days of traffic (rounded). No money, no deals, no word about the analytics behind /login/admin.
import type { CSSProperties } from "react";
import type { Metadata } from "next";
import { compact, contactLinks, cpmText, reachStat, type FormatKey } from "@/server/domain/landing";
import { cachedLandingData } from "@/server/queries/landing";
import { FormatArt } from "./_landing/art";
import { Ask } from "./_landing/ask";
import { LpDefs, LpFooter, LpNav } from "./_landing/chrome";
import { Copy } from "./_landing/copy";
import { CountUp } from "./_landing/count-up";
import { ContactDock } from "./_landing/dock";
import { Explorer } from "./_landing/explorer";
import { Arrow, IconCheck, IconMail, IconTelegram } from "./_landing/icons";
import { LeadForm } from "./_landing/lead-form";
import { Motion } from "./_landing/motion";
import { Tilt } from "./_landing/tilt";
import "./_landing/landing.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "XHub Traffic — adult traffic, direct from the publisher",
  description: "XHub Traffic is the in-house ad desk of a network of owned video sites. Live inventory: niches, sites, ad formats and volumes — buy direct.",
  openGraph: { title: "XHub Traffic — adult traffic, direct from the publisher", description: "Niches, sites, ad formats and volumes of the network — live. Buy direct from the publisher.", type: "website" },
};

const i = (n: number) => ({ "--i": n }) as CSSProperties;
const TIER_COLOR = ["#f23a35", "#ff7a45", "#f6b340", "#6d7cff", "#c4c4cc"]; // the brand's warm colours for the top tiers, cooler and quieter below
/** Each format has its own hue: in its drawing, in the glow under the cursor, in the lift of its card. */
const HUE: Record<FormatKey, string> = { popunder: "#f23a35", banner: "#ff7a45", native: "#e59a12", video: "#6d7cff", slider: "#a66bff", links: "#16a364", bars: "#0ea5b7", push: "#f0508a", other: "#8e8e99" };
const SPARK = [42, 58, 50, 72, 64, 86, 100];
/** A headline word that rises out of its own line (the h1 reveals word by word). */
const W = ({ n, children }: { n: number; children: React.ReactNode }) => <span className="lp-w" style={i(n)}><span>{children}</span></span>;

export default async function Landing() {
  const d = await cachedLandingData();
  const t = d.totals;
  const meta = Object.fromEntries(d.formats.map((f) => [f.key, { title: f.title, tagline: f.tagline }])) as Record<FormatKey, { title: string; tagline: string }>;
  const reach = reachStat(t.tier1Share, t.countries);
  const stats = [
    t.pageViews > 0 && { v: <CountUp value={t.pageViews} />, l: "page views / month" },
    t.impressions > 0 && { v: <CountUp value={t.impressions} />, l: "ad impressions / month" },
    { v: <CountUp value={t.sites} kind="int" ms={900} />, l: "owned & operated sites" },
    reach?.kind === "tier1" ? { v: <CountUp value={reach.value} kind="percent" />, l: "traffic from Tier-1" } : reach && { v: <CountUp value={reach.value} kind="int" />, l: "countries reached" },
  ].filter(Boolean) as { v: React.ReactNode; l: string }[];
  const marquee = d.sites.map((s) => s.name);
  const openNow = t.openFormats;
  const ways = contactLinks(d.contact);
  const board = d.formats.filter((f) => f.key !== "other").slice(0, 6); // the first screen: what the inventory says today
  const nav = [
    { href: "#inventory", label: "Inventory" }, { href: "#formats", label: "Formats" },
    d.geo.length > 0 && { href: "#audience", label: "Audience" }, { href: "#how", label: "How it works" }, { href: "#contact", label: "Contact" },
  ].filter(Boolean) as { href: string; label: string }[];
  return (
    <div className="lp" lang="en">
      <LpDefs />
      <Motion />
      <LpNav home="#top" links={nav} cta={{ href: "#contact", label: "Get rates" }} email={ways.email} telegram={ways.telegram} />

      <main id="top">
        <section className="lp-hero">
          <div className="lp-ribbon" aria-hidden />
          <div className="lp-grid" />
          <div className="lp-wrap">
            <div className="lp-hero-in">
              <div>
                <span className="lp-pill" data-reveal data-testid="lp-live"><span className="lp-dot" />Live inventory{openNow > 0 && <> · <b>{openNow} {openNow === 1 ? "format" : "formats"} open now</b></>}</span>
                <h1 className="lp-h1" data-reveal="words"><W n={0}>Adult</W> <W n={1}>traffic,</W><br /><W n={2}>bought</W> <W n={3}><span className="lp-grad">direct.</span></W></h1>
                <p className="lp-sub" data-reveal style={i(2)}>
                  XHub Traffic is the in-house ad desk of {t.sites} owned video {t.sites === 1 ? "site" : "sites"}{d.niches.length > 1 ? ` across ${d.niches.length} niches` : ""}.
                  Pick the niche, the format and the geo — and buy straight from the publisher.
                </p>
                <div className="lp-cta" data-reveal style={i(3)}>
                  <a href="#contact" className="lp-btn lp-btn-primary">Get rates <Arrow /></a>
                  <a href="#inventory" className="lp-btn">Browse inventory</a>
                </div>
                {(ways.telegram || ways.email) && (
                  <p className="lp-reach" data-reveal style={i(4)} data-testid="lp-reach">
                    {ways.telegram && <a href={ways.telegram.href} target="_blank" rel="noopener noreferrer"><IconTelegram />{ways.telegram.label}</a>}
                    {ways.email && <a href={ways.email.href}><IconMail />{ways.email.label}</a>}
                  </p>
                )}
              </div>
              {board.length > 0 && (
                <div className="lp-stage">
                {openNow > 0 && <div className="lp-float a" aria-hidden><span className="lp-dot" /><span><b>{openNow} {openNow === 1 ? "format" : "formats"}</b>open right now</span></div>}
                {t.pageViews > 0 && <div className="lp-float b" aria-hidden><span className="lp-spark">{SPARK.map((h, k) => <i key={k} style={{ "--h": `${h}%`, "--k": k } as CSSProperties} />)}</span><span><b>{compact(t.pageViews)}</b>page views / month</span></div>}
                <Tilt><div className="lp-board" data-reveal style={i(2)} data-testid="lp-board">
                  <div className="lp-board-head"><b><span className="lp-dot" />Live inventory</b><span>{t.sites} {t.sites === 1 ? "site" : "sites"} · today</span></div>
                  <ul>
                    {board.map((f, k) => (
                      <li key={f.key} style={i(k)}>
                        <span><b>{f.title}</b><small>{f.tagline}</small></span>
                        {f.status === "open" && <span className="lp-badge is-open">Open · {f.openSites} {f.openSites === 1 ? "site" : "sites"}</span>}
                        {f.status === "rotation" && <span className="lp-badge is-rotation">Buyout · {f.rotationSites} {f.rotationSites === 1 ? "site" : "sites"}</span>}
                        {f.status === "booked" && <span className="lp-badge">Booked</span>}
                        <em>{f.cpm != null ? <>{cpmText(f.cpm)}<small>{f.rate ? "CPM FROM" : "CPM"}</small></> : f.impressions > 0 ? <>{compact(f.impressions)}<small>IMPS</small></> : null}</em>
                      </li>
                    ))}
                  </ul>
                  <div className="lp-board-foot"><span>Read from our ad system</span><a href="#inventory" className="lp-ask">By bundle <Arrow /></a></div>
                </div></Tilt>
                </div>
              )}
            </div>
            <dl className="lp-stats" data-reveal style={i(5)} data-testid="lp-stats">
              {stats.map((s) => <div key={s.l} className="lp-stat"><dd>{s.v}</dd><dt>{s.l}</dt></div>)}
            </dl>
          </div>
          {marquee.length >= 4 && (
            <div className="lp-marquee" aria-hidden data-reveal style={i(6)}>
              <div className="lp-marquee-track" style={{ "--dur": `${Math.max(30, marquee.length * 5)}s` } as CSSProperties}>
                {[...marquee, ...marquee, ...marquee, ...marquee].map((m, k) => <span key={k}>{m}</span>)}
              </div>
            </div>
          )}
        </section>

        <section className="lp-sec lp-wrap" id="about">
          <span className="lp-eyebrow" data-reveal>Why direct</span>
          <h2 className="lp-h2" data-reveal style={i(1)}>No resellers between you and the audience. <span className="lp-soft">You deal with the people who place the ad.</span></h2>
          <div className="lp-why" data-reveal style={i(2)}>
            <div className="lp-card">
              <span className="lp-ico"><svg viewBox="0 0 24 24" fill="none" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M3 10.5 12 4l9 6.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" /></svg></span>
              <h3>Owned &amp; operated</h3>
              <p>We run every site ourselves. You talk to the people who actually place the ad, not to a reseller.</p>
            </div>
            <div className="lp-card">
              <span className="lp-ico"><svg viewBox="0 0 24 24" fill="none" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12h4l3-8 4 16 3-8h4" /></svg></span>
              <h3>Live availability</h3>
              <p>This page reads our own ad system. A placement marked open is open right now — no back-and-forth to find out.</p>
            </div>
            <div className="lp-card">
              <span className="lp-ico"><svg viewBox="0 0 24 24" fill="none" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M4 7h16M4 12h10M4 17h13" /><circle cx="18" cy="12" r="2" /></svg></span>
              <h3>Buy your way</h3>
              <p>A fixed placement for a flat rate, or by volume — CPM or per 1,000 visits. One site, one niche or the whole network.</p>
            </div>
          </div>
        </section>

        <section className="lp-sec lp-wrap" id="inventory">
          <i className="lp-orb" aria-hidden style={{ right: "-10%", top: "4%" }} />
          <div className="lp-head2">
            <div>
              <span className="lp-eyebrow" data-reveal>Inventory</span>
              <h2 className="lp-h2" data-reveal style={i(1)}>Pick a bundle. <span className="lp-soft">See its sites, formats, volumes and CPM.</span></h2>
            </div>
            <p className="lp-lead" data-reveal style={i(2)}>A bundle is a group of sites with one audience. <b>Open</b> is a free placement today; <b>buyout</b> runs in rotation and can be taken over by a direct deal.</p>
          </div>
          <Explorer niches={d.niches} sites={d.sites} all={d.formats} meta={meta} totals={{ sites: t.sites, pageViews: t.pageViews }} geo={[...d.geo].sort((x, y) => y.pageViews - x.pageViews).slice(0, 4).map((g) => g.code)} />
        </section>

        <section className="lp-sec lp-wrap" id="formats">
          <i className="lp-orb" aria-hidden style={{ left: "-12%", top: "18%", "--oc": "#8f9bff" } as CSSProperties} />
          <div className="lp-head2">
            <div>
              <span className="lp-eyebrow" data-reveal>Formats</span>
              <h2 className="lp-h2" data-reveal style={i(1)}>Every placement on the page. <span className="lp-soft">Here is where each one sits.</span></h2>
            </div>
            <p className="lp-lead" data-reveal style={i(2)}>Figures are for the whole network over the last 30 days. For one bundle, open it in the inventory above.</p>
          </div>
          <div className="lp-formats" data-testid="lp-formats">
            {d.formats.map((f, k) => (
              <article key={f.key} className="lp-card lp-format" data-spot data-reveal style={{ "--i": k % 4, "--h": HUE[f.key] } as CSSProperties} data-format={f.key} data-status={f.status}>
                <div className="lp-art-box"><FormatArt kind={f.key} /></div>
                <div className="lp-format-body">
                  <h3>{f.title}
                    {f.key === "other" ? <span className="lp-badge">On request</span>
                      : f.status === "open" ? <span className="lp-badge is-open">Open</span> : f.status === "rotation" ? <span className="lp-badge is-rotation">Buyout</span> : <span className="lp-badge">Booked</span>}
                  </h3>
                  <p>{f.description}</p>
                  {f.key !== "other" && (
                    <dl>
                      <div><dt>Impressions / mo</dt><dd>{f.impressions > 0 ? compact(f.impressions) : "—"}</dd></div>
                      <div><dt>{f.rate ? "CPM from" : "Avg. CPM"}</dt><dd>{f.cpm != null ? cpmText(f.cpm) : "on request"}</dd></div>
                    </dl>
                  )}
                  <div className="lp-format-ask"><Ask pick={{ format: f.key }} /></div>
                </div>
              </article>
            ))}
          </div>
        </section>

        {d.geo.length > 0 && (
          <section className="lp-sec lp-wrap" id="audience">
            <i className="lp-orb" aria-hidden style={{ right: "-6%", top: "30%", "--oc": "#ffb648" } as CSSProperties} />
            <span className="lp-eyebrow" data-reveal>Audience</span>
            <h2 className="lp-h2" data-reveal style={i(1)}>Where the traffic comes from. <span className="lp-soft">Last 30 days, all sites.</span></h2>
            <div className="lp-aud">
              <div className="lp-card" data-reveal>
                <h3>Top {d.geo.length} countries · grouped by tier · page views a month</h3>
                <div className="lp-tablewrap">
                  <table className="lp-table" data-testid="lp-geo">
                    <thead><tr><th>Country</th><th>Tier</th><th className="r">Page views / mo</th></tr></thead>
                    <tbody>
                      {d.geo.map((g, k) => (
                        <tr key={g.code} style={i(k)}>
                          <td><span className="lp-cc">{g.code}</span>{g.name}</td>
                          <td><span className="lp-tier" style={{ "--c": TIER_COLOR[g.tier - 1] ?? "#c4c4cc" } as CSSProperties}>Tier {g.tier}</span></td>
                          <td className="r">{compact(g.pageViews)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
              <div className="lp-side">
                <div className="lp-card" data-reveal style={i(1)} data-testid="lp-tiers">
                  <h3>Traffic by tier</h3>
                  <div className="lp-tiers">{d.tiers.map((x, k) => <i key={x.tier} style={{ "--w": x.share, "--c": TIER_COLOR[x.tier - 1] ?? "#c4c4cc", "--i": k } as CSSProperties} />)}</div>
                  <div className="lp-tierrows">
                    {d.tiers.map((x) => (
                      <div key={x.tier} className="lp-tierrow" style={{ "--c": TIER_COLOR[x.tier - 1] ?? "#c4c4cc" } as CSSProperties}>
                        <b><i />Tier {x.tier}</b><em>{Math.round(x.share * 100)}%</em><span>{compact(x.pageViews)} / mo</span>
                        {x.countries.length > 0 && <small>{x.countries.map((c) => c.name).join(", ")}</small>}
                      </div>
                    ))}
                  </div>
                </div>
                {t.countries > 1 && (
                  <div className="lp-card" data-reveal style={i(2)} data-testid="lp-countries">
                    <h3>Reach</h3>
                    <div className="lp-big"><CountUp value={t.countries} kind="int" /><small>countries</small></div>
                    <p className="lp-fact">with traffic on our sites in the last 30 days</p>
                  </div>
                )}
                {d.devices.length > 0 && (
                  <div className="lp-card" data-reveal style={i(3)}>
                    <h3>Devices</h3>
                    <div className="lp-big"><CountUp value={d.devices[0].share} kind="percent" /><small>{d.devices[0].key}</small></div>
                    <div className="lp-legend">{d.devices.slice(1).map((x) => <span key={x.key}>{x.key} <b>{Math.round(x.share * 100)}%</b></span>)}</div>
                  </div>
                )}
              </div>
            </div>
          </section>
        )}

        <section className="lp-sec lp-wrap" id="how">
          <span className="lp-eyebrow" data-reveal>How it works</span>
          <h2 className="lp-h2" data-reveal style={i(1)}>From brief to live in three steps.</h2>
          <div className="lp-steps" data-reveal style={i(2)}>
            <div className="lp-step"><h3>Tell us the goal</h3><p>The offer, the geos and the formats you have in mind. A few lines are enough.</p></div>
            <div className="lp-step"><h3>Get a plan</h3><p>We match sites and placements to it and send rates and volumes for exactly that set.</p></div>
            <div className="lp-step"><h3>Go live</h3><p>We place the creatives ourselves and stay on the line while the campaign runs.</p></div>
          </div>
          <div className="lp-after" data-reveal style={i(3)}><a href="#contact" className="lp-btn lp-btn-primary">Send a brief <Arrow /></a>{ways.telegram && <a href={ways.telegram.href} target="_blank" rel="noopener noreferrer" className="lp-btn"><IconTelegram />Message on Telegram</a>}</div>
        </section>

        <section className="lp-wrap" id="contact" data-dock-hide>
          <div className="lp-contact" data-reveal>
            <div className="lp-contact-in">
              <div>
                <span className="lp-eyebrow">Contact</span>
                <h2 className="lp-h2" style={{ fontSize: "clamp(26px, 2.8vw, 34px)" }}>Let&apos;s find your placement.</h2>
                <p className="lp-lead" style={{ fontSize: 15 }}>Message us directly or leave a brief. Either way you get a plan built for your offer:</p>
                <ul className="lp-gets">
                  {["Rates for the exact sites and formats", "Monthly volumes by country", "What is open now and what can be bought out"].map((x) => (
                    <li key={x}><IconCheck />{x}</li>
                  ))}
                </ul>
                {(ways.telegram || ways.email) && (
                  <div className="lp-direct" data-testid="lp-direct">
                    {ways.telegram && <a href={ways.telegram.href} target="_blank" rel="noopener noreferrer" className="lp-way"><span className="lp-way-ico"><IconTelegram /></span><span><small>Telegram · fastest</small>{ways.telegram.label}</span><Arrow /></a>}
                    {ways.email && <a href={ways.email.href} className="lp-way"><span className="lp-way-ico"><IconMail /></span><span><small>E-mail</small>{ways.email.label}</span><Copy text={ways.email.label} /></a>}
                  </div>
                )}
              </div>
              <LeadForm niches={d.niches.map((n) => ({ slug: n.slug, title: n.title, color: n.color }))} formats={d.formats.map((f) => ({ key: f.key, title: f.title }))} telegram={ways.telegram} />
            </div>
          </div>
        </section>
      </main>

      <ContactDock email={ways.email} telegram={ways.telegram} form={{ label: "Leave a brief", href: "#contact" }} />
      <LpFooter links={[...nav, { href: "/dmca", label: "DMCA" }]} email={ways.email} telegram={ways.telegram} />
    </div>
  );
}
