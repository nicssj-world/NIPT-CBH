-- สแกนบาร์โค้ดผู้ผลิต (Owner 2026-12-01, round S3: no stock QR stickers; scan the manufacturer's barcode on the box).
-- Port of Stock-BM 202609180001 stock barcode tables (item barcodes = GTIN / package code, lot barcodes) and the barcode
-- evidence of BM receipt lines (202609180004 + 202609180010), kept here in a side table so the receipt line table is unchanged.
-- Scanned identifiers are additive evidence: they never rewrite an item or a lot.
CREATE TABLE stock_item_barcode(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 item_id uuid NOT NULL REFERENCES stock_item ON DELETE CASCADE,
 barcode text NOT NULL CHECK(nullif(btrim(barcode),'') IS NOT NULL AND char_length(barcode)<=200),
 symbology text CHECK(char_length(symbology)<=20),
 standard text CHECK(standard IS NULL OR standard IN ('gs1','hibc','manual')),
 created_by uuid NOT NULL REFERENCES app_user,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(item_id,barcode)
);
CREATE INDEX stock_item_barcode_barcode ON stock_item_barcode(barcode);

CREATE TABLE stock_lot_barcode(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 lot_id uuid NOT NULL REFERENCES stock_lot,
 barcode text NOT NULL CHECK(nullif(btrim(barcode),'') IS NOT NULL AND char_length(barcode)<=500),
 symbology text CHECK(char_length(symbology)<=20),
 standard text CHECK(standard IS NULL OR standard IN ('gs1','hibc','manual')),
 raw_payload text CHECK(char_length(raw_payload)<=4000),
 created_by uuid NOT NULL REFERENCES app_user,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(lot_id,barcode)
);
CREATE INDEX stock_lot_barcode_barcode ON stock_lot_barcode(barcode);

-- What was scanned for a receipt line (BM bm_receipt_lines.barcode_*): GTIN, lot, dates, AI 240, serial.
CREATE TABLE stock_receipt_line_barcode(
 receipt_line_id uuid PRIMARY KEY REFERENCES stock_receipt_line ON DELETE CASCADE,
 barcode_raw text NOT NULL CHECK(char_length(barcode_raw) BETWEEN 1 AND 4000),
 symbology text CHECK(char_length(symbology)<=20),
 standard text CHECK(standard IS NULL OR standard IN ('gs1','hibc')),
 gtin text CHECK(char_length(gtin)<=20),
 lot text CHECK(char_length(lot)<=120),
 expiry date, manufacture_date date, best_before date,
 additional_product_id text CHECK(char_length(additional_product_id)<=60),
 serial text CHECK(char_length(serial)<=60)
);

REVOKE ALL ON stock_item_barcode,stock_lot_barcode,stock_receipt_line_barcode FROM PUBLIC;
-- roles.sql repeats these grants on a fresh install.
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='app_rw') THEN
  GRANT SELECT,INSERT,DELETE ON stock_item_barcode TO app_rw;
  GRANT SELECT,INSERT ON stock_lot_barcode TO app_rw;
  GRANT SELECT,INSERT,DELETE ON stock_receipt_line_barcode TO app_rw;
 END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='report_ro') THEN GRANT SELECT ON stock_item_barcode,stock_lot_barcode,stock_receipt_line_barcode TO report_ro; END IF;
END $$;
