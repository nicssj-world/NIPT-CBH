-- ส่ง OUT LAB + Re-Sampling (review 2026-12-23): ordering a new specimen while the sample is at the outside lab stops that attempt,
-- like Ready/Assigned/InProgress attempts (packages/lab/intake.ts orderRedraw). Without this the old round kept a SentOutLab attempt
-- for ever and "ยกเลิกส่ง OUT LAB" could move it back to Ready inside a RedrawRequested round.
DO $$ DECLARE d text; needle constant text:=$n$('Ready','SentOutLab'),('SentOutLab','Ready'),$n$; BEGIN
 SELECT pg_get_functiondef('p4_attempt_transition_guard()'::regprocedure) INTO d;
 IF position(needle in d)=0 THEN RAISE EXCEPTION 'OUT_LAB_RESAMPLING_GUARD_SHAPE_MISMATCH'; END IF;
 d:=replace(d,needle,needle||$t$('SentOutLab','Stopped'),$t$);
 EXECUTE d;
END $$;
