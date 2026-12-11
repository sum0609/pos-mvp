import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import path from 'path';
import { fileURLToPath } from 'url';
import { existsSync } from 'fs';
import { pool, query, transaction, getNextOrderNo } from './db.js';

const app = express();
const port = Number(process.env.PORT || 4000);
const serverDirectory = path.dirname(fileURLToPath(import.meta.url));
const frontendDist = path.resolve(serverDirectory, '..', '..', 'frontend', 'dist');
app.use(cors({ origin: process.env.FRONTEND_ORIGIN?.split(',') || true, credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());

const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bool = value => value === true || value === 1 || value === '1';
const uuid = () => crypto.randomUUID();
const isProduction = process.env.NODE_ENV === 'production';
const jwtSecret = process.env.JWT_SECRET || (isProduction ? '' : 'local-development-only-change-me');
if (!jwtSecret) throw new Error('JWT_SECRET is required in production');
const sessionDays = Math.max(1, Number(process.env.SESSION_DAYS || 7));
const maxLoginAttempts = Math.max(3, Number(process.env.LOGIN_MAX_ATTEMPTS || 5));
const lockMinutes = Math.max(1, Number(process.env.LOGIN_LOCK_MINUTES || 15));
const reportTimezone = process.env.REPORT_TIMEZONE || 'Europe/London';
const loginWindows = new Map();
const sessionCookie = {
  httpOnly: true,
  secure: isProduction,
  sameSite: 'lax',
  maxAge: sessionDays * 24 * 60 * 60 * 1000,
  path: '/'
};

function publicUser(user) {
  return {
    id: user.id, staff_id: user.staff_id, username: user.username,
    first_name: user.first_name, last_name: user.last_name,
    display_name: user.display_name, role: user.role, status: user.status,
    staff_department: user.staff_department
  };
}

function signSession(user) {
  return jwt.sign({ sub: user.id, role: user.role, tokenVersion: 1 }, jwtSecret, {
    expiresIn: `${sessionDays}d`, issuer: 'pos-api', audience: 'pos-terminal'
  });
}

async function authenticate(req, res, next) {
  const bearer = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : null;
  const token = req.cookies.pos_session || bearer;
  if (!token) return res.status(401).json({ message: 'Authentication required' });
  try {
    const payload = jwt.verify(token, jwtSecret, { issuer: 'pos-api', audience: 'pos-terminal' });
    const { rows } = await query(`
      SELECT u.*, COALESCE(s.name,concat_ws(' ',u.first_name,u.last_name)) AS display_name,
             s.department AS staff_department
      FROM pos.users u LEFT JOIN public.staff s ON s.id=u.staff_id
      WHERE u.id=$1 AND u.status='active' AND (u.staff_id IS NULL OR s.active=1)
    `, [payload.sub]);
    if (!rows[0]) return res.status(401).json({ message: 'Account is no longer active' });
    req.user = rows[0];
    next();
  } catch {
    res.clearCookie('pos_session', { path: '/' });
    res.status(401).json({ message: 'Session expired or invalid' });
  }
}

function requireManager(req, res, next) {
  if (req.user?.role !== 'manager') return res.status(403).json({ message: 'Manager authorization required' });
  next();
}

function printToken(orderId, target) {
  return jwt.sign({ sub: orderId, scope: 'print-ticket', target }, jwtSecret, {
    expiresIn: '2m', issuer: 'pos-api', audience: 'pos-printer'
  });
}

function allowManagerOrPrintToken(req, res, next) {
  if (req.user?.role === 'manager') return next();
  try {
    const payload = jwt.verify(String(req.query.token || ''), jwtSecret, { issuer: 'pos-api', audience: 'pos-printer' });
    if (payload.scope !== 'print-ticket' || payload.sub !== req.params.id || payload.target !== req.params.target) throw new Error('Invalid scope');
    next();
  } catch {
    res.status(403).json({ message: 'Manager authorization required for reprints' });
  }
}

function throttleLogin(req, res, next) {
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const record = loginWindows.get(key) || { start: now, count: 0 };
  if (now - record.start > windowMs) { record.start = now; record.count = 0; }
  record.count += 1;
  loginWindows.set(key, record);
  if (record.count > 30) return res.status(429).json({ message: 'Too many login attempts. Try again later.' });
  next();
}

async function securityEvent(userId, eventType, req, details = {}) {
  await query(`INSERT INTO pos.security_events(user_id,event_type,ip_address,user_agent,details)
    VALUES($1,$2,$3,$4,$5::jsonb)`, [userId,eventType,req.ip || null,String(req.headers['user-agent'] || '').slice(0,500),JSON.stringify(details)]);
}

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

function validatedDeposit(req, grandTotalCents) {
  const deposit = Number(req.body.deposit_amount_cents || 0);
  if (!Number.isSafeInteger(deposit) || deposit < 0 || deposit > grandTotalCents) {
    throw Object.assign(new Error('Deposit must be a valid amount no greater than the order total'), { status: 400 });
  }
  if (deposit > 0 && req.user.role !== 'manager') {
    throw Object.assign(new Error('Manager authorization required to record or change a deposit'), { status: 403 });
  }
  return deposit;
}

function validatedAllergy(allergy, items, requireCompleted = false) {
  const status = String(allergy?.status || 'not_asked');
  if (!['not_asked','none','declared'].includes(status)) {
    throw Object.assign(new Error('Invalid allergy status'), { status: 400 });
  }
  if (requireCompleted && status === 'not_asked') {
    throw Object.assign(new Error('Ask the customer about allergies or intolerances before sending this order'), { status: 400 });
  }
  const validItemIds = new Set(items.map(item => item.cart_item_id));
  const allergens = [...new Set((allergy?.allergens || []).map(value => String(value).trim()).filter(Boolean))].slice(0, 20);
  const affectedItemIds = [...new Set((allergy?.affected_item_ids || []).filter(id => validItemIds.has(id)))];
  const details = {
    allergens,
    affected_item_ids: affectedItemIds,
    applies_to_all: Boolean(allergy?.applies_to_all),
    guest: String(allergy?.guest || '').trim().slice(0, 100),
    instructions: String(allergy?.instructions || '').trim().slice(0, 1000)
  };
  if (status === 'declared') {
    if (!allergens.length) throw Object.assign(new Error('Select at least one allergy or intolerance'), { status: 400 });
    if (!details.applies_to_all && !affectedItemIds.length) throw Object.assign(new Error('Select the affected items or mark the entire order'), { status: 400 });
  }
  return { status, details: status === 'declared' ? details : {} };
}

function validatedDiscount(value) {
  const discount = Number(value || 0);
  if (!Number.isFinite(discount) || discount < 0 || discount > 100) {
    throw Object.assign(new Error('Discount must be between 0 and 100'), { status: 400 });
  }
  return discount;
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
        `SELECT ai.id, ai.name, ai.price_cents, ai.category_id, ac.selection_type
         FROM pos.addon_items ai JOIN pos.addon_categories ac ON ac.id=ai.category_id
         JOIN pos.product_addon_map pam ON pam.addon_category_id=ai.category_id
         WHERE pam.product_id=$1 AND ai.id=ANY($2::uuid[]) AND ai.is_active`, [product.id, addonIds]
      );
      addons = addonResult.rows;
      if (addons.length !== addonIds.length) throw Object.assign(new Error(`Invalid add-on selection for ${product.name}`), { status: 400 });
      const groupCounts = addons.reduce((counts, addon) => counts.set(addon.category_id, (counts.get(addon.category_id) || 0) + 1), new Map());
      if (addons.some(addon => addon.selection_type === 'single' && groupCounts.get(addon.category_id) > 1)) {
        throw Object.assign(new Error(`Only one option may be selected from a single-choice add-on group`), { status: 400 });
      }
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
  const actorId = totals.actorId || null;
  const existing = (await client.query('SELECT * FROM pos.order_items WHERE order_id=$1 FOR UPDATE', [orderId])).rows;
  const incomingIds = new Set(items.map(item => item.cart_item_id));
  const newlySent = { kitchen: [], front: [] };
  for (const oldItem of existing) {
    if (oldItem.item_status === 'active' && !incomingIds.has(oldItem.id)) {
      if (oldItem.production_sent_at || oldItem.sent_to_kitchen) {
        throw Object.assign(new Error(`Select a cancellation reason before removing sent item: ${oldItem.product_name}`), { status: 409 });
      }
      await client.query(`UPDATE pos.order_items SET item_status='void',voided_at=NOW(),
        voided_by=$1,void_reason_note='Pre-send correction',void_value_cents=qty*unit_price_cents,
        updated_at=NOW() WHERE id=$2`, [actorId,oldItem.id]);
    }
  }
  for (const item of items) {
    const discount = item.is_discountable ? Math.round(item.qty * item.unit_price_cents * totals.discountPercent / 100) : 0;
    const oldItem = existing.find(row => row.id === item.cart_item_id && row.item_status === 'active');
    if(sent&&(!oldItem||!(oldItem.production_sent_at||oldItem.sent_to_kitchen))){
      newlySent[Number(item.target_printer)===0?'kitchen':'front'].push(item.cart_item_id);
    }
    if (oldItem) {
      await client.query(`UPDATE pos.order_items SET product_id=$1,product_name=$2,qty=$3,unit_price_cents=$4,
        vat_percent=$5,discount_amount_cents=$6,note=$7,addons=$8::jsonb,course=$9,line_total_cents=$10,
        is_discountable=$11,sent_to_kitchen=(sent_to_kitchen OR $12),
        production_sent_at=CASE WHEN $12 THEN COALESCE(production_sent_at,NOW()) ELSE production_sent_at END,
        production_target=CASE WHEN $12 THEN $13 ELSE production_target END,updated_at=NOW() WHERE id=$14`,
        [item.product_id,item.product_name,item.qty,item.unit_price_cents,item.vat_percent,discount,item.note,
         JSON.stringify(item.addons),item.course,item.qty*item.unit_price_cents-discount,item.is_discountable,sent,item.target_printer,item.cart_item_id]);
    } else {
      await client.query(`INSERT INTO pos.order_items
        (id,order_id,product_id,product_name,qty,unit_price_cents,vat_percent,discount_amount_cents,note,addons,course,line_total_cents,sent_to_kitchen,is_discountable,production_sent_at,production_target)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,CASE WHEN $13 THEN NOW() END,$15)`,
        [item.cart_item_id,orderId,item.product_id,item.product_name,item.qty,item.unit_price_cents,item.vat_percent,
         discount,item.note,JSON.stringify(item.addons),item.course,item.qty*item.unit_price_cents-discount,sent,item.is_discountable,item.target_printer]);
    }
  }
  return newlySent;
}

async function cancellationReason(client, reasonId, scope, note, user) {
  if (!reasonId) throw Object.assign(new Error('Select a cancellation reason'), { status: 400 });
  const reason=(await client.query(`SELECT * FROM pos.cancellation_reasons WHERE id=$1 AND is_active
    AND applies_to IN($2,'both')`,[reasonId,scope])).rows[0];
  if(!reason)throw Object.assign(new Error('Cancellation reason is unavailable'),{status:400});
  if(reason.requires_manager&&user.role!=='manager')throw Object.assign(new Error('This reason requires manager approval'),{status:403});
  if(reason.requires_note&&!String(note||'').trim())throw Object.assign(new Error('Additional details are required for this reason'),{status:400});
  return reason;
}

async function recalculateStoredOrder(client, orderId) {
  const order=(await client.query('SELECT discount_percent FROM pos.orders WHERE id=$1',[orderId])).rows[0];
  const items=(await client.query(`SELECT qty,unit_price_cents,vat_percent,is_discountable FROM pos.order_items
    WHERE order_id=$1 AND item_status='active'`,[orderId])).rows;
  const totals=calculateTotals(items,Number(order?.discount_percent||0));
  await client.query(`UPDATE pos.orders SET subtotal_cents=$1,discount_total_cents=$2,vat_total_cents=$3,grand_total_cents=$4 WHERE id=$5`,
    [totals.subtotal_cents,totals.discount_total_cents,totals.vat_total_cents,totals.grand_total_cents,orderId]);
  return totals;
}

app.get('/health', asyncRoute(async (_req, res) => {
  await query('SELECT 1');
  res.json({ ok: true, database: 'postgresql' });
}));

// The same Node application serves the built React UI whenever a build exists.
// This intentionally does not depend on NODE_ENV because some managed hosts do
// not set it automatically. API routes continue below and retain authentication.
if (existsSync(path.join(frontendDist, 'index.html'))) {
  app.use(express.static(frontendDist));
  app.get(['/', '/index.html'], (_req, res) => res.sendFile(path.join(frontendDist, 'index.html')));
}

app.get('/auth/login-options', asyncRoute(async (_req, res) => {
  const { rows } = await query(`SELECT u.id,COALESCE(s.name,concat_ws(' ',u.first_name,u.last_name)) AS display_name
    FROM pos.users u LEFT JOIN public.staff s ON s.id=u.staff_id
    WHERE u.status='active' AND (u.staff_id IS NULL OR s.active=1) ORDER BY display_name`);
  res.json(rows);
}));

app.post('/auth/login', throttleLogin, asyncRoute(async (req, res) => {
  const { user_id, pin } = req.body;
  if (!user_id || !/^\d{4,8}$/.test(String(pin || ''))) return res.status(401).json({ message: 'Invalid login' });
  const { rows } = await query(`
    SELECT u.*,
           COALESCE(s.name, concat_ws(' ', u.first_name, u.last_name)) AS display_name,
           s.department AS staff_department
    FROM pos.users u
    LEFT JOIN public.staff s ON s.id=u.staff_id
    WHERE u.id=$1 AND u.status='active' AND (u.staff_id IS NULL OR s.active=1)
  `, [user_id]);
  const user = rows[0];
  if (!user) return res.status(401).json({ message: 'Invalid login' });
  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    await securityEvent(user.id, 'login_blocked', req);
    return res.status(423).json({ message: 'Account temporarily locked. Ask a manager or try again later.' });
  }
  const valid = await bcrypt.compare(String(pin), user.pin_hash);
  if (!valid) {
    const attempts = Number(user.failed_login_count || 0) + 1;
    const shouldLock = attempts >= maxLoginAttempts;
    await query(`UPDATE pos.users SET failed_login_count=$1,locked_until=$2 WHERE id=$3`,
      [shouldLock ? 0 : attempts, shouldLock ? new Date(Date.now() + lockMinutes * 60_000) : null, user.id]);
    await securityEvent(user.id, shouldLock ? 'account_locked' : 'login_failed', req, { attempts });
    return res.status(401).json({ message: shouldLock ? `Account locked for ${lockMinutes} minutes` : 'Invalid PIN' });
  }
  await query('UPDATE pos.users SET failed_login_count=0,locked_until=NULL,last_login_at=NOW() WHERE id=$1', [user.id]);
  await securityEvent(user.id, 'login_succeeded', req);
  res.cookie('pos_session', signSession(user), sessionCookie);
  res.json(publicUser(user));
}));

app.post('/auth/logout', (req, res) => {
  res.clearCookie('pos_session', { path: '/', httpOnly: true, sameSite: 'lax', secure: isProduction });
  res.json({ ok: true });
});

app.get('/auth/me', authenticate, (req, res) => res.json(publicUser(req.user)));

// Every route registered below this point requires a valid signed session.
app.use(authenticate);

app.get('/users', requireManager, asyncRoute(async (_req, res) => {
  const { rows } = await query(`SELECT u.id,u.staff_id,u.username,u.first_name,u.last_name,u.role,u.status,u.created_at,
    s.name AS staff_name,s.department AS staff_department,s.active AS staff_active
    FROM pos.users u LEFT JOIN public.staff s ON s.id=u.staff_id ORDER BY COALESCE(s.name,u.first_name),u.created_at DESC`);
  res.json(rows);
}));
app.post('/users', requireManager, asyncRoute(async (req, res) => {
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
app.put('/users/:id', requireManager, asyncRoute(async (req, res) => {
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
    await query(`UPDATE pos.users SET pin_hash=$1,staff_id=$2,username=$3,first_name=$4,last_name=$5,role=$6,status=$7,failed_login_count=0,locked_until=NULL WHERE id=$8`, values);
  } else await query(`UPDATE pos.users SET staff_id=$1,username=$2,first_name=$3,last_name=$4,role=$5,status=$6,failed_login_count=0,locked_until=NULL WHERE id=$7`, values);
  res.json({ ok: true });
}));

app.get('/staff-directory', requireManager, asyncRoute(async (_req, res) => res.json((await query(`SELECT id,name,department,role,email,active FROM public.staff WHERE active=1 ORDER BY name`)).rows)));

for (const config of [
  ['menus', ['name','is_active','is_discountable']],
  ['tables', ['branch_id','name','capacity','is_active']],
  ['addon_categories', ['name','selection_type','is_active']],
  ['addon_items', ['category_id','name','price_cents','is_active']]
]) {
  const [table, fields] = config;
  app.get(`/${table}`, asyncRoute(async (_req, res) => res.json((await query(`SELECT * FROM pos.${table} WHERE is_active ORDER BY ${table === 'tables' ? 'name' : 'created_at DESC'}`)).rows)));
  app.post(`/${table}`, requireManager, asyncRoute(async (req, res) => {
    const selected = fields.filter(field => req.body[field] !== undefined);
    const values = selected.map(field => field === 'is_active' || field === 'is_discountable' ? bool(req.body[field]) : req.body[field]);
    const placeholders = selected.map((_, i) => `$${i + 1}`).join(',');
    const { rows } = await query(`INSERT INTO pos.${table} (${selected.join(',')}) VALUES (${placeholders}) RETURNING id`, values);
    res.status(201).json(rows[0]);
  }));
  app.put(`/${table}/:id`, requireManager, asyncRoute(async (req, res) => {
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
app.post('/categories', requireManager, asyncRoute(async (req, res) => {
  const b=req.body; const { rows }=await query(`INSERT INTO pos.categories (menu_id,name,color,sort_order,is_discountable,available_from,available_to,category_type,target_printer) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,[b.menu_id,b.name,b.color||'#d1fae5',b.sort_order||0,bool(b.is_discountable),b.available_from||'00:00',b.available_to||'23:59',b.category_type||0,b.target_printer||0]); res.status(201).json(rows[0]);
}));
app.put('/categories/:id', requireManager, asyncRoute(async (req,res)=>{const b=req.body;await query(`UPDATE pos.categories SET menu_id=$1,name=$2,color=$3,sort_order=$4,is_active=$5,is_discountable=$6,available_from=$7,available_to=$8,category_type=$9,target_printer=$10 WHERE id=$11`,[b.menu_id,b.name,b.color,b.sort_order,bool(b.is_active),bool(b.is_discountable),b.available_from||'00:00',b.available_to||'23:59',b.category_type||0,b.target_printer||0,req.params.id]);res.json({ok:true});}));

async function listProducts(req,res,withFlags=false){const params=[];let where='WHERE p.is_active';if(req.query.category_id){params.push(req.query.category_id);where+=' AND p.category_id=$1';}const flags=withFlags?`,c.menu_id,(m.is_discountable AND c.is_discountable) AS is_discountable,c.category_type,c.target_printer JOIN_MARKER`:'';let sql=`SELECT p.* ${flags} FROM pos.products p JOIN pos.categories c ON c.id=p.category_id ${withFlags?'JOIN pos.menus m ON m.id=c.menu_id':''} ${where} ORDER BY p.name`;sql=sql.replace(',c.target_printer JOIN_MARKER',',c.target_printer');res.json((await query(sql,params)).rows);}
app.get('/products',asyncRoute((req,res)=>listProducts(req,res,false)));
app.get('/products-with-flags',asyncRoute((req,res)=>listProducts(req,res,true)));
app.post('/products',requireManager,asyncRoute(async(req,res)=>{const b=req.body;const{rows}=await query(`INSERT INTO pos.products(category_id,name,price_cents,vat_percent,barcode,color) VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[b.category_id,b.name,Number(b.price_cents),Number(b.vat_percent||0),b.barcode||'',b.color||'#fff']);res.status(201).json(rows[0]);}));
app.put('/products/:id',requireManager,asyncRoute(async(req,res)=>{const b=req.body;await query(`UPDATE pos.products SET category_id=$1,name=$2,price_cents=$3,vat_percent=$4,barcode=$5,color=$6,is_active=$7 WHERE id=$8`,[b.category_id,b.name,Number(b.price_cents),Number(b.vat_percent),b.barcode,b.color,bool(b.is_active),req.params.id]);res.json({ok:true});}));

app.get('/product-addons/:productId',asyncRoute(async(req,res)=>res.json((await query(`SELECT ac.* FROM pos.addon_categories ac JOIN pos.product_addon_map pam ON pam.addon_category_id=ac.id WHERE pam.product_id=$1 ORDER BY pam.sort_order`,[req.params.productId])).rows)));
app.post('/product-addons/:productId',requireManager,asyncRoute(async(req,res)=>{await transaction(async client=>{await client.query('DELETE FROM pos.product_addon_map WHERE product_id=$1',[req.params.productId]);for(const [i,id] of (req.body.categoryIds||[]).entries())await client.query('INSERT INTO pos.product_addon_map(product_id,addon_category_id,sort_order) VALUES($1,$2,$3)',[req.params.productId,id,i]);});res.json({ok:true});}));

app.get('/cancellation-reasons',asyncRoute(async(req,res)=>{const params=[];let where='WHERE is_active';if(req.query.include_inactive==='1'&&req.user.role==='manager')where='WHERE true';if(req.query.scope){params.push(req.query.scope);where+=` AND applies_to IN($1,'both')`;}res.json((await query(`SELECT * FROM pos.cancellation_reasons ${where} ORDER BY sort_order,name`,params)).rows);}));
app.post('/cancellation-reasons',requireManager,asyncRoute(async(req,res)=>{const b=req.body;const{rows}=await query(`INSERT INTO pos.cancellation_reasons(name,applies_to,requires_note,requires_manager,is_active,sort_order) VALUES($1,$2,$3,$4,$5,$6) RETURNING *`,[b.name,b.applies_to||'both',bool(b.requires_note),bool(b.requires_manager),b.is_active===undefined?true:bool(b.is_active),Number(b.sort_order||0)]);res.status(201).json(rows[0]);}));
app.put('/cancellation-reasons/:id',requireManager,asyncRoute(async(req,res)=>{const b=req.body;const{rows}=await query(`UPDATE pos.cancellation_reasons SET name=$1,applies_to=$2,requires_note=$3,requires_manager=$4,is_active=$5,sort_order=$6,updated_at=NOW() WHERE id=$7 RETURNING *`,[b.name,b.applies_to,bool(b.requires_note),bool(b.requires_manager),bool(b.is_active),Number(b.sort_order||0),req.params.id]);res.json(rows[0]);}));

app.get('/orders/held',asyncRoute(async(_req,res)=>res.json((await query(`SELECT o.* FROM pos.orders o WHERE o.status='held' AND NOT EXISTS(SELECT 1 FROM pos.table_sessions ts WHERE ts.order_id=o.id AND ts.is_active) ORDER BY o.created_at DESC`)).rows)));
app.get('/orders',asyncRoute(async(req,res)=>{const params=[];let where='';if(req.query.status){params.push(req.query.status);where='WHERE o.status=$1';if(req.query.status==='held')where+=` AND NOT EXISTS(SELECT 1 FROM pos.table_sessions active_ts WHERE active_ts.order_id=o.id AND active_ts.is_active)`;}const{rows}=await query(`SELECT o.*,ts.table_id,t.name AS table_name,cr.name AS cancel_reason_name,COALESCE(s.name,concat_ws(' ',u.first_name,u.last_name)) AS cancelled_by_name FROM pos.orders o LEFT JOIN pos.table_sessions ts ON ts.order_id=o.id AND ts.is_active LEFT JOIN pos.tables t ON t.id=ts.table_id LEFT JOIN pos.cancellation_reasons cr ON cr.id=o.cancel_reason_id LEFT JOIN pos.users u ON u.id=o.cancelled_by LEFT JOIN public.staff s ON s.id=u.staff_id ${where} ORDER BY o.created_at DESC`,params);if(req.query.status==='held'){for(const order of rows)order.items=(await query(`SELECT oi.id AS cart_item_id,oi.*,p.price_cents AS base_price_cents,c.category_type,c.target_printer FROM pos.order_items oi LEFT JOIN pos.products p ON p.id=oi.product_id LEFT JOIN pos.categories c ON c.id=p.category_id WHERE oi.order_id=$1 AND oi.item_status='active'`,[order.id])).rows;}res.json(rows);}));
app.get('/orders/:id',asyncRoute(async(req,res)=>{const order=(await query('SELECT * FROM pos.orders WHERE id=$1',[req.params.id])).rows[0];if(!order)return res.status(404).json({message:'Order not found'});const includeVoids=req.query.include_voids==='1'&&req.user.role==='manager';order.items=(await query(`SELECT oi.id AS cart_item_id,oi.*,p.price_cents AS base_price_cents,c.category_type,c.target_printer,oi.is_discountable FROM pos.order_items oi LEFT JOIN pos.products p ON p.id=oi.product_id LEFT JOIN pos.categories c ON c.id=p.category_id WHERE oi.order_id=$1 AND ($2::boolean OR oi.item_status='active') ORDER BY oi.created_at`,[order.id,includeVoids])).rows;res.json(order);}));

async function saveOrder(req, res, markSent = false, requestedStatus = 'held') {
  const result = await transaction(async client => {
    const items = await validateItems(client, req.body.items);
    const allergyWasProvided = Object.hasOwn(req.body,'allergy');
    let allergy = allergyWasProvided ? validatedAllergy(req.body.allergy, items, markSent) : null;
    const discountPercent = validatedDiscount(req.body.discount_percent);
    const totals = { ...calculateTotals(items, discountPercent), discountPercent, actorId: req.user.id };
    let deposit;
    let orderId = req.body.order_id;
    let allergyChanged = false;
    if (orderId) {
      const found = (await client.query(`SELECT o.id,o.status,o.deposit_amount_cents,o.discount_percent,o.allergy_status,o.allergy_details,
        EXISTS(SELECT 1 FROM pos.table_sessions ts WHERE ts.order_id=o.id AND ts.is_active) AS has_active_table,
        EXISTS(SELECT 1 FROM pos.order_items oi WHERE oi.order_id=o.id AND oi.item_status='active' AND (oi.production_sent_at IS NOT NULL OR oi.sent_to_kitchen)) AS has_sent_items
        FROM pos.orders o WHERE o.id=$1 FOR UPDATE`, [orderId])).rows[0];
      if (!found) throw Object.assign(new Error('Order not found'), { status: 404 });
      if (!allergy) allergy = validatedAllergy({ status: found.allergy_status, ...(found.allergy_details || {}) }, items, markSent);
      if (found.status === 'paid') throw Object.assign(new Error('Paid orders cannot be modified'), { status: 409 });
      if (discountPercent !== Number(found.discount_percent || 0) && req.user.role !== 'manager') {
        throw Object.assign(new Error('Manager authorization required to change discounts'), { status: 403 });
      }
      deposit = Object.hasOwn(req.body,'deposit_amount_cents')
        ? validatedDeposit(req, totals.grand_total_cents)
        : Number(found.deposit_amount_cents || 0);
      const workflowStatus = found.has_active_table ? 'open' : requestedStatus;
      await client.query(`UPDATE pos.orders SET status=$1,order_type=$2,discount_percent=$3,
        discount_total_cents=$4,deposit_amount_cents=$5,subtotal_cents=$6,vat_total_cents=$7,grand_total_cents=$8,
        allergy_status=$9,allergy_details=$10::jsonb,allergy_recorded_by=CASE WHEN $9<>'not_asked' THEN $11 ELSE allergy_recorded_by END,
        allergy_recorded_at=CASE WHEN $9<>'not_asked' THEN NOW() ELSE allergy_recorded_at END,
        allergy_confirmed_by=CASE WHEN $12 AND $9='declared' THEN $11 ELSE allergy_confirmed_by END,
        allergy_confirmed_at=CASE WHEN $12 AND $9='declared' THEN NOW() ELSE allergy_confirmed_at END WHERE id=$13`,
        [workflowStatus,req.body.order_type || 'walk_in',discountPercent,totals.discount_total_cents,deposit,
         totals.subtotal_cents,totals.vat_total_cents,totals.grand_total_cents,allergy.status,JSON.stringify(allergy.details),req.user.id,markSent,orderId]);
      if (allergy.status !== 'not_asked' && (allergyWasProvided || markSent)) {
        const changed = found.allergy_status !== allergy.status || JSON.stringify(found.allergy_details || {}) !== JSON.stringify(allergy.details);
        allergyChanged = changed && found.has_sent_items;
        if(changed||markSent)await client.query(`INSERT INTO pos.order_allergy_events(order_id,user_id,event_type,allergy_status,details)
          VALUES($1,$2,$3,$4,$5::jsonb)`,[orderId,req.user.id,markSent?'send_confirmed':'updated',allergy.status,JSON.stringify(allergy.details)]);
      }
    } else {
      if (!allergy) allergy = validatedAllergy(undefined,items,markSent);
      if (discountPercent > 0 && req.user.role !== 'manager') {
        throw Object.assign(new Error('Manager authorization required for discounts'), { status: 403 });
      }
      deposit = validatedDeposit(req, totals.grand_total_cents);
      orderId = uuid();
      const orderNo = await getNextOrderNo(client);
      await client.query(`INSERT INTO pos.orders(id,order_no,user_id,status,order_type,discount_percent,
        discount_total_cents,deposit_amount_cents,subtotal_cents,vat_total_cents,grand_total_cents,
        allergy_status,allergy_details,allergy_recorded_by,allergy_recorded_at,allergy_confirmed_by,allergy_confirmed_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,
          CASE WHEN $12<>'not_asked' THEN $3 END,CASE WHEN $12<>'not_asked' THEN NOW() END,
          CASE WHEN $14 AND $12='declared' THEN $3 END,CASE WHEN $14 AND $12='declared' THEN NOW() END)`,
        [orderId,orderNo,req.user.id,requestedStatus,req.body.order_type || 'walk_in',discountPercent,
         totals.discount_total_cents,deposit,totals.subtotal_cents,totals.vat_total_cents,totals.grand_total_cents,
         allergy.status,JSON.stringify(allergy.details),markSent]);
      if (allergy.status !== 'not_asked') await client.query(`INSERT INTO pos.order_allergy_events(order_id,user_id,event_type,allergy_status,details)
        VALUES($1,$2,$3,$4,$5::jsonb)`,[orderId,req.user.id,markSent?'send_confirmed':'recorded',allergy.status,JSON.stringify(allergy.details)]);
    }
    const printItems=await replaceOrderItems(client, orderId, items, totals, markSent);
    if (markSent && allergyChanged) {
      const sentRows=(await client.query(`SELECT id,COALESCE(production_target,0) AS target FROM pos.order_items
        WHERE order_id=$1 AND item_status='active' AND (production_sent_at IS NOT NULL OR sent_to_kitchen)`,[orderId])).rows;
      for(const row of sentRows){const target=Number(row.target)===0?'kitchen':'front';if(!printItems[target].includes(row.id))printItems[target].push(row.id);}
    }
    const { actorId: _actorId, ...publicTotals } = totals;
    return { order_id: orderId, totals: publicTotals, deposit_amount_cents: deposit, print_items: printItems, allergy, allergy_update: allergyChanged };
  });
  const targets=markSent?Object.entries(result.print_items).filter(([,ids])=>ids.length).map(([target])=>target):[];
  const tokens = markSent ? Object.fromEntries(targets.map(target=>[target,printToken(result.order_id,target)])) : undefined;
  res.json({ success: true, ...result, print_tokens: tokens });
}
app.post('/orders/hold',asyncRoute((req,res)=>saveOrder(req,res,false,'held')));
app.post('/orders/save-and-print',asyncRoute((req,res)=>saveOrder(req,res,true,req.body.order_type==='dine_in'||req.body.order_type==='dine-in'?'open':'held')));
app.put('/orders/:orderId/items/:itemId/void',asyncRoute(async(req,res)=>{
  const result=await transaction(async client=>{
    const item=(await client.query(`SELECT oi.*,o.status FROM pos.order_items oi JOIN pos.orders o ON o.id=oi.order_id
      WHERE oi.id=$1 AND oi.order_id=$2 FOR UPDATE OF oi,o`,[req.params.itemId,req.params.orderId])).rows[0];
    if(!item)throw Object.assign(new Error('Order item not found'),{status:404});
    if(item.status==='paid')throw Object.assign(new Error('Paid items require a refund'),{status:409});
    if(item.item_status!=='active')throw Object.assign(new Error('Item has already been voided'),{status:409});
    const sent=Boolean(item.production_sent_at||item.sent_to_kitchen);
    const cancelQty=Math.max(1,Number(req.body.qty||item.qty));
    if(!Number.isInteger(cancelQty)||cancelQty>item.qty)throw Object.assign(new Error('Invalid cancellation quantity'),{status:400});
    let reason=null;
    if(sent)reason=await cancellationReason(client,req.body.reason_id,'item',req.body.note,req.user);
    else if(req.body.reason_id)reason=await cancellationReason(client,req.body.reason_id,'item',req.body.note,req.user);
    let cancelledItemId=item.id;
    const reasonNote=sent?String(req.body.note||'').trim()||null:'Pre-send correction';
    if(cancelQty===item.qty){
      await client.query(`UPDATE pos.order_items SET item_status='void',voided_at=NOW(),voided_by=$1,void_reason_id=$2,
        void_reason_note=$3,void_value_cents=qty*unit_price_cents,updated_at=NOW() WHERE id=$4`,[req.user.id,reason?.id||null,reasonNote,item.id]);
    }else{
      cancelledItemId=uuid();
      await client.query('UPDATE pos.order_items SET qty=qty-$1,line_total_cents=(qty-$1)*unit_price_cents,updated_at=NOW() WHERE id=$2',[cancelQty,item.id]);
      await client.query(`INSERT INTO pos.order_items(id,order_id,product_id,product_name,qty,unit_price_cents,vat_percent,
        discount_amount_cents,note,addons,course,line_total_cents,sent_to_kitchen,is_discountable,item_status,production_sent_at,
        production_target,voided_at,voided_by,void_reason_id,void_reason_note,void_value_cents)
        VALUES($1,$2,$3,$4,$5,$6,$7,0,$8,$9,$10,$11,$12,$13,'void',$14,$15,NOW(),$16,$17,$18,$19)`,
        [cancelledItemId,item.order_id,item.product_id,item.product_name,cancelQty,item.unit_price_cents,item.vat_percent,item.note,
         JSON.stringify(item.addons),item.course,cancelQty*item.unit_price_cents,item.sent_to_kitchen,item.is_discountable,
         item.production_sent_at,item.production_target,req.user.id,reason?.id||null,reasonNote,cancelQty*item.unit_price_cents]);
    }
    const totals=await recalculateStoredOrder(client,item.order_id);
    return{item:{...item,id:cancelledItemId,qty:cancelQty},sent,reason,totals};
  });
  await securityEvent(req.user.id,'order_item_voided',req,{order_id:req.params.orderId,item_id:result.item.id,
    qty:result.item.qty,reason:result.reason?.name||'Pre-send correction',sent:result.sent});
  const target=Number(result.item.production_target??0)===0?'kitchen':'front';
  res.json({ok:true,totals:result.totals,cancellation_print:result.sent?{target,token:printToken(req.params.orderId,target),item_id:result.item.id}:null});
}));
app.put('/orders/:id/clear',asyncRoute(async(req,res)=>{
  const cleared=await transaction(async client=>{
    const order=(await client.query('SELECT id,status FROM pos.orders WHERE id=$1 FOR UPDATE',[req.params.id])).rows[0];
    if(!order)throw Object.assign(new Error('Order not found'),{status:404});
    if(order.status==='paid')throw Object.assign(new Error('Paid orders cannot be cleared'),{status:409});
    if(order.status==='cancelled')throw Object.assign(new Error('Cancelled orders cannot be cleared'),{status:409});
    const sent=(await client.query(`SELECT 1 FROM pos.order_items WHERE order_id=$1 AND item_status='active' AND (production_sent_at IS NOT NULL OR sent_to_kitchen) LIMIT 1`,[req.params.id])).rows[0];
    if(sent)throw Object.assign(new Error('Sent items require a cancellation reason'),{status:409});
    const result=await client.query(`UPDATE pos.order_items SET item_status='void',voided_at=NOW(),voided_by=$1,void_reason_note='Pre-send correction',void_value_cents=qty*unit_price_cents,updated_at=NOW()
      WHERE order_id=$2 AND item_status='active'`,[req.user.id,req.params.id]);
    await client.query(`UPDATE pos.orders SET discount_percent=0,discount_total_cents=0,deposit_amount_cents=0,
      subtotal_cents=0,vat_total_cents=0,grand_total_cents=0 WHERE id=$1`,[req.params.id]);
    return result.rowCount;
  });
  await securityEvent(req.user.id,'order_cleared',req,{order_id:req.params.id,voided_items:cleared});
  res.json({ok:true,voided_items:cleared});
}));
app.put('/orders/:id/cancel',asyncRoute(async(req,res)=>{const result=await transaction(async client=>{const order=(await client.query('SELECT * FROM pos.orders WHERE id=$1 FOR UPDATE',[req.params.id])).rows[0];if(!order)throw Object.assign(new Error('Order not found'),{status:404});if(order.status==='paid')throw Object.assign(new Error('Paid orders require a refund'),{status:409});if(order.status==='cancelled')throw Object.assign(new Error('Order is already cancelled'),{status:409});const reason=await cancellationReason(client,req.body.reason_id,'order',req.body.note,req.user);const sentItems=(await client.query(`SELECT id,production_target FROM pos.order_items WHERE order_id=$1 AND item_status='active' AND (production_sent_at IS NOT NULL OR sent_to_kitchen)`,[order.id])).rows;await client.query(`UPDATE pos.order_items SET item_status='void',voided_at=NOW(),voided_by=$1,void_reason_id=$2,void_reason_note=$3,void_value_cents=qty*unit_price_cents,updated_at=NOW() WHERE order_id=$4 AND item_status='active'`,[req.user.id,reason.id,String(req.body.note||'').trim()||null,order.id]);await client.query(`UPDATE pos.orders SET status='cancelled',cancelled_at=NOW(),cancelled_by=$1,cancel_reason_id=$2,cancel_reason_note=$3,cancelled_value_cents=grand_total_cents WHERE id=$4`,[req.user.id,reason.id,String(req.body.note||'').trim()||null,order.id]);const sessions=(await client.query(`UPDATE pos.table_sessions SET is_active=false,closed_at=NOW() WHERE order_id=$1 AND is_active RETURNING table_id`,[order.id])).rows;for(const session of sessions)await client.query("UPDATE pos.tables SET status='available' WHERE id=$1",[session.table_id]);return{order,reason,sentItems};});await securityEvent(req.user.id,'order_cancelled',req,{order_id:req.params.id,reason:result.reason.name});const targets=[...new Set(result.sentItems.map(i=>Number(i.production_target??0)===0?'kitchen':'front'))];res.json({ok:true,cancellation_prints:targets.map(target=>({target,token:printToken(req.params.id,target)}))});}));

app.post('/pay-order', asyncRoute(async (req, res) => {
  const result = await transaction(async client => {
    if (!['cash','card'].includes(req.body.payment_method)) {
      throw Object.assign(new Error('Payment method must be cash or card'), { status: 400 });
    }
    const items = await validateItems(client, req.body.items);
    let allergy = req.body.allergy ? validatedAllergy(req.body.allergy,items,true) : null;
    const discountPercent = validatedDiscount(req.body.discount_percent);
    const totals = { ...calculateTotals(items, discountPercent), discountPercent, actorId: req.user.id };
    let orderId = req.body.order_id;
    let orderNo;
    let deposit = 0;
    let existing = null;
    if (orderId) {
      existing = (await client.query('SELECT * FROM pos.orders WHERE id=$1 FOR UPDATE', [orderId])).rows[0];
      if (!existing) throw Object.assign(new Error('Order not found'), { status: 404 });
      if (existing.status === 'paid') throw Object.assign(new Error('Order has already been paid'), { status: 409 });
      if (!allergy) allergy = validatedAllergy({ status: existing.allergy_status, ...(existing.allergy_details || {}) },items,true);
      if (discountPercent !== Number(existing.discount_percent || 0) && req.user.role !== 'manager') {
        throw Object.assign(new Error('Manager authorization required to change discounts'), { status: 403 });
      }
      orderNo = existing.order_no;
      // A stored deposit is authoritative; payment requests cannot invent or alter it.
      deposit = Number(existing.deposit_amount_cents || 0);
    } else {
      if (!allergy) allergy = validatedAllergy(undefined,items,true);
      if (discountPercent > 0 && req.user.role !== 'manager') {
        throw Object.assign(new Error('Manager authorization required for discounts'), { status: 403 });
      }
      orderId = uuid();
      orderNo = await getNextOrderNo(client);
    }
    if (deposit > totals.grand_total_cents) throw Object.assign(new Error('Stored deposit exceeds order total'), { status: 409 });
    const payable = totals.grand_total_cents - deposit;
    const received = Number(req.body.amount_paid_cents || 0);
    if (!Number.isSafeInteger(received) || received < 0) throw Object.assign(new Error('Invalid payment amount'), { status: 400 });
    if (req.body.payment_method === 'cash' && received < payable) {
      throw Object.assign(new Error('Cash received is less than balance due'), { status: 400 });
    }
    const amountPaid = req.body.payment_method === 'card' ? payable : received;
    const changeDue = req.body.payment_method === 'cash' ? amountPaid - payable : 0;
    if (existing) {
      await client.query(`UPDATE pos.orders SET status='paid',discount_percent=$1,discount_total_cents=$2,
        subtotal_cents=$3,vat_total_cents=$4,grand_total_cents=$5,amount_paid_cents=$6,change_due_cents=$7,
        payment_method=$8,allergy_status=$9,allergy_details=$10::jsonb,allergy_recorded_by=$11,allergy_recorded_at=NOW(),
        allergy_confirmed_by=CASE WHEN $9='declared' THEN $11 ELSE allergy_confirmed_by END,
        allergy_confirmed_at=CASE WHEN $9='declared' THEN NOW() ELSE allergy_confirmed_at END,paid_at=NOW() WHERE id=$12`,
        [discountPercent,totals.discount_total_cents,totals.subtotal_cents,totals.vat_total_cents,
         totals.grand_total_cents,amountPaid,changeDue,req.body.payment_method,allergy.status,JSON.stringify(allergy.details),req.user.id,orderId]);
    } else {
      await client.query(`INSERT INTO pos.orders(id,order_no,user_id,status,discount_percent,discount_total_cents,
        deposit_amount_cents,subtotal_cents,vat_total_cents,grand_total_cents,amount_paid_cents,change_due_cents,payment_method,
        allergy_status,allergy_details,allergy_recorded_by,allergy_recorded_at,allergy_confirmed_by,allergy_confirmed_at,paid_at)
        VALUES($1,$2,$3,'paid',$4,$5,0,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$3,NOW(),CASE WHEN $12='declared' THEN $3 END,CASE WHEN $12='declared' THEN NOW() END,NOW())`,
        [orderId,orderNo,req.user.id,discountPercent,totals.discount_total_cents,totals.subtotal_cents,
         totals.vat_total_cents,totals.grand_total_cents,amountPaid,changeDue,req.body.payment_method,allergy.status,JSON.stringify(allergy.details)]);
    }
    await client.query(`INSERT INTO pos.order_allergy_events(order_id,user_id,event_type,allergy_status,details)
      VALUES($1,$2,'send_confirmed',$3,$4::jsonb)`,[orderId,req.user.id,allergy.status,JSON.stringify(allergy.details)]);
    await replaceOrderItems(client, orderId, items, totals, true);
    const { actorId: _actorId, ...publicTotals } = totals;
    return { order_id: orderId, order_no: Number(orderNo), change_due_cents: changeDue,
      amount_paid_cents: amountPaid, balance_due_cents: payable, totals: publicTotals };
  });
  res.json(result);
}));

app.get('/tables_din_in',asyncRoute(async(_req,res)=>res.json((await query(`SELECT t.*,ts.covers,o.grand_total_cents AS current_total FROM pos.tables t LEFT JOIN pos.table_sessions ts ON ts.table_id=t.id AND ts.is_active LEFT JOIN pos.orders o ON o.id=ts.order_id WHERE t.is_active ORDER BY t.name`)).rows)));
app.post('/table_sessions',asyncRoute(async(req,res)=>{const result=await transaction(async client=>{const id=uuid(),orderId=uuid(),orderNo=await getNextOrderNo(client);await client.query(`INSERT INTO pos.orders(id,order_no,user_id,status,order_type,table_id) VALUES($1,$2,$3,'open','dine_in',$4)`,[orderId,orderNo,req.user.id,req.body.table_id]);await client.query(`INSERT INTO pos.table_sessions(id,table_id,order_id,covers) VALUES($1,$2,$3,$4)`,[id,req.body.table_id,orderId,req.body.covers]);await client.query(`UPDATE pos.tables SET status='occupied' WHERE id=$1`,[req.body.table_id]);return{id,order_id:orderId,order_no:Number(orderNo)};});res.status(201).json(result);}));
app.get('/table_orders/:tableId',asyncRoute(async(req,res)=>{const session=(await query(`SELECT id,order_id FROM pos.table_sessions WHERE table_id=$1 AND is_active ORDER BY created_at DESC LIMIT 1`,[req.params.tableId])).rows[0];if(!session)return res.status(404).json({message:'No active session found'});const order=(await query(`SELECT * FROM pos.orders WHERE id=$1`,[session.order_id])).rows[0];const items=(await query(`SELECT oi.id AS cart_item_id,oi.*,p.price_cents AS base_price_cents,c.category_type,c.target_printer,(m.is_discountable AND c.is_discountable) AS is_discountable FROM pos.order_items oi LEFT JOIN pos.products p ON p.id=oi.product_id LEFT JOIN pos.categories c ON c.id=p.category_id LEFT JOIN pos.menus m ON m.id=c.menu_id WHERE oi.order_id=$1 AND oi.item_status='active'`,[session.order_id])).rows;res.json({session_id:session.id,order_id:session.order_id,order_no:Number(order.order_no),discount_percent:order.discount_percent,deposit_amount_cents:order.deposit_amount_cents,allergy_status:order.allergy_status,allergy_details:order.allergy_details,items});}));
app.post('/table_sessions/sync',asyncRoute(async(req,res)=>{const session=(await query('SELECT o.id AS order_id,o.discount_percent,o.deposit_amount_cents FROM pos.table_sessions ts JOIN pos.orders o ON o.id=ts.order_id WHERE ts.id=$1 AND ts.is_active',[req.body.sessionId])).rows[0];if(!session)return res.status(404).json({message:'Session not found'});req.body.order_id=session.order_id;req.body.items=req.body.cart;if(!Object.hasOwn(req.body,'discount_percent'))req.body.discount_percent=Number(session.discount_percent||0);if(!Object.hasOwn(req.body,'deposit_amount_cents'))req.body.deposit_amount_cents=Number(session.deposit_amount_cents||0);await saveOrder(req,res,false,'open');}));
async function closeSession(sessionId,cancel=false){return transaction(async client=>{const session=(await client.query('SELECT * FROM pos.table_sessions WHERE id=$1 FOR UPDATE',[sessionId])).rows[0];if(!session)throw Object.assign(new Error('Session not found'),{status:404});await client.query('UPDATE pos.table_sessions SET is_active=false,closed_at=NOW() WHERE id=$1',[sessionId]);await client.query("UPDATE pos.tables SET status='available' WHERE id=$1",[session.table_id]);if(cancel)await client.query("UPDATE pos.orders SET status='cancelled' WHERE id=$1 AND status<>'paid'",[session.order_id]);});}
app.post('/close_session',asyncRoute(async(req,res)=>{await closeSession(req.body.sessionId);res.json({ok:true});}));
app.post('/table_sessions/cancel',requireManager,asyncRoute(async(req,res)=>{await closeSession(req.body.sessionId,true);res.json({ok:true});}));

app.get('/store-settings', requireManager, asyncRoute(async (_req,res) => {
  res.json((await query('SELECT * FROM pos.store_settings WHERE id=1')).rows[0]);
}));
app.put('/store-settings', requireManager, asyncRoute(async (req,res) => {
  const b=req.body;
  const { rows }=await query(`UPDATE pos.store_settings SET business_name=$1,address=$2,phone=$3,
    vat_number=$4,currency_code=$5,kitchen_printer_id=$6,front_printer_id=$7,updated_at=NOW() WHERE id=1 RETURNING *`,
    [b.business_name,b.address||'',b.phone||'',b.vat_number||'',b.currency_code||'GBP',
     Number(b.kitchen_printer_id),Number(b.front_printer_id)]);
  res.json(rows[0]);
}));

app.get('/reports/daily-sales',requireManager,asyncRoute(async(_req,res)=>{const summary=(await query(`SELECT COUNT(*)::int AS orders_count,COALESCE(SUM(grand_total_cents),0)::bigint AS total_sales_cents,COALESCE(SUM(vat_total_cents),0)::bigint AS total_vat_cents FROM pos.orders WHERE status='paid' AND created_at::date=CURRENT_DATE`)).rows[0];const recentOrders=(await query(`SELECT id,order_no,grand_total_cents,created_at FROM pos.orders WHERE status='paid' ORDER BY created_at DESC LIMIT 20`)).rows;res.json({summary,recentOrders});}));
app.get('/reports/cancellations',requireManager,asyncRoute(async(req,res)=>{
  const start=req.query.start,end=req.query.end;
  if(!/^\d{4}-\d{2}-\d{2}$/.test(start||'')||!/^\d{4}-\d{2}-\d{2}$/.test(end||''))return res.status(400).json({message:'Valid start and end dates are required'});
  const params=[start,end,reportTimezone];
  const orders=(await query(`SELECT o.id,o.order_no,o.cancelled_at,o.created_at,o.cancel_reason_note,o.cancelled_value_cents,o.grand_total_cents,
    COALESCE(cr.name,'Legacy / unspecified') AS reason,COALESCE(s.name,concat_ws(' ',u.first_name,u.last_name),'Unknown') AS staff_name
    FROM pos.orders o LEFT JOIN pos.cancellation_reasons cr ON cr.id=o.cancel_reason_id
    LEFT JOIN pos.users u ON u.id=o.cancelled_by LEFT JOIN public.staff s ON s.id=u.staff_id
    WHERE o.status='cancelled' AND (COALESCE(o.cancelled_at,o.created_at) AT TIME ZONE $3)::date BETWEEN $1::date AND $2::date ORDER BY COALESCE(o.cancelled_at,o.created_at) DESC`,params)).rows;
  for(const order of orders)order.items=(await query(`SELECT product_name,qty,addons,unit_price_cents,void_value_cents FROM pos.order_items WHERE order_id=$1 ORDER BY created_at`,[order.id])).rows;
  const items=(await query(`SELECT oi.id,oi.voided_at,oi.product_name,oi.qty,oi.addons,oi.unit_price_cents,oi.void_value_cents,
    COALESCE(cr.name,oi.void_reason_note,'Pre-send correction') AS reason,oi.void_reason_note,
    COALESCE(s.name,concat_ws(' ',u.first_name,u.last_name),'Unknown') AS staff_name,
    (oi.production_sent_at IS NOT NULL OR oi.sent_to_kitchen) AS was_sent,o.order_no,o.status AS order_status
    FROM pos.order_items oi JOIN pos.orders o ON o.id=oi.order_id
    LEFT JOIN pos.cancellation_reasons cr ON cr.id=oi.void_reason_id LEFT JOIN pos.users u ON u.id=oi.voided_by
    LEFT JOIN public.staff s ON s.id=u.staff_id WHERE oi.item_status='void' AND (oi.voided_at AT TIME ZONE $3)::date BETWEEN $1::date AND $2::date
    ORDER BY oi.voided_at DESC`,params)).rows;
  res.json({orders,items,summary:{cancelled_orders:orders.length,cancelled_items:items.reduce((sum,item)=>sum+Number(item.qty),0),order_value_cents:orders.reduce((sum,order)=>sum+Number(order.cancelled_value_cents||order.grand_total_cents||0),0),item_value_cents:items.reduce((sum,item)=>sum+Number(item.void_value_cents||item.qty*item.unit_price_cents||0),0)}});
}));
app.get('/reports/sales', requireManager, asyncRoute(async (req,res) => {
  const params=[req.query.start,req.query.end];
  const summary=(await query(`SELECT payment_method,COUNT(*)::int AS order_count,
    COALESCE(SUM(subtotal_cents),0)::bigint AS total_subtotal,
    COALESCE(SUM(vat_total_cents),0)::bigint AS total_vat,
    COALESCE(SUM(discount_total_cents),0)::bigint AS total_discounts,
    COALESCE(SUM(deposit_amount_cents),0)::bigint AS total_deposits,
    COALESCE(SUM(tip_amount_cents),0)::bigint AS total_tips,
    COALESCE(SUM(grand_total_cents),0)::bigint AS total_order_value,
    COALESCE(SUM((amount_paid_cents-change_due_cents)+deposit_amount_cents),0)::bigint AS total_collected
    FROM pos.orders WHERE paid_at::date BETWEEN $1::date AND $2::date AND status='paid'
    GROUP BY payment_method ORDER BY payment_method`,params)).rows;
  const detailed=(await query(`SELECT oi.product_name,SUM(oi.qty)::int AS total_qty,oi.unit_price_cents,
    SUM(oi.discount_amount_cents)::bigint AS total_discount_given,SUM(oi.line_total_cents)::bigint AS total_revenue
    FROM pos.order_items oi JOIN pos.orders o ON o.id=oi.order_id
    WHERE o.paid_at::date BETWEEN $1::date AND $2::date AND o.status='paid' AND oi.item_status='active'
    GROUP BY oi.product_id,oi.product_name,oi.unit_price_cents ORDER BY total_qty DESC`,params)).rows;
  const reconciliation=(await query(`SELECT
    COUNT(*) FILTER(WHERE status='paid')::int AS paid_orders,
    COUNT(*) FILTER(WHERE status='cancelled')::int AS cancelled_orders,
    COALESCE(SUM(grand_total_cents) FILTER(WHERE status='cancelled'),0)::bigint AS cancelled_value_cents,
    COALESCE(SUM(grand_total_cents) FILTER(WHERE status='paid'),0)::bigint AS total_sales_cents,
    COALESCE(SUM(subtotal_cents-discount_total_cents) FILTER(WHERE status='paid'),0)::bigint AS net_sales_before_vat_cents,
    COALESCE(SUM(vat_total_cents) FILTER(WHERE status='paid'),0)::bigint AS vat_liability_cents,
    COALESCE(SUM(discount_total_cents) FILTER(WHERE status='paid'),0)::bigint AS discounts_cents,
    COALESCE(SUM(deposit_amount_cents) FILTER(WHERE status='paid'),0)::bigint AS deposits_cents,
    COALESCE(SUM(tip_amount_cents) FILTER(WHERE status='paid'),0)::bigint AS tips_cents,
    COALESCE(SUM((amount_paid_cents-change_due_cents)+deposit_amount_cents) FILTER(WHERE status='paid'),0)::bigint AS collected_cents,
    COALESCE(SUM(change_due_cents) FILTER(WHERE status='paid' AND payment_method='cash'),0)::bigint AS cash_change_cents
    FROM pos.orders WHERE created_at::date BETWEEN $1::date AND $2::date`,params)).rows[0];
  const cancellations=(await query(`SELECT COALESCE(cr.name,'Legacy/unspecified') AS reason,
    COALESCE(s.name,concat_ws(' ',u.first_name,u.last_name),'Unknown') AS staff_name,
    COUNT(*)::int AS order_count,COALESCE(SUM(CASE WHEN o.cancelled_value_cents>0 THEN o.cancelled_value_cents ELSE o.grand_total_cents END),0)::bigint AS value_cents
    FROM pos.orders o LEFT JOIN pos.cancellation_reasons cr ON cr.id=o.cancel_reason_id
    LEFT JOIN pos.users u ON u.id=o.cancelled_by LEFT JOIN public.staff s ON s.id=u.staff_id
    WHERE o.status='cancelled' AND COALESCE(o.cancelled_at,o.created_at)::date BETWEEN $1::date AND $2::date
    GROUP BY COALESCE(cr.name,'Legacy/unspecified'),COALESCE(s.name,concat_ws(' ',u.first_name,u.last_name),'Unknown') ORDER BY value_cents DESC`,params)).rows;
  const voids=(await query(`SELECT oi.voided_at,oi.product_name,oi.qty,oi.void_value_cents,
    COALESCE(cr.name,oi.void_reason_note,'Pre-send correction') AS reason,
    COALESCE(s.name,concat_ws(' ',u.first_name,u.last_name),'Unknown') AS staff_name,
    (oi.production_sent_at IS NOT NULL OR oi.sent_to_kitchen) AS was_sent,o.order_no
    FROM pos.order_items oi JOIN pos.orders o ON o.id=oi.order_id
    LEFT JOIN pos.cancellation_reasons cr ON cr.id=oi.void_reason_id LEFT JOIN pos.users u ON u.id=oi.voided_by
    LEFT JOIN public.staff s ON s.id=u.staff_id WHERE oi.item_status='void' AND oi.voided_at::date BETWEEN $1::date AND $2::date
    ORDER BY oi.voided_at DESC`,params)).rows;
  res.json({summary,detailed,reconciliation,cancellations,voids,definitions:{
    total_sales:'Grand total after discounts plus VAT.',
    net_sales_before_vat:'Subtotal less discounts, excluding VAT.',
    collected:'Cash received less change, or card charged, plus recorded deposits.',
    refunds:'Refund workflow is not implemented yet; refunds are not included.'
  }});
}));

function allergyTicketData(order){const details=order.allergy_details&&typeof order.allergy_details==='object'?order.allergy_details:{};return{declared:order.allergy_status==='declared',allergens:Array.isArray(details.allergens)?details.allergens:[],affected:new Set(Array.isArray(details.affected_item_ids)?details.affected_item_ids:[]),all:Boolean(details.applies_to_all),guest:details.guest||'',instructions:details.instructions||''};}
function allergyBanner(order,update=false){const a=allergyTicketData(order);if(!a.declared)return update?`<section class="allergy"><b>*** ALLERGY STATUS UPDATE ***</b><div>NO ALLERGIES DECLARED</div></section>`:'';return`<section class="allergy"><b>*** ${update?'ALLERGY UPDATE':'ALLERGY ORDER'} ***</b><div>${escapeHtml(a.allergens.join(', ').toUpperCase())}</div>${a.guest?`<small>Guest: ${escapeHtml(a.guest)}</small>`:''}${a.instructions?`<small>Instruction: ${escapeHtml(a.instructions)}</small>`:''}</section>`;}
function thermalHtml(title,order,items,tableName,settings,showPrices=true,allergyUpdate=false){const allergy=allergyTicketData(order);const rows=items.map(i=>`<div>${allergy.declared&&(allergy.all||allergy.affected.has(i.id))?`<b class="allergy-line">! ALLERGY ITEM !</b>`:''}<b>${i.qty}x</b> ${escapeHtml(i.product_name)} ${showPrices?`<span>£${(i.line_total_cents/100).toFixed(2)}</span>`:''}${(i.addons||[]).length?`<small>+ ${(i.addons||[]).map(a=>escapeHtml(a.name)).join(', ')}</small>`:''}${i.course?`<small>Course: ${escapeHtml(i.course)}</small>`:''}${i.note?`<small>Note: ${escapeHtml(i.note)}</small>`:''}</div>`).join('');const deposit=Number(order.deposit_amount_cents||0);const balance=Math.max(0,Number(order.grand_total_cents)-deposit);return`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)} #${order.order_no}</title><style>@page{size:80mm auto;margin:3mm}body{font:13px monospace;width:74mm;margin:auto}.center{text-align:center}div{margin:7px 0}span{float:right}small{display:block;margin-left:24px}.meta{font-size:11px}.allergy{margin:10px 0;padding:8px;border:4px double #000;text-align:center;font-size:15px}.allergy small{margin-left:0}.allergy-line{display:block;font-size:14px;margin-bottom:4px}@media print{button{display:none}}</style></head><body><header class="center"><strong>${escapeHtml(settings.business_name)}</strong>${settings.address?`<div>${escapeHtml(settings.address)}</div>`:''}${settings.phone?`<div>${escapeHtml(settings.phone)}</div>`:''}${settings.vat_number?`<div>VAT: ${escapeHtml(settings.vat_number)}</div>`:''}<h2>${escapeHtml(title)}</h2></header><p class="meta">Order #${order.order_no}${tableName?` · ${escapeHtml(tableName)}`:''}<br>${new Date(order.created_at).toLocaleString('en-GB')}</p>${allergyBanner(order,allergyUpdate)}${rows}${showPrices?`<hr><p>Subtotal <span>£${(order.subtotal_cents/100).toFixed(2)}</span></p><p>Discount <span>-£${(order.discount_total_cents/100).toFixed(2)}</span></p><p>VAT <span>£${(order.vat_total_cents/100).toFixed(2)}</span></p><p><b>Total</b> <span><b>£${(order.grand_total_cents/100).toFixed(2)}</b></span></p>${deposit>0?`<p>Deposit <span>-£${(deposit/100).toFixed(2)}</span></p><p><b>Amount due</b> <span><b>£${(balance/100).toFixed(2)}</b></span></p>`:''}`:''}<button onclick="print()">Print</button></body></html>`;}
function escapeHtml(value){return String(value||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
async function printData(id){const order=(await query('SELECT * FROM pos.orders WHERE id=$1',[id])).rows[0];if(!order)return null;const session=(await query(`SELECT t.name FROM pos.table_sessions ts JOIN pos.tables t ON t.id=ts.table_id WHERE ts.order_id=$1 ORDER BY ts.created_at DESC LIMIT 1`,[id])).rows[0];const items=(await query(`SELECT oi.*,c.target_printer FROM pos.order_items oi LEFT JOIN pos.products p ON p.id=oi.product_id LEFT JOIN pos.categories c ON c.id=p.category_id WHERE oi.order_id=$1 AND oi.item_status='active'`,[id])).rows;const settings=(await query('SELECT * FROM pos.store_settings WHERE id=1')).rows[0];return{order,tableName:session?.name,items,settings};}
function cancellationHtml(order,items,target,tableName,settings){const rows=items.map(i=>`<div><b>CANCEL ${i.qty}x ${escapeHtml(i.product_name)}</b>${(i.addons||[]).length?`<small>+ ${(i.addons||[]).map(a=>escapeHtml(a.name)).join(', ')}</small>`:''}<small>Reason: ${escapeHtml(i.reason_name||i.void_reason_note||'Cancelled')}</small></div>`).join('');return`<!doctype html><html><head><meta charset="utf-8"><title>CANCELLATION #${order.order_no}</title><style>@page{size:80mm auto;margin:3mm}body{font:15px monospace;width:74mm;margin:auto}.center{text-align:center}div{margin:10px 0}small{display:block;margin-left:18px}.allergy{margin:10px 0;padding:8px;border:4px double #000;text-align:center}.allergy small{margin-left:0}@media print{button{display:none}}</style></head><body><header class="center"><strong>${escapeHtml(settings.business_name)}</strong><h1>CANCEL</h1><h2>${escapeHtml(target.toUpperCase())}</h2></header><p>Order #${order.order_no}${tableName?` · ${escapeHtml(tableName)}`:''}</p>${allergyBanner(order)}${rows}<button onclick="print()">Print</button></body></html>`;}
app.get('/orders/:id/print-ticket/:target',allowManagerOrPrintToken,asyncRoute(async(req,res)=>{const data=await printData(req.params.id);if(!data)return res.status(404).send('Order not found');const destination=req.params.target==='kitchen'?0:1;const requestedIds=String(req.query.items||'').split(',').filter(Boolean);const items=data.items.filter(i=>Number(i.target_printer)===destination&&(!requestedIds.length||requestedIds.includes(i.id)));res.send(thermalHtml(`${req.params.target.toUpperCase()} TICKET`,data.order,items,data.tableName,data.settings,false,req.query.allergy_update==='1'));}));
app.post('/orders/:id/reprint/:target',requireManager,asyncRoute(async(req,res)=>{if(!['kitchen','front'].includes(req.params.target))return res.status(400).json({message:'Invalid print target'});await securityEvent(req.user.id,'ticket_reprint',req,{order_id:req.params.id,target:req.params.target});res.json({token:printToken(req.params.id,req.params.target)});}));
app.get('/orders/:id/items/:itemId/cancel-ticket/:target',allowManagerOrPrintToken,asyncRoute(async(req,res)=>{const order=(await query('SELECT * FROM pos.orders WHERE id=$1',[req.params.id])).rows[0];if(!order)return res.status(404).send('Order not found');const item=(await query(`SELECT oi.*,cr.name AS reason_name FROM pos.order_items oi LEFT JOIN pos.cancellation_reasons cr ON cr.id=oi.void_reason_id WHERE oi.id=$1 AND oi.order_id=$2 AND oi.item_status='void'`,[req.params.itemId,order.id])).rows[0];if(!item)return res.status(404).send('Cancelled item not found');const table=(await query(`SELECT t.name FROM pos.table_sessions ts JOIN pos.tables t ON t.id=ts.table_id WHERE ts.order_id=$1 ORDER BY ts.created_at DESC LIMIT 1`,[order.id])).rows[0];const settings=(await query('SELECT * FROM pos.store_settings WHERE id=1')).rows[0];res.send(cancellationHtml(order,[item],req.params.target,table?.name,settings));}));
app.get('/orders/:id/cancel-ticket/:target',allowManagerOrPrintToken,asyncRoute(async(req,res)=>{const order=(await query('SELECT * FROM pos.orders WHERE id=$1',[req.params.id])).rows[0];if(!order)return res.status(404).send('Order not found');const destination=req.params.target==='kitchen'?0:1;const items=(await query(`SELECT oi.*,cr.name AS reason_name FROM pos.order_items oi LEFT JOIN pos.cancellation_reasons cr ON cr.id=oi.void_reason_id WHERE oi.order_id=$1 AND oi.item_status='void' AND oi.production_sent_at IS NOT NULL AND COALESCE(oi.production_target,0)=$2`,[order.id,destination])).rows;const table=(await query(`SELECT t.name FROM pos.table_sessions ts JOIN pos.tables t ON t.id=ts.table_id WHERE ts.order_id=$1 ORDER BY ts.created_at DESC LIMIT 1`,[order.id])).rows[0];const settings=(await query('SELECT * FROM pos.store_settings WHERE id=1')).rows[0];res.send(cancellationHtml(order,items,req.params.target,table?.name,settings));}));
app.get('/orders/:id/print-bill',asyncRoute(async(req,res)=>{const d=await printData(req.params.id);if(!d)return res.status(404).send('Order not found');res.send(thermalHtml('CUSTOMER BILL',d.order,d.items,d.tableName,d.settings,true));}));
app.get('/orders/:id/print-receipt',asyncRoute(async(req,res)=>{const d=await printData(req.params.id);if(!d)return res.status(404).send('Order not found');res.send(thermalHtml('TRANSACTION RECEIPT',d.order,d.items,d.tableName,d.settings,true));}));

app.use((error,_req,res,_next)=>{if(!error.status||error.status>=500)console.error(error);res.status(error.status||500).json({message:error.status?error.message:'Internal server error'});});

const server=app.listen(port,()=>console.log(`POS backend running on http://localhost:${port} with PostgreSQL`));
async function shutdown(){server.close(async()=>{await pool.end();process.exit(0);});}
process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
