// What every public page of xhubtraffic.com shares: the gradient the icons are drawn with, the floating nav
// (links in a row on a desktop, in a sheet behind a burger on a phone) and the footer with the contacts.
import Link from "next/link";
import { IconMail, IconTelegram } from "./icons";

export interface NavLink { href: string; label: string }
interface Way { label: string; href: string }
const A = ({ href, children, ...rest }: { href: string; children: React.ReactNode; className?: string }) =>
  href.startsWith("#") ? <a href={href} {...rest}>{children}</a> : <Link href={href} {...rest}>{children}</Link>;

export function LpDefs() {
  return (
    <>
      <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden><defs><linearGradient id="lp-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#8b7bff" /><stop offset="0.55" stopColor="#ff6bcb" /><stop offset="1" stopColor="#ffb86b" /></linearGradient></defs></svg>
      <noscript><style>{`.lp [data-reveal]{opacity:1;transform:none;filter:none}.lp-w>span{transform:none}.lp-bar i,.lp-tiers i{transform:none}`}</style></noscript>
      <div className="lp-progress" aria-hidden><i /></div>
    </>
  );
}

export function LpNav({ home, links, cta, email, telegram }: { home: string; links: NavLink[]; cta: NavLink; email: Way | null; telegram: Way | null }) {
  return (
    <header className="lp-nav">
      <div className="lp-wrap"><div className="lp-nav-in">
        <A href={home} className="lp-logo"><i />XHub Traffic</A>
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
        <span className="lp-logo" style={{ fontSize: 15 }}><i />XHub Traffic</span>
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
