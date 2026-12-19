import { Router } from 'express';
import { query } from '../db/pool.js';
import { requireRole } from '../middleware/auth.js';

const router = Router();

// GET /api/kitchen - Hàng chờ bếp:
// - Chỉ hiển thị món có trang_thai_mon < 2
// - Loại bỏ đơn đã hủy
// - QUAN TRỌNG: Chỉ hiển thị đơn tại bàn (ma_ban IS NOT NULL) HOẶC đơn online/mang đi ĐÃ ĐẶT (trang_thai_don_hang IS NOT NULL)
//   Không hiển thị giỏ hàng nháp khách đang chọn chưa checkout!
router.get('/', requireRole('Admin', 'Employee'), async (_req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT ct.*, m.ten_mon, m.hinh_anh, hd.ma_ban, hd.loai_don_hang, hd.ngay_tao, b.ten_ban
       FROM chi_tiet_hoa_don ct
       JOIN mon m ON m.ma_mon = ct.ma_mon
       JOIN hoa_don hd ON hd.ma_hoa_don = ct.ma_hoa_don
       LEFT JOIN ban b ON b.ma_ban = hd.ma_ban
       WHERE ct.trang_thai_mon < 2
         AND COALESCE(hd.trang_thai_don_hang, '') <> 'Đã hủy'
         AND (
           hd.ma_ban IS NOT NULL
           OR (hd.trang_thai_don_hang IS NOT NULL AND hd.trang_thai_don_hang <> '')
         )
       ORDER BY ct.trang_thai_mon ASC, ct.ma_chi_tiet ASC`
    );

    res.json(
      rows.map((r) => ({
        maChiTiet: r.ma_chi_tiet,
        maHoaDon: r.ma_hoa_don,
        maMon: r.ma_mon,
        tenMon: r.ten_mon,
        hinhAnh: r.hinh_anh,
        soLuong: r.so_luong,
        size: r.size,
        topping: r.topping,
        duong: r.duong,
        da: r.da,
        ghiChu: r.ghi_chu,
        trangThaiMon: r.trang_thai_mon,
        tenBan: r.ten_ban || (r.loai_don_hang === 'Giao hàng' ? 'Giao hàng' : 'Mang đi'),
        ngayTao: r.ngay_tao,
      }))
    );
  } catch (err) {
    next(err);
  }
});

// POST /api/kitchen/:id/accept - Bếp tiếp nhận món (trang_thai_mon = 1)
router.post('/:id/accept', requireRole('Admin', 'Employee'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const { rowCount } = await query(
      'UPDATE chi_tiet_hoa_don SET trang_thai_mon = 1 WHERE ma_chi_tiet = $1',
      [id]
    );
    if (!rowCount) return res.status(404).json({ message: 'Không tìm thấy món trong hàng chờ!' });
    req.app.get('io')?.emit('kitchen:updated', { maChiTiet: id, trangThaiMon: 1 });
    res.json({ message: 'Đã tiếp nhận pha chế!' });
  } catch (err) {
    next(err);
  }
});

// POST /api/kitchen/:id/complete - Hoàn thành món (trang_thai_mon = 2)
router.post('/:id/complete', requireRole('Admin', 'Employee'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const { rows } = await query(
      `UPDATE chi_tiet_hoa_don ct
       SET trang_thai_mon = 2
       FROM hoa_don hd
       LEFT JOIN ban b ON b.ma_ban = hd.ma_ban,
       mon m
       WHERE ct.ma_chi_tiet = $1
         AND hd.ma_hoa_don = ct.ma_hoa_don
         AND m.ma_mon = ct.ma_mon
       RETURNING ct.ma_chi_tiet, ct.ma_hoa_don, m.ten_mon, COALESCE(b.ten_ban, hd.loai_don_hang, 'Mang đi') AS label`,
      [id]
    );
    if (!rows[0]) return res.status(404).json({ message: 'Không tìm thấy món!' });

    const io = req.app.get('io');
    io?.emit('order:ready', {
      maChiTiet: rows[0].ma_chi_tiet,
      maHoaDon: rows[0].ma_hoa_don,
      tenMon: rows[0].ten_mon,
      tableName: rows[0].label,
    });
    io?.emit('kitchen:updated', { maChiTiet: id, trangThaiMon: 2 });

    res.json({ message: `Đã hoàn thành món ${rows[0].ten_mon}!` });
  } catch (err) {
    next(err);
  }
});

export default router;
