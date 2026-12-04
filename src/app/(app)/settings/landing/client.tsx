"use client";
import { ActionForm, FormField } from "@/components/forms/action-form";
import { Input } from "@/components/ui/input";
import { saveLandingAction } from "@/server/actions/landing";

export function LandingForm({ email, telegram, showCpm, rates, bundles, sites }: {
  email: string; telegram: string; showCpm: boolean; rates: { key: string; title: string; value: string }[];
  bundles: { slug: string; title: string; color: string; sites: number; shown: boolean; publicTitle: string }[];
  sites: { domain: string; paused: boolean; shown: boolean; name: string; publicName: string }[];
}) {
  return (
    <ActionForm action={saveLandingAction} submit="Сохранить" submitSize="sm" className="flex flex-col gap-6">
      <div className="grid gap-3 sm:grid-cols-2" data-testid="landing-contacts">
        <FormField name="email" label="E-mail для рекламодателей" hint="на всех экранах лендинга и на странице DMCA; пусто — не показывать"><Input name="email" type="email" defaultValue={email} placeholder="ads@xhubtraffic.com" /></FormField>
        <FormField name="telegram" label="Telegram" hint="@имя или ссылка t.me/…"><Input name="telegram" defaultValue={telegram ? `@${telegram}` : ""} placeholder="@xhub_ads" /></FormField>
      </div>
      <label className="flex items-start gap-2 text-sm" data-testid="landing-cpm">
        <input type="checkbox" name="showCpm" value="1" defaultChecked={showCpm} className="mt-1" />
        <span>Показывать средний CPM по форматам<span className="block text-xs text-muted">Сколько места формата заработали на 1000 показов в ротации сеток за 30 дней, округлённо. Деньги прямых сделок в расчёт не входят. Без галочки вместо ставки — «on request».</span></span>
      </label>
      <div data-testid="landing-rates">
        <h3 className="text-sm font-medium">Ставки CPM по форматам</h3>
        <p className="mt-1 text-xs text-muted">Ваша цена за 1000 показов, $. На лендинге она стоит вместо среднего CPM с пометкой «from». Пусто — показывается средний CPM ротации (если он не меньше $0.10 и галочка выше включена), иначе «on request».</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {rates.map((r) => <FormField key={r.key} name={`rate:${r.key}`} label={r.title}><Input name={`rate:${r.key}`} inputMode="decimal" defaultValue={r.value} placeholder="—" className="h-8" /></FormField>)}
        </div>
      </div>
      <div>
        <h3 className="text-sm font-medium">Ниши (бандлы)</h3>
        <p className="mt-1 text-xs text-muted">Снимите галочку у служебных бандлов («Топ-сайты» и т. п.). Публичное название — как ниша называется на лендинге; пусто — как бандл.</p>
        <ul className="mt-3 divide-y divide-border/60" data-testid="landing-bundles">
          {bundles.map((b) => (
            <li key={b.slug} className="grid grid-cols-[auto_1fr_minmax(0,14rem)] items-center gap-3 py-2 text-sm">
              <input type="checkbox" name={`bundle:${b.slug}`} value="1" defaultChecked={b.shown} aria-label={`Показывать ${b.title}`} />
              <span className="flex items-center gap-2"><i className="size-2 rounded-full" style={{ background: b.color }} />{b.title}<span className="text-xs text-muted">{b.sites} сайтов</span></span>
              <Input name={`title:${b.slug}`} defaultValue={b.publicTitle} placeholder={b.title} aria-label={`Публичное название ${b.title}`} className="h-8" />
            </li>
          ))}
        </ul>
      </div>
      <div>
        <h3 className="text-sm font-medium">Сайты</h3>
        <p className="mt-1 text-xs text-muted">Сайт без галочки не попадает ни в список, ни в цифры лендинга. Сайты на паузе и в архиве не показываются никогда. Название — как сайт называется на лендинге; пусто — как подсказано в поле.</p>
        <ul className="mt-3 grid gap-x-6 gap-y-2 sm:grid-cols-2" data-testid="landing-sites">
          {sites.map((s) => (
            <li key={s.domain} className="grid grid-cols-[auto_minmax(0,1fr)_minmax(0,11rem)] items-center gap-2 text-sm">
              <input type="checkbox" name={`site:${s.domain}`} value="1" defaultChecked={s.shown} aria-label={`Показывать ${s.domain}`} />
              <span className="truncate font-mono text-xs">{s.domain}{s.paused && <span className="ml-2 font-sans text-muted">на паузе</span>}</span>
              <Input name={`name:${s.domain}`} defaultValue={s.publicName} placeholder={s.name} aria-label={`Название ${s.domain}`} className="h-8" />
            </li>
          ))}
        </ul>
      </div>
    </ActionForm>
  );
}
