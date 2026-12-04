"use server";
// DMCA notices on /complaints (ADR 0024): take in work, close with a result, reopen, a note.
import { revalidatePath } from "next/cache";
import { db } from "@/server/db";
import { updateComplaint } from "@/server/services/dmca";
import { requireSession } from "@/server/session";
import { guarded, opt, str, type ActionResult } from "./result";

const MSG = { take: "Жалоба в работе", close: "Жалоба закрыта", reopen: "Жалоба снова в работе", note: "Заметка сохранена" } as const;

export async function updateComplaintAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    const action = str(f, "action") as keyof typeof MSG;
    if (!(action in MSG)) return { error: "Неизвестное действие" };
    const id = str(f, "id");
    await updateComplaint(db, id, { action, assignee: opt(f, "assignee"), resolution: opt(f, "resolution"), note: opt(f, "note") });
    revalidatePath("/complaints"); revalidatePath(`/complaints/${id}`);
    return { ok: true, message: MSG[action] };
  });
}
