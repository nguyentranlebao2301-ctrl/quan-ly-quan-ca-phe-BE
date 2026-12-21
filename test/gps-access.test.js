import { describe, it, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';

process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/aura_cafe_test';
process.env.JWT_SECRET = '9f4c2a8b71d6e5034a91bc72e8f10d34a5c7e9b21048f6a3c9e1d2b4f7a809c1';

const { pool } = await import('../src/db/pool.js');
const { signToken } = await import('../src/middleware/auth.js');
const { canAccessOrder, isStaffUser, parsePositiveInt } = await import('../src/utils/orderAccess.js');
const { default: gpsRoutes } = await import('../src/routes/gps.routes.js');
const { default: ordersRoutes } = await import('../src/routes/orders.routes.js');

describe('Mục 4: Phân quyền GPS routes & dùng chung canAccessOrder', () => {
  let server;
  let baseUrl;
  let queryMock;

  const users = [
    {
      ma_nguoi_dung: 1,
      ten_dang_nhap: 'admin',
      email: 'admin@auracafe.vn',
      so_dien_thoai: '0901000001',
      dia_chi: 'Q1',
      vai_tro: 'Admin',
      diem_tich_luy: 18000,
    },
    {
      ma_nguoi_dung: 2,
      ten_dang_nhap: 'nhanvien',
      email: 'staff@auracafe.vn',
      so_dien_thoai: '0901000002',
      dia_chi: 'Q1',
      vai_tro: 'Employee',
      diem_tich_luy: 2500,
    },
    {
      ma_nguoi_dung: 3,
      ten_dang_nhap: 'khach_a',
      email: 'a@auracafe.vn',
      so_dien_thoai: '0901000003',
      dia_chi: 'Q3',
      vai_tro: 'Customer',
      diem_tich_luy: 100,
    },
    {
      ma_nguoi_dung: 4,
      ten_dang_nhap: 'khach_b',
      email: 'b@auracafe.vn',
      so_dien_thoai: '0901000004',
      dia_chi: 'Q4',
      vai_tro: 'Customer',
      diem_tich_luy: 100,
    },
    {
      ma_nguoi_dung: 5,
      ten_dang_nhap: 'khach_chua_co_don',
      email: 'c@auracafe.vn',
      so_dien_thoai: '0901000005',
      dia_chi: 'Q5',
      vai_tro: 'Customer',
      diem_tich_luy: 0,
    },
  ];

  const orders = [
    {
      ma_hoa_don: 1,
      ma_ban: null,
      ma_nguoi_dung: null,
      guest_session_id: 'session-chu-don-1',
      loai_don_hang: 'Giao hàng',
      dia_chi_giao_hang: null, // kiểm tra trả về null, không dùng địa chỉ giả
      so_dien_thoai: '0909000111',
      tong_tien: 85000,
      trang_thai: 'Chưa thanh toán',
      trang_thai_don_hang: 'Đang giao',
      ngay_tao: '2026-12-20T08:00:00.000Z',
    },
    {
      ma_hoa_don: 2,
      ma_ban: null,
      ma_nguoi_dung: 3,
      guest_session_id: null,
      loai_don_hang: 'Giao hàng',
      dia_chi_giao_hang: '88 Pasteur, Q.1, TP.HCM',
      so_dien_thoai: '0901000003',
      tong_tien: 120000,
      trang_thai: 'Chưa thanh toán',
      trang_thai_don_hang: 'Mới đặt',
      ngay_tao: '2026-12-20T09:00:00.000Z',
    },
    {
      ma_hoa_don: 3,
      ma_ban: null,
      ma_nguoi_dung: 4,
      guest_session_id: null,
      loai_don_hang: 'Giao hàng',
      dia_chi_giao_hang: '200 Võ Văn Kiệt, Q.1',
      so_dien_thoai: '0901000004',
      tong_tien: 150000,
      trang_thai: 'Chưa thanh toán',
      trang_thai_don_hang: 'Đang giao',
      ngay_tao: '2026-12-20T10:00:00.000Z', // mới nhất toàn hệ thống
    },
    {
      ma_hoa_don: 4,
      ma_ban: 2,
      ma_nguoi_dung: 3,
      guest_session_id: null,
      loai_don_hang: 'Tại quán',
      dia_chi_giao_hang: null,
      so_dien_thoai: null,
      tong_tien: 55000,
      trang_thai: 'Chưa thanh toán',
      trang_thai_don_hang: 'Tại quán',
      ngay_tao: '2026-12-20T11:00:00.000Z',
    },
  ];

  before(async () => {
    queryMock = mock.method(pool, 'query', async (sql, params = []) => {
      const normalized = sql.replace(/\s+/g, ' ').trim();

      // Auth lookup
      if (normalized.includes('FROM nguoi_dung WHERE ma_nguoi_dung = $1')) {
        const match = users.find((u) => u.ma_nguoi_dung === Number(params[0]));
        return { rows: match ? [{ ...match }] : [], rowCount: match ? 1 : 0 };
      }

      // GET /api/gps/shipper-orders
      if (normalized.includes("WHERE hd.loai_don_hang = 'Giao hàng' AND hd.trang_thai_don_hang IN")) {
        const rows = orders
          .filter(
            (o) =>
              o.loai_don_hang === 'Giao hàng' &&
              ['Đang giao', 'Mới đặt'].includes(o.trang_thai_don_hang)
          )
          .sort((a, b) => new Date(b.ngay_tao) - new Date(a.ngay_tao))
          .map((o) => ({
            ...o,
            ten_dang_nhap: users.find((u) => u.ma_nguoi_dung === o.ma_nguoi_dung)?.ten_dang_nhap || null,
          }));
        return { rows, rowCount: rows.length };
      }

      // GET /api/gps/tracking/latest (customer / guest scoped)
      if (
        normalized.includes("FROM hoa_don WHERE loai_don_hang = 'Giao hàng' AND (") &&
        normalized.includes('LIMIT 1')
      ) {
        const [userId, guestSessionId] = params;
        const rows = orders
          .filter(
            (o) =>
              o.loai_don_hang === 'Giao hàng' &&
              ((userId != null && o.ma_nguoi_dung === Number(userId)) ||
                (guestSessionId != null && o.guest_session_id === String(guestSessionId)))
          )
          .sort((a, b) => new Date(b.ngay_tao) - new Date(a.ngay_tao))
          .slice(0, 1);
        return { rows, rowCount: rows.length };
      }

      // GET /api/gps/tracking/latest (staff system-wide)
      if (normalized.includes("FROM hoa_don WHERE loai_don_hang = 'Giao hàng' ORDER BY")) {
        const rows = orders
          .filter((o) => o.loai_don_hang === 'Giao hàng')
          .sort((a, b) => new Date(b.ngay_tao) - new Date(a.ngay_tao))
          .slice(0, 1);
        return { rows, rowCount: rows.length };
      }

      // Single order lookup for tracking/:id
      if (normalized === 'SELECT * FROM hoa_don WHERE ma_hoa_don = $1') {
        const match = orders.find((o) => o.ma_hoa_don === Number(params[0]));
        return { rows: match ? [{ ...match }] : [], rowCount: match ? 1 : 0 };
      }

      // Single order lookup for orders/:id
      if (normalized.includes('FROM hoa_don hd LEFT JOIN ban b') && normalized.includes('WHERE hd.ma_hoa_don = $1')) {
        const match = orders.find((o) => o.ma_hoa_don === Number(params[0]));
        if (!match) return { rows: [], rowCount: 0 };
        return {
          rows: [
            {
              ...match,
              ten_ban: match.ma_ban ? `Bàn 0${match.ma_ban}` : null,
              ten_dang_nhap:
                users.find((u) => u.ma_nguoi_dung === match.ma_nguoi_dung)?.ten_dang_nhap || null,
            },
          ],
          rowCount: 1,
        };
      }

      // Items lookup
      if (normalized.includes('FROM chi_tiet_hoa_don ct JOIN mon m')) {
        return {
          rows: [
            {
              ma_chi_tiet: 1,
              ma_mon: 1,
              ten_mon: 'Cà Phê Sữa Đá',
              hinh_anh: '',
              so_luong: 2,
              don_gia: 35000,
              size: 'M',
              topping: '',
              duong: '70%',
              da: '100%',
              trang_thai_mon: 0,
              ghi_chu: 'Size: M',
            },
          ],
          rowCount: 1,
        };
      }

      throw new Error(`Unexpected SQL in gps test mock: ${normalized}`);
    });

    const app = express();
    app.use(express.json());
    app.use('/api/gps', gpsRoutes);
    app.use('/api/orders', ordersRoutes);
    app.use((err, _req, res, _next) => {
      res.status(err.status || 500).json({ message: err.message });
    });

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  after(async () => {
    queryMock?.mock.restore();
    await new Promise((resolve) => server.close(resolve));
    await pool.end();
  });

  it('unit test cho orderAccess.js (canAccessOrder, isStaffUser, parsePositiveInt)', () => {
    assert.equal(parsePositiveInt('1'), 1);
    assert.equal(parsePositiveInt(42), 42);
    assert.equal(parsePositiveInt('0'), null);
    assert.equal(parsePositiveInt('-3'), null);
    assert.equal(parsePositiveInt('1.5'), null);
    assert.equal(parsePositiveInt('abc'), null);

    assert.equal(isStaffUser(users[0]), true);
    assert.equal(isStaffUser(users[1]), true);
    assert.equal(isStaffUser(users[2]), false);

    assert.equal(canAccessOrder({ user: users[1] }, orders[0]), true);
    assert.equal(canAccessOrder({ guestSessionId: 'session-chu-don-1' }, orders[0]), true);
    assert.equal(canAccessOrder({ guestSessionId: 'khach-khac' }, orders[0]), false);
    assert.equal(canAccessOrder({ user: users[2] }, orders[1]), true);
    assert.equal(canAccessOrder({ user: users[3] }, orders[1]), false);
  });

  it('GET /api/gps/shipper-orders: không token -> 401, Customer -> 403, Employee/Admin -> 200', async () => {
    const anonRes = await fetch(`${baseUrl}/api/gps/shipper-orders`);
    assert.equal(anonRes.status, 401);

    const customerRes = await fetch(`${baseUrl}/api/gps/shipper-orders`, {
      headers: { Authorization: `Bearer ${signToken(users[2])}` },
    });
    assert.equal(customerRes.status, 403);

    const empRes = await fetch(`${baseUrl}/api/gps/shipper-orders`, {
      headers: { Authorization: `Bearer ${signToken(users[1])}` },
    });
    assert.equal(empRes.status, 200);
    const empData = await empRes.json();
    assert.equal(empData.length, 3);
    assert.equal(empData.find((o) => o.maHoaDon === 1).diaChiGiaoHang, null);

    const adminRes = await fetch(`${baseUrl}/api/gps/shipper-orders`, {
      headers: { Authorization: `Bearer ${signToken(users[0])}` },
    });
    assert.equal(adminRes.status, 200);
  });

  it('GET /api/gps/tracking/:id kiểm tra số nguyên dương, loại Giao hàng, quyền truy cập trả 404 và bỏ địa chỉ giả', async () => {
    // ID không hợp lệ -> 400
    assert.equal((await fetch(`${baseUrl}/api/gps/tracking/0`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/gps/tracking/-2`)).status, 400);
    assert.equal((await fetch(`${baseUrl}/api/gps/tracking/abc`)).status, 400);

    // Khách khác dò đơn #1 -> 404 (không trả 403)
    const wrongGuestRes = await fetch(`${baseUrl}/api/gps/tracking/1`, {
      headers: { 'x-guest-session': 'khach-khac' },
    });
    assert.equal(wrongGuestRes.status, 404);

    // Khách B dò đơn #2 của Khách A -> 404
    const wrongCustomerRes = await fetch(`${baseUrl}/api/gps/tracking/2`, {
      headers: { Authorization: `Bearer ${signToken(users[3])}` },
    });
    assert.equal(wrongCustomerRes.status, 404);

    // Đơn #4 là 'Tại quán' -> ngay cả chủ đơn hoặc Admin cũng nhận 404
    const dineInOwnerRes = await fetch(`${baseUrl}/api/gps/tracking/4`, {
      headers: { Authorization: `Bearer ${signToken(users[2])}` },
    });
    assert.equal(dineInOwnerRes.status, 404);
    const dineInAdminRes = await fetch(`${baseUrl}/api/gps/tracking/4`, {
      headers: { Authorization: `Bearer ${signToken(users[0])}` },
    });
    assert.equal(dineInAdminRes.status, 404);

    // Đúng session chủ đơn #1 -> 200 và diaChiGiaoHang là null (không có địa chỉ giả)
    const ownerGuestRes = await fetch(`${baseUrl}/api/gps/tracking/1`, {
      headers: { 'x-guest-session': 'session-chu-don-1' },
    });
    assert.equal(ownerGuestRes.status, 200);
    const ownerGuestData = await ownerGuestRes.json();
    assert.equal(ownerGuestData.maHoaDon, 1);
    assert.equal(ownerGuestData.diaChiGiaoHang, null);

    // Đúng chủ đơn #2 -> 200
    const ownerCustomerRes = await fetch(`${baseUrl}/api/gps/tracking/2`, {
      headers: { Authorization: `Bearer ${signToken(users[2])}` },
    });
    assert.equal(ownerCustomerRes.status, 200);
    assert.equal((await ownerCustomerRes.json()).diaChiGiaoHang, '88 Pasteur, Q.1, TP.HCM');

    // Employee xem được đơn #1 -> 200
    const staffRes = await fetch(`${baseUrl}/api/gps/tracking/1`, {
      headers: { Authorization: `Bearer ${signToken(users[1])}` },
    });
    assert.equal(staffRes.status, 200);
  });

  it('GET /api/gps/tracking/latest chỉ trả đơn mới nhất của chính khách, hoặc toàn hệ thống cho nhân viên', async () => {
    // Không đăng nhập & không guest session -> 404 với thông báo thân thiện
    const anonRes = await fetch(`${baseUrl}/api/gps/tracking/latest`);
    assert.equal(anonRes.status, 404);
    assert.equal((await anonRes.json()).message, 'Bạn chưa có đơn giao hàng nào để theo dõi');

    // Khách chưa có đơn giao hàng -> 404 với thông báo thân thiện
    const noOrderRes = await fetch(`${baseUrl}/api/gps/tracking/latest`, {
      headers: { Authorization: `Bearer ${signToken(users[4])}` },
    });
    assert.equal(noOrderRes.status, 404);
    assert.equal((await noOrderRes.json()).message, 'Bạn chưa có đơn giao hàng nào để theo dõi');

    // Khách A chỉ thấy đơn #2 của chính mình (không thấy đơn #3 mới hơn của Khách B)
    const custARes = await fetch(`${baseUrl}/api/gps/tracking/latest`, {
      headers: { Authorization: `Bearer ${signToken(users[2])}` },
    });
    assert.equal(custARes.status, 200);
    assert.equal((await custARes.json()).maHoaDon, 2);

    // Khách vãng lai chỉ thấy đơn #1 của mình
    const guestRes = await fetch(`${baseUrl}/api/gps/tracking/latest`, {
      headers: { 'x-guest-session': 'session-chu-don-1' },
    });
    assert.equal(guestRes.status, 200);
    assert.equal((await guestRes.json()).maHoaDon, 1);

    // Nhân viên thấy đơn #3 mới nhất toàn hệ thống
    const staffRes = await fetch(`${baseUrl}/api/gps/tracking/latest`, {
      headers: { Authorization: `Bearer ${signToken(users[1])}` },
    });
    assert.equal(staffRes.status, 200);
    assert.equal((await staffRes.json()).maHoaDon, 3);
  });

  it('GET /api/orders/:id dùng canAccessOrder giữ nguyên hành vi (chủ đơn/nhân viên 200, người khác 403)', async () => {
    const otherCustomerRes = await fetch(`${baseUrl}/api/orders/2`, {
      headers: { Authorization: `Bearer ${signToken(users[3])}` },
    });
    assert.equal(otherCustomerRes.status, 403);

    const ownerRes = await fetch(`${baseUrl}/api/orders/2`, {
      headers: { Authorization: `Bearer ${signToken(users[2])}` },
    });
    assert.equal(ownerRes.status, 200);

    const staffRes = await fetch(`${baseUrl}/api/orders/2`, {
      headers: { Authorization: `Bearer ${signToken(users[1])}` },
    });
    assert.equal(staffRes.status, 200);
  });
});
