-- ส่ง OUT LAB (Owner 2026-12-23): a received sample that is sent to an outside lab. The attempt moves Ready -> SentOutLab (it leaves
-- every lab task list, which only offers Ready attempts) and can be returned SentOutLab -> Ready ("ยกเลิกส่ง OUT LAB").
-- Who marked and cancelled is kept as attempt events OUT_LAB_SET / OUT_LAB_CLEARED. SentOutLab -> Final is added by migration 247.
ALTER TABLE analytical_attempt DROP CONSTRAINT analytical_attempt_state_check;
ALTER TABLE analytical_attempt ADD CONSTRAINT analytical_attempt_state_check CHECK(state IN ('Ready','Assigned','InProgress','QcFailed','AnalysisComplete','FinalQcAccepted','Final','Superseded','Stopped','BatchCancelled','Cancelled','SentOutLab'));
ALTER TABLE attempt_event DROP CONSTRAINT attempt_event_event_type_check;
ALTER TABLE attempt_event ADD CONSTRAINT attempt_event_event_type_check CHECK(event_type IN ('URGENT_SET','URGENT_CLEARED','HOLD_SET','HOLD_RELEASED','QUEUE_OVERRIDE','STATE_CHANGED','REPEAT_ORDERED','PRINTED_ID_ASSIGNED','FAILURE_CONFIRMED','NO_CALL_SELECTED','OUT_LAB_SET','OUT_LAB_CLEARED'));

DO $$ DECLARE d text; needle constant text:='IF NEW.state<>OLD.state AND NOT ((OLD.state,NEW.state) IN ('; BEGIN
 SELECT pg_get_functiondef('p4_attempt_transition_guard()'::regprocedure) INTO d;
 IF position(needle in d)=0 THEN RAISE EXCEPTION 'OUT_LAB_TRANSITION_GUARD_SHAPE_MISMATCH'; END IF;
 d:=replace(d,needle,needle||$t$('Ready','SentOutLab'),('SentOutLab','Ready'),$t$);
 EXECUTE d;
END $$;
