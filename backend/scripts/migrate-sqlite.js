import { execFileSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import bcrypt from 'bcryptjs';
import { transaction, closePool, getNextOrderNo } from '../src/db.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const sqliteFile = process.env.SQLITE_FILE || path.join(here, '..', 'pos.db');
const idMaps = new Map();
const mapped = (table, oldId) => idMaps.get(`${table}:${oldId}`);
const remember = (table, oldId) => { const id = crypto.randomUUID(); idMaps.set(`${table}:${oldId}`, id); return id; };
const rows = table => {
  try {
    const output = execFileSync('sqlite3', ['-json', sqliteFile, `SELECT * FROM ${table}`], { encoding: 'utf8' });
    return JSON.parse(output || '[]');
  } catch (error) {
    if (String(error.stderr || error.message).includes('no such table')) return [];
    throw error;
  }
};
const yes = value => value === 1 || value === true;

const source = Object.fromEntries([
  'users','menus','categories','products','tables','addon_categories','addon_items',
  'product_addon_map','orders','order_items','table_sessions'
].map(table => [table, rows(table)]));

for (const table of ['users','menus','categories','products','tables','addon_categories','addon_items','orders','order_items','table_sessions']) {
  source[table].forEach(row => remember(table, row.id));
}

try {
  await transaction(async client => {
    for (const row of source.users) {
      await client.query(`INSERT INTO pos.users(id,username,first_name,last_name,pin_hash,role,status,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(username) DO NOTHING`,
        [mapped('users',row.id),row.username,row.first_name,row.last_name,await bcrypt.hash(String(row.pin),10),row.role,row.status,row.created_at]);
    }
    for (const row of source.menus) await client.query(`INSERT INTO pos.menus(id,name,is_active,is_discountable,created_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO NOTHING`,[mapped('menus',row.id),row.name,yes(row.is_active),yes(row.is_discountable),row.created_at]);
    for (const row of source.categories) await client.query(`INSERT INTO pos.categories(id,menu_id,name,color,sort_order,is_active,is_discountable,available_from,available_to,category_type,target_printer,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT(id) DO NOTHING`,[mapped('categories',row.id),mapped('menus',row.menu_id),row.name,row.color,row.sort_order,yes(row.is_active),yes(row.is_discountable),row.available_from||'00:00',row.available_to||'23:59',row.category_type||0,row.target_printer||0,row.created_at]);
    for (const row of source.products) await client.query(`INSERT INTO pos.products(id,category_id,name,price_cents,vat_percent,barcode,color,is_active,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(id) DO NOTHING`,[mapped('products',row.id),mapped('categories',row.category_id),row.name,row.price_cents,row.vat_percent,row.barcode,row.color,yes(row.is_active),row.created_at]);
    for (const row of source.tables) await client.query(`INSERT INTO pos.tables(id,name,capacity,status,is_active,created_at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO NOTHING`,[mapped('tables',row.id),row.name,row.capacity,row.status||'available',yes(row.is_active),row.created_at]);
    for (const row of source.addon_categories) await client.query(`INSERT INTO pos.addon_categories(id,name,selection_type,is_active,created_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT(id) DO NOTHING`,[mapped('addon_categories',row.id),row.name,row.selection_type,yes(row.is_active),row.created_at]);
    for (const row of source.addon_items) await client.query(`INSERT INTO pos.addon_items(id,category_id,name,price_cents,is_active,created_at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO NOTHING`,[mapped('addon_items',row.id),mapped('addon_categories',row.category_id),row.name,row.price_cents,yes(row.is_active),row.created_at]);
    for (const row of source.product_addon_map) await client.query(`INSERT INTO pos.product_addon_map(product_id,addon_category_id,sort_order,created_at) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,[mapped('products',row.product_id),mapped('addon_categories',row.addon_category_id),row.sort_order,row.created_at]);
    for (const row of source.orders) {
      const orderNo = await getNextOrderNo(client);
      await client.query(`INSERT INTO pos.orders(id,order_no,user_id,table_id,status,discount_percent,discount_total_cents,deposit_amount_cents,tip_amount_cents,payment_method,order_type,subtotal_cents,vat_total_cents,grand_total_cents,amount_paid_cents,change_due_cents,created_at,paid_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) ON CONFLICT(id) DO NOTHING`,[mapped('orders',row.id),orderNo,mapped('users',row.user_id),mapped('tables',row.table_id),row.status,row.discount_percent||0,row.discount_total_cents||row.total_discount_cents||0,row.deposit_amount_cents||0,row.tip_amount_cents||0,row.payment_method,row.order_type||'walk_in',row.subtotal_cents||0,row.vat_total_cents||0,row.grand_total_cents||0,row.amount_paid_cents||0,row.change_due_cents||0,row.created_at,row.status==='paid'?row.created_at:null]);
    }
    for (const row of source.order_items) await client.query(`INSERT INTO pos.order_items(id,order_id,product_id,product_name,qty,unit_price_cents,vat_percent,discount_amount_cents,note,addons,line_total_cents,sent_to_kitchen,item_status) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13) ON CONFLICT(id) DO NOTHING`,[mapped('order_items',row.id),mapped('orders',row.order_id),mapped('products',row.product_id),row.product_name,Math.max(0,row.qty),row.unit_price_cents,row.vat_percent,row.discount_amount_cents||0,row.note||'',row.addons||'[]',row.line_total_cents||0,yes(row.sent_to_kitchen),row.item_status||'active']);
    for (const row of source.table_sessions) await client.query(`INSERT INTO pos.table_sessions(id,table_id,order_id,covers,start_time,is_active,closed_at,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(id) DO NOTHING`,[mapped('table_sessions',row.id),mapped('tables',row.table_id),mapped('orders',row.order_id),row.covers,row.start_time,yes(row.is_active),row.closed_at,row.created_at]);
  });
  console.log('SQLite data migrated successfully. Existing SQLite files were not modified.');
} finally {
  await closePool();
}
