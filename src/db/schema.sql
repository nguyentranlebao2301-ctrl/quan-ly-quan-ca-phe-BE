-- =========================================================
-- AURA CAFE - NEON POSTGRESQL SCHEMA
-- =========================================================

CREATE TABLE IF NOT EXISTS loai_mon (
  ma_loai SERIAL PRIMARY KEY,
  ten_loai VARCHAR(100) NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS mon (
  ma_mon SERIAL PRIMARY KEY,
  ten_mon VARCHAR(120) NOT NULL,
  gia DOUBLE PRECISION NOT NULL CHECK (gia >= 0),
  ma_loai INTEGER REFERENCES loai_mon(ma_loai) ON DELETE SET NULL,
  hinh_anh VARCHAR(255),
  mo_ta TEXT,
  trang_thai BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS ban (
  ma_ban SERIAL PRIMARY KEY,
  ten_ban VARCHAR(50) NOT NULL UNIQUE,
  trang_thai VARCHAR(20) NOT NULL DEFAULT '0' -- '0': Trống, '1': Có khách, '2': Đang dọn
);

CREATE TABLE IF NOT EXISTS nguoi_dung (
  ma_nguoi_dung SERIAL PRIMARY KEY,
  ten_dang_nhap VARCHAR(50) NOT NULL UNIQUE,
  mat_khau VARCHAR(255) NOT NULL,
  email VARCHAR(150),
  so_dien_thoai VARCHAR(30),
  dia_chi VARCHAR(500),
  vai_tro VARCHAR(20) NOT NULL DEFAULT 'Customer', -- 'Admin', 'Employee', 'Customer', 'Blocked'
  diem_tich_luy INTEGER NOT NULL DEFAULT 0,
  ngay_tao TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS hoa_don (
  ma_hoa_don SERIAL PRIMARY KEY,
  ma_ban INTEGER REFERENCES ban(ma_ban) ON DELETE SET NULL,
  ngay_tao TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  trang_thai VARCHAR(30) NOT NULL DEFAULT 'Chưa thanh toán', -- 'Chưa thanh toán', 'Đã thanh toán'
  tong_tien DOUBLE PRECISION NOT NULL DEFAULT 0,
  loai_don_hang VARCHAR(50), -- 'Tại quán', 'Mang đi', 'Giao hàng'
  dia_chi_giao_hang VARCHAR(500),
  so_dien_thoai VARCHAR(30),
  phi_ship DOUBLE PRECISION NOT NULL DEFAULT 0,
  trang_thai_don_hang VARCHAR(50), -- 'Mới đặt', 'Đang giao', 'Hoàn thành', 'Đã hủy', 'Tại quán', 'Mang đi'
  ma_khuyen_mai VARCHAR(50),
  so_tien_giam DOUBLE PRECISION NOT NULL DEFAULT 0,
  diem_su_dung INTEGER NOT NULL DEFAULT 0,
  giam_gia_rank DOUBLE PRECISION NOT NULL DEFAULT 0,
  ma_nguoi_dung INTEGER REFERENCES nguoi_dung(ma_nguoi_dung) ON DELETE SET NULL,
  guest_session_id VARCHAR(100)
);

CREATE TABLE IF NOT EXISTS chi_tiet_hoa_don (
  ma_chi_tiet SERIAL PRIMARY KEY,
  ma_hoa_don INTEGER NOT NULL REFERENCES hoa_don(ma_hoa_don) ON DELETE CASCADE,
  ma_mon INTEGER NOT NULL REFERENCES mon(ma_mon),
  so_luong INTEGER NOT NULL DEFAULT 1 CHECK (so_luong > 0),
  don_gia DOUBLE PRECISION NOT NULL DEFAULT 0,
  size VARCHAR(10) NOT NULL DEFAULT 'S',
  topping VARCHAR(255) NOT NULL DEFAULT '',
  duong VARCHAR(20) NOT NULL DEFAULT '100%',
  da VARCHAR(30) NOT NULL DEFAULT '100%',
  trang_thai_mon INTEGER NOT NULL DEFAULT 0, -- 0: Chờ làm, 1: Đang làm, 2: Hoàn thành
  ghi_chu TEXT
);

CREATE TABLE IF NOT EXISTS danh_gia (
  ma_dg SERIAL PRIMARY KEY,
  ma_nguoi_dung INTEGER NOT NULL REFERENCES nguoi_dung(ma_nguoi_dung) ON DELETE CASCADE,
  ma_mon INTEGER NOT NULL REFERENCES mon(ma_mon) ON DELETE CASCADE,
  so_sao INTEGER NOT NULL CHECK (so_sao >= 1 AND so_sao <= 5),
  noi_dung TEXT,
  ngay_danh_gia TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS khuyen_mai (
  ma_km SERIAL PRIMARY KEY,
  code VARCHAR(50) NOT NULL UNIQUE,
  mo_ta TEXT,
  loai_giam_gia VARCHAR(20) NOT NULL DEFAULT 'PhanTram', -- 'PhanTram' | 'TienMat'
  gia_tri DOUBLE PRECISION NOT NULL DEFAULT 0,
  gia_tri_don_hang_toi_thieu DOUBLE PRECISION NOT NULL DEFAULT 0,
  ngay_bat_dau TIMESTAMPTZ,
  ngay_ket_thuc TIMESTAMPTZ,
  so_luong INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS nguyen_lieu (
  ma_nl SERIAL PRIMARY KEY,
  ten_nl VARCHAR(100) NOT NULL UNIQUE,
  so_luong_ton DOUBLE PRECISION NOT NULL DEFAULT 0,
  don_vi_tinh VARCHAR(20) NOT NULL DEFAULT 'Kg'
);

CREATE TABLE IF NOT EXISTS dinh_muc (
  ma_dinh_muc SERIAL PRIMARY KEY,
  ma_mon INTEGER NOT NULL REFERENCES mon(ma_mon) ON DELETE CASCADE,
  ma_nl INTEGER NOT NULL REFERENCES nguyen_lieu(ma_nl) ON DELETE CASCADE,
  so_luong DOUBLE PRECISION NOT NULL CHECK (so_luong > 0),
  UNIQUE(ma_mon, ma_nl)
);

-- Indexes for fast queries
CREATE INDEX IF NOT EXISTS idx_mon_ma_loai ON mon(ma_loai);
CREATE INDEX IF NOT EXISTS idx_hoa_don_trang_thai ON hoa_don(trang_thai);
CREATE INDEX IF NOT EXISTS idx_hoa_don_ngay_tao ON hoa_don(ngay_tao DESC);
CREATE INDEX IF NOT EXISTS idx_hoa_don_user ON hoa_don(ma_nguoi_dung);
CREATE INDEX IF NOT EXISTS idx_hoa_don_guest ON hoa_don(guest_session_id);
CREATE INDEX IF NOT EXISTS idx_cthd_hoa_don ON chi_tiet_hoa_don(ma_hoa_don);
CREATE INDEX IF NOT EXISTS idx_cthd_bep ON chi_tiet_hoa_don(trang_thai_mon);
CREATE INDEX IF NOT EXISTS idx_danh_gia_mon ON danh_gia(ma_mon);

