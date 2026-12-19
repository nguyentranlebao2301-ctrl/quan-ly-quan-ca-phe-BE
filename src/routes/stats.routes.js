import { Router } from 'express';
import { query } from '../db/pool.js';
import { requireRole } from '../middleware/auth.js';

const router = Router();

const VN_TZ = 'Asia/Ho_Chi_Minh';

function getVnTodayStr() {
  const vnNow = new Date(Date.now() + 7 * 60 * 60 * 1000);
  return vnNow.toISOString().slice(0, 10);
}

// GET /api/stats/dashboard?fromDate=&toDate=&loaiDonHang=
router.get('/dashboard', requireRole('Admin', 'Employee'), async (req, res, next) => {
  try {
    let { fromDate, toDate, loaiDonHang = '' } = req.query;
    if (fromDate && toDate && fromDate > toDate) {
      [fromDate, toDate] = [toDate, fromDate];
    }

    const params = [];
    const conds = [`trang_thai = 'Đã thanh toán'`];
    if (loaiDonHang) {
      params.push(loaiDonHang);
      conds.push(`loai_don_hang = $${params.length}`);
    }
    if (fromDate) {
      params.push(fromDate);
      conds.push(`(ngay_tao AT TIME ZONE '${VN_TZ}')::date >= $${params.length}::date`);
    }
    if (toDate) {
      params.push(toDate);
      conds.push(`(ngay_tao AT TIME ZONE '${VN_TZ}')::date <= $${params.length}::date`);
    }

    const whereSql = `WHERE ${conds.join(' AND ')}`;

    const { rows: totalRows } = await query(
      `SELECT COALESCE(SUM(tong_tien), 0)::float AS total, COUNT(*)::int AS count FROM hoa_don ${whereSql}`,
      params
    );

    // Doanh thu hôm nay & hôm qua theo đúng múi giờ Việt Nam (UTC+7)
    const { rows: todayRows } = await query(
      `SELECT
         COALESCE(SUM(CASE WHEN (ngay_tao AT TIME ZONE '${VN_TZ}')::date = (NOW() AT TIME ZONE '${VN_TZ}')::date THEN tong_tien ELSE 0 END), 0)::float AS today_rev,
         COALESCE(SUM(CASE WHEN (ngay_tao AT TIME ZONE '${VN_TZ}')::date = ((NOW() AT TIME ZONE '${VN_TZ}')::date - 1) THEN tong_tien ELSE 0 END), 0)::float AS yesterday_rev
       FROM hoa_don
       WHERE trang_thai = 'Đã thanh toán'`
    );
    const revenueToday = Number(todayRows[0].today_rev || 0);
    const revenueYesterday = Number(todayRows[0].yesterday_rev || 0);
    const growth =
      revenueYesterday > 0
        ? Number((((revenueToday - revenueYesterday) / revenueYesterday) * 100).toFixed(1))
        : revenueToday > 0
          ? 100
          : 0;

    // Đơn giao hàng đang chờ xử lý (dự kiến thu)
    const { rows: pendingRows } = await query(
      `SELECT COUNT(*)::int AS cnt, COALESCE(SUM(tong_tien), 0)::float AS projected
       FROM hoa_don
       WHERE loai_don_hang = 'Giao hàng'
         AND COALESCE(trang_thai_don_hang, '') NOT IN ('Hoàn thành', 'Đã hủy')`
    );

    // Top 5 món bán chạy
    const topParams = [];
    const topConds = [`hd.trang_thai = 'Đã thanh toán'`];
    if (loaiDonHang) {
      topParams.push(loaiDonHang);
      topConds.push(`hd.loai_don_hang = $${topParams.length}`);
    }
    if (fromDate) {
      topParams.push(fromDate);
      topConds.push(`(hd.ngay_tao AT TIME ZONE '${VN_TZ}')::date >= $${topParams.length}::date`);
    }
    if (toDate) {
      topParams.push(toDate);
      topConds.push(`(hd.ngay_tao AT TIME ZONE '${VN_TZ}')::date <= $${topParams.length}::date`);
    }

    const { rows: topProducts } = await query(
      `SELECT m.ten_mon, SUM(ct.so_luong)::int AS so_luong, SUM(ct.so_luong * ct.don_gia)::float AS doanh_thu
       FROM chi_tiet_hoa_don ct
       JOIN hoa_don hd ON hd.ma_hoa_don = ct.ma_hoa_don
       JOIN mon m ON m.ma_mon = ct.ma_mon
       WHERE ${topConds.join(' AND ')}
       GROUP BY m.ten_mon
       ORDER BY so_luong DESC
       LIMIT 5`,
      topParams
    );

    // Biểu đồ doanh thu theo ngày theo múi giờ Việt Nam (mặc định 7 ngày gần nhất)
    const todayStr = getVnTodayStr();
    const chartEnd = toDate || todayStr;
    const endDateObj = new Date(`${chartEnd}T00:00:00Z`);
    const defaultStartObj = new Date(endDateObj.getTime() - 6 * 24 * 60 * 60 * 1000);
    const chartStart = fromDate || defaultStartObj.toISOString().slice(0, 10);

    const chartParams = [chartStart, chartEnd];
    let chartTypeSql = '';
    if (loaiDonHang) {
      chartParams.push(loaiDonHang);
      chartTypeSql = `AND loai_don_hang = $3`;
    }

    const { rows: rawChart } = await query(
      `SELECT TO_CHAR((ngay_tao AT TIME ZONE '${VN_TZ}')::date, 'YYYY-MM-DD') AS day_key,
              COALESCE(SUM(tong_tien), 0)::float AS total,
              COUNT(*)::int AS orders
       FROM hoa_don
       WHERE trang_thai = 'Đã thanh toán'
         AND (ngay_tao AT TIME ZONE '${VN_TZ}')::date >= $1::date
         AND (ngay_tao AT TIME ZONE '${VN_TZ}')::date <= $2::date
         ${chartTypeSql}
       GROUP BY (ngay_tao AT TIME ZONE '${VN_TZ}')::date
       ORDER BY (ngay_tao AT TIME ZONE '${VN_TZ}')::date ASC`,
      chartParams
    );

    const chartMap = new Map(rawChart.map((r) => [r.day_key, r]));
    const chartData = [];
    const cursor = new Date(`${chartStart}T00:00:00Z`);
    const endDay = new Date(`${chartEnd}T00:00:00Z`);

    while (cursor <= endDay && chartData.length < 90) {
      const key = cursor.toISOString().slice(0, 10);
      const hit = chartMap.get(key);
      const dd = String(cursor.getUTCDate()).padStart(2, '0');
      const mm = String(cursor.getUTCMonth() + 1).padStart(2, '0');
      chartData.push({
        date: `${dd}/${mm}`,
        isoDate: key,
        total: hit ? Number(hit.total) : 0,
        orders: hit ? Number(hit.orders) : 0,
      });
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }

    res.json({
      tongDoanhThu: Number(totalRows[0].total || 0),
      tongSoDon: Number(totalRows[0].count || 0),
      revenueToday,
      revenueYesterday,
      growth,
      pendingOrderCount: Number(pendingRows[0].cnt || 0),
      projectedRevenue: Number(pendingRows[0].projected || 0),
      topProducts: topProducts.map((p) => ({
        tenMon: p.ten_mon,
        soLuong: p.so_luong,
        doanhThu: Number(p.doanh_thu || 0),
      })),
      chartData,
    });
  } catch (err) {
    next(err);
  }
});

// GET /api/stats/transactions?loaiDonHang=
router.get('/transactions', requireRole('Admin', 'Employee'), async (req, res, next) => {
  try {
    const { loaiDonHang = '' } = req.query;
    const params = [];
    const conds = [
      `(hd.trang_thai = 'Đã thanh toán' OR (hd.trang_thai_don_hang IS NOT NULL AND hd.trang_thai_don_hang <> ''))`,
    ];
    if (loaiDonHang) {
      params.push(loaiDonHang);
      conds.push(`hd.loai_don_hang = $${params.length}`);
    }

    const { rows } = await query(
      `SELECT hd.*, b.ten_ban, nd.ten_dang_nhap,
              (SELECT COUNT(*)::int FROM chi_tiet_hoa_don ct WHERE ct.ma_hoa_don = hd.ma_hoa_don) AS item_count
       FROM hoa_don hd
       LEFT JOIN ban b ON b.ma_ban = hd.ma_ban
       LEFT JOIN nguoi_dung nd ON nd.ma_nguoi_dung = hd.ma_nguoi_dung
       WHERE ${conds.join(' AND ')}
       ORDER BY hd.ngay_tao DESC
       LIMIT 100`,
      params
    );

    res.json(
      rows.map((r) => ({
        maHoaDon: r.ma_hoa_don,
        tenBan: r.ten_ban || null,
        tenKhach: r.ten_dang_nhap || 'Khách vãng lai',
        ngayTao: r.ngay_tao,
        trangThai: r.trang_thai,
        loaiDonHang: r.loai_don_hang || (r.ma_ban ? 'Tại quán' : 'Mang đi'),
        trangThaiDonHang: r.trang_thai_don_hang || '',
        tongTien: Number(r.tong_tien || 0),
        itemCount: Number(r.item_count || 0),
      }))
    );
  } catch (err) {
    next(err);
  }
});

export default router;
