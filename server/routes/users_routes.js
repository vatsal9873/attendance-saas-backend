// Team & Access: a tenant's Owner/Admin can add or revoke logins for their own company.
const express = require('express');
const bcrypt = require('bcryptjs');
const { query } = require('../config/database');
const { verifyToken, requireRoles } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');

const router = express.Router();
router.use(verifyToken, tenantContext);

const ASSIGNABLE_ROLES = ['Owner', 'Admin', 'Manager', 'Viewer'];
const { audit } = require('../services/audit_service');
function capitalize(role) { return role ? role.charAt(0).toUpperCase() + role.slice(1) : role; }

router.get('/', async (req, res) => {
  try {
    const result = await query(
      `SELECT id, name, email, role, title FROM users WHERE tenant_id = $1 ORDER BY created_at ASC`,
      [req.tenantId]
    );
    const users = result.rows.map(u => ({ ...u, role: capitalize(u.role) }));
    res.json({ users, total: users.length });
  } catch (err) {
    console.error('[List Users Error]', err);
    res.status(500).json({ error: 'Failed to list team members.' });
  }
});

router.post('/', requireRoles('owner', 'admin'), async (req, res) => {
  const { name, email, password, role, title } = req.body || {};
  const cleanName = typeof name === 'string' ? name.trim() : '';
  const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  const cleanRole = typeof role === 'string' ? role.trim() : '';
  if (!cleanName || !cleanEmail || !password || !cleanRole) return res.status(400).json({ error: 'name, email, password, and role are required' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) return res.status(400).json({ error: 'Please provide a valid email address.' });
  if (!ASSIGNABLE_ROLES.includes(cleanRole)) return res.status(400).json({ error: `role must be one of: ${ASSIGNABLE_ROLES.join(', ')}` });
  if (password.length < 8) return res.status(400).json({ error: 'password must be at least 8 characters' });
  if (cleanName.length > 255) return res.status(400).json({ error: 'name must be 255 characters or fewer' });
  if (cleanRole === 'Owner' && req.user.role !== 'owner') return res.status(403).json({ error: 'Only an Owner can create another Owner account.' });

  try {
    const existing = await query('SELECT id FROM users WHERE email = $1', [cleanEmail]);
    if (existing.rows.length > 0) return res.status(409).json({ error: 'A login with this email already exists' });

    const passwordHash = await bcrypt.hash(password, 10);
    const created = await query(
      `INSERT INTO users (tenant_id, name, email, password_hash, role, title)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, name, email, role, title`,
      [req.tenantId, cleanName, cleanEmail, passwordHash, cleanRole.toLowerCase(), typeof title === 'string' ? title.trim() : '']
    );
    const u = created.rows[0];
    await audit({ tenantId: req.tenantId, userId: req.user.id, action: 'user.created', entityType: 'user', entityId: u.id, metadata: { role: u.role }, ipAddress: req.ip });
    res.status(201).json({ user: { ...u, role: capitalize(u.role) } });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'A login with this email already exists' });
    console.error('[Create User Error]', err);
    res.status(500).json({ error: 'Failed to create login.' });
  }
});

router.put('/:id', requireRoles('owner', 'admin'), async (req, res) => {
  const { role, title } = req.body || {};
  const cleanRole = typeof role === 'string' ? role.trim() : role;
  const cleanTitle = typeof title === 'string' ? title.trim() : title;
  if (cleanRole && !ASSIGNABLE_ROLES.includes(cleanRole)) return res.status(400).json({ error: `role must be one of: ${ASSIGNABLE_ROLES.join(', ')}` });
  try {
    if (req.params.id === req.user.id) return res.status(400).json({ error: 'You cannot change your own role here.' });
    const existing = await query('SELECT id, role FROM users WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenantId]);
    if (existing.rows.length === 0) return res.status(404).json({ error: 'User not found' });
    if (existing.rows[0].role === 'owner' && req.user.role !== 'owner') return res.status(403).json({ error: 'Only an Owner can modify an Owner account.' });
    if (cleanRole === 'Owner' && req.user.role !== 'owner') return res.status(403).json({ error: 'Only an Owner can assign the Owner role.' });

    const updated = await query(
      `UPDATE users SET role = COALESCE($1, role), title = COALESCE($2, title)
       WHERE id = $3 AND tenant_id = $4
       RETURNING id, name, email, role, title`,
      [cleanRole ? cleanRole.toLowerCase() : null, cleanTitle, req.params.id, req.tenantId]
    );
    if (!updated.rows.length) return res.status(404).json({ error: 'User not found' });
    const u = updated.rows[0];
    await audit({ tenantId: req.tenantId, userId: req.user.id, action: 'user.updated', entityType: 'user', entityId: u.id, metadata: { role: u.role }, ipAddress: req.ip });
    res.json({ user: { ...u, role: capitalize(u.role) } });
  } catch (err) {
    console.error('[Update User Error]', err);
    res.status(500).json({ error: 'Failed to update login.' });
  }
});

router.post('/:id/reset-password', requireRoles('owner', 'admin'), async (req, res) => {
  const newPassword = req.body?.newPassword;
  if (typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 128) {
    return res.status(400).json({ error: 'New password must be between 8 and 128 characters.' });
  }
  if (req.params.id === req.user.id) {
    return res.status(400).json({ error: 'Use the Security section to change your own password after confirming your current password.' });
  }
  try {
    const target = await query(
      'SELECT id,role,password_hash FROM users WHERE id=$1 AND tenant_id=$2',
      [req.params.id, req.tenantId]
    );
    if (!target.rows.length) return res.status(404).json({ error: 'User not found.' });
    if (target.rows[0].role === 'owner' && req.user.role !== 'owner') {
      return res.status(403).json({ error: 'Only an Owner can reset another Owner password.' });
    }
    if (await bcrypt.compare(newPassword, target.rows[0].password_hash)) {
      return res.status(400).json({ error: 'Choose a new password different from the current password.' });
    }
    const passwordHash = await bcrypt.hash(newPassword, 12);
    const updated = await query(
      'UPDATE users SET password_hash=$1,auth_version=auth_version+1,updated_at=NOW() WHERE id=$2 AND tenant_id=$3 RETURNING id,name,role',
      [passwordHash, req.params.id, req.tenantId]
    );
    if (!updated.rows.length) return res.status(404).json({ error: 'User not found.' });
    try {
      await audit({
        tenantId: req.tenantId, userId: req.user.id, action: 'user.password_reset',
        entityType: 'user', entityId: req.params.id,
        metadata: { targetRole: updated.rows[0].role }, ipAddress: req.ip
      });
    } catch (auditErr) { console.error('[Reset User Password Audit Error]', auditErr); }
    return res.json({ message: 'Password reset. Share the temporary password through a trusted channel.' });
  } catch (err) {
    console.error('[Reset User Password Error]', err);
    return res.status(500).json({ error: 'Failed to reset password.' });
  }
});

router.delete('/:id', requireRoles('owner', 'admin'), async (req, res) => {
  if (req.params.id === req.user.id) return res.status(400).json({ error: 'You cannot remove your own access' });
  try {
    const target = await query('SELECT role FROM users WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenantId]);
    if (target.rows.length === 0) return res.status(404).json({ error: 'User not found' });

    if (target.rows[0].role === 'owner' && req.user.role !== 'owner') return res.status(403).json({ error: 'Only an Owner can revoke an Owner account' });
    if (target.rows[0].role === 'owner') {
      const ownerCount = await query("SELECT COUNT(*)::int AS count FROM users WHERE tenant_id = $1 AND role = 'owner'", [req.tenantId]);
      if (ownerCount.rows[0].count <= 1) return res.status(400).json({ error: 'Cannot remove the last Owner account' });
    }
    await query('UPDATE users SET is_active = FALSE, auth_version = auth_version + 1, updated_at = NOW() WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenantId]);
    await audit({ tenantId: req.tenantId, userId: req.user.id, action: 'user.revoked', entityType: 'user', entityId: req.params.id, ipAddress: req.ip });
    res.status(204).end();
  } catch (err) {
    console.error('[Delete User Error]', err);
    res.status(500).json({ error: 'Failed to revoke access.' });
  }
});

module.exports = router;
