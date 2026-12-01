-- ADR 0020 addendum (2026-12-01), the owner's request: the months ahead start from the current month — the whole
-- revenue +10% a month, marketing (traffic cost) +5% a month, operating expenses as they are. Only the stored scenario
-- of /forecast «На месяцы вперёд» changes (horizon and drafts are kept); nothing is deleted. Audited like a save from the page.
INSERT INTO "AuditLog" ("id", "entity", "entityId", "field", "before", "after", "reason")
SELECT 'mig_forecast_carry_20261201', 'AppSetting', 'forecast_plan', 'scenario',
       (SELECT value FROM "AppSetting" WHERE key = 'forecast_plan'),
       (COALESCE((SELECT value::jsonb FROM "AppSetting" WHERE key = 'forecast_plan' AND value ~ '^\s*\{.*\}\s*$'), '{"horizon": 6, "includeDrafts": false}'::jsonb)
         || '{"mode": "carry", "revenueGrowth": 0.1, "costGrowth": 0.05}'::jsonb)::text,
       'запрос владельца 01.12: от текущего месяца, выручка +10%/мес, маркетинг +5%/мес';

INSERT INTO "AppSetting" ("key", "value", "updatedAt")
VALUES ('forecast_plan', '{"horizon": 6, "includeDrafts": false, "mode": "carry", "revenueGrowth": 0.1, "costGrowth": 0.05}', CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO UPDATE SET "updatedAt" = CURRENT_TIMESTAMP, "value" =
  (CASE WHEN "AppSetting"."value" ~ '^\s*\{.*\}\s*$' THEN "AppSetting"."value"::jsonb ELSE '{"horizon": 6, "includeDrafts": false}'::jsonb END
   || '{"mode": "carry", "revenueGrowth": 0.1, "costGrowth": 0.05}'::jsonb)::text;
