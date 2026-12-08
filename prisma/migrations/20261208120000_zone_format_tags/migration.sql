-- Zones whose name carries the format as a short tag after the site prefix ("Gayxhub_POP",
-- "JW_POP_hard", "JW_NTV_A", "HS_InPP") were stored as OTHER: normalizeFormat did not read the tag
-- (fixed in src/server/ingest/normalize.ts). Reclassify the zones and their stored days; nothing is deleted.
UPDATE "Zone" SET format = 'POPUNDER'::"AdFormat" WHERE format = 'OTHER' AND name ~* '(^|[^a-z])pop([^a-z]|$)';
UPDATE "Zone" SET format = 'NATIVE'::"AdFormat" WHERE format = 'OTHER' AND name ~* '(^|[^a-z])ntv([^a-z]|$)';
UPDATE "Zone" SET format = 'INPAGEPUSH'::"AdFormat" WHERE format = 'OTHER' AND name ~* '(^|[^a-z])inpp([^a-z]|$)';
UPDATE "FactRevenueZone" f SET format = z.format FROM "Zone" z WHERE z.id = f."zoneId" AND f.format = 'OTHER' AND z.format <> 'OTHER';
