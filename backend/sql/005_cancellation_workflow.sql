BEGIN;

CREATE TABLE IF NOT EXISTS pos.cancellation_reasons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  applies_to TEXT NOT NULL DEFAULT 'both' CHECK (applies_to IN ('item','order','both')),
  requires_note BOOLEAN NOT NULL DEFAULT false,
  requires_manager BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE pos.order_items
  ADD COLUMN IF NOT EXISTS production_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS production_target SMALLINT,
  ADD COLUMN IF NOT EXISTS void_reason_id UUID REFERENCES pos.cancellation_reasons(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS void_reason_note TEXT,
  ADD COLUMN IF NOT EXISTS void_value_cents INTEGER NOT NULL DEFAULT 0;

UPDATE pos.order_items SET production_sent_at=COALESCE(updated_at,created_at)
WHERE sent_to_kitchen AND production_sent_at IS NULL;

UPDATE pos.order_items oi SET production_target=c.target_printer
FROM pos.products p JOIN pos.categories c ON c.id=p.category_id
WHERE oi.product_id=p.id AND oi.sent_to_kitchen AND oi.production_target IS NULL;

ALTER TABLE pos.orders
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_by UUID REFERENCES pos.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cancel_reason_id UUID REFERENCES pos.cancellation_reasons(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cancel_reason_note TEXT,
  ADD COLUMN IF NOT EXISTS cancelled_value_cents INTEGER NOT NULL DEFAULT 0;

INSERT INTO pos.cancellation_reasons(name,applies_to,requires_note,sort_order) VALUES
  ('Customer changed mind','both',false,10),
  ('Customer cancelled item','item',false,20),
  ('Customer walked out','order',false,30),
  ('Entered by mistake','both',false,40),
  ('Duplicate item or order','both',false,50),
  ('Wrong options or add-ons','item',false,60),
  ('Out of stock','both',false,70),
  ('Unable to fulfil','both',false,80),
  ('Quality issue','item',false,90),
  ('Other','both',true,100)
ON CONFLICT(name) DO NOTHING;

CREATE INDEX IF NOT EXISTS cancellation_reasons_active_idx ON pos.cancellation_reasons(is_active,sort_order);
CREATE INDEX IF NOT EXISTS order_items_voided_idx ON pos.order_items(voided_at) WHERE item_status='void';
COMMIT;
