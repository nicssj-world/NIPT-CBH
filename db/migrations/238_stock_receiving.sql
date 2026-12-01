-- ระบบ Stock น้ำยา รอบ S2 (Owner 2026-12-01): รับของแบบใบส่งของ (Invoice) and the receipt assessment that feeds vendor evaluation.
-- Port of Stock-BM migrations 202609180004 receiving core, 202609180006 receiving functions, 202609180008 vendor issues,
-- 202609180010 receipt assessments and the receiving parts of 202609250001 (event numbers RC-{พ.ศ.}-{0001}, closing an invoice
-- short, assessment reasons and revisions, LABCBH vendor issues). Rules and wording are BM's. Differences, all required by NIPT:
--  * Receiving is on: BM ships it dark (bm_receiving_policies off); the Owner asked for it, with the TOR rule "remaining shelf life
--    must exceed 6 calendar months, otherwise the line is accepted only with a reason" (BM's expiry exception, here enabled).
--  * LAB_STAFF does everything BM leaves to its Admin (Owner 2026-12-01); the stock_* functions check the actor themselves.
--  * Barcode / GS1 and supplier-bill columns come with round S4; OCR columns are not ported (BM retired OCR).
--  * Error codes instead of English text (the app shows Thai).

-- An enabled user with a current stock role (the same rule as stock_assert_actor, as a test).
CREATE FUNCTION stock_is_actor(p_actor uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT EXISTS(SELECT 1 FROM public.app_user u JOIN public.role_assignment a ON a.user_id=u.id
  WHERE u.id=p_actor AND u.enabled AND (a.role IN ('APP_ADMIN','LAB_STAFF') OR (a.role='LAB_CERTIFIER' AND a.approved_by IS NOT NULL))
  AND a.effective_from<=now() AND (a.expires_at IS NULL OR a.expires_at>now()));
$$;
-- Thai government fiscal year in the Buddhist era: 1 October - 30 September (2026-10-01 -> 2570).
CREATE FUNCTION stock_fiscal_year_be(p_date date) RETURNS integer LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT extract(year FROM p_date)::integer+543+CASE WHEN extract(month FROM p_date)>=10 THEN 1 ELSE 0 END
$$;
CREATE FUNCTION stock_add_calendar_months(p_date date,p_months integer) RETURNS date LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT (p_date+make_interval(months=>p_months))::date
$$;
-- TOR: the expiry must be later than the receipt date plus 6 calendar months.
CREATE FUNCTION stock_tor_expiry_compliance(p_expiry date,p_received date,p_months integer) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT CASE WHEN p_expiry IS NULL THEN 'not_applicable' WHEN p_expiry>public.stock_add_calendar_months(p_received,p_months) THEN 'compliant' ELSE 'not_compliant' END
$$;

-- ── Invoices (ใบส่งของ) ───────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE stock_invoice(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 vendor_id uuid NOT NULL REFERENCES stock_vendor,
 invoice_no text CHECK(char_length(invoice_no)<=100),
 invoice_date date,
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('draft','open','closed','cancelled')),
 note text CHECK(char_length(note)<=1000),
 closed_at timestamptz,
 closed_short_at timestamptz, closed_short_by uuid REFERENCES app_user, closed_short_reason text CHECK(char_length(closed_short_reason)<=1000),
 created_by uuid NOT NULL REFERENCES app_user,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT stock_invoice_closed_short CHECK((closed_short_at IS NULL AND closed_short_by IS NULL AND closed_short_reason IS NULL)
  OR (status='closed' AND closed_short_at IS NOT NULL AND closed_short_by IS NOT NULL AND length(btrim(coalesce(closed_short_reason,'')))>0))
);
CREATE UNIQUE INDEX stock_invoice_vendor_no ON stock_invoice(vendor_id,invoice_no) WHERE invoice_no IS NOT NULL;

CREATE TABLE stock_invoice_line(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 invoice_id uuid NOT NULL REFERENCES stock_invoice ON DELETE CASCADE,
 line_no integer NOT NULL CHECK(line_no>0),
 stock_item_id uuid REFERENCES stock_item,
 catalog_no_text text CHECK(char_length(catalog_no_text)<=120),
 description_text text CHECK(char_length(description_text)<=300),
 expected_qty numeric(14,3) NOT NULL CHECK(expected_qty>0),
 closure_state text NOT NULL DEFAULT 'open' CHECK(closure_state IN ('open','complete','short_closed','cancelled')),
 short_reason_code text, short_reason_note text,
 sort_order integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(invoice_id,line_no)
);
CREATE INDEX stock_invoice_line_invoice ON stock_invoice_line(invoice_id,sort_order);

-- ── Receipts (ใบรับเข้า) ─────────────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE stock_receipt(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 receipt_no text UNIQUE CHECK(char_length(receipt_no)<=100),
 invoice_id uuid REFERENCES stock_invoice,
 vendor_id uuid NOT NULL REFERENCES stock_vendor,
 received_at timestamptz NOT NULL DEFAULT now(),
 received_date date NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Bangkok')::date),
 received_by uuid NOT NULL REFERENCES app_user,
 cold_chain_applicable boolean NOT NULL DEFAULT false,
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','confirmed','cancelled')),
 stock_transaction_id uuid UNIQUE REFERENCES stock_transaction,
 confirmed_at timestamptz, confirmed_by uuid REFERENCES app_user,
 note text CHECK(char_length(note)<=1000),
 created_by uuid NOT NULL REFERENCES app_user,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK((status='confirmed')=(stock_transaction_id IS NOT NULL AND confirmed_at IS NOT NULL AND confirmed_by IS NOT NULL))
);
CREATE INDEX stock_receipt_vendor_date ON stock_receipt(vendor_id,received_date DESC);
CREATE INDEX stock_receipt_invoice ON stock_receipt(invoice_id);

CREATE TABLE stock_receipt_line(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 receipt_id uuid NOT NULL REFERENCES stock_receipt ON DELETE CASCADE,
 line_no integer NOT NULL CHECK(line_no>0),
 invoice_line_id uuid REFERENCES stock_invoice_line,
 stock_item_id uuid NOT NULL REFERENCES stock_item,
 stock_lot_id uuid REFERENCES stock_lot,
 lot_number text CHECK(char_length(lot_number)<=120),
 expiry_date date,
 location_id uuid NOT NULL REFERENCES stock_location,
 expected_qty numeric(14,3),
 received_qty numeric(14,3) NOT NULL CHECK(received_qty>0),
 tor_threshold_months integer NOT NULL DEFAULT 6 CHECK(tor_threshold_months=6),
 tor_expiry_compliance text NOT NULL DEFAULT 'not_applicable' CHECK(tor_expiry_compliance IN ('compliant','not_compliant','not_applicable')),
 remaining_shelf_life_days integer,
 receipt_decision text NOT NULL DEFAULT 'accepted' CHECK(receipt_decision IN ('accepted','accepted_with_justification')),
 acceptance_reason_code text CHECK(acceptance_reason_code IS NULL OR acceptance_reason_code IN ('urgent_need','consume_before_expiry','no_alternative','approved_by_authority','other')),
 acceptance_reason_note text CHECK(char_length(acceptance_reason_note)<=1000),
 accepted_by uuid REFERENCES app_user, accepted_at timestamptz,
 sort_order integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(receipt_id,line_no),
 CONSTRAINT stock_receipt_line_justification_required CHECK(tor_expiry_compliance<>'not_compliant' OR receipt_decision='accepted_with_justification'),
 CONSTRAINT stock_receipt_line_justification_reason CHECK(receipt_decision<>'accepted_with_justification'
  OR (acceptance_reason_code IS NOT NULL AND (acceptance_reason_code<>'other' OR nullif(btrim(coalesce(acceptance_reason_note,'')),'') IS NOT NULL)))
);
CREATE INDEX stock_receipt_line_receipt ON stock_receipt_line(receipt_id,sort_order);
CREATE INDEX stock_receipt_line_invoice_line ON stock_receipt_line(invoice_line_id);

-- Receipts dated before this day are "not required" for assessment and scoring (BM bm_vendor_evaluation_settings).
CREATE TABLE stock_vendor_evaluation_settings(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 assessment_required_from date NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO stock_vendor_evaluation_settings(assessment_required_from) VALUES((now() AT TIME ZONE 'Asia/Bangkok')::date);

-- Receipt event numbers RC-{พ.ศ.}-{0001}, one sequence per fiscal year.
CREATE TABLE stock_receipt_event_number(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 receipt_id uuid NOT NULL UNIQUE REFERENCES stock_receipt,
 fiscal_year integer NOT NULL CHECK(fiscal_year BETWEEN 2500 AND 3000),
 sequence_number integer NOT NULL CHECK(sequence_number>0),
 event_number text NOT NULL UNIQUE,
 assigned_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(fiscal_year,sequence_number)
);
CREATE TRIGGER stock_receipt_event_number_immutable BEFORE UPDATE OR DELETE ON stock_receipt_event_number FOR EACH ROW EXECUTE FUNCTION immutable_row();

-- ── Receipt assessment (ผลตรวจรับ) ──────────────────────────────────────────────────────────────────────────────────
CREATE TABLE stock_receipt_assessment(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 receipt_id uuid NOT NULL UNIQUE REFERENCES stock_receipt,
 vendor_id uuid NOT NULL REFERENCES stock_vendor,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','completed')),
 product_condition text CHECK(product_condition IS NULL OR product_condition IN ('normal','abnormal')),
 documentation text CHECK(documentation IS NULL OR documentation IN ('complete','incomplete')),
 item_correctness text CHECK(item_correctness IS NULL OR item_correctness IN ('correct','problem')),
 cold_chain_applicable boolean,
 cold_chain_condition text CHECK(cold_chain_condition IS NULL OR cold_chain_condition IN ('appropriate','inappropriate')),
 has_complaint boolean,
 note text CHECK(char_length(note)<=2000),
 reason_codes text[] NOT NULL DEFAULT '{}',
 other_reason_detail text CHECK(char_length(other_reason_detail)<=1000),
 assessed_by uuid REFERENCES app_user, assessed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 updated_by uuid REFERENCES app_user,
 acceptance_decision text GENERATED ALWAYS AS (CASE WHEN status<>'completed' THEN NULL
  WHEN product_condition='abnormal' OR documentation='incomplete' OR item_correctness='problem' OR cold_chain_condition='inappropriate' OR has_complaint IS TRUE THEN 'accepted_with_justification'
  ELSE 'accepted' END) STORED,
 CONSTRAINT stock_receipt_assessment_completed_answers CHECK(status='pending' OR (product_condition IS NOT NULL AND documentation IS NOT NULL AND item_correctness IS NOT NULL
  AND cold_chain_applicable IS NOT NULL AND has_complaint IS NOT NULL AND assessed_by IS NOT NULL AND assessed_at IS NOT NULL)),
 CONSTRAINT stock_receipt_assessment_cold_chain_scope CHECK((cold_chain_applicable IS TRUE AND (status='pending' OR cold_chain_condition IS NOT NULL))
  OR (cold_chain_applicable IS NOT TRUE AND cold_chain_condition IS NULL)),
 CONSTRAINT stock_receipt_assessment_abnormal_note CHECK(status='pending' OR NOT(product_condition='abnormal' OR documentation='incomplete' OR item_correctness='problem'
  OR cold_chain_condition='inappropriate' OR has_complaint IS TRUE) OR nullif(btrim(coalesce(note,'')),'') IS NOT NULL),
 CONSTRAINT stock_receipt_assessment_reason_codes_valid CHECK(reason_codes<@ARRAY['urgent_need','no_alternative','usable_condition','vendor_will_correct','documentation_pending','consume_before_expiry','approved_exception','other']::text[]),
 CONSTRAINT stock_receipt_assessment_reasons_match CHECK(status='pending'
  OR (acceptance_decision='accepted_with_justification' AND cardinality(reason_codes)>0) OR (acceptance_decision='accepted' AND cardinality(reason_codes)=0)),
 CONSTRAINT stock_receipt_assessment_other_reason CHECK(NOT('other'=ANY(reason_codes)) OR nullif(btrim(coalesce(other_reason_detail,'')),'') IS NOT NULL)
);
CREATE INDEX stock_receipt_assessment_vendor_status ON stock_receipt_assessment(vendor_id,status);

CREATE TABLE stock_receipt_assessment_revision(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 assessment_id uuid NOT NULL REFERENCES stock_receipt_assessment,
 revision_number integer NOT NULL CHECK(revision_number>0),
 before_state jsonb NOT NULL, after_state jsonb NOT NULL,
 changed_at timestamptz NOT NULL DEFAULT now(),
 changed_by uuid NOT NULL REFERENCES app_user,
 UNIQUE(assessment_id,revision_number)
);
CREATE TRIGGER stock_receipt_assessment_revision_immutable BEFORE UPDATE OR DELETE ON stock_receipt_assessment_revision FOR EACH ROW EXECUTE FUNCTION immutable_row();

-- ── Vendor issues (ปัญหาผู้ขาย) ────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE stock_vendor_issue(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 vendor_id uuid NOT NULL REFERENCES stock_vendor,
 receipt_id uuid REFERENCES stock_receipt,
 invoice_id uuid REFERENCES stock_invoice,
 source_kind text NOT NULL DEFAULT 'manual',
 assessment_id uuid REFERENCES stock_receipt_assessment,
 receipt_line_id uuid REFERENCES stock_receipt_line,
 invoice_line_id uuid REFERENCES stock_invoice_line,
 issue_type text NOT NULL,
 description text NOT NULL CHECK(nullif(btrim(description),'') IS NOT NULL AND char_length(description)<=2000),
 resolution_status text NOT NULL DEFAULT 'open' CHECK(resolution_status IN ('open','resolved','cancelled')),
 resolution_action text, resolution_note text CHECK(char_length(resolution_note)<=2000),
 resolved_by uuid REFERENCES app_user, resolved_at timestamptz,
 cancelled_reason text, cancelled_note text CHECK(char_length(cancelled_note)<=2000), cancelled_at timestamptz, cancelled_by uuid REFERENCES app_user,
 opened_by uuid NOT NULL REFERENCES app_user,
 opened_at timestamptz NOT NULL DEFAULT now(),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT stock_vendor_issue_type CHECK(issue_type IN ('packaging_damage','documentation_discrepancy','temperature_out_of_range','complaint','quantity_discrepancy','expiry_non_compliant','item_discrepancy','other')),
 CONSTRAINT stock_vendor_issue_source CHECK(
  (source_kind='assessment' AND assessment_id IS NOT NULL AND receipt_line_id IS NULL AND invoice_line_id IS NULL)
  OR (source_kind='receipt_line' AND receipt_line_id IS NOT NULL AND assessment_id IS NULL AND invoice_line_id IS NULL)
  OR (source_kind='invoice_closure' AND invoice_line_id IS NOT NULL AND assessment_id IS NULL AND receipt_line_id IS NULL)
  OR (source_kind='manual' AND assessment_id IS NULL AND receipt_line_id IS NULL AND invoice_line_id IS NULL)),
 CONSTRAINT stock_vendor_issue_resolution_action CHECK(resolution_action IS NULL OR resolution_action IN ('vendor_replaced_goods','vendor_supplied_documents','vendor_clarified_accepted','credit_note_received','verified_no_impact','vendor_warned','other')),
 CONSTRAINT stock_vendor_issue_cancel_reason CHECK(cancelled_reason IS NULL OR cancelled_reason IN ('duplicate','opened_in_error','other','assessment_corrected','invoice_reopened')),
 CONSTRAINT stock_vendor_issue_state CHECK(
  (resolution_status='open' AND resolution_action IS NULL AND resolution_note IS NULL AND resolved_at IS NULL AND resolved_by IS NULL AND cancelled_reason IS NULL AND cancelled_at IS NULL AND cancelled_by IS NULL)
  OR (resolution_status='resolved' AND resolution_action IS NOT NULL AND length(btrim(coalesce(resolution_note,'')))>0 AND resolved_at IS NOT NULL AND resolved_by IS NOT NULL AND cancelled_reason IS NULL AND cancelled_at IS NULL AND cancelled_by IS NULL)
  OR (resolution_status='cancelled' AND cancelled_reason IS NOT NULL AND cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL
   AND ((resolution_action IS NULL AND resolution_note IS NULL AND resolved_at IS NULL AND resolved_by IS NULL)
    OR (resolution_action IS NOT NULL AND length(btrim(coalesce(resolution_note,'')))>0 AND resolved_at IS NOT NULL AND resolved_by IS NOT NULL)))),
 CONSTRAINT stock_vendor_issue_cancel_note CHECK(cancelled_reason IS DISTINCT FROM 'other' OR length(btrim(coalesce(cancelled_note,'')))>0)
);
CREATE INDEX stock_vendor_issue_vendor_opened ON stock_vendor_issue(vendor_id,opened_at DESC);
CREATE INDEX stock_vendor_issue_receipt ON stock_vendor_issue(receipt_id);
CREATE UNIQUE INDEX stock_vendor_issue_assessment_key ON stock_vendor_issue(assessment_id,issue_type) WHERE source_kind='assessment' AND resolution_status<>'cancelled';
CREATE UNIQUE INDEX stock_vendor_issue_receipt_line_key ON stock_vendor_issue(receipt_line_id,issue_type) WHERE source_kind='receipt_line' AND resolution_status<>'cancelled';
CREATE UNIQUE INDEX stock_vendor_issue_invoice_line_key ON stock_vendor_issue(invoice_line_id,issue_type) WHERE source_kind='invoice_closure' AND resolution_status<>'cancelled';

-- ── Functions ──────────────────────────────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION stock_write_audit(p_actor uuid,p_action text,p_entity_type text,p_entity_id uuid,p_detail jsonb DEFAULT '{}'::jsonb) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 INSERT INTO public.stock_audit_log(actor_id,action,entity_type,entity_id,detail) VALUES(p_actor,p_action,p_entity_type,p_entity_id,coalesce(p_detail,'{}'::jsonb));
$$;

CREATE FUNCTION stock_assign_receipt_event_number(p_receipt uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_date date; v_fy integer; v_seq integer;
BEGIN
 SELECT received_date INTO v_date FROM public.stock_receipt WHERE id=p_receipt;
 IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_RECEIPT_NOT_FOUND'; END IF;
 IF EXISTS(SELECT 1 FROM public.stock_receipt_event_number WHERE receipt_id=p_receipt) THEN RETURN; END IF;
 v_fy:=public.stock_fiscal_year_be(v_date);
 PERFORM pg_advisory_xact_lock(86420,v_fy);
 SELECT coalesce(max(sequence_number),0)+1 INTO v_seq FROM public.stock_receipt_event_number WHERE fiscal_year=v_fy;
 INSERT INTO public.stock_receipt_event_number(receipt_id,fiscal_year,sequence_number,event_number) VALUES(p_receipt,v_fy,v_seq,'RC-'||v_fy||'-'||lpad(v_seq::text,4,'0'));
END $$;

CREATE FUNCTION stock_invoice_line_received(p_line uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT coalesce(sum(rl.received_qty),0)::numeric FROM public.stock_receipt_line rl JOIN public.stock_receipt r ON r.id=rl.receipt_id
 WHERE rl.invoice_line_id=p_line AND r.status='confirmed'
$$;

-- A line accepted although it failed TOR opens an "expiry_non_compliant" issue (receipts on or after assessment_required_from).
CREATE FUNCTION stock_reconcile_receipt_line_issues(p_receipt uuid,p_actor uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_r public.stock_receipt; v_line record;
BEGIN
 SELECT * INTO v_r FROM public.stock_receipt WHERE id=p_receipt;
 IF NOT FOUND THEN RETURN; END IF;
 IF v_r.received_date<(SELECT assessment_required_from FROM public.stock_vendor_evaluation_settings) THEN RETURN; END IF;
 FOR v_line IN SELECT rl.id line_id,rl.lot_number,rl.expiry_date FROM public.stock_receipt_line rl WHERE rl.receipt_id=p_receipt AND rl.tor_expiry_compliance='not_compliant' LOOP
  INSERT INTO public.stock_vendor_issue(vendor_id,receipt_id,invoice_id,description,issue_type,source_kind,receipt_line_id,opened_by)
  VALUES(v_r.vendor_id,p_receipt,v_r.invoice_id,'สินค้าอายุคงเหลือไม่ถึงเกณฑ์ TOR: LOT '||coalesce(v_line.lot_number,'-')||' หมดอายุ '||coalesce(v_line.expiry_date::text,'-'),
   'expiry_non_compliant','receipt_line',v_line.line_id,p_actor)
  ON CONFLICT(receipt_line_id,issue_type) WHERE source_kind='receipt_line' AND resolution_status<>'cancelled' DO NOTHING;
 END LOOP;
END $$;

-- On confirmation: a pending assessment, the event number, TOR issues, and the invoice closes itself when every line is received in full.
CREATE FUNCTION stock_receipt_confirmed_effects() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NEW.status='confirmed' AND (TG_OP='INSERT' OR OLD.status IS DISTINCT FROM 'confirmed') THEN
  INSERT INTO public.stock_receipt_assessment(receipt_id,vendor_id,status) VALUES(NEW.id,NEW.vendor_id,'pending') ON CONFLICT(receipt_id) DO NOTHING;
  PERFORM public.stock_assign_receipt_event_number(NEW.id);
  PERFORM public.stock_reconcile_receipt_line_issues(NEW.id,coalesce(NEW.confirmed_by,NEW.received_by));
  IF NEW.invoice_id IS NOT NULL THEN
   UPDATE public.stock_invoice_line l SET closure_state='complete' WHERE l.invoice_id=NEW.invoice_id AND l.closure_state='open' AND public.stock_invoice_line_received(l.id)>=l.expected_qty;
   IF NOT EXISTS(SELECT 1 FROM public.stock_invoice_line WHERE invoice_id=NEW.invoice_id AND closure_state='open')
      AND EXISTS(SELECT 1 FROM public.stock_invoice_line WHERE invoice_id=NEW.invoice_id AND closure_state='complete') THEN
    UPDATE public.stock_invoice SET status='closed',closed_at=now(),updated_at=now() WHERE id=NEW.invoice_id AND status IN ('draft','open');
   END IF;
  END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER stock_receipt_confirmed_effects AFTER INSERT OR UPDATE OF status ON stock_receipt FOR EACH ROW EXECUTE FUNCTION stock_receipt_confirmed_effects();

-- BM confirm_bm_receipt: the single transaction boundary of the receiving flow. It checks every line (lot, expiry, TOR, reason),
-- writes one "receive" movement for the whole receipt and confirms the receipt.
CREATE FUNCTION stock_confirm_receipt(p_receipt uuid,p_actor uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_receipt public.stock_receipt; v_line public.stock_receipt_line; v_item public.stock_item; v_lot public.stock_lot; v_tx uuid;
 v_lot_number text; v_expiry date; v_compliance text; v_days integer;
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 PERFORM set_config('stock.internal','on',true);
 SELECT * INTO v_receipt FROM public.stock_receipt WHERE id=p_receipt FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_RECEIPT_NOT_FOUND'; END IF;
 IF v_receipt.status<>'draft' THEN RAISE EXCEPTION 'STOCK_RECEIPT_NOT_DRAFT'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.stock_receipt_line WHERE receipt_id=p_receipt) THEN RAISE EXCEPTION 'STOCK_RECEIPT_EMPTY'; END IF;
 IF v_receipt.invoice_id IS NOT NULL AND EXISTS(SELECT 1 FROM public.stock_invoice WHERE id=v_receipt.invoice_id AND status IN ('closed','cancelled')) THEN RAISE EXCEPTION 'STOCK_INVOICE_NOT_OPEN'; END IF;
 PERFORM 1 FROM public.stock_lot WHERE id IN(SELECT stock_lot_id FROM public.stock_receipt_line WHERE receipt_id=p_receipt AND stock_lot_id IS NOT NULL) ORDER BY id FOR UPDATE;
 INSERT INTO public.stock_transaction(transaction_type,reference_text,note,created_by)
  VALUES('receive',nullif(btrim(coalesce(v_receipt.receipt_no,'')),''),v_receipt.note,p_actor) RETURNING id INTO v_tx;
 FOR v_line IN SELECT * FROM public.stock_receipt_line WHERE receipt_id=p_receipt ORDER BY line_no,id LOOP
  SELECT * INTO v_item FROM public.stock_item WHERE id=v_line.stock_item_id FOR SHARE;
  IF NOT FOUND OR NOT v_item.is_active THEN RAISE EXCEPTION 'STOCK_ITEM_NOT_FOUND'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.stock_location WHERE id=v_line.location_id AND is_active) THEN RAISE EXCEPTION 'STOCK_LOCATION_NOT_FOUND'; END IF;
  v_lot_number:=btrim(coalesce(v_line.lot_number,'')); v_expiry:=v_line.expiry_date;
  IF v_item.track_lot THEN IF v_lot_number='' THEN RAISE EXCEPTION 'STOCK_LOT_REQUIRED'; END IF;
  ELSE v_lot_number:='NO-LOT'; v_expiry:=NULL; END IF;
  IF v_item.track_expiry AND v_expiry IS NULL THEN RAISE EXCEPTION 'STOCK_EXPIRY_REQUIRED'; END IF;
  IF NOT v_item.track_expiry THEN v_expiry:=NULL; END IF;
  IF v_line.stock_lot_id IS NOT NULL THEN
   SELECT * INTO v_lot FROM public.stock_lot WHERE id=v_line.stock_lot_id FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_LOT_NOT_FOUND'; END IF;
   IF v_lot.item_id<>v_item.id OR v_lot.lot_number<>v_lot_number THEN RAISE EXCEPTION 'STOCK_RECEIPT_LOT_MISMATCH'; END IF;
  ELSE
   INSERT INTO public.stock_lot(item_id,lot_number,expiry_date,created_by) VALUES(v_item.id,v_lot_number,v_expiry,p_actor) ON CONFLICT(item_id,lot_number) DO NOTHING;
   SELECT * INTO v_lot FROM public.stock_lot WHERE item_id=v_item.id AND lot_number=v_lot_number FOR UPDATE;
  END IF;
  IF v_lot.expiry_date IS DISTINCT FROM v_expiry THEN RAISE EXCEPTION 'STOCK_LOT_EXPIRY_MISMATCH'; END IF;
  -- The TOR result is worked out here again from the receipt date; the stored one must agree.
  v_compliance:=public.stock_tor_expiry_compliance(v_expiry,v_receipt.received_date,v_line.tor_threshold_months);
  IF v_compliance IS DISTINCT FROM v_line.tor_expiry_compliance THEN RAISE EXCEPTION 'STOCK_TOR_MISMATCH'; END IF;
  v_days:=CASE WHEN v_expiry IS NULL THEN NULL ELSE v_expiry-v_receipt.received_date END;
  IF v_compliance='not_compliant' AND (v_line.receipt_decision<>'accepted_with_justification' OR v_line.acceptance_reason_code IS NULL
     OR (v_line.acceptance_reason_code='other' AND nullif(btrim(coalesce(v_line.acceptance_reason_note,'')),'') IS NULL)) THEN
   RAISE EXCEPTION 'STOCK_TOR_REASON_REQUIRED';
  END IF;
  INSERT INTO public.stock_movement_line(transaction_id,lot_id,location_id,quantity) VALUES(v_tx,v_lot.id,v_line.location_id,v_line.received_qty);
  UPDATE public.stock_receipt_line SET stock_lot_id=v_lot.id,remaining_shelf_life_days=v_days,
   accepted_by=CASE WHEN v_compliance='not_compliant' THEN coalesce(accepted_by,p_actor) ELSE accepted_by END,
   accepted_at=CASE WHEN v_compliance='not_compliant' THEN coalesce(accepted_at,now()) ELSE accepted_at END,updated_at=now() WHERE id=v_line.id;
  IF v_compliance='not_compliant' THEN
   PERFORM public.stock_write_audit(p_actor,'receiving.expiry.exception','stock-receipt-line',v_line.id,jsonb_build_object('receiptId',p_receipt,'vendorId',v_receipt.vendor_id,
    'stockItemId',v_item.id,'stockLotId',v_lot.id,'expiryDate',v_expiry,'receivedDate',v_receipt.received_date,'torThresholdMonths',v_line.tor_threshold_months,
    'remainingShelfLifeDays',v_days,'reasonCode',v_line.acceptance_reason_code,'reasonNote',v_line.acceptance_reason_note));
  END IF;
 END LOOP;
 UPDATE public.stock_receipt SET status='confirmed',stock_transaction_id=v_tx,confirmed_by=p_actor,confirmed_at=now(),updated_at=now() WHERE id=p_receipt;
 PERFORM set_config('stock.internal','off',true);
 RETURN v_tx;
END $$;

-- Answers of an assessment, checked and normalised (BM bm_normalize_assessment).
CREATE FUNCTION stock_normalize_assessment(p_data jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_product text:=p_data->>'productCondition'; v_doc text:=p_data->>'documentation'; v_item text:=p_data->>'itemCorrectness';
 v_cold_app boolean:=(p_data->>'coldChainApplicable')::boolean; v_cold text:=nullif(p_data->>'coldChainCondition','');
 v_complaint boolean:=coalesce((p_data->>'hasComplaint')::boolean,false); v_note text:=nullif(btrim(coalesce(p_data->>'note','')),'');
 v_other text:=nullif(btrim(coalesce(p_data->>'otherReasonDetail','')),''); v_reasons text[]; v_problem boolean;
BEGIN
 IF v_product IS NULL OR v_doc IS NULL OR v_item IS NULL OR v_cold_app IS NULL THEN RAISE EXCEPTION 'STOCK_ASSESSMENT_REQUIRED'; END IF;
 IF v_product NOT IN ('normal','abnormal') OR v_doc NOT IN ('complete','incomplete') OR v_item NOT IN ('correct','problem') THEN RAISE EXCEPTION 'STOCK_ASSESSMENT_REQUIRED'; END IF;
 IF jsonb_typeof(coalesce(p_data->'reasonCodes','[]'::jsonb))<>'array' THEN RAISE EXCEPTION 'STOCK_ASSESSMENT_REASON_INVALID'; END IF;
 SELECT coalesce(array_agg(DISTINCT value),'{}') INTO v_reasons FROM jsonb_array_elements_text(coalesce(p_data->'reasonCodes','[]'::jsonb));
 IF NOT v_reasons<@ARRAY['urgent_need','no_alternative','usable_condition','vendor_will_correct','documentation_pending','consume_before_expiry','approved_exception','other']::text[] THEN RAISE EXCEPTION 'STOCK_ASSESSMENT_REASON_INVALID'; END IF;
 IF v_cold_app THEN IF v_cold IS NULL OR v_cold NOT IN ('appropriate','inappropriate') THEN RAISE EXCEPTION 'STOCK_ASSESSMENT_REQUIRED'; END IF; ELSE v_cold:=NULL; END IF;
 v_problem:=v_product='abnormal' OR v_doc='incomplete' OR v_item='problem' OR v_cold='inappropriate' OR v_complaint;
 IF v_problem THEN
  IF cardinality(v_reasons)=0 THEN RAISE EXCEPTION 'STOCK_ASSESSMENT_REASON_REQUIRED'; END IF;
  IF v_note IS NULL THEN RAISE EXCEPTION 'STOCK_ASSESSMENT_NOTE_REQUIRED'; END IF;
 ELSIF cardinality(v_reasons)>0 THEN RAISE EXCEPTION 'STOCK_ASSESSMENT_REASON_NOT_ALLOWED';
 END IF;
 IF 'other'=ANY(v_reasons) AND v_other IS NULL THEN RAISE EXCEPTION 'STOCK_ASSESSMENT_OTHER_REASON_REQUIRED'; END IF;
 RETURN jsonb_build_object('product_condition',v_product,'documentation',v_doc,'item_correctness',v_item,'cold_chain_applicable',v_cold_app,'cold_chain_condition',v_cold,
  'has_complaint',v_complaint,'note',v_note,'reason_codes',to_jsonb(v_reasons),'other_reason_detail',CASE WHEN 'other'=ANY(v_reasons) THEN v_other END);
END $$;

-- Each abnormal answer of a completed assessment is one open issue; a corrected answer cancels its issue.
CREATE FUNCTION stock_reconcile_assessment_issues(p_assessment uuid,p_actor uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_a public.stock_receipt_assessment; v_r public.stock_receipt; v_desired text[]:=ARRAY[]::text[]; v_type text;
BEGIN
 SELECT * INTO v_a FROM public.stock_receipt_assessment WHERE id=p_assessment FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_ASSESSMENT_NOT_FOUND'; END IF;
 SELECT * INTO v_r FROM public.stock_receipt WHERE id=v_a.receipt_id;
 IF v_a.status='completed' THEN
  IF v_a.product_condition='abnormal' THEN v_desired:=array_append(v_desired,'packaging_damage'); END IF;
  IF v_a.documentation='incomplete' THEN v_desired:=array_append(v_desired,'documentation_discrepancy'); END IF;
  IF v_a.item_correctness='problem' THEN v_desired:=array_append(v_desired,'item_discrepancy'); END IF;
  IF v_a.cold_chain_condition='inappropriate' THEN v_desired:=array_append(v_desired,'temperature_out_of_range'); END IF;
  IF v_a.has_complaint IS TRUE THEN v_desired:=array_append(v_desired,'complaint'); END IF;
 END IF;
 FOREACH v_type IN ARRAY v_desired LOOP
  INSERT INTO public.stock_vendor_issue(vendor_id,receipt_id,invoice_id,description,issue_type,source_kind,assessment_id,opened_by)
  VALUES(v_r.vendor_id,v_r.id,v_r.invoice_id,coalesce(v_a.note,'พบความผิดปกติจากผลตรวจรับ'),v_type,'assessment',v_a.id,p_actor)
  ON CONFLICT(assessment_id,issue_type) WHERE source_kind='assessment' AND resolution_status<>'cancelled' DO NOTHING;
 END LOOP;
 UPDATE public.stock_vendor_issue SET resolution_status='cancelled',cancelled_reason='assessment_corrected',cancelled_note='ยกเลิกอัตโนมัติหลังแก้ไขผลตรวจรับ',
  cancelled_at=now(),cancelled_by=p_actor,updated_at=now()
 WHERE source_kind='assessment' AND assessment_id=p_assessment AND resolution_status<>'cancelled' AND NOT(issue_type=ANY(v_desired));
END $$;

CREATE FUNCTION stock_complete_assessment(p_actor uuid,p_receipt uuid,p_data jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_r public.stock_receipt; v_a public.stock_receipt_assessment; v jsonb;
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 SELECT * INTO v_r FROM public.stock_receipt WHERE id=p_receipt;
 IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_RECEIPT_NOT_FOUND'; END IF;
 IF v_r.status<>'confirmed' THEN RAISE EXCEPTION 'STOCK_RECEIPT_NOT_CONFIRMED'; END IF;
 SELECT * INTO v_a FROM public.stock_receipt_assessment WHERE receipt_id=p_receipt FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_ASSESSMENT_NOT_FOUND'; END IF;
 IF v_a.status<>'pending' THEN RAISE EXCEPTION 'STOCK_ASSESSMENT_ALREADY_COMPLETED'; END IF;
 v:=public.stock_normalize_assessment(p_data);
 UPDATE public.stock_receipt_assessment SET status='completed',product_condition=v->>'product_condition',documentation=v->>'documentation',item_correctness=v->>'item_correctness',
  cold_chain_applicable=(v->>'cold_chain_applicable')::boolean,cold_chain_condition=v->>'cold_chain_condition',has_complaint=(v->>'has_complaint')::boolean,note=v->>'note',
  reason_codes=array(SELECT jsonb_array_elements_text(v->'reason_codes')),other_reason_detail=v->>'other_reason_detail',
  assessed_by=p_actor,assessed_at=now(),updated_at=now(),updated_by=p_actor WHERE id=v_a.id;
 PERFORM public.stock_reconcile_assessment_issues(v_a.id,p_actor);
 PERFORM public.stock_reconcile_receipt_line_issues(p_receipt,p_actor);
 PERFORM public.stock_write_audit(p_actor,'receiving.assessment.complete','stock-receipt-assessment',v_a.id,jsonb_build_object('receiptId',p_receipt,'vendorId',v_r.vendor_id)||v);
 RETURN v_a.id;
END $$;

CREATE FUNCTION stock_revise_assessment(p_actor uuid,p_assessment uuid,p_data jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_old public.stock_receipt_assessment; v_new public.stock_receipt_assessment; v jsonb; v_rev integer;
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 SELECT * INTO v_old FROM public.stock_receipt_assessment WHERE id=p_assessment FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_ASSESSMENT_NOT_FOUND'; END IF;
 IF v_old.status<>'completed' THEN RAISE EXCEPTION 'STOCK_ASSESSMENT_NOT_COMPLETED'; END IF;
 v:=public.stock_normalize_assessment(p_data);
 UPDATE public.stock_receipt_assessment SET product_condition=v->>'product_condition',documentation=v->>'documentation',item_correctness=v->>'item_correctness',
  cold_chain_applicable=(v->>'cold_chain_applicable')::boolean,cold_chain_condition=v->>'cold_chain_condition',has_complaint=(v->>'has_complaint')::boolean,note=v->>'note',
  reason_codes=array(SELECT jsonb_array_elements_text(v->'reason_codes')),other_reason_detail=v->>'other_reason_detail',updated_at=clock_timestamp(),updated_by=p_actor
 WHERE id=p_assessment RETURNING * INTO v_new;
 IF to_jsonb(v_old)-'updated_at'-'updated_by'=to_jsonb(v_new)-'updated_at'-'updated_by' THEN RAISE EXCEPTION 'STOCK_ASSESSMENT_UNCHANGED'; END IF;
 SELECT coalesce(max(revision_number),0)+1 INTO v_rev FROM public.stock_receipt_assessment_revision WHERE assessment_id=p_assessment;
 INSERT INTO public.stock_receipt_assessment_revision(assessment_id,revision_number,before_state,after_state,changed_by) VALUES(p_assessment,v_rev,to_jsonb(v_old),to_jsonb(v_new),p_actor);
 PERFORM public.stock_reconcile_assessment_issues(p_assessment,p_actor);
 PERFORM public.stock_write_audit(p_actor,'receiving.assessment.revise','stock-receipt-assessment',p_assessment,jsonb_build_object('revision',v_rev));
END $$;

-- An invoice closes by itself when every line is received in full; otherwise it is closed short with a reason, and each
-- outstanding line becomes a "quantity_discrepancy" issue.
CREATE FUNCTION stock_close_invoice_short(p_actor uuid,p_invoice uuid,p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_inv public.stock_invoice; v_reason text:=nullif(btrim(coalesce(p_reason,'')),''); v_line record; v_outstanding integer:=0;
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 PERFORM set_config('stock.internal','on',true);
 SELECT * INTO v_inv FROM public.stock_invoice WHERE id=p_invoice FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_INVOICE_NOT_FOUND'; END IF;
 IF v_inv.status<>'open' THEN RAISE EXCEPTION 'STOCK_INVOICE_NOT_OPEN'; END IF;
 IF v_reason IS NULL THEN RAISE EXCEPTION 'STOCK_REASON_REQUIRED'; END IF;
 IF EXISTS(SELECT 1 FROM public.stock_receipt WHERE invoice_id=p_invoice AND status='draft') THEN RAISE EXCEPTION 'STOCK_INVOICE_HAS_DRAFT_RECEIPT'; END IF;
 FOR v_line IN SELECT l.id,l.expected_qty,l.description_text,l.catalog_no_text,public.stock_invoice_line_received(l.id) received
   FROM public.stock_invoice_line l WHERE l.invoice_id=p_invoice AND l.closure_state='open' ORDER BY l.line_no LOOP
  IF v_line.received>=v_line.expected_qty THEN UPDATE public.stock_invoice_line SET closure_state='complete' WHERE id=v_line.id;
  ELSE
   v_outstanding:=v_outstanding+1;
   UPDATE public.stock_invoice_line SET closure_state='short_closed',short_reason_code='invoice_closed_short',short_reason_note=v_reason WHERE id=v_line.id;
   INSERT INTO public.stock_vendor_issue(vendor_id,invoice_id,description,issue_type,source_kind,invoice_line_id,opened_by)
   VALUES(v_inv.vendor_id,p_invoice,'จำนวนส่งมอบไม่ครบ: '||coalesce(v_line.description_text,v_line.catalog_no_text,'รายการ')||' สั่ง '||trim_scale(v_line.expected_qty)::text
     ||' รับ '||trim_scale(v_line.received)::text||' ค้าง '||trim_scale(v_line.expected_qty-v_line.received)::text||' · '||v_reason,'quantity_discrepancy','invoice_closure',v_line.id,p_actor)
   ON CONFLICT(invoice_line_id,issue_type) WHERE source_kind='invoice_closure' AND resolution_status<>'cancelled' DO NOTHING;
  END IF;
 END LOOP;
 IF v_outstanding=0 THEN RAISE EXCEPTION 'STOCK_INVOICE_NOTHING_OUTSTANDING'; END IF;
 UPDATE public.stock_invoice SET status='closed',closed_at=now(),closed_short_at=clock_timestamp(),closed_short_by=p_actor,closed_short_reason=v_reason,updated_at=now() WHERE id=p_invoice;
 PERFORM set_config('stock.internal','off',true);
 PERFORM public.stock_write_audit(p_actor,'receiving.invoice.closeShort','stock-invoice',p_invoice,jsonb_build_object('reason',v_reason,'outstandingLines',v_outstanding));
END $$;

CREATE FUNCTION stock_open_vendor_issue(p_actor uuid,p_vendor uuid,p_issue_type text,p_description text,p_receipt uuid,p_invoice uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_id uuid; v_description text:=nullif(btrim(coalesce(p_description,'')),'');
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 IF v_description IS NULL THEN RAISE EXCEPTION 'STOCK_ISSUE_DESCRIPTION_REQUIRED'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.stock_vendor WHERE id=p_vendor) THEN RAISE EXCEPTION 'STOCK_VENDOR_NOT_FOUND'; END IF;
 IF p_invoice IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.stock_invoice WHERE id=p_invoice AND vendor_id=p_vendor) THEN RAISE EXCEPTION 'STOCK_VENDOR_INVOICE_INVALID'; END IF;
 IF p_receipt IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.stock_receipt WHERE id=p_receipt AND vendor_id=p_vendor) THEN RAISE EXCEPTION 'STOCK_VENDOR_RECEIPT_INVALID'; END IF;
 INSERT INTO public.stock_vendor_issue(vendor_id,receipt_id,invoice_id,description,issue_type,source_kind,opened_by)
 VALUES(p_vendor,p_receipt,p_invoice,v_description,p_issue_type,'manual',p_actor) RETURNING id INTO v_id;
 PERFORM public.stock_write_audit(p_actor,'vendor.issue.open','stock-vendor-issue',v_id,jsonb_build_object('vendorId',p_vendor,'issueType',p_issue_type));
 RETURN v_id;
END $$;

CREATE FUNCTION stock_resolve_vendor_issue(p_actor uuid,p_id uuid,p_action text,p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_issue public.stock_vendor_issue; v_note text:=nullif(btrim(coalesce(p_note,'')),'');
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 SELECT * INTO v_issue FROM public.stock_vendor_issue WHERE id=p_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_ISSUE_NOT_FOUND'; END IF;
 IF p_action IS NULL OR v_note IS NULL THEN RAISE EXCEPTION 'STOCK_ISSUE_RESOLUTION_REQUIRED'; END IF;
 IF v_issue.resolution_status<>'open' THEN RAISE EXCEPTION 'STOCK_ISSUE_NOT_OPEN'; END IF;
 UPDATE public.stock_vendor_issue SET resolution_status='resolved',resolution_action=p_action,resolution_note=v_note,resolved_at=now(),resolved_by=p_actor,updated_at=now() WHERE id=p_id;
 PERFORM public.stock_write_audit(p_actor,'vendor.issue.resolve','stock-vendor-issue',p_id,jsonb_build_object('action',p_action,'note',v_note));
END $$;

CREATE FUNCTION stock_cancel_vendor_issue(p_actor uuid,p_id uuid,p_reason text,p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_issue public.stock_vendor_issue; v_note text:=nullif(btrim(coalesce(p_note,'')),'');
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 SELECT * INTO v_issue FROM public.stock_vendor_issue WHERE id=p_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_ISSUE_NOT_FOUND'; END IF;
 IF p_reason IS NULL OR p_reason NOT IN ('duplicate','opened_in_error','other') THEN RAISE EXCEPTION 'STOCK_ISSUE_CANCEL_REASON_INVALID'; END IF;
 IF p_reason='other' AND v_note IS NULL THEN RAISE EXCEPTION 'STOCK_ISSUE_CANCEL_NOTE_REQUIRED'; END IF;
 IF v_issue.resolution_status='cancelled' THEN RAISE EXCEPTION 'STOCK_ISSUE_ALREADY_CANCELLED'; END IF;
 UPDATE public.stock_vendor_issue SET resolution_status='cancelled',cancelled_reason=p_reason,cancelled_note=v_note,cancelled_at=now(),cancelled_by=p_actor,updated_at=now() WHERE id=p_id;
 PERFORM public.stock_write_audit(p_actor,'vendor.issue.cancel','stock-vendor-issue',p_id,jsonb_build_object('reason',p_reason,'note',v_note));
END $$;

-- ── Guards ─────────────────────────────────────────────────────────────────────────────────────────────────────────
-- The web role edits drafts, but confirming a receipt, closing an invoice and setting a line's closure state happen only inside
-- the stock_* functions (BM kept these in its server code). The functions mark the transaction with stock.internal.
CREATE FUNCTION stock_internal() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT coalesce(current_setting('stock.internal',true),'')='on' $$;
CREATE FUNCTION stock_receipt_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF public.stock_internal() THEN RETURN coalesce(NEW,OLD); END IF;
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'STOCK_RECEIPT_NOT_DRAFT'; END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.status<>'draft' THEN RAISE EXCEPTION 'STOCK_RECEIPT_NOT_DRAFT'; END IF;
  RETURN NEW;
 END IF;
 IF OLD.status<>'draft' OR NEW.status NOT IN ('draft','cancelled') OR NEW.stock_transaction_id IS DISTINCT FROM OLD.stock_transaction_id
    OR NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at OR NEW.confirmed_by IS DISTINCT FROM OLD.confirmed_by OR NEW.created_by<>OLD.created_by OR NEW.received_by<>OLD.received_by THEN
  RAISE EXCEPTION 'STOCK_RECEIPT_NOT_DRAFT';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER stock_receipt_guard BEFORE INSERT OR UPDATE OR DELETE ON stock_receipt FOR EACH ROW EXECUTE FUNCTION stock_receipt_guard();
CREATE FUNCTION stock_receipt_line_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF public.stock_internal() THEN RETURN coalesce(NEW,OLD); END IF;
 IF EXISTS(SELECT 1 FROM public.stock_receipt WHERE id IN (coalesce(NEW.receipt_id,OLD.receipt_id),coalesce(OLD.receipt_id,NEW.receipt_id)) AND status<>'draft')
    OR (TG_OP<>'DELETE' AND (NEW.stock_lot_id IS NOT NULL AND (TG_OP='INSERT' OR NEW.stock_lot_id IS DISTINCT FROM OLD.stock_lot_id) AND NOT EXISTS(SELECT 1 FROM public.stock_lot WHERE id=NEW.stock_lot_id AND item_id=NEW.stock_item_id)))
    OR (TG_OP<>'DELETE' AND (NEW.accepted_by IS NOT NULL OR NEW.accepted_at IS NOT NULL)) THEN
  RAISE EXCEPTION 'STOCK_RECEIPT_NOT_DRAFT';
 END IF;
 RETURN coalesce(NEW,OLD);
END $$;
CREATE TRIGGER stock_receipt_line_guard BEFORE INSERT OR UPDATE OR DELETE ON stock_receipt_line FOR EACH ROW EXECUTE FUNCTION stock_receipt_line_guard();
CREATE FUNCTION stock_invoice_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF public.stock_internal() THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.status NOT IN ('draft','open') OR NEW.closed_at IS NOT NULL OR NEW.closed_short_at IS NOT NULL THEN RAISE EXCEPTION 'STOCK_INVOICE_CLOSE_BY_RECEIPT'; END IF;
  RETURN NEW;
 END IF;
 IF OLD.status IN ('closed','cancelled') THEN RAISE EXCEPTION 'STOCK_INVOICE_NOT_OPEN'; END IF;
 IF NEW.status='closed' OR NEW.closed_at IS DISTINCT FROM OLD.closed_at OR NEW.closed_short_at IS DISTINCT FROM OLD.closed_short_at
    OR NEW.closed_short_by IS DISTINCT FROM OLD.closed_short_by OR NEW.closed_short_reason IS DISTINCT FROM OLD.closed_short_reason OR NEW.created_by<>OLD.created_by THEN
  RAISE EXCEPTION 'STOCK_INVOICE_CLOSE_BY_RECEIPT';
 END IF;
 IF NEW.vendor_id<>OLD.vendor_id AND EXISTS(SELECT 1 FROM public.stock_receipt WHERE invoice_id=OLD.id AND status<>'cancelled') THEN RAISE EXCEPTION 'STOCK_INVOICE_HAS_RECEIPTS'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER stock_invoice_guard BEFORE INSERT OR UPDATE ON stock_invoice FOR EACH ROW EXECUTE FUNCTION stock_invoice_guard();
CREATE FUNCTION stock_invoice_line_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF public.stock_internal() THEN RETURN NEW; END IF;
 IF EXISTS(SELECT 1 FROM public.stock_invoice WHERE id=NEW.invoice_id AND status IN ('closed','cancelled')) THEN RAISE EXCEPTION 'STOCK_INVOICE_NOT_OPEN'; END IF;
 IF NEW.closure_state IN ('complete','short_closed') AND (TG_OP='INSERT' OR NEW.closure_state IS DISTINCT FROM OLD.closure_state)
    OR NEW.short_reason_code IS DISTINCT FROM (CASE WHEN TG_OP='INSERT' THEN NULL ELSE OLD.short_reason_code END)
    OR NEW.short_reason_note IS DISTINCT FROM (CASE WHEN TG_OP='INSERT' THEN NULL ELSE OLD.short_reason_note END) THEN
  RAISE EXCEPTION 'STOCK_INVOICE_CLOSE_BY_RECEIPT';
 END IF;
 -- BM P-07: the expected quantity is fixed once receiving of the line has started.
 IF TG_OP='UPDATE' AND NEW.expected_qty<>OLD.expected_qty AND EXISTS(SELECT 1 FROM public.stock_receipt_line WHERE invoice_line_id=OLD.id) THEN RAISE EXCEPTION 'STOCK_INVOICE_LINE_STARTED'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER stock_invoice_line_guard BEFORE INSERT OR UPDATE ON stock_invoice_line FOR EACH ROW EXECUTE FUNCTION stock_invoice_line_guard();

REVOKE ALL ON stock_invoice,stock_invoice_line,stock_receipt,stock_receipt_line,stock_vendor_evaluation_settings,stock_receipt_event_number,
 stock_receipt_assessment,stock_receipt_assessment_revision,stock_vendor_issue FROM PUBLIC;
REVOKE ALL ON FUNCTION stock_receipt_guard(),stock_receipt_line_guard(),stock_invoice_guard(),stock_invoice_line_guard(),stock_is_actor(uuid),stock_write_audit(uuid,text,text,uuid,jsonb),stock_assign_receipt_event_number(uuid),stock_invoice_line_received(uuid),
 stock_reconcile_receipt_line_issues(uuid,uuid),stock_receipt_confirmed_effects(),stock_confirm_receipt(uuid,uuid),stock_normalize_assessment(jsonb),
 stock_reconcile_assessment_issues(uuid,uuid),stock_complete_assessment(uuid,uuid,jsonb),stock_revise_assessment(uuid,uuid,jsonb),stock_close_invoice_short(uuid,uuid,text),
 stock_open_vendor_issue(uuid,uuid,text,text,uuid,uuid),stock_resolve_vendor_issue(uuid,uuid,text,text),stock_cancel_vendor_issue(uuid,uuid,text,text) FROM PUBLIC;
-- roles.sql repeats these grants on a fresh install. Drafts (invoices, receipts and their lines) are edited by the web role;
-- confirmation, assessments, closing short and issues only through the functions.
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='app_rw') THEN
  GRANT SELECT,INSERT,UPDATE ON stock_invoice,stock_invoice_line,stock_receipt TO app_rw;
  GRANT SELECT,INSERT,UPDATE,DELETE ON stock_receipt_line TO app_rw;
  GRANT SELECT ON stock_vendor_evaluation_settings,stock_receipt_event_number,stock_receipt_assessment,stock_receipt_assessment_revision,stock_vendor_issue TO app_rw;
  GRANT EXECUTE ON FUNCTION stock_is_actor(uuid),stock_fiscal_year_be(date),stock_add_calendar_months(date,integer),stock_tor_expiry_compliance(date,date,integer),stock_invoice_line_received(uuid),
   stock_confirm_receipt(uuid,uuid),stock_complete_assessment(uuid,uuid,jsonb),stock_revise_assessment(uuid,uuid,jsonb),stock_close_invoice_short(uuid,uuid,text),
   stock_open_vendor_issue(uuid,uuid,text,text,uuid,uuid),stock_resolve_vendor_issue(uuid,uuid,text,text),stock_cancel_vendor_issue(uuid,uuid,text,text) TO app_rw;
 END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='report_ro') THEN
  GRANT SELECT ON stock_invoice,stock_invoice_line,stock_receipt,stock_receipt_line,stock_vendor_evaluation_settings,stock_receipt_event_number,
   stock_receipt_assessment,stock_receipt_assessment_revision,stock_vendor_issue TO report_ro;
 END IF;
END $$;
