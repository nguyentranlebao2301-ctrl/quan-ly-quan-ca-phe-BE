import { query } from '../db/pool.js';
import { verifyToken } from '../middleware/auth.js';
import { canAccessOrder, isStaffUser, parsePositiveInt } from '../utils/orderAccess.js';

const DEFAULT_GPS_RATE_LIMIT_MS = 1000;

function replyAck(ack, payload) {
  if (typeof ack === 'function') {
    ack(payload);
  }
}

function parseCoordinates(lat, lng) {
  if (
    lat === null ||
    lat === undefined ||
    lat === '' ||
    lng === null ||
    lng === undefined ||
    lng === ''
  ) {
    return null;
  }
  const numLat = Number(lat);
  const numLng = Number(lng);
  if (!Number.isFinite(numLat) || !Number.isFinite(numLng)) return null;
  if (numLat < -90 || numLat > 90 || numLng < -180 || numLng > 180) return null;
  return { lat: numLat, lng: numLng };
}

export function registerOrderSockets(io, { rateLimitMs = DEFAULT_GPS_RATE_LIMIT_MS } = {}) {
  // In-memory store of latest shipper coordinates per orderId, keyed by string orderId
  // Value shape: { socketId: string, payload: { lat, lng, orderId, shipperName, updatedAt } }
  const activeLocations = new Map();

  // Socket.IO authentication middleware (guests remain allowed to connect)
  io.use(async (socket, next) => {
    try {
      const auth = socket.handshake.auth || {};
      const rawToken = typeof auth.token === 'string' ? auth.token.trim() : '';
      const token = rawToken.startsWith('Bearer ') ? rawToken.slice(7).trim() : rawToken;
      const guestSessionId =
        typeof auth.guestSessionId === 'string' && auth.guestSessionId.trim()
          ? auth.guestSessionId.trim()
          : null;

      socket.data.user = token ? await verifyToken(token) : null;
      socket.data.guestSessionId = guestSessionId;
      socket.data.lastGpsUpdateAt = 0;
      return next();
    } catch {
      socket.data.user = null;
      socket.data.guestSessionId = null;
      socket.data.lastGpsUpdateAt = 0;
      return next();
    }
  });

  io.on('connection', (socket) => {
    // Khách chủ đơn hoặc Admin/Employee vào phòng theo dõi đơn
    socket.on('join_order', async (orderId, ack) => {
      try {
        const parsedOrderId = parsePositiveInt(orderId);
        if (!parsedOrderId) {
          replyAck(ack, { ok: false, message: 'Mã đơn hàng không hợp lệ!' });
          return;
        }

        const { rows } = await query(
          `SELECT ma_hoa_don, ma_nguoi_dung, guest_session_id, loai_don_hang
           FROM hoa_don WHERE ma_hoa_don = $1`,
          [parsedOrderId]
        );
        const order = rows[0];
        if (!order) {
          replyAck(ack, { ok: false, message: 'Không tìm thấy đơn hàng!' });
          return;
        }

        if (!canAccessOrder(socket.data, order)) {
          replyAck(ack, { ok: false, message: 'Bạn không có quyền theo dõi đơn hàng này!' });
          return;
        }

        const orderKey = String(parsedOrderId);
        socket.join(`order_${orderKey}`);
        const latest = activeLocations.get(orderKey);
        if (latest) {
          socket.emit('gps:location', latest.payload);
        }
        replyAck(ack, { ok: true });
      } catch (err) {
        console.error('❌ Socket join_order error:', err);
        replyAck(ack, { ok: false, message: 'Không thể tham gia theo dõi đơn hàng!' });
      }
    });

    // Chỉ Admin mới được vào kênh giám sát toàn bộ shipper
    socket.on('join_admin', (...args) => {
      const ack = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : null;
      if (socket.data.user?.vai_tro !== 'Admin') {
        replyAck(ack, { ok: false, message: 'Chỉ Quản trị viên mới có quyền giám sát GPS!' });
        return;
      }

      socket.join('admin_group');
      for (const entry of activeLocations.values()) {
        socket.emit('gps:location', entry.payload);
      }
      replyAck(ack, { ok: true });
    });

    // Chỉ Admin / Employee được phát tọa độ shipper
    socket.on('update_shipper_location', async (data, ack) => {
      try {
        const user = socket.data.user;
        if (!isStaffUser(user)) {
          replyAck(ack, {
            ok: false,
            message: 'Chỉ nhân viên hoặc quản trị viên mới có thể cập nhật vị trí!',
          });
          return;
        }

        const now = Date.now();
        if (now - (socket.data.lastGpsUpdateAt || 0) < rateLimitMs) {
          replyAck(ack, {
            ok: false,
            message: 'Gửi tọa độ quá nhanh, vui lòng thử lại sau 1 giây!',
          });
          return;
        }

        const parsedOrderId = parsePositiveInt(data?.orderId);
        if (!parsedOrderId) {
          replyAck(ack, { ok: false, message: 'Mã đơn hàng không hợp lệ!' });
          return;
        }

        const coords = parseCoordinates(data?.lat, data?.lng);
        if (!coords) {
          replyAck(ack, { ok: false, message: 'Tọa độ GPS không hợp lệ!' });
          return;
        }

        socket.data.lastGpsUpdateAt = now;

        const { rows } = await query(
          `SELECT ma_hoa_don, loai_don_hang FROM hoa_don WHERE ma_hoa_don = $1`,
          [parsedOrderId]
        );
        const order = rows[0];
        if (!order || order.loai_don_hang !== 'Giao hàng') {
          replyAck(ack, { ok: false, message: 'Đơn hàng giao hàng không tồn tại!' });
          return;
        }

        const orderKey = String(parsedOrderId);
        const payload = {
          lat: coords.lat,
          lng: coords.lng,
          orderId: orderKey,
          shipperName: user.ten_dang_nhap || 'Shipper Aura',
          updatedAt: new Date().toISOString(),
        };

        activeLocations.set(orderKey, { socketId: socket.id, payload });
        io.to(`order_${orderKey}`).emit('gps:location', payload);
        io.to('admin_group').emit('gps:location', payload);
        replyAck(ack, { ok: true });
      } catch (err) {
        console.error('❌ Socket update_shipper_location error:', err);
        replyAck(ack, { ok: false, message: 'Không thể cập nhật vị trí shipper!' });
      }
    });

    // Chỉ Admin / Employee được dừng phát tọa độ shipper
    socket.on('stop_shipper_location', async (data, ack) => {
      try {
        const user = socket.data.user;
        if (!isStaffUser(user)) {
          replyAck(ack, {
            ok: false,
            message: 'Chỉ nhân viên hoặc quản trị viên mới có thể dừng phát vị trí!',
          });
          return;
        }

        const parsedOrderId = parsePositiveInt(data?.orderId);
        if (!parsedOrderId) {
          replyAck(ack, { ok: false, message: 'Mã đơn hàng không hợp lệ!' });
          return;
        }

        const { rows } = await query(
          `SELECT ma_hoa_don, loai_don_hang FROM hoa_don WHERE ma_hoa_don = $1`,
          [parsedOrderId]
        );
        const order = rows[0];
        if (!order || order.loai_don_hang !== 'Giao hàng') {
          replyAck(ack, { ok: false, message: 'Đơn hàng giao hàng không tồn tại!' });
          return;
        }

        const orderKey = String(parsedOrderId);
        activeLocations.delete(orderKey);
        io.to(`order_${orderKey}`).emit('gps:stopped', { orderId: orderKey });
        io.to('admin_group').emit('gps:stopped', { orderId: orderKey });
        replyAck(ack, { ok: true });
      } catch (err) {
        console.error('❌ Socket stop_shipper_location error:', err);
        replyAck(ack, { ok: false, message: 'Không thể dừng phát vị trí shipper!' });
      }
    });

    // Dọn các vị trí do socket này gửi khi shipper ngắt kết nối
    socket.on('disconnect', () => {
      for (const [orderKey, entry] of activeLocations.entries()) {
        if (entry.socketId === socket.id) {
          activeLocations.delete(orderKey);
          io.to(`order_${orderKey}`).emit('gps:stopped', { orderId: orderKey });
          io.to('admin_group').emit('gps:stopped', { orderId: orderKey });
        }
      }
    });
  });

  return { activeLocations };
}
