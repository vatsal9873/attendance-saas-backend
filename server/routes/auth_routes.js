const express = require('express');
const bcrypt = require('bcryptjs');
const { query } = require('../config/database');
const { generateToken, verifyToken } = require('../middleware/auth');
const { rateLimit } = require('../middleware/security');
const { audit } = require('../services/audit_service');

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10, keyPrefix: 'login' });
const DUMMY_HASH = '$2a$10$7EqJtq98hPqEX7fNZaFWoO5k6Q8rWvK7Yqz7X7o6g2hQf8e8gVq8u';

const router = express.Router();

// 1. Unified Login (SaaS SuperAdmin OR Tenant Owner / Admin / Manager / Viewer / Employee)
router.post('/login', loginLimiter, async (req, res) => {
  const { email, password } = req.body;

  if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password) {
    return res.status(400).json({ error: 'Email and password are required.' });
  }

  try {
    const userRes = await query(
      `SELECT u.id, u.tenant_id, u.email, u.password_hash, u.name, u.role, u.title, u.is_active,
              t.name AS tenant_name, t.slug AS tenant_slug, t.status AS tenant_status, t.plan_tier, u.auth_version
       FROM users u
       LEFT JOIN tenants t ON u.tenant_id = t.id
       WHERE LOWER(u.email) = LOWER($1)`,
      [email.trim()]
    );

    if (userRes.rows.length === 0) {
      await bcrypt.compare(password, DUMMY_HASH);
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const user = userRes.rows[0];

    if (!user.is_active) {
      return res.status(403).json({ error: 'This user account has been deactivated.' });
    }

    if (user.tenant_id && user.tenant_status === 'suspended') {
      return res.status(403).json({ error: 'Your company organization account is currently suspended.' });
    }

    const passwordMatch = await bcrypt.compare(password, user.password_hash);
    if (!passwordMatch) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const token = generateToken(user);
    await audit({ tenantId: user.tenant_id, userId: user.id, action: 'login.success', entityType: 'user', entityId: user.id, metadata: { role: user.role } });
    const capitalize = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

    res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: capitalize(user.role),
        title: user.title,
        tenantId: user.tenant_id,
        tenantName: user.tenant_name || 'SaaS Global',
        tenantSlug: user.tenant_slug || null,
        planTier: user.plan_tier || 'n/a'
      }
    });
  } catch (err) {
    console.error('[Login Error]', err);
    res.status(500).json({ error: 'An unexpected error occurred during login.' });
  }
});

// Tenant self-registration has been deliberately removed — new companies are created
// only by a platform admin via POST /api/v1/saas/tenants (see saas_routes.js), which is
// already superadmin-gated and does the same tenant+subscription+owner setup properly.

// Revoke the current session family after a password change by incrementing auth_version.
router.post('/change-password', verifyToken, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') return res.status(400).json({ error: 'currentPassword and newPassword are required.' });
  if (newPassword.length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters.' });
  if (newPassword === currentPassword) return res.status(400).json({ error: 'New password must be different from the current password.' });
  try {
    const result = await query('SELECT password_hash FROM users WHERE id = $1 AND is_active = TRUE', [req.user.id]);
    if (!result.rows.length) return res.status(401).json({ error: 'User account is inactive.' });
    if (!(await bcrypt.compare(currentPassword, result.rows[0].password_hash))) return res.status(400).json({ error: 'Current password is incorrect.' });
    const hash = await bcrypt.hash(newPassword, 12);
    await query('UPDATE users SET password_hash = $1, auth_version = auth_version + 1, updated_at = NOW() WHERE id = $2', [hash, req.user.id]);
    await audit({ tenantId: req.user.tenantId, userId: req.user.id, action: 'password.changed', entityType: 'user', entityId: req.user.id });
    res.json({ message: 'Password changed. Please sign in again on all devices.' });
  } catch (err) { console.error('[Change Password Error]', err); res.status(500).json({ error: 'Failed to change password.' }); }
});

// 3. Get Current User Profile & Tenant Info
router.get('/me', verifyToken, async (req, res) => {
  try {
    const userRes = await query(
      `SELECT u.id, u.tenant_id, u.email, u.name, u.role, u.title,
              t.name AS tenant_name, t.slug AS tenant_slug, t.plan_tier, t.status AS tenant_status,
              t.max_employees, t.max_devices
       FROM users u
       LEFT JOIN tenants t ON u.tenant_id = t.id
       WHERE u.id = $1`,
      [req.user.id]
    );

    if (userRes.rows.length === 0) {
      return res.status(404).json({ error: 'User not found.' });
    }

    res.json({ user: userRes.rows[0] });
  } catch (err) {
    console.error('[Get /me Error]', err);
    res.status(500).json({ error: 'Failed to fetch user profile.' });
  }
});

module.exports = router;
