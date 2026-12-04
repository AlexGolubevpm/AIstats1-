"use client";
import { ActionForm, FormField } from "@/components/forms/action-form";
import { Textarea } from "@/components/ui/input";
import { updateLeadAction } from "@/server/actions/landing";

export function LeadActions({ id, done, note }: { id: string; done: boolean; note: string | null }) {
  return (
    <ActionForm action={updateLeadAction} submit={done ? "Вернуть в новые" : "Обработана"} submitSize="sm" submitVariant={done ? "secondary" : "primary"} className="flex flex-col gap-2">
      <input type="hidden" name="id" value={id} /><input type="hidden" name="done" value={done ? "0" : "1"} />
      <FormField name="note" label="Заметка"><Textarea name="note" rows={2} defaultValue={note ?? ""} placeholder="что ответили, о чём договорились" /></FormField>
    </ActionForm>
  );
}
