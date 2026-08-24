BEGIN;
ALTER TABLE pos.orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE pos.orders ADD CONSTRAINT orders_status_check CHECK (status IN ('open','held','paid','cancelled'));

-- Existing unpaid orders attached to live tables are open table orders, not held orders.
UPDATE pos.orders o
SET status = 'open'
WHERE o.status = 'held'
  AND EXISTS (
    SELECT 1 FROM pos.table_sessions ts
    WHERE ts.order_id = o.id AND ts.is_active
  );
COMMIT;
