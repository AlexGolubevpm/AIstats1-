"use client";
import Link from "next/link";
import { useState } from "react";
import { ActionForm, FormField } from "@/components/forms/action-form";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import { HORIZONS } from "@/lib/forecast";
import { copyOpexAction, deletePlanItemAction, resetPlanMonthAction, saveForecastPlanAction, savePlanItemAction, savePlanMonthAction } from "@/server/actions/forecast";
import { PLAN_ITEM_KINDS, PLAN_ITEM_LABEL, type ForecastPlan } from "@/server/services/forecast-plan";

const pctText = (v: number) => (v ? String(Math.round(v * 1000) / 10) : "");

/** «Сценарий»: horizon, how the months are built, growth of the revenue and of the traffic cost (marketing) per month, drafts in or out. */
export function ScenarioForm({ plan }: { plan: ForecastPlan }) {
  return (
    <div data-testid="forecast-scenario">
      <ActionForm action={saveForecastPlanAction} submit="Сохранить сценарий" submitSize="sm" className="flex flex-wrap items-end gap-3 [&>div:last-child]:pt-0">
        <FormField name="horizon" label="Горизонт">
          <Select name="horizon" defaultValue={String(plan.horizon)} className="w-32">{HORIZONS.map((h) => <option key={h} value={h}>{h} мес.</option>)}</Select>
        </FormField>
        <FormField name="mode" label="Как строить месяцы">
          <Select name="mode" defaultValue={plan.mode} className="w-56" data-testid="forecast-mode">
            <option value="carry">От текущего месяца (вся выручка)</option>
            <option value="rate">По ставке в день (ротация, дилы по договорам)</option>
          </Select>
        </FormField>
        <FormField name="revenueGrowth" label="Рост выручки, %/мес"><Input name="revenueGrowth" inputMode="decimal" defaultValue={pctText(plan.revenueGrowth)} placeholder="0" className="num w-28" /></FormField>
        <FormField name="costGrowth" label="Рост маркетинга, %/мес"><Input name="costGrowth" inputMode="decimal" defaultValue={pctText(plan.costGrowth)} placeholder="0" className="num w-28" /></FormField>
        <label className="flex h-9 items-center gap-2 text-sm"><input type="checkbox" name="includeDrafts" value="1" defaultChecked={plan.includeDrafts} /> учитывать черновики дилов</label>
      </ActionForm>
    </div>
  );
}

export interface PlanItemValues {
  id?: string; month: string; kind: string; title: string; amount: number | null; siteId: string | null; note: string | null;
  recurring?: boolean; untilMonth?: string | null; hypothesisId?: string | null;
}

/** Add or edit a planned line: a revenue gain, a new cost or a cost cut, in one month or every month from it; optionally the hypothesis behind it. */
export function PlanItemButton({ sites, values, defaultMonth, minMonth, label = "Добавить статью", variant }: {
  sites: { id: string; domain: string }[]; values?: PlanItemValues; defaultMonth: string; minMonth: string; label?: string; variant?: "primary" | "secondary" | "ghost";
}) {
  const [open, setOpen] = useState(false);
  const [recurring, setRecurring] = useState(values?.recurring ?? false);
  const editing = Boolean(values?.id);
  return (
    <>
      <Button size="sm" variant={variant ?? (editing ? "ghost" : "secondary")} onClick={() => setOpen(true)}>{label}</Button>
      <Sheet open={open} onOpenChange={setOpen} title={editing ? "Изменить статью" : "Плановая статья"}
        description="То, чего нет в темпе: рост выручки (новый сайт, гипотеза), новый расход, экономия расходов (срезать источник). С какого месяца и сколько в месяц; «каждый месяц» — повторять до конца плана или до месяца «по». Только план, в факты не пишется.">
        <ActionForm action={savePlanItemAction} submit="Сохранить" onDone={() => setOpen(false)} cancel={() => setOpen(false)}>
          {values?.id && <input type="hidden" name="id" value={values.id} />}
          {values?.hypothesisId && <input type="hidden" name="hypothesisId" value={values.hypothesisId} />}
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField name="month" label="С месяца"><Input type="month" name="month" min={minMonth} defaultValue={values?.month ?? defaultMonth} required /></FormField>
            <FormField name="kind" label="Что это">
              <Select name="kind" defaultValue={values?.kind ?? "REVENUE"}>{PLAN_ITEM_KINDS.map((k) => <option key={k} value={k}>{PLAN_ITEM_LABEL[k]}</option>)}</Select>
            </FormField>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex h-9 items-center gap-2 text-sm"><input type="checkbox" name="recurring" value="1" checked={recurring} onChange={(e) => setRecurring(e.target.checked)} /> каждый месяц</label>
            {recurring && <FormField name="untilMonth" label="По" hint="Пусто — до конца плана"><Input type="month" name="untilMonth" min={minMonth} defaultValue={values?.untilMonth ?? ""} /></FormField>}
          </div>
          <FormField name="title" label="Название"><Input name="title" defaultValue={values?.title} placeholder="Новый сайт в бандле JAV" required /></FormField>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField name="amount" label="Сумма в месяц, $"><Input name="amount" inputMode="decimal" defaultValue={values?.amount != null ? values.amount.toFixed(2) : ""} required className="num" /></FormField>
            <FormField name="siteId" label="Сайт" hint="Пусто — вся сеть">
              <Select name="siteId" defaultValue={values?.siteId ?? ""}><option value="">Вся сеть</option>{sites.map((s) => <option key={s.id} value={s.id}>{s.domain}</option>)}</Select>
            </FormField>
          </div>
          <FormField name="note" label="Заметка"><Textarea name="note" rows={2} defaultValue={values?.note ?? ""} /></FormField>
        </ActionForm>
      </Sheet>
    </>
  );
}

export function DeletePlanItem({ id }: { id: string }) {
  return (
    <ActionForm action={deletePlanItemAction} submit="Удалить" className="inline" submitVariant="ghost" submitSize="sm">
      <input type="hidden" name="id" value={id} />
    </ActionForm>
  );
}

export interface MonthLine { key: string; label: string; sub?: string; defaultAmount: number; value: number | null; deal?: boolean; link?: { href: string; label: string } }

const usd = (v: number) => `$${v.toLocaleString("ru-RU", { maximumFractionDigits: 0 })}`;

/**
 * The month panel: each line shows what the month carries from the one before and takes the month's own figure.
 * Empty = «как прошлый месяц»; the months after carry whatever this month ends up with.
 */
export function PlanMonthForm({ month, prevLabel, lines }: { month: string; prevLabel: string; lines: MonthLine[] }) {
  const [vals, setVals] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((l) => [l.key, l.value == null ? "" : String(l.value)])));
  return (
    <div data-testid="plan-month-form">
      <ActionForm action={savePlanMonthAction} submit="Сохранить месяц">
        <input type="hidden" name="month" value={month} />
        <div className="-mx-1 divide-y divide-border/60">
          {lines.map((l) => (
            <div key={l.key} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 py-2" data-line={l.key}>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium">{l.label}</div>
                <div className="num text-xs text-muted">по умолчанию {usd(l.defaultAmount)} — {l.sub ?? `как ${prevLabel}`}{l.link && <> · <Link href={l.link.href} className="text-accent hover:underline">{l.link.label}</Link></>}</div>
              </div>
              <Input name={`line:${l.key}`} inputMode="decimal" className="num w-36" placeholder={usd(l.defaultAmount)} value={vals[l.key]}
                onChange={(e) => setVals({ ...vals, [l.key]: e.target.value })} aria-label={l.label} />
              {l.deal && <Button type="button" size="sm" variant="ghost" onClick={() => setVals({ ...vals, [l.key]: "0" })}>Не будет</Button>}
              {vals[l.key] !== "" && <Button type="button" size="sm" variant="ghost" onClick={() => setVals({ ...vals, [l.key]: "" })}>По умолчанию</Button>}
            </div>
          ))}
        </div>
      </ActionForm>
    </div>
  );
}

export function ResetMonth({ month }: { month: string }) {
  return (
    <ActionForm action={resetPlanMonthAction} submit="Сбросить месяц" className="inline" submitVariant="ghost" submitSize="sm">
      <input type="hidden" name="month" value={month} />
    </ActionForm>
  );
}

export function CopyOpex({ month, from }: { month: string; from: string }) {
  return (
    <ActionForm action={copyOpexAction} submit={`Скопировать из ${from}`} className="inline" submitVariant="secondary" submitSize="sm">
      <input type="hidden" name="month" value={month} />
    </ActionForm>
  );
}
