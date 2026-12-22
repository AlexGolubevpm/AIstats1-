// Hypotheses are the owner's own «if …, then …» with a baseline and a measured result (ADR 0013). The
// system no longer proposes any: what it finds is «Анализ» (domain/analysis.ts, ADR 0033). Proposals taken
// into work before that keep their place, their evidence line and their measurement.

export type HypScope = "site" | "geo" | "zone" | "network" | "deal" | "source" | "format" | "bundle" | "system";
/** What a hypothesis is measured by, over its object (site, bundle, zone, network, format, source, deal). */
export type Metric = "revenue" | "margin" | "rev_per_1k" | "rpm" | "view_rate" | "cost_per_1k" | "cost_share";
export const METRIC_LABEL: Record<Metric, string> = {
  revenue: "выручка за 14 дн.", margin: "маржа за 14 дн.", rev_per_1k: "rev / 1000 loads", rpm: "RPM на уника", view_rate: "view rate",
  cost_per_1k: "цена 1000 loads", cost_share: "доля расхода в выручке",
};
export const METRICS = Object.keys(METRIC_LABEL) as Metric[];

export const SCOPE_LABEL: Record<HypScope, string> = {
  bundle: "Бандлы", site: "Сайты", geo: "Гео", zone: "Зоны", network: "Сетки", format: "Форматы", deal: "Фикс-дилы", source: "Источники", system: "Система",
};
export const SOURCE_LABEL = { AUTO: "авто", ALERT: "алерт", MANUAL: "своя" } as const;
export const STATUS_LABEL = { PROPOSED: "предложена", TESTING: "тест", ACCEPTED: "в работе", DONE: "проверена", REJECTED: "отклонена", EXPIRED: "неактуальна" } as const;
/** Own hypotheses move freely between these (ADR 0013, 2026-10-27); system ones keep предложена → в работе → проверена. */
export const OWN_STATUSES = ["TESTING", "ACCEPTED", "DONE", "REJECTED"] as const;
export type OwnStatus = (typeof OWN_STATUSES)[number];
export const OWN_STATUS_LABEL: Record<OwnStatus, string> = { TESTING: "Тест", ACCEPTED: "В работе", DONE: "Готово", REJECTED: "Отклонена" };

const money = (v: number) => `$${v.toFixed(2)}`;
const cpm = (v: number) => `$${v.toFixed(4)}`;
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
// ---------- Evidence line for the card ----------
type Ev = Record<string, unknown>;
const ev = (e: Ev, k: string): number | null => (typeof e[k] === "number" && Number.isFinite(e[k] as number) ? (e[k] as number) : null);
const evs = (e: Ev, k: string): string | null => (typeof e[k] === "string" && (e[k] as string) ? (e[k] as string) : null);
const sitesWord = (k: number) => `${k} ${k % 10 === 1 && k % 100 !== 11 ? "сайт" : k % 10 >= 2 && k % 10 <= 4 && (k % 100 < 10 || k % 100 >= 20) ? "сайта" : "сайтов"}`;
const fmtMoneyOrDash = (v: number | null) => (v == null ? "—" : money(v));

/**
 * The numbers a hypothesis stands on, in one line for the card: «у вас $X · медиана $Y · лидер domain $Z · N сайтов».
 * Reads the stored `evidence` of the rule that made it; `null` when the rule keeps nothing worth a line (alerts carry it in the text).
 */
export function evidenceLine(ruleKey: string, evidence: unknown): string | null {
  if (!evidence || typeof evidence !== "object") return null;
  const e = evidence as Ev;
  const days = ev(e, "days");
  const over = days ? ` за ${days} дн.` : "";
  switch (ruleKey) {
    case "site_below_bundle": {
      const parts = [`у вас ${cpm(ev(e, "revPer1k") ?? 0)}`, `медиана бандла ${cpm(ev(e, "bundleMedian") ?? 0)}`];
      if (evs(e, "leader")) parts.push(`лидер ${evs(e, "leader")} ${cpm(ev(e, "leaderRevPer1k") ?? 0)}`);
      if (ev(e, "sites")) parts.push(sitesWord(ev(e, "sites")!));
      return parts.join(" · ") + over;
    }
    case "geo_below_network": {
      const tierBench = evs(e, "benchmark") === "tier";
      const parts = [`у вас ${cpm(ev(e, "revPer1k") ?? 0)}`, `${tierBench ? `медиана тира T${ev(e, "tier") ?? "?"}` : "медиана сети"} ${cpm(ev(e, "networkMedian") ?? 0)}`];
      if (ev(e, "sites")) parts.push(tierBench ? `${ev(e, "sites")} пар сайт × страна` : sitesWord(ev(e, "sites")!));
      return parts.join(" · ") + over;
    }
    case "format_missing":
      return `формат зарабатывает на ${ev(e, "peersEarning") ?? 0} из ${ev(e, "peers") ?? 0} сайтов бандла · медиана ${cpm(ev(e, "peerMedianPer1k") ?? 0)} за 1000 loads · у вас ${(ev(e, "pageLoads") ?? 0).toLocaleString("ru-RU")} loads${over}`;
    case "network_underused":
      return `${evs(e, "network") ?? "сетка"}: у пиров ${cpm(ev(e, "peerMedianPer1k") ?? 0)} · сайт в среднем ${cpm(ev(e, "siteRevPer1k") ?? 0)} · её доля у вас ${pct(ev(e, "volShare") ?? 0)}${over}`;
    case "network_below_floor":
      return `у вас ${cpm(ev(e, "revPer1k") ?? 0)} · флор ${cpm(ev(e, "floor") ?? 0)} · ${pct(ev(e, "volShare") ?? 0)} объёма${over}`;
    case "site_loss":
      return `выручка ${fmtMoneyOrDash(ev(e, "revenue"))} · расход ${fmtMoneyOrDash(ev(e, "cost"))}${ev(e, "romi") != null ? ` · ROMI ${ev(e, "romi")!.toFixed(1)}%` : ""}${over}`;
    case "margin_drop": {
      const drops = Array.isArray(e.drops) ? (e.drops as { kind: string; name: string; delta: number }[]).filter((d) => d && typeof d.delta === "number") : [];
      const head = `маржа ${fmtMoneyOrDash(ev(e, "margin"))} против ${fmtMoneyOrDash(ev(e, "prevMargin"))} неделей раньше`;
      return drops.length ? `${head} · просели: ${drops.slice(0, 3).map((d) => `${d.kind} ${d.name} ${money(d.delta)}`).join(", ")}` : head;
    }
    case "source_eats_revenue":
      return `расход ${fmtMoneyOrDash(ev(e, "cost"))} · выручка сайта ${fmtMoneyOrDash(ev(e, "siteRevenue"))} · ${pct(ev(e, "loadsShare") ?? 0)} трафика${over}`;
    case "source_above_revenue":
      return `цена ${cpm(ev(e, "costPer1k") ?? 0)} · выручка ${cpm(ev(e, "revPer1k") ?? 0)} за 1000 loads · ${(ev(e, "loads") ?? 0).toLocaleString("ru-RU")} loads${over}`;
    case "bundle_cost_share":
      return `доля расхода ${pct(ev(e, "costShare") ?? 0)} · по сети ${pct(ev(e, "networkShare") ?? 0)} · выручка ${fmtMoneyOrDash(ev(e, "revenue"))}${over}`;
    case "deal_below_rotation":
      return `дил ${cpm(ev(e, "dealPer1k") ?? 0)} · ротация ${cpm(ev(e, "rotationPer1k") ?? 0)} за 1000 loads · ${(ev(e, "dealLoads") ?? 0).toLocaleString("ru-RU")} loads${over}`;
    case "dead_zone":
      return `${pct(ev(e, "share") ?? 0)} выручки формата при ${pct(ev(e, "impShare") ?? 0)} показов · ${(ev(e, "imps") ?? 0).toLocaleString("ru-RU")} показов${over}`;
    case "invisible_zone":
      return ev(e, "viewRate") == null ? null : `view rate ${pct(ev(e, "viewRate")!)} · ${(ev(e, "imps") ?? 0).toLocaleString("ru-RU")} показов · ${fmtMoneyOrDash(ev(e, "revenue"))}${over}`;
    case "free_places":
      return `${ev(e, "free") ?? 0} из ${ev(e, "places") ?? 0} мест свободны · сайт №${ev(e, "rank") ?? "—"} по выручке${ev(e, "placeMedian") != null ? ` · занятое место в медиане ${money(ev(e, "placeMedian")!)}` : ""}${over}`;
    default:
      return null;
  }
}
