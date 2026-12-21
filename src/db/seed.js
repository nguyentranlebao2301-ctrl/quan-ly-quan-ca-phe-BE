import bcrypt from 'bcryptjs';
import path from 'path';
import { fileURLToPath } from 'url';
import { pool, withTransaction } from './pool.js';

export const MIN_ADMIN_PASSWORD_LENGTH = 8;

export function resolveSeedAdminPassword(env = process.env) {
  const envPassword = env.SEED_ADMIN_PASSWORD;
  if (typeof envPassword === 'string' && envPassword.trim().length > 0) {
    if (envPassword.length < MIN_ADMIN_PASSWORD_LENGTH) {
      throw new Error(
        `SEED_ADMIN_PASSWORD phải có ít nhất ${MIN_ADMIN_PASSWORD_LENGTH} ký tự.`
      );
    }
    return envPassword;
  }

  if (env.NODE_ENV === 'production') {
    throw new Error(
      'Thiếu biến môi trường SEED_ADMIN_PASSWORD khi chạy seed ở môi trường production.'
    );
  }

  return 'admin123';
}

export async function seed() {
  const isProduction = process.env.NODE_ENV === 'production';
  console.log('🌱 Đang nạp dữ liệu mẫu Aura Cafe lên Neon...');

  try {
    const adminPassword = resolveSeedAdminPassword(process.env);
    const hasCustomAdminPassword =
      typeof process.env.SEED_ADMIN_PASSWORD === 'string' &&
      process.env.SEED_ADMIN_PASSWORD.trim().length > 0;

    await withTransaction(async (client) => {
      // 1. Tài khoản Admin đầu tiên (chỉ tạo bằng seed) & tài khoản mẫu cho môi trường dev
      const adminHash = await bcrypt.hash(adminPassword, 10);

      const users = [
        ['admin', adminHash, 'admin@auracafe.vn', '0901000001', '123 Nguyễn Huệ, Q.1, TP.HCM', 'Admin', 18000],
      ];

      if (!isProduction) {
        const staffHash = await bcrypt.hash('staff123', 10);
        const userHash = await bcrypt.hash('123456', 10);
        users.push(
          ['nhanvien', staffHash, 'staff@auracafe.vn', '0901000002', '45 Lê Lợi, Q.1, TP.HCM', 'Employee', 2500],
          ['khachhang', userHash, 'khach@auracafe.vn', '0909123456', '88 Pasteur, Q.1, TP.HCM', 'Customer', 6200]
        );
      }

      for (const u of users) {
        await client.query(
          `INSERT INTO nguoi_dung (ten_dang_nhap, mat_khau, email, so_dien_thoai, dia_chi, vai_tro, diem_tich_luy)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (ten_dang_nhap) DO NOTHING`,
          u
        );
      }

      // 2. Loại món
      const categories = ['Cà Phê', 'Trà Trái Cây', 'Đá Xay & Matcha', 'Bánh Ngọt'];
      for (const name of categories) {
        await client.query(
          `INSERT INTO loai_mon (ten_loai) VALUES ($1) ON CONFLICT (ten_loai) DO NOTHING`,
          [name]
        );
      }

      const { rows: catRows } = await client.query('SELECT ma_loai, ten_loai FROM loai_mon');
      const catMap = Object.fromEntries(catRows.map((c) => [c.ten_loai, c.ma_loai]));

      // 3. Thực đơn mẫu (dùng ảnh có sẵn từ bản cũ)
      const { rows: existingMons } = await client.query('SELECT COUNT(*)::int AS cnt FROM mon');
      if (existingMons[0].cnt === 0) {
        const drinks = [
          ['Cà Phê Đen Đá', 29000, catMap['Cà Phê'], '044b3f72-2648-40b3-b45b-e65e6c70c6e1.png', 'Robusta rang mộc đậm đà nguyên bản Tây Nguyên, hậu vị thanh ngọt.'],
          ['Cà Phê Sữa Đá', 35000, catMap['Cà Phê'], '0a6c3563-6021-497d-bd0e-668a6f2de48c.png', 'Cà phê phin truyền thống hòa quyện sữa đặc thơm béo chuẩn gu Việt.'],
          ['Bạc Xỉu Kem Muối', 42000, catMap['Cà Phê'], '0e4a7ac9-b4ed-49f2-8582-68bba56772f0.png', 'Sữa tươi béo mịn điểm xuyết lớp kem muối mặn nhẹ và espresso thơm nồng.'],
          ['Latte Hạnh Nhân', 49000, catMap['Cà Phê'], '2b750af3-9d57-4f68-ab0b-4d6f0321d8ac.png', 'Espresso Arabica Đà Lạt kết hợp sữa tươi đánh bọt mịn và syrup hạnh nhân.'],
          ['Cappuccino Ý', 49000, catMap['Cà Phê'], '365effcd-8b85-41b7-9ec5-165159a6d452.png', 'Cân bằng hoàn hảo giữa espresso, sữa nóng và lớp micro-foam bồng bềnh.'],
          ['Cold Brew Cam Sả', 52000, catMap['Cà Phê'], '5403ca19-05d5-46a6-a1bb-98dc51fb4612.png', 'Cà phê ủ lạnh 18 giờ thanh mát kết hợp cam vàng tươi và hương sả dịu nhẹ.'],
          ['Trà Đào Cam Sả', 45000, catMap['Trà Trái Cây'], '54f65e38-8152-4890-b443-588ce7978621.png', 'Trà đen ủ mới cùng miếng đào ngâm giòn ngọt, cam tươi và sả thơm.'],
          ['Trà Vải Hoa Hồng', 48000, catMap['Trà Trái Cây'], '5cf4f713-d820-4517-b028-5350ec3db1ed.png', 'Hương hoa hồng dịu nhẹ hòa quyện vải thiều mọng nước giải nhiệt cực đã.'],
          ['Trà Sen Vàng Kem Cheese', 52000, catMap['Trà Trái Cây'], '62d56e2f-5c62-45ac-bc3a-79a379e0900e.png', 'Trà Oolong thượng hạng, hạt sen bùi thơm phủ lớp kem cheese mặn béo.'],
          ['Matcha Latte Uji', 55000, catMap['Đá Xay & Matcha'], '88f52906-dac0-4bb3-8d14-0d37506080a8.png', 'Bột matcha Nhật Bản nguyên chất đánh tay cùng sữa tươi thanh ngọt.'],
          ['Chocolate Đá Xay', 58000, catMap['Đá Xay & Matcha'], '96682dd5-0971-4aec-9f8a-37b26257c01e.jpg', 'Socola Bỉ đậm vị xay mịn cùng đá và lớp kem tươi whipping béo ngậy.'],
          ['Croissant Bơ Pháp', 38000, catMap['Bánh Ngọt'], '97a8ad63-4bf4-403b-9646-26de2254f612.png', 'Bánh sừng bò nghìn lớp nướng giòn rụm mỗi sáng với bơ Pháp cao cấp.'],
          ['Tiramisu Cà Phê', 45000, catMap['Bánh Ngọt'], 'd8850def-bdd7-48e2-b7f8-19bca7695d3f.png', 'Kem phô mai Mascarpone béo mịn thấm đẫm hương espresso và cacao.'],
        ];

        for (const d of drinks) {
          await client.query(
            `INSERT INTO mon (ten_mon, gia, ma_loai, hinh_anh, mo_ta, trang_thai)
             VALUES ($1, $2, $3, $4, $5, TRUE)`,
            d
          );
        }
      }

      // 4. Bàn (10 bàn)
      for (let i = 1; i <= 10; i++) {
        await client.query(
          `INSERT INTO ban (ten_ban, trang_thai) VALUES ($1, '0') ON CONFLICT (ten_ban) DO NOTHING`,
          [`Bàn ${String(i).padStart(2, '0')}`]
        );
      }

      // 5. Nguyên liệu kho
      const ingredients = [
        ['Hạt Cà Phê Robusta/Arabica', 25, 'Kg'],
        ['Sữa Tươi Thanh Trùng', 40, 'Lít'],
        ['Sữa Đặc Ngôi Sao', 30, 'Lon'],
        ['Trà Đen / Oolong Lá', 12, 'Kg'],
        ['Đào Ngâm Hộp', 20, 'Hộp'],
        ['Bột Matcha Nhật Bản', 5, 'Kg'],
        ['Đường Nước Pha Chế', 35, 'Lít'],
        ['Kem Cheese / Whipping', 15, 'Lít'],
      ];
      for (const ing of ingredients) {
        await client.query(
          `INSERT INTO nguyen_lieu (ten_nl, so_luong_ton, don_vi_tinh)
           VALUES ($1, $2, $3) ON CONFLICT (ten_nl) DO NOTHING`,
          ing
        );
      }

      // 6. Định mức (Công thức pha chế mẫu cho vài món đầu)
      const { rows: monRows } = await client.query('SELECT ma_mon, ten_mon FROM mon');
      const { rows: nlRows } = await client.query('SELECT ma_nl, ten_nl FROM nguyen_lieu');
      const monByName = Object.fromEntries(monRows.map((m) => [m.ten_mon, m.ma_mon]));
      const nlByName = Object.fromEntries(nlRows.map((n) => [n.ten_nl, n.ma_nl]));

      const recipes = [
        ['Cà Phê Đen Đá', 'Hạt Cà Phê Robusta/Arabica', 0.025],
        ['Cà Phê Đen Đá', 'Đường Nước Pha Chế', 0.02],
        ['Cà Phê Sữa Đá', 'Hạt Cà Phê Robusta/Arabica', 0.025],
        ['Cà Phê Sữa Đá', 'Sữa Đặc Ngôi Sao', 0.1],
        ['Bạc Xỉu Kem Muối', 'Hạt Cà Phê Robusta/Arabica', 0.018],
        ['Bạc Xỉu Kem Muối', 'Sữa Tươi Thanh Trùng', 0.12],
        ['Bạc Xỉu Kem Muối', 'Kem Cheese / Whipping', 0.04],
        ['Trà Đào Cam Sả', 'Trà Đen / Oolong Lá', 0.015],
        ['Trà Đào Cam Sả', 'Đào Ngâm Hộp', 0.15],
        ['Matcha Latte Uji', 'Bột Matcha Nhật Bản', 0.01],
        ['Matcha Latte Uji', 'Sữa Tươi Thanh Trùng', 0.18],
      ];

      for (const [mName, nlName, qty] of recipes) {
        if (monByName[mName] && nlByName[nlName]) {
          await client.query(
            `INSERT INTO dinh_muc (ma_mon, ma_nl, so_luong)
             VALUES ($1, $2, $3) ON CONFLICT (ma_mon, ma_nl) DO NOTHING`,
            [monByName[mName], nlByName[nlName], qty]
          );
        }
      }

      // 7. Mã khuyến mãi mẫu
      const now = new Date();
      const nextYear = new Date(now.getFullYear() + 1, now.getMonth(), now.getDate());
      const coupons = [
        ['AURA10', 'Giảm 10% cho mọi đơn hàng từ 50.000đ', 'PhanTram', 10, 50000, now, nextYear, 200, true],
        ['WELCOME20K', 'Giảm trực tiếp 20.000đ cho đơn từ 100.000đ', 'TienMat', 20000, 100000, now, nextYear, 100, true],
        ['FREESHIP15', 'Hỗ trợ giảm 15.000đ phí giao hàng', 'TienMat', 15000, 60000, now, nextYear, 150, true],
      ];
      for (const c of coupons) {
        await client.query(
          `INSERT INTO khuyen_mai (code, mo_ta, loai_giam_gia, gia_tri, gia_tri_don_hang_toi_thieu, ngay_bat_dau, ngay_ket_thuc, so_luong, is_active)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (code) DO NOTHING`,
          c
        );
      }

      // 8. Đánh giá mẫu & Hóa đơn mẫu 7 ngày gần nhất để Dashboard & Best Sellers sống động ngay
      const { rows: existingOrders } = await client.query('SELECT COUNT(*)::int AS cnt FROM hoa_don');
      if (existingOrders[0].cnt === 0 && monRows.length >= 6) {
        const { rows: customerRows } = await client.query(
          `SELECT ma_nguoi_dung FROM nguoi_dung WHERE ten_dang_nhap = 'khachhang'`
        );
        const customerId = customerRows[0]?.ma_nguoi_dung || null;

        const sampleReviews = [
          [customerId, monRows[1].ma_mon, 5, 'Cà phê sữa đá siêu đậm vị, thơm nức mũi!'],
          [customerId, monRows[2].ma_mon, 5, 'Lớp kem muối béo mặn vừa phải, uống ghiền luôn.'],
          [customerId, monRows[6].ma_mon, 4, 'Trà đào thanh mát, miếng đào giòn ngon.'],
        ];
        if (customerId) {
          for (const r of sampleReviews) {
            await client.query(
              `INSERT INTO danh_gia (ma_nguoi_dung, ma_mon, so_sao, noi_dung) VALUES ($1, $2, $3, $4)`,
              r
            );
          }
        }

        // Tạo 7 hóa đơn đã thanh toán rải đều 7 ngày gần đây + 1 đơn giao hàng đang chờ duyệt
        const { rows: banRows } = await client.query('SELECT ma_ban FROM ban ORDER BY ma_ban LIMIT 4');
        for (let dayOffset = 6; dayOffset >= 0; dayOffset--) {
          const orderDate = new Date();
          orderDate.setDate(orderDate.getDate() - dayOffset);
          orderDate.setHours(10 + (dayOffset % 8), 15, 0, 0);

          const m1 = monRows[dayOffset % monRows.length];
          const m2 = monRows[(dayOffset + 2) % monRows.length];
          const { rows: mPrices } = await client.query(
            'SELECT ma_mon, gia FROM mon WHERE ma_mon IN ($1, $2)',
            [m1.ma_mon, m2.ma_mon]
          );
          const p1 = mPrices.find((x) => x.ma_mon === m1.ma_mon)?.gia || 40000;
          const p2 = mPrices.find((x) => x.ma_mon === m2.ma_mon)?.gia || 45000;
          const total = Math.round((p1 * 2 + p2) * 1.1);

          const isDelivery = dayOffset % 2 === 0;
          const { rows: hdRows } = await client.query(
            `INSERT INTO hoa_don (ma_ban, ngay_tao, trang_thai, tong_tien, loai_don_hang, dia_chi_giao_hang, phi_ship, trang_thai_don_hang, ma_nguoi_dung)
             VALUES ($1, $2, 'Đã thanh toán', $3, $4, $5, $6, $7, $8)
             RETURNING ma_hoa_don`,
            [
              isDelivery ? null : banRows[dayOffset % banRows.length]?.ma_ban || null,
              orderDate,
              total + (isDelivery ? 15000 : 0),
              isDelivery ? 'Giao hàng' : 'Tại quán',
              isDelivery ? '88 Pasteur, Q.1, TP.HCM' : null,
              isDelivery ? 15000 : 0,
              isDelivery ? 'Hoàn thành' : 'Tại quán',
              customerId,
            ]
          );

          const hdId = hdRows[0].ma_hoa_don;
          await client.query(
            `INSERT INTO chi_tiet_hoa_don (ma_hoa_don, ma_mon, so_luong, don_gia, size, duong, da, trang_thai_mon, ghi_chu)
             VALUES ($1, $2, 2, $3, 'M', '70%', '100%', 2, 'Size: M, Đá: 100%, Đường: 70%'),
                    ($1, $4, 1, $5, 'L', '100%', '50%', 2, 'Size: L, Đá: 50%, Đường: 100%')`,
            [hdId, m1.ma_mon, p1, m2.ma_mon, p2]
          );
        }

        // 1 đơn giao hàng mẫu đang ở trạng thái "Đang giao" để test GPS / Quản lý đơn ngay
        const { rows: deliveryRows } = await client.query(
          `INSERT INTO hoa_don (ma_ban, trang_thai, tong_tien, loai_don_hang, dia_chi_giao_hang, so_dien_thoai, phi_ship, trang_thai_don_hang, ma_nguoi_dung)
           VALUES (NULL, 'Chưa thanh toán', 120000, 'Giao hàng', 'Bitexco Financial Tower, Q.1, TP.HCM', '0909123456', 15000, 'Đang giao', $1)
           RETURNING ma_hoa_don`,
          [customerId]
        );
        await client.query(
          `INSERT INTO chi_tiet_hoa_don (ma_hoa_don, ma_mon, so_luong, don_gia, size, topping, duong, da, trang_thai_mon, ghi_chu)
           VALUES ($1, $2, 2, 45000, 'M', 'Trân châu trắng', '70%', '100%', 0, '[GIAO HÀNG] Size: M, Đá: 100%, Đường: 70% + Topping: Trân châu trắng')`,
          [deliveryRows[0].ma_hoa_don, monRows[6].ma_mon]
        );
      }
    });

    console.log('✅ Nạp dữ liệu mẫu thành công!');
    if (isProduction) {
      console.log('   👤 Admin:    admin (mật khẩu lấy từ SEED_ADMIN_PASSWORD)');
    } else {
      console.log(
        `   👤 Admin:    admin / ${
          hasCustomAdminPassword ? '(mật khẩu lấy từ SEED_ADMIN_PASSWORD)' : 'admin123'
        }`
      );
      console.log('   👤 Staff:    nhanvien / staff123 (chỉ dùng cho môi trường dev)');
      console.log('   👤 Customer: khachhang / 123456 (chỉ dùng cho môi trường dev)');
    }
  } catch (err) {
    console.error('❌ Lỗi seed dữ liệu:', err);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  seed();
}

