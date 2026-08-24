BEGIN;
CREATE SCHEMA IF NOT EXISTS pos;
CREATE SEQUENCE IF NOT EXISTS pos.order_number_seq START 1;

CREATE TABLE IF NOT EXISTS pos.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  staff_id INTEGER UNIQUE REFERENCES public.staff(id) ON DELETE SET NULL,
  username TEXT NOT NULL UNIQUE, first_name TEXT NOT NULL, last_name TEXT NOT NULL,
  pin_hash TEXT NOT NULL, role TEXT NOT NULL CHECK (role IN ('manager','staff')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS pos.menus (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true, is_discountable BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS pos.categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), menu_id UUID NOT NULL REFERENCES pos.menus(id),
  name TEXT NOT NULL, color TEXT DEFAULT '#d1fae5', sort_order INTEGER DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true, is_discountable BOOLEAN NOT NULL DEFAULT true,
  available_from TIME NOT NULL DEFAULT '00:00', available_to TIME NOT NULL DEFAULT '23:59',
  category_type SMALLINT NOT NULL DEFAULT 0, target_printer SMALLINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS pos.products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), category_id UUID NOT NULL REFERENCES pos.categories(id),
  name TEXT NOT NULL, price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  vat_percent NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (vat_percent BETWEEN 0 AND 100),
  barcode TEXT, color TEXT DEFAULT '#ffffff', is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS products_barcode_unique ON pos.products(barcode) WHERE barcode IS NOT NULL AND barcode <> '';
CREATE TABLE IF NOT EXISTS pos.tables (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), branch_id INTEGER REFERENCES public.branches(id) ON DELETE SET NULL,
  name TEXT NOT NULL, capacity INTEGER NOT NULL DEFAULT 2 CHECK (capacity > 0),
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','occupied','reserved')),
  is_active BOOLEAN NOT NULL DEFAULT true, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE (branch_id,name)
);
CREATE TABLE IF NOT EXISTS pos.orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_no BIGINT NOT NULL UNIQUE DEFAULT nextval('pos.order_number_seq'),
  user_id UUID NOT NULL REFERENCES pos.users(id), branch_id INTEGER REFERENCES public.branches(id) ON DELETE SET NULL,
  table_id UUID REFERENCES pos.tables(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('open','held','paid','cancelled')),
  discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (discount_percent BETWEEN 0 AND 100),
  discount_total_cents INTEGER NOT NULL DEFAULT 0, deposit_amount_cents INTEGER NOT NULL DEFAULT 0,
  tip_amount_cents INTEGER NOT NULL DEFAULT 0, payment_method TEXT, order_type TEXT NOT NULL DEFAULT 'walk_in',
  subtotal_cents INTEGER NOT NULL DEFAULT 0, vat_total_cents INTEGER NOT NULL DEFAULT 0,
  grand_total_cents INTEGER NOT NULL DEFAULT 0, amount_paid_cents INTEGER NOT NULL DEFAULT 0,
  change_due_cents INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), paid_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS pos.order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_id UUID NOT NULL REFERENCES pos.orders(id) ON DELETE CASCADE,
  product_id UUID REFERENCES pos.products(id) ON DELETE SET NULL, product_name TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK (qty >= 0), unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
  vat_percent NUMERIC(5,2) NOT NULL DEFAULT 0, discount_amount_cents INTEGER NOT NULL DEFAULT 0,
  note TEXT, addons JSONB NOT NULL DEFAULT '[]'::jsonb, course TEXT, line_total_cents INTEGER NOT NULL,
  sent_to_kitchen BOOLEAN NOT NULL DEFAULT false,
  item_status TEXT NOT NULL DEFAULT 'active' CHECK (item_status IN ('active','void','refunded')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS pos.table_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), table_id UUID NOT NULL REFERENCES pos.tables(id),
  order_id UUID NOT NULL UNIQUE REFERENCES pos.orders(id), covers INTEGER CHECK (covers > 0),
  start_time TIMESTAMPTZ NOT NULL DEFAULT NOW(), is_active BOOLEAN NOT NULL DEFAULT true,
  closed_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_session_per_table ON pos.table_sessions(table_id) WHERE is_active;
CREATE TABLE IF NOT EXISTS pos.addon_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL,
  selection_type TEXT NOT NULL DEFAULT 'single' CHECK (selection_type IN ('single','multiple')),
  is_active BOOLEAN NOT NULL DEFAULT true, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS pos.addon_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), category_id UUID NOT NULL REFERENCES pos.addon_categories(id) ON DELETE CASCADE,
  name TEXT NOT NULL, price_cents INTEGER NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  is_active BOOLEAN NOT NULL DEFAULT true, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS pos.product_addon_map (
  product_id UUID NOT NULL REFERENCES pos.products(id) ON DELETE CASCADE,
  addon_category_id UUID NOT NULL REFERENCES pos.addon_categories(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (product_id,addon_category_id)
);
CREATE TABLE IF NOT EXISTS pos.shifts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES pos.users(id),
  staff_shift_id INTEGER REFERENCES public.shifts(id) ON DELETE SET NULL,
  opening_cash_cents INTEGER NOT NULL DEFAULT 0, expected_cash_cents INTEGER NOT NULL DEFAULT 0,
  closing_cash_cents INTEGER, start_time TIMESTAMPTZ NOT NULL DEFAULT NOW(), end_time TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS pos.audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID REFERENCES pos.users(id) ON DELETE SET NULL,
  action TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id UUID, note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS orders_user_idx ON pos.orders(user_id);
CREATE INDEX IF NOT EXISTS orders_created_idx ON pos.orders(created_at);
CREATE INDEX IF NOT EXISTS orders_status_created_idx ON pos.orders(status,created_at DESC);
CREATE INDEX IF NOT EXISTS order_items_order_idx ON pos.order_items(order_id);
CREATE INDEX IF NOT EXISTS products_category_idx ON pos.products(category_id);
SELECT setval('pos.order_number_seq', GREATEST(COALESCE((SELECT MAX(order_no) FROM pos.orders),0)+1,1), false);
COMMIT;
