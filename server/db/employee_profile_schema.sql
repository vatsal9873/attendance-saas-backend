-- Employee onboarding/profile extension. Sensitive identity and banking values are encrypted
-- by server/services/employee_privacy_service.js before storage.

ALTER TABLE employees ADD COLUMN IF NOT EXISTS photo_url TEXT;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS personal_email VARCHAR(255);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS gender VARCHAR(30);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS employment_type VARCHAR(50) NOT NULL DEFAULT 'full_time';
ALTER TABLE employees ADD COLUMN IF NOT EXISTS reporting_manager_id UUID REFERENCES employees(id) ON DELETE SET NULL;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS rfid_card VARCHAR(100);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS fingerprint_enrollment_status VARCHAR(30) NOT NULL DEFAULT 'not_enrolled';
ALTER TABLE employees ADD COLUMN IF NOT EXISTS face_enrollment_status VARCHAR(30) NOT NULL DEFAULT 'not_enrolled';
ALTER TABLE employees ADD COLUMN IF NOT EXISTS weekly_off_day VARCHAR(20) DEFAULT 'Sunday';
ALTER TABLE employees ADD COLUMN IF NOT EXISTS attendance_policy VARCHAR(100);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS late_policy VARCHAR(100);

CREATE TABLE IF NOT EXISTS employee_profiles (
    employee_id UUID PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE,
    date_of_birth DATE,
    current_address TEXT,
    permanent_address TEXT,
    city VARCHAR(100),
    state VARCHAR(100),
    pincode VARCHAR(20),
    country VARCHAR(100) DEFAULT 'India',
    monthly_ctc NUMERIC(12,2),
    basic_salary NUMERIC(12,2),
    hra NUMERIC(12,2),
    special_allowance NUMERIC(12,2),
    variable_pay NUMERIC(12,2),
    overtime_rate NUMERIC(12,2),
    pf_applicable BOOLEAN NOT NULL DEFAULT FALSE,
    esic_applicable BOOLEAN NOT NULL DEFAULT FALSE,
    pt_applicable BOOLEAN NOT NULL DEFAULT FALSE,
    tds_applicable BOOLEAN NOT NULL DEFAULT FALSE,
    emergency_contact_name VARCHAR(255),
    emergency_contact_relationship VARCHAR(100),
    emergency_contact_phone VARCHAR(50),
    emergency_contact_alternate_phone VARCHAR(50),
    emergency_contact_address TEXT,
    nominee_name VARCHAR(255),
    nominee_relationship VARCHAR(100),
    nominee_date_of_birth DATE,
    nominee_phone VARCHAR(50),
    nominee_address TEXT,
    nominee_percentage NUMERIC(5,2),
    documents_received JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS employee_private_data (
    employee_id UUID PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE,
    encrypted_payload TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_employee_profiles_city_state ON employee_profiles(city, state);
CREATE INDEX IF NOT EXISTS idx_employees_manager ON employees(tenant_id, reporting_manager_id);
CREATE INDEX IF NOT EXISTS idx_employees_rfid ON employees(tenant_id, rfid_card);

CREATE UNIQUE INDEX IF NOT EXISTS unique_tenant_employee_rfid
  ON employees(tenant_id, rfid_card)
  WHERE rfid_card IS NOT NULL AND rfid_card <> '';

CREATE OR REPLACE FUNCTION touch_employee_profile_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_employee_profiles_updated_at ON employee_profiles;
CREATE TRIGGER trg_employee_profiles_updated_at
BEFORE UPDATE ON employee_profiles
FOR EACH ROW EXECUTE FUNCTION touch_employee_profile_updated_at();
