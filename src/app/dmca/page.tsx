// xhubtraffic.com/dmca — the copyright (DMCA) notice form, linked from every site of the network. The site the
// visitor came from is preselected (?site= or the Referer). English: notices come from rights holders and agencies.
import { headers } from "next/headers";
import { db } from "@/server/db";
import { DMCA_FILE_TYPES, DMCA_LIMITS, DMCA_SLA_H, dmcaDomains, pickDomain } from "@/server/services/dmca";
import { DmcaForm } from "./form";

export const dynamic = "force-dynamic";
export const metadata = { title: "DMCA notice · XHub Traffic", description: "Report copyright infringement on XHub Traffic network sites" };

export default async function Dmca({ searchParams }: { searchParams: Promise<{ site?: string }> }) {
  const sp = await searchParams;
  const referrer = (await headers()).get("referer");
  const domains = await dmcaDomains(db);
  const selected = pickDomain(domains, sp.site, referrer);
  return (
    <main className="min-h-screen bg-bg px-4 py-10">
      <div className="mx-auto max-w-2xl">
        <h1 className="text-2xl font-semibold tracking-tight">DMCA notice</h1>
        <p className="mt-2 text-sm text-muted">
          If you believe that material on one of our sites infringes your copyright, send us a notice below. We review every notice
          and respond within {DMCA_SLA_H} hours. All fields marked * are required by the Digital Millennium Copyright Act (17 U.S.C. § 512(c)(3)).
        </p>
        <DmcaForm domains={domains} selected={selected} referrer={referrer} maxFiles={DMCA_LIMITS.files} types={Object.keys(DMCA_FILE_TYPES)} />
        <p className="mt-6 text-xs text-muted">
          Please note: under 17 U.S.C. § 512(f) you may be liable for damages if you knowingly misrepresent that material is infringing.
        </p>
      </div>
    </main>
  );
}
