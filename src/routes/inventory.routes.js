import { Router } from 'express';
import { query } from '../db/pool.js';
import { requireRole } from '../middleware/auth.js';

const router = Router();

// GET /api/inventory - Danh sách nguyên liệu tồn kho
router.get('/', requireRole('Admin', 'Employee'), async (_req, res, next) => {
  try {
    const { rows } = await query('SELECT * FROM nguyen_lieu ORDER BY ma_nl ASC');
    res.json(
      rows.map((r) => ({
        maNL: r.ma_nl,
        tenNL: r.ten_nl,
        soLuongTon: Number(r.so_luong_ton),
        donViTinh: r.don_vi_tinh,
      }))
    );
  } catch (err) {
    next(err);
  }
});

// POST /api/inventory - Thêm nguyên liệu mới
router.post('/', requireRole('Admin'), async (req, res, next) => {
  try {
    const { tenNL, soLuongTon = 0, donViTinh = 'Kg' } = req.body;
    if (!tenNL?.trim()) return res.status(400).json({ message: 'Vui lòng nhập tên nguyên liệu!' });

    const { rows } = await query(
      `INSERT INTO nguyen_lieu (ten_nl, so_luong_ton, don_vi_tinh)
       VALUES ($1, $2, $3) RETURNING *`,
      [tenNL.trim(), Number(soLuongTon) || 0, donViTinh.trim() || 'Kg']
    );
    res.status(201).json({
      message: 'Đã thêm nguyên liệu mới!',
      item: {
        maNL: rows[0].ma_nl,
        tenNL: rows[0].ten_nl,
        soLuongTon: Number(rows[0].so_luong_ton),
        donViTinh: rows[0].don_vi_tinh,
      },
    });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ message: 'Nguyên liệu này đã tồn tại!' });
    next(err);
  }
});

// POST /api/inventory/:id/import - Nhập kho thêm số lượng
router.post('/:id/import', requireRole('Admin'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const soLuongThem = Number(req.body.soLuongThem);
    if (Number.isNaN(soLuongThem) || soLuongThem <= 0) {
      return res.status(400).json({ message: 'Số lượng nhập phải lớn hơn 0!' });
    }

    const { rows } = await query(
      `UPDATE nguyen_lieu
       SET so_luong_ton = ROUND((so_luong_ton + $2)::numeric, 4)::double precision
       WHERE ma_nl = $1
       RETURNING *`,
      [id, soLuongThem]
    );
    if (!rows[0]) return res.status(404).json({ message: 'Không tìm thấy nguyên liệu!' });

    res.json({
      message: `Đã nhập thêm ${soLuongThem} ${rows[0].don_vi_tinh} ${rows[0].ten_nl}!`,
      item: {
        maNL: rows[0].ma_nl,
        tenNL: rows[0].ten_nl,
        soLuongTon: Number(rows[0].so_luong_ton),
        donViTinh: rows[0].don_vi_tinh,
      },
    });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/inventory/:id
router.delete('/:id', requireRole('Admin'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const { rowCount } = await query('DELETE FROM nguyen_lieu WHERE ma_nl = $1', [id]);
    if (!rowCount) return res.status(404).json({ message: 'Không tìm thấy nguyên liệu!' });
    res.json({ message: 'Đã xóa nguyên liệu!' });
  } catch (err) {
    next(err);
  }
});

// GET /api/inventory/recipes/:maMon - Lấy định mức công thức của 1 món
router.get('/recipes/:maMon', requireRole('Admin'), async (req, res, next) => {
  try {
    const maMon = Number(req.params.maMon);
    const { rows } = await query(
      `SELECT dm.ma_dinh_muc, dm.ma_mon, dm.ma_nl, dm.so_luong, nl.ten_nl, nl.don_vi_tinh, nl.so_luong_ton
       FROM dinh_muc dm
       JOIN nguyen_lieu nl ON nl.ma_nl = dm.ma_nl
       WHERE dm.ma_mon = $1
       ORDER BY dm.ma_dinh_muc ASC`,
      [maMon]
    );
    res.json(
      rows.map((r) => ({
        maDinhMuc: r.ma_dinh_muc,
        maMon: r.ma_mon,
        maNL: r.ma_nl,
        soLuong: Number(r.so_luong),
        tenNL: r.ten_nl,
        donViTinh: r.don_vi_tinh,
        soLuongTon: Number(r.so_luong_ton),
      }))
    );
  } catch (err) {
    next(err);
  }
});

// POST /api/inventory/recipes - Thêm/cập nhật định mức cho món
router.post('/recipes', requireRole('Admin'), async (req, res, next) => {
  try {
    const { maMon, maNL, soLuong } = req.body;
    if (!maMon || !maNL || Number(soLuong) <= 0) {
      return res.status(400).json({ message: 'Vui lòng chọn món, nguyên liệu và định lượng > 0!' });
    }

    const { rows } = await query(
      `INSERT INTO dinh_muc (ma_mon, ma_nl, so_luong)
       VALUES ($1, $2, $3)
       ON CONFLICT (ma_mon, ma_nl)
       DO UPDATE SET so_luong = EXCLUDED.so_luong
       RETURNING *`,
      [Number(maMon), Number(maNL), Number(soLuong)]
    );
    res.status(201).json({ message: 'Đã lưu định mức công thức!', item: rows[0] });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/inventory/recipes/:maDinhMuc
router.delete('/recipes/:maDinhMuc', requireRole('Admin'), async (req, res, next) => {
  try {
    const id = Number(req.params.maDinhMuc);
    await query('DELETE FROM dinh_muc WHERE ma_dinh_muc = $1', [id]);
    res.json({ message: 'Đã xóa thành phần khỏi công thức!' });
  } catch (err) {
    next(err);
  }
});

export default router;

