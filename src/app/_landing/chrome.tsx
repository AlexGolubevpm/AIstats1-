// What every public page of xhubtraffic.com shares: the reading-progress hairline, the floating nav
// (links in a row on a desktop, in a sheet behind a burger on a phone) and the footer with the contacts.
import Link from "next/link";
import { withBase } from "@/lib/base-path";
import { IconMail, IconTelegram } from "./icons";

export interface NavLink { href: string; label: string }
interface Way { label: string; href: string }
const A = ({ href, children, ...rest }: { href: string; children: React.ReactNode; className?: string; "aria-label"?: string }) =>
  href.startsWith("#") ? <a href={href} {...rest}>{children}</a> : <Link href={href} {...rest}>{children}</Link>;

/** The brand mark (red X, amber HUB tag — the owner's logo file) with the word beside it; `full` is the stacked logo. */
export function Logo({ full = false }: { full?: boolean }) {
  /* eslint-disable-next-line @next/next/no-img-element -- a tiny static brand file; no image optimiser needed */
  return full ? <img src={withBase("/brand/xhub-traffic.png")} alt="XHub Traffic" width={83} height={72} />
    /* eslint-disable-next-line @next/next/no-img-element */
    : <><img src={withBase("/brand/xhub-mark.png")} alt="XHub" width={52} height={34} /><b>TRAFFIC</b></>;
}

export function LpDefs() {
  return (
    <>
      <noscript><style>{`.lp [data-reveal]{opacity:1;transform:none}.lp-w>span{transform:none}.lp-board li,.lp-step h3,.lp-step p,.lp-step::before{opacity:1;translate:none}.lp-bar i,.lp-tiers i{transform:none}`}</style></noscript>
      <div className="lp-progress" aria-hidden><i /></div>
    </>
  );
}

export function LpNav({ home, links, cta, email, telegram }: { home: string; links: NavLink[]; cta: NavLink; email: Way | null; telegram: Way | null }) {
  return (
    <header className="lp-nav">
      <div className="lp-wrap"><div className="lp-nav-in">
        <A href={home} className="lp-logo" aria-label="XHub Traffic"><Logo /></A>
        <nav className="lp-links" aria-label="Sections">{links.map((l) => <A key={l.href} href={l.href}>{l.label}</A>)}</nav>
        <A href={cta.href} className="lp-btn lp-btn-primary lp-btn-sm lp-nav-cta">{cta.label}</A>
        <details className="lp-menu">
          <summary aria-label="Menu"><i /><i /></summary>
          <div className="lp-sheet">
            <nav aria-label="Menu">{links.map((l) => <A key={l.href} href={l.href}>{l.label}</A>)}</nav>
            {(telegram || email) && (
              <div className="lp-sheet-ways">
                {telegram && <a href={telegram.href} target="_blank" rel="noopener noreferrer"><IconTelegram />{telegram.label}</a>}
                {email && <a href={email.href}><IconMail />{email.label}</a>}
              </div>
            )}
            <A href={cta.href} className="lp-btn lp-btn-primary">{cta.label}</A>
          </div>
        </details>
      </div></div>
    </header>
  );
}

export function LpFooter({ links, email, telegram }: { links: NavLink[]; email: Way | null; telegram: Way | null }) {
  return (
    <footer className="lp-wrap lp-foot">
      <div className="lp-foot-brand">
        <span className="lp-logo-full"><Logo full /></span>
        <p>The in-house ad desk of a network of owned video sites.</p>
      </div>
      <nav aria-label="Footer">{links.map((l) => <A key={l.href} href={l.href}>{l.label}</A>)}</nav>
      {(telegram || email) && (
        <div className="lp-foot-ways" data-testid="lp-foot-contacts">
          {telegram && <a href={telegram.href} target="_blank" rel="noopener noreferrer"><IconTelegram />{telegram.label}</a>}
          {email && <a href={email.href}><IconMail />{email.label}</a>}
        </div>
      )}
      <small>© {new Date().getUTCFullYear()} XHub Traffic · Adult traffic network · 18+</small>
    </footer>
  );
}
