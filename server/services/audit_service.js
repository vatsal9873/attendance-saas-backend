const { query } = require('../config/database');

async function audit({ tenantId = null, userId = null, action, entityType = null, entityId = null, metadata = {}, ipAddress = null }) {
  try {
    await query(`INSERT INTO audit_logs (tenant_id, user_id, action, entity_type, entity_id, metadata, ip_address)
                 VALUES ($1,$2,$3,$4,$5,$6,$7)`, [
      tenantId,
      userId,
      action,
      entityType,
      entityId,
      JSON.stringify(metadata || {}),
      typeof ipAddress === 'string' && ipAddress.trim() ? ipAddress.trim().slice(0, 45) : null
    ]);
  } catch (err) {
    console.error('[Audit Error]', err.message || err);
  }
}

module.exports = { audit };
