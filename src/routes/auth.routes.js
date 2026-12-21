import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { query, withTransaction } from '../db/pool.js';
import { optionalAuth, requireAuth, signToken } from '../middleware/auth.js';
import { serializeUser } from '../utils/rank.js';

const router = Router();

export const MIN_PASSWORD_LENGTH = 8;
export const RESERVED_USERNAME_KEYWORDS = [
  'admin',
  'root',
  'staff',
  'system',
  'moderator',
  'superuser',
  'nhanvien',
  'quantri',
  'manager',
  'support',
];

export function isReservedUsername(username = '') {
  const normalized = String(username).trim().toLowerCase();
  return RESERVED_USERNAME_KEYWORDS.some((keyword) => normalized.includes(keyword));
}

// POST /api/auth/register
router.post('/register', async (req, res, next) => {
  try {
    const { tenDangNhap, matKhau, email = '', soDienThoai = '', diaChi = '' } = req.body;
    if (
      typeof tenDangNhap !== 'string' ||
      typeof matKhau !== 'string' ||
      !tenDangNhap.trim() ||
      !matKhau.trim()
    ) {
      return res.status(400).json({ message: 'Tên đăng nhập và mật khẩu không được để trống!' });
    }

    const cleanUsername = tenDangNhap.trim();
    if (isReservedUsername(cleanUsername)) {
      return res.status(400).json({ message: 'Tên đăng nhập không hợp lệ' });
    }

    if (matKhau.length < MIN_PASSWORD_LENGTH) {
      return res
        .status(400)
        .json({ message: `Mật khẩu phải có ít nhất ${MIN_PASSWORD_LENGTH} ký tự!` });
    }

    const exists = await query('SELECT 1 FROM nguoi_dung WHERE LOWER(ten_dang_nhap) = LOWER($1)', [
      cleanUsername,
    ]);
    if (exists.rowCount > 0) {
      return res.status(409).json({ message: 'Tên đăng nhập này đã được sử dụng!' });
    }

    const hashed = await bcrypt.hash(matKhau, 10);
    const vaiTro = 'Customer';

    const { rows } = await query(
      `INSERT INTO nguoi_dung (ten_dang_nhap, mat_khau, email, so_dien_thoai, dia_chi, vai_tro, diem_tich_luy)
       VALUES ($1, $2, $3, $4, $5, $6, 0)
       RETURNING ma_nguoi_dung, ten_dang_nhap, email, so_dien_thoai, dia_chi, vai_tro, diem_tich_luy`,
      [
        cleanUsername,
        hashed,
        String(email).trim(),
        String(soDienThoai).trim(),
        String(diaChi).trim(),
        vaiTro,
      ]
    );

    const user = rows[0];
    const token = signToken(user);

    return res.status(201).json({
      message: 'Đăng ký tài khoản thành công!',
      token,
      user: serializeUser(user),
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/login
router.post('/login', optionalAuth, async (req, res, next) => {
  try {
    const { tenDangNhap, matKhau, guestSessionId } = req.body;
    if (!tenDangNhap?.trim() || !matKhau) {
      return res.status(400).json({ message: 'Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu!' });
    }

    const { rows } = await query(
      `SELECT * FROM nguoi_dung WHERE LOWER(ten_dang_nhap) = LOWER($1)`,
      [tenDangNhap.trim()]
    );
    const user = rows[0];
    if (!user) {
      return res.status(401).json({ message: 'Tên đăng nhập hoặc mật khẩu không chính xác!' });
    }
    if (user.vai_tro === 'Blocked') {
      return res.status(403).json({ message: 'Tài khoản của bạn hiện đang bị khóa!' });
    }

    let valid = false;
    try {
      valid = await bcrypt.compare(matKhau, user.mat_khau);
    } catch {
      valid = matKhau === user.mat_khau;
    }

    if (!valid) {
      return res.status(401).json({ message: 'Tên đăng nhập hoặc mật khẩu không chính xác!' });
    }

    // Đồng bộ đơn hàng & gộp giỏ hàng nháp khách vãng lai (nếu có)
    const activeGuestId = guestSessionId || req.guestSessionId;
    if (activeGuestId) {
      await withTransaction(async (client) => {
        const { rows: guestDrafts } = await client.query(
          `SELECT ma_hoa_don FROM hoa_don
           WHERE guest_session_id = $1 AND ma_nguoi_dung IS NULL
             AND ma_ban IS NULL AND trang_thai = 'Chưa thanh toán'
             AND (trang_thai_don_hang IS NULL OR trang_thai_don_hang = '')`,
          [activeGuestId]
        );
        const { rows: userDrafts } = await client.query(
          `SELECT ma_hoa_don FROM hoa_don
           WHERE ma_nguoi_dung = $1 AND ma_ban IS NULL AND trang_thai = 'Chưa thanh toán'
             AND (trang_thai_don_hang IS NULL OR trang_thai_don_hang = '')
           ORDER BY ngay_tao DESC LIMIT 1`,
          [user.ma_nguoi_dung]
        );

        if (guestDrafts[0] && userDrafts[0]) {
          // Merge guest draft items into existing user draft cart
          const targetId = userDrafts[0].ma_hoa_don;
          for (const gd of guestDrafts) {
            await client.query(
              `UPDATE chi_tiet_hoa_don SET ma_hoa_don = $1 WHERE ma_hoa_don = $2`,
              [targetId, gd.ma_hoa_don]
            );
            await client.query(`DELETE FROM hoa_don WHERE ma_hoa_don = $1`, [gd.ma_hoa_don]);
          }
        }

        await client.query(
          `UPDATE hoa_don
           SET ma_nguoi_dung = $1
           WHERE guest_session_id = $2 AND ma_nguoi_dung IS NULL`,
          [user.ma_nguoi_dung, activeGuestId]
        );
      });
    }

    const token = signToken(user);
    return res.json({
      message: 'Đăng nhập thành công!',
      token,
      user: serializeUser(user),
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/auth/me
router.get('/me', requireAuth, async (req, res) => {
  return res.json({ user: serializeUser(req.user) });
});

// PUT /api/auth/profile
router.put('/profile', requireAuth, async (req, res, next) => {
  try {
    const { email, soDienThoai, diaChi, oldPassword, newPassword } = req.body;
    const { rows } = await query('SELECT * FROM nguoi_dung WHERE ma_nguoi_dung = $1', [
      req.user.ma_nguoi_dung,
    ]);
    const user = rows[0];
    if (!user) return res.status(404).json({ message: 'Không tìm thấy người dùng!' });

    let nextPasswordHash = user.mat_khau;
    if (oldPassword || newPassword) {
      if (!oldPassword || !newPassword) {
        return res
          .status(400)
          .json({ message: 'Vui lòng nhập đầy đủ mật khẩu cũ và mật khẩu mới!' });
      }
      if (typeof newPassword !== 'string' || newPassword.length < MIN_PASSWORD_LENGTH) {
        return res
          .status(400)
          .json({ message: `Mật khẩu mới phải có ít nhất ${MIN_PASSWORD_LENGTH} ký tự!` });
      }
      const ok = await bcrypt.compare(oldPassword, user.mat_khau);
      if (!ok) {
        return res.status(400).json({ message: 'Mật khẩu cũ không chính xác!' });
      }
      nextPasswordHash = await bcrypt.hash(newPassword, 10);
    }

    const { rows: updated } = await query(
      `UPDATE nguoi_dung
       SET email = $2, so_dien_thoai = $3, dia_chi = $4, mat_khau = $5
       WHERE ma_nguoi_dung = $1
       RETURNING ma_nguoi_dung, ten_dang_nhap, email, so_dien_thoai, dia_chi, vai_tro, diem_tich_luy`,
      [
        user.ma_nguoi_dung,
        email ?? user.email,
        soDienThoai ?? user.so_dien_thoai,
        diaChi ?? user.dia_chi,
        nextPasswordHash,
      ]
    );

    return res.json({
      message: 'Cập nhật hồ sơ thành công!',
      user: serializeUser(updated[0]),
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/forgot
router.post('/forgot', async (req, res, next) => {
  try {
    const { tenDangNhap } = req.body;
    if (!tenDangNhap?.trim()) {
      return res.status(400).json({ message: 'Vui lòng nhập tên đăng nhập!' });
    }
    const { rows } = await query(
      'SELECT ma_nguoi_dung FROM nguoi_dung WHERE LOWER(ten_dang_nhap) = LOWER($1)',
      [tenDangNhap.trim()]
    );
    if (!rows[0]) {
      return res.status(404).json({ message: 'Tên đăng nhập không tồn tại trong hệ thống!' });
    }
    return res.json({
      message: 'Yêu cầu khôi phục đã được ghi nhận! Chúng tôi sẽ liên hệ qua Email/SĐT bạn đã đăng ký.',
    });
  } catch (err) {
    next(err);
  }
});

export default router;

