-- ระบบ Stock น้ำยา (Owner 2026-12-01): a port of the Stock-BM reagent ledger (github nicssj-world/Stock-BM, migrations
-- 202606120001 bm_stock_v1, 202606210004 default issue qty, 202607030001 location code, 202607060001 issue purpose optional,
-- 202608050001 item location link, 202608210001 lot correction, 20260723200000 P0 integrity, 202609180003 vendors and the
-- vendor master columns of 202609250001 / 20261008000100). Rules and order of work are the same as BM. What differs is only
-- what the platform needs: NIPT users (app_user / role_assignment) instead of Supabase users, error codes instead of
-- English text (the app shows Thai), and LAB_STAFF may do everything BM leaves to its Admin (Owner 2026-12-01).
--
-- The ledger is append-only: stock_transaction + stock_movement_line (signed quantities). The balance of a lot at a
-- location is the sum of its lines. Every balance change goes through a SECURITY DEFINER function that locks the lot, so
-- the web role reads the ledger but never writes it directly.

CREATE TABLE stock_category(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 name text NOT NULL UNIQUE CHECK(nullif(btrim(name),'') IS NOT NULL AND char_length(name)<=120),
 is_active boolean NOT NULL DEFAULT true,
 created_by uuid NOT NULL REFERENCES app_user,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE stock_location(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 code text NOT NULL CHECK(nullif(btrim(code),'') IS NOT NULL AND char_length(code)<=40),
 name text NOT NULL CHECK(nullif(btrim(name),'') IS NOT NULL AND char_length(name)<=200),
 storage_condition text CHECK(char_length(storage_condition)<=200),
 is_active boolean NOT NULL DEFAULT true,
 created_by uuid NOT NULL REFERENCES app_user,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
-- BM 202607030001: an inactive location does not block reuse of its code.
CREATE UNIQUE INDEX stock_location_code_active ON stock_location(code) WHERE is_active;

CREATE TABLE stock_item(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 item_code text NOT NULL UNIQUE CHECK(nullif(btrim(item_code),'') IS NOT NULL AND char_length(item_code)<=60),
 name text NOT NULL CHECK(nullif(btrim(name),'') IS NOT NULL AND char_length(name)<=300),
 category_id uuid NOT NULL REFERENCES stock_category,
 unit text NOT NULL CHECK(nullif(btrim(unit),'') IS NOT NULL AND char_length(unit)<=40),
 minimum_stock numeric(14,3) NOT NULL DEFAULT 0 CHECK(minimum_stock>=0),
 expiry_warning_days integer NOT NULL DEFAULT 90 CHECK(expiry_warning_days>=0),
 default_issue_qty numeric(14,3) CHECK(default_issue_qty IS NULL OR default_issue_qty>0),
 storage_condition text CHECK(char_length(storage_condition)<=200),
 catalog_no text CHECK(char_length(catalog_no)<=120),
 manufacturer text CHECK(char_length(manufacturer)<=200),
 track_lot boolean NOT NULL DEFAULT true,
 track_expiry boolean NOT NULL DEFAULT true,
 is_active boolean NOT NULL DEFAULT true,
 created_by uuid NOT NULL REFERENCES app_user,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(NOT track_expiry OR track_lot)
);
CREATE INDEX stock_item_category ON stock_item(category_id);

-- BM 202608050001: preferred storage locations of an item (defaults the location picker).
CREATE TABLE stock_item_location(
 item_id uuid NOT NULL REFERENCES stock_item ON DELETE CASCADE,
 location_id uuid NOT NULL REFERENCES stock_location ON DELETE CASCADE,
 created_by uuid NOT NULL REFERENCES app_user,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(item_id,location_id)
);
CREATE INDEX stock_item_location_location ON stock_item_location(location_id);

-- BM 202609180003 + 202609250001 + 20261008000100: vendor master with a database-assigned V#### code.
CREATE SEQUENCE stock_vendor_code_seq AS bigint START 1 MINVALUE 1 NO CYCLE;
CREATE TABLE stock_vendor(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 code text NOT NULL UNIQUE DEFAULT ('V'||lpad(nextval('stock_vendor_code_seq')::text,4,'0')),
 name text NOT NULL CHECK(nullif(btrim(name),'') IS NOT NULL AND char_length(name)<=200),
 legal_name text CHECK(char_length(legal_name)<=300),
 tax_id text CHECK(tax_id IS NULL OR tax_id ~ '^[0-9]{13}$'),
 tax_branch_code text NOT NULL DEFAULT '00000' CHECK(tax_branch_code ~ '^[0-9]{5}$'),
 address text CHECK(char_length(address)<=500),
 contact_person text CHECK(char_length(contact_person)<=200),
 phone text CHECK(char_length(phone)<=100),
 email text CHECK(email IS NULL OR (email LIKE '%@%' AND char_length(email)<=200)),
 note text CHECK(char_length(note)<=1000),
 is_active boolean NOT NULL DEFAULT true,
 created_by uuid NOT NULL REFERENCES app_user,
 updated_by uuid REFERENCES app_user,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER SEQUENCE stock_vendor_code_seq OWNED BY stock_vendor.code;
CREATE UNIQUE INDEX stock_vendor_name_ci ON stock_vendor(lower(btrim(name)));
CREATE UNIQUE INDEX stock_vendor_tax ON stock_vendor(tax_id,tax_branch_code) WHERE tax_id IS NOT NULL;

CREATE TABLE stock_item_vendor(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 item_id uuid NOT NULL REFERENCES stock_item ON DELETE CASCADE,
 vendor_id uuid NOT NULL REFERENCES stock_vendor ON DELETE CASCADE,
 vendor_catalog_no text CHECK(char_length(vendor_catalog_no)<=120),
 is_preferred boolean NOT NULL DEFAULT false,
 created_by uuid NOT NULL REFERENCES app_user,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(item_id,vendor_id)
);
CREATE INDEX stock_item_vendor_vendor ON stock_item_vendor(vendor_id);

CREATE TABLE stock_lot(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 item_id uuid NOT NULL REFERENCES stock_item,
 lot_number text NOT NULL CHECK(nullif(btrim(lot_number),'') IS NOT NULL AND char_length(lot_number)<=120),
 expiry_date date,
 internal_qr_token text NOT NULL UNIQUE DEFAULT replace(gen_random_uuid()::text,'-',''),
 created_by uuid NOT NULL REFERENCES app_user,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(item_id,lot_number)
);
CREATE INDEX stock_lot_item ON stock_lot(item_id);

CREATE TABLE stock_transaction(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 transaction_type text NOT NULL CHECK(transaction_type IN ('receive','issue','move','adjustment','reversal')),
 reference_text text CHECK(char_length(reference_text)<=200),
 purpose_text text CHECK(char_length(purpose_text)<=200),
 note text CHECK(char_length(note)<=1000),
 override_reason text CHECK(char_length(override_reason)<=500),
 expired_confirmed boolean NOT NULL DEFAULT false,
 source_transaction_id uuid UNIQUE REFERENCES stock_transaction,
 created_by uuid NOT NULL REFERENCES app_user,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK((transaction_type='reversal' AND source_transaction_id IS NOT NULL) OR (transaction_type<>'reversal' AND source_transaction_id IS NULL))
);
CREATE INDEX stock_transaction_created ON stock_transaction(created_at DESC);

CREATE TABLE stock_movement_line(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 transaction_id uuid NOT NULL REFERENCES stock_transaction,
 lot_id uuid NOT NULL REFERENCES stock_lot,
 location_id uuid NOT NULL REFERENCES stock_location,
 quantity numeric(14,3) NOT NULL CHECK(quantity<>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX stock_movement_line_lot_location ON stock_movement_line(lot_id,location_id);
CREATE INDEX stock_movement_line_transaction ON stock_movement_line(transaction_id);

-- Append-only ledger: a mistake is corrected by a reversal, never by an edit.
CREATE TRIGGER stock_transaction_immutable BEFORE UPDATE OR DELETE ON stock_transaction FOR EACH ROW EXECUTE FUNCTION immutable_row();
CREATE TRIGGER stock_movement_line_immutable BEFORE UPDATE OR DELETE ON stock_movement_line FOR EACH ROW EXECUTE FUNCTION immutable_row();

-- BM bm_audit_logs: what each stock action did (before/after, reasons, notes). The shared audit_event chain records the
-- same actions by name only, because its details are restricted to codes.
CREATE TABLE stock_audit_log(
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 actor_id uuid NOT NULL REFERENCES app_user,
 action text NOT NULL CHECK(action ~ '^[a-z][a-zA-Z.]{2,60}$'),
 entity_type text NOT NULL CHECK(entity_type ~ '^[a-z][a-z-]{2,40}$'),
 entity_id uuid,
 detail jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(detail)='object' AND octet_length(detail::text)<=8000),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX stock_audit_log_created ON stock_audit_log(created_at DESC);
CREATE INDEX stock_audit_log_entity ON stock_audit_log(entity_id);
CREATE TRIGGER stock_audit_log_immutable BEFORE UPDATE OR DELETE ON stock_audit_log FOR EACH ROW EXECUTE FUNCTION immutable_row();

CREATE VIEW stock_lot_location_balance AS
 SELECT lot_id,location_id,coalesce(sum(quantity),0)::numeric on_hand FROM stock_movement_line GROUP BY lot_id,location_id;

-- ── Ledger functions ───────────────────────────────────────────────────────────────────────────────────────────────────
-- BM assert_bm_stock_actor: an enabled user with a current stock role. Owner 2026-12-01: LAB_STAFF does everything,
-- including what BM leaves to its Admin; LAB_CERTIFIER is the same as LAB_STAFF (migration 234).
CREATE FUNCTION stock_assert_actor(p_actor uuid) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.app_user u JOIN public.role_assignment a ON a.user_id=u.id
   WHERE u.id=p_actor AND u.enabled AND (a.role IN ('APP_ADMIN','LAB_STAFF') OR (a.role='LAB_CERTIFIER' AND a.approved_by IS NOT NULL))
   AND a.effective_from<=now() AND (a.expires_at IS NULL OR a.expires_at>now())) THEN
  RAISE EXCEPTION 'STOCK_ACTOR_REQUIRED';
 END IF;
END $$;

CREATE FUNCTION stock_lot_location_on_hand(p_lot uuid,p_location uuid) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT coalesce(sum(quantity),0)::numeric FROM public.stock_movement_line WHERE lot_id=p_lot AND location_id=p_location;
$$;

-- BM receive_bm_stock: find or create the lot by item + lot number; an existing lot must have the same expiry.
CREATE FUNCTION stock_receive(p_item uuid,p_lot_number text,p_expiry_date date,p_quantity numeric,p_location uuid,p_reference_text text,p_note text,p_actor uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_item public.stock_item; v_lot public.stock_lot; v_lot_number text:=btrim(coalesce(p_lot_number,'')); v_expiry date:=p_expiry_date; v_tx uuid;
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 IF p_quantity IS NULL OR p_quantity<=0 THEN RAISE EXCEPTION 'STOCK_QUANTITY_POSITIVE'; END IF;
 SELECT * INTO v_item FROM public.stock_item WHERE id=p_item AND is_active FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_ITEM_NOT_FOUND'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.stock_location WHERE id=p_location AND is_active) THEN RAISE EXCEPTION 'STOCK_LOCATION_NOT_FOUND'; END IF;
 IF v_item.track_lot THEN
  IF v_lot_number='' THEN RAISE EXCEPTION 'STOCK_LOT_REQUIRED'; END IF;
 ELSE v_lot_number:='NO-LOT'; v_expiry:=NULL;
 END IF;
 IF v_item.track_expiry AND v_expiry IS NULL THEN RAISE EXCEPTION 'STOCK_EXPIRY_REQUIRED'; END IF;
 IF NOT v_item.track_expiry THEN v_expiry:=NULL; END IF;
 SELECT * INTO v_lot FROM public.stock_lot WHERE item_id=p_item AND lot_number=v_lot_number FOR UPDATE;
 IF FOUND THEN
  IF v_lot.expiry_date IS DISTINCT FROM v_expiry THEN RAISE EXCEPTION 'STOCK_LOT_EXPIRY_MISMATCH'; END IF;
 ELSE
  INSERT INTO public.stock_lot(item_id,lot_number,expiry_date,created_by) VALUES(p_item,v_lot_number,v_expiry,p_actor) RETURNING * INTO v_lot;
 END IF;
 INSERT INTO public.stock_transaction(transaction_type,reference_text,note,created_by)
  VALUES('receive',nullif(btrim(coalesce(p_reference_text,'')),''),nullif(btrim(coalesce(p_note,'')),''),p_actor) RETURNING id INTO v_tx;
 INSERT INTO public.stock_movement_line(transaction_id,lot_id,location_id,quantity) VALUES(v_tx,v_lot.id,p_location,p_quantity);
 RETURN v_tx;
END $$;

-- BM issue_bm_stock (202607060001, purpose optional): FEFO — not taking the suggested lot/location needs a reason; an
-- expired lot needs an explicit confirmation.
CREATE FUNCTION stock_issue(p_lot uuid,p_location uuid,p_quantity numeric,p_purpose_text text,p_reference_text text,p_note text,p_override_reason text,p_expired_confirmed boolean,p_actor uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_lot public.stock_lot; v_item public.stock_item; v_rec_lot uuid; v_rec_location uuid; v_today date:=(now() AT TIME ZONE 'Asia/Bangkok')::date; v_tx uuid;
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 IF p_quantity IS NULL OR p_quantity<=0 THEN RAISE EXCEPTION 'STOCK_QUANTITY_POSITIVE'; END IF;
 SELECT * INTO v_lot FROM public.stock_lot WHERE id=p_lot FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_LOT_NOT_FOUND'; END IF;
 SELECT * INTO v_item FROM public.stock_item WHERE id=v_lot.item_id;
 IF NOT FOUND OR NOT v_item.is_active THEN RAISE EXCEPTION 'STOCK_ITEM_NOT_FOUND'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.stock_location WHERE id=p_location AND is_active) THEN RAISE EXCEPTION 'STOCK_LOCATION_NOT_FOUND'; END IF;
 IF public.stock_lot_location_on_hand(p_lot,p_location)<p_quantity THEN RAISE EXCEPTION 'STOCK_INSUFFICIENT'; END IF;
 IF v_item.track_expiry AND v_lot.expiry_date<v_today AND NOT coalesce(p_expired_confirmed,false) THEN RAISE EXCEPTION 'STOCK_EXPIRED_CONFIRM_REQUIRED'; END IF;
 SELECT l.id,m.location_id INTO v_rec_lot,v_rec_location
  FROM public.stock_lot l JOIN public.stock_movement_line m ON m.lot_id=l.id
  WHERE l.item_id=v_item.id AND (l.expiry_date IS NULL OR l.expiry_date>=v_today)
  GROUP BY l.id,m.location_id,l.expiry_date,l.created_at HAVING coalesce(sum(m.quantity),0)>0
  ORDER BY l.expiry_date ASC NULLS LAST,l.created_at,l.id,m.location_id LIMIT 1;
 IF v_rec_lot IS NOT NULL AND (v_rec_lot<>p_lot OR v_rec_location<>p_location) AND nullif(btrim(coalesce(p_override_reason,'')),'') IS NULL THEN
  RAISE EXCEPTION 'STOCK_OVERRIDE_REASON_REQUIRED';
 END IF;
 INSERT INTO public.stock_transaction(transaction_type,purpose_text,reference_text,note,override_reason,expired_confirmed,created_by)
  VALUES('issue',nullif(btrim(coalesce(p_purpose_text,'')),''),nullif(btrim(coalesce(p_reference_text,'')),''),nullif(btrim(coalesce(p_note,'')),''),
   nullif(btrim(coalesce(p_override_reason,'')),''),coalesce(p_expired_confirmed,false),p_actor) RETURNING id INTO v_tx;
 INSERT INTO public.stock_movement_line(transaction_id,lot_id,location_id,quantity) VALUES(v_tx,p_lot,p_location,-p_quantity);
 RETURN v_tx;
END $$;

-- BM move_bm_stock (P0 integrity: the lot is locked).
CREATE FUNCTION stock_move(p_lot uuid,p_from_location uuid,p_to_location uuid,p_quantity numeric,p_reference_text text,p_note text,p_actor uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_tx uuid;
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 IF p_quantity IS NULL OR p_quantity<=0 THEN RAISE EXCEPTION 'STOCK_QUANTITY_POSITIVE'; END IF;
 IF p_from_location=p_to_location THEN RAISE EXCEPTION 'STOCK_MOVE_SAME_LOCATION'; END IF;
 PERFORM 1 FROM public.stock_lot WHERE id=p_lot FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_LOT_NOT_FOUND'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.stock_location WHERE id=p_from_location AND is_active) THEN RAISE EXCEPTION 'STOCK_LOCATION_NOT_FOUND'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.stock_location WHERE id=p_to_location AND is_active) THEN RAISE EXCEPTION 'STOCK_LOCATION_NOT_FOUND'; END IF;
 IF public.stock_lot_location_on_hand(p_lot,p_from_location)<p_quantity THEN RAISE EXCEPTION 'STOCK_INSUFFICIENT'; END IF;
 INSERT INTO public.stock_transaction(transaction_type,reference_text,note,created_by)
  VALUES('move',nullif(btrim(coalesce(p_reference_text,'')),''),nullif(btrim(coalesce(p_note,'')),''),p_actor) RETURNING id INTO v_tx;
 INSERT INTO public.stock_movement_line(transaction_id,lot_id,location_id,quantity) VALUES(v_tx,p_lot,p_from_location,-p_quantity),(v_tx,p_lot,p_to_location,p_quantity);
 RETURN v_tx;
END $$;

-- BM adjust_bm_stock: signed quantity, a reason is required, the balance never goes negative.
CREATE FUNCTION stock_adjust(p_lot uuid,p_location uuid,p_quantity numeric,p_reference_text text,p_note text,p_actor uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_tx uuid;
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 IF p_quantity IS NULL OR p_quantity=0 THEN RAISE EXCEPTION 'STOCK_ADJUST_ZERO'; END IF;
 IF nullif(btrim(coalesce(p_note,'')),'') IS NULL THEN RAISE EXCEPTION 'STOCK_REASON_REQUIRED'; END IF;
 PERFORM 1 FROM public.stock_lot WHERE id=p_lot FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_LOT_NOT_FOUND'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.stock_location WHERE id=p_location AND is_active) THEN RAISE EXCEPTION 'STOCK_LOCATION_NOT_FOUND'; END IF;
 IF public.stock_lot_location_on_hand(p_lot,p_location)+p_quantity<0 THEN RAISE EXCEPTION 'STOCK_NEGATIVE'; END IF;
 INSERT INTO public.stock_transaction(transaction_type,reference_text,note,created_by)
  VALUES('adjustment',nullif(btrim(coalesce(p_reference_text,'')),''),btrim(p_note),p_actor) RETURNING id INTO v_tx;
 INSERT INTO public.stock_movement_line(transaction_id,lot_id,location_id,quantity) VALUES(v_tx,p_lot,p_location,p_quantity);
 RETURN v_tx;
END $$;

-- BM reverse_bm_stock_transaction: once per transaction, never a reversal, lots locked in id order, no negative balance.
CREATE FUNCTION stock_reverse(p_transaction uuid,p_reason text,p_actor uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_source public.stock_transaction; v_line public.stock_movement_line; v_tx uuid;
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 IF nullif(btrim(coalesce(p_reason,'')),'') IS NULL THEN RAISE EXCEPTION 'STOCK_REASON_REQUIRED'; END IF;
 SELECT * INTO v_source FROM public.stock_transaction WHERE id=p_transaction FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_TRANSACTION_NOT_FOUND'; END IF;
 IF v_source.transaction_type='reversal' THEN RAISE EXCEPTION 'STOCK_REVERSAL_OF_REVERSAL'; END IF;
 PERFORM 1 FROM public.stock_lot WHERE id IN(SELECT DISTINCT lot_id FROM public.stock_movement_line WHERE transaction_id=v_source.id) ORDER BY id FOR UPDATE;
 IF EXISTS(SELECT 1 FROM public.stock_transaction WHERE source_transaction_id=v_source.id) THEN RAISE EXCEPTION 'STOCK_ALREADY_REVERSED'; END IF;
 FOR v_line IN SELECT * FROM public.stock_movement_line WHERE transaction_id=v_source.id LOOP
  IF public.stock_lot_location_on_hand(v_line.lot_id,v_line.location_id)-v_line.quantity<0 THEN RAISE EXCEPTION 'STOCK_NEGATIVE'; END IF;
 END LOOP;
 INSERT INTO public.stock_transaction(transaction_type,note,source_transaction_id,created_by) VALUES('reversal',btrim(p_reason),v_source.id,p_actor) RETURNING id INTO v_tx;
 INSERT INTO public.stock_movement_line(transaction_id,lot_id,location_id,quantity)
  SELECT v_tx,lot_id,location_id,-quantity FROM public.stock_movement_line WHERE transaction_id=v_source.id;
 RETURN v_tx;
END $$;

-- BM update_bm_stock_lot: correct a lot number / expiry at its source; every transaction reads the corrected label.
-- Returns the label before the change (NULL when nothing changed) so the caller can audit it.
CREATE FUNCTION stock_update_lot(p_lot uuid,p_lot_number text,p_expiry_date date,p_reason text,p_actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE v_lot public.stock_lot; v_item public.stock_item; v_number text:=btrim(coalesce(p_lot_number,'')); v_reason text:=btrim(coalesce(p_reason,''));
BEGIN
 PERFORM public.stock_assert_actor(p_actor);
 IF v_reason='' THEN RAISE EXCEPTION 'STOCK_REASON_REQUIRED'; END IF;
 IF char_length(v_reason)>500 THEN RAISE EXCEPTION 'STOCK_REASON_TOO_LONG'; END IF;
 IF v_number='' THEN RAISE EXCEPTION 'STOCK_LOT_REQUIRED'; END IF;
 IF char_length(v_number)>120 THEN RAISE EXCEPTION 'STOCK_LOT_TOO_LONG'; END IF;
 SELECT * INTO v_lot FROM public.stock_lot WHERE id=p_lot FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'STOCK_LOT_NOT_FOUND'; END IF;
 SELECT * INTO v_item FROM public.stock_item WHERE id=v_lot.item_id FOR SHARE;
 IF NOT v_item.track_lot AND v_number<>'NO-LOT' THEN RAISE EXCEPTION 'STOCK_ITEM_NO_LOT_TRACKING'; END IF;
 IF v_item.track_expiry AND p_expiry_date IS NULL THEN RAISE EXCEPTION 'STOCK_EXPIRY_REQUIRED'; END IF;
 IF NOT v_item.track_expiry AND p_expiry_date IS NOT NULL THEN RAISE EXCEPTION 'STOCK_ITEM_NO_EXPIRY_TRACKING'; END IF;
 IF EXISTS(SELECT 1 FROM public.stock_lot WHERE item_id=v_lot.item_id AND lot_number=v_number AND id<>p_lot) THEN RAISE EXCEPTION 'STOCK_LOT_DUPLICATE'; END IF;
 IF v_lot.lot_number=v_number AND v_lot.expiry_date IS NOT DISTINCT FROM p_expiry_date THEN RETURN NULL; END IF;
 UPDATE public.stock_lot SET lot_number=v_number,expiry_date=p_expiry_date WHERE id=p_lot;
 RETURN jsonb_build_object('lotNumber',v_lot.lot_number,'expiryDate',v_lot.expiry_date);
END $$;

REVOKE ALL ON stock_category,stock_location,stock_item,stock_item_location,stock_vendor,stock_item_vendor,stock_lot,stock_transaction,stock_movement_line,stock_lot_location_balance,stock_audit_log FROM PUBLIC;
REVOKE ALL ON FUNCTION stock_assert_actor(uuid),stock_lot_location_on_hand(uuid,uuid),stock_receive(uuid,text,date,numeric,uuid,text,text,uuid),
 stock_issue(uuid,uuid,numeric,text,text,text,text,boolean,uuid),stock_move(uuid,uuid,uuid,numeric,text,text,uuid),stock_adjust(uuid,uuid,numeric,text,text,uuid),
 stock_reverse(uuid,text,uuid),stock_update_lot(uuid,text,date,text,uuid) FROM PUBLIC;
-- roles.sql repeats these grants on a fresh install. Master data is edited by the web role; lots and the ledger only through the functions.
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='app_rw') THEN
  GRANT SELECT,INSERT,UPDATE,DELETE ON stock_category,stock_location,stock_item,stock_item_location,stock_vendor,stock_item_vendor TO app_rw;
  GRANT USAGE ON SEQUENCE stock_vendor_code_seq TO app_rw;
  GRANT SELECT ON stock_lot,stock_transaction,stock_movement_line,stock_lot_location_balance TO app_rw;
  GRANT SELECT,INSERT ON stock_audit_log TO app_rw;GRANT USAGE ON SEQUENCE stock_audit_log_id_seq TO app_rw;
  GRANT EXECUTE ON FUNCTION stock_receive(uuid,text,date,numeric,uuid,text,text,uuid),stock_issue(uuid,uuid,numeric,text,text,text,text,boolean,uuid),
   stock_move(uuid,uuid,uuid,numeric,text,text,uuid),stock_adjust(uuid,uuid,numeric,text,text,uuid),stock_reverse(uuid,text,uuid),stock_update_lot(uuid,text,date,text,uuid) TO app_rw;
 END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='report_ro') THEN
  GRANT SELECT ON stock_category,stock_location,stock_item,stock_item_location,stock_vendor,stock_item_vendor,stock_lot,stock_transaction,stock_movement_line,stock_lot_location_balance,stock_audit_log TO report_ro;
 END IF;
END $$;
