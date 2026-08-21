import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import { pool, query, transaction, getNextOrderNo } from './db.js';

const app = express();
const port = Number(process.env.PORT || 4000);
app.use(cors({ origin: process.env.FRONTEND_ORIGIN?.split(',') || true, credentials: true }));
app.use(express.json({ limit: '1mb' }));

const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bool = value => value === true || value === 1 || value === '1';
const uuid = () => crypto.randomUUID();

function calculateTotals(items, discountPercent = 0) {
  const discount = Math.min(100, Math.max(0, Number(discountPercent || 0)));
  return items.reduce((totals, item) => {
    const line = Number(item.qty) * Number(item.unit_price_cents);
    const lineDiscount = item.is_discountable ? Math.round(line * discount / 100) : 0;
    const taxable = line - lineDiscount;
    totals.subtotal_cents += line;
    totals.discount_total_cents += lineDiscount;
    totals.vat_total_cents += Math.round(taxable * Number(item.vat_percent) / 100);
    totals.grand_total_cents = totals.subtotal_cents - totals.discount_total_cents + totals.vat_total_cents;
    return totals;
  }, { subtotal_cents: 0, discount_total_cents: 0, vat_total_cents: 0, grand_total_cents: 0 });
}

async function validateItems(client, incoming = []) {
  if (!Array.isArray(incoming) || incoming.length === 0) throw Object.assign(new Error('Order requires at least one item'), { status: 400 });
  const result = [];
  for (const item of incoming) {
    const { rows } = await client.query(
      `SELECT p.id, p.name, p.price_cents, p.vat_percent,
              (m.is_discountable AND c.is_discountable) AS is_discountable,
              c.category_type, c.target_printer
       FROM pos.products p JOIN pos.categories c ON c.id=p.category_id JOIN pos.menus m ON m.id=c.menu_id
       WHERE p.id=$1 AND p.is_active`, [item.product_id]
    );
    if (!rows[0]) throw Object.assign(new Error(`Product not found: ${item.product_id}`), { status: 400 });
    const product = rows[0];
    const addonIds = [...new Set((item.addons || []).map(addon => addon.id).filter(Boolean))];
    let addons = [];
    if (addonIds.length) {
      const addonResult = await client.query(
        `SELECT ai.id, ai.name, ai.price_cents, ai.category_id
         FROM pos.addon_items ai JOIN pos.product_addon_map pam ON pam.addon_category_id=ai.category_id
         WHERE pam.product_id=$1 AND ai.id=ANY($2::uuid[]) AND ai.is_active`, [product.id, addonIds]
      );
      addons = addonResult.rows;
      if (addons.length !== addonIds.length) throw Object.assign(new Error(`Invalid add-on selection for ${product.name}`), { status: 400 });
    }
    const addonTotal = addons.reduce((sum, addon) => sum + addon.price_cents, 0);
    result.push({
      cart_item_id: /^[0-9a-f-]{36}$/i.test(item.cart_item_id || '') ? item.cart_item_id : uuid(),
      product_id: product.id, product_name: product.name, qty: Math.max(1, Number(item.qty || 1)),
      base_price_cents: product.price_cents, unit_price_cents: product.price_cents + addonTotal,
      vat_percent: Number(product.vat_percent), is_discountable: product.is_discountable,
      category_type: product.category_type, target_printer: product.target_printer,
      note: String(item.note || '').slice(0, 500), course: item.course || null, addons
    });
  }
  return result;
}

async function replaceOrderItems(client, orderId, items, totals, sent = false) {
  await client.query('DELETE FROM pos.order_items WHERE order_id=$1', [orderId]);
  for (const item of items) {
    const discount = item.is_discountable ? Math.round(item.qty * item.unit_price_cents * totals.discountPercent / 100) : 0;
    await client.query(
      `INSERT INTO pos.order_items
       (id,order_id,product_id,product_name,qty,unit_price_cents,vat_percent,discount_amount_cents,note,addons,course,line_total_cents,sent_to_kitchen)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13)`,
      [item.cart_item_id, orderId, item.product_id, item.product_name, item.qty, item.unit_price_cents,
       item.vat_percent, discount, item.note, JSON.stringify(item.addons), item.course,
       item.qty * item.unit_price_cents - discount, sent]
    );
  }
}

app.get('/health', asyncRoute(async (_req, res) => {
  await query('SELECT 1');
  res.json({ ok: true, database: 'postgresql' });
}));

app.post('/auth/login', asyncRoute(async (req, res) => {
  const { rows } = await query(`
    SELECT u.*,
           COALESCE(s.name, concat_ws(' ', u.first_name, u.last_name)) AS display_name,
           s.department AS staff_department
    FROM pos.users u
    LEFT JOIN public.staff s ON s.id=u.staff_id
    WHERE u.status='active' AND (u.staff_id IS NULL OR s.active=1)
  `);
  const user = await Promise.all(rows.map(async row => await bcrypt.compare(String(req.body.pin || ''), row.pin_hash) ? row : null)).then(all => all.find(Boolean));
  if (!user) return res.status(401).json({ message: 'Invalid PIN' });
  const { pin_hash, ...safeUser } = user;
  res.json(safeUser);
}));

app.get('/users', asyncRoute(async (_req, res) => {
  const { rows } = await query(`SELECT u.id,u.staff_id,u.username,u.first_name,u.last_name,u.role,u.status,u.created_at,
    s.name AS staff_name,s.department AS staff_department,s.active AS staff_active
    FROM pos.users u LEFT JOIN public.staff s ON s.id=u.staff_id ORDER BY COALESCE(s.name,u.first_name),u.created_at DESC`);
  res.json(rows);
}));
app.post('/users', asyncRoute(async (req, res) => {
  const { pin, role='staff', status='active', staff_id } = req.body;
  if (!staff_id) return res.status(400).json({ message: 'Select an employee from the staff tracker' });
  if (!/^\d{4,8}$/.test(String(pin || ''))) return res.status(400).json({ message: 'PIN must contain 4 to 8 digits' });
  const person = (await query('SELECT id,name,active FROM public.staff WHERE id=$1', [staff_id])).rows[0];
  if (!person || !person.active) return res.status(400).json({ message: 'Selected employee is not active' });
  if ((await query('SELECT 1 FROM pos.users WHERE staff_id=$1', [staff_id])).rowCount) return res.status(409).json({ message: 'This employee already has POS access' });
  const parts = person.name.trim().split(/\s+/);
  const first_name = parts.shift() || person.name;
  const last_name = parts.join(' ');
  const username = `staff-${person.id}`;
  const hash = await bcrypt.hash(String(pin), 10);
  const { rows } = await query(`INSERT INTO pos.users (staff_id,username,first_name,last_name,pin_hash,role,status) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [staff_id,username,first_name,last_name,hash,role,status]);
  res.status(201).json(rows[0]);
}));
app.put('/users/:id', asyncRoute(async (req, res) => {
  const { pin, role, status, staff_id=null } = req.body;
  let username=req.body.username,first_name=req.body.first_name,last_name=req.body.last_name;
  if (staff_id) {
    const person=(await query('SELECT id,name,active FROM public.staff WHERE id=$1',[staff_id])).rows[0];
    if(!person)return res.status(400).json({message:'Selected employee does not exist'});
    const duplicate=(await query('SELECT 1 FROM pos.users WHERE staff_id=$1 AND id<>$2',[staff_id,req.params.id])).rowCount;
    if(duplicate)return res.status(409).json({message:'This employee already has POS access'});
    const parts=person.name.trim().split(/\s+/);first_name=parts.shift()||person.name;last_name=parts.join(' ');username=`staff-${person.id}`;
  }
  const values = [staff_id,username,first_name,last_name,role,status,req.params.id];
  if (pin) {
    values.unshift(await bcrypt.hash(String(pin), 10));
    await query(`UPDATE pos.users SET pin_hash=$1,staff_id=$2,username=$3,first_name=$4,last_name=$5,role=$6,status=$7 WHERE id=$8`, values);
  } else await query(`UPDATE pos.users SET staff_id=$1,username=$2,first_name=$3,last_name=$4,role=$5,status=$6 WHERE id=$7`, values);
  res.json({ ok: true });
}));

app.get('/staff-directory', asyncRoute(async (_req, res) => res.json((await query(`SELECT id,name,department,role,email,active FROM public.staff WHERE active=1 ORDER BY name`)).rows)));

for (const config of [
  ['menus', ['name','is_active','is_discountable']],
  ['tables', ['branch_id','name','capacity','is_active']],
  ['addon_categories', ['name','selection_type','is_active']],
  ['addon_items', ['category_id','name','price_cents','is_active']]
]) {
  const [table, fields] = config;
  app.get(`/${table}`, asyncRoute(async (_req, res) => res.json((await query(`SELECT * FROM pos.${table} WHERE is_active ORDER BY ${table === 'tables' ? 'name' : 'created_at DESC'}`)).rows)));
  app.post(`/${table}`, asyncRoute(async (req, res) => {
    const selected = fields.filter(field => req.body[field] !== undefined);
    const values = selected.map(field => field === 'is_active' || field === 'is_discountable' ? bool(req.body[field]) : req.body[field]);
    const placeholders = selected.map((_, i) => `$${i + 1}`).join(',');
    const { rows } = await query(`INSERT INTO pos.${table} (${selected.join(',')}) VALUES (${placeholders}) RETURNING id`, values);
    res.status(201).json(rows[0]);
  }));
  app.put(`/${table}/:id`, asyncRoute(async (req, res) => {
    const selected = fields.filter(field => req.body[field] !== undefined);
    const values = selected.map(field => field === 'is_active' || field === 'is_discountable' ? bool(req.body[field]) : req.body[field]);
    await query(`UPDATE pos.${table} SET ${selected.map((field,i) => `${field}=$${i+1}`).join(',')} WHERE id=$${selected.length+1}`, [...values,req.params.id]);
    res.json({ ok: true });
  }));
}

app.get('/categories', asyncRoute(async (req, res) => {
  const params = []; let where = 'WHERE c.is_active';
  if (req.query.menu_id) { params.push(req.query.menu_id); where += ` AND c.menu_id=$1`; }
  res.json((await query(`SELECT c.*,to_char(c.available_from,'HH24:MI') AS available_from,to_char(c.available_to,'HH24:MI') AS available_to FROM pos.categories c ${where} ORDER BY c.sort_order,c.name`, params)).rows);
}));
app.post('/categories', asyncRoute(async (req, res) => {
  const b=req.body; const { rows }=await query(`INSERT INTO pos.categories (menu_id,name,color,sort_order,is_discountable,available_from,available_to,category_type,target_printer) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,[b.menu_id,b.name,b.color||'#d1fae5',b.sort_order||0,bool(b.is_discountable),b.available_from||'00:00',b.available_to||'23:59',b.category_type||0,b.target_printer||0]); res.status(201).json(rows[0]);
}));
app.put('/categories/:id', asyncRoute(async (req,res)=>{const b=req.body;await query(`UPDATE pos.categories SET menu_id=$1,name=$2,color=$3,sort_order=$4,is_active=$5,is_discountable=$6,available_from=$7,available_to=$8,category_type=$9,target_printer=$10 WHERE id=$11`,[b.menu_id,b.name,b.color,b.sort_order,bool(b.is_active),bool(b.is_discountable),b.available_from||'00:00',b.available_to||'23:59',b.category_type||0,b.target_printer||0,req.params.id]);res.json({ok:true});}));

async function listProducts(req,res,withFlags=false){const params=[];let where='WHERE p.is_active';if(req.query.category_id){params.push(req.query.category_id);where+=' AND p.category_id=$1';}const flags=withFlags?`,c.menu_id,(m.is_discountable AND c.is_discountable) AS is_discountable,c.category_type,c.target_printer JOIN_MARKER`:'';let sql=`SELECT p.* ${flags} FROM pos.products p JOIN pos.categories c ON c.id=p.category_id ${withFlags?'JOIN pos.menus m ON m.id=c.menu_id':''} ${where} ORDER BY p.name`;sql=sql.replace(',c.target_printer JOIN_MARKER',',c.target_printer');res.json((await query(sql,params)).rows);}
app.get('/products',asyncRoute((req,res)=>listProducts(req,res,false)));
app.get('/products-with-flags',asyncRoute((req,res)=>listProducts(req,res,true)));
app.post('/products',asyncRoute(async(req,res)=>{const b=req.body;const{rows}=await query(`INSERT INTO pos.products(category_id,name,price_cents,vat_percent,barcode,color) VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[b.category_id,b.name,Number(b.price_cents),Number(b.vat_percent||0),b.barcode||'',b.color||'#fff']);res.status(201).json(rows[0]);}));
app.put('/products/:id',asyncRoute(async(req,res)=>{const b=req.body;await query(`UPDATE pos.products SET category_id=$1,name=$2,price_cents=$3,vat_percent=$4,barcode=$5,color=$6,is_active=$7 WHERE id=$8`,[b.category_id,b.name,Number(b.price_cents),Number(b.vat_percent),b.barcode,b.color,bool(b.is_active),req.params.id]);res.json({ok:true});}));

app.get('/product-addons/:productId',asyncRoute(async(req,res)=>res.json((await query(`SELECT ac.* FROM pos.addon_categories ac JOIN pos.product_addon_map pam ON pam.addon_category_id=ac.id WHERE pam.product_id=$1 ORDER BY pam.sort_order`,[req.params.productId])).rows)));
app.post('/product-addons/:productId',asyncRoute(async(req,res)=>{await transaction(async client=>{await client.query('DELETE FROM pos.product_addon_map WHERE product_id=$1',[req.params.productId]);for(const [i,id] of (req.body.categoryIds||[]).entries())await client.query('INSERT INTO pos.product_addon_map(product_id,addon_category_id,sort_order) VALUES($1,$2,$3)',[req.params.productId,id,i]);});res.json({ok:true});}));

app.get('/orders/held',asyncRoute(async(_req,res)=>res.json((await query(`SELECT o.*,ts.table_id,t.name AS table_name FROM pos.orders o LEFT JOIN pos.table_sessions ts ON ts.order_id=o.id AND ts.is_active LEFT JOIN pos.tables t ON t.id=ts.table_id WHERE o.status='held' ORDER BY o.created_at DESC`)).rows)));
app.get('/orders',asyncRoute(async(req,res)=>{const params=[];let where='';if(req.query.status){params.push(req.query.status);where='WHERE o.status=$1';}const{rows}=await query(`SELECT o.*,ts.table_id,t.name AS table_name FROM pos.orders o LEFT JOIN pos.table_sessions ts ON ts.order_id=o.id AND ts.is_active LEFT JOIN pos.tables t ON t.id=ts.table_id ${where} ORDER BY o.created_at DESC`,params);if(req.query.status==='held'){for(const order of rows)order.items=(await query(`SELECT oi.id AS cart_item_id,oi.*,c.category_type,c.target_printer FROM pos.order_items oi LEFT JOIN pos.products p ON p.id=oi.product_id LEFT JOIN pos.categories c ON c.id=p.category_id WHERE oi.order_id=$1 AND oi.item_status='active'`,[order.id])).rows;}res.json(rows);}));
app.get('/orders/:id',asyncRoute(async(req,res)=>{const order=(await query('SELECT * FROM pos.orders WHERE id=$1',[req.params.id])).rows[0];if(!order)return res.status(404).json({message:'Order not found'});order.items=(await query(`SELECT oi.id AS cart_item_id,oi.*,c.category_type,c.target_printer,(m.is_discountable AND c.is_discountable) AS is_discountable FROM pos.order_items oi LEFT JOIN pos.products p ON p.id=oi.product_id LEFT JOIN pos.categories c ON c.id=p.category_id LEFT JOIN pos.menus m ON m.id=c.menu_id WHERE oi.order_id=$1 AND oi.item_status='active'`,[order.id])).rows;res.json(order);}));

async function saveOrder(req,res,markSent=false){const result=await transaction(async client=>{const items=await validateItems(client,req.body.items);const discountPercent=Math.min(100,Math.max(0,Number(req.body.discount_percent||0)));const totals={...calculateTotals(items,discountPercent),discountPercent};let orderId=req.body.order_id;if(orderId){const found=(await client.query(`SELECT id FROM pos.orders WHERE id=$1 FOR UPDATE`,[orderId])).rows[0];if(!found)throw Object.assign(new Error('Order not found'),{status:404});await client.query(`UPDATE pos.orders SET status='held',order_type=$1,discount_percent=$2,discount_total_cents=$3,deposit_amount_cents=$4,subtotal_cents=$5,vat_total_cents=$6,grand_total_cents=$7 WHERE id=$8`,[req.body.order_type||'walk_in',discountPercent,totals.discount_total_cents,Number(req.body.deposit_amount_cents||0),totals.subtotal_cents,totals.vat_total_cents,totals.grand_total_cents,orderId]);}else{orderId=uuid();const orderNo=await getNextOrderNo(client);await client.query(`INSERT INTO pos.orders(id,order_no,user_id,status,order_type,discount_percent,discount_total_cents,deposit_amount_cents,subtotal_cents,vat_total_cents,grand_total_cents) VALUES($1,$2,$3,'held',$4,$5,$6,$7,$8,$9,$10)`,[orderId,orderNo,req.body.user_id,req.body.order_type||'walk_in',discountPercent,totals.discount_total_cents,Number(req.body.deposit_amount_cents||0),totals.subtotal_cents,totals.vat_total_cents,totals.grand_total_cents]);}await replaceOrderItems(client,orderId,items,totals,markSent);return{order_id:orderId};});res.json({success:true,...result});}
app.post('/orders/hold',asyncRoute((req,res)=>saveOrder(req,res,false)));
app.post('/orders/save-and-print',asyncRoute((req,res)=>saveOrder(req,res,true)));
app.put('/orders/:id/cancel',asyncRoute(async(req,res)=>{await query(`UPDATE pos.orders SET status='cancelled' WHERE id=$1 AND status<>'paid'`,[req.params.id]);res.json({ok:true});}));

app.post('/pay-order',asyncRoute(async(req,res)=>{const result=await transaction(async client=>{const items=await validateItems(client,req.body.items);const discountPercent=Math.min(100,Math.max(0,Number(req.body.discount_percent||0)));const totals={...calculateTotals(items,discountPercent),discountPercent};const deposit=Math.max(0,Number(req.body.deposit_amount_cents||0));const payable=Math.max(0,totals.grand_total_cents-deposit);const paid=Number(req.body.amount_paid_cents||0);if(req.body.payment_method==='cash'&&paid<payable)throw Object.assign(new Error('Cash received is less than balance due'),{status:400});let orderId=req.body.order_id;let orderNo;if(orderId){const existing=(await client.query('SELECT * FROM pos.orders WHERE id=$1 FOR UPDATE',[orderId])).rows[0];if(!existing)throw Object.assign(new Error('Order not found'),{status:404});if(existing.status==='paid')throw Object.assign(new Error('Order has already been paid'),{status:409});orderNo=existing.order_no;await client.query(`UPDATE pos.orders SET status='paid',discount_percent=$1,discount_total_cents=$2,deposit_amount_cents=$3,subtotal_cents=$4,vat_total_cents=$5,grand_total_cents=$6,amount_paid_cents=$7,change_due_cents=$8,payment_method=$9,paid_at=NOW() WHERE id=$10`,[discountPercent,totals.discount_total_cents,deposit,totals.subtotal_cents,totals.vat_total_cents,totals.grand_total_cents,paid,req.body.payment_method==='cash'?Math.max(0,paid-payable):0,req.body.payment_method,orderId]);}else{orderId=uuid();orderNo=await getNextOrderNo(client);await client.query(`INSERT INTO pos.orders(id,order_no,user_id,status,discount_percent,discount_total_cents,deposit_amount_cents,subtotal_cents,vat_total_cents,grand_total_cents,amount_paid_cents,change_due_cents,payment_method,paid_at) VALUES($1,$2,$3,'paid',$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())`,[orderId,orderNo,req.body.user_id,discountPercent,totals.discount_total_cents,deposit,totals.subtotal_cents,totals.vat_total_cents,totals.grand_total_cents,paid,req.body.payment_method==='cash'?Math.max(0,paid-payable):0,req.body.payment_method]);}await replaceOrderItems(client,orderId,items,totals,true);return{order_no:Number(orderNo),change_due_cents:req.body.payment_method==='cash'?Math.max(0,paid-payable):0};});res.json(result);}));

app.get('/tables_din_in',asyncRoute(async(_req,res)=>res.json((await query(`SELECT t.*,ts.covers,o.grand_total_cents AS current_total FROM pos.tables t LEFT JOIN pos.table_sessions ts ON ts.table_id=t.id AND ts.is_active LEFT JOIN pos.orders o ON o.id=ts.order_id WHERE t.is_active ORDER BY t.name`)).rows)));
app.post('/table_sessions',asyncRoute(async(req,res)=>{const result=await transaction(async client=>{const id=uuid(),orderId=uuid(),orderNo=await getNextOrderNo(client);await client.query(`INSERT INTO pos.orders(id,order_no,user_id,status,order_type,table_id) VALUES($1,$2,$3,'held','dine_in',$4)`,[orderId,orderNo,req.body.user_id,req.body.table_id]);await client.query(`INSERT INTO pos.table_sessions(id,table_id,order_id,covers) VALUES($1,$2,$3,$4)`,[id,req.body.table_id,orderId,req.body.covers]);await client.query(`UPDATE pos.tables SET status='occupied' WHERE id=$1`,[req.body.table_id]);return{id,order_id:orderId,order_no:Number(orderNo)};});res.status(201).json(result);}));
app.get('/table_orders/:tableId',asyncRoute(async(req,res)=>{const session=(await query(`SELECT id,order_id FROM pos.table_sessions WHERE table_id=$1 AND is_active ORDER BY created_at DESC LIMIT 1`,[req.params.tableId])).rows[0];if(!session)return res.status(404).json({message:'No active session found'});const order=(await query(`SELECT * FROM pos.orders WHERE id=$1`,[session.order_id])).rows[0];const items=(await query(`SELECT oi.id AS cart_item_id,oi.*,p.price_cents AS base_price_cents,c.category_type,c.target_printer,(m.is_discountable AND c.is_discountable) AS is_discountable FROM pos.order_items oi LEFT JOIN pos.products p ON p.id=oi.product_id LEFT JOIN pos.categories c ON c.id=p.category_id LEFT JOIN pos.menus m ON m.id=c.menu_id WHERE oi.order_id=$1 AND oi.item_status='active'`,[session.order_id])).rows;res.json({session_id:session.id,order_id:session.order_id,discount_percent:order.discount_percent,deposit_amount_cents:order.deposit_amount_cents,items});}));
app.post('/table_sessions/sync',asyncRoute(async(req,res)=>{const session=(await query('SELECT order_id,user_id FROM pos.table_sessions ts JOIN pos.orders o ON o.id=ts.order_id WHERE ts.id=$1 AND ts.is_active',[req.body.sessionId])).rows[0];if(!session)return res.status(404).json({message:'Session not found'});req.body.order_id=session.order_id;req.body.user_id=session.user_id;req.body.items=req.body.cart;await saveOrder(req,res,false);}));
async function closeSession(sessionId,cancel=false){return transaction(async client=>{const session=(await client.query('SELECT * FROM pos.table_sessions WHERE id=$1 FOR UPDATE',[sessionId])).rows[0];if(!session)throw Object.assign(new Error('Session not found'),{status:404});await client.query('UPDATE pos.table_sessions SET is_active=false,closed_at=NOW() WHERE id=$1',[sessionId]);await client.query("UPDATE pos.tables SET status='available' WHERE id=$1",[session.table_id]);if(cancel)await client.query("UPDATE pos.orders SET status='cancelled' WHERE id=$1 AND status<>'paid'",[session.order_id]);});}
app.post('/close_session',asyncRoute(async(req,res)=>{await closeSession(req.body.sessionId);res.json({ok:true});}));
app.post('/table_sessions/cancel',asyncRoute(async(req,res)=>{await closeSession(req.body.sessionId,true);res.json({ok:true});}));

app.get('/reports/daily-sales',asyncRoute(async(_req,res)=>{const summary=(await query(`SELECT COUNT(*)::int AS orders_count,COALESCE(SUM(grand_total_cents),0)::bigint AS total_sales_cents,COALESCE(SUM(vat_total_cents),0)::bigint AS total_vat_cents FROM pos.orders WHERE status='paid' AND created_at::date=CURRENT_DATE`)).rows[0];const recentOrders=(await query(`SELECT id,order_no,grand_total_cents,created_at FROM pos.orders WHERE status='paid' ORDER BY created_at DESC LIMIT 20`)).rows;res.json({summary,recentOrders});}));
app.get('/reports/sales',asyncRoute(async(req,res)=>{const params=[req.query.start,req.query.end];const summary=(await query(`SELECT payment_method,COUNT(*)::int AS order_count,SUM(subtotal_cents)::bigint AS total_subtotal,SUM(vat_total_cents)::bigint AS total_vat,SUM(discount_total_cents)::bigint AS total_discounts,SUM(deposit_amount_cents)::bigint AS total_deposits,SUM(grand_total_cents)::bigint AS total_order_value,SUM(amount_paid_cents)::bigint AS total_collected FROM pos.orders WHERE created_at::date BETWEEN $1::date AND $2::date AND status='paid' GROUP BY payment_method`,params)).rows;const detailed=(await query(`SELECT oi.product_name,SUM(oi.qty)::int AS total_qty,oi.unit_price_cents,SUM(oi.discount_amount_cents)::bigint AS total_discount_given,SUM(oi.line_total_cents)::bigint AS total_revenue FROM pos.order_items oi JOIN pos.orders o ON o.id=oi.order_id WHERE o.created_at::date BETWEEN $1::date AND $2::date AND o.status='paid' AND oi.item_status='active' GROUP BY oi.product_id,oi.product_name,oi.unit_price_cents ORDER BY total_qty DESC`,params)).rows;res.json({summary,detailed});}));

function thermalHtml(title,order,items,tableName,showPrices=true){const rows=items.map(i=>`<div><b>${i.qty}x</b> ${escapeHtml(i.product_name)} ${showPrices?`<span>£${(i.line_total_cents/100).toFixed(2)}</span>`:''}${i.note?`<small>Note: ${escapeHtml(i.note)}</small>`:''}</div>`).join('');return`<!doctype html><html><head><meta charset="utf-8"><style>body{font:13px monospace;width:74mm;margin:auto}.center{text-align:center}div{margin:7px 0}span{float:right}small{display:block;margin-left:24px}@media print{button{display:none}}</style></head><body><h2 class="center">${title}</h2><p>Order #${order.order_no}${tableName?` · ${escapeHtml(tableName)}`:''}</p>${rows}${showPrices?`<hr><p>Total <span>£${(order.grand_total_cents/100).toFixed(2)}</span></p>`:''}<button onclick="print()">Print</button></body></html>`;}
function escapeHtml(value){return String(value||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
async function printData(id){const order=(await query('SELECT * FROM pos.orders WHERE id=$1',[id])).rows[0];if(!order)return null;const session=(await query(`SELECT t.name FROM pos.table_sessions ts JOIN pos.tables t ON t.id=ts.table_id WHERE ts.order_id=$1 ORDER BY ts.created_at DESC LIMIT 1`,[id])).rows[0];const items=(await query(`SELECT oi.*,c.target_printer FROM pos.order_items oi LEFT JOIN pos.products p ON p.id=oi.product_id LEFT JOIN pos.categories c ON c.id=p.category_id WHERE oi.order_id=$1 AND oi.item_status='active'`,[id])).rows;return{order,tableName:session?.name,items};}
app.get('/orders/:id/print-ticket/:target',asyncRoute(async(req,res)=>{const data=await printData(req.params.id);if(!data)return res.status(404).send('Order not found');const printer=req.params.target==='kitchen'?1:0;res.send(thermalHtml(`${req.params.target.toUpperCase()} TICKET`,data.order,data.items.filter(i=>i.target_printer===printer),data.tableName,false));}));
app.get('/orders/:id/print-bill',asyncRoute(async(req,res)=>{const d=await printData(req.params.id);if(!d)return res.status(404).send('Order not found');res.send(thermalHtml('CUSTOMER BILL',d.order,d.items,d.tableName,true));}));
app.get('/orders/:id/print-receipt',asyncRoute(async(req,res)=>{const d=await printData(req.params.id);if(!d)return res.status(404).send('Order not found');res.send(thermalHtml('TRANSACTION RECEIPT',d.order,d.items,d.tableName,true));}));

app.use((error,_req,res,_next)=>{console.error(error);res.status(error.status||500).json({message:error.status?error.message:'Internal server error'});});

const server=app.listen(port,()=>console.log(`POS backend running on http://localhost:${port} with PostgreSQL`));
async function shutdown(){server.close(async()=>{await pool.end();process.exit(0);});}
process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
