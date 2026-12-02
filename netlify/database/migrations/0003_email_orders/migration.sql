-- Orders that arrive by email (e.g. from the Grok ordering bot) at the orders@ mailbox.

-- Items the app created by itself (from an emailed order) are flagged until an admin checks them.
ALTER TABLE catalog_items ADD COLUMN needs_review BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE catalog_items ADD COLUMN source TEXT;

-- One row per email the importer has looked at, so an email is never imported twice.
CREATE TABLE email_imports (
  id            SERIAL PRIMARY KEY,
  message_id    TEXT NOT NULL UNIQUE,
  from_email    TEXT NOT NULL,
  subject       TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL CHECK (status IN ('imported', 'rejected', 'empty')),
  order_id      INTEGER REFERENCES orders (id) ON DELETE SET NULL,
  created_items INTEGER NOT NULL DEFAULT 0,
  detail        JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX email_imports_created_at_idx ON email_imports (created_at DESC);
