// Team & Access: a tenant's Owner/Admin can add or revoke logins for their own company.
// Roles are stored lowercase in the DB (matching requireRoles() checks elsewhere), but
// accepted/returned capitalized here so the existing frontend needs zero changes.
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
  if (!name || !email || !password || !role) {
    return res.status(400).json({ error: 'name, email, password, and role are required' });
  }
  if (!ASSIGNABLE_ROLES.includes(role)) {
    return res.status(400).json({ error: `role must be one of: ${ASSIGNABLE_ROLES.join(', ')}` });
  }
  if (password.length < 8) return res.status(400).json({ error: 'password must be at least 8 characters' });
  if (role === 'Owner' && req.user.role !== 'owner') return res.status(403).json({ error: 'Only an Owner can create another Owner account.' });

  try {
    const existing = await query('SELECT id FROM users WHERE email = $1', [email.toLowerCase()]);
    if (existing.rows.length > 0) return res.status(409).json({ error: 'A login with this email already exists' });

    const passwordHash = await bcrypt.hash(password, 10);
    const created = await query(
      `INSERT INTO users (tenant_id, name, email, password_hash, role, title)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, name, email, role, title`,
      [req.tenantId, name, email.toLowerCase(), passwordHash, role.toLowerCase(), title || '']
    );
    const u = created.rows[0];
    await audit({ tenantId: req.tenantId, userId: req.user.id, action: 'user.created', entityType: 'user', entityId: u.id, metadata: { role: u.role } });
    res.status(201).json({ user: { ...u, role: capitalize(u.role) } });
  } catch (err) {
    console.error('[Create User Error]', err);
    res.status(500).json({ error: 'Failed to create login.' });
  }
});

router.put('/:id', requireRoles('owner', 'admin'), async (req, res) => {
  const { role, title } = req.body || {};
  if (role && !ASSIGNABLE_ROLES.includes(role)) {
    return res.status(400).json({ error: `role must be one of: ${ASSIGNABLE_ROLES.join(', ')}` });
  }
  try {
    if (req.params.id === req.user.id) return res.status(400).json({ error: 'You cannot change your own role here.' });
    const existing = await query('SELECT id, role FROM users WHERE id = $1 AND tenant_id = $2', [req.params.id, req.tenantId]);
    if (existing.rows.length === 0) return res.status(404).json({ error: 'User not found' });
    if (existing.rows[0].role === 'owner' && req.user.role !== 'owner') return res.status(403).json({ error: 'Only an Owner can modify an Owner account.' });
    if (role === 'Owner' && req.user.role !== 'owner') return res.status(403).json({ error: 'Only an Owner can assign the Owner role.' });

    const updated = await query(
      `UPDATE users SET role = COALESCE($1, role), title = COALESCE($2, title) WHERE id = $3 RETURNING id, name, email, role, title`,
      [role ? role.toLowerCase() : null, title, req.params.id]
    );
    const u = updated.rows[0];
    await audit({ tenantId: req.tenantId, userId: req.user.id, action: 'user.updated', entityType: 'user', entityId: u.id, metadata: { role: u.role } });
    res.json({ user: { ...u, role: capitalize(u.role) } });
  } catch (err) {
    console.error('[Update User Error]', err);
    res.status(500).json({ error: 'Failed to update login.' });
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
    await audit({ tenantId: req.tenantId, userId: req.user.id, action: 'user.revoked', entityType: 'user', entityId: req.params.id });
    res.status(204).end();
  } catch (err) {
    console.error('[Delete User Error]', err);
    res.status(500).json({ error: 'Failed to revoke access.' });
  }
});

module.exports = router;
