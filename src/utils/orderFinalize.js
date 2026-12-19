import { getRankInfo } from './rank.js';

/**
 * Atomically marks an unpaid order as paid:
 * - Always recomputes subtotal & final total from CURRENT chi_tiet_hoa_don rows
 * - Re-evaluates coupon & customer-only membership rank discount
 * - Caps loyalty points used so customers never lose excess points
 * - Ensures loai_don_hang is always recorded ('Tại quán' for tables)
 * - Decrements coupon usage count
 * - Deducts/awards loyalty points ONLY for Customer accounts (never Staff POS operators)
 * - Deducts ingredients via dinh_muc
 * - Updates table status if dine-in
 */
export async function finalizeOrderPayment(client, maHoaDon, { tableNextStatus = '0' } = {}) {
  const { rows: hdRows } = await client.query(
    `SELECT * FROM hoa_don WHERE ma_hoa_don = $1 FOR UPDATE`,
    [maHoaDon]
  );
  const hoaDon = hdRows[0];
  if (!hoaDon) {
    const err = new Error('Không tìm thấy hóa đơn');
    err.status = 404;
    throw err;
  }

  if (hoaDon.trang_thai === 'Đã thanh toán') {
    return { hoaDon, alreadyPaid: true };
  }

  const { rows: details } = await client.query(
    `SELECT * FROM chi_tiet_hoa_don WHERE ma_hoa_don = $1`,
    [maHoaDon]
  );

  // Always recompute subtotal from current line items (prevents stale totals when extra items were added!)
  const subtotal = details.reduce(
    (sum, ct) => sum + Number(ct.don_gia || 0) * Number(ct.so_luong || 0),
    0
  );

  // Re-evaluate coupon discount based on current subtotal
  let couponDiscount = Number(hoaDon.so_tien_giam || 0);
  if (hoaDon.ma_khuyen_mai) {
    const { rows: kmRows } = await client.query(
      `SELECT * FROM khuyen_mai WHERE UPPER(code) = UPPER($1)`,
      [hoaDon.ma_khuyen_mai]
    );
    const km = kmRows[0];
    if (km && subtotal >= Number(km.gia_tri_don_hang_toi_thieu || 0)) {
      couponDiscount =
        km.loai_giam_gia === 'PhanTram'
          ? Math.round((subtotal * Number(km.gia_tri)) / 100)
          : Number(km.gia_tri);
    } else if (km) {
      couponDiscount = 0;
    }
  }

  // Only Customer accounts get membership rank discount & loyalty points (never Staff POS accounts)
  let customerRow = null;
  if (hoaDon.ma_nguoi_dung) {
    const { rows: uRows } = await client.query(
      `SELECT ma_nguoi_dung, vai_tro, diem_tich_luy FROM nguoi_dung WHERE ma_nguoi_dung = $1 FOR UPDATE`,
      [hoaDon.ma_nguoi_dung]
    );
    if (uRows[0] && uRows[0].vai_tro === 'Customer') {
      customerRow = uRows[0];
    }
  }

  const rankDiscount = customerRow
    ? Math.round(subtotal * getRankInfo(customerRow.diem_tich_luy).discountRate)
    : 0;

  const phiShip = Number(hoaDon.phi_ship || 0);
  const beforePoints = Math.max(0, Math.round(subtotal * 1.1 + phiShip - couponDiscount - rankDiscount));

  // Cap used points so customer never over-spends past 0đ
  const requestedPoints = customerRow ? Number(hoaDon.diem_su_dung || 0) : 0;
  const maxUsablePoints = Math.min(
    customerRow ? Number(customerRow.diem_tich_luy || 0) : 0,
    Math.ceil(beforePoints / 10)
  );
  const validPointsUsed = Math.max(0, Math.min(requestedPoints, maxUsablePoints));
  const pointsDiscount = validPointsUsed * 10;

  const finalTotal = Math.max(0, beforePoints - pointsDiscount);
  const resolvedOrderType = hoaDon.loai_don_hang || (hoaDon.ma_ban ? 'Tại quán' : 'Mang đi');
  const resolvedOrderStatus =
    hoaDon.trang_thai_don_hang || (hoaDon.ma_ban ? 'Tại quán' : 'Hoàn thành');

  // 1. Update hoa_don with fresh, authoritative totals and order type
  const { rows: updatedRows } = await client.query(
    `UPDATE hoa_don
     SET trang_thai = 'Đã thanh toán',
         tong_tien = $2,
         loai_don_hang = $3,
         trang_thai_don_hang = $4,
         so_tien_giam = $5,
         giam_gia_rank = $6,
         diem_su_dung = $7
     WHERE ma_hoa_don = $1
     RETURNING *`,
    [
      maHoaDon,
      finalTotal,
      resolvedOrderType,
      resolvedOrderStatus,
      couponDiscount,
      rankDiscount,
      validPointsUsed,
    ]
  );

  // 2. Decrement coupon remaining count
  if (hoaDon.ma_khuyen_mai && couponDiscount > 0) {
    await client.query(
      `UPDATE khuyen_mai
       SET so_luong = GREATEST(so_luong - 1, 0)
       WHERE UPPER(code) = UPPER($1) AND so_luong > 0`,
      [hoaDon.ma_khuyen_mai]
    );
  }

  // 3. Loyalty points: subtract used points, add earned points (1 point per 1,000 VND) for Customers only
  if (customerRow) {
    const earnedPoints = Math.floor(finalTotal / 1000);
    await client.query(
      `UPDATE nguoi_dung
       SET diem_tich_luy = GREATEST(diem_tich_luy - $2, 0) + $3
       WHERE ma_nguoi_dung = $1`,
      [customerRow.ma_nguoi_dung, validPointsUsed, earnedPoints]
    );
  }

  // 4. Update table status if linked to a table
  if (hoaDon.ma_ban) {
    await client.query(`UPDATE ban SET trang_thai = $2 WHERE ma_ban = $1`, [
      hoaDon.ma_ban,
      tableNextStatus,
    ]);
  }

  // 5. Auto-deduct inventory ingredients based on dinh_muc
  for (const ct of details) {
    const { rows: recipes } = await client.query(
      `SELECT ma_nl, so_luong FROM dinh_muc WHERE ma_mon = $1`,
      [ct.ma_mon]
    );
    for (const dm of recipes) {
      const deductQty = Number(ct.so_luong || 0) * Number(dm.so_luong || 0);
      await client.query(
        `UPDATE nguyen_lieu
         SET so_luong_ton = ROUND((so_luong_ton - $2)::numeric, 4)::double precision
         WHERE ma_nl = $1`,
        [dm.ma_nl, deductQty]
      );
    }
  }

  return { hoaDon: updatedRows[0], alreadyPaid: false };
}
