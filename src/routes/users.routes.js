import { Router } from 'express';
import { query } from '../db/pool.js';
import { requireRole } from '../middleware/auth.js';
import { serializeUser } from '../utils/rank.js';

const router = Router();

// GET /api/users (Admin)
router.get('/', requireRole('Admin'), async (_req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT ma_nguoi_dung, ten_dang_nhap, email, so_dien_thoai, dia_chi, vai_tro, diem_tich_luy, ngay_tao
       FROM nguoi_dung
       ORDER BY ma_nguoi_dung ASC`
    );
    res.json(
      rows.map((r) => ({
        ...serializeUser(r),
        ngayTao: r.ngay_tao,
      }))
    );
  } catch (err) {
    next(err);
  }
});

// PATCH /api/users/:id/role (Admin)
router.patch('/:id/role', requireRole('Admin'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const { role } = req.body;
    const allowed = ['Admin', 'Employee', 'Customer', 'Blocked'];
    if (!allowed.includes(role)) {
      return res.status(400).json({ message: 'Vai trò không hợp lệ!' });
    }

    if (id === req.user.ma_nguoi_dung) {
      return res.status(400).json({ message: 'Bạn không thể tự thay đổi quyền của chính mình!' });
    }

    const { rows } = await query(
      `UPDATE nguoi_dung SET vai_tro = $2 WHERE ma_nguoi_dung = $1
       RETURNING ma_nguoi_dung, ten_dang_nhap, email, so_dien_thoai, dia_chi, vai_tro, diem_tich_luy`,
      [id, role]
    );
    if (!rows[0]) return res.status(404).json({ message: 'Không tìm thấy người dùng!' });

    res.json({ message: 'Cập nhật vai trò thành công!', user: serializeUser(rows[0]) });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/users/:id (Admin)
router.delete('/:id', requireRole('Admin'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const { rows } = await query('SELECT vai_tro FROM nguoi_dung WHERE ma_nguoi_dung = $1', [id]);
    if (!rows[0]) return res.status(404).json({ message: 'Không tìm thấy tài khoản!' });
    if (rows[0].vai_tro === 'Admin') {
      return res.status(400).json({ message: 'Không thể xóa tài khoản Quản trị viên!' });
    }

    await query('DELETE FROM nguoi_dung WHERE ma_nguoi_dung = $1', [id]);
    res.json({ message: 'Đã xóa tài khoản thành công!' });
  } catch (err) {
    next(err);
  }
});

export default router;

