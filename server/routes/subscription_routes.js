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

router.post('/change-plan', (req, res) => {
  return res.status(403).json({
    error: 'Plan changes are managed by Salary Sathi administration. Please contact Salary Sathi support.'
  });
});

module.exports = router;
