-- หลักฐานประกอบปัญหาผู้ขาย (Owner 2026-12-01, round S2): port of Stock-BM bm_attachments with entity_type 'vendor-issue' and kind
-- 'vendor-issue-evidence' (images or PDF, attachable only while the issue is open, removable). Bytes are stored like the stock
-- photos (migration 237): content-addressed under the photo storage root, served only through an authenticated endpoint.
-- A removed file keeps its row (who removed it, when) and stops showing.
CREATE TABLE stock_vendor_issue_evidence(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 issue_id uuid NOT NULL REFERENCES stock_vendor_issue,
 root_id uuid NOT NULL REFERENCES run_photo_storage_root,
 sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),
 byte_size bigint NOT NULL CHECK(byte_size>0),
 media_type text NOT NULL CHECK(media_type IN ('image/jpeg','image/png','image/webp','image/heic','image/heif','application/pdf')),
 original_name text NOT NULL CHECK(length(original_name) BETWEEN 1 AND 200 AND original_name !~ '[[:cntrl:]/\\]'),
 idempotency_key text NOT NULL UNIQUE CHECK(idempotency_key ~ '^[A-Za-z0-9_-]{16,80}$'),
 uploaded_by uuid NOT NULL REFERENCES app_user, uploaded_at timestamptz NOT NULL DEFAULT now(),
 removed_by uuid REFERENCES app_user, removed_at timestamptz,
 CHECK((removed_at IS NULL)=(removed_by IS NULL))
);
CREATE INDEX stock_vendor_issue_evidence_issue ON stock_vendor_issue_evidence(issue_id) WHERE removed_at IS NULL;

REVOKE ALL ON stock_vendor_issue_evidence FROM PUBLIC;
-- roles.sql repeats these grants on a fresh install.
DO $$ BEGIN
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='app_rw') THEN GRANT SELECT,INSERT,UPDATE ON stock_vendor_issue_evidence TO app_rw; END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname='report_ro') THEN GRANT SELECT ON stock_vendor_issue_evidence TO report_ro; END IF;
END $$;
