import fs from 'fs/promises';
import { fileURLToPath } from 'url';
import path from 'path';
import { query, closePool } from '../src/db.js';

const here = path.dirname(fileURLToPath(import.meta.url));
try {
  const sql = await fs.readFile(path.join(here, '..', 'sql', '001_pos_schema.sql'), 'utf8');
  await query(sql);
  console.log('POS schema applied successfully.');
} finally {
  await closePool();
}
