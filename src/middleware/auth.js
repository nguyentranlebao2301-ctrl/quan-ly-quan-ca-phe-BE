import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { query } from '../db/pool.js';

const JWT_ALGORITHM = 'HS256';

export function signToken(user) {
  return jwt.sign(
    {
      userId: user.ma_nguoi_dung,
      username: user.ten_dang_nhap,
      role: user.vai_tro || 'Customer',
    },
    env.JWT_SECRET,
    { expiresIn: '7d', algorithm: JWT_ALGORITHM }
  );
}

export async function verifyToken(token) {
  if (!token || typeof token !== 'string') {
    return null;
  }

  try {
    const decoded = jwt.verify(token, env.JWT_SECRET, {
      algorithms: [JWT_ALGORITHM],
    });
    if (!decoded || typeof decoded !== 'object' || !decoded.userId) {
      return null;
    }

    const { rows } = await query(
      `SELECT ma_nguoi_dung, ten_dang_nhap, email, so_dien_thoai, dia_chi, vai_tro, diem_tich_luy
       FROM nguoi_dung WHERE ma_nguoi_dung = $1`,
      [decoded.userId]
    );
    if (rows[0] && rows[0].vai_tro !== 'Blocked') {
      return rows[0];
    }
    return null;
  } catch {
    return null;
  }
}

export async function optionalAuth(req, _res, next) {
  const rawGuestId = req.headers['x-guest-session'];
  req.guestSessionId =
    typeof rawGuestId === 'string' && rawGuestId.trim() ? rawGuestId.trim() : null;

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    req.user = null;
    return next();
  }

  const token = authHeader.slice(7).trim();
  req.user = await verifyToken(token);
  return next();
}

export async function requireAuth(req, res, next) {
  await optionalAuth(req, res, () => {
    if (!req.user) {
      return res.status(401).json({ message: 'Vui lòng đăng nhập để tiếp tục!' });
    }
    return next();
  });
}

export function requireRole(...roles) {
  return async (req, res, next) => {
    await requireAuth(req, res, () => {
      if (!roles.includes(req.user.vai_tro)) {
        return res.status(403).json({ message: 'Bạn không có quyền thực hiện thao tác này!' });
      }
      return next();
    });
  };
}

