"use client";
import { ActionForm } from "@/components/forms/action-form";
import { createTaskAction } from "@/server/actions/tasks";

/** «В задачу»: the finding as a card in the board's «Бэклог», with its site, format and monthly effect. */
export function TaskFromFinding(p: { title: string; description: string; siteId: string; format: string | null; impact: string; impactMonth: string }) {
  return (
    <ActionForm action={createTaskAction} submit="В задачу" className="inline [&>div]:pt-0" submitVariant="ghost" submitSize="sm">
      {Object.entries(p).map(([k, v]) => <input key={k} type="hidden" name={k} value={v ?? ""} />)}
    </ActionForm>
  );
}
