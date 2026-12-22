// «Анализ» (ADR 0033): where the network loses money by bundle, site, format and bid, and what to set
// instead. Replaces the system proposals of «Гипотезы»: every number here is recomputed on each visit.
import Link from "next/link";
import { CircleAlert, CircleDollarSign, PiggyBank, TrendingUp, Wallet } from "lucide-react";
import { KpiCard } from "@/components/data/kpi-card";
import { TableScroll } from "@/components/data/table-scroll";
import { PageHeader } from "@/components/layout/page-header";
import { FindingList, KIND_TONE, signed } from "@/components/pages/findings";
import { Section } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { DASH, fmtCompact, fmtCpm, fmtDate, fmtDelta, fmtMoney } from "@/lib/format";
import { FORMAT_LABEL } from "@/lib/labels";
import { KIND_LABEL, LEVELS, LIMITS, targetOf, type BidMove, type Finding } from "@/server/domain/analysis";
import { db } from "@/server/db";
import { analysis } from "@/server/queries/analysis";
import { openTaskTitles } from "@/server/queries/tasks";
import { ImportBids } from "./client";

const TOP = 8;
const FORMATS = ["POPUNDER", "SLIDER", "BANNER", "NATIVE", "OUTSTREAM", "INVIDEO", "INPAGEPUSH"];
const MOVE: Record<BidMove, { label: string; cls: string }> = {
  lower: { label: "снизить", cls: "text-negative" }, raise: { label: "поднять", cls: "text-positive" }, keep: { label: "держать", cls: "text-muted" }, wait: { label: "ждать", cls: "text-warning" },
};
const net = (v: number) => <span className={cn(v < -0.005 && "text-negative", v > 0.005 && "text-positive")}>{signed(v)}</span>;
const th = "py-2 pr-4 text-left text-xs font-medium text-muted", thn = "py-2 pl-4 text-right text-xs font-medium text-muted", td = "py-2 pr-4", tdn = "num py-2 pl-4 text-right";
const SAG: Record<"price" | "traffic", string> = { price: "упала цена", traffic: "упал объём" };

export default async function AnalysisPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const [a, bundleRows, sources, inTasks] = await Promise.all([analysis(), db.bundle.findMany({ select: { id: true, slug: true } }), db.costSource.findMany({ where: { revShare: { gt: 0 } }, orderBy: { title: "asc" } }), openTaskTitles()]);
  const bundle = a.bundles.find((b) => b.slug === sp.bundle) ?? null, bundleId = bundleRows.find((b) => b.slug === bundle?.slug)?.id;
  const sites = bundleId ? a.sites.filter((s) => s.bundles.includes(bundleId)) : a.sites, ids = new Set(sites.map((s) => s.id));
  const findings = a.findings.filter((f) => ids.has(f.siteId)), all = sp.all === "1";
  const total = bundle ?? { ...a.total, sites: a.sites.length };
  const href = (o: Record<string, string | undefined>) => { const q = new URLSearchParams(); for (const [k, v] of Object.entries({ bundle: sp.bundle, all: sp.all, ...o })) if (v) q.set(k, v); return `/analysis${q.size ? `?${q}` : ""}`; };
  const chip = (on: boolean) => cn("rounded-full border px-3 py-1 text-sm", on ? "border-accent bg-accent-soft text-accent" : "border-border text-muted hover:bg-surface-hover");
  const formats = FORMATS.filter((f) => a.cells.some((c) => ids.has(c.siteId) && c.format === f));
  // natives sit in the banner column when ADOK does not report them apart
  const columnOf = (f: string | null) => (f === "NATIVE" && !formats.includes("NATIVE") ? "BANNER" : f);
  const of = (siteId: string, format: string, kinds: Finding["kind"][]) => findings.find((f) => f.siteId === siteId && columnOf(f.format) === format && kinds.includes(f.kind));
  const places = findings.filter((f) => f.kind === "place" || f.kind === "zone");
  const withBids = sites.filter((s) => s.bids.length > 0);
  const importBids = <ImportBids sources={sources.map((s) => ({ slug: s.slug, title: s.title }))} defaultSource={sources.find((s) => s.slug === "tubetraffic")?.slug ?? sources[0]?.slug ?? ""} today={new Date().toISOString().slice(0, 10)} primary={a.noBids} />;
  const issues = (fs: Finding[]) => fs.length === 0 ? <span className="text-faint">всё в порядке</span> : (
    <span className="flex flex-wrap gap-1">{fs.map((f) => <span key={f.key} title={`${f.title}. ${f.action}`} className={cn("rounded px-1.5 py-0.5 text-[11px]", KIND_TONE[f.kind])}>{f.format ? FORMAT_LABEL[f.format] ?? f.format : KIND_LABEL[f.kind]} {signed(f.gain)}</span>)}</span>
  );

  return (
    <>
      <PageHeader title="Анализ" sub={`Где теряем деньги и что поставить вместо. Среднее за день, ${fmtDate(a.from)} — ${fmtDate(a.to)}`}
        actions={<Link href="/hypotheses" className="text-sm text-accent hover:underline">Наши гипотезы →</Link>} />
      <nav className="flex flex-wrap items-center gap-2" aria-label="Бандл">
        <Link href={href({ bundle: undefined })} className={chip(!bundle)}>Вся сеть</Link>
        {a.bundles.map((b) => <Link key={b.slug} href={href({ bundle: b.slug })} className={chip(bundle?.slug === b.slug)} data-bundle={b.slug}>{b.title}</Link>)}
      </nav>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 xl:grid-cols-5" data-testid="analysis-kpi">
        <KpiCard label="Ротация в день" value={total.rotation} format="moneyPrecise" icon={CircleDollarSign} color="#3B82F6" sub="без фикс-дилов" />
        <KpiCard label="Закупка в день" value={total.cost} format="moneyPrecise" icon={Wallet} color="#F43F5E" warn={a.noSpend.length ? `Расход не загружен: ${a.noSpend.join(", ")}` : undefined} />
        <KpiCard label="Ротация минус закупка" value={total.net} format="moneyPrecise" icon={PiggyBank} color="#8B5CF6" negativeFrame={total.net < 0} sub={`фикс-дилы сверху: ${fmtMoney(total.deals)}`} />
        <KpiCard label="Можно добавить в день" value={total.gain} format="moneyPrecise" icon={TrendingUp} color="#16A34A" sub={`проблемных зон: ${findings.length}`} />
        <KpiCard label="Сайтов в минусе" value={total.losing} format="count" icon={CircleAlert} color="#F59E0B" sub={`из ${total.sites}`} />
      </div>
      {a.noSpend.length > 0 && (
        <p className="rounded-lg border border-warning/30 bg-warning-soft px-4 py-2.5 text-sm text-warning" data-testid="no-spend">
          Расход {a.noSpend.join(", ")} не загружен. Он считается равным доходу с его трафика, поэтому минус по этим сайтам не виден. <Link href="/settings/costs" className="underline">Загрузить расход</Link>
        </p>
      )}

      <Section title="Что сделать сначала" sub="Проблемные зоны по деньгам: сверху самые дорогие. «В задачу» кладёт пункт на доску"
        actions={findings.length > TOP && <Link href={href({ all: all ? undefined : "1" })} scroll={false} className="text-sm text-accent hover:underline" data-testid="all-findings">{all ? "Только главные" : `Все ${findings.length} →`}</Link>}>
        {findings.length ? <FindingList items={all ? findings : findings.slice(0, TOP)} inTasks={inTasks} /> : <p className="py-6 text-center text-sm text-muted">Проблемных зон нет</p>}
      </Section>

      {!bundle && (
        <Section title="Бандлы" sub="В среднем за день">
          <TableScroll><table className="tbl w-full text-[13px]" data-testid="analysis-bundles">
            <thead><tr className="border-b border-border"><th className={th}>Бандл</th><th className={thn}>Ротация</th><th className={thn}>Закупка</th><th className={thn}>Итог</th><th className={thn}>Фиксы</th><th className={thn}>В минусе</th><th className={thn}>Можно добавить</th><th className={cn(th, "pl-6")}>Главная проблема</th></tr></thead>
            <tbody>{a.bundles.map((b) => (
              <tr key={b.slug} className="border-b border-border/60 last:border-0">
                <td className={td}><Link href={href({ bundle: b.slug })} className="flex items-center gap-2 font-medium hover:text-accent"><span className="size-2 rounded-full" style={{ background: b.color }} />{b.title}</Link></td>
                <td className={tdn}>{fmtMoney(b.rotation)}</td><td className={tdn}>{fmtMoney(b.cost)}</td><td className={tdn}>{net(b.net)}</td><td className={tdn}>{fmtMoney(b.deals)}</td><td className={tdn}>{b.losing} из {b.sites}</td>
                <td className={cn(tdn, b.gain > 0 && "text-positive")}>{signed(b.gain)}</td>
                <td className={cn(td, "pl-6")}>{b.main ? <><span className="font-mono text-xs">{b.main.domain}</span> · {b.main.title}</> : <span className="text-faint">нет</span>}</td>
              </tr>
            ))}</tbody>
          </table></TableScroll>
        </Section>
      )}

      <Section title="Сайты" sub="Итог — ротация минус закупка. Плашки — что исправить и сколько это даст в день: красные — цена и ставка, жёлтые — места">
        <TableScroll><table className="tbl w-full text-[13px]" data-testid="analysis-sites">
          <thead><tr className="border-b border-border"><th className={th}>Сайт</th><th className={thn}>Ротация</th><th className={thn}>Закупка</th><th className={thn}>Итог</th><th className={thn}>Фиксы</th><th className={thn}>Можно добавить</th><th className={cn(th, "pl-6")}>Что исправить</th></tr></thead>
          <tbody>{sites.map((s) => (
            <tr key={s.id} className="border-b border-border/60 last:border-0" data-site={s.domain}>
              <td className={td}><Link href={`/sites/${s.domain}`} className="font-mono text-xs hover:text-accent">{s.domain}</Link></td>
              <td className={tdn}>{fmtMoney(s.rotation)}</td><td className={tdn}>{fmtMoney(s.cost)}{s.costAssumed && <span className="text-faint" title="Расход не загружен: допущение">*</span>}</td><td className={tdn}>{net(s.net)}</td><td className={tdn}>{fmtMoney(s.deals)}</td>
              <td className={cn(tdn, s.gain > 0 && "text-positive")}>{signed(s.gain)}</td><td className="min-w-80 py-2 pl-6 whitespace-normal">{issues(s.findings)}</td>
            </tr>
          ))}</tbody>
        </table></TableScroll>
      </Section>

      <Section title="Форматы: что проседает и какую цену держать" sub="Цена — $ за 1000 показов. Целевая — твёрдая цена, которую покупатель уже платит в этом бандле. Аукционные форматы цели не имеют: их цена зависит от стран">
        <TableScroll><table className="tbl w-full text-[13px]" data-testid="analysis-formats">
          <thead><tr className="border-b border-border">{!bundle && <th className={th}>Бандл</th>}<th className={th}>Формат</th><th className={thn}>Доход в день</th><th className={thn}>К прошлой неделе</th><th className={thn}>Цена сейчас</th><th className={thn}>Держать</th><th className={thn}>Можно добавить</th></tr></thead>
          <tbody>{a.formats.filter((f) => !bundle || f.bundle === bundle.slug).map((f) => {
            const low = f.target != null && f.cpm != null && f.cpm < f.target * LIMITS.priceGap;
            return (
              <tr key={`${f.bundle}|${f.format}`} className="border-b border-border/60 last:border-0" data-format={f.format}>
                {!bundle && <td className={cn(td, "text-muted")}>{a.bundles.find((b) => b.slug === f.bundle)?.title}</td>}
                <td className={cn(td, "font-medium")}>{f.label}</td><td className={tdn}>{fmtMoney(f.revenue)}</td>
                <td className={tdn}>{f.delta == null ? DASH : <span className={cn(f.cause && "text-negative")}>{fmtDelta(f.delta)}{f.cause && ` · ${SAG[f.cause]}`}</span>}</td>
                <td className={cn(tdn, low && "bg-negative-soft text-negative")}>{fmtCpm(f.cpm)}</td>
                <td className={tdn} title={f.targetSites.length ? `Уже платят: ${f.targetSites.join(", ")}` : undefined}>{f.target == null ? <span className="text-faint">аукцион</span> : <b className="font-medium">{fmtCpm(f.target)}</b>}</td>
                <td className={cn(tdn, f.gain > 0 && "text-positive")}>{f.gain > 0 ? signed(f.gain) : DASH}</td>
              </tr>
            );
          })}</tbody>
        </table></TableScroll>
      </Section>

      <Section title="Карта: сайт × формат" sub="Цена за 1000 показов за последние три дня">
        <div className="mb-2 flex flex-wrap gap-4 text-xs text-muted">
          <span className="flex items-center gap-1.5"><i className="size-3 rounded-sm bg-negative-soft" />цена ниже, чем должна быть</span>
          <span className="flex items-center gap-1.5"><i className="size-3 rounded-sm bg-warning-soft" />место не грузится или пустое</span>
        </div>
        <TableScroll><table className="tbl w-full text-[13px]" data-testid="analysis-map">
          <thead><tr className="border-b border-border"><th className={th}>Сайт</th>{formats.map((f) => <th key={f} className={thn}>{FORMAT_LABEL[f] ?? f}</th>)}</tr></thead>
          <tbody>{sites.map((s) => (
            <tr key={s.id} className="border-b border-border/60 last:border-0">
              <td className={cn(td, "font-mono text-xs")}>{s.domain}</td>
              {formats.map((f) => {
                const c = a.cells.find((x) => x.siteId === s.id && x.format === f), price = of(s.id, f, ["price"]), place = of(s.id, f, ["place", "zone"]);
                const t = c && price?.unit === "cpm" ? targetOf(c, a.targets)?.price ?? null : null;
                return <td key={f} title={(price ?? place) ? `${(price ?? place)!.title}. ${(price ?? place)!.action}` : undefined} className={cn(tdn, price ? "bg-negative-soft text-negative" : place && "bg-warning-soft text-warning")}>{c?.cpm == null ? <span className="text-faint">{DASH}</span> : <>{fmtCpm(c.cpm)}{t != null && <> → {fmtCpm(t)}</>}</>}</td>;
              })}
            </tr>
          ))}</tbody>
        </table></TableScroll>
      </Section>

      <Section title="Ставки: что держать" sub="Доход — сколько приносят 1000 купленных визитов уровня. Ставка выше дохода — покупаем в минус. За раз снижаем не больше чем на 15% и ждём три дня" actions={importBids}>
        {withBids.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted" data-testid="no-bids">{a.noBids ? "Ставок из кабинета пока нет. Загрузи таблицу «сайт, HQ, MQ, LQ», и здесь появится, какую ставку держать на каждом сайте" : "Для расчёта не хватает визитов: загрузи расход за последние дни в Настройки → Расход"}</p>
        ) : (
          <TableScroll><table className="tbl w-full text-[13px]" data-testid="analysis-bids">
            <thead>
              <tr><th />{LEVELS.map((l) => <th key={l.id} colSpan={3} className="pt-1 pl-6 text-center text-xs font-medium">{l.label}</th>)}<th /></tr>
              <tr className="border-b border-border"><th className={th}>Сайт</th>{LEVELS.map((l) => [<th key={`${l.id}v`} className={cn(thn, "pl-6")}>Доход</th>, <th key={`${l.id}b`} className={thn}>Ставка</th>, <th key={`${l.id}n`} className={thn}>Поставить</th>])}<th className={thn}>Даст в день</th></tr>
            </thead>
            <tbody>{withBids.map((s) => (
              <tr key={s.id} className="border-b border-border/60 last:border-0" data-bids={s.domain}>
                <td className={cn(td, "font-mono text-xs")}>{s.domain}</td>
                {LEVELS.map((l) => { const b = s.bids.find((x) => x.level === l.id);
                  return b ? [<td key={`${l.id}v`} className={cn(tdn, "pl-6 text-muted")} title={`${fmtCompact(b.visits)} визитов в день`}>{fmtMoney(b.value)}</td>, <td key={`${l.id}b`} className={cn(tdn, b.bid > b.value && "text-negative")}>{fmtMoney(b.bid)}</td>,
                    <td key={`${l.id}n`} className={tdn} title={b.why}><b className="font-medium">{fmtMoney(b.next)}</b> <span className={cn("text-[11px]", MOVE[b.move].cls)}>{MOVE[b.move].label}</span></td>] : [<td key={`${l.id}x`} colSpan={3} className={cn(tdn, "text-faint")}>{DASH}</td>]; })}
                <td className={cn(tdn, "text-positive")}>{signed(s.bids.filter((b) => b.move === "lower").reduce((x, b) => x + b.effect, 0))}</td>
              </tr>
            ))}</tbody>
          </table></TableScroll>
        )}
      </Section>

      {places.length > 0 && (
        <Section title="Места на сайтах" sub="Готовое задание разработчику и для AdSpyglass: какие зоны проверить и сколько должно быть">
          <TableScroll><table className="tbl w-full text-[13px]" data-testid="analysis-places">
            <thead><tr className="border-b border-border"><th className={th}>Сайт</th><th className={th}>Формат</th><th className={th}>Зоны</th><th className={th}>Что не так</th><th className={thn}>Сейчас</th><th className={thn}>Должно быть</th><th className={thn}>Даст в день</th></tr></thead>
            <tbody>{places.map((f) => (
              <tr key={f.key} className="border-b border-border/60 last:border-0">
                <td className={cn(td, "font-mono text-xs")}>{f.domain}</td><td className={td}>{FORMAT_LABEL[f.format!] ?? f.format}</td><td className="py-2 pr-4 font-mono text-xs whitespace-normal">{f.zones.join(", ")}</td>
                <td className={td}>{f.kind === "place" ? "почти не загружается" : f.title.split(": ")[1]}</td>
                <td className={tdn}>{f.unit === "loads" ? `${fmtCompact(f.now)} загрузок` : `${fmtCpm(f.now)} за 1000`}</td><td className={tdn}>{f.unit === "loads" ? `${fmtCompact(f.target)} загрузок` : `${fmtCpm(f.target)} за 1000`}</td><td className={cn(tdn, "text-positive")}>{signed(f.gain)}</td>
              </tr>
            ))}</tbody>
          </table></TableScroll>
        </Section>
      )}
    </>
  );
}
