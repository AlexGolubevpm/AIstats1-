import { redirect } from "next/navigation";

/** «Рекомендации» became «Анализ» (ADR 0033); old links keep working. */
export default function Recommendations() {
  redirect("/analysis");
}
