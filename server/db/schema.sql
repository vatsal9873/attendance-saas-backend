-- ============================================================================
-- Multi-Tenant Biometric Attendance SaaS Database Schema (PostgreSQL)
-- ============================================================================

-- Enable UUID extension if available
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. TENANTS (Client Organizations / Companies)
CREATE TABLE IF NOT EXISTS tenants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    slug VARCHAR(64) UNIQUE NOT NULL,
    name VARCHAR(255) NOT NULL,
    -- 'free', 'starter', 'pro', 'enterprise'
    plan_tier VARCHAR(50) NOT NULL DEFAULT 'free',
    -- 'active', 'trial', 'suspended'
    status VARCHAR(50) NOT NULL DEFAULT 'active',
    max_employees INT NOT NULL DEFAULT 25,
    max_devices INT NOT NULL DEFAULT 2,
    billing_email VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. SUBSCRIPTIONS & BILLING
CREATE TABLE IF NOT EXISTS subscriptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    plan_tier VARCHAR(50) NOT NULL DEFAULT 'starter',
    -- 'trialing', 'active', 'past_due', 'canceled'
    status VARCHAR(50) NOT NULL DEFAULT 'trialing',
    -- 'monthly', 'yearly'
    billing_cycle VARCHAR(20) NOT NULL DEFAULT 'monthly',
    amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
    currency VARCHAR(10) NOT NULL DEFAULT 'INR',
    current_period_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    current_period_end TIMESTAMPTZ,
    -- 'manual', 'razorpay', 'stripe'
    provider VARCHAR(50) DEFAULT 'manual',
    provider_sub_id VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. USERS (SaaS SuperAdmin & Tenant Staff)
-- tenant_id IS NULL for SuperAdmin (SaaS owner)
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    name VARCHAR(255) NOT NULL,
    -- 'superadmin', 'owner', 'admin', 'manager', 'viewer', 'employee'
    role VARCHAR(50) NOT NULL DEFAULT 'viewer',
    title VARCHAR(255),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    auth_version INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. BIOMETRIC DEVICES (Physical Hardware at Tenant Locations)
CREATE TABLE IF NOT EXISTS devices (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    serial_number VARCHAR(100) NOT NULL,
    -- 'fingerprint', 'face', 'rfid', 'hybrid'
    device_type VARCHAR(50) NOT NULL DEFAULT 'fingerprint',
    -- Hashed device secret for punch ingestion
    api_key_hash VARCHAR(255) NOT NULL,
    location VARCHAR(255),
    -- 'online', 'offline'
    status VARCHAR(50) NOT NULL DEFAULT 'offline',
    ip_address VARCHAR(45),
    last_heartbeat TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT unique_tenant_device_serial UNIQUE (tenant_id, serial_number)
);

-- 5. SHIFTS & WORK SCHEDULES
CREATE TABLE IF NOT EXISTS shifts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    grace_period_minutes INT NOT NULL DEFAULT 10,
    -- Day-wise rules: { mon: { working: true, start: "09:00", end: "18:00", isHalfDay: false }, ... }
    schedule JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. EMPLOYEES
CREATE TABLE IF NOT EXISTS employees (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    emp_code VARCHAR(50) NOT NULL,
    name VARCHAR(255) NOT NULL,
    email VARCHAR(255),
    phone VARCHAR(50),
    department VARCHAR(100),
    role VARCHAR(100),
    base_salary NUMERIC(12, 2) NOT NULL DEFAULT 0.00,
    shift_id UUID REFERENCES shifts(id) ON DELETE SET NULL,
    assigned_device_id UUID REFERENCES devices(id) ON DELETE SET NULL,
    -- Hardware PIN/ID stored on the biometric machine
    biometric_pin VARCHAR(50),
    -- 'Active', 'Inactive', 'Resigned'
    status VARCHAR(50) NOT NULL DEFAULT 'Active',
    date_joined DATE NOT NULL DEFAULT CURRENT_DATE,
    leave_balances JSONB NOT NULL DEFAULT '{"sick":{"total":12,"used":0},"casual":{"total":10,"used":0},"paid":{"total":15,"used":0}}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT unique_tenant_emp_code UNIQUE (tenant_id, emp_code)
);

-- 7. PUNCH LOGS (Raw Biometric Events from Hardware)
CREATE TABLE IF NOT EXISTS punch_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    device_id UUID REFERENCES devices(id) ON DELETE SET NULL,
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    punch_time TIMESTAMPTZ NOT NULL,
    -- 'in', 'out', 'auto'
    punch_type VARCHAR(20) NOT NULL DEFAULT 'auto',
    -- 'fingerprint', 'face', 'rfid', 'manual'
    verify_mode VARCHAR(50) NOT NULL DEFAULT 'fingerprint',
    raw_payload JSONB,
    -- Optional hardware event ID used for safe offline-sync retries.
    external_event_id VARCHAR(255),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. DAILY ATTENDANCE (Aggregated / Evaluated Daily Summaries)
CREATE TABLE IF NOT EXISTS daily_attendance (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    work_date DATE NOT NULL,
    shift_id UUID REFERENCES shifts(id) ON DELETE SET NULL,
    -- 'Present', 'Late', 'Half Day', 'Absent', 'On Leave', 'Off'
    status VARCHAR(50) NOT NULL,
    first_in TIMESTAMPTZ,
    last_out TIMESTAMPTZ,
    effective_minutes INT NOT NULL DEFAULT 0,
    expected_minutes INT NOT NULL DEFAULT 0,
    overtime_minutes INT NOT NULL DEFAULT 0,
    late_minutes INT NOT NULL DEFAULT 0,
    is_half_day BOOLEAN NOT NULL DEFAULT FALSE,
    correction_requested BOOLEAN NOT NULL DEFAULT FALSE,
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT unique_tenant_emp_daily UNIQUE (tenant_id, employee_id, work_date)
);

-- 9. LEAVE REQUESTS
CREATE TABLE IF NOT EXISTS leave_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    -- 'Sick Leave', 'Casual Leave', 'Paid Leave', 'Unpaid Leave'
    leave_type VARCHAR(50) NOT NULL,
    start_date DATE NOT NULL,
    end_date DATE NOT NULL,
    days_count NUMERIC(4, 1) NOT NULL,
    reason TEXT,
    -- 'Pending', 'Approved', 'Rejected'
    status VARCHAR(50) NOT NULL DEFAULT 'Pending',
    applied_on DATE NOT NULL DEFAULT CURRENT_DATE,
    reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 10. PAYROLL RUNS
CREATE TABLE IF NOT EXISTS payroll_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    -- e.g. '2026-09'
    period_month VARCHAR(7) NOT NULL,
    total_payout NUMERIC(14, 2) NOT NULL DEFAULT 0.00,
    -- 'Draft', 'Finalized', 'Paid'
    status VARCHAR(50) NOT NULL DEFAULT 'Draft',
    summary JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finalized_at TIMESTAMPTZ,
    CONSTRAINT unique_tenant_payroll_period UNIQUE (tenant_id, period_month)
);

-- ============================================================================
-- Performance Indexes for Real-Time Querying & Strict Tenant Isolation
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_users_tenant ON users(tenant_id);
CREATE INDEX IF NOT EXISTS idx_employees_tenant ON employees(tenant_id);
CREATE INDEX IF NOT EXISTS idx_employees_biometric ON employees(tenant_id, biometric_pin);
CREATE INDEX IF NOT EXISTS idx_devices_tenant ON devices(tenant_id);
CREATE INDEX IF NOT EXISTS idx_punch_logs_tenant_time ON punch_logs(tenant_id, punch_time DESC);
CREATE INDEX IF NOT EXISTS idx_punch_logs_emp ON punch_logs(employee_id, punch_time DESC);
CREATE INDEX IF NOT EXISTS idx_attendance_tenant_date ON daily_attendance(tenant_id, work_date DESC);
CREATE INDEX IF NOT EXISTS idx_attendance_emp_date ON daily_attendance(employee_id, work_date);
CREATE INDEX IF NOT EXISTS idx_leaves_tenant ON leave_requests(tenant_id, status);

-- ============================================================================
-- Additive migration: attendance correction workflow (safe to re-run; ADD COLUMN
-- IF NOT EXISTS works whether this runs against a fresh DB or one that already
-- has the table from an earlier deploy).
-- ============================================================================
ALTER TABLE daily_attendance ADD COLUMN IF NOT EXISTS proposed_out TIMESTAMPTZ;
ALTER TABLE daily_attendance ADD COLUMN IF NOT EXISTS correction_reason TEXT;

-- ============================================================================
-- Additive migration: manual payroll approval workflow. An employee's payroll for a
-- given month defaults to Pending; an Owner/Admin must explicitly mark it Ready before
-- it's included in that month's paid total / finalized run.
-- ============================================================================
CREATE TABLE IF NOT EXISTS payroll_approvals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    employee_id UUID NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    period_month VARCHAR(7) NOT NULL,
    -- 'Pending' or 'Ready'
    status VARCHAR(20) NOT NULL DEFAULT 'Pending',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(tenant_id, employee_id, period_month)
);

-- Phase 1 hardening: unique biometric identifiers within each tenant.
CREATE UNIQUE INDEX IF NOT EXISTS unique_tenant_biometric_pin
    ON employees (tenant_id, biometric_pin)
    WHERE biometric_pin IS NOT NULL;

-- Normalize legacy device status values before enforcing the allowed values.
UPDATE devices SET status = LOWER(status) WHERE status IN ('Online', 'Offline');
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'devices_status_check') THEN
    ALTER TABLE devices ADD CONSTRAINT devices_status_check CHECK (status IN ('online', 'offline'));
  END IF;
END $$;


-- Phase 4 security: invalidate all JWT sessions for a user when their access/password changes.
ALTER TABLE users ADD COLUMN IF NOT EXISTS auth_version INT NOT NULL DEFAULT 0;

-- Phase 4 audit trail for security-sensitive administrative actions.
CREATE TABLE IF NOT EXISTS audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID REFERENCES tenants(id) ON DELETE SET NULL,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    action VARCHAR(100) NOT NULL,
    entity_type VARCHAR(50),
    entity_id UUID,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    ip_address VARCHAR(45),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_tenant_time ON audit_logs(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_user_time ON audit_logs(user_id, created_at DESC);


-- Phase 5: biometric ingestion hardening / offline sync idempotency.
ALTER TABLE punch_logs ADD COLUMN IF NOT EXISTS external_event_id VARCHAR(255);
CREATE UNIQUE INDEX IF NOT EXISTS unique_device_external_event
  ON punch_logs (tenant_id, device_id, external_event_id)
  WHERE external_event_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_punch_logs_employee_time
  ON punch_logs (tenant_id, employee_id, punch_time);

-- Phase 6: subscription lifecycle + basic SaaS customer operations.
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE INDEX IF NOT EXISTS idx_subscriptions_tenant_period ON subscriptions(tenant_id, current_period_end DESC);

-- Phase 6: company branches. Employees can optionally belong to a branch while retaining
-- tenant-wide reporting and strict tenant isolation.
CREATE TABLE IF NOT EXISTS branches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    code VARCHAR(50) NOT NULL,
    address TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT unique_tenant_branch_code UNIQUE (tenant_id, code)
);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS branch_id UUID REFERENCES branches(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_branches_tenant ON branches(tenant_id);
CREATE INDEX IF NOT EXISTS idx_employees_branch ON employees(tenant_id, branch_id);
