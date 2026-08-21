import dotenv from 'dotenv';
import pg from 'pg';
import path from 'path';
import { fileURLToPath } from 'url';
import { readFileSync } from 'fs';

const here = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(here, '..', '.env') });

// Local convenience for this workspace: both applications use the same
// Supabase project. Hostinger should always provide DATABASE_URL directly.
if (!process.env.DATABASE_URL && process.env.NODE_ENV !== 'production') {
  try {
    const shared = dotenv.parse(readFileSync(path.resolve(here, '..', '..', '..', 'staff', '.env')));
    if (shared.DATABASE_URL) process.env.DATABASE_URL = shared.DATABASE_URL;
  } catch {
    // The normal missing-DATABASE_URL error below gives the actionable message.
  }
}

const { Pool, types } = pg;
types.setTypeParser(1082, value => value);

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required. Use the Supabase pooled PostgreSQL connection string.');
}

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
  max: Number(process.env.DB_POOL_MAX || 5),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000
});

pool.on('error', error => console.error('Unexpected PostgreSQL pool error:', error));

export async function query(text, params = []) { return pool.query(text, params); }

export async function transaction(work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function getNextOrderNo(client = pool) {
  const { rows } = await client.query("SELECT nextval('pos.order_number_seq')::bigint AS order_no");
  return Number(rows[0].order_no);
}

export async function logAction({ userId = null, action, entityType, entityId = null, note = '' }, client = pool) {
  await client.query(
    `INSERT INTO pos.audit_logs (user_id, action, entity_type, entity_id, note)
     VALUES ($1, $2, $3, $4, $5)`,
    [userId, action, entityType, entityId, note]
  );
}

export async function closePool() { await pool.end(); }
