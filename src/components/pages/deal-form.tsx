"use client";
// New deal / edit terms. "За 1000 загрузок" is the default: the only model where we own the denominator.
import { useEffect, useState } from "react";
import { ActionForm, FormField } from "@/components/forms/action-form";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Sheet } from "@/components/ui/sheet";
import { fmtMoney } from "@/lib/format";
import { saveDealAction } from "@/server/actions/deals";
import { termAccrual, type BillingPeriod, type PaymentBasis } from "@/server/domain/deals";

export interface DealFormSite { id: string; domain: string; zones: { id: string; name: string }[] }
export interface DealFormValues {
  id?: string; title?: string; advertiser?: string; paymentBasis?: string; price?: string; siteIds?: string[]; zoneBySite?: Record<string, string | null>;
  geoScope?: string; geoTiers?: number[]; geoExclude?: boolean; startsAt?: string; endsAt?: string | null; billingPeriod?: string; paymentTermsDays?: number;
  counterSource?: string; billedVia?: string; notes?: string | null; hasPeriods?: boolean;
  /** Zones (ad places) the deal occupies on every one of its sites. */
  placeSlugs?: string[];
}
const BASIS = [["PER_1000_LOADS", "За 1000 загрузок"], ["CPM_ADVERTISER", "CPM по счётчику рекламодателя"], ["CPM_OWN", "CPM по нашему счётчику"], ["FLAT_DAILY", "Флэт в сутки"], ["FLAT_PERIOD", "Флэт за период"]];

export function DealFormButton({ sites, advertisers, placements = [], values = {}, label, variant = "primary", autoOpen = false, copyOf }: {
  sites: DealFormSite[]; advertisers: string[]; placements?: { slug: string; title: string }[]; values?: DealFormValues; label: string; variant?: "primary" | "secondary";
  /** Opens the form at once (a link from the Formats grid with a place pre-selected). */
  autoOpen?: boolean;
  /** «Копировать на новый срок»: a new deal with the source's terms; the source may end the day before the copy starts. */
  copyOf?: { id: string; title: string; startsAt: string; endsAt: string | null };
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (autoOpen) setOpen(true); }, [autoOpen]);
  const [picked, setPicked] = useState<Set<string>>(new Set(values.siteIds ?? []));
  const [zones, setZones] = useState<Set<string>>(new Set(values.placeSlugs ?? []));
  const toggleSite = (id: string, on: boolean) => { const s = new Set(picked); on ? s.add(id) : s.delete(id); setPicked(s); };
  const toggleZone = (slug: string, on: boolean) => { const z = new Set(zones); on ? z.add(slug) : z.delete(slug); setZones(z); };
  const [q, setQ] = useState("");
  const [basis, setBasis] = useState(values.paymentBasis ?? "PER_1000_LOADS");
  const [price, setPrice] = useState(values.price ?? "");
  const [endsAt, setEndsAt] = useState(values.endsAt ?? "");
  const [billing, setBilling] = useState(values.billingPeriod ?? "MONTH");
  const edit = Boolean(values.id);
  const [startsAt, setStartsAt] = useState(values.startsAt ?? new Date().toISOString().slice(0, 10));
  const dayBefore = (s: string) => (/^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(Date.parse(`${s}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10) : "");
  const overlaps = copyOf ? !copyOf.endsAt || copyOf.endsAt >= startsAt : false;
  // What the terms on the screen add up to: a month's price on a week-long deal, or a total typed as a daily price, is seen before saving.
  const accrual = termAccrual(basis as PaymentBasis, price.trim().replace(",", "."), billing as BillingPeriod, startsAt, endsAt || null);
  const partial = accrual != null && basis === "FLAT_PERIOD" && billing === "MONTH" && accrual.total.lt(price.trim().replace(",", "."));
  const ru = (s: string) => (s ? `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}` : "");
  return (
    <>
      <Button size="sm" variant={variant} onClick={() => setOpen(true)}>{label}</Button>
      <Sheet open={open} onOpenChange={setOpen} title={edit ? "Условия дила" : copyOf ? "Копия дила на новый срок" : "Новый дил"} width="max-w-2xl"
        description={copyOf ? `Те же условия, что у «${copyOf.title}» — поменяйте срок и что нужно. Исходный остаётся со своим сроком, начислениями и оплатами.` : "Сделки вне аукциона AdSpyglass: прямой код рекламодателя, спонсорский баннер, флэт за место."}>
        <ActionForm action={saveDealAction} submit={edit ? "Сохранить условия" : copyOf ? "Создать копию" : "Создать дил"} onDone={() => setOpen(false)} cancel={() => setOpen(false)}>
          {edit && <input type="hidden" name="id" value={values.id} />}
          {copyOf && <input type="hidden" name="copyOf" value={copyOf.id} />}
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField name="advertiser" label="Рекламодатель">
              <Input name="advertiser" list="advertisers" defaultValue={values.advertiser} required autoComplete="off" />
            </FormField>
            <datalist id="advertisers">{advertisers.map((a) => <option key={a} value={a} />)}</datalist>
            <FormField name="title" label="Название"><Input name="title" defaultValue={values.title} required placeholder="Спонсорский баннер в шапке" /></FormField>
            <FormField name="billedVia" label="Как платит" hint="Через AdSpyglass — выручка уже в own_deals, не задваиваем">
              <Select name="billedVia" defaultValue={values.billedVia ?? "DIRECT"}><option value="DIRECT">Напрямую нам</option><option value="VIA_ASG">Через AdSpyglass</option></Select>
            </FormField>
            <FormField name="paymentBasis" label="Модель оплаты">
              <Select name="paymentBasis" value={basis} onChange={(e) => setBasis(e.target.value)}>{BASIS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
            </FormField>
            <FormField name="price" label={basis.startsWith("FLAT") ? "Цена, $ (2 знака)" : "Цена за 1000, $ (до 5 знаков)"}>
              <Input name="price" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} required className="num" />
            </FormField>
          </div>

          <div className="grid gap-4 sm:grid-cols-[3fr_2fr]">
            <FormField name="siteIds" label={`Сайты · выбрано ${picked.size}`}>
              <div className="rounded-lg border border-border">
                <Input placeholder="Поиск по домену" value={q} onChange={(e) => setQ(e.target.value)} className="rounded-b-none border-0 border-b" />
                <div className="max-h-72 overflow-y-auto p-1">
                  {sites.filter((s) => s.domain.includes(q.toLowerCase()) || picked.has(s.id)).map((s) => (
                    <div key={s.id} className="flex items-center gap-2 rounded px-2 py-1 hover:bg-surface-hover">
                      <input type="checkbox" name="siteIds" value={s.id} id={`site-${s.id}`} checked={picked.has(s.id)} onChange={(e) => toggleSite(s.id, e.target.checked)} />
                      <label htmlFor={`site-${s.id}`} className="flex-1 font-mono text-xs">{s.domain}</label>
                    </div>
                  ))}
                </div>
              </div>
            </FormField>
            <FormField name="placeSlugs" label={`Зоны · выбрано ${zones.size}`}
              hint="Какие зоны занимает дил на каждом из выбранных сайтов. Список — зоны AdSpyglass всех сайтов и места, добавленные во вкладке «Форматы»; там же они закрасятся. Без зон — дил считается, место не занимает">
              <div className="rounded-lg border border-border">
                <div className="max-h-72 overflow-y-auto p-1">
                  {placements.map((p) => (
                    <div key={p.slug} className="flex items-center gap-2 rounded px-2 py-1 hover:bg-surface-hover">
                      <input type="checkbox" name="placeSlugs" value={p.slug} id={`place-${p.slug}`} checked={zones.has(p.slug)} onChange={(e) => toggleZone(p.slug, e.target.checked)} />
                      <label htmlFor={`place-${p.slug}`} className="flex-1 text-xs">{p.title}</label>
                    </div>
                  ))}
                  {!placements.length && <p className="px-2 py-1 text-xs text-muted">Зон пока нет — добавьте во вкладке «Форматы»</p>}
                </div>
              </div>
            </FormField>
          </div>

          <div className="grid gap-4 sm:grid-cols-[auto_1fr_auto]">
            <FormField name="geoTiers" label="Тиры" hint="Тир — страны этого тира из Настройки → Гео и тиры; следит за правками тиров">
              <div className="flex h-9 items-center gap-3" data-testid="deal-tiers">{[1, 2, 3, 4, 5].map((t) => (
                <label key={t} className="flex items-center gap-1 text-sm"><input type="checkbox" name="geoTiers" value={t} defaultChecked={values.geoTiers?.includes(t)} /> T{t}</label>
              ))}</div>
            </FormField>
            <FormField name="geoScope" label="Страны" hint="Коды ISO через запятую в дополнение к тирам; пусто и без тиров — все страны">
              <Input name="geoScope" defaultValue={values.geoScope} placeholder="JP, KR" className="font-mono" />
            </FormField>
            <label className="flex items-center gap-2 self-center pt-4 text-sm"><input type="checkbox" name="geoExclude" value="1" defaultChecked={values.geoExclude} /> все, кроме</label>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField name="startsAt" label="Начало"><Input type="date" name="startsAt" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} required /></FormField>
            <FormField name="endsAt" label="Конец" hint="Пусто — бессрочно"><Input type="date" name="endsAt" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} /></FormField>
            <FormField name="billingPeriod" label="Период счёта">
              <Select name="billingPeriod" value={billing} onChange={(e) => setBilling(e.target.value)}><option value="MONTH">Месяц</option><option value="WEEK">Неделя</option><option value="TERM">Весь срок</option></Select>
            </FormField>
            <FormField name="paymentTermsDays" label="Срок оплаты, дней"><Input name="paymentTermsDays" inputMode="numeric" defaultValue={values.paymentTermsDays ?? 30} className="num" /></FormField>
            <FormField name="counterSource" label="Наш счётчик">
              <Select name="counterSource" defaultValue={values.counterSource ?? "ASG_ZONE"}>
                <option value="ASG_ZONE">Зона AdSpyglass</option><option value="METRIKA">Просмотры Метрики</option><option value="MANUAL">Вручную</option>
              </Select>
            </FormField>
          </div>
          {accrual && (
            <p className={`rounded-lg px-3 py-2 text-sm ${partial || basis === "FLAT_DAILY" ? "bg-warning-soft" : "bg-surface-2"}`} data-testid="term-accrual">
              За {accrual.days} дн. сервис начислит {fmtMoney(accrual.total.toNumber())}.
              {basis === "FLAT_DAILY" && " Это цена за каждый день: если сумма — за весь срок, выберите «Флэт за период»."}
              {partial && " Цена стоит за полный месяц, а срок короче: если это сумма за весь срок, поставьте период счёта «Весь срок»."}
            </p>
          )}
          {copyOf && overlaps && (
            <label className="flex items-start gap-2 rounded-lg bg-warning-soft px-3 py-2 text-sm" data-testid="end-source">
              <input type="checkbox" name="endSource" value="1" defaultChecked className="mt-0.5" />
              <span>Закончить исходный дил {ru(dayBefore(startsAt))} — {copyOf.endsAt ? `сейчас он идёт до ${ru(copyOf.endsAt)}` : "сейчас он бессрочный"}, иначе оба дила начислят одно и то же место</span>
            </label>
          )}
          <FormField name="notes" label="Заметки, контакт"><Textarea name="notes" rows={2} defaultValue={values.notes ?? ""} /></FormField>
          {edit && values.hasPeriods && (
            <FormField name="reason" label="Причина изменения" hint="По дилу уже внесены периоды: изменение цены или модели попадёт в историю">
              <Input name="reason" />
            </FormField>
          )}
        </ActionForm>
      </Sheet>
    </>
  );
}
