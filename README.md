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
2. Sao chép `.env.example` thành `.env` và điền các biến bắt buộc (`DATABASE_URL` từ Neon và `JWT_SECRET`):
   - `JWT_SECRET` **bắt buộc** dài tối thiểu 32 ký tự và không được để nguyên chuỗi mẫu chứa `your-` từ `.env.example`.
   - Sinh khóa `JWT_SECRET` ngẫu nhiên bằng lệnh:
     ```bash
     openssl rand -hex 48
     ```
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

## Tài khoản mẫu (chỉ dùng cho môi trường dev)

> ⚠️ **Lưu ý bảo mật:** Các tài khoản mẫu và mật khẩu mặc định dưới đây **chỉ dùng cho môi trường phát triển (`NODE_ENV !== 'production'`)**, tuyệt đối không sử dụng trên production.
>
> - Tài khoản đăng ký mới qua `POST /api/auth/register` luôn có vai trò `Customer` (không cho phép tự đăng ký làm `Admin` hay dùng các tên đăng nhập dành riêng như `admin`, `root`, `staff`, ...).
> - Tài khoản `Admin` đầu tiên chỉ được tạo thông qua script `npm run db:seed`.
> - Khi chạy seed ở môi trường production (`NODE_ENV=production`), bắt buộc phải cấu hình biến môi trường `SEED_ADMIN_PASSWORD` (tối thiểu 8 ký tự); mật khẩu mặc định `admin123` chỉ áp dụng khi `NODE_ENV !== 'production'`.

- **Admin**: `admin` / `admin123` (hoặc giá trị `SEED_ADMIN_PASSWORD` nếu đã cấu hình)
- **Nhân viên**: `nhanvien` / `staff123` *(chỉ tạo ở môi trường dev)*
- **Khách hàng**: `khachhang` / `123456` *(chỉ tạo ở môi trường dev)*
