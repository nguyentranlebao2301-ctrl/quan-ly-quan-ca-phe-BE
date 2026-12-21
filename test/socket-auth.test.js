import { describe, it, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { Server as SocketIOServer } from 'socket.io';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

// Dùng socket.io-client đã cài sẵn (ưu tiên local BE, fallback sang workspace FE)
let ioClient;
try {
  ({ io: ioClient } = require('socket.io-client'));
} catch {
  const feClientPath = path.resolve(
    __dirname,
    '../../quan-ly-quan-ca-phe-FE/node_modules/socket.io-client'
  );
  ({ io: ioClient } = require(feClientPath));
}

process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/aura_cafe_test';
process.env.JWT_SECRET = '9f4c2a8b71d6e5034a91bc72e8f10d34a5c7e9b21048f6a3c9e1d2b4f7a809c1';

const { pool } = await import('../src/db/pool.js');
const { signToken } = await import('../src/middleware/auth.js');
const { registerOrderSockets } = await import('../src/sockets/orderSocket.js');

function connectClient(url, auth = {}) {
  return new Promise((resolve, reject) => {
    const client = ioClient(url, {
      transports: ['websocket'],
      auth,
      reconnection: false,
    });
    const timer = setTimeout(() => {
      client.close();
      reject(new Error('Socket connect timeout'));
    }, 5000);
    client.once('connect', () => {
      clearTimeout(timer);
      resolve(client);
    });
    client.once('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function emitWithAck(client, event, ...args) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Ack timeout for ${event}`)), 5000);
    client.emit(event, ...args, (ack) => {
      clearTimeout(timer);
      resolve(ack);
    });
  });
}

function waitForEvent(client, event, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      client.off(event, handler);
      reject(new Error(`Timeout waiting for event ${event}`));
    }, timeoutMs);
    const handler = (data) => {
      clearTimeout(timer);
      resolve(data);
    };
    client.once(event, handler);
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('Mục 3: Xác thực & phân quyền Socket.IO', () => {
  let httpServer;
  let ioServer;
  let socketState;
  let baseUrl;
  let queryMock;
  const openClients = [];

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
  ];

  const orders = [
    { ma_hoa_don: 10, ma_nguoi_dung: 3, guest_session_id: null, loai_don_hang: 'Giao hàng' },
    { ma_hoa_don: 11, ma_nguoi_dung: 4, guest_session_id: null, loai_don_hang: 'Giao hàng' },
    { ma_hoa_don: 12, ma_nguoi_dung: null, guest_session_id: 'guest-abc', loai_don_hang: 'Giao hàng' },
    { ma_hoa_don: 13, ma_nguoi_dung: 3, guest_session_id: null, loai_don_hang: 'Tại quán' },
  ];

  const allowedOrigins = ['http://localhost:5173', 'http://127.0.0.1:5173'];

  before(async () => {
    queryMock = mock.method(pool, 'query', async (sql, params = []) => {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      if (normalized.includes('FROM nguoi_dung WHERE ma_nguoi_dung = $1')) {
        const match = users.find((u) => u.ma_nguoi_dung === Number(params[0]));
        return { rows: match ? [{ ...match }] : [], rowCount: match ? 1 : 0 };
      }
      if (normalized.includes('FROM hoa_don WHERE ma_hoa_don = $1')) {
        const match = orders.find((o) => o.ma_hoa_don === Number(params[0]));
        return { rows: match ? [{ ...match }] : [], rowCount: match ? 1 : 0 };
      }
      throw new Error(`Unexpected SQL in socket test mock: ${normalized}`);
    });

    httpServer = http.createServer();
    ioServer = new SocketIOServer(httpServer, {
      cors: {
        origin: allowedOrigins,
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
        credentials: true,
      },
    });
    socketState = registerOrderSockets(ioServer, { rateLimitMs: 1000 });

    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const { port } = httpServer.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  beforeEach(() => {
    socketState.activeLocations.clear();
  });

  after(async () => {
    for (const c of openClients) {
      if (c.connected) c.disconnect();
      c.close();
    }
    queryMock?.mock.restore();
    await new Promise((resolve) => ioServer.close(resolve));
    await pool.end();
  });

  async function spawnClient(auth = {}) {
    const client = await connectClient(baseUrl, auth);
    openClients.push(client);
    return client;
  }

  it('1) Không token hoặc không phải Admin mà join_admin thì bị từ chối và không nhận gps:location', async () => {
    const guest = await spawnClient({});
    const employee = await spawnClient({ token: signToken(users[1]) });
    const admin = await spawnClient({ token: signToken(users[0]) });

    const guestAck = await emitWithAck(guest, 'join_admin');
    assert.equal(guestAck.ok, false);

    const empAck = await emitWithAck(employee, 'join_admin');
    assert.equal(empAck.ok, false);

    const adminAck = await emitWithAck(admin, 'join_admin');
    assert.equal(adminAck.ok, true);

    let guestReceived = false;
    guest.on('gps:location', () => {
      guestReceived = true;
    });

    const adminLocPromise = waitForEvent(admin, 'gps:location');
    const updateAck = await emitWithAck(employee, 'update_shipper_location', {
      orderId: 10,
      lat: 10.7769,
      lng: 106.7009,
    });
    assert.equal(updateAck.ok, true);

    const received = await adminLocPromise;
    assert.equal(received.orderId, '10');
    await sleep(120);
    assert.equal(guestReceived, false);

    guest.disconnect();
    employee.disconnect();
    admin.disconnect();
  });

  it('2) Khách gửi update_shipper_location / stop_shipper_location thì bị từ chối và bỏ qua', async () => {
    const admin = await spawnClient({ token: signToken(users[0]) });
    const customerA = await spawnClient({ token: signToken(users[2]) });
    const guest = await spawnClient({ guestSessionId: 'guest-abc' });

    await emitWithAck(admin, 'join_admin');
    let adminReceived = false;
    admin.on('gps:location', () => {
      adminReceived = true;
    });

    const custUpdateAck = await emitWithAck(customerA, 'update_shipper_location', {
      orderId: 10,
      lat: 10.77,
      lng: 106.7,
      shipperName: 'Fake Shipper',
    });
    assert.equal(custUpdateAck.ok, false);

    const guestUpdateAck = await emitWithAck(guest, 'update_shipper_location', {
      orderId: 12,
      lat: 10.77,
      lng: 106.7,
    });
    assert.equal(guestUpdateAck.ok, false);

    const custStopAck = await emitWithAck(customerA, 'stop_shipper_location', { orderId: 10 });
    assert.equal(custStopAck.ok, false);

    await sleep(120);
    assert.equal(adminReceived, false);
    assert.equal(socketState.activeLocations.size, 0);

    admin.disconnect();
    customerA.disconnect();
    guest.disconnect();
  });

  it('3) Khách A join_order đơn của B bị từ chối, còn chủ đơn (user hoặc guestSessionId) được phép', async () => {
    const customerA = await spawnClient({ token: signToken(users[2]) });
    const guestOwner = await spawnClient({ guestSessionId: 'guest-abc' });
    const guestOther = await spawnClient({ guestSessionId: 'guest-other' });
    const employee = await spawnClient({ token: signToken(users[1]) });

    // Khách A thử vào đơn 11 (của Khách B) -> bị từ chối
    const denyAck = await emitWithAck(customerA, 'join_order', '11');
    assert.equal(denyAck.ok, false);

    // Khách vãng lai khác thử vào đơn 12 -> bị từ chối
    const guestDenyAck = await emitWithAck(guestOther, 'join_order', '12');
    assert.equal(guestDenyAck.ok, false);

    // Khách A vào đúng đơn 10 của mình -> ok
    const allowCustomerAck = await emitWithAck(customerA, 'join_order', '10');
    assert.equal(allowCustomerAck.ok, true);

    // Khách vãng lai chủ đơn 12 -> ok
    const allowGuestAck = await emitWithAck(guestOwner, 'join_order', '12');
    assert.equal(allowGuestAck.ok, true);

    let customerAReceivedOrder11 = false;
    customerA.on('gps:location', (p) => {
      if (p.orderId === '11') customerAReceivedOrder11 = true;
    });

    // Nhân viên phát vị trí đơn 11 -> Khách A không được nhận
    const emp11Ack = await emitWithAck(employee, 'update_shipper_location', {
      orderId: 11,
      lat: 10.78,
      lng: 106.71,
    });
    assert.equal(emp11Ack.ok, true);
    await sleep(120);
    assert.equal(customerAReceivedOrder11, false);

    // Nhân viên thứ 2 phát vị trí đơn 12 -> guestOwner nhận được
    const employee2 = await spawnClient({ token: signToken(users[1]) });
    const guestLocPromise = waitForEvent(guestOwner, 'gps:location');
    const emp12Ack = await emitWithAck(employee2, 'update_shipper_location', {
      orderId: 12,
      lat: 10.775,
      lng: 106.705,
    });
    assert.equal(emp12Ack.ok, true);
    const guestLoc = await guestLocPromise;
    assert.equal(guestLoc.orderId, '12');

    customerA.disconnect();
    guestOwner.disconnect();
    guestOther.disconnect();
    employee.disconnect();
    employee2.disconnect();
  });

  it('4) Token nhân viên chạy bình thường, lấy shipperName từ user, validate input, rate limit 1s và dọn activeLocations khi disconnect', async () => {
    const customerA = await spawnClient({ token: signToken(users[2]) });
    const admin = await spawnClient({ token: signToken(users[0]) });
    const employee = await spawnClient({ token: signToken(users[1]) });

    await emitWithAck(customerA, 'join_order', '10');
    await emitWithAck(admin, 'join_admin');

    // Kiểm tra validate tọa độ & loại đơn
    assert.equal(
      (await emitWithAck(employee, 'update_shipper_location', { orderId: -1, lat: 10, lng: 106 })).ok,
      false
    );
    assert.equal(
      (await emitWithAck(employee, 'update_shipper_location', { orderId: 10, lat: 95, lng: 106 })).ok,
      false
    );
    assert.equal(
      (await emitWithAck(employee, 'update_shipper_location', { orderId: 10, lat: 10, lng: 200 })).ok,
      false
    );
    // Đơn 13 là Tại quán (không phải Giao hàng)
    assert.equal(
      (await emitWithAck(employee, 'update_shipper_location', { orderId: 13, lat: 10.77, lng: 106.7 })).ok,
      false
    );

    // Chờ qua rate limit sau lần gọi hợp lệ đầu (đơn 13 đã cập nhật lastGpsUpdateAt)
    await sleep(1050);

    // Gửi tọa độ hợp lệ kèm shipperName giả mạo -> server phải ghi đè bằng 'nhanvien'
    const custLocPromise = waitForEvent(customerA, 'gps:location');
    const adminLocPromise = waitForEvent(admin, 'gps:location');
    const okAck = await emitWithAck(employee, 'update_shipper_location', {
      orderId: 10,
      lat: 10.7769,
      lng: 106.7009,
      shipperName: 'TenGiaMao',
    });
    assert.equal(okAck.ok, true);

    const [custLoc, adminLoc] = await Promise.all([custLocPromise, adminLocPromise]);
    assert.equal(custLoc.shipperName, 'nhanvien');
    assert.equal(adminLoc.shipperName, 'nhanvien');
    assert.equal(custLoc.lat, 10.7769);
    assert.equal(custLoc.lng, 106.7009);
    assert.equal(socketState.activeLocations.has('10'), true);

    // Gửi tiếp ngay lập tức (< 1s) -> bị giới hạn tốc độ
    const rateLimitedAck = await emitWithAck(employee, 'update_shipper_location', {
      orderId: 10,
      lat: 10.777,
      lng: 106.701,
    });
    assert.equal(rateLimitedAck.ok, false);

    // Ngắt kết nối shipper -> tự động dọn activeLocations và phát gps:stopped
    const stoppedPromise = waitForEvent(admin, 'gps:stopped');
    employee.disconnect();
    const stoppedPayload = await stoppedPromise;
    assert.equal(stoppedPayload.orderId, '10');
    assert.equal(socketState.activeLocations.has('10'), false);

    customerA.disconnect();
    admin.disconnect();
  });

  it('5) CORS của Socket.IO chỉ cho phép allowedOrigins, không trả wildcard *', async () => {
    const allowedRes = await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling`, {
      headers: { Origin: 'http://localhost:5173' },
    });
    assert.equal(allowedRes.headers.get('access-control-allow-origin'), 'http://localhost:5173');

    const blockedRes = await fetch(`${baseUrl}/socket.io/?EIO=4&transport=polling`, {
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(blockedRes.headers.get('access-control-allow-origin'), null);
  });
});
