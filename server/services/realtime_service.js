const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('../middleware/auth');

let io = null;

function init(httpServer) {
  if (io) return io;

  io = new Server(httpServer, {
    cors: {
      origin: '*', // Allow all origins (web dashboards, mobile apps, local agents)
      methods: ['GET', 'POST']
    },
    transports: ['websocket', 'polling']
  });

  // Socket authentication and room assignment
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.query?.token;
    if (!token) {
      // Allow unauthenticated connection only if tenantId is explicitly provided for public display, or reject
      const fallbackTenant = socket.handshake.auth?.tenantId || socket.handshake.query?.tenantId;
      if (fallbackTenant) {
        socket.tenantId = fallbackTenant;
        return next();
      }
      return next(new Error('Authentication token or tenantId required'));
    }

    try {
      const decoded = jwt.verify(token, JWT_SECRET);
      socket.user = decoded;
      socket.tenantId = decoded.tenantId;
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
