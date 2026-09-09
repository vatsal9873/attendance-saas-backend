const { query } = require('../config/database');

async function checkEmployeeQuota(req, res, next) {
  const tenantId = req.tenantId;
  if (!tenantId) return next();

  try {
    // Get tenant limit
    const tenantRes = await query('SELECT max_employees, plan_tier FROM tenants WHERE id = $1', [tenantId]);
    if (tenantRes.rows.length === 0) {
      return res.status(404).json({ error: 'Tenant not found.' });
    }
    const { max_employees, plan_tier } = tenantRes.rows[0];

    // Count existing active employees
    const countRes = await query(
      "SELECT COUNT(*)::int AS count FROM employees WHERE tenant_id = $1 AND status != 'Resigned'",
      [tenantId]
    );
    const currentCount = countRes.rows[0].count;

    if (currentCount >= max_employees) {
      return res.status(403).json({
        error: `Employee quota exceeded for your "${plan_tier}" plan. Current: ${currentCount}/${max_employees}. Please upgrade your subscription.`
      });
    }

    next();
  } catch (err) {
    console.error('[Quota Check Error]', err);
    res.status(500).json({ error: 'Failed to verify employee subscription quota.' });
  }
}

async function checkDeviceQuota(req, res, next) {
  const tenantId = req.tenantId;
  if (!tenantId) return next();

  try {
    const tenantRes = await query('SELECT max_devices, plan_tier FROM tenants WHERE id = $1', [tenantId]);
    if (tenantRes.rows.length === 0) {
      return res.status(404).json({ error: 'Tenant not found.' });
    }
    const { max_devices, plan_tier } = tenantRes.rows[0];

    const countRes = await query(
      'SELECT COUNT(*)::int AS count FROM devices WHERE tenant_id = $1',
      [tenantId]
    );
    const currentCount = countRes.rows[0].count;

    if (currentCount >= max_devices) {
      return res.status(403).json({
        error: `Device limit reached for your "${plan_tier}" plan. Current: ${currentCount}/${max_devices}. Please upgrade your plan to register more biometric devices.`
      });
    }

    next();
  } catch (err) {
    console.error('[Device Quota Check Error]', err);
    res.status(500).json({ error: 'Failed to verify device quota.' });
  }
}

module.exports = { checkEmployeeQuota, checkDeviceQuota };
