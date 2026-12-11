# 08. Бэкенд

## Процессы

```
                   ┌──────────────── Timeweb VPS / docker compose ────────────────┐
 браузер ──HTTPS──►│ caddy ──► web (Next.js)                                       │
 Claude  ──HTTPS──►│             ├─ страницы (RSC) ─┐                              │
                   │             ├─ server actions ─┼─► Prisma ──► postgres        │
                   │             ├─ /api/*  ────────┘         ▲                    │
                   │             └─ /api/mcp ──► pg (mcp_reader, только вьюхи)     │
                   │                                          │                    │
                   │           worker (BullMQ) ───────────────┘  ◄──► redis        │
                   │             ├─ ingest: AdSpyglass, Метрика ──► S3 (сырьё)     │
                   │             └─ nightly: расход, дилы, алерты                  │
                   └───────────────────────────────────────────────────────────────┘
```

- **web** отдаёт UI и API и не ходит во внешние API из запросов пользователя. Исключения — «Проверить» у сайта, «Подтянуть сайты» и «Проверить соединение»: по одному запросу, через тот же бюджет и паузу AdSpyglass, без ретраев (`ingest/probe.ts`).
- **worker** — единственный процесс, который ходит в API источников по расписанию. Перезапуск web не прерывает бэкфилл. Исключения, которые пишет web: импорт расхода, выплаты ASG, раскладка периодов дилов, демо-данные.
- Один образ Docker, разные команды запуска (`node server.js` / `node dist/worker.js`).

## Структура кода

```
src/
  app/                       страницы и route handlers (Next.js App Router)
    (app)/…                  защищённые страницы; (app)/layout.tsx проверяет сессию
    login/
    api/health/route.ts      healthcheck деплоя
    api/mcp/route.ts         MCP (streamable HTTP, stateless)
    api/export/month/route.ts  «Отчёт за месяц» (CSV)
  components/
    ui/                      кнопки, карточки, поля, Sheet/Confirm, тосты, тултипы
    data/                    DataTable, форматирование ячеек, графики, KPI, период
    forms/action-form.tsx    форма поверх server action: ошибка у поля, тост
    pages/                   общие для страниц колонки и формы (дил, период, оплата)
  server/                    только серверный код
    db.ts                    Prisma client (создаётся при первом обращении)
    config.ts                переменные окружения
    auth.ts, session.ts      пароль, сессии, MCP-токен
    queries/                 чтение для страниц: common, reports, finance, deals, month-report, forecast, hypotheses, inventory
    actions/                 server actions: auth, alerts, deals, finance, hypotheses, settings; result.ts — общий формат ответа
    services/                операции над базой: costs, deals, finance (выплаты ASG), hypotheses (генерация, статусы, измерение), settings
    domain/                  чистая логика без базы: deals, costs, alerts/rules, inventory, hypotheses (правила автогипотез), errors (RuleError); src/lib/forecast.ts — прогноз месяца
    ingest/
      adspyglass/            клиент с лимитами, маппинг, запись, пересчёт из сырья
      metrika/
      normalize.ts           страны, девайсы, форматы, домены
      raw-store.ts           сырьё: S3 или локальная папка (том raw_data)
      probe.ts               интерактивные проверки из настроек (с теми же лимитами)
      run.ts                 IngestRun, пауза и дневной бюджет AdSpyglass
    jobs/                    обработчики и расписания BullMQ
    mcp/                     sql-guard, инструменты, сервер
    seed/                    справочники, демо-данные
  lib/                       metrics, format, period, charts — общие для UI и сервера
  worker.ts                  точка входа воркера (dist/worker.js)
  seed.ts                    справочники при деплое (dist/seed.js)
prisma/
  schema.prisma
  migrations/                включая SQL для вьюх и роли mcp_reader
  data/countries.json
tests/                       см. 10-testing
```

Правило слоёв: `app` → `server/queries|actions` → `server/services` → `server/domain` → `db`. Доменная логика не знает о Next.js и тестируется без него.

## Модель данных

Основа — схема из [спецификации](../tubestat-spec.md#модель-данных): справочники `Site`, `Bundle`, `BundleSite`, `Country`, `CountryAlias`, `Zone`, `Network`; факты `FactRevenue`, `FactTraffic`, `FactCost`, `FactFixDeal`; служебное `IngestRun`, `CostRate`. Изменения и дополнения:

| Модель | Изменение | Зачем |
| --- | --- | --- |
| `FactCost` | + `origin: RATE \| IMPORT`, + `importBatchId?` | Импорт перекрывает расчёт; откат импорта |
| `FactRevenueNetwork` | новая: дата × сайт × сетка (разрез `adnetwork_squashed`, без страны — ADOK не отдаёт сетку × страну) | Сравнение сеток и флор по сайту; в `v_network_geo` строки с `country_code = 'ZZ'` заменяют общий `asg_all` за тот же сайт-день |
| `Placement`, `SitePlacement`, `DealPlace` | новые: каталог мест на сайтах — фиксированный список владельца, одинаковый для всех сайтов; зоны AdSpyglass привязываются к нему по типу в названии без префикса сайта (`matchZonesToPlacements` при ингесте зон, ночью и при старте воркера, [ADR 0012](../adr/0012-canonical-places.md)); ручное состояние места на сайте (`PlacementUse`: ROTATION, OWN_DEAL, FIX, CPA, FREE, NONE) и сетка, которая его выкупает (`networkId`); места дила — пары сайт × место (`DealPlace`, несколько дилов на ячейку допустимы; [ADR 0009](../adr/0009-deal-places.md)); `Zone.placementSlug` | Вкладка «Форматы» (`/inventory`): выручка места на сайте за период (зоны с этим `placementSlug` + прямые фикс-дилы), чем занято, что свободно. `Zone.placementSlug` ставится по названию зоны при создании и ночным `derive` (только если пустой) или вручную в панели зон; автоматически никогда не перетирается |
| `FactTrafficSource` | новая: дата × сайт × источник трафика (разрез `traffic_source`): загрузки, показы, клики, сумма, которую ADOK называет выручкой (= сколько заплачено источнику) | Вкладка «Источники» сайта; база расхода по ревшаре ([ADR 0006](../adr/0006-traffic-source-cost-revshare.md)) |
| `CostSource` | + `revShare` (доля этой суммы, идущая в расход; Direct — 0), + `asgName` (имя в ADOK), + `confirmed` (владелец задал долю; новые источники из ADOK — false → алерт №11) | Расход = сумма ADOK × `revShare`; ставки `CostRate` к источникам из ADOK не применяются |
| `FactCost` | + `origin = ASG`, `rateModel = REVSHARE`; страна `ZZ` (разреза источник × страна в ADOK нет) | Маржа и ROMI по сайту и бандлу; по странам расход источников не раскладывается |
| `FactRevenueFormat` | новая: `date, siteId, format`, requests, pageLoads, impsOwn, impsNetwork, clicks, brokerClicks, fillRateAsg, revenueReported, predictedIncome | Разрез `ad_type` по сайту (ADR 0016) |
| `FactRevenueFormatGeo` | новая: `date, siteId, format, countryCode`, pageLoads, impsOwn, clicks, revenueReported, predictedIncome | Разрез «Попсы по странам»: `country` с фильтром по зонам попсов (ADR 0023) |
| `FactTrafficSourceTier` | новая: `date, siteId, sourceSlug, tierGroup` (`T12`), pageLoads, revenueReported, predictedIncome | Разрез «Источники на T1/T2»: `traffic_source` с фильтром по странам T1/T2 (ADR 0023) |
| `DmcaComplaint` | новая: номер, сайт, URL (JSON), описание, e-mail, имя, компания, телефон, подпись, заявления, Referer, хеш IP, статус `NEW / IN_PROGRESS / CLOSED`, итог, кто, заметка, время взятия и закрытия | DMCA-жалобы с `/dmca` (ADR 0024), `services/dmca.ts` |
| `Lead` | новая: номер, имя, компания, e-mail, контакт, ниши и форматы (JSON), бюджет, текст, статус `NEW / DONE`, заметка, хеш IP, время обработки | Заявки рекламодателей с лендинга (ADR 0025); настройки лендинга — `AppSetting landing` |
| `DmcaFile` | новая: имя, тип, размер, `data` bytea | Вложения жалоб, отдаются только команде (`/api/complaints/files/:id`) |
| `BidRate` | новая: `sourceSlug, siteId?, tier, cpm, loadsPerVisit, validFrom` | Бид CPM источника трафика по тиру, вводится на `/buying` (ADR 0023) |
| `BuyingSlice` | новая: `key` (сайт\|период), `siteId`, `data` JSON | Кеш среза сайта «тиры × форматы» и «тиры × источники» из запросов ADOK с фильтрами (`siteSliceWith`, `src/server/services/buying.ts`) |
| `FactRevenueHour` | новая: `date, siteId, hour` + те же меры | Разрез `hour` по сайту (ADR 0016) |
| `FactRevenueTech` | новая: `date, siteId, kind (PLATFORM/BROWSER), name` + те же меры | Разрезы `platform` / `browser` по сайту (ADR 0016) |
| `FactRevenueDevice` | новая: дата × сайт × устройство (разрез `device`) | Вкладка «Девайсы» сайта; в `FactRevenueGeo` устройство у реальных данных `UNKNOWN` |
| `OpexEntry` | новая: `month` (1-е число), `title`, `category: HOSTING \| SALARY \| SOFTWARE \| CONTENT \| MARKETING \| OTHER`, `amount`, `siteId?`, `note` | Операционные расходы месяца; вьюха `v_opex_daily` делит сумму поровну на дни месяца ([ADR 0007](../adr/0007-opex-and-calendar-months.md)). В `v_site_geo_daily` не входит |
| `Task` | новая: `title`, `description?`, `status: BACKLOG \| PLANNED \| IN_PROGRESS \| TESTING \| DONE`, `position` (порядок в колонке), `assignee?` (имя), `impact?: REVENUE \| COST \| MARGIN \| TRAFFIC \| QUALITY \| OTHER`, `impactMonth?`, `priority`, `advertiserId?`, `format?`, `siteId?`, `hypothesisId?`, `startDate?`, `dueDate?`, `doneAt?` | Борда `/tasks` ([ADR 0021](../adr/0021-tasks-board.md)); изменения — `AuditLog` (`entity = Task`) |
| `TeamMember` | новая: `name` (уникальное) | Исполнители задач: пользователей нет, только имена |
| `WhatIf` | новая: `title`, `kind: OPEX \| TRAFFIC_SOURCE \| TRAFFIC_COST \| REVENUE \| OTHER_COST`, `ref?` (категория / источник), `current`, `target` ($/мес), `fromMonth`, `active`, `planItemId?`, `note?` | Варианты «Что если» на `/forecast` ([ADR 0020](../adr/0020-months-ahead-plan.md)): не входят ни в план, ни во вьюхи; `planItemId` — статья плана после «В план» |
| `PlanMonthOverride` | новая: `month` (1-е число), `line` (`rotation` \| `traffic_cost` \| `deal:<id>`), `amount`, `note?`; уникальна `(month, line)` | Правка строки месяца в цепочке плана ([ADR 0020](../adr/0020-months-ahead-plan.md)); без неё месяц берёт предыдущий. Изменения — `AuditLog` (`entity = PlanMonth`) |
| `PlanItem` | новая: `month` (1-е число — начало), `recurring`, `untilMonth?`, `kind: REVENUE \| COST \| SAVING`, `title`, `amount` (в месяц), `siteId?`, `hypothesisId?`, `note` | Плановые статьи будущих месяцев для `/forecast` «На месяцы вперёд» ([ADR 0020](../adr/0020-months-ahead-plan.md)); только план, во вьюхи не входит. Сценарий плана — `AppSetting forecast_plan` |
| `FactRevenue` → `FactRevenueGeo` + `FactRevenueZone` | Два факта вместо одного с `zoneId = null` / `countryCode = 'ZZ'`, см. [ADR 0004](../adr/0004-revenue-facts-and-billing.md) | Разрезы AdSpyglass не складываются друг с другом |
| `FactRevenueGeo` | `revenueConfirmed` заполняется выплатой `AsgPayout` пропорционально отчётной выручке | Подтверждение выплат AdSpyglass |
| `Deal` | + `billedVia: DIRECT \| VIA_ASG` | Дил через AdSpyglass уже внутри `own_deals` и не добавляется второй раз |
| `IngestRun` | + `requests Int` | Учёт дневного бюджета запросов к AdSpyglass |
| `Deal` | + `advertiserId`, `paymentBasis`, `billingPeriod`, `paymentTermsDays`, `counterSource: ASG_ZONE \| METRIKA \| MANUAL`, `status`, `notes` | Модель сделки из [04](../product/04-finance-and-deals.md#deals) |
| `DealSite` | новая: `dealId`, `siteId`, `zoneId?` | Дил на нескольких сайтах и зонах |
| `Advertiser` | новая: `name`, `contact` | Справочник для автодополнения и группировки дебиторки |
| `DealPeriod` | новая: `dealId`, `siteId?`, `countryCode?`, `from`, `to`, `impsReported`, `amountCalculated`, `amountInvoiced`, `overrideReason?`, `invoiceNo`, `dueAt`, `amountPaid?`, `paidAt?`, `status: OPEN \| INVOICED \| PAID \| PARTIAL \| DISPUTED \| WRITTEN_OFF`, `version`, `supersededById?` | Цифры рекламодателя и оплаты |
| `FactFixDeal` | `isConfirmed` → `revenueState: FORECAST \| INVOICED \| CONFIRMED`, + `dealPeriodId?` | Три статуса денег |
| `AsgPayout` | новая: `month`, `amountReported`, `amountReceived`, `receivedAt` | Выплаты AdSpyglass |
| `Alert` | новая: `rule`, `entityKey`, `level`, `payload Json`, `firstSeenAt`, `lastSeenAt`, `snoozedUntil?`, `resolvedAt?` | Алерты с дедупликацией |
| `ImportBatch` | новая: `kind`, `fileName`, `rows`, `total`, `createdAt`, `revertedAt?` | История импортов |
| `AuditLog` | новая: `entity`, `entityId`, `field`, `before`, `after`, `reason`, `at` | История дилов и настроек |
| `Session` | новая: `id`, `createdAt`, `lastSeenAt`, `ip` | Сброс сессий при смене пароля |

**`v_site_geo_daily` — один `UNION ALL` + `GROUP BY`, не CTE с `JOIN`.** Эскиз из спецификации (CTE `rev`/`deal`/`tr`/`cost`, каждая упомянута дважды — в списке ключей и в `LEFT JOIN`) Postgres материализует: фильтр по сайту и датам не доходит до таблиц фактов, и страница сайта за 30 дней рендерилась ~1,4 с. Текущая форма (миграция `20260928160000_site_geo_view_pushdown`) даёт те же колонки и значения, а фильтр по `date`, `site_id`, `country_code` уходит в каждую ветку. С миграции `20261006190000_view_fixes` загрузки фикс-дилов (`FactFixDeal.pageLoads` — копия загрузок сайта, по которым дил считается) **не** входят в `page_loads`, а лежат в отдельной колонке `deal_loads`: иначе сайт с дилом показывал вдвое больше загрузок и вдвое меньший rev / 1000 loads. `v_bundle_daily` исключает архивные сайты. Интеграционный тест проверяет план (`EXPLAIN` без `CTE Scan`), E2E — рендер страницы сайта < 1 с.

**То же правило для всех вьюх с датой: CTE, упомянутое больше одного раза, — запрет.** `v_site_geo_alloc_daily` (ADR 0015) и `v_format_daily` (ADR 0016) снова были написаны через такие CTE (`g`, `real`, `tot` / `f`, `days`), и каждый запрос к ним агрегировал всю историю гео и форматов, сортируя на диск; `/geo` (три таких запроса на страницу) упиралась в таймаут по мере догрузки дней. С миграции `20261026120000_view_date_pushdown`: распределение расхода «без страны» — один проход с оконными суммами по `(date, site_id)` (фильтр по дате — ключ партиции, опускается под окно), форматы — `UNION ALL` двух сгруппированных сканов. Колонки, типы и строки те же (`EXCEPT` в обе стороны пуст), на 12 сайтах × 180 днях запрос за неделю — 10–16 мс вместо ~550. Тест `views.test.ts` «date filters reach the fact tables» проверяет обе вьюхи: в плане нет `CTE Scan`, каждая таблица фактов читается с условием по `date`.

Деньги — `Decimal(12,4)`, ставки — `Decimal(10,5)`, в TypeScript — `Prisma.Decimal`, без `number` в расчётах денег. Даты фактов — `@db.Date` в UTC-сутках источника (часовой пояс фиксируется при спайке API, вопрос A6 в плане).

## API

| Тип | Где | Для чего |
| --- | --- | --- |
| Server Components + `server/queries` | страницы | Всё чтение для UI |
| Server Actions | `server/actions` | Все мутации из UI: сайты, бандлы, ставки, импорт расхода, сетки, дилы, периоды, оплаты, выплаты ASG, постановка джобов, пароль, MCP-токен, демо-данные |
| Route handlers | `/api/health` | Healthcheck деплоя |
| | `/api/export/month?month=YYYY-MM` | «Отчёт за месяц»: сайт × источник × статус, расход с минусом |
| | `/api/mcp` | MCP, см. [09](./09-mcp.md) |

CSV текущей таблицы формируется в браузере из тех же данных, что на экране (кнопка CSV у DataTable).

Каждый action возвращает `ActionResult = { ok?, error?, field?, message?, data? }`. Нарушение бизнес-правила — `RuleError(code, message, field)`: UI показывает `error` под полем `field`, остальное — тостом. Прочие исключения логируются и превращаются в `error`; наружу стек не уходит.

## Джобы

Запись прогноза дилов (`forecastDeals`) — пакетами SQL (`INSERT … ON CONFLICT DO UPDATE` по 1 000 строк; ячейки внутри внесённого периода — `UPDATE … FROM (VALUES …)`, только счётчики), раскладка периода (`distributePeriod`) — пакетной транзакцией `deleteMany` + `createMany`. Интерактивной транзакции со строкой на ячейку нет: после простоя окно 12 дней × сайты × страны — тысячи ячеек, и она не укладывалась в 5 с Prisma (`Transaction API error … timeout 5000 ms`, 16.11.2026).

При старте воркер сеет справочники и делает **догон** (лог `startup catch-up`): прогноз всех фикс-дилов за 92 дня (`forecastDeals`; то же — кнопка «Пересчитать прогноз» на `/deals`), расход по ревшаре источников за 62 дня по текущим долям (`revshareCosts`) и переоценку алертов (`evaluateAlerts`). Так каждый деплой применяет новые правила и миграции сразу, а не в 04:45 следующего дня. Затем **догон после простоя** (`planCatchUp`, лог `catch-up backfill queued`): дни текущего месяца по вчерашний, у которых нет разбивки по странам (только `ZZ` или ничего), становятся бэкфиллом **в два этапа** и ставятся в очередь `asg` сразу, не дожидаясь получасового тика: этап 1 — «сайты, сетки, деньги и расход» (режим `core`), этап 2 — остальные разрезы за то же окно (`full`). Если бэкфилл уже идёт, его не трогаем; исключение — однофазный `full` в текущем месяце, сохранённый до появления этапов (без поля `origin`): он переводится на `core` по оставшимся дням, а затем `full` по ним же. Выплаты AdSpyglass (`AsgPayout`) заново раскладываются по строкам месяца после каждой записи гео-строк (`reapplyPayouts`), иначе переингест дня обнулял бы `revenueConfirmed`.

| Джоб | Очередь | Расписание (UTC) | Окно | Что делает |
| --- | --- | --- | --- | --- |
| `asg:totals` | `asg` | каждый час, :05 | вчера + сегодня | Один запрос `group_by=website` на день окна → итоги по сайтам (`FactRevenueGeo`, страна `ZZ`). У дня, где уже есть разрезы (вчера после ночного прогона), строка `ZZ` не возвращается: свежий итог заново раскладывает сторону сетки (выручка, показы сетки) по сохранённым строкам стран, устройств, форматов, часов, платформ и браузеров — `restateBroker`, без запросов ([ADR 0026](../adr/0026-asg-yesterday-hourly.md)). Сетки, источники и зоны за этот день обновит ночной прогон |
| `asg:account` | `asg` | 03:50 и один раз при старте воркера | T-2…T-1 | Три запроса на день без фильтра по сайту: `group_by=date`, `traffic_source`, `adnetwork_squashed`. Ответы только сохраняются (`raw/adspyglass/account/…`), в факты не пишутся. Итог аккаунта сверяется с суммой по сайтам: расхождение больше 2% — в `IngestRun.error`, прогон `partial` ([ADR 0030](../adr/0030-asg-account-reconciliation.md)) |
| `asg:sites` | `asg` | 04:00 | T-`ASG_RESTATE_DAYS`…T-1 | В день: `group_by=website` (итоги для сверки) и `group_by=spot` по аккаунту (зона → сайт по домену в названии). По каждому сайту с `platforms_ids[]=<id>`: `group_by=country`, `adnetwork_squashed`, `device`, `traffic_source` → `FactRevenueGeo`, `FactRevenueNetwork`, `FactRevenueDevice`, `FactTrafficSource`, затем расход источников (`revshareCosts` → `FactCost`, `origin = ASG`: рядом с днём, где загружен фактический расход, — загрузки × его цену за загрузку, `rateModel = CPM`; без факта — допущение «сумма ADOK × доля», `REVSHARE`; [ADR 0029](../adr/0029-actual-traffic-cost.md)). Сайт × день = столько запросов, сколько разрезов включено в плане «Разрезы ADOK» (по умолчанию 8: страны, сетки, устройства, источники, форматы, зоны, часы, платформы) + 1 на день (итоги по сайтам); 27 сайтов × 3 дня ≈ 651 в ночь + 48 почасовых = 699 из 800, бэкфиллу остаётся 71 (`planCost` в `src/server/ingest/adspyglass/plan.ts`). Выручка по странам сверяется с итогом сайта из `group_by=website`: расхождение больше 2% (и больше $0.05) пишется в `IngestRun.error`, прогон — `partial` |
| `asg:backfill` | `asg` | каждые 30 минут; без заданного окна — пропуск без запросов | окно задаётся блоком «Бэкфилл AdSpyglass» на «Интеграциях» (по умолчанию: все разрезы — с 1-го числа текущего месяца, только итоги — с 1-го числа прошлого; по T-3) | Три режима. **Все разрезы** (`full`) — то же, что `asg:sites` (2 + разрезы плана × сайтов запросов на день); **сайты, сетки, деньги и расход** (`core`) — `website` + по каждому сайту страны, сетки и источники трафика (1 + 3 × сайтов, на 27 сайтах 82 запроса вместо ~220) и расход по ревшаре за день, зоны и прочие разрезы пропускаются; это этап 1 из 2: когда он закончен — `derive` за окно (деньги, расход, дилы, алерты видны сразу), затем то же окно в режиме `full` (этап 2, поле `stage`) в том же джобе отдельным `IngestRun`, его можно отменить. Дни идут параллельно по скорости из «Лимиты AdSpyglass» (`AppSetting asg_speed`: `careful` — 1 за раз, `fast` — 500 мс между стартами запросов и 4 параллельно, `max` — 250 мс и 8; клиент держит не больше N запросов в полёте, старты через интервал); на 429 скорость снижается на ступень (`slowDownAsg`) и очередь встаёт на час; **только итоги по сайтам** — один `group_by=website` на день (строки `ZZ`; у дней с готовой разбивкой по странам гео остаётся, сторона сетки приводится к итогу — ADR 0026) — хватает для графиков, прогноза и сравнения месяцев. По одному дню от новых к старым и только пока `использовано + запросов_на_день ≤ ASG_DAILY_BUDGET − ASG_BACKFILL_RESERVE`; счётчик обнуляется в полночь UTC, так что длинное окно само растягивается на несколько суток. Состояние (`pending/done/failed`, `mode`, `stage`, `then`, `origin`) — `AppSetting asg_backfill`; каждая порция с запросами — свой `IngestRun`. Когда последний день загружен — `derive` за всё окно |
| `asg:buying` | `asg` | вручную (кнопка «Посчитать все сайты» на `/buying`) | период страницы, по умолчанию 30 дней | Точный срез «тиры × форматы» и «тиры × источники» каждого сайта (ADR 0023): до 14 запросов на сайт, ответ в `BuyingSlice`. Запрос с ошибкой ADOK (5xx, 4xx) повторяется один раз, затем по неделям; длинный список стран делится по 40; часть, которая так и не прошла, остаётся оценкой с пометкой, какой запрос упал. Сайт без точных данных — в `IngestRun.error` (`partial`); пауза или бюджет ADOK останавливают прогон |
| `metrika` | `main` | каждый час, :15 | вчера + сегодня | → `FactTraffic` |
| `derive` | `main` | 04:45 | T-4…T-1 | Расход по ставкам → прогноз дилов (флэт «в месяц» — по дням календарного месяца) → алерты → гипотезы (правила по дневной аналитике + алерты, [ADR 0013](../adr/0013-hypotheses.md)), строго по порядку |
| `raw:prune` | `main` | 05:30 UTC | — | Диск: сжимает несжатые файлы сырья, у дней старше 7 дней оставляет только последний прогон, файлы старше 90 дней удаляет (ADR 0019). Запросов к API нет, `IngestRun.source = raw`, в `rowsUpsert` — сколько удалено |
| `digest` | `main` | каждые 30 минут; отправляет раз в сутки | вчера | Утренняя сводка в Telegram (ADR 0022); по понедельникам ещё отчёт за неделю, 1-го — за месяц (отдельные сообщения и `IngestRun` `digest:week` / `digest:month`, отметки `telegram_weekly_sent` / `telegram_monthly_sent`). Пропуск без запросов, пока бот не подключён, сводка выключена, не наступил выбранный час (МСК) или уже отправлено (`AppSetting telegram_digest_sent`). Ждёт данные за вчера (разрез по странам + `derive` после конца дня) до 3 часов, потом отправляет с пометкой «не полностью». Числа — `digestData` (`queries/digest.ts`), текст — `buildDigest` (`src/lib/digest.ts`), отправка — `services/telegram.ts`; `IngestRun.source = telegram`. Тем же джобом — в Slack (`services/slack.ts`, `slackTick`: тот же час и отчёты, свои отметки `slack_*_sent`, текст через `digestToSlack`, у недели и месяца — блок-заголовок, `IngestRun.source = slack`). Неделя или месяц, отправка которых в свой день не завершилась, догоняются на следующих тиках: неделя до среды, месяц до 7-го (`reportsDue`) |
| `geo:reprocess` | `main` | по кнопке | 90 дней | Переписывает строки стран и устройств из сохранённого сырья (после сопоставления страны или чтобы заново разложить выручку сеток по итогу сайта), затем `derive`. Запросов к API нет |

Ручной запуск и бэкфилл — на `/settings/integrations` (action ставит джоб в очередь). Для бэкфилла `asg:sites` форма считает число запросов и требует подтверждения, если оно больше дневного бюджета. Раскладка сумм периода по дням (`distributePeriod`) выполняется сразу в action ввода периода или оплаты.

Общие правила:
- **Идемпотентность.** Повторный прогон за ту же дату перезаписывает строки по натуральному ключу, а не дублирует.
- **Сырьё раньше базы.** Ответ API → `raw/{source}/{cut}/{date}/{runId}.json` (S3 или том `raw_data`; на диске файл сжат — `….json.gz`, ключ тот же) → трансформация → запись. По этим ключам работает `geo:reprocess`. Сырьё хранится 90 дней, у закрытых дней (старше 7) — только последний прогон: его и читает пересчёт (`raw:prune`, ADR 0019).
- **Статусы `IngestRun`.** `ok` · `partial` (часть сайтов упала, остальные записаны; список в `error`; сюда же попадает пропуск разрезов по сайтам из-за проигнорированного фильтра — бэкфилл такие дни помечает `failed`, не `done`) · `failed`.
- **Полнота дня.** Расход приходит только с разрезом `traffic_source`, поэтому день без него (бэкфилл «только итоги», пропущенная ночь, ещё не прошедшие 04:00) имеет выручку и нулевой расход. Такие дни: в прогнозе не «полные» (не входят в темп), на KPI-строках сводки, бандла, сайта и в финансах — предупреждение «Расход не загружен за N из M дн.» (`costCoverage`), в P&L — `costGapDays`; Readiness считает их отдельной проверкой. Пустой ответ ADOK по странам при ненулевом итоге сайта не стирает день: итог остаётся строкой `ZZ`.
- **Клиент ADOK** ретраит ошибку соединения как 5xx (две паузы), и только после этого ставит очередь на паузу: один таймаут не теряет ночь.
- **Импорт расхода** за (день, сайт, источник) в любой стране заменяет ревшару этого источника за день (не суммируется); откат импорта возвращает ревшару. Выплаты AdSpyglass заново раскладываются даже после прогона, оборванного бюджетом или паузой (`finally`).
- **Справочники.** `dist/seed.js` при каждом деплое и воркер при старте идемпотентно досоздают страны, алиасы, системные сетки и источники закупки.

<a id="asg-limits"></a>
## Лимиты AdSpyglass

**API V2** ([ADR 0027](../adr/0027-asg-api-v2.md)): отчёт запускается `POST {ASG_API_URL}/v2/report`, фильтры — поля формы (те же имена, что были в запросе V1). `200` — массив строк; `202` — задание `{ id, state }`, которое клиент опрашивает `GET /v2/report/{id}` каждые 3 с, до 10 минут. Опрос не считается запросом: ни в бюджете, ни в колонке «Запросов». V1 (`GET /report`) выключен ADOK и с 2026-12-08 отвечает 403. Отчёт по сайтам без полей `hits` или `broker_income` останавливает прогон с перечнем пришедших полей (`mapWebsiteRows`).

ADOK блокирует клиентов за частые запросы (на спайке: после ~15 запросов подряд — `Connection reset by peer`, до этого — редиректы на `/users/sign_in`). Запросов к нему должно быть **мало и по одному**:

| Правило | Значение |
| --- | --- |
| Параллельность | 1 запрос за раз: отдельная очередь `asg`, `concurrency = 1` |
| Пауза между запросами | `ASG_MIN_INTERVAL_MS`, по умолчанию 5 000 мс; держит сам `AsgClient` (запросы сериализованы), а не только очередь |
| Дневной бюджет | Наш предохранитель (у ADOK суточного лимита нет). Значение из блока «Лимиты AdSpyglass» (`AppSetting asg_budget`, 0 = без лимита: запросы только считаются; `asgBudget()` в `ingest/run.ts` читается на каждый запрос) перекрывает `ASG_DAILY_BUDGET`, по умолчанию 800 запросов (интервал 5 с → ≈ 67 минут запросов в сутки; блокировка ADOK — про частоту, не про суточное число); бэкфилл оставляет `ASG_BACKFILL_RESERVE` (300) ночному прогону; при исчерпании джобы откладываются до следующих суток, `IngestRun.status = partial`. Ночной `asg:sites` тратит по запросу на сайт на день на каждый включённый разрез плана + 2 на день; резерв бэкфилла = стоимость плана (ночь + почасовые) + 30 на повторы и проверки — считается, а не задаётся переменной (ADR 0016) |
| Автостоп | 302 на `/users/sign_in`, 401, 403, 429 или обрыв соединения → очередь `asg` ставится на паузу на 60 мин, алерт №9, без ретраев. В ошибку 401/403 попадает ответ ADOK (до 160 знаков, без разметки): по тексту видно, отозван ли токен, а пометка «отвечает …, не API» значит, что вместо API ответила защита (HTML-страница) — тогда дело в блокировке адреса сервера, а не в токене |
| Ретраи | Только 5xx и таймауты: 2 попытки, пауза 1 и 5 мин. При опросе задания — до трёх сбоев подряд без повторного запуска отчёта |

Чтобы уложиться в бюджет, ингест строится от запросов по **всему аккаунту**, а не по каждому сайту:

- Ежечасно — только разрезы по всему аккаунту за сегодня и вчера (`group_by=website`, партнёры, гео — если API отдаёт их сразу по всем сайтам). Это единицы запросов в час, а не сотни.
- Разрезы, которые требуют `website_id` (зоны, иногда гео по сайту), — только в ночном бэкфилле и только за T-1…T-4, растянутые по времени лимитером.
- Сайты со статусом `PAUSED`/`ARCHIVED` не запрашиваются.
- Уже закрытые дни (старше T-4) не перезапрашиваются никогда — пересчёт идёт из сырья (последние 90 дней; старше — только повторный запрос к ADOK бэкфиллом).
- Каждый запрос учитывается в `IngestRun.requests`; на `/settings/integrations` виден расход бюджета за сутки.

### Что известно об API ADOK (проверено с сервера, 2026-09-25…28)

| Запрос | Результат |
| --- | --- |
| `group_by=website` | 200, строка на сайт: `"137648. domain.com"` |
| `group_by=country` | 200, строка на страну, есть поле `iso` (маппинг берёт его первым) |
| `group_by=spot` | 200, строка на зону: `"491410. Name (domain.com)"` — домен даёт сайт |
| `group_by=adnetwork_squashed` | 200, строка на сетку (в UI — «Demand»), имя вида `AdPulsar.io` → слаг `adpulsar` |
| `group_by=date`, `device`, `ad_type`, `platform`, `adnetwork_type`, `campaign` | 200 |
| `group_by=traffic_source` | 200, строка на источник трафика (Direct, TubeCrown, …), с `platforms_ids[]` — по сайту. Поле `broker_income` у источника ADOK называет выручкой; по словам владельца это сколько заплачено источнику — берётся расходом. Сумма по источникам = выручка сайта (1.000×) ([ADR 0006](../adr/0006-traffic-source-cost-revshare.md)). Полей стоимости нет |
| `group_by=broker|network|partner|demand|adnetwork` | 422 |
| Два измерения (`website,country`, `group_by[]`, повтор параметра) | 422 или только одно измерение |
| Фильтр по сайту `platforms_ids[]=<id>` | **работает** (ответ = 1.00× итога сайта) для стран, сеток и зон |
| `website_id`, `website_ids[]`, `websites`, `site_id`, `filter[…]` и др. — 16 вариантов | игнорируются молча: ответ = весь аккаунт |

**Выручка сеток в посайтовых разрезах (проверено 2026-10-02 на данных за 01.10).** С `platforms_ids[]` ADOK фильтрует по сайту только «свои» поля: `hits`, `impressions`, `clicks`, `predicted_income` — их сумма по разрезу = итогу сайта (1.000×). Поля стороны сеток (`broker_income`, `broker_hits`) по сайту не фильтруются: в разрезе по странам сумма `broker_income` от 1× до 100× итога сайта (по сети 2.58×), в разрезе по устройствам — медиана 0.07×. В разрезе `adnetwork_squashed` они сходятся с итогом сайта (1.000×). Поэтому:

- выручка сайта (`broker_income`) и показы сеток (`broker_hits`) берутся из `group_by=website` — это источник истины;
- в разрезах по странам и устройствам они раскладываются по ячейкам, сумма ровно равна итогу сайта (`allocateBroker`, `apportion` в `map.ts`). Весом был `predicted_income`; с 2026-12-07 ADOK его не отдаёт ([ADR 0028](../adr/0028-asg-no-predicted-income.md)): форматы берут собственные `broker_income` разреза `ad_type` (он привязан к сайту, `allocateFormats`), устройства, часы и платформы — загрузки, страны — показы (приблизительно: цену страны в разрезе взять неоткуда);
- сверка ±2% сравнивает `predicted_income` разреза по странам с итогом сайта — это проверка, что фильтр по сайту сработал;
- ответ `group_by=website` пишется в сырьё и в ночной джобе: по нему `geo:reprocess` пересчитывает старые дни без запросов к API.

Итог по сети в дашборде — сумма сайтов из `group_by=website`. Аккаунтный разрез по сеткам (`group_by=adnetwork_squashed` без фильтра) на ~7% больше: это выручка, не привязанная ни к одному сайту. `group_by=date` подтверждает, что `from`/`to` соблюдаются (и `period=YYYY-MM-DD - YYYY-MM-DD` из веб-интерфейса тоже). Диагностика: `MODE=dates` и `MODE=recon` в `.github/asg-probe.request` — печатают только даты, количества и отношения, без сумм.

Имя фильтра взято из запроса веб-интерфейса ADOK (`args.platforms_ids`): сайты там называются «платформами». Защита остаётся: каждый посайтовый ответ сверяется с итогом сайта из `group_by=website`; если ответ больше сайта (> 105%), он отбрасывается, причина пишется в `AppSetting` (`asg_site_filter_ignored:platforms_ids`), посайтовые разрезы пропускаются 7 дней. Проверка API — `.github/asg-probe.request` с `MODE=discover|filters|multi|dates|recon`.

Точные значения интервала и бюджета уточняются у ADOK или подбираются по результатам первой недели; до этого — консервативные значения выше.

## UX бэкенда: ошибки и данные, которые видит человек

- Любая ошибка ингеста видна в трёх местах: индикатор свежести в сайдбаре, лог на `/settings/integrations`, алерт №9. Пустой график с «Ингест не отработал» показывает время последнего успешного прогона и кнопку перезапуска.
- Неизвестная страна не роняет джоб: строка пишется с `XX` и попадает в «Нераспознанные гео».
- Неизвестная сетка создаётся автоматически с цветом «Прочее».
- Неизвестный сайт из AdSpyglass не пишется в факты, но появляется в «Подтянуть сайты» на `/settings/sites`.
- Сообщения об ошибках — по-русски, с объектом и действием: «Сайт japan-whores.com: AdSpyglass вернул 401. Проверьте ASG_AUTH_TOKEN на сервере».

## Авторизация и безопасность

- Один пользователь: логин `APP_LOGIN` (по умолчанию `Admin`, сравнивается без учёта регистра), пароль — bcrypt-хеш в базе (первый вход берёт `APP_PASSWORD` из env; `Sync server .env` с секретом `APP_PASSWORD` сбрасывает хеш и сессии), httpOnly + SameSite=Lax cookie сессии на 30 дней (`Secure` при `COOKIE_SECURE=1`), 5 неудачных попыток с IP → блокировка на 15 минут.
- `proxy.ts` (Next 16) закрывает всё, кроме `/`, `/dmca`, `/api/dmca` (вне матчера: загрузка файлов), `/api/leads` (заявка с лендинга, ADR 0025), `/api/site-icon/<домен>` (иконка сайта для лендинга), `/robots.txt`, `/brand/*` и `/icon.png` (логотип), `/login/admin`, `/api/health`, `/api/mcp`. Страница без сессии отвечает 404 (переписывается на not-found), API — 401 ([ADR 0024](../adr/0024-public-domain-dmca.md)).
- MCP — отдельный Bearer-токен (хеш в базе) и отдельная роль Postgres без доступа к таблицам.
- Секреты интеграций, которые задаёт деплой (ADOK, S3, пароль), — только в `.env` на сервере. Исключение — подключение Метрики из интерфейса ([ADR 0018](../adr/0018-metrika-oauth-ui.md)): секрет OAuth-приложения и токены Яндекса лежат в `AppSetting` (`metrika_oauth`) зашифрованными AES-256-GCM ключом `APP_SECRET` (`src/server/crypto.ts`; формат `v1:<iv>:<tag>:<ciphertext>`). Ключ генерирует деплой (`deploy/apply-env.sh`, один раз, не перезаписывается); без `.env` дамп базы токенов не раскрывает. Роль `mcp_reader` таблицу `AppSetting` не читает.

## План запросов ADOK (ADR 0016)

`AppSetting asg_cuts` (`src/server/ingest/adspyglass/plan.ts`): `cuts` — какие разрезы `platforms_ids[]` тянутся по каждому сайту (`country` обязателен; `adnetwork_squashed`, `device`, `traffic_source`, `ad_type`, `spot` по сайту, `hour`, `platform`, `browser`, `popunder_geo`, `source_t12` — по выбору; дефолт — все, кроме браузеров и двух разрезов истории «Попсы по странам» и «Источники на T1/T2», ADR 0023; сама страница `/buying` считает срезы по запросу), `restateDays` (1–3 прошлых дня в ночь). Почасовые итоги — всегда вчера и сегодня, 48 запросов в сутки (`HOURLY_REQUESTS`, ADR 0026); поле `hourlyToday` старых планов отбрасывается. `planCost(plan, sites, budget)` даёт ночь = `restateDays × (аккаунтные + разрезы × сайтов)` (аккаунтные: итоги по сайтам, плюс общий `spot`, когда зоны не тянутся по сайту), почасовые, итог, резерв (итог + 30) и остаток бэкфиллу; от неё считают `requestsPerDay`, `daysThatFit` в бэкфилле, подтверждение ручного `asg:sites`, тексты на «Интеграциях». `windowFor` берёт окна из плана; `ingestSiteGeo(deps, dates, site?, plan)` пропускает выключенные разрезы.

**Разрез `ad_type`** → `FactRevenueFormat` (date × site × format): загрузки, запросы (`requests`), показы, клики (свои и сетки), ADOK-ный `fill_rate`, выручка (собственные деньги разреза, приведённые к итогу сайта — `allocateFormats`, ADR 0028), `predicted_income`. `v_format_daily` берёт строки из разреза, а для дней без него — суммы зон (`from_format_cut` различает); просмотры (viewability) всегда из зон. Поля `requests`, `brokerClicks`, `fillRateAsg`, `predictedIncome` теперь хранятся и во всех остальных фактах ADOK (nullable), у `FactTrafficSource` появился `impsNetwork`; в `v_zone_daily` и `v_network_geo` добавлены `clicks` (CTR на страницах). **Разрез `hour`** → `FactRevenueHour` (date × site × hour, UTC), **`platform` / `browser`** → `FactRevenueTech` (date × site × kind × name); вкладки «Часы» и «Платформы» на странице сайта читают их напрямую (`hoursTable`, `techTable`). **Формат зоны** ADOK в разрезе `spot` не отдаёт: он выводится из названия (`normalizeFormat`) — по слову («Popunder», «Banner», «Slider»…) или по короткой метке после префикса сайта: `_POP` → попандер, `_NTV` → нативка, `_InPP` → in-page push («Gayxhub_POP», «JW_NTV_A», «HS_InPP»). Название без распознанного формата остаётся `OTHER`; миграция `20261208120000_zone_format_tags` переклассифицировала уже сохранённые зоны и их дни. **Зоны по сайту** (`spot` + `platforms_ids[]`): зона принадлежит отфильтрованному сайту; ответ с чужими доменами значит, что фильтр проигнорирован — день берётся общим запросом.

## Яндекс Метрика

- **Stat API** `GET /stat/v1/data` (`MetrikaClient.fetchCounter`) — трафик по счётчику за окно: уники, визиты, просмотры, отказы, глубина × дата × страна × устройство → `FactTraffic` (джоб `metrika`, каждый час в :15, окно вчера–сегодня).
- **Management API** `GET /management/v1/counters?per_page=1000&field=mirrors` (`MetrikaClient.listCounters`) — счётчики, доступные токену, с зеркалами; `matchCounters` (`src/server/domain/metrika-match.ts`) сопоставляет их с нашими сайтами по `normalizeDomain`.
- **OAuth** (`src/server/ingest/metrika/oauth.ts`): `authorizeUrl(clientId, { redirectUri?, state? })` → `https://oauth.yandex.ru/authorize?response_type=code&client_id=…`; код меняется на токены `POST https://oauth.yandex.ru/token` (`grant_type=authorization_code`, Basic-auth приложения, `redirect_uri` при callback); `refresh_token` — обновление. Маршруты `GET /api/metrika/oauth/start` (сессия, cookie `ts_metrika_state` на 10 минут, редирект на Яндекс с `redirect_uri` = `metrikaCallbackUrl(cfg)` — `APP_URL` + `/api/metrika/oauth/callback`, только https) и `GET /api/metrika/oauth/callback` (сверка `state`, `connectMetrika`, редирект на блок с `?connected=1` или `?metrika_error=`); без сессии callback уводит на `/login/admin?next=`, а не отвечает JSON 401 (`proxy.ts`). Без https-адреса остаётся ручная вставка кода. Хранение и чтение — `src/server/services/metrika-connection.ts`: `saveMetrikaApp`, `connectMetrika`, `metrikaToken` (база, иначе `METRIKA_TOKEN`), `ensureFreshToken` (за 30 дней до истечения, в джобе `metrika`), `metrikaCounters`, `applyMetrikaCounters` (запись `Site.metrikaId` + `AuditLog`). `configuredSources(db, cfg)` в `handlers.ts` считает Метрику подключённой, когда есть любой из токенов, — от этого зависит алерт «ингест упал».

## Наблюдаемость

- Логи — JSON-строки в stdout, `docker compose logs worker`. Строка джоба несёт `jobId`, `job` и результат; вызов MCP — инструмент, параметры, время, число строк.
- `/api/health` возвращает статус и версию (SHA коммита).
- Бэкап Postgres — перед каждым деплоем (`deploy.sh`, последние 10) и ежедневно в 03:30 UTC (`deploy/backup.sh` по cron, последние 14) в `/opt/tubestat/backups`. Выгрузка в S3 — когда будет заведено хранилище.

## Переменные окружения

Шаблон — [`.env.example`](../../.env.example).

| Переменная | Кто читает | Назначение |
| --- | --- | --- |
| `DATABASE_URL`, `REDIS_URL` | web, worker | Задаются в compose |
| `APP_LOGIN` | web | Логин (по умолчанию `Admin`) |
| `APP_PASSWORD` | web | Пароль до первой смены в UI |
| `COOKIE_SECURE` | web | `1` — cookie сессии только по HTTPS |
| `APP_URL` | web | Абсолютные ссылки в ответах MCP; callback Метрики (`<APP_URL>/api/metrika/oauth/callback`, только https) |
| `MCP_TOKEN` | web | Запасной MCP-токен; основной выпускается в UI |
| `ASG_AUTH_EMAIL`, `ASG_AUTH_TOKEN`, `ASG_API_URL` | worker, web (проверки) | AdSpyglass |
| `ASG_MIN_INTERVAL_MS`, `ASG_DAILY_BUDGET` | worker, web | Лимиты AdSpyglass: пауза между запросами и бюджет на сутки по умолчанию (перекрывается из UI, `AppSetting asg_budget`). Разрезы, окно пересчёта и резерв бэкфилла — не переменные, а план на «Интеграциях» (`AppSetting asg_cuts`, ADR 0016) |
| `METRIKA_TOKEN` | worker, web (проверки) | Яндекс Метрика — запасной путь; основной — подключение из UI (`metrikaToken()` в `src/server/services/metrika-connection.ts` сначала берёт токен из базы) |
| `APP_SECRET` | web, worker | Ключ шифрования секретов в базе (Метрика); пишет деплой, менять нельзя без переподключения |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY` | worker | Сырьё в S3; без них — `RAW_DIR` (том `raw_data`) |
| `COMPOSE_PROFILES=worker` | compose | Включает воркер |
