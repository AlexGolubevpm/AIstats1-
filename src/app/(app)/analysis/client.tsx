"use client";
import { useState } from "react";
import { ActionForm, FormField } from "@/components/forms/action-form";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import { importBidsAction } from "@/server/actions/buying";

/** «Загрузить ставки»: the cabinet's bids for all sites as one table — a file or pasted rows. */
export function ImportBids({ sources, defaultSource, today, primary }: { sources: { slug: string; title: string }[]; defaultSource: string; today: string; primary?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant={primary ? "primary" : "secondary"} onClick={() => setOpen(true)}>Загрузить ставки</Button>
      <Sheet open={open} onOpenChange={setOpen} title="Ставки из кабинета" description="Одна таблица на все сайты. HQ — тир 1, MQ — тир 2, LQ — тиры 3–5. Загружай новую таблицу каждый раз, когда меняешь ставки: с датой, с которой они стоят.">
        <ActionForm action={importBidsAction} submit="Сохранить ставки" onDone={() => setOpen(false)} cancel={() => setOpen(false)}>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField name="sourceSlug" label="Источник"><Select name="sourceSlug" defaultValue={defaultSource}>{sources.map((s) => <option key={s.slug} value={s.slug}>{s.title}</option>)}</Select></FormField>
            <FormField name="validFrom" label="Действуют с"><Input name="validFrom" type="date" defaultValue={today} required /></FormField>
          </div>
          <FormField name="file" label="Файл CSV"><Input name="file" type="file" accept=".csv,.txt,text/csv,text/plain" /></FormField>
          <FormField name="text" label="или вставить строки" hint="Визиты по уровням необязательны, но с ними доход визита считается точнее">
            <Textarea name="text" rows={7} className="font-mono text-xs" placeholder={"domain;hq;mq;lq;hq_visits;mq_visits;lq_visits\nexample.com;0.80;0.80;0.50;7300;5000;211000"} />
          </FormField>
        </ActionForm>
      </Sheet>
    </>
  );
}
