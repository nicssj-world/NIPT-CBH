-- Supplier Bill (.xlsx) import for receiving (Owner 2026-12-01, stock round S4): port of Stock-BM
-- 20261119000200_bm_supplier_bill_import.sql.
-- 1) Receipts created from an imported Bill are recorded with source 'import'.
-- 2) Remembered supplier code -> item mappings (RDTH Code / Material No.), scoped per vendor. In BM, Admin mappings are
--    approved at once and Staff mappings wait for Admin approval; in NIPT LAB_STAFF does everything (Owner 2026-12-01), so
--    the app approves at once. The pending state and review stay so the table and its rules are BM's.
CREATE TABLE stock_supplier_item_code(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 vendor_id uuid NOT NULL REFERENCES stock_vendor ON DELETE RESTRICT,
 code_kind text NOT NULL CHECK(code_kind IN ('rdth','material')),
 code_raw text NOT NULL CHECK(nullif(btrim(code_raw),'') IS NOT NULL AND char_length(code_raw)<=120),
 code_normalized text NOT NULL CHECK(code_normalized ~ '^[A-Z0-9]{1,120}$'),
 stock_item_id uuid NOT NULL REFERENCES stock_item ON DELETE RESTRICT,
 description_text text CHECK(description_text IS NULL OR char_length(description_text)<=500),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','revoked')),
 requested_by uuid NOT NULL REFERENCES app_user,
 requested_at timestamptz NOT NULL DEFAULT now(),
 reviewed_by uuid REFERENCES app_user,
 reviewed_at timestamptz,
 review_note text CHECK(review_note IS NULL OR char_length(review_note)<=1000),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK((status='pending')=(reviewed_at IS NULL)),
 CHECK((reviewed_by IS NULL)=(reviewed_at IS NULL))
);
-- One live (pending or approved) mapping per vendor + code.
CREATE UNIQUE INDEX stock_supplier_item_code_live_key ON stock_supplier_item_code(vendor_id,code_kind,code_normalized) WHERE status IN ('pending','approved');
CREATE INDEX stock_supplier_item_code_vendor ON stock_supplier_item_code(vendor_id,status);

-- Where a receipt came from (BM bm_receipts.source: manual / scan / import; BM's retired OCR value is not carried).
ALTER TABLE stock_receipt ADD COLUMN source text NOT NULL DEFAULT 'manual' CHECK(source IN ('manual','scan','import'));

REVOKE ALL ON stock_supplier_item_code FROM PUBLIC;
-- roles.sql repeats these grants on a fresh install.
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='app_rw') THEN GRANT SELECT,INSERT,UPDATE ON stock_supplier_item_code TO app_rw; END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='report_ro') THEN GRANT SELECT ON stock_supplier_item_code TO report_ro; END IF;
END $$;
