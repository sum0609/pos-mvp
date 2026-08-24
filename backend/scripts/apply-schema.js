import fs from 'fs/promises';
import { fileURLToPath } from 'url';
import path from 'path';
import { query, closePool } from '../src/db.js';

const here = path.dirname(fileURLToPath(import.meta.url));
try {
  const files = ['001_pos_schema.sql', '002_auth_security.sql', '003_order_audit_and_settings.sql', '004_order_workflow.sql', '005_cancellation_workflow.sql', '006_allergy_workflow.sql'];
  for (const file of files) {
    const sql = await fs.readFile(path.join(here, '..', 'sql', file), 'utf8');
    await query(sql);
  }
  console.log('POS schema applied successfully.');
} finally {
  await closePool();
}
