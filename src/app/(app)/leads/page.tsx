// Advertiser requests from the landing (ADR 0025): new and handled. Each came with an alert in Telegram and Slack.
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { cn } from "@/lib/cn";
import { db } from "@/server/db";
import { PUBLIC_FORMATS } from "@/server/domain/landing";
import { leadNo, listLeads } from "@/server/services/landing";
import { LeadActions } from "./client";

const TABS = [["NEW", "Новые"], ["DONE", "Обработанные"]] as const;

export default async function Leads({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const status = (await searchParams).status === "DONE" ? "DONE" : "NEW";
  const [rows, counts, bundles] = await Promise.all([listLeads(db, status), db.lead.groupBy({ by: ["status"], _count: { _all: true } }), db.bundle.findMany({ select: { slug: true, title: true } })]);
  const count = (s: string) => counts.find((c) => c.status === s)?._count._all ?? 0;
  const niche = new Map(bundles.map((b) => [b.slug, b.title])), format = new Map(PUBLIC_FORMATS.map((f) => [f.key as string, f.title]));
  return (
    <>
      <PageHeader title="Заявки" sub="Заявки рекламодателей с лендинга xhubtraffic.com. О новой заявке приходит сообщение в Telegram и Slack; отвечать — на e-mail из заявки" />
      <div className="flex flex-wrap gap-2" data-testid="lead-tabs">
        {TABS.map(([t, label]) => (
          <Link key={t} href={`/leads?status=${t}`} className={cn("rounded-full border px-3 py-1 text-sm", t === status ? "border-accent bg-accent-soft text-accent" : "border-border text-muted hover:bg-surface-hover")}>
            {label} <span className="num ml-1">{count(t)}</span>
          </Link>
        ))}
        <span className="ml-auto self-center text-xs text-muted">Что показывает лендинг — <Link href="/settings/landing" className="text-accent hover:underline">Настройки → Лендинг</Link></span>
      </div>
      {rows.length === 0 ? <p className="card p-6 text-sm text-muted">Нет заявок</p> : (
        <ul className="flex flex-col gap-3" data-testid="lead-list">
          {rows.map((l) => (
            <li key={l.id} className="card grid gap-4 p-5 lg:grid-cols-[1fr_20rem]">
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="font-mono text-xs text-muted">{leadNo(l.number)}</span>
                  <span className="font-medium">{l.name}{l.company ? `, ${l.company}` : ""}</span>
                  <a href={`mailto:${l.email}`} className="text-sm text-accent hover:underline">{l.email}</a>
                  {l.contact && <span className="text-sm text-muted">{l.contact}</span>}
                  <span className="ml-auto text-xs text-muted">{l.createdAt.toISOString().slice(0, 16).replace("T", " ")} UTC</span>
                </div>
                <dl className="mt-3 grid gap-1 text-sm">
                  {l.niches.length > 0 && <div><dt className="inline text-muted">Ниши: </dt><dd className="inline">{l.niches.map((s) => niche.get(s) ?? s).join(", ")}</dd></div>}
                  {l.formats.length > 0 && <div><dt className="inline text-muted">Форматы: </dt><dd className="inline">{l.formats.map((k) => format.get(k) ?? k).join(", ")}</dd></div>}
                  {l.budget && <div><dt className="inline text-muted">Бюджет: </dt><dd className="inline">{l.budget}</dd></div>}
                </dl>
                {l.message && <p className="mt-3 whitespace-pre-wrap break-words text-sm">{l.message}</p>}
              </div>
              <LeadActions id={l.id} done={l.status === "DONE"} note={l.note} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
