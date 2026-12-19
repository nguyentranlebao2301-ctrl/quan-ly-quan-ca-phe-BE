export function getRankInfo(diemTichLuy = 0) {
  const points = Number(diemTichLuy) || 0;

  let rankName = 'Đồng';
  let rankColor = '#CD7F32';
  let discountRate = 0;
  let nextThreshold = 1000;
  let prevThreshold = 0;

  if (points > 15000) {
    rankName = 'Kim Cương';
    rankColor = '#00d2ff';
    discountRate = 0.1;
    nextThreshold = 15000;
    prevThreshold = 15000;
  } else if (points > 5000) {
    rankName = 'Vàng';
    rankColor = '#FFD700';
    discountRate = 0.05;
    nextThreshold = 15000;
    prevThreshold = 5000;
  } else if (points > 1000) {
    rankName = 'Bạc';
    rankColor = '#C0C0C0';
    discountRate = 0.02;
    nextThreshold = 5000;
    prevThreshold = 1000;
  }

  const progress =
    points >= 15000
      ? 100
      : Math.min(
          100,
          Math.max(0, Math.round(((points - prevThreshold) / (nextThreshold - prevThreshold)) * 100))
        );

  return {
    diemTichLuy: points,
    rankName,
    rankColor,
    discountRate,
    nextThreshold,
    progress,
  };
}

export function serializeUser(row) {
  if (!row) return null;
  const rank = getRankInfo(row.diem_tich_luy);
  return {
    maNguoiDung: row.ma_nguoi_dung,
    tenDangNhap: row.ten_dang_nhap,
    email: row.email || '',
    soDienThoai: row.so_dien_thoai || '',
    diaChi: row.dia_chi || '',
    vaiTro: row.vai_tro || 'Customer',
    diemTichLuy: rank.diemTichLuy,
    rank,
  };
}

