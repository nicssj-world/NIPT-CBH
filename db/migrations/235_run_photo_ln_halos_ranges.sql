-- Tube photos whose tubes are not consecutive (Owner 2026-12-01): one photo may state several LN Halos numbers or ranges, e.g.
-- 26B261130235-26B261130242, 26B261130250 and 26B261130255. ln_halos_ranges holds them as 'FROM-TO' (a single tube is FROM-FROM), and only when
-- there are two or more; ln_halos_from / ln_halos_to stay the lowest and highest number (the envelope), so a photo with one range is stored exactly
-- as before (ln_halos_ranges NULL) and the migration 232 checks and index still apply. A photo covers a sample only when one of its ranges does.
-- Forward-only and additive: no existing row changes.
ALTER TABLE run_photo ADD COLUMN ln_halos_ranges text[];
CREATE FUNCTION run_photo_ln_halos_ranges_ok(ranges text[],lo text,hi text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
 SELECT ranges IS NULL OR (lo IS NOT NULL AND array_ndims(ranges)=1 AND cardinality(ranges) BETWEEN 2 AND 100
  AND NOT EXISTS(SELECT 1 FROM unnest(ranges) r WHERE r IS NULL OR r!~'^[0-9]{2}B[0-9]{9}-[0-9]{2}B[0-9]{9}$' OR split_part(r,'-',1)>split_part(r,'-',2))
  AND (SELECT min(split_part(r,'-',1)) FROM unnest(ranges) r)=lo AND (SELECT max(split_part(r,'-',2)) FROM unnest(ranges) r)=hi)
$$;
ALTER TABLE run_photo ADD CONSTRAINT run_photo_ln_halos_ranges_valid CHECK(run_photo_ln_halos_ranges_ok(ln_halos_ranges,ln_halos_from,ln_halos_to));
