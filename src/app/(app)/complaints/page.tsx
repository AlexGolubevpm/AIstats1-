// DMCA notices (ADR 0024): new, in progress, closed. Overdue — open longer than DMCA_SLA_H — is marked.
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { Section } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { db } from "@/server/db";
import { DMCA_RESOLUTION_LABEL, DMCA_SLA_H, DMCA_STATUS_LABEL, dmcaCounts, dmcaNo, listComplaints } from "@/server/services/dmca";
import type { DmcaStatus } from "@/generated/prisma/client";

const TABS: DmcaStatus[] = ["NEW", "IN_PROGRESS", "CLOSED"];
const age = (d: Date, now: number) => { const h = Math.floor((now - d.getTime()) / 3_600_000); return h < 48 ? `${h} ч` : `${Math.floor(h / 24)} дн`; };

export default async function Complaints({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const sp = await searchParams;
  const status = (TABS.includes(sp.status as DmcaStatus) ? sp.status : "NEW") as DmcaStatus;
  const [counts, rows] = await Promise.all([dmcaCounts(db), listComplaints(db, status)]);
  const now = Date.now();
  return (
    <>
      <PageHeader title="DMCA" sub={`Жалобы правообладателей с xhubtraffic.com/dmca. Отвечать в течение ${DMCA_SLA_H} ч; о новой жалобе приходит сообщение в Telegram и Slack`} />
      <div className="flex flex-wrap gap-2" data-testid="dmca-tabs">
        {TABS.map((t) => (
          <Link key={t} href={`/complaints?status=${t}`} className={cn("rounded-full border px-3 py-1 text-sm", t === status ? "border-accent bg-accent-soft text-accent" : "border-border text-muted hover:bg-surface-hover")}>
            {DMCA_STATUS_LABEL[t]} <span className="num ml-1">{counts[t]}</span>
          </Link>
        ))}
        <span className="ml-auto self-center text-xs text-muted">Форма для сайтов: <a href="/dmca" target="_blank" className="font-mono text-accent hover:underline">xhubtraffic.com/dmca</a></span>
      </div>
      <Section title={DMCA_STATUS_LABEL[status]}>
        {rows.length === 0 ? <p className="text-sm text-muted">Нет жалоб</p> : (
          <div className="-mx-5 overflow-x-auto">
            <table className="w-full text-sm" data-testid="dmca-list">
              <thead><tr className="border-b border-border text-left text-xs text-muted">
                <th className="py-2 pl-5 font-medium">№</th><th className="font-medium">Сайт</th><th className="font-medium">URL</th><th className="font-medium">От кого</th>
                <th className="font-medium">{status === "CLOSED" ? "Итог" : "Ждёт"}</th><th className="pr-5 font-medium">{status === "IN_PROGRESS" ? "Кто" : "Пришла"}</th></tr></thead>
              <tbody>{rows.map((c) => {
                const overdue = status !== "CLOSED" && now - c.createdAt.getTime() >= DMCA_SLA_H * 3_600_000;
                return (
                  <tr key={c.id} className={cn("border-b border-border/60", overdue && "bg-negative-soft/40")} data-overdue={overdue || undefined}>
                    <td className="py-2 pl-5"><Link href={`/complaints/${c.id}`} className="font-mono text-accent hover:underline">{dmcaNo(c.number)}</Link></td>
                    <td className="font-mono text-xs">{c.domain}</td>
                    <td className="num">{c.urls.length}{c.files ? <span className="ml-2 text-xs text-muted">📎 {c.files}</span> : null}</td>
                    <td className="max-w-64 truncate">{c.name}{c.company ? `, ${c.company}` : ""} <span className="text-xs text-muted">{c.email}</span></td>
                    <td className={overdue ? "font-medium text-negative" : ""}>{status === "CLOSED" ? (c.resolution ? DMCA_RESOLUTION_LABEL[c.resolution] : "—") : `${age(c.createdAt, now)}${overdue ? " · просрочено" : ""}`}</td>
                    <td className="pr-5 text-xs text-muted">{status === "IN_PROGRESS" ? c.assignee ?? "—" : c.createdAt.toISOString().slice(0, 16).replace("T", " ")}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        )}
      </Section>
    </>
  );
}
