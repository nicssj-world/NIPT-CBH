-- ส่ง OUT LAB (Owner 2026-12-23): a sample sent to an outside lab has no Run, Sequencing or QC of ours. Its returned PDF is the
-- analysis evidence, exactly as a confirmed HALOS row is (migration 220): the result review binds to the outside-lab attempt itself
-- (out_lab), the release needs the same certifier, gate and consent authority, and the certified release moves the attempt
-- SentOutLab -> Final ("ออกผลแล้ว"), the same moment as every other result. (The plan's separate link-mode migration was not needed.)
ALTER TABLE result_qc5_review ADD COLUMN out_lab boolean NOT NULL DEFAULT false;
ALTER TABLE result_qc5_review DROP CONSTRAINT result_qc5_evidence_class;
ALTER TABLE result_qc5_review ADD CONSTRAINT result_qc5_evidence_class CHECK(
 (out_lab AND halos_row_id IS NULL AND no_call_event_id IS NULL AND bench_review_id IS NULL AND pool_id IS NULL AND dnb_id IS NULL AND sequencing_id IS NULL) OR
 (NOT out_lab AND (
 (halos_row_id IS NOT NULL AND no_call_event_id IS NULL AND bench_review_id IS NULL AND pool_id IS NULL AND dnb_id IS NULL AND sequencing_id IS NULL) OR
 (halos_row_id IS NULL AND (
  (no_call_event_id IS NOT NULL AND bench_review_id IS NULL AND pool_id IS NULL AND dnb_id IS NULL AND sequencing_id IS NULL) OR
  (no_call_event_id IS NULL AND ((bench_review_id IS NULL AND pool_id IS NOT NULL AND dnb_id IS NOT NULL AND sequencing_id IS NOT NULL) OR
   (bench_review_id IS NOT NULL AND pool_id IS NULL AND dnb_id IS NULL AND sequencing_id IS NULL))))))));

-- The review of an outside-lab PDF is current while its attempt is the current round's latest, still with the outside lab (or Final
-- through this release), the PDF values were confirmed by the reviewer, consent stands and the reviewer holds certifier authority.
CREATE FUNCTION out_lab_qc5_valid(q result_qc5_review) RETURNS boolean LANGUAGE sql STABLE
SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT q.out_lab AND q.halos_row_id IS NULL AND q.no_call_event_id IS NULL AND q.bench_review_id IS NULL AND q.pool_id IS NULL AND q.dnb_id IS NULL AND q.sequencing_id IS NULL
 AND EXISTS(SELECT 1 FROM result_report_version v JOIN result_review w ON w.id=q.review_id AND w.version_id=v.id
  JOIN analytical_attempt a ON a.id=v.attempt_id JOIN nipt_case c ON c.id=v.case_id
  WHERE v.id=q.version_id AND v.attempt_id=q.attempt_id AND v.sha256=q.report_sha256 AND w.values_match_pdf AND v.kind='RESULT'
  AND v.state IN ('Linked','ValidationBlocked','PendingCertification','CertifiedReleased')
  AND a.state IN ('SentOutLab','Final') AND c.current_round_id=a.round_id AND c.registration_origin<>'HISTORICAL'
  AND a.attempt_number=(SELECT max(x.attempt_number) FROM analytical_attempt x WHERE x.round_id=a.round_id)
  AND EXISTS(SELECT 1 FROM attempt_event e WHERE e.attempt_id=a.id AND e.event_type='OUT_LAB_SET')
  AND NOT EXISTS(SELECT 1 FROM eqa_case e WHERE e.case_id=c.id)
  AND NOT EXISTS(SELECT 1 FROM p2_revocation r WHERE r.case_id=c.id)
  AND p2_consent_latest_decision(a.round_id) IS DISTINCT FROM 'Declined')
 AND EXISTS(SELECT 1 FROM app_user u JOIN role_assignment a ON a.user_id=u.id WHERE u.id=q.reviewer_id AND u.enabled
  AND (a.role IN ('APP_ADMIN','LAB_STAFF') OR (a.role='LAB_CERTIFIER' AND a.approved_by IS NOT NULL))
  AND a.effective_from<=now() AND (a.expires_at IS NULL OR a.expires_at>now()))
$$;

DO $$ DECLARE d text; BEGIN
 SELECT pg_get_functiondef('p5_qc5_guard()'::regprocedure) INTO d;
 IF position('HALOS_CURRENT_REPORT_REVIEW_REQUIRED' in d)=0 THEN RAISE EXCEPTION 'OUT_LAB_QC5_GUARD_SHAPE_MISMATCH'; END IF;
 d:=regexp_replace(d,'BEGIN',$body$BEGIN
 IF NEW.out_lab THEN
  IF out_lab_qc5_valid(NEW) IS DISTINCT FROM true THEN RAISE EXCEPTION 'OUT_LAB_RESULT_REVIEW_REQUIRED'; END IF;
  RETURN NEW;
 END IF;
$body$); EXECUTE d;
END $$;

DO $$ DECLARE d text; BEGIN
 SELECT pg_get_functiondef('p5_operational_release_guard()'::regprocedure) INTO d;
 IF position('HALOS_CURRENT_REPORT_RELEASE_REQUIRED' in d)=0 THEN RAISE EXCEPTION 'OUT_LAB_RELEASE_GUARD_SHAPE_MISMATCH'; END IF;
 d:=regexp_replace(d,'BEGIN',$body$BEGIN
 IF TG_OP='INSERT' AND EXISTS(SELECT 1 FROM result_qc5_review WHERE version_id=NEW.version_id AND out_lab) THEN
  IF NEW.synthetic OR NOT nipt_operational_enabled()
  OR NOT EXISTS(SELECT 1 FROM result_report_version v JOIN result_qc5_review q ON q.version_id=v.id JOIN analytical_attempt a ON a.id=v.attempt_id
   WHERE v.id=NEW.version_id AND v.case_id=NEW.case_id AND v.round_id=NEW.round_id
   AND v.state='CertifiedReleased' AND NOT v.synthetic AND a.state='SentOutLab' AND out_lab_qc5_valid(q))
  OR NOT EXISTS(SELECT 1 FROM result_gate_evaluation g WHERE g.version_id=NEW.version_id AND g.eligible AND g.outcome='CERTIFIED_RELEASED' AND g.actor_id=NEW.certified_by)
  OR NOT EXISTS(SELECT 1 FROM role_assignment a JOIN app_user u ON u.id=a.user_id WHERE a.user_id=NEW.certified_by AND u.enabled
   AND (a.role IN ('APP_ADMIN','LAB_STAFF') OR (a.role='LAB_CERTIFIER' AND a.approved_by IS NOT NULL))
   AND a.effective_from<=now() AND (a.expires_at IS NULL OR a.expires_at>now()))
  THEN RAISE EXCEPTION 'OUT_LAB_RELEASE_REQUIRED'; END IF;
  RETURN NEW;
 END IF;
$body$); EXECUTE d;
END $$;

-- SentOutLab -> Final only through an active release of an outside-lab reviewed version of that attempt.
DO $$ DECLARE d text; needle constant text:='IF NEW.state<>OLD.state AND NOT ((OLD.state,NEW.state) IN ('; BEGIN
 SELECT pg_get_functiondef('p4_attempt_transition_guard()'::regprocedure) INTO d;
 IF position(needle in d)=0 THEN RAISE EXCEPTION 'OUT_LAB_TRANSITION_GUARD_SHAPE_MISMATCH'; END IF;
 d:=replace(d,needle,$t$IF OLD.state='SentOutLab' AND NEW.state='Final' THEN
  IF NOT EXISTS(SELECT 1 FROM result_release r JOIN result_report_version v ON v.id=r.version_id JOIN result_qc5_review q ON q.version_id=v.id
   WHERE v.attempt_id=NEW.id AND r.state='Active' AND r.kind='RESULT' AND v.state='CertifiedReleased' AND q.out_lab) THEN RAISE EXCEPTION 'OUT_LAB_FINAL_REQUIRES_RELEASE'; END IF;
  RETURN NEW;
 END IF;
 $t$||needle);
 EXECUTE d;
END $$;

DO $$ DECLARE d text; BEGIN
 SELECT pg_get_functiondef('p7_closed_clinical_state_guard()'::regprocedure) INTO d;
 IF position('CLINICAL_QC_ADAPTER_PENDING' in d)=0 THEN RAISE EXCEPTION 'OUT_LAB_ATTEMPT_GUARD_SHAPE_MISMATCH'; END IF;
 d:=regexp_replace(d,'BEGIN',$body$BEGIN
 IF TG_OP='UPDATE' AND OLD.state='SentOutLab' AND NEW.state='Final' THEN RETURN NEW; END IF;
$body$); EXECUTE d;
END $$;

REVOKE ALL ON FUNCTION out_lab_qc5_valid(result_qc5_review) FROM PUBLIC;
DO $$ DECLARE role_name text; BEGIN
 FOREACH role_name IN ARRAY ARRAY['app_rw','worker_rw'] LOOP
  IF EXISTS(SELECT FROM pg_roles WHERE rolname=role_name) THEN
   EXECUTE format('GRANT EXECUTE ON FUNCTION out_lab_qc5_valid(result_qc5_review) TO %I',role_name);
  END IF;
 END LOOP;
END $$;
