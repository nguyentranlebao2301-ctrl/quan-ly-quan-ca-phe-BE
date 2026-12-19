import { Router } from 'express';
import { query } from '../db/pool.js';
import { optionalAuth, requireRole } from '../middleware/auth.js';
import { uploadImage } from '../middleware/upload.js';
import { getHourlyFlashSale } from '../utils/flashSale.js';

const router = Router();

function formatDrink(row) {
  return {
    maMon: row.ma_mon,
    tenMon: row.ten_mon,
    gia: Number(row.gia),
    maLoai: row.ma_loai,
    tenLoai: row.ten_loai || '',
    hinhAnh: row.hinh_anh || '',
    moTa: row.mo_ta || '',
    trangThai: Boolean(row.trang_thai),
    averageRating: Number(Number(row.avg_rating || 0).toFixed(1)),
    reviewCount: Number(row.review_count || 0),
    totalSold: Number(row.total_sold || 0),
  };
}

// GET /api/menu/categories
router.get('/categories', async (_req, res, next) => {
  try {
    const { rows } = await query('SELECT ma_loai, ten_loai FROM loai_mon ORDER BY ma_loai');
    res.json(rows.map((r) => ({ maLoai: r.ma_loai, tenLoai: r.ten_loai })));
  } catch (err) {
    next(err);
  }
});

// POST /api/menu/categories (Admin)
router.post('/categories', requireRole('Admin'), async (req, res, next) => {
  try {
    const { tenLoai } = req.body;
    if (!tenLoai?.trim()) {
      return res.status(400).json({ message: 'Tên danh mục không được để trống!' });
    }
    const { rows } = await query(
      'INSERT INTO loai_mon (ten_loai) VALUES ($1) RETURNING ma_loai, ten_loai',
      [tenLoai.trim()]
    );
    res.status(201).json({ maLoai: rows[0].ma_loai, tenLoai: rows[0].ten_loai });
  } catch (err) {
    if (err.code === '23505') {
      return res.status(409).json({ message: 'Danh mục này đã tồn tại!' });
    }
    next(err);
  }
});

// GET /api/menu
router.get('/', optionalAuth, async (req, res, next) => {
  try {
    const { keyword = '', maLoai = '', sortOrder = 'name', includeHidden = 'false' } = req.query;
    const isAdminView = includeHidden === 'true' && req.user?.vai_tro === 'Admin';

    const params = [];
    const conditions = [];

    if (!isAdminView) {
      conditions.push('m.trang_thai = TRUE');
    }
    if (keyword.trim()) {
      params.push(`%${keyword.trim()}%`);
      conditions.push(`(m.ten_mon ILIKE $${params.length} OR m.mo_ta ILIKE $${params.length})`);
    }
    if (maLoai && !Number.isNaN(Number(maLoai))) {
      params.push(Number(maLoai));
      conditions.push(`m.ma_loai = $${params.length}`);
    }

    let orderClause = 'm.ten_mon ASC';
    if (sortOrder === 'price_asc') orderClause = 'm.gia ASC';
    else if (sortOrder === 'price_desc') orderClause = 'm.gia DESC';
    else if (sortOrder === 'rating') orderClause = 'avg_rating DESC, review_count DESC';
    else if (sortOrder === 'bestseller') orderClause = 'total_sold DESC';

    const whereSql = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const { rows } = await query(
      `SELECT m.*,
              lm.ten_loai,
              COALESCE(r.avg_rating, 0) AS avg_rating,
              COALESCE(r.review_count, 0) AS review_count,
              COALESCE(s.total_sold, 0) AS total_sold
       FROM mon m
       LEFT JOIN loai_mon lm ON lm.ma_loai = m.ma_loai
       LEFT JOIN (
         SELECT ma_mon, AVG(so_sao)::float AS avg_rating, COUNT(*)::int AS review_count
         FROM danh_gia GROUP BY ma_mon
       ) r ON r.ma_mon = m.ma_mon
       LEFT JOIN (
         SELECT ma_mon, SUM(so_luong)::int AS total_sold
         FROM chi_tiet_hoa_don GROUP BY ma_mon
       ) s ON s.ma_mon = m.ma_mon
       ${whereSql}
       ORDER BY ${orderClause}`,
      params
    );

    const items = rows.map(formatDrink);

    // Compute highlights (Flash Sale 30% hourly + Best Sellers + Personalized)
    const { rows: activeRows } = await query(
      `SELECT m.*, lm.ten_loai,
              COALESCE(r.avg_rating, 0) AS avg_rating,
              COALESCE(r.review_count, 0) AS review_count,
              COALESCE(s.total_sold, 0) AS total_sold
       FROM mon m
       LEFT JOIN loai_mon lm ON lm.ma_loai = m.ma_loai
       LEFT JOIN (
         SELECT ma_mon, AVG(so_sao)::float AS avg_rating, COUNT(*)::int AS review_count
         FROM danh_gia GROUP BY ma_mon
       ) r ON r.ma_mon = m.ma_mon
       LEFT JOIN (
         SELECT ma_mon, SUM(so_luong)::int AS total_sold
         FROM chi_tiet_hoa_don GROUP BY ma_mon
       ) s ON s.ma_mon = m.ma_mon
       WHERE m.trang_thai = TRUE
       ORDER BY m.ma_mon ASC`
    );
    const activeItems = activeRows.map(formatDrink);

    // Deterministic hourly Flash Sale (shared with Cart API, Vietnam UTC+7)
    const flashSale = getHourlyFlashSale(activeItems);

    // Best sellers & top rated
    const featured = [...activeItems]
      .sort((a, b) => b.totalSold - a.totalSold || b.averageRating - a.averageRating)
      .slice(0, 6);

    // Personalized recommendations based on user/guest history
    let personalizedRecs = [];
    const userId = req.user?.ma_nguoi_dung || null;
    const guestId = req.guestSessionId || null;
    if (userId || guestId) {
      const { rows: histRows } = await query(
        `SELECT ct.ma_mon, COUNT(*)::int AS freq
         FROM chi_tiet_hoa_don ct
         JOIN hoa_don hd ON hd.ma_hoa_don = ct.ma_hoa_don
         WHERE ($1::int IS NOT NULL AND hd.ma_nguoi_dung = $1)
            OR ($2::text IS NOT NULL AND hd.guest_session_id = $2)
         GROUP BY ct.ma_mon
         ORDER BY freq DESC
         LIMIT 3`,
        [userId, guestId]
      );
      const histIds = new Set(histRows.map((x) => x.ma_mon));
      personalizedRecs = activeItems.filter((item) => histIds.has(item.maMon));
    }

    res.json({
      items,
      featured,
      personalizedRecs,
      flashSale,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/menu/:id
router.get('/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (Number.isNaN(id)) return res.status(400).json({ message: 'ID món không hợp lệ!' });

    const { rows } = await query(
      `SELECT m.*, lm.ten_loai,
              COALESCE(r.avg_rating, 0) AS avg_rating,
              COALESCE(r.review_count, 0) AS review_count
       FROM mon m
       LEFT JOIN loai_mon lm ON lm.ma_loai = m.ma_loai
       LEFT JOIN (
         SELECT ma_mon, AVG(so_sao)::float AS avg_rating, COUNT(*)::int AS review_count
         FROM danh_gia GROUP BY ma_mon
       ) r ON r.ma_mon = m.ma_mon
       WHERE m.ma_mon = $1`,
      [id]
    );
    if (!rows[0]) return res.status(404).json({ message: 'Không tìm thấy món!' });

    const { rows: reviews } = await query(
      `SELECT dg.ma_dg, dg.so_sao, dg.noi_dung, dg.ngay_danh_gia, nd.ten_dang_nhap, nd.diem_tich_luy
       FROM danh_gia dg
       JOIN nguoi_dung nd ON nd.ma_nguoi_dung = dg.ma_nguoi_dung
       WHERE dg.ma_mon = $1
       ORDER BY dg.ngay_danh_gia DESC`,
      [id]
    );

    const { rows: activeAll } = await query(
      'SELECT ma_mon, gia FROM mon WHERE trang_thai = TRUE ORDER BY ma_mon ASC'
    );
    const flashSale = getHourlyFlashSale(activeAll);
    const isFlashSale = Boolean(flashSale && flashSale.maMon === id);

    res.json({
      ...formatDrink(rows[0]),
      isFlashSale,
      flashSalePrice: isFlashSale ? flashSale.salePrice : null,
      flashSaleEndsAt: isFlashSale ? flashSale.endsAt : null,
      reviews: reviews.map((rv) => ({
        maDG: rv.ma_dg,
        soSao: rv.so_sao,
        noiDung: rv.noi_dung,
        ngayDanhGia: rv.ngay_danh_gia,
        tenDangNhap: rv.ten_dang_nhap,
      })),
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/menu (Admin create drink + optional image upload)
router.post('/', requireRole('Admin'), uploadImage.single('image'), async (req, res, next) => {
  try {
    const { tenMon, gia, maLoai, moTa = '', hinhAnh = '' } = req.body;
    if (!tenMon?.trim() || gia === undefined || Number(gia) < 0) {
      return res.status(400).json({ message: 'Vui lòng nhập tên món và giá hợp lệ!' });
    }
    const imageFilename = req.file ? req.file.filename : hinhAnh;

    const { rows } = await query(
      `INSERT INTO mon (ten_mon, gia, ma_loai, hinh_anh, mo_ta, trang_thai)
       VALUES ($1, $2, $3, $4, $5, TRUE)
       RETURNING *`,
      [tenMon.trim(), Number(gia), maLoai ? Number(maLoai) : null, imageFilename, moTa]
    );
    res.status(201).json({ message: 'Thêm món thành công!', item: formatDrink(rows[0]) });
  } catch (err) {
    next(err);
  }
});

// PUT /api/menu/:id (Admin update drink)
router.put('/:id', requireRole('Admin'), uploadImage.single('image'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const { rows: existing } = await query('SELECT * FROM mon WHERE ma_mon = $1', [id]);
    if (!existing[0]) return res.status(404).json({ message: 'Món không tồn tại!' });

    const { tenMon, gia, maLoai, moTa, trangThai, hinhAnh } = req.body;
    const nextImage = req.file
      ? req.file.filename
      : hinhAnh !== undefined
        ? hinhAnh
        : existing[0].hinh_anh;

    const { rows } = await query(
      `UPDATE mon
       SET ten_mon = $2,
           gia = $3,
           ma_loai = $4,
           hinh_anh = $5,
           mo_ta = $6,
           trang_thai = $7
       WHERE ma_mon = $1
       RETURNING *`,
      [
        id,
        tenMon !== undefined ? tenMon.trim() : existing[0].ten_mon,
        gia !== undefined ? Number(gia) : existing[0].gia,
        maLoai !== undefined ? (maLoai ? Number(maLoai) : null) : existing[0].ma_loai,
        nextImage,
        moTa !== undefined ? moTa : existing[0].mo_ta,
        trangThai !== undefined ? trangThai === true || trangThai === 'true' : existing[0].trang_thai,
      ]
    );
    res.json({ message: 'Cập nhật món thành công!', item: formatDrink(rows[0]) });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/menu/:id (Soft delete)
router.delete('/:id', requireRole('Admin'), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const { rowCount } = await query('UPDATE mon SET trang_thai = FALSE WHERE ma_mon = $1', [id]);
    if (!rowCount) return res.status(404).json({ message: 'Món không tồn tại!' });
    res.json({ message: 'Đã ngừng kinh doanh món (xóa mềm)!' });
  } catch (err) {
    next(err);
  }
});

export default router;

