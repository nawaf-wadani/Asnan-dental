-- Undo 0003_email_orders: the orders-by-email feature was removed on 2026-12-02.
-- 0003 already ran in production, so it stays and this migration reverses it.

DROP TABLE IF EXISTS email_imports;
ALTER TABLE catalog_items DROP COLUMN IF EXISTS needs_review;
ALTER TABLE catalog_items DROP COLUMN IF EXISTS source;
