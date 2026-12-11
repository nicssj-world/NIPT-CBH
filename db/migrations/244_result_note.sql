-- หมายเหตุผลตรวจ (Owner 2026-12-11): after a result is issued the Lab may add a note to it; ANC sees the note in a popup before the result.
-- One note per specimen round (the round that holds the issued result). Every save is a new row and nothing is rewritten or deleted:
-- the current note is the newest row of the round; body NULL = the note was removed. Who wrote it and when is kept for every save.
CREATE TABLE result_note(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 sequence bigint GENERATED ALWAYS AS IDENTITY,
 case_id uuid NOT NULL,
 round_id uuid NOT NULL,
 body text CHECK(body IS NULL OR (btrim(body)<>'' AND char_length(body)<=1000)),
 actor_id uuid NOT NULL REFERENCES app_user,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(round_id,case_id) REFERENCES specimen_round(id,case_id)
);
CREATE INDEX result_note_by_round ON result_note(round_id,sequence DESC);
CREATE FUNCTION result_note_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'result_note is append-only: save a new note instead'; END $$;
CREATE TRIGGER result_note_immutable BEFORE UPDATE OR DELETE ON result_note FOR EACH ROW EXECUTE FUNCTION result_note_guard();
REVOKE ALL ON result_note FROM PUBLIC;
-- roles.sql repeats these grants on a fresh install.
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='app_rw') THEN
  GRANT SELECT,INSERT ON result_note TO app_rw;GRANT USAGE ON SEQUENCE result_note_sequence_seq TO app_rw;
 END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='report_ro') THEN GRANT SELECT ON result_note TO report_ro; END IF;
END $$;
