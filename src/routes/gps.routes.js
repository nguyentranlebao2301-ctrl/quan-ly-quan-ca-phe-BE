import { Router } from 'express';
import { query } from '../db/pool.js';
import { optionalAuth, requireRole } from '../middleware/auth.js';
import { canAccessOrder, isStaffUser, parsePositiveInt } from '../utils/orderAccess.js';

const router = Router();

// GET /api/gps/shipper-orders - Danh sách đơn Giao hàng đang chờ hoặc đang giao (Admin/Employee)
router.get('/shipper-orders', requireRole('Admin', 'Employee'), async (_req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT hd.*, nd.ten_dang_nhap
       FROM hoa_don hd
       LEFT JOIN nguoi_dung nd ON nd.ma_nguoi_dung = hd.ma_nguoi_dung
       WHERE hd.loai_don_hang = 'Giao hàng'
         AND hd.trang_thai_don_hang IN ('Đang giao', 'Mới đặt')
       ORDER BY hd.ngay_tao DESC`
    );

    res.json(
      rows.map((r) => ({
        maHoaDon: r.ma_hoa_don,
        tenKhach: r.ten_dang_nhap || 'Khách vãng lai',
        diaChiGiaoHang: r.dia_chi_giao_hang || null,
        soDienThoai: r.so_dien_thoai || '',
        tongTien: Number(r.tong_tien || 0),
        trangThaiDonHang: r.trang_thai_don_hang,
        ngayTao: r.ngay_tao,
      }))
    );
  } catch (err) {
    next(err);
  }
});

// GET /api/gps/tracking/:id - Lấy thông tin đơn để theo dõi GPS (hỗ trợ id = 'latest')
router.get('/tracking/:id', optionalAuth, async (req, res, next) => {
  try {
    let hd = null;

    if (req.params.id === 'latest') {
      if (isStaffUser(req.user)) {
        const { rows } = await query(
          `SELECT * FROM hoa_don
           WHERE loai_don_hang = 'Giao hàng'
           ORDER BY ngay_tao DESC, ma_hoa_don DESC
           LIMIT 1`
        );
        hd = rows[0] || null;
      } else {
        const userId = req.user?.ma_nguoi_dung || null;
        const guestSessionId = req.guestSessionId || null;
        if (!userId && !guestSessionId) {
          return res.status(404).json({ message: 'Bạn chưa có đơn giao hàng nào để theo dõi' });
        }

        const { rows } = await query(
          `SELECT * FROM hoa_don
           WHERE loai_don_hang = 'Giao hàng'
             AND (
               ($1::int IS NOT NULL AND ma_nguoi_dung = $1)
               OR ($2::text IS NOT NULL AND guest_session_id = $2)
             )
           ORDER BY ngay_tao DESC, ma_hoa_don DESC
           LIMIT 1`,
          [userId, guestSessionId]
        );
        hd = rows[0] || null;
      }

      if (!hd) {
        return res.status(404).json({ message: 'Bạn chưa có đơn giao hàng nào để theo dõi' });
      }
    } else {
      const id = parsePositiveInt(req.params.id);
      if (!id) return res.status(400).json({ message: 'Mã đơn không hợp lệ!' });

      const { rows } = await query('SELECT * FROM hoa_don WHERE ma_hoa_don = $1', [id]);
      hd = rows[0] || null;

      if (!hd || hd.loai_don_hang !== 'Giao hàng' || !canAccessOrder(req, hd)) {
        return res.status(404).json({ message: 'Không tìm thấy đơn giao hàng để theo dõi!' });
      }
    }

    const { rows: items } = await query(
      `SELECT ct.so_luong, ct.size, ct.ghi_chu, m.ten_mon
       FROM chi_tiet_hoa_don ct
       JOIN mon m ON m.ma_mon = ct.ma_mon
       WHERE ct.ma_hoa_don = $1`,
      [hd.ma_hoa_don]
    );

    res.json({
      maHoaDon: hd.ma_hoa_don,
      diaChiGiaoHang: hd.dia_chi_giao_hang?.trim() || null,
      soDienThoai: hd.so_dien_thoai || '',
      tongTien: Number(hd.tong_tien || 0),
      trangThai: hd.trang_thai,
      trangThaiDonHang: hd.trang_thai_don_hang || 'Mới đặt',
      ngayTao: hd.ngay_tao,
      items: items.map((i) => ({
        tenMon: i.ten_mon,
        soLuong: i.so_luong,
        size: i.size,
        ghiChu: i.ghi_chu,
      })),
    });
  } catch (err) {
    next(err);
  }
});

export default router;
