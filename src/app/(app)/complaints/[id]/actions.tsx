"use client";
import { ActionForm, FormField } from "@/components/forms/action-form";
import { Input, Select, Textarea } from "@/components/ui/input";
import { updateComplaintAction } from "@/server/actions/dmca";

const RESOLUTIONS = [["REMOVED", "Контент удалён"], ["REJECTED", "Отклонена"], ["DUPLICATE", "Дубль"], ["OTHER", "Другое"]] as const;

/** The next step for the notice's status, with the note. */
export function ComplaintActions({ id, status, assignee, note }: { id: string; status: string; assignee: string | null; note: string | null }) {
  const hidden = (action: string) => <><input type="hidden" name="id" value={id} /><input type="hidden" name="action" value={action} /></>;
  return (
    <div className="flex flex-col gap-4" data-testid="dmca-actions">
      {status === "NEW" && (
        <ActionForm action={updateComplaintAction} submit="Взять в работу" submitSize="sm">
          {hidden("take")}
          <FormField name="assignee" label="Кто занимается"><Input name="assignee" defaultValue={assignee ?? ""} /></FormField>
        </ActionForm>
      )}
      {status !== "CLOSED" && (
        <ActionForm action={updateComplaintAction} submit="Закрыть" submitSize="sm" submitVariant="secondary">
          {hidden("close")}
          <FormField name="resolution" label="Итог">
            <Select name="resolution" defaultValue=""><option value="" disabled>выберите</option>{RESOLUTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
          </FormField>
          <FormField name="note" label="Что сделано"><Textarea name="note" rows={3} defaultValue={note ?? ""} /></FormField>
        </ActionForm>
      )}
      {status === "CLOSED" && (
        <ActionForm action={updateComplaintAction} submit="Открыть заново" submitSize="sm" submitVariant="secondary">{hidden("reopen")}</ActionForm>
      )}
      <ActionForm action={updateComplaintAction} submit="Сохранить заметку" submitSize="sm" submitVariant="ghost">
        {hidden("note")}
        <FormField name="note" label="Заметка"><Textarea name="note" rows={2} defaultValue={note ?? ""} /></FormField>
      </ActionForm>
    </div>
  );
}
