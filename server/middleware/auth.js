require('dotenv').config();
const jwt = require('jsonwebtoken');
const { query } = require('../config/database');

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) throw new Error('JWT_SECRET environment variable is required.');
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';

function generateToken(user) {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      tenantId: user.tenant_id || null,
      authVersion: Number(user.auth_version || 0),
    },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES_IN }
  );
}

async function verifyToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  if (!authHeader) return res.status(401).json({ error: 'Authorization header missing' });
  const parts = authHeader.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0] !== 'Bearer') {
    return res.status(401).json({ error: 'Malformed authorization token. Expected "Bearer <token>"' });
  }

  try {
    const decoded = jwt.verify(parts[1], JWT_SECRET);
    if (!decoded.id || !decoded.role) return res.status(401).json({ error: 'Invalid authentication token' });

    const userRes = await query(
      `SELECT id, tenant_id, role, is_active, auth_version FROM users WHERE id = $1`,
      [decoded.id]
    );
    if (!userRes.rows.length) return res.status(401).json({ error: 'User account no longer exists.' });
    const current = userRes.rows[0];
    if (!current.is_active) return res.status(401).json({ error: 'User account is inactive.' });
    if (Number(current.auth_version || 0) !== Number(decoded.authVersion || 0)) {
      return res.status(401).json({ error: 'Session has been revoked. Please sign in again.' });
    }
    if ((current.role || '') !== (decoded.role || '')) {
      return res.status(401).json({ error: 'Your account permissions changed. Please sign in again.' });
    }
    if ((current.tenant_id || null) !== (decoded.tenantId || null)) {
      return res.status(401).json({ error: 'Your organization assignment changed. Please sign in again.' });
    }
    req.user = { ...decoded, tenantId: current.tenant_id || null, role: current.role };
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError' || err.name === 'JsonWebTokenError') {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    console.error('[Auth Verify Error]', err);
    return res.status(500).json({ error: 'Authentication check failed.' });
  }
}

function requireSuperAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'superadmin') {
    return res.status(403).json({ error: 'Access denied. SaaS SuperAdmin privileges required.' });
  }
  next();
}

function requireRoles(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Unauthenticated' });
    if (req.user.role === 'superadmin') return next();
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        error: `Forbidden: role "${req.user.role}" does not have sufficient permissions. Required: ${allowedRoles.join(', ')}`
      });
    }
    next();
  };
}

module.exports = { JWT_SECRET, generateToken, verifyToken, requireSuperAdmin, requireRoles };
