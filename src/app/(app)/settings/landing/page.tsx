// Настройки → Лендинг (ADR 0025): what xhubtraffic.com shows to advertisers. Niches are the bundles, sites the live
// sites; either can be hidden, a niche can get a public name. Contacts appear next to the request form.
import { Section } from "@/components/ui/card";
import { db } from "@/server/db";
import { readLandingSettings } from "@/server/services/landing";
import { LandingForm } from "./client";

export default async function LandingSettingsPage() {
  const [s, bundles, sites] = await Promise.all([
    readLandingSettings(db),
    db.bundle.findMany({ orderBy: { title: "asc" }, include: { _count: { select: { sites: true } } } }),
    db.site.findMany({ where: { status: { not: "ARCHIVED" } }, orderBy: { domain: "asc" }, select: { domain: true, status: true } }),
  ]);
  return (
    <Section title="Лендинг" sub="Что видят рекламодатели на главной xhubtraffic.com. Ниши — это бандлы, объёмы и свободные форматы берутся из системы сами. Денег, дилов и покупателей на лендинге нет. Изменения видны сразу">
      <LandingForm email={s.email ?? ""} telegram={s.telegram ?? ""}
        bundles={bundles.map((b) => ({ slug: b.slug, title: b.title, color: b.color, sites: b._count.sites, shown: !s.hiddenBundles.includes(b.slug), publicTitle: s.bundleTitles[b.slug] ?? "" }))}
        sites={sites.map((x) => ({ domain: x.domain, paused: x.status !== "ACTIVE", shown: !s.hiddenSites.includes(x.domain) }))} />
    </Section>
  );
}
