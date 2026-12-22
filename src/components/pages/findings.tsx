// Findings of «Анализ» (ADR 0033) as a list: the page itself, the overview block and the site page.
import Link from "next/link";
import { KIND_LABEL, type Finding, type FindingKind } from "@/server/domain/analysis";
import { cn } from "@/lib/cn";
import { fmtMoney } from "@/lib/format";
import { FORMAT_LABEL } from "@/lib/labels";
import { TaskFromFinding } from "./task-from-finding";

export const KIND_TONE: Record<FindingKind, string> = {
  price: "bg-negative-soft text-negative", bid: "bg-negative-soft text-negative", place: "bg-warning-soft text-warning", zone: "bg-warning-soft text-warning",
};
export const signed = (v: number) => (Math.abs(v) < 0.005 ? fmtMoney(0) : `${v > 0 ? "+" : ""}${fmtMoney(v)}`);
/** The card a finding becomes on the board; the same title tells whether it is there already. */
export const taskTitle = (f: Finding) => `${f.domain}: ${f.title.charAt(0).toLowerCase()}${f.title.slice(1)}`;

export function FindingList({ items, inTasks, showSite = true }: { items: Finding[]; inTasks: Set<string>; showSite?: boolean }) {
  return (
    <ul className="-mx-5 divide-y divide-border/60" data-testid="findings">{items.map((f) => (
      <li key={f.key} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-start sm:gap-4" data-kind={f.kind} data-finding={f.key}>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            {showSite && <Link href={`/sites/${f.domain}`} className="font-mono text-xs hover:text-accent">{f.domain}</Link>}
            <span className="text-sm font-medium">{f.title}</span>
            <span className={cn("rounded px-1.5 py-0.5 text-[11px]", KIND_TONE[f.kind])}>{KIND_LABEL[f.kind]}{f.format ? ` · ${FORMAT_LABEL[f.format] ?? f.format}` : ""}</span>
          </div>
          <p className="mt-1 text-sm">{f.action}</p>
          <p className="mt-0.5 text-xs text-muted">{f.why}{f.zones.length > 0 && <>. Зоны: <span className="font-mono">{f.zones.join(", ")}</span></>}</p>
        </div>
        <div className="flex items-center justify-between gap-3 sm:flex-col sm:items-end sm:gap-1.5">
          <span className="num text-sm whitespace-nowrap"><b className="font-medium text-positive">{signed(f.gain)}</b><span className="ml-1 text-[11px] text-faint">в день</span></span>
          {inTasks.has(taskTitle(f)) ? <Link href="/tasks" className="text-xs text-accent hover:underline">в задачах</Link>
            : <TaskFromFinding title={taskTitle(f)} description={`${f.action}. ${f.why}${f.zones.length ? `. Зоны: ${f.zones.join(", ")}` : ""}`} siteId={f.siteId} format={f.format} impact={f.kind === "bid" ? "COST" : "REVENUE"} impactMonth={(f.gain * 30).toFixed(2)} />}
        </div>
      </li>
    ))}</ul>
  );
}
