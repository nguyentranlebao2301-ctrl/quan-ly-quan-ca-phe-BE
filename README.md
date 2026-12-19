# Aura Cafe — Backend API (Express.js + Neon Postgres + Socket.IO)

Backend REST API & Realtime Server viết bằng JavaScript (ESM) cho hệ thống quản lý quán cà phê **Aura Cafe**.

## Công nghệ sử dụng
- **Node.js + Express.js** (JavaScript ESM)
- **Neon PostgreSQL** (`pg` Pool với SSL)
- **Socket.IO** (Realtime Bếp, Sơ đồ bàn & định vị GPS Shipper)
- **JWT + bcryptjs** (Xác thực & phân quyền Admin / Employee / Customer)
- **Multer** (Upload hình ảnh món)

## Hướng dẫn chạy local

1. Cài đặt thư viện:
   ```bash
   npm install
   ```
2. Sao chép `.env.example` thành `.env` và điền `DATABASE_URL` từ Neon + `JWT_SECRET`.
3. Khởi tạo 10 bảng và nạp dữ liệu mẫu lên Neon:
   ```bash
   npm run db:init
   npm run db:seed
   ```
4. Chạy server:
   ```bash
   npm run dev
   ```
   API chạy tại `http://localhost:3000/api` (Health check: `GET /api/health`).

## Tài khoản mẫu (sau khi seed)
- **Admin**: `admin` / `admin123`
- **Nhân viên**: `nhanvien` / `staff123`
- **Khách hàng**: `khachhang` / `123456`
