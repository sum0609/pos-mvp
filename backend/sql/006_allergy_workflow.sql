BEGIN;

ALTER TABLE pos.orders
  ADD COLUMN IF NOT EXISTS allergy_status TEXT NOT NULL DEFAULT 'not_asked',
  ADD COLUMN IF NOT EXISTS allergy_details JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS allergy_recorded_by UUID REFERENCES pos.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS allergy_recorded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS allergy_confirmed_by UUID REFERENCES pos.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS allergy_confirmed_at TIMESTAMPTZ;

DO $$ BEGIN
  ALTER TABLE pos.orders ADD CONSTRAINT orders_allergy_status_check
    CHECK (allergy_status IN ('not_asked','none','declared'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS pos.order_allergy_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES pos.orders(id) ON DELETE CASCADE,
  user_id UUID REFERENCES pos.users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('recorded','updated','send_confirmed')),
  allergy_status TEXT NOT NULL CHECK (allergy_status IN ('none','declared')),
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS order_allergy_events_order_idx
  ON pos.order_allergy_events(order_id, created_at DESC);

COMMIT;
