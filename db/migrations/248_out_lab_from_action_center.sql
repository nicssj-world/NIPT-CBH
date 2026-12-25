-- ส่ง OUT LAB from the Action Center (Owner 2026-12-25): a sample already on a Task List (even analysed in HALOS) is sent to an outside lab.
-- The attempt done here is superseded like a Re-Library and a new attempt is created already marked ส่ง OUT LAB. An attempt -2 or later
-- must belong to a repeat order (migration 171), so that order has its own level OUT_LAB and is closed (Completed) at once: no open
-- repeat, no "ตรวจซ้ำ" badge, and it is not counted as a Re-Library / Re-Extraction.
ALTER TABLE repeat_work_order DROP CONSTRAINT repeat_work_order_level_check;
ALTER TABLE repeat_work_order ADD CONSTRAINT repeat_work_order_level_check CHECK(level IN ('RE_LIBRARY','RE_EXTRACTION','OUT_LAB'));
