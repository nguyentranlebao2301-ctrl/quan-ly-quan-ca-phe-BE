import { Router } from 'express';
import { query, withTransaction } from '../db/pool.js';
import { requireRole } from '../middleware/auth.js';
import { finalizeOrderPayment } from '../utils/orderFinalize.js';

const router = Router();

// GET /api/tables - Sơ đồ bàn kèm thông tin hóa đơn chưa thanh toán
router.get('/', async (_req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT b.ma_ban, b.ten_ban, b.trang_thai,
              hd.ma_hoa_don,
              hd.ngay_tao,
              COALESCE(ct.tong_tam, 0) AS tong_tam_tinh,
              COALESCE(ct.so_mon, 0) AS so_mon
       FROM ban b
       LEFT JOIN LATERAL (
         SELECT ma_hoa_don, ngay_tao
         FROM hoa_don
         WHERE ma_ban = b.ma_ban AND trang_thai = 'Chưa thanh toán'
         ORDER BY ngay_tao DESC
         LIMIT 1
       ) hd ON TRUE
       LEFT JOIN LATERAL (
         SELECT SUM(so_luong * don_gia)::float AS tong_tam, SUM(so_luong)::int AS so_mon
         FROM chi_tiet_hoa_don
         WHERE ma_hoa_don = hd.ma_hoa_don
       ) ct ON TRUE
       ORDER BY b.ma_ban ASC`
    );

    res.json(
      rows.map((r) => ({
        maBan: r.ma_ban,
        tenBan: r.ten_ban,
        trangThai: r.trang_thai, // '0' Trống, '1' Có khách, '2' Đang dọn
        activeOrder: r.ma_hoa_don
          ? {
              maHoaDon: r.ma_hoa_don,
              ngayTao: r.ngay_tao,
              tongTamTinh: Number(r.tong_tam_tinh || 0),
              soMon: Number(r.so_mon || 0),
            }
          : null,
      }))
    );
  } catch (err) {
    next(err);
  }
});

// GET /api/tables/:id/order - Xem hóa đơn hiện tại của bàn
router.get('/:id/order', async (req, res, next) => {
  try {
    const maBan = Number(req.params.id);
    const { rows: banRows } = await query('SELECT * FROM ban WHERE ma_ban = $1', [maBan]);
    if (!banRows[0]) return res.status(404).json({ message: 'Bàn không tồn tại!' });

    const { rows: hdRows } = await query(
      `SELECT * FROM hoa_don
       WHERE ma_ban = $1 AND trang_thai = 'Chưa thanh toán'
       ORDER BY ngay_tao DESC LIMIT 1`,
      [maBan]
    );

    let items = [];
    if (hdRows[0]) {
      const { rows: ctRows } = await query(
        `SELECT ct.*, m.ten_mon, m.hinh_anh
         FROM chi_tiet_hoa_don ct
         JOIN mon m ON m.ma_mon = ct.ma_mon
         WHERE ct.ma_hoa_don = $1
         ORDER BY ct.ma_chi_tiet ASC`,
        [hdRows[0].ma_hoa_don]
      );
      items = ctRows.map((ct) => ({
        maChiTiet: ct.ma_chi_tiet,
        maMon: ct.ma_mon,
        tenMon: ct.ten_mon,
        hinhAnh: ct.hinh_anh,
        soLuong: ct.so_luong,
        donGia: Number(ct.don_gia),
        size: ct.size,
        topping: ct.topping,
        duong: ct.duong,
        da: ct.da,
        trangThaiMon: ct.trang_thai_mon,
        ghiChu: ct.ghi_chu,
      }));
    }

    const { rows: emptyTables } = await query(
      `SELECT ma_ban, ten_ban FROM ban WHERE trang_thai = '0' AND ma_ban <> $1 ORDER BY ma_ban`,
      [maBan]
    );

    res.json({
      ban: {
        maBan: banRows[0].ma_ban,
        tenBan: banRows[0].ten_ban,
        trangThai: banRows[0].trang_thai,
      },
      order: hdRows[0]
        ? {
            maHoaDon: hdRows[0].ma_hoa_don,
            ngayTao: hdRows[0].ngay_tao,
            trangThai: hdRows[0].trang_thai,
            tongTien: Number(hdRows[0].tong_tien || 0),
            items,
          }
        : null,
      emptyTables: emptyTables.map((t) => ({ maBan: t.ma_ban, tenBan: t.ten_ban })),
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/tables - Thêm bàn mới (Admin/Employee)
router.post('/', requireRole('Admin', 'Employee'), async (req, res, next) => {
  try {
    const { tenBan } = req.body;
    if (!tenBan?.trim()) return res.status(400).json({ message: 'Vui lòng nhập tên bàn!' });

    const { rows } = await query(
      `INSERT INTO ban (ten_ban, trang_thai) VALUES ($1, '0') RETURNING *`,
      [tenBan.trim()]
    );
    req.app.get('io')?.emit('table:updated');
    res.status(201).json({
      message: `Đã thêm ${rows[0].ten_ban}!`,
      table: { maBan: rows[0].ma_ban, tenBan: rows[0].ten_ban, trangThai: rows[0].trang_thai },
    });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ message: 'Tên bàn đã tồn tại!' });
    next(err);
  }
});

// DELETE /api/tables/:id - Xóa bàn (Admin/Employee)
router.delete('/:id', requireRole('Admin', 'Employee'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const { rows } = await query('SELECT * FROM ban WHERE ma_ban = $1', [id]);
    const ban = rows[0];
    if (!ban) return res.status(404).json({ message: 'Bàn không tồn tại!' });

    const unpaid = await query(
      `SELECT 1 FROM hoa_don WHERE ma_ban = $1 AND trang_thai = 'Chưa thanh toán' LIMIT 1`,
      [id]
    );
    if (ban.trang_thai === '1' || unpaid.rowCount > 0) {
      return res.status(400).json({
        message: `Không thể xóa ${ban.ten_ban} vì bàn đang có khách hoặc có hóa đơn chưa thanh toán!`,
      });
    }

    await withTransaction(async (client) => {
      await client.query('UPDATE hoa_don SET ma_ban = NULL WHERE ma_ban = $1', [id]);
      await client.query('DELETE FROM ban WHERE ma_ban = $1', [id]);
    });

    req.app.get('io')?.emit('table:updated');
    res.json({ message: `Đã xóa ${ban.ten_ban} thành công!` });
  } catch (err) {
    next(err);
  }
});

// POST /api/tables/switch - Chuyển bàn
router.post('/switch', requireRole('Admin', 'Employee'), async (req, res, next) => {
  try {
    const maBanHienTai = Number(req.body.maBanHienTai);
    const maBanMoi = Number(req.body.maBanMoi);
    if (!maBanHienTai || !maBanMoi || maBanHienTai === maBanMoi) {
      return res.status(400).json({ message: 'Thông tin chuyển bàn không hợp lệ!' });
    }

    const result = await withTransaction(async (client) => {
      const { rows: hdRows } = await client.query(
        `SELECT * FROM hoa_don WHERE ma_ban = $1 AND trang_thai = 'Chưa thanh toán' LIMIT 1`,
        [maBanHienTai]
      );
      if (!hdRows[0]) {
        const err = new Error('Bàn hiện tại không có hóa đơn để chuyển!');
        err.status = 400;
        throw err;
      }

      const { rows: banMoiRows } = await client.query('SELECT * FROM ban WHERE ma_ban = $1', [
        maBanMoi,
      ]);
      if (!banMoiRows[0] || banMoiRows[0].trang_thai !== '0') {
        const err = new Error('Bàn đích không tồn tại hoặc không trống!');
        err.status = 400;
        throw err;
      }

      const { rows: banCuRows } = await client.query('SELECT * FROM ban WHERE ma_ban = $1', [
        maBanHienTai,
      ]);

      await client.query('UPDATE hoa_don SET ma_ban = $1 WHERE ma_hoa_don = $2', [
        maBanMoi,
        hdRows[0].ma_hoa_don,
      ]);
      await client.query(`UPDATE ban SET trang_thai = '0' WHERE ma_ban = $1`, [maBanHienTai]);
      await client.query(`UPDATE ban SET trang_thai = '1' WHERE ma_ban = $1`, [maBanMoi]);

      return { banCu: banCuRows[0]?.ten_ban, banMoi: banMoiRows[0]?.ten_ban };
    });

    req.app.get('io')?.emit('table:updated');
    res.json({ message: `Đã chuyển từ ${result.banCu} sang ${result.banMoi} thành công!` });
  } catch (err) {
    next(err);
  }
});

// POST /api/tables/:id/pay - Thanh toán nhanh tại sơ đồ bàn -> Chuyển bàn sang Đang dọn ('2')
router.post('/:id/pay', requireRole('Admin', 'Employee'), async (req, res, next) => {
  try {
    const maBan = Number(req.params.id);
    const result = await withTransaction(async (client) => {
      const { rows: hdRows } = await client.query(
        `SELECT ma_hoa_don FROM hoa_don WHERE ma_ban = $1 AND trang_thai = 'Chưa thanh toán' ORDER BY ngay_tao DESC LIMIT 1`,
        [maBan]
      );

      if (hdRows[0]) {
        return finalizeOrderPayment(client, hdRows[0].ma_hoa_don, { tableNextStatus: '2' });
      }

      await client.query(`UPDATE ban SET trang_thai = '2' WHERE ma_ban = $1`, [maBan]);
      return { hoaDon: null };
    });

    req.app.get('io')?.emit('table:updated');
    res.json({ message: 'Thanh toán thành công! Bàn chuyển sang trạng thái Đang dọn.', ...result });
  } catch (err) {
    next(err);
  }
});

// POST /api/tables/:id/clean - Dọn bàn -> Về Trống ('0')
router.post('/:id/clean', requireRole('Admin', 'Employee'), async (req, res, next) => {
  try {
    const maBan = Number(req.params.id);
    const { rowCount } = await query(`UPDATE ban SET trang_thai = '0' WHERE ma_ban = $1`, [maBan]);
    if (!rowCount) return res.status(404).json({ message: 'Bàn không tồn tại!' });
    req.app.get('io')?.emit('table:updated');
    res.json({ message: 'Đã dọn bàn sạch sẽ!' });
  } catch (err) {
    next(err);
  }
});

export default router;

