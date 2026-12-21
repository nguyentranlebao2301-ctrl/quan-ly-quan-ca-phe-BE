import { describe, it, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import bcrypt from 'bcryptjs';

process.env.DATABASE_URL ||= 'postgresql://test:test@localhost:5432/aura_cafe_test';
process.env.JWT_SECRET ||= 'test-jwt-secret-key-for-auth-security-tests';

const { pool } = await import('../src/db/pool.js');
const { default: authRoutes, isReservedUsername } = await import('../src/routes/auth.routes.js');
const { default: usersRoutes } = await import('../src/routes/users.routes.js');
const { signToken } = await import('../src/middleware/auth.js');
const { resolveSeedAdminPassword } = await import('../src/db/seed.js');

describe('Mục 1: Bảo mật đăng ký tài khoản & seed Admin', () => {
  let server;
  let baseUrl;
  let usersStore = [];
  let nextUserId = 1;
  let queryMock;

  before(async () => {
    queryMock = mock.method(pool, 'query', async (sql, params = []) => {
      const normalized = sql.replace(/\s+/g, ' ').trim();

      // Check existing username
      if (normalized.startsWith('SELECT 1 FROM nguoi_dung WHERE LOWER(ten_dang_nhap) = LOWER($1)')) {
        const match = usersStore.find(
          (u) => u.ten_dang_nhap.toLowerCase() === String(params[0]).toLowerCase()
        );
        return { rows: match ? [{ '?column?': 1 }] : [], rowCount: match ? 1 : 0 };
      }

      // Insert user on register
      if (normalized.startsWith('INSERT INTO nguoi_dung')) {
        const [ten_dang_nhap, mat_khau, email, so_dien_thoai, dia_chi, vai_tro] = params;
        const created = {
          ma_nguoi_dung: nextUserId++,
          ten_dang_nhap,
          mat_khau,
          email,
          so_dien_thoai,
          dia_chi,
          vai_tro,
          diem_tich_luy: 0,
          ngay_tao: new Date().toISOString(),
        };
        usersStore.push(created);
        return { rows: [{ ...created }], rowCount: 1 };
      }

      // Select user by ID (auth middleware & profile)
      if (
        normalized.startsWith('SELECT ma_nguoi_dung, ten_dang_nhap, email') &&
        normalized.includes('WHERE ma_nguoi_dung = $1')
      ) {
        const match = usersStore.find((u) => u.ma_nguoi_dung === Number(params[0]));
        return { rows: match ? [{ ...match }] : [], rowCount: match ? 1 : 0 };
      }

      if (normalized.startsWith('SELECT * FROM nguoi_dung WHERE ma_nguoi_dung = $1')) {
        const match = usersStore.find((u) => u.ma_nguoi_dung === Number(params[0]));
        return { rows: match ? [{ ...match }] : [], rowCount: match ? 1 : 0 };
      }

      // Update profile
      if (normalized.startsWith('UPDATE nguoi_dung SET email = $2')) {
        const [id, email, so_dien_thoai, dia_chi, mat_khau] = params;
        const idx = usersStore.findIndex((u) => u.ma_nguoi_dung === Number(id));
        if (idx === -1) return { rows: [], rowCount: 0 };
        usersStore[idx] = {
          ...usersStore[idx],
          email,
          so_dien_thoai,
          dia_chi,
          mat_khau,
        };
        return { rows: [{ ...usersStore[idx] }], rowCount: 1 };
      }

      // List all users (GET /api/users)
      if (
        normalized.startsWith('SELECT ma_nguoi_dung, ten_dang_nhap, email') &&
        normalized.includes('ORDER BY ma_nguoi_dung ASC')
      ) {
        return { rows: usersStore.map((u) => ({ ...u })), rowCount: usersStore.length };
      }

      throw new Error(`Unexpected SQL in test mock: ${normalized}`);
    });

    const app = express();
    app.use(express.json());
    app.use('/api/auth', authRoutes);
    app.use('/api/users', usersRoutes);
    app.use((err, _req, res, _next) => {
      res.status(err.status || 500).json({ message: err.message });
    });

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  beforeEach(() => {
    usersStore = [];
    nextUserId = 1;
  });

  after(async () => {
    queryMock?.mock.restore();
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  });

  it('từ chối đăng ký tên dành riêng như superadmin, admin, root, staff', async () => {
    const reservedCases = ['superadmin', 'admin', 'Admin01', 'root', 'rootuser', 'staff', 'cafestaff', 'nhanvien1'];

    for (const username of reservedCases) {
      assert.equal(isReservedUsername(username), true, `Expected ${username} to be reserved`);
      const res = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenDangNhap: username,
          matKhau: 'MatKhau123',
        }),
      });

      const data = await res.json();
      assert.equal(res.status, 400, `Username ${username} should return 400`);
      assert.equal(data.message, 'Tên đăng nhập không hợp lệ');
    }

    assert.equal(usersStore.length, 0);
  });

  it('từ chối đăng ký khi mật khẩu ngắn hơn 8 ký tự', async () => {
    const res = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenDangNhap: 'nguyenvana',
        matKhau: '1234567',
      }),
    });

    const data = await res.json();
    assert.equal(res.status, 400);
    assert.match(data.message, /8 ký tự/);
    assert.equal(usersStore.length, 0);
  });

  it('đăng ký nguyenvana thành công với vaiTro === Customer và gọi GET /api/users trả về 403', async () => {
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenDangNhap: 'nguyenvana',
        matKhau: 'MatKhau123',
        vaiTro: 'Admin', // thử giả mạo vai trò trong body
      }),
    });

    const regData = await regRes.json();
    assert.equal(regRes.status, 201);
    assert.equal(regData.user.tenDangNhap, 'nguyenvana');
    assert.equal(regData.user.vaiTro, 'Customer');
    assert.ok(regData.token);
    assert.equal(usersStore[0].vai_tro, 'Customer');

    // Gọi GET /api/users bằng token của nguyenvana -> phải trả 403
    const usersRes = await fetch(`${baseUrl}/api/users`, {
      headers: { Authorization: `Bearer ${regData.token}` },
    });
    assert.equal(usersRes.status, 403);

    // Xác nhận Admin hợp lệ (từ seed) vẫn gọi được GET /api/users -> 200
    const adminUser = {
      ma_nguoi_dung: nextUserId++,
      ten_dang_nhap: 'admin',
      mat_khau: await bcrypt.hash('StrongAdmin123', 10),
      email: 'admin@auracafe.vn',
      so_dien_thoai: '0901000001',
      dia_chi: '123 Nguyễn Huệ',
      vai_tro: 'Admin',
      diem_tich_luy: 18000,
      ngay_tao: new Date().toISOString(),
    };
    usersStore.push(adminUser);

    const adminUsersRes = await fetch(`${baseUrl}/api/users`, {
      headers: { Authorization: `Bearer ${signToken(adminUser)}` },
    });
    assert.equal(adminUsersRes.status, 200);
    const allUsers = await adminUsersRes.json();
    assert.equal(allUsers.length, 2);
  });

  it('yêu cầu mật khẩu mới tối thiểu 8 ký tự khi đổi mật khẩu ở PUT /api/auth/profile', async () => {
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tenDangNhap: 'nguyenvana',
        matKhau: 'MatKhau123',
      }),
    });
    const { token } = await regRes.json();

    // Đổi sang mật khẩu 7 ký tự -> bị từ chối
    const shortRes = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        oldPassword: 'MatKhau123',
        newPassword: '1234567',
      }),
    });
    const shortData = await shortRes.json();
    assert.equal(shortRes.status, 400);
    assert.match(shortData.message, /8 ký tự/);

    // Thiếu mật khẩu cũ -> bị từ chối
    const missingOldRes = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        newPassword: 'MatKhauMoi123',
      }),
    });
    assert.equal(missingOldRes.status, 400);

    // Đổi sang mật khẩu >= 8 ký tự -> thành công
    const okRes = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        oldPassword: 'MatKhau123',
        newPassword: 'MatKhauMoi123',
      }),
    });
    assert.equal(okRes.status, 200);
    assert.equal(await bcrypt.compare('MatKhauMoi123', usersStore[0].mat_khau), true);
  });

  it('resolveSeedAdminPassword lấy từ SEED_ADMIN_PASSWORD và chỉ fallback admin123 khi NODE_ENV !== production', () => {
    assert.equal(
      resolveSeedAdminPassword({ NODE_ENV: 'development', SEED_ADMIN_PASSWORD: '' }),
      'admin123'
    );
    assert.equal(resolveSeedAdminPassword({}), 'admin123');
    assert.equal(
      resolveSeedAdminPassword({
        NODE_ENV: 'production',
        SEED_ADMIN_PASSWORD: 'ProdAdminPassword#2026',
      }),
      'ProdAdminPassword#2026'
    );
    assert.equal(
      resolveSeedAdminPassword({
        NODE_ENV: 'development',
        SEED_ADMIN_PASSWORD: 'DevCustomPass123',
      }),
      'DevCustomPass123'
    );

    assert.throws(
      () => resolveSeedAdminPassword({ NODE_ENV: 'production' }),
      /SEED_ADMIN_PASSWORD/
    );
    assert.throws(
      () => resolveSeedAdminPassword({ NODE_ENV: 'production', SEED_ADMIN_PASSWORD: '   ' }),
      /SEED_ADMIN_PASSWORD/
    );
    assert.throws(
      () => resolveSeedAdminPassword({ NODE_ENV: 'production', SEED_ADMIN_PASSWORD: 'short' }),
      /8 ký tự/
    );
  });
});
