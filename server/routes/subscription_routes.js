const express = require('express');
const { query, getClient } = require('../config/database');
const { verifyToken, requireRoles } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { getPlan, listPlans } = require('../services/plan_service');
const { audit } = require('../services/audit_service');

const router = express.Router();
router.use(verifyToken, tenantContext);

router.get('/plans', (req, res) => res.json({ plans: listPlans() }));

router.get('/', async (req, res) => {
  try {
    const result = await query(
      `SELECT t.plan_tier, t.status AS tenant_status, t.max_employees, t.max_devices,
              s.id, s.status, s.billing_cycle, s.amount, s.currency,
              s.current_period_start, s.current_period_end, s.provider
       FROM tenants t LEFT JOIN subscriptions s ON s.tenant_id = t.id
       WHERE t.id = $1 ORDER BY s.created_at DESC LIMIT 1`, [req.tenantId]);
    if (!result.rows.length) return res.status(404).json({ error: 'Subscription not found.' });
    const s = result.rows[0];
    const plan = getPlan(s.plan_tier);
    res.json({ subscription: { ...s, plan: plan ? { id: s.plan_tier, ...plan } : null } });
  } catch (err) { console.error('[Subscription Get Error]', err); res.status(500).json({ error: 'Failed to load subscription.' }); }
});

router.post('/change-plan', requireRoles('owner'), async (req, res) => {
  const requested = String(req.body?.planTier || '').trim().toLowerCase();
  const plan = getPlan(requested);
  if (!plan) return res.status(400).json({ error: 'Unknown plan. Choose free, starter, pro, or enterprise.' });

  let client;
  try {
    client = await getClient();
    await client.query('BEGIN');

    const currentRes = await client.query(
      'SELECT plan_tier, max_employees, max_devices FROM tenants WHERE id = $1 FOR UPDATE',
      [req.tenantId]
    );
    if (!currentRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Company not found.' });
    }
    const current = currentRes.rows[0];

    const counts = await client.query(
      `SELECT (SELECT COUNT(*)::int FROM employees WHERE tenant_id=$1 AND status='Active') AS employees,
              (SELECT COUNT(*)::int FROM devices WHERE tenant_id=$1) AS devices`,
      [req.tenantId]
    );
    const used = counts.rows[0];
    if (used.employees > plan.maxEmployees || used.devices > plan.maxDevices) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `This plan allows ${plan.maxEmployees} employees and ${plan.maxDevices} devices, but your company currently uses ${used.employees} employees and ${used.devices} devices.` });
    }

    await client.query(
      `UPDATE tenants SET plan_tier=$1, max_employees=$2, max_devices=$3, updated_at=NOW() WHERE id=$4`,
      [requested, plan.maxEmployees, plan.maxDevices, req.tenantId]
    );
    await client.query(
      `UPDATE subscriptions SET plan_tier=$1, amount=$2, status='active', updated_at=NOW() WHERE tenant_id=$3`,
      [requested, plan.monthlyPrice, req.tenantId]
    );
    await client.query('COMMIT');

    await audit({ tenantId: req.tenantId, userId: req.user.id, action: 'subscription.plan_changed', entityType: 'subscription', metadata: { from: current.plan_tier, to: requested }, ipAddress: req.ip });
    res.json({ message: `Plan changed to ${plan.name}.`, plan: { id: requested, ...plan } });
  } catch (err) {
    if (client) { try { await client.query('ROLLBACK'); } catch {} }
    console.error('[Subscription Change Error]', err);
    res.status(500).json({ error: 'Failed to change subscription plan.' });
  } finally {
    if (client) client.release();
  }
});
module.exports = router;
