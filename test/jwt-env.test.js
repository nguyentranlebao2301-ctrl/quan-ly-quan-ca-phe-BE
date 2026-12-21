import { describe, it, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import jwt from 'jsonwebtoken';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const backendRoot = path.resolve(__dirname, '..');

const TEST_JWT_SECRET = '9f4c2a8b71d6e5034a91bc72e8f10d34a5c7e9b21048f6a3c9e1d2b4f7a809c1';
process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/aura_cafe_test';
process.env.JWT_SECRET = TEST_JWT_SECRET;

const { validateEnv, LEGACY_FALLBACK_JWT_SECRET } = await import('../src/config/env.js');
const { pool } = await import('../src/db/pool.js');
const { signToken, verifyToken } = await import('../src/middleware/auth.js');
const { default: authRoutes } = await import('../src/routes/auth.routes.js');
const { default: usersRoutes } = await import('../src/routes/users.routes.js');

describe('Mục 2: Bắt buộc JWT_SECRET, bỏ fallback & chuẩn hóa verifyToken', () => {
  describe('validateEnv() kiểm tra biến môi trường bắt buộc', () => {
    it('từ chối khi thiếu DATABASE_URL hoặc JWT_SECRET', () => {
      assert.throws(() => validateEnv({ JWT_SECRET: TEST_JWT_SECRET }), /DATABASE_URL/);
      assert.throws(
        () => validateEnv({ DATABASE_URL: 'postgresql://u:p@localhost:5432/db' }),
        /JWT_SECRET/
      );
    });

    it('từ chối JWT_SECRET ngắn hơn 32 ký tự', () => {
      assert.throws(
        () =>
          validateEnv({
            DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
            JWT_SECRET: 'too-short-secret-12345',
          }),
        /ít nhất 32 ký tự/
      );
    });

    it('từ chối JWT_SECRET chứa chuỗi mẫu "your-" hoặc chuỗi fallback cũ', () => {
      assert.throws(
        () =>
          validateEnv({
            DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
            JWT_SECRET: 'your-super-secret-jwt-key-at-least-32-chars',
          }),
        /your-/
      );

      assert.throws(
        () =>
          validateEnv({
            DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
            JWT_SECRET: LEGACY_FALLBACK_JWT_SECRET,
          }),
        /mặc định cũ/
      );
    });

    it('chấp nhận cấu hình hợp lệ', () => {
      const cfg = validateEnv({
        DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
        JWT_SECRET: TEST_JWT_SECRET,
        PORT: '4000',
      });
      assert.equal(cfg.DATABASE_URL, 'postgresql://u:p@localhost:5432/db');
      assert.equal(cfg.JWT_SECRET, TEST_JWT_SECRET);
      assert.equal(cfg.PORT, 4000);
    });
  });

  describe('Khởi động tiến trình server với cấu hình lỗi/hợp lệ', () => {
    it('dừng ngay với exit code 1 khi thiếu JWT_SECRET', () => {
      const result = spawnSync(process.execPath, ['src/server.js'], {
        cwd: backendRoot,
        env: {
          ...process.env,
          DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
          JWT_SECRET: '',
        },
        encoding: 'utf8',
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /JWT_SECRET/);
    });

    it('dừng ngay với exit code 1 khi để nguyên chuỗi mẫu chứa your-', () => {
      const result = spawnSync(process.execPath, ['src/server.js'], {
        cwd: backendRoot,
        env: {
          ...process.env,
          DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
          JWT_SECRET: 'your-super-secret-jwt-key-at-least-32-chars',
        },
        encoding: 'utf8',
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /your-/);
    });

    it('nạp env thành công với khóa thật >= 32 ký tự', () => {
      const result = spawnSync(
        process.execPath,
        ['-e', "import('./src/config/env.js').then(({ env }) => console.log('OK:' + env.PORT))"],
        {
          cwd: backendRoot,
          env: {
            ...process.env,
            DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
            JWT_SECRET: TEST_JWT_SECRET,
            PORT: '3099',
          },
          encoding: 'utf8',
        }
      );
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /OK:3099/);
    });
  });

  describe('signToken(), verifyToken() và từ chối token ký bằng chuỗi cũ', () => {
    let server;
    let baseUrl;
    let usersStore = [];
    let queryMock;

    before(async () => {
      queryMock = mock.method(pool, 'query', async (sql, params = []) => {
        const normalized = sql.replace(/\s+/g, ' ').trim();
        if (normalized.includes('WHERE ma_nguoi_dung = $1')) {
          const match = usersStore.find((u) => u.ma_nguoi_dung === Number(params[0]));
          return { rows: match ? [{ ...match }] : [], rowCount: match ? 1 : 0 };
        }
        if (normalized.includes('ORDER BY ma_nguoi_dung ASC')) {
          return { rows: usersStore.map((u) => ({ ...u })), rowCount: usersStore.length };
        }
        throw new Error(`Unexpected SQL in mock: ${normalized}`);
      });

      const app = express();
      app.use(express.json());
      app.use('/api/auth', authRoutes);
      app.use('/api/users', usersRoutes);

      server = http.createServer(app);
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address();
      baseUrl = `http://127.0.0.1:${port}`;
    });

    beforeEach(() => {
      usersStore = [
        {
          ma_nguoi_dung: 1,
          ten_dang_nhap: 'admin',
          email: 'admin@auracafe.vn',
          so_dien_thoai: '0901000001',
          dia_chi: 'Q1',
          vai_tro: 'Admin',
          diem_tich_luy: 18000,
          ngay_tao: new Date().toISOString(),
        },
        {
          ma_nguoi_dung: 2,
          ten_dang_nhap: 'blockeduser',
          email: 'blocked@auracafe.vn',
          so_dien_thoai: '0901000002',
          dia_chi: 'Q2',
          vai_tro: 'Blocked',
          diem_tich_luy: 0,
          ngay_tao: new Date().toISOString(),
        },
      ];
    });

    after(async () => {
      queryMock?.mock.restore();
      await new Promise((resolve) => server.close(resolve));
      await pool.end();
    });

    it('signToken ký bằng HS256 và verifyToken trả về user hợp lệ', async () => {
      const token = signToken(usersStore[0]);
      const decodedComplete = jwt.decode(token, { complete: true });
      assert.equal(decodedComplete.header.alg, 'HS256');

      const user = await verifyToken(token);
      assert.equal(user?.ma_nguoi_dung, 1);
      assert.equal(user?.vai_tro, 'Admin');

      const res = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 200);
    });

    it('verifyToken trả về null cho tài khoản Blocked và trả 401 trên API', async () => {
      const blockedToken = signToken(usersStore[1]);
      assert.equal(await verifyToken(blockedToken), null);

      const res = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${blockedToken}` },
      });
      assert.equal(res.status, 401);
    });

    it('từ chối token ký bằng chuỗi fallback cũ (aura-cafe-dev-fallback-secret-key) với 401', async () => {
      const forgedToken = jwt.sign(
        { userId: 1, username: 'admin', role: 'Admin' },
        LEGACY_FALLBACK_JWT_SECRET,
        { expiresIn: '7d', algorithm: 'HS256' }
      );

      assert.equal(await verifyToken(forgedToken), null);

      const meRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${forgedToken}` },
      });
      assert.equal(meRes.status, 401);

      const usersRes = await fetch(`${baseUrl}/api/users`, {
        headers: { Authorization: `Bearer ${forgedToken}` },
      });
      assert.equal(usersRes.status, 401);
    });

    it('chỉ chấp nhận thuật toán HS256 (từ chối HS512 ngay cả khi dùng đúng khóa)', async () => {
      const hs512Token = jwt.sign(
        { userId: 1, username: 'admin', role: 'Admin' },
        TEST_JWT_SECRET,
        { expiresIn: '7d', algorithm: 'HS512' }
      );

      assert.equal(await verifyToken(hs512Token), null);

      const res = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Authorization: `Bearer ${hs512Token}` },
      });
      assert.equal(res.status, 401);
    });
  });
});
