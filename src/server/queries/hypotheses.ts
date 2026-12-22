// Hypotheses: the stored list for the page and the block on a site page (docs/product/03-pages.md#hypotheses).
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/server/db";
import type { HypScope } from "@/server/domain/hypotheses";

/** Our own hypotheses, and the history of what the system proposed before «Анализ» and was taken into work (ADR 0033). */
export type HypothesisKind = "system" | "own";
export type HypothesisTab = "accepted" | "done" | "test" | "work" | "ready" | "rejected" | "mine";
export const TAB_LABEL: Record<HypothesisTab, string> = {
  accepted: "В работе", done: "Проверено",
  test: "Тест", work: "В работе", ready: "Готово", rejected: "Отклонённые", mine: "Все",
};
export const KIND_TABS: Record<HypothesisKind, HypothesisTab[]> = { system: ["accepted", "done"], own: ["test", "work", "ready", "rejected", "mine"] };
export const KIND_LABEL: Record<HypothesisKind, string> = { system: "Прошлые предложения системы", own: "Наши гипотезы" };
export const kindOf = (tab: HypothesisTab): HypothesisKind => (KIND_TABS.own.includes(tab) ? "own" : "system");

export interface HypothesisFilter {
  tab: HypothesisTab; scope?: HypScope | null; bundleSiteIds?: string[] | null; bundleId?: string | null; page?: number;
  /** One site's hypotheses (the site page block, `?site=`). */
  siteId?: string | null;
}
export const HYPOTHESES_PAGE = 50;

const SYSTEM: Prisma.HypothesisWhereInput = { source: { in: ["AUTO", "ALERT"] } };
const OWN: Prisma.HypothesisWhereInput = { source: "MANUAL" };
const TAB_WHERE: Record<HypothesisTab, Prisma.HypothesisWhereInput> = {
  accepted: { ...SYSTEM, status: "ACCEPTED" }, done: { ...SYSTEM, status: { in: ["DONE", "REJECTED"] } },
  test: { ...OWN, status: "TESTING" }, work: { ...OWN, status: "ACCEPTED" }, ready: { ...OWN, status: "DONE" }, rejected: { ...OWN, status: "REJECTED" }, mine: { ...OWN, status: { not: "EXPIRED" } },
};

/** One hypothesis for its page: the object, and every status change and edit from the audit log, newest first. */
export async function hypothesisDetail(id: string) {
  const h = await db.hypothesis.findUnique({ where: { id }, include: { site: { select: { id: true, domain: true } }, bundle: { select: { id: true, title: true, slug: true } } } });
  if (!h) return null;
  const [history, planItems] = await Promise.all([
    db.auditLog.findMany({ where: { entity: "Hypothesis", entityId: id }, orderBy: { at: "desc" }, take: 100 }),
    db.planItem.findMany({ where: { hypothesisId: id }, orderBy: { month: "asc" } }),
  ]);
  return { ...h, history, planItems };
}

/** The page list: by tab, scope, bundle (a bundle's hypotheses are its own plus those of its sites), one site or a list of sites. */
export async function hypothesesList(f: HypothesisFilter) {
  const where: Prisma.HypothesisWhereInput = {
    ...TAB_WHERE[f.tab], ...(f.scope ? { scope: f.scope } : {}),
    ...(f.bundleSiteIds ? { OR: [{ siteId: { in: f.bundleSiteIds } }, ...(f.bundleId ? [{ bundleId: f.bundleId }] : [])] } : {}),
    ...(f.siteId ? { siteId: f.siteId } : {}),
  };
  const page = Math.max(1, f.page ?? 1);
  const [rows, total] = await Promise.all([
    db.hypothesis.findMany({ where, include: { site: { select: { id: true, domain: true } }, bundle: { select: { id: true, title: true, slug: true } } },
      // Prisma sorts enums by definition order (INFO < WARNING < CRITICAL), so desc puts critical first.
      orderBy: [{ level: "desc" }, { impactMonth: { sort: "desc", nulls: "last" } }, { lastSeenAt: "desc" }], skip: (page - 1) * HYPOTHESES_PAGE, take: HYPOTHESES_PAGE }),
    db.hypothesis.count({ where }),
  ]);
  return Object.assign(rows, { total, page, pages: Math.max(1, Math.ceil(total / HYPOTHESES_PAGE)) });
}

export async function hypothesisCounts(f: Omit<HypothesisFilter, "tab" | "scope">) {
  const bundle: Prisma.HypothesisWhereInput = {
    ...(f.bundleSiteIds ? { OR: [{ siteId: { in: f.bundleSiteIds } }, ...(f.bundleId ? [{ bundleId: f.bundleId }] : [])] } : {}),
    ...(f.siteId ? { siteId: f.siteId } : {}),
  };
  const [tabs, scopes] = await Promise.all([
    Promise.all((Object.keys(TAB_WHERE) as HypothesisTab[]).map(async (t) => [t, await db.hypothesis.count({ where: { ...TAB_WHERE[t], ...bundle } })] as const)),
    db.hypothesis.groupBy({ by: ["scope", "status", "source"], _count: { _all: true }, where: bundle }),
  ]);
  return { tabs: Object.fromEntries(tabs) as Record<HypothesisTab, number>, scopes };
}

/** Our hypotheses on test and in work about one site, and system ones still in work: the site page block, by effect. */
export function siteHypotheses(siteId: string, limit = 6) {
  return db.hypothesis.findMany({ where: { siteId, status: { in: ["TESTING", "ACCEPTED"] } },
    orderBy: [{ level: "desc" }, { impactMonth: { sort: "desc", nulls: "last" } }], take: limit });
}
