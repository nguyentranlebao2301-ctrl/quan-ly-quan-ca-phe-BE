import { Router } from 'express';
import { query } from '../db/pool.js';
import { requireRole } from '../middleware/auth.js';

const router = Router();

function formatCoupon(r) {
  return {
    maKM: r.ma_km,
    code: r.code,
    moTa: r.mo_ta || '',
    loaiGiamGia: r.loai_giam_gia,
    giaTri: Number(r.gia_tri),
    giaTriDonHangToiThieu: Number(r.gia_tri_don_hang_toi_thieu || 0),
    ngayBatDau: r.ngay_bat_dau,
    ngayKetThuc: r.ngay_ket_thuc,
    soLuong: Number(r.so_luong),
    isActive: Boolean(r.is_active),
  };
}

// GET /api/coupons/check?code=...&totalAmount=... (Public)
router.get('/check', async (req, res, next) => {
  try {
    const code = String(req.query.code || '').trim();
    const totalAmount = Number(req.query.totalAmount || 0);
    if (!code) return res.json({ success: false, message: 'Vui lòng nhập mã khuyến mãi!' });

    const { rows } = await query(
      `SELECT * FROM khuyen_mai WHERE UPPER(code) = UPPER($1) AND is_active = TRUE`,
      [code]
    );
    const km = rows[0];
    if (!km) {
      return res.json({ success: false, message: 'Mã không tồn tại hoặc đã bị vô hiệu hóa!' });
    }

    const now = new Date();
    if (km.ngay_bat_dau && new Date(km.ngay_bat_dau) > now) {
      return res.json({ success: false, message: 'Mã khuyến mãi chưa tới ngày áp dụng!' });
    }
    if (km.ngay_ket_thuc && new Date(km.ngay_ket_thuc) < now) {
      return res.json({ success: false, message: 'Mã khuyến mãi đã hết hạn sử dụng!' });
    }
    if (Number(km.so_luong) <= 0) {
      return res.json({ success: false, message: 'Mã đã hết lượt sử dụng!' });
    }
    if (totalAmount < Number(km.gia_tri_don_hang_toi_thieu || 0)) {
      return res.json({
        success: false,
        message: `Đơn hàng tối thiểu từ ${Number(km.gia_tri_don_hang_toi_thieu).toLocaleString('vi-VN')}đ`,
      });
    }

    const discountAmount =
      km.loai_giam_gia === 'PhanTram'
        ? Math.round((totalAmount * Number(km.gia_tri)) / 100)
        : Number(km.gia_tri);

    res.json({
      success: true,
      code: km.code,
      discountAmount,
      message: `Áp dụng thành công! Giảm ${discountAmount.toLocaleString('vi-VN')}đ`,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/coupons/public - Danh sách mã đang khả dụng để khách chọn nhanh
router.get('/public', async (_req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT * FROM khuyen_mai
       WHERE is_active = TRUE AND so_luong > 0
         AND (ngay_bat_dau IS NULL OR ngay_bat_dau <= NOW())
         AND (ngay_ket_thuc IS NULL OR ngay_ket_thuc >= NOW())
       ORDER BY gia_tri DESC`
    );
    res.json(rows.map(formatCoupon));
  } catch (err) {
    next(err);
  }
});

// GET /api/coupons (Admin)
router.get('/', requireRole('Admin'), async (_req, res, next) => {
  try {
    const { rows } = await query('SELECT * FROM khuyen_mai ORDER BY ma_km DESC');
    res.json(rows.map(formatCoupon));
  } catch (err) {
    next(err);
  }
});

// POST /api/coupons (Admin)
router.post('/', requireRole('Admin'), async (req, res, next) => {
  try {
    const {
      code,
      moTa = '',
      loaiGiamGia = 'PhanTram',
      giaTri = 0,
      giaTriDonHangToiThieu = 0,
      ngayBatDau = null,
      ngayKetThuc = null,
      soLuong = 100,
      isActive = true,
    } = req.body;

    if (!code?.trim()) return res.status(400).json({ message: 'Vui lòng nhập mã code!' });

    const { rows } = await query(
      `INSERT INTO khuyen_mai (code, mo_ta, loai_giam_gia, gia_tri, gia_tri_don_hang_toi_thieu, ngay_bat_dau, ngay_ket_thuc, so_luong, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING *`,
      [
        code.trim().toUpperCase(),
        moTa,
        loaiGiamGia,
        Number(giaTri),
        Number(giaTriDonHangToiThieu),
        ngayBatDau || null,
        ngayKetThuc || null,
        Number(soLuong),
        Boolean(isActive),
      ]
    );
    res.status(201).json({ message: 'Tạo mã khuyến mãi thành công!', coupon: formatCoupon(rows[0]) });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ message: 'Mã khuyến mãi đã tồn tại!' });
    next(err);
  }
});

// PUT /api/coupons/:id (Admin)
router.put('/:id', requireRole('Admin'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const {
      code,
      moTa,
      loaiGiamGia,
      giaTri,
      giaTriDonHangToiThieu,
      ngayBatDau,
      ngayKetThuc,
      soLuong,
      isActive,
    } = req.body;

    const { rows } = await query(
      `UPDATE khuyen_mai
       SET code = $2,
           mo_ta = $3,
           loai_giam_gia = $4,
           gia_tri = $5,
           gia_tri_don_hang_toi_thieu = $6,
           ngay_bat_dau = $7,
           ngay_ket_thuc = $8,
           so_luong = $9,
           is_active = $10
       WHERE ma_km = $1
       RETURNING *`,
      [
        id,
        code.trim().toUpperCase(),
        moTa || '',
        loaiGiamGia,
        Number(giaTri),
        Number(giaTriDonHangToiThieu || 0),
        ngayBatDau || null,
        ngayKetThuc || null,
        Number(soLuong),
        Boolean(isActive),
      ]
    );
    if (!rows[0]) return res.status(404).json({ message: 'Không tìm thấy mã khuyến mãi!' });
    res.json({ message: 'Cập nhật mã khuyến mãi thành công!', coupon: formatCoupon(rows[0]) });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/coupons/:id (Admin)
router.delete('/:id', requireRole('Admin'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const { rowCount } = await query('DELETE FROM khuyen_mai WHERE ma_km = $1', [id]);
    if (!rowCount) return res.status(404).json({ message: 'Không tìm thấy mã khuyến mãi!' });
    res.json({ message: 'Đã xóa mã khuyến mãi!' });
  } catch (err) {
    next(err);
  }
});

export default router;

