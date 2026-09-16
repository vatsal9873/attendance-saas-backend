-- Phase 6 branch/device association additive migration
ALTER TABLE devices ADD COLUMN IF NOT EXISTS branch_id UUID REFERENCES branches(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_devices_branch ON devices(tenant_id, branch_id);
