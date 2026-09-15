const { query } = require('../config/database');
const { isUuid } = require('./security');

async function tenantContext(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Unauthenticated context' });

  if (req.user.role === 'superadmin') {
    const overrideTenantId = req.headers['x-tenant-id'] || req.query.tenantId;
    if (!overrideTenantId) {
      return res.status(403).json({ error: 'A target tenant is required for this tenant-scoped operation.' });
    }
    if (!isUuid(String(overrideTenantId))) return res.status(400).json({ error: 'Invalid tenant ID.' });
    req.tenantId = String(overrideTenantId);
  } else {
    if (!req.user.tenantId) return res.status(403).json({ error: 'User is not assigned to any tenant organization.' });
    if (!isUuid(String(req.user.tenantId))) return res.status(403).json({ error: 'Invalid tenant organization assignment.' });
    req.tenantId = req.user.tenantId;
  }

  try {
    const tenantRes = await query('SELECT id, status, plan_tier, max_employees, max_devices FROM tenants WHERE id = $1', [req.tenantId]);
    if (!tenantRes.rows.length) return res.status(404).json({ error: 'Tenant organization not found.' });
    const tenant = tenantRes.rows[0];
    if (tenant.status === 'suspended') return res.status(403).json({ error: 'This organization account is currently suspended.' });
    if (tenant.status === 'canceled') return res.status(403).json({ error: 'This organization subscription has been canceled.' });
    req.tenant = tenant;
    next();
  } catch (err) {
    console.error('[TenantContext Error]', err);
    res.status(500).json({ error: 'Failed to resolve tenant organization context.' });
  }
}
module.exports = { tenantContext };
