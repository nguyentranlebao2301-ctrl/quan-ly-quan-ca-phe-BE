// In-memory store of latest shipper coordinates per orderId for instant sync on join
const activeLocations = new Map();

export function registerOrderSockets(io) {
  io.on('connection', (socket) => {
    socket.on('join_order', (orderId) => {
      if (!orderId) return;
      const room = `order_${orderId}`;
      socket.join(room);
      const latest = activeLocations.get(String(orderId));
      if (latest) {
        socket.emit('gps:location', latest);
      }
    });

    socket.on('join_admin', () => {
      socket.join('admin_group');
      for (const loc of activeLocations.values()) {
        socket.emit('gps:location', loc);
      }
    });

    socket.on('update_shipper_location', ({ lat, lng, orderId, shipperName }) => {
      if (lat == null || lng == null || !orderId) return;
      const payload = {
        lat: Number(lat),
        lng: Number(lng),
        orderId: String(orderId),
        shipperName: shipperName || 'Shipper Aura',
        updatedAt: new Date().toISOString(),
      };
      activeLocations.set(String(orderId), payload);
      io.to(`order_${orderId}`).emit('gps:location', payload);
      io.to('admin_group').emit('gps:location', payload);
    });

    socket.on('stop_shipper_location', ({ orderId }) => {
      if (!orderId) return;
      activeLocations.delete(String(orderId));
      io.to(`order_${orderId}`).emit('gps:stopped', { orderId: String(orderId) });
      io.to('admin_group').emit('gps:stopped', { orderId: String(orderId) });
    });
  });
}

