import { Router } from 'express';
import { query } from '../db/pool.js';
import { requireAuth } from '../middleware/auth.js';

const router = Router();

// GET /api/reviews/:maMon
router.get('/:maMon', async (req, res, next) => {
  try {
    const maMon = Number(req.params.maMon);
    const { rows } = await query(
      `SELECT dg.ma_dg, dg.ma_mon, dg.so_sao, dg.noi_dung, dg.ngay_danh_gia, nd.ten_dang_nhap
       FROM danh_gia dg
       JOIN nguoi_dung nd ON nd.ma_nguoi_dung = dg.ma_nguoi_dung
       WHERE dg.ma_mon = $1
       ORDER BY dg.ngay_danh_gia DESC`,
      [maMon]
    );
    res.json(
      rows.map((r) => ({
        maDG: r.ma_dg,
        maMon: r.ma_mon,
        soSao: r.so_sao,
        noiDung: r.noi_dung,
        ngayDanhGia: r.ngay_danh_gia,
        tenDangNhap: r.ten_dang_nhap,
      }))
    );
  } catch (err) {
    next(err);
  }
});

// POST /api/reviews
router.post('/', requireAuth, async (req, res, next) => {
  try {
    const { maMon, soSao, noiDung = '' } = req.body;
    const stars = Number(soSao);
    if (!maMon || stars < 1 || stars > 5) {
      return res.status(400).json({ message: 'Vui lòng chọn số sao từ 1 đến 5!' });
    }

    const { rows } = await query(
      `INSERT INTO danh_gia (ma_nguoi_dung, ma_mon, so_sao, noi_dung)
       VALUES ($1, $2, $3, $4)
       RETURNING ma_dg, ma_mon, so_sao, noi_dung, ngay_danh_gia`,
      [req.user.ma_nguoi_dung, Number(maMon), stars, noiDung.trim()]
    );

    res.status(201).json({
      message: 'Cảm ơn bạn đã đánh giá!',
      review: {
        maDG: rows[0].ma_dg,
        maMon: rows[0].ma_mon,
        soSao: rows[0].so_sao,
        noiDung: rows[0].noi_dung,
        ngayDanhGia: rows[0].ngay_danh_gia,
        tenDangNhap: req.user.ten_dang_nhap,
      },
    });
  } catch (err) {
    next(err);
  }
});

export default router;

