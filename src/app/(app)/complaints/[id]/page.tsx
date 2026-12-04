// One DMCA notice: what was claimed, by whom, the files; take it in work, close it with a result, reopen; history.
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { Section } from "@/components/ui/card";
import { db } from "@/server/db";
import { DMCA_RESOLUTION_LABEL, DMCA_STATUS_LABEL, dmcaNo, getComplaint } from "@/server/services/dmca";
import { ComplaintActions } from "./actions";

const kb = (n: number) => (n < 1024 * 1024 ? `${Math.ceil(n / 1024)} КБ` : `${(n / 1024 / 1024).toFixed(1)} МБ`);
const when = (d: Date | null) => (d ? d.toISOString().slice(0, 16).replace("T", " ") + " UTC" : "—");

export default async function Complaint({ params }: { params: Promise<{ id: string }> }) {
  const c = await getComplaint(db, (await params).id);
  if (!c) notFound();
  const row = (k: string, v: React.ReactNode) => <div className="grid grid-cols-[10rem_1fr] gap-3 py-1"><dt className="text-muted">{k}</dt><dd className="min-w-0 break-words">{v}</dd></div>;
  return (
    <>
      <PageHeader title={`${dmcaNo(c.number)} · ${c.domain}`} crumbs={[{ href: "/complaints", label: "DMCA" }]}
        sub={`${DMCA_STATUS_LABEL[c.status]}${c.resolution ? ` · ${DMCA_RESOLUTION_LABEL[c.resolution]}` : ""} · пришла ${when(c.createdAt)}`} />
      <div className="grid gap-4 lg:grid-cols-[1fr_22rem]">
        <div className="flex flex-col gap-4">
          <Section title={`URL (${c.urls.length})`}>
            <ol className="list-decimal space-y-1 pl-5 font-mono text-xs" data-testid="dmca-urls">
              {c.urls.map((u) => <li key={u} className="break-all"><a href={u} target="_blank" rel="noopener noreferrer nofollow" className="text-accent hover:underline">{u}</a></li>)}
            </ol>
          </Section>
          <Section title="Жалоба">
            <p className="whitespace-pre-wrap text-sm" data-testid="dmca-description">{c.description}</p>
          </Section>
          {c.files.length > 0 && (
            <Section title="Файлы">
              <ul className="space-y-1 text-sm" data-testid="dmca-file-list">
                {c.files.map((f) => <li key={f.id}><a href={`/api/complaints/files/${f.id}`} className="text-accent hover:underline">{f.name}</a> <span className="text-xs text-muted">{kb(f.size)}</span></li>)}
              </ul>
            </Section>
          )}
          <Section title="Правообладатель">
            <dl className="text-sm">
              {row("Имя", c.name)}{row("Компания", c.company ?? "—")}{row("E-mail", <a href={`mailto:${c.email}`} className="text-accent hover:underline">{c.email}</a>)}
              {row("Телефон", c.phone ?? "—")}{row("Подпись", c.signature)}{row("Заявления", c.statements ? "добросовестность и точность подтверждены" : "нет")}
              {row("Откуда открыли", c.referrer ?? "—")}
            </dl>
          </Section>
        </div>
        <div className="flex flex-col gap-4">
          <Section title="Работа">
            <ComplaintActions id={c.id} status={c.status} assignee={c.assignee} note={c.note} />
            <dl className="mt-3 text-xs text-muted">
              {row("Взята", when(c.takenAt))}{row("Закрыта", when(c.closedAt))}
            </dl>
          </Section>
          <Section title="История">
            <ul className="space-y-1 text-xs" data-testid="dmca-history">
              {c.history.map((h) => <li key={h.id}><span className="text-muted">{when(h.at)}</span> · {h.field === "note" ? "заметка" : `${h.before ?? "—"} → ${h.after ?? "—"}`}{h.reason && h.field !== "note" ? ` · ${h.reason}` : ""}</li>)}
            </ul>
          </Section>
        </div>
      </div>
    </>
  );
}
