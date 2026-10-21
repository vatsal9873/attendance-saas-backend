-- ============================================================================
-- Multi-Tenant Biometric Attendance SaaS Database Schema (PostgreSQL)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE IF NOT EXISTS tenants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), slug VARCHAR(64) UNIQUE NOT NULL, name VARCHAR(255) NOT NULL,
    plan_tier VARCHAR(50) NOT NULL DEFAULT 'free', status VARCHAR(50) NOT NULL DEFAULT 'active',
    max_employees INT NOT NULL DEFAULT 25, max_devices INT NOT NULL DEFAULT 2, billing_email VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS subscriptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    plan_tier VARCHAR(50) NOT NULL DEFAULT 'starter', status VARCHAR(50) NOT NULL DEFAULT 'trialing',
    billing_cycle VARCHAR(20) NOT NULL DEFAULT 'monthly', amount NUMERIC(10,2) NOT NULL DEFAULT 0.00, currency VARCHAR(10) NOT NULL DEFAULT 'INR',
    current_period_start TIMESTAMPTZ NOT NULL DEFAULT NOW(), current_period_end TIMESTAMPTZ, provider VARCHAR(50) DEFAULT 'manual', provider_sub_id VARCHAR(255), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE, email VARCHAR(255) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL, name VARCHAR(255) NOT NULL, role VARCHAR(50) NOT NULL DEFAULT 'viewer', title VARCHAR(255),
    is_active BOOLEAN NOT NULL DEFAULT TRUE, auth_version INT NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS devices (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE, name VARCHAR(255) NOT NULL,
    serial_number VARCHAR(100) NOT NULL, device_type VARCHAR(50) NOT NULL DEFAULT 'fingerprint', api_key_hash VARCHAR(255) NOT NULL,
    location VARCHAR(255), status VARCHAR(50) NOT NULL DEFAULT 'offline', ip_address VARCHAR(45), last_heartbeat TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), CONSTRAINT unique_tenant_device_serial UNIQUE (tenant_id, serial_number)
);
CREATE TABLE IF NOT EXISTS shifts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE, name VARCHAR(255) NOT NULL,
    grace_period_minutes INT NOT NULL DEFAULT 10, schedule JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS employees (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE, emp_code VARCHAR(50) NOT NULL,
    name VARCHAR(255) NOT NULL, email VARCHAR(255), phone VARCHAR(50), department VARCHAR(100), role VARCHAR(100), base_salary NUMERIC(12,2) NOT NULL DEFAULT 0.00,
    shift_id UUID REFERENCES shifts(id) ON DELETE SET NULL, assigned_device_id UUID REFERENCES devices(id) ON DELETE SET NULL, biometric_pin VARCHAR(50),
    status VARCHAR(50) NOT NULL DEFAULT 'Active', date_joined DATE NOT NULL DEFAULT CURRENT_DATE,
    leave_balances JSONB NOT NULL DEFAULT '{"sick":{"total":12,"used":0},"casual":{"total":10,"used":0},"paid":{"total":15,"used":0}}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), CONSTRAINT unique_tenant_emp_code UNIQUE (tenant_id, emp_code)
);
CREATE TABLE IF NOT EXISTS punch_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE, device_id UUID REFERENCES devices(id) ON DELETE SET NULL,
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE, punch_time TIMESTAMPTZ NOT NULL, punch_type VARCHAR(20) NOT NULL DEFAULT 'auto',
    verify_mode VARCHAR(50) NOT NULL DEFAULT 'fingerprint', raw_payload JSONB, external_event_id VARCHAR(255), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS daily_attendance (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE, employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    work_date DATE NOT NULL, shift_id UUID REFERENCES shifts(id) ON DELETE SET NULL, status VARCHAR(50) NOT NULL, first_in TIMESTAMPTZ, last_out TIMESTAMPTZ,
    effective_minutes INT NOT NULL DEFAULT 0, expected_minutes INT NOT NULL DEFAULT 0, overtime_minutes INT NOT NULL DEFAULT 0, late_minutes INT NOT NULL DEFAULT 0,
    is_half_day BOOLEAN NOT NULL DEFAULT FALSE, correction_requested BOOLEAN NOT NULL DEFAULT FALSE, note TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT unique_tenant_emp_daily UNIQUE (tenant_id, employee_id, work_date)
);
CREATE TABLE IF NOT EXISTS leave_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE, employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    leave_type VARCHAR(100) NOT NULL, start_date DATE NOT NULL, end_date DATE NOT NULL, days_count NUMERIC(4,1) NOT NULL, reason TEXT,
    status VARCHAR(50) NOT NULL DEFAULT 'Pending', applied_on DATE NOT NULL DEFAULT CURRENT_DATE, reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL, reviewed_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS payroll_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE, period_month VARCHAR(7) NOT NULL,
    total_payout NUMERIC(14,2) NOT NULL DEFAULT 0.00, status VARCHAR(50) NOT NULL DEFAULT 'Draft', summary JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), finalized_at TIMESTAMPTZ,
    CONSTRAINT unique_tenant_payroll_period UNIQUE (tenant_id, period_month)
);
CREATE INDEX IF NOT EXISTS idx_users_tenant ON users(tenant_id); CREATE INDEX IF NOT EXISTS idx_employees_tenant ON employees(tenant_id);
CREATE INDEX IF NOT EXISTS idx_employees_biometric ON employees(tenant_id, biometric_pin); CREATE INDEX IF NOT EXISTS idx_devices_tenant ON devices(tenant_id);
CREATE INDEX IF NOT EXISTS idx_punch_logs_tenant_time ON punch_logs(tenant_id, punch_time DESC); CREATE INDEX IF NOT EXISTS idx_punch_logs_emp ON punch_logs(employee_id, punch_time DESC);
CREATE INDEX IF NOT EXISTS idx_attendance_tenant_date ON daily_attendance(tenant_id, work_date DESC); CREATE INDEX IF NOT EXISTS idx_attendance_emp_date ON daily_attendance(employee_id, work_date);
CREATE INDEX IF NOT EXISTS idx_leaves_tenant ON leave_requests(tenant_id, status);
ALTER TABLE daily_attendance ADD COLUMN IF NOT EXISTS proposed_out TIMESTAMPTZ; ALTER TABLE daily_attendance ADD COLUMN IF NOT EXISTS correction_reason TEXT;
ALTER TABLE daily_attendance ADD COLUMN IF NOT EXISTS correction_requested_by UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE daily_attendance ADD COLUMN IF NOT EXISTS correction_reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE daily_attendance ADD COLUMN IF NOT EXISTS correction_reviewed_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS payroll_approvals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE, employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    period_month VARCHAR(7) NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'Pending', updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE(tenant_id, employee_id, period_month)
);
CREATE UNIQUE INDEX IF NOT EXISTS unique_tenant_biometric_pin ON employees (tenant_id, biometric_pin) WHERE biometric_pin IS NOT NULL;
UPDATE devices SET status = LOWER(status) WHERE status IN ('Online', 'Offline');
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'devices_status_check') THEN ALTER TABLE devices ADD CONSTRAINT devices_status_check CHECK (status IN ('online', 'offline')); END IF; END $$;
ALTER TABLE users ADD COLUMN IF NOT EXISTS auth_version INT NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID REFERENCES tenants(id) ON DELETE SET NULL, user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    action VARCHAR(100) NOT NULL, entity_type VARCHAR(50), entity_id UUID, metadata JSONB NOT NULL DEFAULT '{}'::jsonb, ip_address VARCHAR(45), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_tenant_time ON audit_logs(tenant_id, created_at DESC); CREATE INDEX IF NOT EXISTS idx_audit_user_time ON audit_logs(user_id, created_at DESC);
ALTER TABLE punch_logs ADD COLUMN IF NOT EXISTS external_event_id VARCHAR(255);
CREATE UNIQUE INDEX IF NOT EXISTS unique_device_external_event ON punch_logs (tenant_id, device_id, external_event_id) WHERE external_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_punch_logs_employee_time ON punch_logs (tenant_id, employee_id, punch_time);
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(); CREATE INDEX IF NOT EXISTS idx_subscriptions_tenant_period ON subscriptions(tenant_id, current_period_end DESC);
CREATE TABLE IF NOT EXISTS branches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE, name VARCHAR(255) NOT NULL, code VARCHAR(50) NOT NULL,
    address TEXT, is_active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT unique_tenant_branch_code UNIQUE (tenant_id, code)
);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS branch_id UUID REFERENCES branches(id) ON DELETE SET NULL;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS branch_id UUID REFERENCES branches(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_branches_tenant ON branches(tenant_id); CREATE INDEX IF NOT EXISTS idx_employees_branch ON employees(tenant_id, branch_id); CREATE INDEX IF NOT EXISTS idx_devices_branch ON devices(tenant_id, branch_id);

CREATE TABLE IF NOT EXISTS leave_policies (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL, paid BOOLEAN NOT NULL DEFAULT TRUE, annual_allowance NUMERIC(6,1) NOT NULL DEFAULT 0,
    max_consecutive_days INT, requires_approval BOOLEAN NOT NULL DEFAULT TRUE, deducts_balance BOOLEAN NOT NULL DEFAULT TRUE,
    carry_forward BOOLEAN NOT NULL DEFAULT FALSE, carry_forward_max NUMERIC(6,1) NOT NULL DEFAULT 0, applicability VARCHAR(20) NOT NULL DEFAULT 'all',
    effective_from DATE NOT NULL DEFAULT CURRENT_DATE, effective_to DATE, is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), CONSTRAINT unique_tenant_leave_policy_name UNIQUE (tenant_id, name)
);
CREATE TABLE IF NOT EXISTS leave_policy_assignments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    policy_id UUID NOT NULL REFERENCES leave_policies(id) ON DELETE CASCADE, employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), CONSTRAINT unique_leave_policy_employee UNIQUE (policy_id, employee_id)
);
CREATE TABLE IF NOT EXISTS leave_balances (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(), tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE, policy_id UUID NOT NULL REFERENCES leave_policies(id) ON DELETE CASCADE,
    leave_year INT NOT NULL, allocated_days NUMERIC(6,1) NOT NULL DEFAULT 0, used_days NUMERIC(6,1) NOT NULL DEFAULT 0, adjustment_days NUMERIC(6,1) NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), CONSTRAINT unique_leave_balance_period UNIQUE (tenant_id, employee_id, policy_id, leave_year)
);
CREATE INDEX IF NOT EXISTS idx_leave_policies_tenant_active ON leave_policies(tenant_id, is_active);
CREATE INDEX IF NOT EXISTS idx_leave_policy_assignments_tenant ON leave_policy_assignments(tenant_id, policy_id, employee_id);
CREATE INDEX IF NOT EXISTS idx_leave_balances_tenant_year ON leave_balances(tenant_id, leave_year, employee_id);
ALTER TABLE leave_requests ALTER COLUMN leave_type TYPE VARCHAR(100);
ALTER TABLE leave_requests ADD COLUMN IF NOT EXISTS leave_policy_id UUID REFERENCES leave_policies(id) ON DELETE SET NULL;
ALTER TABLE leave_requests ADD COLUMN IF NOT EXISTS is_paid BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE leave_requests ADD COLUMN IF NOT EXISTS balance_before NUMERIC(6,1);
ALTER TABLE leave_requests ADD COLUMN IF NOT EXISTS balance_after NUMERIC(6,1);
CREATE INDEX IF NOT EXISTS idx_leave_requests_policy ON leave_requests(tenant_id, leave_policy_id, status);

INSERT INTO leave_policies(tenant_id,name,paid,annual_allowance,max_consecutive_days,requires_approval,deducts_balance,carry_forward,carry_forward_max,applicability,effective_from,is_active)
SELECT t.id,'Sick Leave',TRUE,12,NULL,TRUE,TRUE,FALSE,0,'all',CURRENT_DATE,TRUE FROM tenants t WHERE NOT EXISTS(SELECT 1 FROM leave_policies p WHERE p.tenant_id=t.id AND p.name='Sick Leave');
INSERT INTO leave_policies(tenant_id,name,paid,annual_allowance,max_consecutive_days,requires_approval,deducts_balance,carry_forward,carry_forward_max,applicability,effective_from,is_active)
SELECT t.id,'Casual Leave',TRUE,10,NULL,TRUE,TRUE,FALSE,0,'all',CURRENT_DATE,TRUE FROM tenants t WHERE NOT EXISTS(SELECT 1 FROM leave_policies p WHERE p.tenant_id=t.id AND p.name='Casual Leave');
INSERT INTO leave_policies(tenant_id,name,paid,annual_allowance,max_consecutive_days,requires_approval,deducts_balance,carry_forward,carry_forward_max,applicability,effective_from,is_active)
SELECT t.id,'Paid Leave',TRUE,15,NULL,TRUE,TRUE,FALSE,0,'all',CURRENT_DATE,TRUE FROM tenants t WHERE NOT EXISTS(SELECT 1 FROM leave_policies p WHERE p.tenant_id=t.id AND p.name='Paid Leave');
INSERT INTO leave_policies(tenant_id,name,paid,annual_allowance,max_consecutive_days,requires_approval,deducts_balance,carry_forward,carry_forward_max,applicability,effective_from,is_active)
SELECT t.id,'Unpaid Leave',FALSE,0,NULL,TRUE,FALSE,FALSE,0,'all',CURRENT_DATE,TRUE FROM tenants t WHERE NOT EXISTS(SELECT 1 FROM leave_policies p WHERE p.tenant_id=t.id AND p.name='Unpaid Leave');

CREATE TABLE IF NOT EXISTS attendance_breaks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    work_date DATE NOT NULL,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ended_at TIMESTAMPTZ,
    started_by UUID REFERENCES users(id) ON DELETE SET NULL,
    ended_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT attendance_break_end_after_start CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE INDEX IF NOT EXISTS idx_attendance_breaks_tenant_date ON attendance_breaks(tenant_id, work_date, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_attendance_breaks_active_tenant_date_employee ON attendance_breaks(tenant_id, work_date, employee_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_leave_requests_employee_status_dates ON leave_requests(tenant_id, employee_id, status, start_date, end_date);
CREATE UNIQUE INDEX IF NOT EXISTS unique_active_employee_break ON attendance_breaks(tenant_id, employee_id) WHERE ended_at IS NULL;


CREATE TABLE IF NOT EXISTS company_rules (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    rule_key VARCHAR(80) NOT NULL,
    rule_name VARCHAR(150) NOT NULL,
    description TEXT,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    settings JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT unique_tenant_rule_key UNIQUE (tenant_id, rule_key)
);
CREATE INDEX IF NOT EXISTS idx_company_rules_tenant ON company_rules(tenant_id);


-- Staffivo workforce rules upgrade: holiday calendar and richer attendance metrics.
ALTER TABLE daily_attendance ADD COLUMN IF NOT EXISTS early_leave_minutes INT NOT NULL DEFAULT 0;
ALTER TABLE daily_attendance ADD COLUMN IF NOT EXISTS is_weekly_off BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE daily_attendance ADD COLUMN IF NOT EXISTS is_holiday BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE daily_attendance ADD COLUMN IF NOT EXISTS holiday_name VARCHAR(255);
ALTER TABLE daily_attendance ADD COLUMN IF NOT EXISTS holiday_paid BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE daily_attendance ADD COLUMN IF NOT EXISTS week_of_month INT;
CREATE TABLE IF NOT EXISTS company_holidays (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    holiday_date DATE NOT NULL,
    name VARCHAR(255) NOT NULL,
    paid BOOLEAN NOT NULL DEFAULT TRUE,
    overtime_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    branch_id UUID REFERENCES branches(id) ON DELETE CASCADE,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT unique_tenant_holiday_date_branch UNIQUE (tenant_id, holiday_date, branch_id)
);
CREATE INDEX IF NOT EXISTS idx_company_holidays_tenant_date ON company_holidays(tenant_id, holiday_date);
CREATE UNIQUE INDEX IF NOT EXISTS unique_global_company_holiday_date ON company_holidays(tenant_id, holiday_date) WHERE branch_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS unique_branch_company_holiday_date ON company_holidays(tenant_id, branch_id, holiday_date) WHERE branch_id IS NOT NULL;


-- Finalized Staffivo policy engine extensions.
ALTER TABLE daily_attendance ADD COLUMN IF NOT EXISTS break_minutes INT NOT NULL DEFAULT 0;
ALTER TABLE daily_attendance ADD COLUMN IF NOT EXISTS excess_break_minutes INT NOT NULL DEFAULT 0;
ALTER TABLE daily_attendance ADD COLUMN IF NOT EXISTS open_break BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS company_rule_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    rule_key VARCHAR(80) NOT NULL,
    version_no INT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    settings JSONB NOT NULL DEFAULT '{}'::jsonb,
    effective_from DATE NOT NULL DEFAULT CURRENT_DATE,
    changed_by UUID REFERENCES users(id) ON DELETE SET NULL,
    reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT unique_company_rule_version UNIQUE (tenant_id, rule_key, version_no)
);
CREATE INDEX IF NOT EXISTS idx_company_rule_versions_tenant_key_date
  ON company_rule_versions(tenant_id, rule_key, effective_from DESC, version_no DESC);

CREATE TABLE IF NOT EXISTS salary_advances (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    original_amount NUMERIC(12,2) NOT NULL,
    remaining_balance NUMERIC(12,2) NOT NULL,
    monthly_deduction NUMERIC(12,2) NOT NULL,
    start_month VARCHAR(7) NOT NULL,
    notes TEXT,
    status VARCHAR(30) NOT NULL DEFAULT 'Active',
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_salary_advances_tenant_employee_status
  ON salary_advances(tenant_id, employee_id, status);

CREATE TABLE IF NOT EXISTS overtime_approvals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    work_date DATE NOT NULL,
    overtime_minutes INT NOT NULL DEFAULT 0,
    status VARCHAR(20) NOT NULL DEFAULT 'Pending',
    reason TEXT,
    approved_by UUID REFERENCES users(id) ON DELETE SET NULL,
    approved_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT unique_overtime_approval UNIQUE (tenant_id, employee_id, work_date)
);
CREATE INDEX IF NOT EXISTS idx_overtime_approvals_tenant_period
  ON overtime_approvals(tenant_id, work_date, status);


-- Payroll approval evidence: additive migration for detecting rows changed after approval.
ALTER TABLE payroll_approvals ADD COLUMN IF NOT EXISTS approved_net NUMERIC(14,2);
ALTER TABLE payroll_approvals ADD COLUMN IF NOT EXISTS approved_hash VARCHAR(128);

-- Per-day leave allocation preserves mixed paid/unpaid days without rewriting historical requests.
CREATE TABLE IF NOT EXISTS leave_day_allocations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    leave_request_id UUID NOT NULL REFERENCES leave_requests(id) ON DELETE CASCADE,
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    policy_id UUID REFERENCES leave_policies(id) ON DELETE SET NULL,
    work_date DATE NOT NULL,
    units NUMERIC(4,2) NOT NULL DEFAULT 1,
    is_paid BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT unique_leave_day_allocation UNIQUE (tenant_id, leave_request_id, work_date),
    CONSTRAINT leave_day_allocation_units_positive CHECK (units > 0 AND units <= 1)
);
CREATE INDEX IF NOT EXISTS idx_leave_allocations_tenant_date
    ON leave_day_allocations(tenant_id, work_date);
CREATE INDEX IF NOT EXISTS idx_leave_allocations_employee_date
    ON leave_day_allocations(tenant_id, employee_id, work_date);
