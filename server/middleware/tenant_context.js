const { query } = require('../config/database');

async function tenantContext(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Unauthenticated context' });
  }

  // If SuperAdmin, they may act globally or target a specific tenant via header or query
  if (req.user.role === 'superadmin') {
    const overrideTenantId = req.headers['x-tenant-id'] || req.query.tenantId;
    if (overrideTenantId) {
      req.tenantId = overrideTenantId;
    } else {
      req.tenantId = null; // Unscoped / SaaS-wide
    }
    return next();
  }

  // Regular tenant users MUST have a tenantId associated with their token
  if (!req.user.tenantId) {
    return res.status(403).json({ error: 'User is not assigned to any tenant organization.' });
  }

  req.tenantId = req.user.tenantId;

  // Optional: Check tenant status
  try {
    const tenantRes = await query(
      'SELECT id, status, plan_tier FROM tenants WHERE id = $1',
      [req.tenantId]
    );

    if (tenantRes.rows.length === 0) {
      return res.status(404).json({ error: 'Tenant organization not found.' });
    }

    const tenant = tenantRes.rows[0];
    if (tenant.status === 'suspended') {
      return res.status(403).json({ error: 'This organization account is currently suspended.' });
    }

    req.tenant = tenant;
    next();
  } catch (err) {
    console.error('[TenantContext Error]', err);
    res.status(500).json({ error: 'Failed to resolve tenant organization context.' });
  }
}

module.exports = { tenantContext };
