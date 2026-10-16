const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { query, getClient } = require('../config/database');
const { verifyToken, requireSuperAdmin } = require('../middleware/auth');
const { getISTDateStr } = require('../utils/istTime');
const { getPlan } = require('../services/plan_service');
const { audit } = require('../services/audit_service');

const router = express.Router();

// All SaaS routes require SuperAdmin privileges
router.use(verifyToken, requireSuperAdmin);

// 1. SaaS Platform-wide Overview / Metrics
router.get('/stats', async (req, res) => {
  try {
    const tenantCountRes = await query('SELECT COUNT(*)::int AS count FROM tenants');
    const activeTenantsRes = await query("SELECT COUNT(*)::int AS count FROM tenants WHERE status = 'active'");
    const userCountRes = await query('SELECT COUNT(*)::int AS count FROM users');
    const employeeCountRes = await query('SELECT COUNT(*)::int AS count FROM employees');
    const deviceCountRes = await query('SELECT COUNT(*)::int AS count FROM devices');
    // Compare timestamptz with an explicit IST midnight instant. This avoids the
    // date-vs-timestamptz coercion that pg-mem rejects while preserving IST semantics.
    const todayISTStart = `${getISTDateStr()}T00:00:00+05:30`;
    const todayPunchesRes = await query(
      "SELECT COUNT(*)::int AS count FROM punch_logs WHERE punch_time >= $1::timestamptz",
      [todayISTStart]
    );

    res.json({
      totalTenants: tenantCountRes.rows[0].count,
      activeTenants: activeTenantsRes.rows[0].count,
      totalUsers: userCountRes.rows[0].count,
      totalEmployees: employeeCountRes.rows[0].count,
      totalDevices: deviceCountRes.rows[0].count,
      punchesToday: todayPunchesRes.rows[0].count
    });
  } catch (err) {
    console.error('[SaaS Stats Error]', err);
    res.status(500).json({ error: 'Failed to load SaaS platform metrics.' });
  }
});

// 2. List All Client Tenants with Detailed Breakdown
router.get('/tenants', async (req, res) => {
  try {
    const tenantsRes = await query(`
      SELECT t.*, s.plan_tier AS sub_tier, s.status AS sub_status, s.current_period_end
      FROM tenants t
      LEFT JOIN subscriptions s ON s.tenant_id = t.id
      ORDER BY t.created_at DESC
    `);
    // Counts computed in JS rather than correlated subqueries — portable across whichever
    // Postgres-compatible engine is behind `query` (real Postgres, or pg-mem for local dev).
    const [employeesRes, devicesRes, usersRes, ownersRes] = await Promise.all([
      query('SELECT tenant_id FROM employees'),
      query('SELECT tenant_id FROM devices'),
      query('SELECT tenant_id FROM users WHERE tenant_id IS NOT NULL'),
      query("SELECT id,tenant_id,name,email FROM users WHERE role='owner' AND is_active=TRUE AND tenant_id IS NOT NULL ORDER BY created_at ASC"),
    ]);
    const countBy = (rows) => rows.reduce((acc, r) => { acc[r.tenant_id] = (acc[r.tenant_id] || 0) + 1; return acc; }, {});
    const employeeCounts = countBy(employeesRes.rows);
    const deviceCounts = countBy(devicesRes.rows);
    const userCounts = countBy(usersRes.rows);
    const ownersByTenant = {};
    ownersRes.rows.forEach(owner => {
      const tenantId = String(owner.tenant_id);
      if (!ownersByTenant[tenantId]) ownersByTenant[tenantId] = [];
      ownersByTenant[tenantId].push({ id: owner.id, name: owner.name, email: owner.email });
    });

    const tenants = tenantsRes.rows.map(t => ({
      ...t,
      employee_count: employeeCounts[t.id] || 0,
      device_count: deviceCounts[t.id] || 0,
      user_count: userCounts[t.id] || 0,
      owners: ownersByTenant[String(t.id)] || [],
    }));
    res.json({ tenants, total: tenants.length });
  } catch (err) {
    console.error('[SaaS Tenants Error]', err);
    res.status(500).json({ error: 'Failed to list tenant organizations.' });
  }
});

// 3. Create a New Client Tenant (Manual / Enterprise onboarding)
router.post('/tenants', async (req, res) => {
  const { name, slug, planTier = 'starter', maxEmployees = 50, maxDevices = 2, billingEmail, ownerEmail, ownerName, ownerPassword } = req.body;

  if (!name || !slug || !ownerEmail || !ownerPassword) {
    return res.status(400).json({ error: 'name, slug, ownerEmail, and ownerPassword are required.' });
  }

  try {
    const existingSlug = await query('SELECT id FROM tenants WHERE slug = $1', [slug]);
    if (existingSlug.rows.length > 0) {
      return res.status(400).json({ error: 'Slug already taken.' });
    }

    const tenantRes = await query(
      `INSERT INTO tenants (name, slug, plan_tier, status, max_employees, max_devices, billing_email)
       VALUES ($1, $2, $3, 'active', $4, $5, $6)
       RETURNING *`,
      [name, slug, planTier, maxEmployees, maxDevices, billingEmail || ownerEmail]
    );
    const tenant = tenantRes.rows[0];

    // Create default subscription
    await query(
      `INSERT INTO subscriptions (tenant_id, plan_tier, status, billing_cycle, current_period_end)
       VALUES ($1, $2, 'active', 'monthly', NOW() + INTERVAL '30 days')`,
      [tenant.id, planTier]
    );

    // Create Owner User
    const passwordHash = await bcrypt.hash(ownerPassword, 10);
    const userRes = await query(
      `INSERT INTO users (tenant_id, email, password_hash, name, role, title)
       VALUES ($1, $2, $3, $4, 'owner', 'Company Admin')
       RETURNING id, email, name, role`,
      [tenant.id, ownerEmail.trim(), passwordHash, ownerName || 'Admin']
    );

    res.status(201).json({
      tenant,
      owner: userRes.rows[0]
    });
  } catch (err) {
    console.error('[SaaS Create Tenant Error]', err);
    res.status(500).json({ error: 'Failed to create tenant.' });
  }
});

// 4. Update Tenant Status, Plan Tier, or Quota Limits
router.patch('/tenants/:id', async (req, res) => {
  const { id } = req.params;
  const { status, plan_tier, max_employees, max_devices, name } = req.body;

  if (plan_tier !== undefined && !getPlan(plan_tier)) {
    return res.status(400).json({ error: 'Unknown plan tier.' });
  }

  let client;
  try {
    client = await getClient();
    await client.query('BEGIN');

    const updates = [];
    const values = [];
    let idx = 1;

    if (status !== undefined) {
      updates.push(`status = $${idx++}`);
      values.push(status);
    }
    if (plan_tier !== undefined) {
      const plan = getPlan(plan_tier);
      updates.push(`plan_tier = $${idx++}`);
      values.push(String(plan_tier).trim().toLowerCase());
      updates.push(`max_employees = $${idx++}`);
      values.push(plan.maxEmployees);
      updates.push(`max_devices = $${idx++}`);
      values.push(plan.maxDevices);
    } else {
      if (max_employees !== undefined) {
        updates.push(`max_employees = $${idx++}`);
        values.push(Number(max_employees));
      }
      if (max_devices !== undefined) {
        updates.push(`max_devices = $${idx++}`);
        values.push(Number(max_devices));
      }
    }
    if (name !== undefined) {
      updates.push(`name = $${idx++}`);
      values.push(name);
    }

    if (updates.length === 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'No update fields provided.' });
    }

    updates.push('updated_at = NOW()');
    values.push(id);

    const updateQuery = `
      UPDATE tenants
      SET ${updates.join(', ')}
      WHERE id = $${idx}
      RETURNING *
    `;

    const result = await client.query(updateQuery, values);
    if (result.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Tenant not found.' });
    }

    if (plan_tier !== undefined) {
      const plan = getPlan(plan_tier);
      await client.query(
        `UPDATE subscriptions
         SET plan_tier = $1, amount = $2, status = 'active', updated_at = NOW()
         WHERE tenant_id = $3`,
        [String(plan_tier).trim().toLowerCase(), plan.monthlyPrice, id]
      );
    }

    await client.query('COMMIT');
    res.json(result.rows[0]);
  } catch (err) {
    if (client) { try { await client.query('ROLLBACK'); } catch {} }
    console.error('[SaaS Update Tenant Error]', err);
    res.status(500).json({ error: 'Failed to update tenant configuration.' });
  } finally {
    if (client) client.release();
  }
});

// Recovery for a tenant owner who is locked out. SuperAdmin authorization is
// enforced by the router-level middleware above. The generated password is
// returned once and never written to logs or audit metadata.
router.post('/tenants/:id/reset-owner-password', async (req, res) => {
  const ownerUserId=String(req.body?.ownerUserId||'');
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ownerUserId)) {
    return res.status(400).json({error:'Provide the owner user ID to reset.'});
  }
  const temporaryPassword=crypto.randomBytes(18).toString('base64url');
  let client;
  try {
    client=await getClient();
    await client.query('BEGIN');
    const tenant=await client.query('SELECT id FROM tenants WHERE id=$1 FOR UPDATE',[req.params.id]);
    if(!tenant.rows.length){await client.query('ROLLBACK');return res.status(404).json({error:'Organization not found.'})}
    const owner=await client.query("SELECT id,name,email FROM users WHERE id=$1 AND tenant_id=$2 AND role='owner' AND is_active=TRUE FOR UPDATE",[ownerUserId,req.params.id]);
    if(!owner.rows.length){await client.query('ROLLBACK');return res.status(404).json({error:'Active owner account not found for this organization.'})}
    const hash=await bcrypt.hash(temporaryPassword,12);
    await client.query('UPDATE users SET password_hash=$1,auth_version=auth_version+1,updated_at=NOW() WHERE id=$2 AND tenant_id=$3',[hash,ownerUserId,req.params.id]);
    await client.query('COMMIT');
    await audit({tenantId:req.params.id,userId:req.user.id,action:'owner.password_reset_by_superadmin',entityType:'user',entityId:ownerUserId,metadata:{ownerEmail:owner.rows[0].email},ipAddress:req.ip});
    return res.json({message:'Owner password reset. Share this temporary password through a verified, private channel. Previous sessions have been revoked.',owner:{id:owner.rows[0].id,name:owner.rows[0].name,email:owner.rows[0].email},temporaryPassword});
  } catch(err) {
    if(client){try{await client.query('ROLLBACK')}catch{}}
    console.error('[SuperAdmin Owner Password Reset Error]',err);
    return res.status(500).json({error:'Failed to reset owner password.'});
  } finally {if(client)client.release()}
});

module.exports = router;
