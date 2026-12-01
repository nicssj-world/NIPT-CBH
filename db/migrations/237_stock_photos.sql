-- รูปน้ำยาและรูปตำแหน่งจัดเก็บ (Owner 2026-12-01): Stock-BM has no item photos; NIPT adds several photos per reagent item
-- (one of them the main photo, shown as the item's thumbnail) and photos of a storage location. Bytes are stored like the
-- Run photos (migration 103): content-addressed under the active photo storage root, never public, read through an
-- authenticated endpoint. A removed photo keeps its row (who removed it, when) and stops showing.
CREATE TABLE stock_photo(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 item_id uuid REFERENCES stock_item ON DELETE CASCADE,
 location_id uuid REFERENCES stock_location ON DELETE CASCADE,
 root_id uuid NOT NULL REFERENCES run_photo_storage_root,
 sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),
 byte_size bigint NOT NULL CHECK(byte_size>0),
 media_type text NOT NULL CHECK(media_type IN ('image/jpeg','image/png','image/webp','image/heic','image/heif')),
 width integer CHECK(width>0),height integer CHECK(height>0),
 thumb_sha256 text CHECK(thumb_sha256 ~ '^[a-f0-9]{64}$'),thumb_bytes integer CHECK(thumb_bytes>0),
 original_name text NOT NULL CHECK(length(original_name) BETWEEN 1 AND 200 AND original_name !~ '[[:cntrl:]/\\]'),
 caption text NOT NULL DEFAULT '' CHECK(length(caption)<=500 AND caption !~ '[\x01-\x08\x0b\x0c\x0e-\x1f]'),
 is_primary boolean NOT NULL DEFAULT false,
 idempotency_key text NOT NULL UNIQUE CHECK(idempotency_key ~ '^[A-Za-z0-9_-]{16,80}$'),
 uploaded_by uuid NOT NULL REFERENCES app_user,uploaded_at timestamptz NOT NULL DEFAULT now(),
 removed_by uuid REFERENCES app_user,removed_at timestamptz,
 CHECK((item_id IS NULL)<>(location_id IS NULL)),
 CHECK((thumb_sha256 IS NULL)=(thumb_bytes IS NULL)),
 CHECK((removed_at IS NULL)=(removed_by IS NULL)),
 CHECK(removed_at IS NULL OR NOT is_primary),
 CHECK(location_id IS NULL OR NOT is_primary)
);
CREATE INDEX stock_photo_item ON stock_photo(item_id) WHERE removed_at IS NULL;
CREATE INDEX stock_photo_location ON stock_photo(location_id) WHERE removed_at IS NULL;
-- One main photo per item.
CREATE UNIQUE INDEX stock_photo_one_primary ON stock_photo(item_id) WHERE is_primary;

REVOKE ALL ON stock_photo FROM PUBLIC;
-- roles.sql repeats these grants on a fresh install.
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='app_rw') THEN GRANT SELECT,INSERT,UPDATE ON stock_photo TO app_rw; END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='report_ro') THEN GRANT SELECT ON stock_photo TO report_ro; END IF;
END $$;
