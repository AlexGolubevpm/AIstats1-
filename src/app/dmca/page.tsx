// xhubtraffic.com/dmca — the copyright (DMCA) notice form, linked from every site of the network. The site the
// visitor came from is preselected (?site= or the Referer). English: notices come from rights holders and agencies.
// It speaks the landing's visual language (ADR 0025): the same nav, type, cards and motion, on a calmer screen.
import { headers } from "next/headers";
import { db } from "@/server/db";
import { contactLinks } from "@/server/domain/landing";
import { DMCA_FILE_TYPES, DMCA_LIMITS, DMCA_SLA_H, dmcaDomains, pickDomain } from "@/server/services/dmca";
import { readLandingSettings } from "@/server/services/landing";
import { LpDefs, LpFooter, LpNav } from "../_landing/chrome";
import { Motion } from "../_landing/motion";
import "../_landing/landing.css";
import { DmcaForm } from "./form";

export const dynamic = "force-dynamic";
export const metadata = { title: "DMCA notice · XHub Traffic", description: "Report copyright infringement on XHub Traffic network sites" };

export default async function Dmca({ searchParams }: { searchParams: Promise<{ site?: string }> }) {
  const sp = await searchParams;
  const referrer = (await headers()).get("referer");
  const [domains, settings] = await Promise.all([dmcaDomains(db), readLandingSettings(db)]);
  const selected = pickDomain(domains, sp.site, referrer);
  const ways = contactLinks(settings, "DMCA notice");
  const adWays = contactLinks(settings);
  const links = [{ href: "/", label: "For advertisers" }, { href: "/#formats", label: "Formats" }, { href: "/#contact", label: "Contact" }];
  return (
    <div className="lp" lang="en">
      <LpDefs />
      <Motion />
      <LpNav home="/" links={links} cta={{ href: "/#contact", label: "Get rates" }} email={adWays.email} telegram={adWays.telegram} />
      <main className="lp-doc">
        <div className="lp-aurora"><b /><b /><b /></div>
        <div className="lp-grid" />
        <div className="lp-x" aria-hidden /><i aria-hidden />
        <div className="lp-wrap">
          <div className="lp-doc-head">
            <span className="lp-eyebrow" data-reveal>Copyright</span>
            <h1 className="lp-h1" data-reveal style={{ "--i": 1 } as React.CSSProperties}>DMCA <span className="lp-soft">notice</span></h1>
            <p className="lp-sub" data-reveal style={{ "--i": 2 } as React.CSSProperties}>
              If you believe that material on one of our sites infringes your copyright, send us a notice below. We review every notice
              and respond within {DMCA_SLA_H} hours.
            </p>
          </div>
          <DmcaForm domains={domains} selected={selected} referrer={referrer} maxFiles={DMCA_LIMITS.files} types={Object.keys(DMCA_FILE_TYPES)} slaHours={DMCA_SLA_H} mail={ways.email} />
          <p className="lp-note">
            Fields marked * are required by the Digital Millennium Copyright Act, 17 U.S.C. § 512(c)(3). Please note: under 17 U.S.C. § 512(f) you may be liable for damages if you knowingly misrepresent that material is infringing.
          </p>
        </div>
      </main>
      <LpFooter links={[{ href: "/", label: "For advertisers" }, { href: "/#niches", label: "Niches" }, { href: "/#formats", label: "Formats" }, { href: "/#contact", label: "Contact" }, { href: "/dmca", label: "DMCA" }]} email={adWays.email} telegram={adWays.telegram} />
    </div>
  );
}
