// Настройки → Лендинг (ADR 0025): what xhubtraffic.com shows to advertisers. Niches are the bundles, sites the live
// sites; either can be hidden, a niche can get a public name. Contacts appear next to the request form.
import { Section } from "@/components/ui/card";
import { db } from "@/server/db";
import { PUBLIC_FORMATS, siteName } from "@/server/domain/landing";
import { readLandingSettings, unknownPlaces } from "@/server/services/landing";
import { LandingForm } from "./client";

export default async function LandingSettingsPage() {
  const [s, unknown, bundles, sites] = await Promise.all([
    readLandingSettings(db), unknownPlaces(db),
    db.bundle.findMany({ orderBy: { title: "asc" }, include: { _count: { select: { sites: true } } } }),
    db.site.findMany({ where: { status: { not: "ARCHIVED" } }, orderBy: { domain: "asc" }, select: { domain: true, status: true, title: true } }),
  ]);
  return (
    <Section title="Лендинг" sub="Что видят рекламодатели на главной xhubtraffic.com. Ниши — это бандлы, объёмы и свободные форматы берутся из системы сами. Денег, дилов и покупателей на лендинге нет. Изменения видны сразу">
      {unknown.length > 0 && (
        <p className="mb-5 rounded-lg border border-border bg-surface-hover px-3 py-2 text-xs text-muted" data-testid="landing-unknown">
          Места инвентаря без публичного формата: <span className="text-text">{unknown.join(", ")}</span>. На лендинге они показаны как «Custom placements · On request» и не считаются в «свободно сейчас». Чтобы отнести место к формату, назовите его как формат (Banner, Native, Pop, Slider, Push, InVideo, OutStream, Tablink, Bar) или скажите, куда его отнести.
        </p>
      )}
      <LandingForm email={s.email ?? ""} telegram={s.telegram ?? ""} showCpm={s.showCpm}
        rates={PUBLIC_FORMATS.filter((p) => p.key !== "other").map((p) => ({ key: p.key, title: p.title, value: s.rates[p.key] != null ? String(s.rates[p.key]) : "" }))}
        bundles={bundles.map((b) => ({ slug: b.slug, title: b.title, color: b.color, sites: b._count.sites, shown: !s.hiddenBundles.includes(b.slug), publicTitle: s.bundleTitles[b.slug] ?? "" }))}
        sites={sites.map((x) => ({ domain: x.domain, paused: x.status !== "ACTIVE", shown: !s.hiddenSites.includes(x.domain), name: siteName(x.domain, x.title), publicName: s.siteTitles[x.domain] ?? "" }))} />
    </Section>
  );
}
