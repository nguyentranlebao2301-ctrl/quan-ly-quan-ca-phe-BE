import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { pool } from './pool.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function initDb() {
  console.log('🔌 Đang kết nối tới Neon PostgreSQL...');
  const schemaPath = path.join(__dirname, 'schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');

  try {
    await pool.query(sql);
    console.log('✅ Khởi tạo 10 bảng & index trên Neon PostgreSQL thành công!');
  } catch (err) {
    console.error('❌ Lỗi khi khởi tạo schema:', err.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

initDb();

