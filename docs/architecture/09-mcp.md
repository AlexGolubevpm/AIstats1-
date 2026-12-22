# 09. MCP-слой

## Где живёт

MCP — **route handler в том же Next.js-приложении**: `src/app/api/mcp/route.ts`, транспорт streamable HTTP (`@modelcontextprotocol/sdk`). Инструменты — в `src/server/mcp/`. Отдельный сервис не нужен: схема Prisma, вьюхи и формулы уже рядом, а деплой и так один.

```
Claude ──HTTPS + Bearer──► caddy ──► web /api/mcp
                                       ├─ проверка токена (хеш в базе)
                                       ├─ tools/list, tools/call
                                       └─ пул pg под ролью mcp_reader ──► только вьюхи v_*
```

Внешний URL: `https://<домен>/api/mcp`. Подключается в Claude как кастомный коннектор; токен выпускается на `/settings/access`.

## Принцип

Один универсальный инструмент и несколько «формованных». Двадцать узких тулов не покрывают того, что не предусмотрели заранее, и раздувают контекст описаниями.

**Только чтение.** Ни один инструмент не меняет данные. Гипотезы остаются гипотезами: принимает и проверяет их человек в UI.

## Инструменты

| Инструмент | Параметры | Возвращает |
| --- | --- | --- |
| `query` | `sql` | Строки результата. Только SELECT по вьюхам, `statement_timeout = 10s`, `LIMIT 1000` навязывается, если его нет. В описание кладётся полная DDL вьюх |
| `get_pnl` | `date_from`, `date_to`, `group_by: bundle \| site \| country \| device \| format \| network`, `bundle?`, `site?`, `country?` | revenue, cost, margin (до опер. расходов), romi, uniques, rpm, rev_per_1k_loads; для `site` ещё `opex` и `margin_after_opex`. Подтверждённая выручка — через `query` по `v_site_geo_daily.revenue_confirmed` |
| `get_network_matrix` | `site`, `date_from`, `date_to`, `country?` | Сетки сайта: page loads, доля объёма, fill rate, rev/1000 loads, ранг, дискрепанси, флор. По сайту целиком — ADOK не отдаёт сетку × страну, `country` игнорируется с пометкой |
| `get_zones` | `site`, `date_from`, `date_to` | Зоны: view rate, viewable CPM, доля, флаги «не видна» / «кандидат на снос» |
| `get_alerts` | `level?`, `bundle?`, `site?` | Активные алерты с контекстом и ссылками на UI |
| `get_deals` | `status?`, `advertiser?`, `date_from?`, `date_to?` | Дилы: места (`places`), срок (`starts_at`, `ends_at`), период счёта, гео, прогноз, выставлено, подтверждено, остаток, множитель; у флэт-дилов — сколько начислится за весь срок (`accrues_over_term`) |
| `get_hypotheses` | `status?` (по умолчанию `PROPOSED`; у своих гипотез — `TESTING`, `ACCEPTED`, `DONE`, `REJECTED`), `bundle?`, `site?`, `scope?` | Гипотезы: источник, уровень, разрез, текст, ожидаемый эффект $/мес, метрика, база и итог, ссылка |
| `get_tasks` | `status?`, `assignee?`, `site?` (домен), `period?` (`week` \| `month` \| `next_month` \| `YYYY-MM`) | Задачи с борды `/tasks`: колонка, исполнитель, на что влияет, эффект $/мес, сайт, формат, рекламодатель, гипотеза, сроки ([ADR 0021](../adr/0021-tasks-board.md)) |
| `get_forecast` | `horizon?` (3 \| 6 \| 12, по умолчанию из сценария), `lookback?` (3 \| 7 \| 14) | План на месяцы вперёд, как на `/forecast` «На месяцы вперёд» ([ADR 0020](../adr/0020-months-ahead-plan.md)): сценарий, темп в день, текущий месяц и строки месяцев — ротация, фикс-дилы (с разбивкой), черновики, статьи (`plan_revenue`, `plan_cost`, `plan_saving`), выручка, расход, опер. (`opex_carried`), маржа, маржа базы только по ASG (`base_margin`), ROMI, накопленная маржа; флаги правок месяца (`edited`), у дилов — `default_amount` и `edited`; опорная ставка текущего месяца — `month_rate_per_day` |

| `get_asg_raw` | `cut` (`website`, `spot`, `date`, `country`, `network`, `device`, `traffic_source`, `ad_type`, `hour`, `platform`, `browser`, `popunder_geo`, `source_t12`), `date`, `site?` (домен; обязателен для разрезов по сайту), `run?`, `limit?` (до 300) | Сырой ответ AdSpyglass из хранилища сырья, как его прислал ADOK: ключ файла, сколько прогонов за день, имена полей, первые строки. По умолчанию — последний прогон; `run = 1` — самый ранний из сохранённых. Без `site` разрезы `date`, `traffic_source` и `network` отдают копию по всему аккаунту (джоб `asg:account`, ADR 0030) — для сверки кабинета с суммой по сайтам. Нужен, чтобы сверить маппинг полей с реальным ответом, когда цифры в отчётах выглядят неверно (2026-12-09: с 7 декабря разбивка выручки по форматам и странам разошлась с зонами). В хранилище лежат только ответы — ни запросов, ни ключей |
| `get_runs` | `source?` (`adspyglass`, `metrika`, `derive`, `telegram`, `slack`, `raw`), `job?` (например `asg:sites`, `digest:week`), `status?` (`running`, `ok`, `partial`, `failed`), `since?` (день, по умолчанию 3 дня назад), `limit?` (до 200) | Журнал прогонов (`IngestRun`), как на «Интеграциях»: окно, статус, запросы, строки, текст ошибки, новые сверху. Плюс `digest`: что сделал бы следующий тик сводки прямо сейчас в Telegram и в Slack (ждёт час, ждёт данные, уже отправлено, к отправке), загружен ли вчерашний день и за какой день, неделю и месяц отчёты уже ушли. Ничего не отправляет и не пишет |

`get_asg_raw` читает файлы, а не базу: веб-контейнер видит тот же том `raw_data`, что и воркер. `get_runs` добавлен 2026-12-21: на вопросы «почему не загрузился день» и «почему не пришёл отчёт» раньше можно было ответить только с сервера. Тик сводки, который пропускает (не наступил час, нет данных, уже отправлено), прогона не оставляет, поэтому инструмент отдельно спрашивает оба тика, что они сделали бы сейчас (`dryRun`), и ничего не шлёт. Тексты ошибок — то, что ответил сервис; токенов в них нет: отправители вычищают их до записи. `get_deals` добавлен к спецификации вместе с разделом фикс-дилов; `get_hypotheses` — вместе с гипотезами (ADR 0013).

## Вьюхи, доступные MCP

`v_site_geo_daily`, `v_bundle_daily`, `v_zone_daily`, `v_network_geo`, `v_format_daily`, `v_deal_daily`, `v_alerts_active`, `v_opex_daily` (операционные расходы по дням календарного месяца; `site_id` NULL — расход всей сети; в `margin` других вьюх их нет), `v_hypotheses` (гипотезы со статусом, эффектом, базой и итогом). Все с суффиксом `_daily` содержат колонку `date`. В `v_network_geo` сетки по реальным данным ADOK приходят без страны (`country_code = 'ZZ'`): API не даёт сетку × страну.

Плюс справочные `v_sites` и `v_bundles`.

```sql
CREATE ROLE mcp_reader NOLOGIN;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM mcp_reader;
GRANT SELECT ON v_sites, v_bundles, v_site_geo_daily, v_bundle_daily, v_zone_daily, v_network_geo,
                v_format_daily, v_deal_daily, v_alerts_active, v_opex_daily, v_hypotheses TO mcp_reader;
GRANT mcp_reader TO CURRENT_USER;
```

Роль без логина ([ADR 0004](../adr/0004-revenue-facts-and-billing.md)): `query` выполняется так —

```sql
BEGIN;
SET TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '10s';
SET LOCAL ROLE mcp_reader;
SELECT * FROM (<запрос>) AS _q LIMIT 1000;
COMMIT;
```

Роль и гранты создаются SQL-миграцией; тест проверяет, что `SELECT` из таблицы под этой ролью падает с `permission denied`.

## Что написано в описании сервера

Три вещи, без которых анализ ломается:

1. `rCPM` не используется: для сравнения источников нужен `rev_per_1k_loads`.
2. Own deals лежат в `FactFixDeal` и не входят в зонный и форматный разрезы AdSpyglass.
3. Сайт может входить в несколько бандлов, поэтому сумма по бандлам ≠ сеть.

Плюс: все деньги в USD; прогнозная выручка отличается от подтверждённой (`revenue` против `revenue_confirmed`).

## Защита `query`

- Парсинг SQL (`pgsql-ast-parser`, `server/mcp/sql-guard.ts`): ровно один оператор `SELECT` / `WITH … SELECT` / `UNION`; ссылки только на разрешённые вьюхи и CTE; `INSERT/UPDATE/DELETE` внутри CTE запрещены.
- Функции — только из белого списка (агрегаты, математика, даты, строки, оконные). `set_config`, `pg_*`, `query_to_xml`, `dblink` и любые схемо-квалифицированные вызовы отклоняются: без этого запрос мог бы вернуть себе права сессии.
- Навязанный `LIMIT 1000`: запрос оборачивается во внешний `SELECT … LIMIT 1000`; в ответе флаг `truncated`.
- Второй рубеж — права роли: даже если парсер пропустит лишнее, таблицы недоступны.
- Каждый вызов логируется JSON-строкой в stdout: инструмент, параметры, время, число строк или ошибка.

## Транспорт

Streamable HTTP без сессий: на каждый запрос — новый `McpServer` и `WebStandardStreamableHTTPServerTransport` с JSON-ответом. Без токена — `401`. Токен: выпущенный на `/settings/access` (в базе только sha256) или `MCP_TOKEN` из env. Формованные инструменты используют те же функции `server/queries`, что и страницы, поэтому ответ совпадает с блоком UI; ссылки в `get_alerts` абсолютные, если задан `APP_URL`.

## Проверка

Контрольная точка из плана: подключить коннектор и спросить «покажи убыточные гео JAV-бандла за неделю». Ответ должен совпасть с блоком «Гео» на `/bundles/jav` с фильтром «Только убыточные». Этот сценарий фиксируется интеграционным тестом `get_pnl` против той же фикстуры.
