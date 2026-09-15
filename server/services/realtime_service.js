const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const { query } = require('../config/database');
const { JWT_SECRET } = require('../middleware/auth');

let io = null;

function init(httpServer) {
  if (io) return io;

  io = new Server(httpServer, {
    cors: {
      // The dashboard is served by this same Express server; do not expose Socket.IO to arbitrary origins.
      origin: false
    },
    transports: ['websocket', 'polling']
  });

  // Socket authentication and room assignment
  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.query?.token;
    if (!token) return next(new Error('Authentication token required'));
    try {
      const decoded = jwt.verify(token, JWT_SECRET);
      if (!decoded.id || !decoded.role) return next(new Error('Invalid authentication token'));
      const userRes = await query('SELECT id, tenant_id, role, is_active, auth_version FROM users WHERE id = $1', [decoded.id]);
      if (!userRes.rows.length || !userRes.rows[0].is_active) return next(new Error('User account inactive'));
      const u = userRes.rows[0];
      if (Number(u.auth_version || 0) !== Number(decoded.authVersion || 0)) return next(new Error('Session revoked'));
      if (u.role !== decoded.role || (u.tenant_id || null) !== (decoded.tenantId || null)) return next(new Error('Session no longer valid'));
      socket.user = { ...decoded, tenantId: u.tenant_id || null, role: u.role };
      socket.tenantId = u.tenant_id || null;
      next();
    } catch (err) {
      next(new Error('Invalid authentication token'));
    }
  });

  io.on('connection', (socket) => {
    const tenantId = socket.tenantId;
    if (tenantId) {
      socket.join(`tenant:${tenantId}`);
    }

    if (socket.user?.id) {
      socket.join(`user:${socket.user.id}`);
    }

    if (socket.user?.employeeId) {
      socket.join(`employee:${socket.user.employeeId}`);
    }

    socket.on('disconnect', () => {
      // Connection closed
    });
  });

  return io;
}

function getIO() {
  return io;
}

function emitPunch(tenantId, punchData) {
  if (!io) return;
  io.to(`tenant:${tenantId}`).emit('punch_event', {
    type: 'PUNCH_RECEIVED',
    data: punchData,
    timestamp: new Date().toISOString()
  });

  if (punchData.employee_id) {
    io.to(`employee:${punchData.employee_id}`).emit('my_punch', {
      type: 'MY_PUNCH_RECORDED',
      data: punchData
    });
  }
}

function emitAttendanceUpdate(tenantId, attendanceData) {
  if (!io) return;
  io.to(`tenant:${tenantId}`).emit('attendance_update', {
    type: 'ATTENDANCE_EVALUATED',
    data: attendanceData,
    timestamp: new Date().toISOString()
  });
}

function emitDeviceStatus(tenantId, deviceData) {
  if (!io) return;
  io.to(`tenant:${tenantId}`).emit('device_status', {
    type: 'DEVICE_HEARTBEAT',
    data: deviceData,
    timestamp: new Date().toISOString()
  });
}

module.exports = {
  init,
  getIO,
  emitPunch,
  emitAttendanceUpdate,
  emitDeviceStatus
};
