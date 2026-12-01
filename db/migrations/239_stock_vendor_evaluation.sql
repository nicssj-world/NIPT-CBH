-- ประเมินผู้ขาย "เหมือน BM ทุกอย่าง" (Owner 2026-12-01): port of Stock-BM 202609250002 (versioned policy, 8 weighted criteria),
-- 202609250003 (signer positions and signatures, annual evaluation revisions with frozen snapshots, LABCBH scoring) and
-- 202610140001 (narrative optional, follow-up register opened by a failed report). Rules, numbers and wording are BM's.
-- NIPT differences: LAB_STAFF does what BM leaves to its Admin (Owner 2026-12-01); users are app_user (username in place of the
-- E-Phis id); the policy seed note names NIPT; error codes instead of English text.

-- ── Policy ─────────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE stock_vendor_evaluation_policy(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 version text NOT NULL UNIQUE CHECK(nullif(btrim(version),'') IS NOT NULL AND char_length(version)<=60),
 status text NOT NULL DEFAULT 'proposed' CHECK(status IN ('proposed','approved','retired')),
 effective_from_fiscal_year integer NOT NULL CHECK(effective_from_fiscal_year BETWEEN 2500 AND 3000),
 effective_to_fiscal_year integer CHECK(effective_to_fiscal_year BETWEEN 2500 AND 3000 AND effective_to_fiscal_year>=effective_from_fiscal_year),
 pass_threshold numeric(5,2) CHECK(pass_threshold BETWEEN 0 AND 100),
 minimum_coverage_percent numeric(5,2) CHECK(minimum_coverage_percent BETWEEN 0 AND 100),
 coverage_start_date date NOT NULL,
 note text CHECK(char_length(note)<=2000),
 approved_at timestamptz, approved_by uuid REFERENCES app_user, approved_by_name_snapshot text,
 created_at timestamptz NOT NULL DEFAULT now(), created_by uuid REFERENCES app_user,
 updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid REFERENCES app_user,
 CONSTRAINT stock_vendor_evaluation_policy_approval CHECK(
  (status='approved' AND pass_threshold IS NOT NULL AND minimum_coverage_percent IS NOT NULL AND approved_at IS NOT NULL AND approved_by IS NOT NULL AND nullif(btrim(coalesce(approved_by_name_snapshot,'')),'') IS NOT NULL)
  OR (status='proposed' AND approved_at IS NULL AND approved_by IS NULL AND approved_by_name_snapshot IS NULL)
  OR (status='retired' AND approved_at IS NOT NULL AND approved_by IS NOT NULL AND nullif(btrim(coalesce(approved_by_name_snapshot,'')),'') IS NOT NULL))
);
CREATE TABLE stock_vendor_evaluation_policy_criterion(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 policy_id uuid NOT NULL REFERENCES stock_vendor_evaluation_policy,
 criterion_code text NOT NULL CHECK(criterion_code IN ('delivery_completeness','shelf_life','product_packaging','documentation','item_correctness','cold_chain','complaint_performance','corrective_action')),
 display_order integer NOT NULL CHECK(display_order BETWEEN 1 AND 8),
 label text NOT NULL CHECK(nullif(btrim(label),'') IS NOT NULL),
 weight numeric(5,2) CHECK(weight>0 AND weight<=100),
 evidence_definition text NOT NULL, calculation_definition text NOT NULL, na_definition text NOT NULL,
 UNIQUE(policy_id,criterion_code), UNIQUE(policy_id,display_order)
);
-- Approved or retired policies, and their criteria, are frozen. The one change an approved policy allows: its last fiscal year moves
-- earlier when a newer policy takes over.
CREATE FUNCTION stock_guard_evaluation_policy() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_OP='UPDATE' AND OLD.status='approved' AND NEW.status='approved' AND NEW.effective_to_fiscal_year IS NOT NULL
    AND (OLD.effective_to_fiscal_year IS NULL OR NEW.effective_to_fiscal_year<OLD.effective_to_fiscal_year)
    AND (to_jsonb(NEW)-'effective_to_fiscal_year'-'updated_at'-'updated_by')=(to_jsonb(OLD)-'effective_to_fiscal_year'-'updated_at'-'updated_by') THEN RETURN NEW; END IF;
 IF OLD.status<>'proposed' THEN RAISE EXCEPTION 'STOCK_POLICY_FROZEN'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER stock_vendor_evaluation_policy_guard BEFORE UPDATE OR DELETE ON stock_vendor_evaluation_policy FOR EACH ROW EXECUTE FUNCTION stock_guard_evaluation_policy();
CREATE FUNCTION stock_guard_evaluation_policy_criterion() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.stock_vendor_evaluation_policy p WHERE p.id=coalesce(NEW.policy_id,OLD.policy_id) AND p.status='proposed') THEN RAISE EXCEPTION 'STOCK_POLICY_FROZEN'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER stock_vendor_evaluation_policy_criterion_guard BEFORE INSERT OR UPDATE OR DELETE ON stock_vendor_evaluation_policy_criterion FOR EACH ROW EXECUTE FUNCTION stock_guard_evaluation_policy_criterion();

-- BM's VE-POLICY-V1 numbers (pass 80%, minimum coverage 80%, from fiscal year 2569, weights 20/15/10/10/15/15/10/5), seeded as a
-- PROPOSAL: someone with the stock role approves it, which records who and freezes it. No score is official before that.
WITH seeded AS (
 INSERT INTO stock_vendor_evaluation_policy(version,status,effective_from_fiscal_year,pass_threshold,minimum_coverage_percent,coverage_start_date,note)
 VALUES('VE-POLICY-V1','proposed',2569,80,80,DATE '2026-09-23','ตัวเลขตามนโยบาย VE-POLICY-V1 ของ Stock-BM (มาจาก LABCBH-Stock อนุมัติ 23 ก.ย. 2569) · รอผู้รับผิดชอบของ NIPT อนุมัติ')
 RETURNING id)
INSERT INTO stock_vendor_evaluation_policy_criterion(policy_id,criterion_code,display_order,label,weight,evidence_definition,calculation_definition,na_definition)
SELECT seeded.id,c.code,c.display_order,c.label,c.weight,c.evidence_definition,c.calculation_definition,c.na_definition FROM seeded CROSS JOIN (VALUES
 ('delivery_completeness',1,'การส่งมอบ / ความครบถ้วน',20,'รายการใน Invoice ที่ถึงสถานะสิ้นสุด (รับครบ หรือปิดแบบรับไม่ครบ) ในปีงบประมาณ','รายการที่รับครบเป็นตัวตั้ง รายการทั้งหมดของ Invoice ที่สิ้นสุดแล้วเป็นตัวหาร','ไม่มี Invoice ที่ถึงสถานะสิ้นสุดในปีงบประมาณ'),
 ('shelf_life',2,'อายุสินค้า ณ วันที่รับ',15,'รายการรับเข้าที่มีวันหมดอายุ ตรวจตามเกณฑ์อายุคงเหลือ (TOR) ณ วันที่รับ','รายการที่ผ่านเกณฑ์ TOR เป็นตัวตั้ง รายการที่มีวันหมดอายุเป็นตัวหาร','ไม่มีหลักฐานวันหมดอายุของรายการรับเข้า'),
 ('product_packaging',3,'สภาพสินค้า / บรรจุภัณฑ์',10,'ผลตรวจรับที่บันทึกแล้ว','ผลปกติเป็นตัวตั้ง ผลตรวจรับที่บันทึกแล้วเป็นตัวหาร','ไม่มีผลตรวจรับที่บันทึกแล้ว'),
 ('documentation',4,'เอกสารประกอบ',10,'ผลตรวจรับที่บันทึกแล้ว','เอกสารครบเป็นตัวตั้ง ผลตรวจรับที่บันทึกแล้วเป็นตัวหาร','ไม่มีผลตรวจรับที่บันทึกแล้ว'),
 ('item_correctness',5,'ความถูกต้องของรายการ',15,'ผลตรวจรับที่บันทึกแล้ว','รายการถูกต้องเป็นตัวตั้ง ผลตรวจรับที่บันทึกแล้วเป็นตัวหาร','ไม่มีผลตรวจรับที่บันทึกแล้ว'),
 ('cold_chain',6,'การควบคุมอุณหภูมิ',15,'ผลตรวจรับของสินค้าที่ต้องควบคุมอุณหภูมิ','สภาพอุณหภูมิเหมาะสมเป็นตัวตั้ง ผลตรวจรับที่ต้องควบคุมอุณหภูมิเป็นตัวหาร','ผู้ขายไม่มีสินค้าที่ต้องควบคุมอุณหภูมิ'),
 ('complaint_performance',7,'ข้อร้องเรียน / ปัญหา',10,'ผลตรวจรับที่บันทึกแล้ว และจำนวนข้อร้องเรียนที่บันทึกด้วยมือแยกต่างหาก','ผลตรวจรับที่ไม่มีข้อร้องเรียนเป็นตัวตั้ง ผลตรวจรับที่บันทึกแล้วเป็นตัวหาร','ไม่มีผลตรวจรับที่บันทึกแล้ว'),
 ('corrective_action',8,'การแก้ไขปัญหา',5,'ปัญหาทุกประเภทและทุกแหล่งที่มา ยกเว้นรายการที่ถูกยกเลิก','ปัญหาที่แก้ไขแล้วเป็นตัวตั้ง ปัญหาที่ไม่ถูกยกเลิกทั้งหมดเป็นตัวหาร','ผู้ขายไม่มีปัญหาที่ไม่ถูกยกเลิก')
) AS c(code,display_order,label,weight,evidence_definition,calculation_definition,na_definition);

-- The policy that applies to a fiscal year: an approved one if there is one, otherwise the newest proposal.
CREATE FUNCTION stock_policy_for_fiscal_year(p_fy integer) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT id FROM public.stock_vendor_evaluation_policy WHERE status IN ('proposed','approved') AND effective_from_fiscal_year<=p_fy AND coalesce(effective_to_fiscal_year,3000)>=p_fy
 ORDER BY (status='approved') DESC,created_at DESC LIMIT 1
$$;

CREATE FUNCTION stock_save_policy_proposal(p_actor uuid,p_policy_id uuid,p_policy jsonb,p_criteria jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_row public.stock_vendor_evaluation_policy; v_template uuid; v_item jsonb;
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 IF p_policy IS NULL OR jsonb_typeof(p_policy)<>'object' OR p_criteria IS NULL OR jsonb_typeof(p_criteria)<>'array' THEN RAISE EXCEPTION 'STOCK_POLICY_INPUT_INVALID'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_policy) k WHERE k NOT IN ('version','effectiveFromFiscalYear','effectiveToFiscalYear','passThreshold','minimumCoveragePercent','coverageStartDate','note')) THEN RAISE EXCEPTION 'STOCK_POLICY_INPUT_INVALID'; END IF;
 IF jsonb_array_length(p_criteria)<>8 THEN RAISE EXCEPTION 'STOCK_POLICY_CRITERIA_INCOMPLETE'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_criteria) i WHERE EXISTS(SELECT 1 FROM jsonb_object_keys(i) k WHERE k NOT IN ('criterionCode','weight'))) THEN RAISE EXCEPTION 'STOCK_POLICY_INPUT_INVALID'; END IF;
 IF (SELECT count(DISTINCT i->>'criterionCode') FROM jsonb_array_elements(p_criteria) i)<>8 THEN RAISE EXCEPTION 'STOCK_POLICY_CRITERIA_INCOMPLETE'; END IF;
 IF (SELECT sum((i->>'weight')::numeric) FROM jsonb_array_elements(p_criteria) i) IS DISTINCT FROM 100::numeric THEN RAISE EXCEPTION 'STOCK_POLICY_WEIGHT_TOTAL'; END IF;
 IF p_policy_id IS NULL THEN
  -- Definitions come from the first policy ever created (the seed).
  SELECT id INTO v_template FROM public.stock_vendor_evaluation_policy ORDER BY created_at,id LIMIT 1;
  INSERT INTO public.stock_vendor_evaluation_policy(version,status,effective_from_fiscal_year,effective_to_fiscal_year,pass_threshold,minimum_coverage_percent,coverage_start_date,note,created_by,updated_by)
  VALUES(nullif(btrim(p_policy->>'version'),''),'proposed',(p_policy->>'effectiveFromFiscalYear')::integer,nullif(p_policy->>'effectiveToFiscalYear','')::integer,
   (p_policy->>'passThreshold')::numeric,(p_policy->>'minimumCoveragePercent')::numeric,(p_policy->>'coverageStartDate')::date,nullif(btrim(coalesce(p_policy->>'note','')),''),p_actor,p_actor) RETURNING * INTO v_row;
  INSERT INTO public.stock_vendor_evaluation_policy_criterion(policy_id,criterion_code,display_order,label,weight,evidence_definition,calculation_definition,na_definition)
  SELECT v_row.id,base.criterion_code,base.display_order,base.label,(i->>'weight')::numeric,base.evidence_definition,base.calculation_definition,base.na_definition
  FROM jsonb_array_elements(p_criteria) i JOIN public.stock_vendor_evaluation_policy_criterion base ON base.policy_id=v_template AND base.criterion_code=i->>'criterionCode';
  IF (SELECT count(*) FROM public.stock_vendor_evaluation_policy_criterion WHERE policy_id=v_row.id)<>8 THEN RAISE EXCEPTION 'STOCK_POLICY_CRITERIA_INCOMPLETE'; END IF;
 ELSE
  SELECT * INTO v_row FROM public.stock_vendor_evaluation_policy WHERE id=p_policy_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_POLICY_NOT_FOUND'; END IF;
  IF v_row.status<>'proposed' THEN RAISE EXCEPTION 'STOCK_POLICY_FROZEN'; END IF;
  UPDATE public.stock_vendor_evaluation_policy SET version=nullif(btrim(p_policy->>'version'),''),effective_from_fiscal_year=(p_policy->>'effectiveFromFiscalYear')::integer,
   effective_to_fiscal_year=nullif(p_policy->>'effectiveToFiscalYear','')::integer,pass_threshold=(p_policy->>'passThreshold')::numeric,
   minimum_coverage_percent=(p_policy->>'minimumCoveragePercent')::numeric,coverage_start_date=(p_policy->>'coverageStartDate')::date,
   note=nullif(btrim(coalesce(p_policy->>'note','')),''),updated_at=now(),updated_by=p_actor WHERE id=p_policy_id RETURNING * INTO v_row;
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_criteria) LOOP
   UPDATE public.stock_vendor_evaluation_policy_criterion SET weight=(v_item->>'weight')::numeric WHERE policy_id=v_row.id AND criterion_code=v_item->>'criterionCode';
   IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_POLICY_CRITERIA_INCOMPLETE'; END IF;
  END LOOP;
 END IF;
 PERFORM public.stock_write_audit(p_actor,'vendor.policy.save','stock-vendor-evaluation-policy',v_row.id,jsonb_build_object('version',v_row.version));
 RETURN v_row.id;
END $$;

CREATE FUNCTION stock_approve_policy(p_actor uuid,p_policy_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_row public.stock_vendor_evaluation_policy; v_name text;
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 SELECT * INTO v_row FROM public.stock_vendor_evaluation_policy WHERE id=p_policy_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_POLICY_NOT_FOUND'; END IF;
 IF v_row.status<>'proposed' THEN RAISE EXCEPTION 'STOCK_POLICY_NOT_PROPOSED'; END IF;
 IF v_row.pass_threshold IS NULL OR v_row.minimum_coverage_percent IS NULL
    OR (SELECT count(*) FROM public.stock_vendor_evaluation_policy_criterion c WHERE c.policy_id=v_row.id AND c.weight IS NOT NULL)<>8
    OR (SELECT sum(c.weight) FROM public.stock_vendor_evaluation_policy_criterion c WHERE c.policy_id=v_row.id) IS DISTINCT FROM 100::numeric THEN RAISE EXCEPTION 'STOCK_POLICY_INCOMPLETE'; END IF;
 -- A newer policy takes over from its first year: the approved policy it follows ends the year before. Final reports keep their policy.
 UPDATE public.stock_vendor_evaluation_policy o SET effective_to_fiscal_year=v_row.effective_from_fiscal_year-1,updated_at=now(),updated_by=p_actor
  WHERE o.id<>v_row.id AND o.status='approved' AND o.effective_from_fiscal_year<v_row.effective_from_fiscal_year AND coalesce(o.effective_to_fiscal_year,3000)>=v_row.effective_from_fiscal_year
   AND (v_row.effective_to_fiscal_year IS NULL OR (o.effective_to_fiscal_year IS NOT NULL AND o.effective_to_fiscal_year<=v_row.effective_to_fiscal_year));
 IF EXISTS(SELECT 1 FROM public.stock_vendor_evaluation_policy o WHERE o.id<>v_row.id AND o.status='approved'
   AND o.effective_from_fiscal_year<=coalesce(v_row.effective_to_fiscal_year,3000) AND coalesce(o.effective_to_fiscal_year,3000)>=v_row.effective_from_fiscal_year) THEN RAISE EXCEPTION 'STOCK_POLICY_OVERLAP'; END IF;
 SELECT display_name INTO v_name FROM public.app_user WHERE id=p_actor;
 UPDATE public.stock_vendor_evaluation_policy SET status='approved',approved_at=now(),approved_by=p_actor,approved_by_name_snapshot=coalesce(v_name,'ผู้ดูแลระบบ'),updated_at=now(),updated_by=p_actor WHERE id=p_policy_id;
 PERFORM public.stock_write_audit(p_actor,'vendor.policy.approve','stock-vendor-evaluation-policy',p_policy_id,jsonb_build_object('version',v_row.version));
END $$;

-- ── Signers: position and a drawn / uploaded PNG signature per user ─────────────────────────────────────────────────
-- A signature is a personal credential: the web role cannot read the table; only definer functions copy it into a final report.
CREATE TABLE stock_user_signer(
 user_id uuid PRIMARY KEY REFERENCES app_user,
 position_title text CHECK(position_title IS NULL OR length(btrim(position_title)) BETWEEN 1 AND 200),
 signature_png text CHECK(signature_png IS NULL OR (signature_png ~ '^data:image/png;base64,[A-Za-z0-9+/]+=*$' AND length(signature_png)<=400000)),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION stock_set_user_position(p_actor uuid,p_user uuid,p_position text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_position text:=nullif(btrim(coalesce(p_position,'')),'');
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 IF NOT public.stock_is_actor(p_user) THEN RAISE EXCEPTION 'STOCK_USER_NOT_FOUND'; END IF;
 IF v_position IS NOT NULL AND length(v_position)>200 THEN RAISE EXCEPTION 'STOCK_POSITION_INVALID'; END IF;
 INSERT INTO public.stock_user_signer(user_id,position_title,updated_at) VALUES(p_user,v_position,now())
 ON CONFLICT(user_id) DO UPDATE SET position_title=excluded.position_title,updated_at=now();
 PERFORM public.stock_write_audit(p_actor,'user.position.set','stock-user-signer',p_user,jsonb_build_object('position',v_position));
END $$;
CREATE FUNCTION stock_save_user_signature(p_actor uuid,p_png text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 IF p_png IS NULL OR p_png!~'^data:image/png;base64,[A-Za-z0-9+/]+=*$' OR length(p_png)>400000 THEN RAISE EXCEPTION 'STOCK_SIGNATURE_INVALID'; END IF;
 -- It is copied into an official report, so it must really be a PNG.
 BEGIN
  IF encode(substring(decode(substr(p_png,length('data:image/png;base64,')+1),'base64') FROM 1 FOR 8),'hex')<>'89504e470d0a1a0a' THEN RAISE EXCEPTION 'STOCK_SIGNATURE_INVALID'; END IF;
 EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'STOCK_SIGNATURE_INVALID';
 END;
 INSERT INTO public.stock_user_signer(user_id,signature_png,updated_at) VALUES(p_actor,p_png,now()) ON CONFLICT(user_id) DO UPDATE SET signature_png=excluded.signature_png,updated_at=now();
 PERFORM public.stock_write_audit(p_actor,'user.signature.save','stock-user-signer',p_actor,'{}'::jsonb);
END $$;
CREATE FUNCTION stock_clear_user_signature(p_actor uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 UPDATE public.stock_user_signer SET signature_png=NULL,updated_at=now() WHERE user_id=p_actor;
 PERFORM public.stock_write_audit(p_actor,'user.signature.clear','stock-user-signer',p_actor,'{}'::jsonb);
END $$;
-- The signer record of one user without the image: whether a signature is on file, and the position.
CREATE FUNCTION stock_my_signer(p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 RETURN coalesce((SELECT jsonb_build_object('position',position_title,'hasSignature',signature_png IS NOT NULL,'signaturePng',signature_png) FROM public.stock_user_signer WHERE user_id=p_actor),
  jsonb_build_object('position',NULL,'hasSignature',false,'signaturePng',NULL));
END $$;
-- Stock users with their position (for the three signature slots and for follow-up owners).
CREATE FUNCTION stock_list_signers(p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',u.id,'name',u.display_name,'username',u.username,'position',s.position_title,'hasSignature',coalesce(s.signature_png IS NOT NULL,false)) ORDER BY u.display_name)
  FROM public.app_user u LEFT JOIN public.stock_user_signer s ON s.user_id=u.id WHERE public.stock_is_actor(u.id)),'[]'::jsonb);
END $$;
CREATE FUNCTION stock_signatory_snapshot(p_user uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_name text; v_username text; v_position text;
BEGIN
 IF NOT public.stock_is_actor(p_user) THEN RAISE EXCEPTION 'STOCK_SIGNER_INACTIVE'; END IF;
 SELECT u.display_name,u.username,s.position_title INTO v_name,v_username,v_position FROM public.app_user u LEFT JOIN public.stock_user_signer s ON s.user_id=u.id WHERE u.id=p_user;
 IF v_position IS NULL THEN RAISE EXCEPTION 'STOCK_SIGNER_POSITION_REQUIRED'; END IF;
 RETURN jsonb_build_object('id',p_user,'name',v_name,'position',v_position,'username',v_username);
END $$;

-- ── Annual evaluation ──────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE stock_vendor_annual_evaluation(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 vendor_id uuid NOT NULL REFERENCES stock_vendor,
 fiscal_year integer NOT NULL CHECK(fiscal_year BETWEEN 2500 AND 3000),
 current_final_revision_id uuid,
 created_at timestamptz NOT NULL DEFAULT now(),
 created_by uuid NOT NULL REFERENCES app_user,
 UNIQUE(vendor_id,fiscal_year)
);
CREATE TABLE stock_vendor_annual_revision(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 evaluation_id uuid NOT NULL REFERENCES stock_vendor_annual_evaluation,
 revision_number integer NOT NULL CHECK(revision_number>0),
 supersedes_revision_id uuid REFERENCES stock_vendor_annual_revision,
 policy_id uuid NOT NULL REFERENCES stock_vendor_evaluation_policy,
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','final')),
 evidence_snapshot jsonb NOT NULL,
 evidence_hash text NOT NULL CHECK(evidence_hash ~ '^[0-9a-f]{32}$'),
 frozen_snapshot jsonb,
 report_fiscal_year integer, report_sequence integer CHECK(report_sequence>0), report_number text UNIQUE,
 judgment_summary text CHECK(char_length(judgment_summary)<=4000), strengths text CHECK(char_length(strengths)<=4000),
 risks_concerns text CHECK(char_length(risks_concerns)<=4000), recommendations text CHECK(char_length(recommendations)<=4000),
 evaluator_id uuid REFERENCES app_user, evaluator_name_snapshot text, evaluator_position_snapshot text, evaluator_signature text,
 reviewer_id uuid REFERENCES app_user, reviewer_name_snapshot text, reviewer_position_snapshot text, reviewer_signature text,
 approver_id uuid REFERENCES app_user, approver_name_snapshot text, approver_position_snapshot text, approver_signature text,
 finalized_at timestamptz, finalized_by uuid REFERENCES app_user,
 created_at timestamptz NOT NULL DEFAULT now(), created_by uuid NOT NULL REFERENCES app_user,
 updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid REFERENCES app_user,
 UNIQUE(evaluation_id,revision_number), UNIQUE(report_fiscal_year,report_sequence),
 -- BM 202610140001: the four narrative fields are optional; signers, signatures and the frozen snapshot are not.
 CONSTRAINT stock_vendor_annual_revision_state CHECK(
  (status='draft' AND frozen_snapshot IS NULL AND report_fiscal_year IS NULL AND report_sequence IS NULL AND report_number IS NULL AND finalized_at IS NULL AND finalized_by IS NULL
   AND evaluator_signature IS NULL AND reviewer_signature IS NULL AND approver_signature IS NULL)
  OR (status='final' AND frozen_snapshot IS NOT NULL AND report_fiscal_year IS NOT NULL AND report_sequence IS NOT NULL AND report_number IS NOT NULL AND finalized_at IS NOT NULL AND finalized_by IS NOT NULL
   AND evaluator_id IS NOT NULL AND evaluator_name_snapshot IS NOT NULL AND evaluator_position_snapshot IS NOT NULL AND evaluator_signature LIKE 'data:image/png;base64,%'
   AND reviewer_id IS NOT NULL AND reviewer_name_snapshot IS NOT NULL AND reviewer_position_snapshot IS NOT NULL AND reviewer_signature LIKE 'data:image/png;base64,%'
   AND approver_id IS NOT NULL AND approver_name_snapshot IS NOT NULL AND approver_position_snapshot IS NOT NULL AND approver_signature LIKE 'data:image/png;base64,%'))
);
CREATE UNIQUE INDEX stock_vendor_annual_revision_one_draft ON stock_vendor_annual_revision(evaluation_id) WHERE status='draft';
ALTER TABLE stock_vendor_annual_evaluation ADD CONSTRAINT stock_vendor_annual_evaluation_final FOREIGN KEY(current_final_revision_id) REFERENCES stock_vendor_annual_revision(id);
-- A finalized report is a record: it cannot be edited or deleted; a change is a new revision.
CREATE FUNCTION stock_guard_annual_revision() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF TG_OP='DELETE' OR OLD.status='final' THEN RAISE EXCEPTION 'STOCK_ANNUAL_REVISION_IMMUTABLE'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER stock_vendor_annual_revision_guard BEFORE UPDATE OR DELETE ON stock_vendor_annual_revision FOR EACH ROW EXECUTE FUNCTION stock_guard_annual_revision();

-- Evidence: confirmed receipts of one vendor in one fiscal year (receipt date), and the vendor's non-cancelled issues of that year.
CREATE FUNCTION stock_vendor_evaluation_events(p_vendor uuid,p_fy integer) RETURNS TABLE(receipt_id uuid,event_number text,invoice_id uuid,invoice_number text,received_date date,required boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT r.id,e.event_number,i.id,i.invoice_no,r.received_date,r.received_date>=(SELECT assessment_required_from FROM public.stock_vendor_evaluation_settings)
 FROM public.stock_receipt r LEFT JOIN public.stock_invoice i ON i.id=r.invoice_id LEFT JOIN public.stock_receipt_event_number e ON e.receipt_id=r.id
 WHERE r.vendor_id=p_vendor AND r.status='confirmed' AND public.stock_fiscal_year_be(r.received_date)=p_fy
$$;
CREATE FUNCTION stock_vendor_evaluation_issues(p_vendor uuid,p_fy integer) RETURNS SETOF stock_vendor_issue
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT iss.* FROM public.stock_vendor_issue iss WHERE iss.vendor_id=p_vendor AND iss.resolution_status<>'cancelled'
  AND coalesce((SELECT public.stock_fiscal_year_be(r.received_date) FROM public.stock_receipt r WHERE r.id=iss.receipt_id),public.stock_fiscal_year_be((iss.opened_at AT TIME ZONE 'Asia/Bangkok')::date))=p_fy
$$;
-- The LABCBH evidence calculation: per criterion a numerator and a denominator; no denominator = not applicable.
CREATE FUNCTION stock_vendor_evaluation_live_snapshot(p_vendor uuid,p_fy integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_from date:=make_date(p_fy-544,10,1); v_to date:=make_date(p_fy-543,9,30); v_required date; v_vendor jsonb;
 v_completed integer; v_pending integer; v_events integer;
 n_pack integer; n_doc integer; n_item integer; n_cold integer; d_cold integer; n_comp integer; d_comp integer;
 n_ship integer; d_ship integer; n_life integer; d_life integer; n_fix integer; d_fix integer; supplementary integer;
 v_criteria jsonb; v_issues jsonb; v_receipts jsonb; v_assessments jsonb; v_invoices integer; v_open integer; v_resolved integer;
BEGIN
 SELECT assessment_required_from INTO v_required FROM public.stock_vendor_evaluation_settings;
 SELECT jsonb_build_object('id',id,'vendorCode',code,'name',name,'legalName',legal_name,'taxId',tax_id,'taxBranchCode',tax_branch_code,'address',address) INTO v_vendor FROM public.stock_vendor WHERE id=p_vendor;
 IF v_vendor IS NULL THEN RAISE EXCEPTION 'STOCK_VENDOR_NOT_FOUND'; END IF;
 SELECT count(*) INTO v_events FROM public.stock_vendor_evaluation_events(p_vendor,p_fy);
 SELECT count(a.id) FILTER(WHERE a.status='completed'),count(*) FILTER(WHERE a.id IS NULL OR a.status<>'completed') INTO v_completed,v_pending
  FROM public.stock_vendor_evaluation_events(p_vendor,p_fy) e LEFT JOIN public.stock_receipt_assessment a ON a.receipt_id=e.receipt_id WHERE e.required;
 SELECT count(*) FILTER(WHERE a.product_condition='normal'),count(*) FILTER(WHERE a.documentation='complete'),count(*) FILTER(WHERE a.item_correctness='correct'),
  count(*) FILTER(WHERE a.cold_chain_applicable AND a.cold_chain_condition='appropriate'),count(*) FILTER(WHERE a.cold_chain_applicable),count(*) FILTER(WHERE a.has_complaint IS NOT TRUE)
  INTO n_pack,n_doc,n_item,n_cold,d_cold,n_comp
  FROM public.stock_vendor_evaluation_events(p_vendor,p_fy) e JOIN public.stock_receipt_assessment a ON a.receipt_id=e.receipt_id AND a.status='completed' WHERE e.required;
 d_comp:=v_completed;
 -- 1: invoice lines of invoices that reached an end state (received in full or closed short) in the fiscal year.
 SELECT count(*) FILTER(WHERE l.closure_state='complete'),count(*) INTO n_ship,d_ship
  FROM public.stock_invoice i JOIN public.stock_invoice_line l ON l.invoice_id=i.id
  WHERE i.vendor_id=p_vendor AND i.status='closed' AND i.closed_at IS NOT NULL AND public.stock_fiscal_year_be((i.closed_at AT TIME ZONE 'Asia/Bangkok')::date)=p_fy AND l.closure_state IN ('complete','short_closed');
 -- 2: received lines with an expiry date that met the TOR remaining-shelf-life rule on the receipt date.
 SELECT count(*) FILTER(WHERE rl.tor_expiry_compliance='compliant'),count(*) INTO n_life,d_life
  FROM public.stock_vendor_evaluation_events(p_vendor,p_fy) e JOIN public.stock_receipt_line rl ON rl.receipt_id=e.receipt_id WHERE rl.expiry_date IS NOT NULL AND rl.tor_expiry_compliance<>'not_applicable';
 SELECT count(*) FILTER(WHERE resolution_status='resolved'),count(*),count(*) FILTER(WHERE resolution_status='open'),count(*) FILTER(WHERE resolution_status='resolved'),
  count(*) FILTER(WHERE source_kind='manual' AND issue_type IN ('complaint','other'))
  INTO n_fix,d_fix,v_open,v_resolved,supplementary FROM public.stock_vendor_evaluation_issues(p_vendor,p_fy);
 SELECT count(*) INTO v_invoices FROM public.stock_invoice i
  WHERE i.vendor_id=p_vendor AND public.stock_fiscal_year_be(coalesce(i.invoice_date,(i.created_at AT TIME ZONE 'Asia/Bangkok')::date))=p_fy AND i.status<>'cancelled';
 v_criteria:=jsonb_build_array(
  jsonb_build_object('criterionCode','delivery_completeness','displayOrder',1,'numerator',n_ship,'denominator',d_ship),
  jsonb_build_object('criterionCode','shelf_life','displayOrder',2,'numerator',n_life,'denominator',d_life),
  jsonb_build_object('criterionCode','product_packaging','displayOrder',3,'numerator',n_pack,'denominator',v_completed),
  jsonb_build_object('criterionCode','documentation','displayOrder',4,'numerator',n_doc,'denominator',v_completed),
  jsonb_build_object('criterionCode','item_correctness','displayOrder',5,'numerator',n_item,'denominator',v_completed),
  jsonb_build_object('criterionCode','cold_chain','displayOrder',6,'numerator',n_cold,'denominator',d_cold),
  jsonb_build_object('criterionCode','complaint_performance','displayOrder',7,'numerator',n_comp,'denominator',d_comp,'supplementaryCount',supplementary),
  jsonb_build_object('criterionCode','corrective_action','displayOrder',8,'numerator',n_fix,'denominator',d_fix));
 SELECT jsonb_agg(c||jsonb_build_object('applicable',(c->>'denominator')::integer>0,
   'percentage',CASE WHEN (c->>'denominator')::integer>0 THEN round((c->>'numerator')::numeric*100/(c->>'denominator')::numeric,2) END) ORDER BY (c->>'displayOrder')::integer)
  INTO v_criteria FROM jsonb_array_elements(v_criteria) c;
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',iss.id,'issueType',iss.issue_type,'sourceKind',iss.source_kind,'status',iss.resolution_status,'openedAt',iss.opened_at,
   'description',iss.description,'resolutionAction',iss.resolution_action,'resolutionNote',iss.resolution_note,'resolvedAt',iss.resolved_at,
   'invoiceNumber',(SELECT invoice_no FROM public.stock_invoice WHERE id=iss.invoice_id),'eventNumber',(SELECT event_number FROM public.stock_receipt_event_number WHERE receipt_id=iss.receipt_id))
   ORDER BY iss.opened_at,iss.id),'[]'::jsonb) INTO v_issues FROM public.stock_vendor_evaluation_issues(p_vendor,p_fy) iss;
 SELECT coalesce(jsonb_agg(jsonb_build_object('eventNumber',e.event_number,'receivedDate',e.received_date,'invoiceNumber',e.invoice_number,'poNumber',NULL,
   'assessmentState',CASE WHEN NOT e.required THEN 'not_required' WHEN a.status='completed' THEN 'completed' ELSE 'pending' END) ORDER BY e.received_date,e.event_number),'[]'::jsonb)
  INTO v_receipts FROM public.stock_vendor_evaluation_events(p_vendor,p_fy) e LEFT JOIN public.stock_receipt_assessment a ON a.receipt_id=e.receipt_id;
 SELECT coalesce(jsonb_agg(jsonb_build_object('eventNumber',e.event_number,'receivedDate',e.received_date,'invoiceNumber',e.invoice_number,
   'productCondition',a.product_condition,'documentation',a.documentation,'itemCorrectness',a.item_correctness,'coldChainApplicable',a.cold_chain_applicable,
   'coldChainCondition',a.cold_chain_condition,'hasComplaint',coalesce(a.has_complaint,false),'acceptanceDecision',a.acceptance_decision,
   'note',a.note,'reasons',to_jsonb(a.reason_codes),'otherReasonDetail',a.other_reason_detail) ORDER BY e.received_date,e.event_number),'[]'::jsonb)
  INTO v_assessments FROM public.stock_vendor_evaluation_events(p_vendor,p_fy) e JOIN public.stock_receipt_assessment a ON a.receipt_id=e.receipt_id AND a.status='completed' WHERE e.required;
 RETURN jsonb_build_object('vendor',v_vendor,'fiscalYear',p_fy,
  'coverage',jsonb_build_object('startDate',greatest(v_from,v_required),'endDate',v_to,'assessmentRequiredFrom',v_required,'completed',v_completed,'pending',v_pending,
   'percentage',CASE WHEN v_completed+v_pending=0 THEN NULL ELSE round(v_completed*100.0/(v_completed+v_pending),2) END),
  'activity',jsonb_build_object('invoices',v_invoices,'receipts',v_events,'completedAssessments',v_completed,'pendingAssessments',v_pending,'openIssues',v_open,'resolvedIssues',v_resolved),
  'criteria',v_criteria,'issues',v_issues,'receipts',v_receipts,'assessments',v_assessments,'capturedAt',now());
END $$;
-- The hash ignores capturedAt only, so it changes exactly when the evidence changes.
CREATE FUNCTION stock_evidence_hash(p_snapshot jsonb) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public,pg_temp AS $$ SELECT md5((p_snapshot-'capturedAt')::text) $$;
-- Live performance for readers: the same evidence the annual report freezes, without freezing anything.
CREATE FUNCTION stock_vendor_performance(p_vendor uuid,p_fiscal_year integer) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF p_fiscal_year IS NULL OR p_fiscal_year NOT BETWEEN 2500 AND 3000 THEN RAISE EXCEPTION 'STOCK_FISCAL_YEAR_INVALID'; END IF;
 RETURN public.stock_vendor_evaluation_live_snapshot(p_vendor,p_fiscal_year)-'issues'-'assessments';
END $$;

CREATE FUNCTION stock_create_annual_draft(p_actor uuid,p_vendor uuid,p_fiscal_year integer) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_eval public.stock_vendor_annual_evaluation; v_draft uuid; v_prev public.stock_vendor_annual_revision; v_policy uuid; v_snapshot jsonb; v_rev integer; v_id uuid;
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 IF p_fiscal_year IS NULL OR p_fiscal_year NOT BETWEEN 2500 AND 3000 THEN RAISE EXCEPTION 'STOCK_FISCAL_YEAR_INVALID'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.stock_vendor WHERE id=p_vendor) THEN RAISE EXCEPTION 'STOCK_VENDOR_NOT_FOUND'; END IF;
 v_policy:=public.stock_policy_for_fiscal_year(p_fiscal_year);
 IF v_policy IS NULL THEN RAISE EXCEPTION 'STOCK_POLICY_NOT_FOUND'; END IF;
 INSERT INTO public.stock_vendor_annual_evaluation(vendor_id,fiscal_year,created_by) VALUES(p_vendor,p_fiscal_year,p_actor) ON CONFLICT(vendor_id,fiscal_year) DO NOTHING;
 SELECT * INTO v_eval FROM public.stock_vendor_annual_evaluation WHERE vendor_id=p_vendor AND fiscal_year=p_fiscal_year FOR UPDATE;
 SELECT id INTO v_draft FROM public.stock_vendor_annual_revision WHERE evaluation_id=v_eval.id AND status='draft';
 IF v_draft IS NOT NULL THEN RETURN v_draft; END IF;
 v_snapshot:=public.stock_vendor_evaluation_live_snapshot(p_vendor,p_fiscal_year);
 SELECT coalesce(max(revision_number),0)+1 INTO v_rev FROM public.stock_vendor_annual_revision WHERE evaluation_id=v_eval.id;
 IF v_eval.current_final_revision_id IS NOT NULL THEN SELECT * INTO v_prev FROM public.stock_vendor_annual_revision WHERE id=v_eval.current_final_revision_id; END IF;
 INSERT INTO public.stock_vendor_annual_revision(evaluation_id,revision_number,supersedes_revision_id,policy_id,evidence_snapshot,evidence_hash,
   judgment_summary,strengths,risks_concerns,recommendations,evaluator_id,evaluator_name_snapshot,evaluator_position_snapshot,reviewer_id,reviewer_name_snapshot,reviewer_position_snapshot,
   approver_id,approver_name_snapshot,approver_position_snapshot,created_by,updated_by)
 VALUES(v_eval.id,v_rev,v_prev.id,v_policy,v_snapshot,public.stock_evidence_hash(v_snapshot),
   v_prev.judgment_summary,v_prev.strengths,v_prev.risks_concerns,v_prev.recommendations,v_prev.evaluator_id,v_prev.evaluator_name_snapshot,v_prev.evaluator_position_snapshot,
   v_prev.reviewer_id,v_prev.reviewer_name_snapshot,v_prev.reviewer_position_snapshot,v_prev.approver_id,v_prev.approver_name_snapshot,v_prev.approver_position_snapshot,p_actor,p_actor)
 RETURNING id INTO v_id;
 PERFORM public.stock_write_audit(p_actor,'vendor.annual.draft','stock-vendor-annual-evaluation',v_eval.id,jsonb_build_object('fiscalYear',p_fiscal_year,'revision',v_rev));
 RETURN v_id;
END $$;

CREATE FUNCTION stock_save_annual_draft(p_actor uuid,p_revision uuid,p_data jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_rev public.stock_vendor_annual_revision; e jsonb; r jsonb; a jsonb;
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 SELECT * INTO v_rev FROM public.stock_vendor_annual_revision WHERE id=p_revision FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_ANNUAL_REVISION_NOT_FOUND'; END IF;
 IF v_rev.status<>'draft' THEN RAISE EXCEPTION 'STOCK_ANNUAL_REVISION_IMMUTABLE'; END IF;
 IF p_data IS NULL OR jsonb_typeof(p_data)<>'object' OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_data) k WHERE k NOT IN ('summary','strengths','risksConcerns','recommendations','evaluatorId','reviewerId','approverId')) THEN
  RAISE EXCEPTION 'STOCK_ANNUAL_INPUT_INVALID';
 END IF;
 IF length(coalesce(p_data->>'summary',''))>4000 OR length(coalesce(p_data->>'strengths',''))>4000 OR length(coalesce(p_data->>'risksConcerns',''))>4000 OR length(coalesce(p_data->>'recommendations',''))>4000 THEN
  RAISE EXCEPTION 'STOCK_ANNUAL_INPUT_INVALID';
 END IF;
 e:=CASE WHEN nullif(p_data->>'evaluatorId','') IS NULL THEN NULL ELSE public.stock_signatory_snapshot((p_data->>'evaluatorId')::uuid) END;
 r:=CASE WHEN nullif(p_data->>'reviewerId','') IS NULL THEN NULL ELSE public.stock_signatory_snapshot((p_data->>'reviewerId')::uuid) END;
 a:=CASE WHEN nullif(p_data->>'approverId','') IS NULL THEN NULL ELSE public.stock_signatory_snapshot((p_data->>'approverId')::uuid) END;
 UPDATE public.stock_vendor_annual_revision SET
  judgment_summary=nullif(btrim(coalesce(p_data->>'summary','')),''),strengths=nullif(btrim(coalesce(p_data->>'strengths','')),''),
  risks_concerns=nullif(btrim(coalesce(p_data->>'risksConcerns','')),''),recommendations=nullif(btrim(coalesce(p_data->>'recommendations','')),''),
  evaluator_id=(e->>'id')::uuid,evaluator_name_snapshot=e->>'name',evaluator_position_snapshot=e->>'position',
  reviewer_id=(r->>'id')::uuid,reviewer_name_snapshot=r->>'name',reviewer_position_snapshot=r->>'position',
  approver_id=(a->>'id')::uuid,approver_name_snapshot=a->>'name',approver_position_snapshot=a->>'position',updated_at=now(),updated_by=p_actor
 WHERE id=p_revision;
END $$;

CREATE FUNCTION stock_refresh_annual_draft(p_actor uuid,p_revision uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_rev public.stock_vendor_annual_revision; v_eval public.stock_vendor_annual_evaluation; v_snapshot jsonb;
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 SELECT * INTO v_rev FROM public.stock_vendor_annual_revision WHERE id=p_revision FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_ANNUAL_REVISION_NOT_FOUND'; END IF;
 IF v_rev.status<>'draft' THEN RAISE EXCEPTION 'STOCK_ANNUAL_REVISION_IMMUTABLE'; END IF;
 SELECT * INTO v_eval FROM public.stock_vendor_annual_evaluation WHERE id=v_rev.evaluation_id;
 v_snapshot:=public.stock_vendor_evaluation_live_snapshot(v_eval.vendor_id,v_eval.fiscal_year);
 -- Refreshing also moves the draft to the policy that applies now, so a draft opened while the policy was only a proposal is not stuck.
 UPDATE public.stock_vendor_annual_revision SET evidence_snapshot=v_snapshot,evidence_hash=public.stock_evidence_hash(v_snapshot),
  policy_id=coalesce(public.stock_policy_for_fiscal_year(v_eval.fiscal_year),policy_id),updated_at=now(),updated_by=p_actor WHERE id=p_revision;
END $$;

CREATE FUNCTION stock_finalize_annual(p_actor uuid,p_revision uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_rev public.stock_vendor_annual_revision; v_eval public.stock_vendor_annual_evaluation; v_policy public.stock_vendor_evaluation_policy;
 v_live jsonb; v_coverage numeric; v_sig_e text; v_sig_r text; v_sig_a text; v_applicable_weight numeric; v_score numeric; v_seq integer; v_number text; v_criteria jsonb; v_signers jsonb;
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 SELECT * INTO v_rev FROM public.stock_vendor_annual_revision WHERE id=p_revision FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_ANNUAL_REVISION_NOT_FOUND'; END IF;
 IF v_rev.status<>'draft' THEN RAISE EXCEPTION 'STOCK_ANNUAL_REVISION_IMMUTABLE'; END IF;
 SELECT * INTO v_eval FROM public.stock_vendor_annual_evaluation WHERE id=v_rev.evaluation_id FOR UPDATE;
 SELECT * INTO v_policy FROM public.stock_vendor_evaluation_policy WHERE id=v_rev.policy_id FOR SHARE;
 IF v_policy.status<>'approved' THEN RAISE EXCEPTION 'STOCK_POLICY_NOT_APPROVED'; END IF;
 v_live:=public.stock_vendor_evaluation_live_snapshot(v_eval.vendor_id,v_eval.fiscal_year);
 IF public.stock_evidence_hash(v_live)<>v_rev.evidence_hash THEN RAISE EXCEPTION 'STOCK_ANNUAL_EVIDENCE_STALE'; END IF;
 v_coverage:=nullif(v_live#>>'{coverage,percentage}','')::numeric;
 IF v_coverage IS NULL OR v_coverage<v_policy.minimum_coverage_percent THEN RAISE EXCEPTION 'STOCK_ANNUAL_COVERAGE_LOW'; END IF;
 IF v_rev.evaluator_id IS NULL OR v_rev.reviewer_id IS NULL OR v_rev.approver_id IS NULL THEN RAISE EXCEPTION 'STOCK_ANNUAL_SIGNERS_REQUIRED'; END IF;
 -- Names and positions are re-read now; signatures are copied from each signer's own record.
 v_signers:=jsonb_build_object('evaluator',public.stock_signatory_snapshot(v_rev.evaluator_id),'reviewer',public.stock_signatory_snapshot(v_rev.reviewer_id),'approver',public.stock_signatory_snapshot(v_rev.approver_id));
 SELECT signature_png INTO v_sig_e FROM public.stock_user_signer WHERE user_id=v_rev.evaluator_id;
 SELECT signature_png INTO v_sig_r FROM public.stock_user_signer WHERE user_id=v_rev.reviewer_id;
 SELECT signature_png INTO v_sig_a FROM public.stock_user_signer WHERE user_id=v_rev.approver_id;
 IF v_sig_e IS NULL OR v_sig_r IS NULL OR v_sig_a IS NULL THEN RAISE EXCEPTION 'STOCK_ANNUAL_SIGNATURE_MISSING'; END IF;
 -- Score: weighted share of the criteria that have data; a criterion with no denominator drops out and its weight is spread over the rest.
 SELECT sum(c.weight) INTO v_applicable_weight FROM public.stock_vendor_evaluation_policy_criterion c JOIN jsonb_array_elements(v_live->'criteria') s ON s->>'criterionCode'=c.criterion_code
  WHERE c.policy_id=v_policy.id AND (s->>'denominator')::integer>0;
 IF v_applicable_weight IS NULL OR v_applicable_weight<=0 THEN RAISE EXCEPTION 'STOCK_ANNUAL_NO_APPLICABLE_CRITERIA'; END IF;
 SELECT jsonb_agg(jsonb_build_object('criterionCode',c.criterion_code,'label',c.label,'displayOrder',c.display_order,'numerator',(s->>'numerator')::integer,'denominator',(s->>'denominator')::integer,
   'applicable',(s->>'denominator')::integer>0,'percentage',s->'percentage','weight',c.weight,
   'effectiveWeight',CASE WHEN (s->>'denominator')::integer>0 THEN round(c.weight*100/v_applicable_weight,2) END,
   'weightedScore',CASE WHEN (s->>'denominator')::integer>0 THEN round((s->>'numerator')::numeric/(s->>'denominator')::numeric*c.weight/v_applicable_weight*100,2) END,
   'supplementaryCount',s->'supplementaryCount','evidenceDefinition',c.evidence_definition,'calculationDefinition',c.calculation_definition,'naDefinition',c.na_definition) ORDER BY c.display_order),
  round(sum(CASE WHEN (s->>'denominator')::integer>0 THEN (s->>'numerator')::numeric/(s->>'denominator')::numeric*c.weight/v_applicable_weight*100 ELSE 0 END),2)
  INTO v_criteria,v_score
  FROM public.stock_vendor_evaluation_policy_criterion c JOIN jsonb_array_elements(v_live->'criteria') s ON s->>'criterionCode'=c.criterion_code WHERE c.policy_id=v_policy.id;
 PERFORM pg_advisory_xact_lock(86421,v_eval.fiscal_year);
 SELECT coalesce(max(report_sequence),0)+1 INTO v_seq FROM public.stock_vendor_annual_revision WHERE report_fiscal_year=v_eval.fiscal_year;
 v_number:='VE-'||v_eval.fiscal_year||'-'||lpad(v_seq::text,4,'0');
 UPDATE public.stock_vendor_annual_revision SET status='final',evidence_snapshot=v_live,
  frozen_snapshot=jsonb_build_object('evidence',v_live,'criteria',v_criteria,'score',v_score,'result',CASE WHEN v_score>=v_policy.pass_threshold THEN 'pass' ELSE 'fail' END,
   'policy',jsonb_build_object('id',v_policy.id,'version',v_policy.version,'passThreshold',v_policy.pass_threshold,'minimumCoveragePercent',v_policy.minimum_coverage_percent,
    'approvedAt',v_policy.approved_at,'approvedByName',v_policy.approved_by_name_snapshot),
   'judgment',jsonb_build_object('summary',coalesce(v_rev.judgment_summary,''),'strengths',coalesce(v_rev.strengths,''),'risksConcerns',coalesce(v_rev.risks_concerns,''),'recommendations',coalesce(v_rev.recommendations,'')),
   'signatories',v_signers,'reportNumber',v_number,'revision',v_rev.revision_number,'finalizedAt',now()),
  report_fiscal_year=v_eval.fiscal_year,report_sequence=v_seq,report_number=v_number,
  evaluator_name_snapshot=v_signers->'evaluator'->>'name',evaluator_position_snapshot=v_signers->'evaluator'->>'position',evaluator_signature=v_sig_e,
  reviewer_name_snapshot=v_signers->'reviewer'->>'name',reviewer_position_snapshot=v_signers->'reviewer'->>'position',reviewer_signature=v_sig_r,
  approver_name_snapshot=v_signers->'approver'->>'name',approver_position_snapshot=v_signers->'approver'->>'position',approver_signature=v_sig_a,
  finalized_at=now(),finalized_by=p_actor,updated_at=now(),updated_by=p_actor
 WHERE id=p_revision;
 UPDATE public.stock_vendor_annual_evaluation SET current_final_revision_id=p_revision WHERE id=v_eval.id;
 PERFORM public.stock_write_audit(p_actor,'vendor.annual.finalize','stock-vendor-annual-evaluation',v_eval.id,jsonb_build_object('reportNumber',v_number,'score',v_score));
 RETURN v_number;
END $$;

-- ── Follow-up register: a failed annual report creates exactly one task per final revision ───────────────────────
CREATE TABLE stock_vendor_annual_followup(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 revision_id uuid NOT NULL UNIQUE REFERENCES stock_vendor_annual_revision,
 vendor_id uuid NOT NULL REFERENCES stock_vendor,
 fiscal_year integer NOT NULL CHECK(fiscal_year BETWEEN 2500 AND 3000),
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','in_progress','closed')),
 responsible_user_id uuid REFERENCES app_user,
 due_date date,
 action_plan text CHECK(action_plan IS NULL OR length(action_plan)<=4000),
 resolution_note text CHECK(resolution_note IS NULL OR length(resolution_note)<=4000),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(), updated_by uuid REFERENCES app_user,
 closed_at timestamptz, closed_by uuid REFERENCES app_user,
 CONSTRAINT stock_vendor_followup_progress CHECK(status='open' OR (responsible_user_id IS NOT NULL AND due_date IS NOT NULL AND nullif(btrim(coalesce(action_plan,'')),'') IS NOT NULL)),
 CONSTRAINT stock_vendor_followup_close CHECK((status<>'closed' AND closed_at IS NULL AND closed_by IS NULL)
  OR (status='closed' AND closed_at IS NOT NULL AND closed_by IS NOT NULL AND nullif(btrim(coalesce(resolution_note,'')),'') IS NOT NULL))
);
CREATE INDEX stock_vendor_followup_vendor_status ON stock_vendor_annual_followup(vendor_id,status,created_at DESC);
CREATE FUNCTION stock_create_annual_fail_followup() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_vendor uuid; v_fy integer;
BEGIN
 IF NEW.status='final' AND NEW.frozen_snapshot->>'result'='fail' THEN
  SELECT vendor_id,fiscal_year INTO v_vendor,v_fy FROM public.stock_vendor_annual_evaluation WHERE id=NEW.evaluation_id;
  INSERT INTO public.stock_vendor_annual_followup(revision_id,vendor_id,fiscal_year) VALUES(NEW.id,v_vendor,v_fy) ON CONFLICT(revision_id) DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER stock_vendor_annual_fail_followup AFTER INSERT OR UPDATE OF status ON stock_vendor_annual_revision FOR EACH ROW EXECUTE FUNCTION stock_create_annual_fail_followup();

CREATE FUNCTION stock_update_annual_followup(p_actor uuid,p_vendor uuid,p_followup uuid,p_status text,p_owner uuid,p_due date,p_plan text,p_resolution text,p_expected_updated_at timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_f public.stock_vendor_annual_followup; v_plan text:=nullif(btrim(coalesce(p_plan,'')),''); v_note text:=nullif(btrim(coalesce(p_resolution,'')),'');
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 SELECT * INTO v_f FROM public.stock_vendor_annual_followup WHERE id=p_followup AND vendor_id=p_vendor FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_FOLLOWUP_NOT_FOUND'; END IF;
 IF v_f.updated_at IS DISTINCT FROM p_expected_updated_at THEN RAISE EXCEPTION 'STALE_VERSION'; END IF;
 IF p_status IS NULL OR p_status NOT IN ('open','in_progress','closed') OR length(coalesce(p_plan,''))>4000 OR length(coalesce(p_resolution,''))>4000 THEN RAISE EXCEPTION 'STOCK_FOLLOWUP_INVALID'; END IF;
 IF p_owner IS NOT NULL AND NOT public.stock_is_actor(p_owner) THEN RAISE EXCEPTION 'STOCK_FOLLOWUP_OWNER_INVALID'; END IF;
 IF p_status<>'open' AND (p_owner IS NULL OR p_due IS NULL OR v_plan IS NULL) THEN RAISE EXCEPTION 'STOCK_FOLLOWUP_PLAN_REQUIRED'; END IF;
 IF p_status='closed' AND v_note IS NULL THEN RAISE EXCEPTION 'STOCK_FOLLOWUP_RESOLUTION_REQUIRED'; END IF;
 UPDATE public.stock_vendor_annual_followup SET status=p_status,responsible_user_id=p_owner,due_date=p_due,action_plan=v_plan,
  resolution_note=CASE WHEN p_status='closed' THEN v_note END,closed_at=CASE WHEN p_status='closed' THEN now() END,closed_by=CASE WHEN p_status='closed' THEN p_actor END,
  updated_at=clock_timestamp(),updated_by=p_actor WHERE id=p_followup;
 PERFORM public.stock_write_audit(p_actor,'vendor.annual.followup.update','stock-vendor-annual-followup',p_followup,
  jsonb_build_object('vendorId',p_vendor,'from',v_f.status,'to',p_status,'responsibleUserId',p_owner,'dueDate',p_due));
END $$;

REVOKE ALL ON stock_vendor_evaluation_policy,stock_vendor_evaluation_policy_criterion,stock_user_signer,stock_vendor_annual_evaluation,stock_vendor_annual_revision,stock_vendor_annual_followup FROM PUBLIC;
REVOKE ALL ON FUNCTION stock_policy_for_fiscal_year(integer),stock_save_policy_proposal(uuid,uuid,jsonb,jsonb),stock_approve_policy(uuid,uuid),
 stock_set_user_position(uuid,uuid,text),stock_save_user_signature(uuid,text),stock_clear_user_signature(uuid),stock_my_signer(uuid),stock_list_signers(uuid),stock_signatory_snapshot(uuid),
 stock_vendor_evaluation_events(uuid,integer),stock_vendor_evaluation_issues(uuid,integer),stock_vendor_evaluation_live_snapshot(uuid,integer),stock_vendor_performance(uuid,integer),
 stock_create_annual_draft(uuid,uuid,integer),stock_save_annual_draft(uuid,uuid,jsonb),stock_refresh_annual_draft(uuid,uuid),stock_finalize_annual(uuid,uuid),
 stock_create_annual_fail_followup(),stock_update_annual_followup(uuid,uuid,uuid,text,uuid,date,text,text,timestamptz) FROM PUBLIC;
-- roles.sql repeats these grants on a fresh install. The web role reads policies, evaluations and follow-ups, never the signer table.
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='app_rw') THEN
  GRANT SELECT ON stock_vendor_evaluation_policy,stock_vendor_evaluation_policy_criterion,stock_vendor_annual_evaluation,stock_vendor_annual_revision,stock_vendor_annual_followup TO app_rw;
  GRANT EXECUTE ON FUNCTION stock_policy_for_fiscal_year(integer),stock_save_policy_proposal(uuid,uuid,jsonb,jsonb),stock_approve_policy(uuid,uuid),
   stock_set_user_position(uuid,uuid,text),stock_save_user_signature(uuid,text),stock_clear_user_signature(uuid),stock_my_signer(uuid),stock_list_signers(uuid),
   stock_vendor_performance(uuid,integer),stock_vendor_evaluation_live_snapshot(uuid,integer),stock_evidence_hash(jsonb),stock_create_annual_draft(uuid,uuid,integer),stock_save_annual_draft(uuid,uuid,jsonb),
   stock_refresh_annual_draft(uuid,uuid),stock_finalize_annual(uuid,uuid),stock_update_annual_followup(uuid,uuid,uuid,text,uuid,date,text,text,timestamptz) TO app_rw;
 END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='report_ro') THEN
  GRANT SELECT ON stock_vendor_evaluation_policy,stock_vendor_evaluation_policy_criterion,stock_vendor_annual_evaluation,stock_vendor_annual_revision,stock_vendor_annual_followup TO report_ro;
 END IF;
END $$;
