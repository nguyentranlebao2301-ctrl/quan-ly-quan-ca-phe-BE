import { Router } from 'express';
import { query, withTransaction } from '../db/pool.js';
import { optionalAuth, requireRole } from '../middleware/auth.js';
import { getRankInfo } from '../utils/rank.js';
import { getHourlyFlashSale } from '../utils/flashSale.js';
import { finalizeOrderPayment } from '../utils/orderFinalize.js';

const router = Router();

async function findActiveCartOrder(client, { maBan, userId, guestSessionId }) {
  if (maBan && maBan > 0) {
    const { rows } = await client.query(
      `SELECT * FROM hoa_don
       WHERE ma_ban = $1 AND trang_thai = 'Chưa thanh toán'
       ORDER BY ngay_tao DESC LIMIT 1`,
      [maBan]
    );
    return rows[0] || null;
  }

  if (!userId && !guestSessionId) return null;

  const { rows } = await client.query(
    `SELECT * FROM hoa_don
     WHERE ma_ban IS NULL
       AND trang_thai = 'Chưa thanh toán'
       AND (trang_thai_don_hang IS NULL OR trang_thai_don_hang = '')
       AND (
         ($1::int IS NOT NULL AND ma_nguoi_dung = $1)
         OR ($2::text IS NOT NULL AND guest_session_id = $2)
       )
     ORDER BY ngay_tao DESC LIMIT 1`,
    [userId, guestSessionId]
  );
  return rows[0] || null;
}

async function getCartItems(maHoaDon) {
  const { rows } = await query(
    `SELECT ct.*, m.ten_mon, m.hinh_anh
     FROM chi_tiet_hoa_don ct
     JOIN mon m ON m.ma_mon = ct.ma_mon
     WHERE ct.ma_hoa_don = $1
     ORDER BY ct.ma_chi_tiet ASC`,
    [maHoaDon]
  );
  return rows.map((ct) => ({
    maChiTiet: ct.ma_chi_tiet,
    maMon: ct.ma_mon,
    tenMon: ct.ten_mon,
    hinhAnh: ct.hinh_anh || '',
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

async function cleanupEmptyOrderIfNeeded(client, maHoaDon) {
  const { rows: cnt } = await client.query(
    'SELECT COUNT(*)::int AS c FROM chi_tiet_hoa_don WHERE ma_hoa_don = $1',
    [maHoaDon]
  );
  if (cnt[0].c > 0) return false;

  const { rows: hdRows } = await client.query('SELECT * FROM hoa_don WHERE ma_hoa_don = $1', [
    maHoaDon,
  ]);
  const hd = hdRows[0];
  if (!hd || hd.trang_thai === 'Đã thanh toán') return false;

  const maBan = hd.ma_ban;
  await client.query('DELETE FROM hoa_don WHERE ma_hoa_don = $1', [maHoaDon]);

  if (maBan) {
    // Only reset table to Trống ('0') if no other unpaid bill exists on this table
    const { rows: other } = await client.query(
      `SELECT 1 FROM hoa_don WHERE ma_ban = $1 AND trang_thai = 'Chưa thanh toán' LIMIT 1`,
      [maBan]
    );
    if (other.length === 0) {
      await client.query(`UPDATE ban SET trang_thai = '0' WHERE ma_ban = $1`, [maBan]);
    }
  }
  return true;
}

// GET /api/orders/cart?maBan=0
router.get('/cart', optionalAuth, async (req, res, next) => {
  try {
    const maBan = Number(req.query.maBan) || 0;
    const userId = req.user?.ma_nguoi_dung || null;
    const guestSessionId = req.guestSessionId || null;

    const hoaDon = await findActiveCartOrder({ query }, { maBan, userId, guestSessionId });
    if (!hoaDon) {
      return res.json({ maHoaDon: null, maBan, items: [], subtotal: 0, totalCount: 0 });
    }

    const items = await getCartItems(hoaDon.ma_hoa_don);
    const subtotal = items.reduce((sum, i) => sum + i.donGia * i.soLuong, 0);
    const totalCount = items.reduce((sum, i) => sum + i.soLuong, 0);

    res.json({
      maHoaDon: hoaDon.ma_hoa_don,
      maBan: hoaDon.ma_ban || 0,
      items,
      subtotal,
      totalCount,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/orders/cart/add
router.post('/cart/add', optionalAuth, async (req, res, next) => {
  try {
    const {
      maMon,
      maBan = 0,
      size = 'S',
      duong = '100%',
      da = '100%',
      topping = '',
      quantity = 1,
    } = req.body;

    const qty = Math.max(1, Number(quantity) || 1);
    const tableId = Number(maBan) > 0 ? Number(maBan) : 0;
    const userId = req.user?.ma_nguoi_dung || null;
    const isCustomer = req.user?.vai_tro === 'Customer';
    const guestSessionId = req.guestSessionId || null;

    if (!tableId && !userId && !guestSessionId) {
      return res.status(400).json({ message: 'Thiếu định danh phiên giỏ hàng!' });
    }

    const { rows: activeMons } = await query(
      'SELECT * FROM mon WHERE trang_thai = TRUE ORDER BY ma_mon ASC'
    );
    const mon = activeMons.find((m) => m.ma_mon === Number(maMon));
    if (!mon) return res.status(404).json({ message: 'Món không tồn tại hoặc đã ngừng bán!' });

    // Authoritative server-side price calculation (supports live hourly Flash Sale -30%)
    const flashSale = getHourlyFlashSale(activeMons);
    const basePrice =
      flashSale && flashSale.maMon === mon.ma_mon ? flashSale.salePrice : Number(mon.gia);
    const sizeUpcharge = size === 'L' ? 10000 : size === 'M' ? 5000 : 0;
    const toppingList = topping
      ? topping
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean)
      : [];
    const toppingUpcharge = toppingList.length * 10000;
    const unitPrice = basePrice + sizeUpcharge + toppingUpcharge;

    // For POS table orders operated by Staff/Admin, don't bind staff's personal userId onto the customer's table bill
    const orderOwnerId = tableId > 0 && !isCustomer ? null : userId;

    const result = await withTransaction(async (client) => {
      if (tableId > 0) {
        const { rows: bRows } = await client.query('SELECT ma_ban FROM ban WHERE ma_ban = $1', [
          tableId,
        ]);
        if (!bRows[0]) {
          const err = new Error('Bàn không tồn tại!');
          err.status = 404;
          throw err;
        }
      }

      let hoaDon = await findActiveCartOrder(client, {
        maBan: tableId,
        userId,
        guestSessionId,
      });

      if (!hoaDon) {
        const { rows: created } = await client.query(
          `INSERT INTO hoa_don (ma_ban, trang_thai, tong_tien, loai_don_hang, ma_nguoi_dung, guest_session_id)
           VALUES ($1, 'Chưa thanh toán', 0, $2, $3, $4)
           RETURNING *`,
          [
            tableId > 0 ? tableId : null,
            tableId > 0 ? 'Tại quán' : null,
            orderOwnerId,
            tableId > 0 ? null : guestSessionId,
          ]
        );
        hoaDon = created[0];

        if (tableId > 0) {
          await client.query(`UPDATE ban SET trang_thai = '1' WHERE ma_ban = $1`, [tableId]);
        }
      }

      const labelTakeAway = tableId === 0 ? '[MANG ĐI / ONLINE] ' : '';
      const labelTopping = toppingList.length ? ` + Topping: ${toppingList.join(', ')}` : '';
      const ghiChu = `${labelTakeAway}Size: ${size}, Đá: ${da}, Đường: ${duong}${labelTopping}`;

      const { rows: existingDetail } = await client.query(
        `SELECT * FROM chi_tiet_hoa_don
         WHERE ma_hoa_don = $1 AND ma_mon = $2 AND size = $3 AND topping = $4 AND duong = $5 AND da = $6 AND trang_thai_mon = 0
         LIMIT 1`,
        [hoaDon.ma_hoa_don, mon.ma_mon, size, toppingList.join(', '), duong, da]
      );

      if (existingDetail[0]) {
        await client.query(
          `UPDATE chi_tiet_hoa_don
           SET so_luong = so_luong + $2, don_gia = $3
           WHERE ma_chi_tiet = $1`,
          [existingDetail[0].ma_chi_tiet, qty, unitPrice]
        );
      } else {
        await client.query(
          `INSERT INTO chi_tiet_hoa_don (ma_hoa_don, ma_mon, so_luong, don_gia, size, topping, duong, da, ghi_chu, trang_thai_mon)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0)`,
          [
            hoaDon.ma_hoa_don,
            mon.ma_mon,
            qty,
            unitPrice,
            size,
            toppingList.join(', '),
            duong,
            da,
            ghiChu,
          ]
        );
      }

      const { rows: countRows } = await client.query(
        'SELECT COALESCE(SUM(so_luong), 0)::int AS total FROM chi_tiet_hoa_don WHERE ma_hoa_don = $1',
        [hoaDon.ma_hoa_don]
      );

      return { maHoaDon: hoaDon.ma_hoa_don, totalCount: countRows[0].total };
    });

    const io = req.app.get('io');
    // Only notify kitchen immediately for Dine-in Table orders (online draft carts notify on /checkout)
    if (tableId > 0) {
      io?.emit('order:new', { maHoaDon: result.maHoaDon, maBan: tableId, tenMon: mon.ten_mon });
      io?.emit('table:updated');
    }

    res.json({
      success: true,
      message: `Đã thêm ${mon.ten_mon} vào giỏ!`,
      maHoaDon: result.maHoaDon,
      count: result.totalCount,
    });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/orders/cart/item/:maChiTiet
router.patch('/cart/item/:maChiTiet', optionalAuth, async (req, res, next) => {
  try {
    const id = Number(req.params.maChiTiet);
    const adjustment = Number(req.body.adjustment || 0);

    await withTransaction(async (client) => {
      const { rows } = await client.query('SELECT * FROM chi_tiet_hoa_don WHERE ma_chi_tiet = $1', [
        id,
      ]);
      if (!rows[0]) {
        const err = new Error('Không tìm thấy dòng món!');
        err.status = 404;
        throw err;
      }

      const maHoaDon = rows[0].ma_hoa_don;
      const nextQty = Number(rows[0].so_luong) + adjustment;
      if (nextQty <= 0) {
        await client.query('DELETE FROM chi_tiet_hoa_don WHERE ma_chi_tiet = $1', [id]);
        await cleanupEmptyOrderIfNeeded(client, maHoaDon);
      } else {
        await client.query('UPDATE chi_tiet_hoa_don SET so_luong = $2 WHERE ma_chi_tiet = $1', [
          id,
          nextQty,
        ]);
      }
    });

    req.app.get('io')?.emit('table:updated');
    req.app.get('io')?.emit('kitchen:updated');
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/orders/cart/item/:maChiTiet
router.delete('/cart/item/:maChiTiet', optionalAuth, async (req, res, next) => {
  try {
    const id = Number(req.params.maChiTiet);
    await withTransaction(async (client) => {
      const { rows } = await client.query(
        'DELETE FROM chi_tiet_hoa_don WHERE ma_chi_tiet = $1 RETURNING ma_hoa_don',
        [id]
      );
      if (rows[0]) {
        await cleanupEmptyOrderIfNeeded(client, rows[0].ma_hoa_don);
      }
    });

    req.app.get('io')?.emit('table:updated');
    req.app.get('io')?.emit('kitchen:updated');
    res.json({ success: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/orders/checkout - Chốt đơn (Tại quán / Mang đi / Giao hàng)
router.post('/checkout', optionalAuth, async (req, res, next) => {
  try {
    const {
      maBan = 0,
      attachTableId = 0,
      loaiDonHang = 'Mang đi',
      diaChi = '',
      soDienThoai = '',
      phiShip = 0,
      maKhuyenMai = '',
      diemSuDung = 0,
      payImmediately = false,
    } = req.body;

    const tableId = Number(maBan) > 0 ? Number(maBan) : 0;
    const requestedTableAttach = Number(attachTableId) > 0 ? Number(attachTableId) : 0;
    const userId = req.user?.ma_nguoi_dung || null;
    const isCustomer = req.user?.vai_tro === 'Customer';
    const guestSessionId = req.guestSessionId || null;

    // Prevent switching an active table's order into Delivery/Takeaway
    const finalOrderType = tableId > 0 ? 'Tại quán' : loaiDonHang;

    if (finalOrderType === 'Giao hàng' && !diaChi.trim()) {
      return res.status(400).json({ message: 'Vui lòng nhập địa chỉ giao hàng!' });
    }

    const result = await withTransaction(async (client) => {
      const hoaDon = await findActiveCartOrder(client, {
        maBan: tableId,
        userId,
        guestSessionId,
      });

      if (!hoaDon) {
        const err = new Error('Giỏ hàng đang trống!');
        err.status = 400;
        throw err;
      }

      const { rows: details } = await client.query(
        'SELECT * FROM chi_tiet_hoa_don WHERE ma_hoa_don = $1',
        [hoaDon.ma_hoa_don]
      );
      if (details.length === 0) {
        const err = new Error('Giỏ hàng chưa có món nào!');
        err.status = 400;
        throw err;
      }

      // If customer selected "Tại quán" from online cart and picked an empty table, bind it now
      let boundTableId = hoaDon.ma_ban;
      if (!boundTableId && finalOrderType === 'Tại quán' && requestedTableAttach > 0) {
        const { rows: bRows } = await client.query(
          `SELECT * FROM ban WHERE ma_ban = $1 FOR UPDATE`,
          [requestedTableAttach]
        );
        if (!bRows[0] || bRows[0].trang_thai !== '0') {
          const err = new Error('Bàn bạn chọn hiện không còn trống!');
          err.status = 400;
          throw err;
        }
        boundTableId = requestedTableAttach;
        await client.query(`UPDATE ban SET trang_thai = '1' WHERE ma_ban = $1`, [boundTableId]);
      }

      const subtotal = details.reduce(
        (sum, ct) => sum + Number(ct.don_gia || 0) * Number(ct.so_luong || 0),
        0
      );

      // Strict server-side coupon verification (returns 400 if user submitted an invalid/ineligible code)
      let couponDiscount = 0;
      let appliedCode = null;
      if (maKhuyenMai && maKhuyenMai.trim()) {
        const { rows: kmRows } = await client.query(
          `SELECT * FROM khuyen_mai WHERE UPPER(code) = UPPER($1) AND is_active = TRUE`,
          [maKhuyenMai.trim()]
        );
        const km = kmRows[0];
        const now = new Date();
        if (!km) {
          const err = new Error('Mã khuyến mãi không tồn tại hoặc đã bị tắt!');
          err.status = 400;
          throw err;
        }
        if (km.ngay_bat_dau && new Date(km.ngay_bat_dau) > now) {
          const err = new Error('Mã khuyến mãi chưa tới ngày áp dụng!');
          err.status = 400;
          throw err;
        }
        if (km.ngay_ket_thuc && new Date(km.ngay_ket_thuc) < now) {
          const err = new Error('Mã khuyến mãi đã hết hạn sử dụng!');
          err.status = 400;
          throw err;
        }
        if (Number(km.so_luong) <= 0) {
          const err = new Error('Mã khuyến mãi đã hết lượt sử dụng!');
          err.status = 400;
          throw err;
        }
        if (subtotal < Number(km.gia_tri_don_hang_toi_thieu || 0)) {
          const err = new Error(
            `Mã ${km.code} yêu cầu đơn tối thiểu ${Number(km.gia_tri_don_hang_toi_thieu).toLocaleString('vi-VN')}đ!`
          );
          err.status = 400;
          throw err;
        }

        appliedCode = km.code;
        couponDiscount =
          km.loai_giam_gia === 'PhanTram'
            ? Math.round((subtotal * Number(km.gia_tri)) / 100)
            : Number(km.gia_tri);
      }

      // Loyalty rank & points apply ONLY for Customer accounts (never Staff POS accounts!)
      let rankDiscount = 0;
      let validPointsUsed = 0;
      const shippingFee = finalOrderType === 'Giao hàng' ? Number(phiShip) || 15000 : 0;

      if (isCustomer && req.user) {
        const rank = getRankInfo(req.user.diem_tich_luy);
        rankDiscount = Math.round(subtotal * rank.discountRate);
        const beforePoints = Math.max(
          0,
          Math.round(subtotal * 1.1 + shippingFee - couponDiscount - rankDiscount)
        );
        const maxNeeded = Math.ceil(beforePoints / 10);
        validPointsUsed = Math.max(
          0,
          Math.min(Number(diemSuDung) || 0, req.user.diem_tich_luy, maxNeeded)
        );
      }

      const pointsDiscount = validPointsUsed * 10;
      const finalTotal = Math.max(
        0,
        Math.round(subtotal * 1.1 + shippingFee - couponDiscount - pointsDiscount - rankDiscount)
      );

      const trangThaiDonHang =
        finalOrderType === 'Giao hàng' ? 'Mới đặt' : boundTableId ? 'Tại quán' : 'Mang đi';

      const ownerForBill = boundTableId && !isCustomer ? null : userId;

      const { rows: updated } = await client.query(
        `UPDATE hoa_don
         SET ma_ban = $2,
             loai_don_hang = $3,
             dia_chi_giao_hang = $4,
             so_dien_thoai = $5,
             phi_ship = $6,
             ma_khuyen_mai = $7,
             so_tien_giam = $8,
             diem_su_dung = $9,
             giam_gia_rank = $10,
             trang_thai_don_hang = $11,
             tong_tien = $12,
             ma_nguoi_dung = COALESCE(ma_nguoi_dung, $13),
             guest_session_id = COALESCE(guest_session_id, $14)
         WHERE ma_hoa_don = $1
         RETURNING *`,
        [
          hoaDon.ma_hoa_don,
          boundTableId,
          finalOrderType,
          diaChi.trim() || null,
          soDienThoai.trim() || null,
          shippingFee,
          appliedCode,
          couponDiscount,
          validPointsUsed,
          rankDiscount,
          trangThaiDonHang,
          finalTotal,
          ownerForBill,
          boundTableId ? null : guestSessionId,
        ]
      );

      let finalized = updated[0];
      if (payImmediately) {
        const paidRes = await finalizeOrderPayment(client, hoaDon.ma_hoa_don, {
          tableNextStatus: boundTableId ? '2' : '0',
        });
        finalized = paidRes.hoaDon;
      }

      return finalized;
    });

    const io = req.app.get('io');
    io?.emit('order:new', { maHoaDon: result.ma_hoa_don, loaiDonHang: result.loai_don_hang });
    io?.emit('kitchen:updated');
    io?.emit('table:updated');

    res.json({
      message: 'Đặt hàng thành công!',
      order: {
        maHoaDon: result.ma_hoa_don,
        maBan: result.ma_ban,
        loaiDonHang: result.loai_don_hang,
        trangThai: result.trang_thai,
        trangThaiDonHang: result.trang_thai_don_hang,
        tongTien: Number(result.tong_tien),
        soTienGiam: Number(result.so_tien_giam),
        giamGiaRank: Number(result.giam_gia_rank),
        diemSuDung: Number(result.diem_su_dung),
        phiShip: Number(result.phi_ship),
      },
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/orders/:id/confirm-payment - Verified owner/guest or Staff/Admin
router.post('/:id/confirm-payment', optionalAuth, async (req, res, next) => {
  try {
    const maHoaDon = Number(req.params.id);
    const { rows: hdRows } = await query('SELECT * FROM hoa_don WHERE ma_hoa_don = $1', [maHoaDon]);
    const hd = hdRows[0];
    if (!hd) return res.status(404).json({ message: 'Không tìm thấy hóa đơn!' });

    const isStaff = req.user && ['Admin', 'Employee'].includes(req.user.vai_tro);
    const isOwner =
      (req.user && hd.ma_nguoi_dung === req.user.ma_nguoi_dung) ||
      (req.guestSessionId && hd.guest_session_id === req.guestSessionId);
    if (!isStaff && !isOwner) {
      return res.status(403).json({ message: 'Bạn không có quyền xác nhận thanh toán đơn này!' });
    }

    const result = await withTransaction(async (client) => {
      return finalizeOrderPayment(client, maHoaDon, {
        tableNextStatus: hd.ma_ban ? '2' : '0',
      });
    });

    req.app.get('io')?.emit('table:updated');
    req.app.get('io')?.emit('order:status', {
      maHoaDon,
      trangThai: 'Đã thanh toán',
    });

    res.json({
      message: 'Xác nhận thanh toán & tự động trừ kho thành công!',
      order: result.hoaDon,
    });
  } catch (err) {
    next(err);
  }
});

// POST /api/orders/:id/cancel - Khách tự hủy đơn Giao hàng khi vẫn đang "Mới đặt" & chưa thanh toán
router.post('/:id/cancel', optionalAuth, async (req, res, next) => {
  try {
    const maHoaDon = Number(req.params.id);
    const { rows } = await query('SELECT * FROM hoa_don WHERE ma_hoa_don = $1', [maHoaDon]);
    const hd = rows[0];
    if (!hd) return res.status(404).json({ message: 'Không tìm thấy đơn hàng!' });

    const isStaff = req.user && ['Admin', 'Employee'].includes(req.user.vai_tro);
    const isOwner =
      (req.user && hd.ma_nguoi_dung === req.user.ma_nguoi_dung) ||
      (req.guestSessionId && hd.guest_session_id === req.guestSessionId);
    if (!isStaff && !isOwner) {
      return res.status(403).json({ message: 'Bạn không có quyền hủy đơn hàng này!' });
    }

    if (hd.trang_thai === 'Đã thanh toán') {
      return res.status(400).json({ message: 'Đơn đã thanh toán không thể tự hủy!' });
    }
    if (!isStaff && hd.trang_thai_don_hang !== 'Mới đặt') {
      return res.status(400).json({ message: 'Chỉ có thể hủy đơn khi đang ở trạng thái Mới đặt!' });
    }

    await query(`UPDATE hoa_don SET trang_thai_don_hang = 'Đã hủy' WHERE ma_hoa_don = $1`, [
      maHoaDon,
    ]);

    req.app.get('io')?.emit('order:status', { maHoaDon, trangThaiDonHang: 'Đã hủy' });
    req.app.get('io')?.emit('kitchen:updated');
    res.json({ message: `Đã hủy đơn #${maHoaDon}!` });
  } catch (err) {
    next(err);
  }
});

// GET /api/orders/my - Lịch sử đơn hàng của khách
router.get('/my', optionalAuth, async (req, res, next) => {
  try {
    const userId = req.user?.ma_nguoi_dung || null;
    const guestSessionId = req.guestSessionId || null;
    if (!userId && !guestSessionId) return res.json([]);

    const { rows } = await query(
      `SELECT hd.*, b.ten_ban
       FROM hoa_don hd
       LEFT JOIN ban b ON b.ma_ban = hd.ma_ban
       WHERE hd.trang_thai_don_hang IS NOT NULL
         AND hd.trang_thai_don_hang <> ''
         AND (
           ($1::int IS NOT NULL AND hd.ma_nguoi_dung = $1)
           OR ($2::text IS NOT NULL AND hd.guest_session_id = $2)
         )
       ORDER BY hd.ngay_tao DESC
       LIMIT 50`,
      [userId, guestSessionId]
    );

    const orders = await Promise.all(
      rows.map(async (hd) => ({
        maHoaDon: hd.ma_hoa_don,
        maBan: hd.ma_ban,
        tenBan: hd.ten_ban || null,
        ngayTao: hd.ngay_tao,
        trangThai: hd.trang_thai,
        tongTien: Number(hd.tong_tien || 0),
        loaiDonHang: hd.loai_don_hang,
        diaChiGiaoHang: hd.dia_chi_giao_hang,
        soDienThoai: hd.so_dien_thoai,
        phiShip: Number(hd.phi_ship || 0),
        trangThaiDonHang: hd.trang_thai_don_hang,
        maKhuyenMai: hd.ma_khuyen_mai,
        soTienGiam: Number(hd.so_tien_giam || 0),
        diemSuDung: Number(hd.diem_su_dung || 0),
        giamGiaRank: Number(hd.giam_gia_rank || 0),
        items: await getCartItems(hd.ma_hoa_don),
      }))
    );

    res.json(orders);
  } catch (err) {
    next(err);
  }
});

// GET /api/orders/manage - Danh sách đơn Giao hàng cho Admin/Employee
router.get('/manage', requireRole('Admin', 'Employee'), async (req, res, next) => {
  try {
    const { status = '' } = req.query;
    const params = [];
    let where = `WHERE hd.loai_don_hang = 'Giao hàng'`;
    if (status) {
      params.push(status);
      where += ` AND hd.trang_thai_don_hang = $1`;
    }

    const { rows } = await query(
      `SELECT hd.*, nd.ten_dang_nhap
       FROM hoa_don hd
       LEFT JOIN nguoi_dung nd ON nd.ma_nguoi_dung = hd.ma_nguoi_dung
       ${where}
       ORDER BY hd.ngay_tao DESC
       LIMIT 100`,
      params
    );

    const orders = await Promise.all(
      rows.map(async (hd) => ({
        maHoaDon: hd.ma_hoa_don,
        ngayTao: hd.ngay_tao,
        trangThai: hd.trang_thai,
        tongTien: Number(hd.tong_tien || 0),
        loaiDonHang: hd.loai_don_hang,
        diaChiGiaoHang: hd.dia_chi_giao_hang,
        soDienThoai: hd.so_dien_thoai,
        phiShip: Number(hd.phi_ship || 0),
        trangThaiDonHang: hd.trang_thai_don_hang,
        tenKhach: hd.ten_dang_nhap || 'Khách vãng lai',
        items: await getCartItems(hd.ma_hoa_don),
      }))
    );

    res.json(orders);
  } catch (err) {
    next(err);
  }
});

// GET /api/orders/manage/new-count
router.get('/manage/new-count', requireRole('Admin', 'Employee'), async (_req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT COUNT(*)::int AS count
       FROM hoa_don
       WHERE loai_don_hang = 'Giao hàng' AND trang_thai_don_hang = 'Mới đặt'`
    );
    res.json({ count: rows[0].count });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/orders/:id/status - Admin/Employee cập nhật trạng thái đơn giao hàng
router.patch('/:id/status', requireRole('Admin', 'Employee'), async (req, res, next) => {
  try {
    const maHoaDon = Number(req.params.id);
    const { trangThaiMoi } = req.body;
    const allowed = ['Mới đặt', 'Đang giao', 'Hoàn thành', 'Đã hủy'];
    if (!allowed.includes(trangThaiMoi)) {
      return res.status(400).json({ message: 'Trạng thái đơn hàng không hợp lệ!' });
    }

    await withTransaction(async (client) => {
      const { rows } = await client.query('SELECT * FROM hoa_don WHERE ma_hoa_don = $1 FOR UPDATE', [
        maHoaDon,
      ]);
      if (!rows[0]) {
        const err = new Error('Không tìm thấy đơn hàng!');
        err.status = 404;
        throw err;
      }

      if (rows[0].trang_thai_don_hang === 'Đã hủy' && trangThaiMoi !== 'Đã hủy') {
        const err = new Error('Không thể khôi phục đơn đã hủy!');
        err.status = 400;
        throw err;
      }

      await client.query(`UPDATE hoa_don SET trang_thai_don_hang = $2 WHERE ma_hoa_don = $1`, [
        maHoaDon,
        trangThaiMoi,
      ]);

      if (trangThaiMoi === 'Hoàn thành' && rows[0].trang_thai !== 'Đã thanh toán') {
        await finalizeOrderPayment(client, maHoaDon);
      }
    });

    req.app.get('io')?.emit('order:status', { maHoaDon, trangThaiDonHang: trangThaiMoi });
    if (trangThaiMoi === 'Đã hủy') req.app.get('io')?.emit('kitchen:updated');
    res.json({ message: `Đã cập nhật đơn #${maHoaDon} sang "${trangThaiMoi}"!` });
  } catch (err) {
    next(err);
  }
});

// GET /api/orders/:id - Chi tiết 1 hóa đơn
router.get('/:id', optionalAuth, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (Number.isNaN(id)) return res.status(400).json({ message: 'Mã hóa đơn không hợp lệ!' });

    const { rows } = await query(
      `SELECT hd.*, b.ten_ban, nd.ten_dang_nhap
       FROM hoa_don hd
       LEFT JOIN ban b ON b.ma_ban = hd.ma_ban
       LEFT JOIN nguoi_dung nd ON nd.ma_nguoi_dung = hd.ma_nguoi_dung
       WHERE hd.ma_hoa_don = $1`,
      [id]
    );
    const hd = rows[0];
    if (!hd) return res.status(404).json({ message: 'Không tìm thấy hóa đơn!' });

    const isStaff = req.user && ['Admin', 'Employee'].includes(req.user.vai_tro);
    const isOwner =
      (req.user && hd.ma_nguoi_dung === req.user.ma_nguoi_dung) ||
      (req.guestSessionId && hd.guest_session_id === req.guestSessionId);

    if (!isStaff && !isOwner) {
      return res.status(403).json({ message: 'Bạn không có quyền xem đơn hàng này!' });
    }

    const items = await getCartItems(hd.ma_hoa_don);
    res.json({
      maHoaDon: hd.ma_hoa_don,
      maBan: hd.ma_ban,
      tenBan: hd.ten_ban || null,
      tenKhach: hd.ten_dang_nhap || 'Khách vãng lai',
      ngayTao: hd.ngay_tao,
      trangThai: hd.trang_thai,
      tongTien: Number(hd.tong_tien || 0),
      loaiDonHang: hd.loai_don_hang,
      diaChiGiaoHang: hd.dia_chi_giao_hang,
      soDienThoai: hd.so_dien_thoai,
      phiShip: Number(hd.phi_ship || 0),
      trangThaiDonHang: hd.trang_thai_don_hang,
      maKhuyenMai: hd.ma_khuyen_mai,
      soTienGiam: Number(hd.so_tien_giam || 0),
      diemSuDung: Number(hd.diem_su_dung || 0),
      giamGiaRank: Number(hd.giam_gia_rank || 0),
      items,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
