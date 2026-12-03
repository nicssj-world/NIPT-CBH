-- บันทึกการทำลาย (Owner 2026-12-03): the register of destroyed primary tubes. It is separate from sample storage and changes nothing else.
-- One record = the destruction date, who recorded it and one or more LN Halos numbers or ranges, kept as entered ('FROM-TO'; a single
-- number is FROM-FROM; only the 12-character base YYBYYMMDDNNN counts). A record is never rewritten or deleted: a wrong one is cancelled once,
-- with a reason, and stays in the register.
CREATE FUNCTION sample_destruction_ranges_ok(ranges text[]) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
 SELECT ranges IS NOT NULL AND array_ndims(ranges)=1 AND cardinality(ranges) BETWEEN 1 AND 100
  AND NOT EXISTS(SELECT 1 FROM unnest(ranges) r WHERE r IS NULL OR r!~'^[0-9]{2}B[0-9]{9}-[0-9]{2}B[0-9]{9}$' OR split_part(r,'-',1)>split_part(r,'-',2))
$$;
CREATE TABLE sample_destruction(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 destroyed_on date NOT NULL,
 ln_halos_ranges text[] NOT NULL CHECK(sample_destruction_ranges_ok(ln_halos_ranges)),
 note text CHECK(char_length(note)<=500),
 created_by uuid NOT NULL REFERENCES app_user,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 cancelled_by uuid REFERENCES app_user,
 cancelled_at timestamptz,
 cancel_reason text CHECK(char_length(cancel_reason)<=500),
 CONSTRAINT sample_destruction_cancel_complete CHECK(num_nulls(cancelled_by,cancelled_at,cancel_reason) IN (0,3) AND (cancel_reason IS NULL OR btrim(cancel_reason)<>''))
);
CREATE INDEX sample_destruction_by_date ON sample_destruction(destroyed_on DESC,created_at DESC);
CREATE FUNCTION sample_destruction_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.cancelled_at IS NULL AND NEW.cancelled_at IS NOT NULL
  AND (NEW.id,NEW.destroyed_on,NEW.ln_halos_ranges,NEW.note,NEW.created_by,NEW.created_at) IS NOT DISTINCT FROM (OLD.id,OLD.destroyed_on,OLD.ln_halos_ranges,OLD.note,OLD.created_by,OLD.created_at)
 THEN RETURN NEW; END IF;
 RAISE EXCEPTION 'sample_destruction is immutable: a record can only be cancelled once';
END $$;
CREATE TRIGGER sample_destruction_immutable BEFORE UPDATE OR DELETE ON sample_destruction FOR EACH ROW EXECUTE FUNCTION sample_destruction_guard();
REVOKE ALL ON sample_destruction FROM PUBLIC;
-- roles.sql repeats these grants on a fresh install.
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='app_rw') THEN
  GRANT SELECT,INSERT ON sample_destruction TO app_rw;GRANT UPDATE(cancelled_by,cancelled_at,cancel_reason) ON sample_destruction TO app_rw;
 END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='report_ro') THEN GRANT SELECT ON sample_destruction TO report_ro; END IF;
END $$;
