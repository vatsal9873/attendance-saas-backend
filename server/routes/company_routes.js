// Settings page: a tenant's own profile + subscription snapshot (read/write own name and
// billing email; plan/quota changes stay platform-admin-only via saas_routes.js).
const express = require('express');
const { query } = require('../config/database');
const { verifyToken, requireRoles } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');

const router = express.Router();
router.use(verifyToken, tenantContext);

router.get('/', async (req, res) => {
  try {
    const tenantRes = await query(
      `SELECT t.*, s.amount AS monthly_price, s.current_period_end AS renews_on
       FROM tenants t
       LEFT JOIN LATERAL (
         SELECT amount, current_period_end
         FROM subscriptions
         WHERE tenant_id = t.id
         ORDER BY created_at DESC, id DESC
         LIMIT 1
       ) s ON TRUE
       WHERE t.id = $1`,
      [req.tenantId]
    );
    if (tenantRes.rows.length === 0) return res.status(404).json({ error: 'Company not found.' });
    const t = tenantRes.rows[0];

    const activeRes = await query(
      "SELECT COUNT(*)::int AS count FROM employees WHERE tenant_id = $1 AND status = 'Active'",
      [req.tenantId]
    );

    res.json({
      company: {
        id: t.id,
        name: t.name,
        plan: t.plan_tier,
        monthlyPrice: t.monthly_price || 0,
        maxStaff: t.max_employees,
        billingAddress: t.billing_email || '',
        renewsOn: t.renews_on,
      },
      activeStaffCount: activeRes.rows[0].count,
    });
  } catch (err) {
    console.error('[Get Company Error]', err);
    res.status(500).json({ error: 'Failed to fetch company profile.' });
  }
});

router.put('/', requireRoles('owner', 'admin'), async (req, res) => {
  const { name, billingAddress } = req.body || {};
  try {
    const updateRes = await query(
      `UPDATE tenants SET name = COALESCE($1, name), billing_email = COALESCE($2, billing_email), updated_at = NOW()
       WHERE id = $3 RETURNING *`,
      [name, billingAddress, req.tenantId]
    );
    const t = updateRes.rows[0];
    res.json({ company: { id: t.id, name: t.name, plan: t.plan_tier, maxStaff: t.max_employees, billingAddress: t.billing_email || '' } });
  } catch (err) {
    console.error('[Update Company Error]', err);
    res.status(500).json({ error: 'Failed to update company profile.' });
  }
});

module.exports = router;
