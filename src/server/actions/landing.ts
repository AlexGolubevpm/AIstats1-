"use server";
// The landing's back office (ADR 0025): what it shows (Настройки → Лендинг) and the requests it brings (/leads).
import { revalidatePath } from "next/cache";
import { db } from "@/server/db";
import { dropLandingCache } from "@/server/queries/landing";
import { PUBLIC_FORMATS } from "@/server/domain/landing";
import { saveLandingSettings, updateLead } from "@/server/services/landing";
import { requireSession } from "@/server/session";
import { guarded, opt, str, type ActionResult } from "./result";

/** One form: contacts, and for every bundle and site whether it is shown (a checkbox per row) and a bundle's public name. */
export async function saveLandingAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    const [bundles, sites] = await Promise.all([db.bundle.findMany({ select: { slug: true } }), db.site.findMany({ where: { status: { not: "ARCHIVED" } }, select: { domain: true } })]);
    await saveLandingSettings(db, {
      email: str(f, "email"), telegram: str(f, "telegram"),
      hiddenBundles: bundles.filter((b) => f.get(`bundle:${b.slug}`) !== "1").map((b) => b.slug),
      bundleTitles: Object.fromEntries(bundles.map((b) => [b.slug, str(f, `title:${b.slug}`)])),
      hiddenSites: sites.filter((s) => f.get(`site:${s.domain}`) !== "1").map((s) => s.domain),
      showCpm: f.get("showCpm") === "1",
      siteTitles: Object.fromEntries(sites.map((s) => [s.domain, str(f, `name:${s.domain}`)])),
      rates: Object.fromEntries(PUBLIC_FORMATS.map((p) => [p.key, str(f, `rate:${p.key}`).replace(",", ".")])),
    });
    dropLandingCache();
    revalidatePath("/settings/landing"); revalidatePath("/");
    return { ok: true, message: "Лендинг обновлён" };
  });
}

export async function updateLeadAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  await requireSession();
  return guarded(async () => {
    const done = str(f, "done") === "1";
    await updateLead(db, str(f, "id"), { done, note: opt(f, "note") });
    revalidatePath("/leads");
    return { ok: true, message: done ? "Заявка обработана" : "Заявка снова в новых" };
  });
}
