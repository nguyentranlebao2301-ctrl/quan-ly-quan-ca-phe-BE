import { env } from './config/env.js';
import http from 'http';
import express from 'express';
import cors from 'cors';
import { Server as SocketIOServer } from 'socket.io';
import { pool } from './db/pool.js';
import { uploadsDir } from './middleware/upload.js';
import { registerOrderSockets } from './sockets/orderSocket.js';

import authRoutes from './routes/auth.routes.js';
import menuRoutes from './routes/menu.routes.js';
import tablesRoutes from './routes/tables.routes.js';
import ordersRoutes from './routes/orders.routes.js';
import kitchenRoutes from './routes/kitchen.routes.js';
import reviewsRoutes from './routes/reviews.routes.js';
import couponsRoutes from './routes/coupons.routes.js';
import inventoryRoutes from './routes/inventory.routes.js';
import usersRoutes from './routes/users.routes.js';
import statsRoutes from './routes/stats.routes.js';
import gpsRoutes from './routes/gps.routes.js';
import chatbotRoutes from './routes/chatbot.routes.js';

const app = express();
const server = http.createServer(app);

const allowedOrigins = [
  env.CLIENT_URL,
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5174',
].filter(Boolean);

const corsOptions = {
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(null, true); // Cho phép linh hoạt khi dev local
  },
  credentials: true,
};

const io = new SocketIOServer(server, {
  cors: {
    origin: allowedOrigins,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    credentials: true,
  },
});

app.set('io', io);
registerOrderSockets(io);

app.use(cors(corsOptions));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Static images (ảnh món + QR thanh toán)
app.use('/images', express.static(uploadsDir));

// Health check
app.get('/api/health', async (_req, res) => {
  try {
    const { rows } = await pool.query('SELECT NOW() AS server_time');
    res.json({ status: 'ok', database: 'connected', serverTime: rows[0].server_time });
  } catch (err) {
    res.status(500).json({ status: 'error', database: 'disconnected', message: err.message });
  }
});

// Mount API routes
app.use('/api/auth', authRoutes);
app.use('/api/menu', menuRoutes);
app.use('/api/tables', tablesRoutes);
app.use('/api/orders', ordersRoutes);
app.use('/api/kitchen', kitchenRoutes);
app.use('/api/reviews', reviewsRoutes);
app.use('/api/coupons', couponsRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/stats', statsRoutes);
app.use('/api/gps', gpsRoutes);
app.use('/api/chatbot', chatbotRoutes);

// 404 fallback
app.use('/api/*', (_req, res) => {
  res.status(404).json({ message: 'API endpoint không tồn tại!' });
});

// Global error handler
app.use((err, _req, res, _next) => {
  console.error('❌ API Error:', err);
  const status = err.status || 500;
  res.status(status).json({
    message: err.message || 'Đã xảy ra lỗi hệ thống!',
  });
});

const PORT = env.PORT;
server.listen(PORT, () => {
  console.log(`☕ Aura Cafe Backend đang chạy tại http://localhost:${PORT}`);
});

