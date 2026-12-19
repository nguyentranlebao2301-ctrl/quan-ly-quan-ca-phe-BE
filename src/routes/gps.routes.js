import { Router } from 'express';
import { query } from '../db/pool.js';
import { optionalAuth } from '../middleware/auth.js';

const router = Router();

// GET /api/gps/shipper-orders - Danh sách đơn Giao hàng đang chờ hoặc đang giao
router.get('/shipper-orders', async (_req, res, next) => {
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
        diaChiGiaoHang: r.dia_chi_giao_hang || 'Chưa rõ địa chỉ',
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
      const { rows } = await query(
        `SELECT * FROM hoa_don WHERE loai_don_hang = 'Giao hàng' ORDER BY ngay_tao DESC LIMIT 1`
      );
      hd = rows[0];
    } else {
      const id = Number(req.params.id);
      if (Number.isNaN(id)) return res.status(400).json({ message: 'Mã đơn không hợp lệ!' });
      const { rows } = await query('SELECT * FROM hoa_don WHERE ma_hoa_don = $1', [id]);
      hd = rows[0];
    }

    if (!hd) return res.status(404).json({ message: 'Chưa có đơn hàng giao hàng nào để theo dõi!' });

    const { rows: items } = await query(
      `SELECT ct.so_luong, ct.size, ct.ghi_chu, m.ten_mon
       FROM chi_tiet_hoa_don ct
       JOIN mon m ON m.ma_mon = ct.ma_mon
       WHERE ct.ma_hoa_don = $1`,
      [hd.ma_hoa_don]
    );

    res.json({
      maHoaDon: hd.ma_hoa_don,
      diaChiGiaoHang: hd.dia_chi_giao_hang || '123 Nguyễn Huệ, Q.1, TP.HCM',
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

