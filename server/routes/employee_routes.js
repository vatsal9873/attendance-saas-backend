const express = require('express');
const { query, getClient } = require('../config/database');
const { verifyToken, requireRoles } = require('../middleware/auth');
const { tenantContext } = require('../middleware/tenant_context');
const { checkEmployeeQuota } = require('../middleware/quota_guard');
const { audit } = require('../services/audit_service');
const { formatISTTime } = require('../utils/istTime');
const { encryptObject, decryptObject, encryptBuffer, decryptBuffer, maskPrivateData } = require('../services/employee_privacy_service');

const router = express.Router();
router.use(verifyToken, tenantContext);

const ALLOWED_EMPLOYEE_STATUSES = ['Active', 'Inactive', 'Resigned'];
const DOCUMENT_RULES = {
  aadhaar: ['Aadhaar card', ['application/pdf', 'image/jpeg', 'image/png', 'image/webp']],
  pan: ['PAN card', ['application/pdf', 'image/jpeg', 'image/png', 'image/webp']],
  bankProof: ['Bank account proof / cancelled cheque', ['application/pdf', 'image/jpeg', 'image/png', 'image/webp']],
  addressProof: ['Address proof', ['application/pdf', 'image/jpeg', 'image/png', 'image/webp']],
  appointmentLetter: ['Appointment letter', ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']],
  offerLetter: ['Offer letter', ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']],
  educationProof: ['Education proof', ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']],
  experienceProof: ['Experience proof', ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']],
  other: ['Other document', ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']],
  profilePhoto: ['Profile photo', ['image/jpeg', 'image/png', 'image/webp']],
};
const MAX_EMPLOYEE_DOCUMENT_BYTES = 1.5 * 1024 * 1024;

const EMPLOYEE_DELETE_LINKS = [
  { key: 'punchLogs', table: 'punch_logs', tenantScoped: true },
  { key: 'attendanceRecords', table: 'daily_attendance', tenantScoped: true },
  { key: 'leaveRequests', table: 'leave_requests', tenantScoped: true },
  { key: 'payrollApprovals', table: 'payroll_approvals', tenantScoped: true },
  { key: 'salaryAdvances', table: 'salary_advances', tenantScoped: true },
  { key: 'overtimeApprovals', table: 'overtime_approvals', tenantScoped: true },
  { key: 'breakRecords', table: 'attendance_breaks', tenantScoped: true },
  { key: 'leavePolicyAssignments', table: 'leave_policy_assignments', tenantScoped: true },
  { key: 'leaveBalances', table: 'leave_balances', tenantScoped: true },
  { key: 'employeeDocuments', table: 'employee_documents', tenantScoped: true },
  { key: 'employeeStatusHistory', table: 'employee_status_history', tenantScoped: true },
  { key: 'employeeProfile', table: 'employee_profiles', tenantScoped: false },
  { key: 'employeePrivateData', table: 'employee_private_data', tenantScoped: false },
];

async function getEmployeeLinkedRecordCounts(dbClient, employeeId, tenantId) {
  const counts = {};
  for (const item of EMPLOYEE_DELETE_LINKS) {
    const sql = item.tenantScoped
      ? 'SELECT COUNT(*)::int AS total FROM ' + item.table + ' WHERE employee_id=$1 AND tenant_id=$2'
      : 'SELECT COUNT(*)::int AS total FROM ' + item.table + ' WHERE employee_id=$1';
    const params = item.tenantScoped ? [employeeId, tenantId] : [employeeId];
    const result = await dbClient.query(sql, params);
    counts[item.key] = Number(result.rows[0]?.total || 0);
  }
  return counts;
}


function normalizeDocumentBase64(value) {
  const text = String(value || '').trim();
  const match = /^data:[^;]+;base64,(.+)$/i.exec(text);
  return match ? match[1] : text;
}

function safeDocumentName(value) {
  const name = String(value || '').trim().replace(/\\/g, '/').split('/').pop() || 'document';
  if (name.length > 255) return name.slice(-255);
  return name;
}

async function validateForeignKeys({ tenantId, shiftId, assignedDeviceId, branchId, reportingManagerId, employeeId }) {
  if (shiftId) {
    const r = await query('SELECT id FROM shifts WHERE id = $1 AND tenant_id = $2', [shiftId, tenantId]);
    if (!r.rows.length) return 'Selected shift does not belong to this organization.';
  }
  if (assignedDeviceId) {
    const r = await query('SELECT id FROM devices WHERE id = $1 AND tenant_id = $2', [assignedDeviceId, tenantId]);
    if (!r.rows.length) return 'Selected device does not belong to this organization.';
  }
  if (branchId) {
    const r = await query('SELECT id FROM branches WHERE id = $1 AND tenant_id = $2 AND is_active = TRUE', [branchId, tenantId]);
    if (!r.rows.length) return 'Selected branch does not belong to this organization or is inactive.';
  }
  if (reportingManagerId) {
    if (employeeId && reportingManagerId === employeeId) return 'An employee cannot report to themselves.';
    const r = await query("SELECT id FROM employees WHERE id = $1 AND tenant_id = $2 AND status = 'Active'", [reportingManagerId, tenantId]);
    if (!r.rows.length) return 'Selected reporting manager does not belong to this organization or is inactive.';
  }
  return null;
}

function cleanString(value, max = 255) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  if (!text) return null;
  return text.length <= max ? text : text.slice(0, max);
}

function nullableNumber(value, label, max = 999999999) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > max) throw new Error(`${label} must be a non-negative number.`);
  return n;
}

function validateDate(value, label) {
  if (value === undefined || value === null || value === '') return null;
  const text = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new Error(`${label} must use YYYY-MM-DD format.`);
  const date = new Date(`${text}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) throw new Error(`${label} is not a valid date.`);
  return text;
}

function sanitizeDocuments(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const allowed = ['aadhaar', 'pan', 'bankProof', 'addressProof', 'appointmentLetter', 'offerLetter', 'educationProof', 'experienceProof', 'other'];
  const out = {};
  for (const key of allowed) out[key] = Boolean(value[key]);
  return out;
}

function privatePayloadFromBody(body) {
  const raw = {
    aadhaar: cleanString(body.aadhaar, 40),
    pan: cleanString(body.pan, 20)?.toUpperCase(),
    uan: cleanString(body.uan, 30),
    esicIp: cleanString(body.esicIp, 30),
    bankName: cleanString(body.bankName, 255),
    bankAccountHolderName: cleanString(body.bankAccountHolderName, 255),
    bankAccountNumber: cleanString(body.bankAccountNumber, 50),
    ifsc: cleanString(body.ifsc, 20)?.toUpperCase(),
    bankBranch: cleanString(body.bankBranch, 255),
    paymentMode: cleanString(body.paymentMode, 50),
  };
  if (raw.aadhaar && !/^\d{12}$/.test(raw.aadhaar.replace(/\D/g, ''))) throw new Error('Aadhaar must contain exactly 12 digits.');
  if (raw.pan && !/^[A-Z0-9]{10}$/.test(raw.pan)) throw new Error('PAN must contain 10 alphanumeric characters.');
  if (raw.uan && !/^\d{4,20}$/.test(raw.uan)) throw new Error('UAN must contain digits only.');
  if (raw.ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(raw.ifsc)) throw new Error('Please provide a valid IFSC code.');
  if (raw.paymentMode && !['bank_transfer', 'cash', 'cheque', 'upi', 'other'].includes(raw.paymentMode)) throw new Error('Invalid payment mode.');
  return raw;
}

router.get('/', async (req, res) => {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const params = [req.tenantId];
    const searchClause = search ? `AND (e.name ILIKE $2 OR e.emp_code ILIKE $2 OR COALESCE(e.department,'') ILIKE $2)` : '';
    if (search) params.push(`%${search}%`);
    const employeesRes = await query(
      `SELECT e.*, s.name AS shift_name, d.name AS assigned_device_name, b.name AS branch_name, b.code AS branch_code,
              m.name AS reporting_manager_name
       FROM employees e
       LEFT JOIN shifts s ON e.shift_id = s.id
       LEFT JOIN devices d ON e.assigned_device_id = d.id
       LEFT JOIN branches b ON e.branch_id = b.id
       LEFT JOIN employees m ON e.reporting_manager_id = m.id
       WHERE e.tenant_id = $1 ${searchClause}
       ORDER BY e.created_at DESC`,
      params
    );
    const lastPunchRes = await query(
      `SELECT employee_id, work_date, first_in FROM daily_attendance
       WHERE tenant_id = $1 AND first_in IS NOT NULL ORDER BY work_date DESC`,
      [req.tenantId]
    );
    const lastCheckInByEmployee = {};
    for (const row of lastPunchRes.rows) {
      if (!lastCheckInByEmployee[row.employee_id]) {
        lastCheckInByEmployee[row.employee_id] = `${row.work_date.toISOString().slice(0, 10)} ${formatISTTime(row.first_in)}`;
      }
    }
    const employees = employeesRes.rows.map(e => {
      const safe = { ...e, last_check_in: lastCheckInByEmployee[e.id] || null };
      if (!['owner', 'admin'].includes(req.user.role)) {
        delete safe.base_salary;
        delete safe.biometric_pin;
        delete safe.leave_balances;
      }
      return safe;
    });
    res.json({ employees, total: employees.length });
  } catch (err) {
    console.error('[Get Employees Error]', err);
    res.status(500).json({ error: 'Failed to fetch employees.' });
  }
});

router.post('/', requireRoles('owner', 'admin', 'manager'), checkEmployeeQuota, async (req, res) => {
  const body = req.body || {};
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim() : '';
  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  const department = typeof body.department === 'string' ? body.department.trim() : '';
  const role = typeof body.role === 'string' ? body.role.trim() : '';
  const empCodeInput = typeof body.empCode === 'string' ? body.empCode.trim() : '';
  const biometricPinInput = body.biometricPin === undefined || body.biometricPin === null ? '' : String(body.biometricPin).trim();
  const baseSalary = body.baseSalary;
  const dateJoined = validateDate(body.dateJoined, 'Joining date');
  const { shiftId, assignedDeviceId, branchId } = body;
  const salaryUnit = String(body.salaryUnit || 'month').trim().toLowerCase();
  if (!['month', 'day', 'hour'].includes(salaryUnit)) return res.status(400).json({ error: 'Salary unit must be month, day, or hour.' });

  if (!name || !department || !role || baseSalary === undefined || baseSalary === null || baseSalary === '' || !Number.isFinite(Number(baseSalary)) || Number(baseSalary) < 0) {
    return res.status(400).json({ error: 'name, department, role, and a non-negative baseSalary are required' });
  }
  if (name.length > 255 || department.length > 100 || role.length > 100) {
    return res.status(400).json({ error: 'name, department, and role exceed the allowed length.' });
  }
  if (empCodeInput && empCodeInput.length > 50) return res.status(400).json({ error: 'Employee code must be 50 characters or fewer.' });
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Please provide a valid email address.' });
  if (biometricPinInput && !/^\d{1,20}$/.test(biometricPinInput)) return res.status(400).json({ error: 'Biometric PIN must contain digits only and be at most 20 digits.' });

  try {
    const foreignKeyError = await validateForeignKeys({ tenantId: req.tenantId, shiftId, assignedDeviceId, branchId });
    if (foreignKeyError) return res.status(400).json({ error: foreignKeyError });

    const latestCodeRes = await query(
      `SELECT emp_code FROM employees
       WHERE tenant_id = $1 AND emp_code LIKE 'EMP-%'`,
      [req.tenantId]
    );
    let latestNumber = 1000;
    for (const row of latestCodeRes.rows) {
      const match = /^EMP-(\d+)$/.exec(String(row.emp_code || ''));
      if (match) latestNumber = Math.max(latestNumber, Number(match[1]));
    }
    let finalEmpCode = empCodeInput || `EMP-${Math.max(1001, latestNumber + 1)}`;
    const finalPin = biometricPinInput || finalEmpCode;

    const duplicate = await query(
      `SELECT emp_code, biometric_pin FROM employees
       WHERE tenant_id = $1 AND (emp_code = $2 OR biometric_pin = $3)
       LIMIT 1`,
      [req.tenantId, finalEmpCode, finalPin]
    );
    if (duplicate.rows.length) {
      const row = duplicate.rows[0];
      if (row.emp_code === finalEmpCode && row.biometric_pin === finalPin) {
        return res.status(409).json({ error: 'Employee code and biometric PIN already exist in this organization.' });
      }
      if (row.emp_code === finalEmpCode) return res.status(409).json({ error: 'Employee code already exists in this organization.' });
      return res.status(409).json({ error: 'Biometric PIN already exists in this organization.' });
    }

    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const insertRes = await query(
          `INSERT INTO employees (tenant_id, emp_code, name, email, phone, department, role, base_salary, salary_unit, shift_id, assigned_device_id, biometric_pin, branch_id, date_joined, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, COALESCE($14::date, CURRENT_DATE), 'Active')
           RETURNING *`,
          [req.tenantId, finalEmpCode, name, email || null, phone || null, department, role,
           Number(baseSalary), salaryUnit, shiftId || null, assignedDeviceId || null, finalPin, branchId || null, dateJoined]
        );
        const createdId = insertRes.rows[0].id;
        await query('INSERT INTO employee_profiles(employee_id) VALUES($1) ON CONFLICT(employee_id) DO NOTHING', [createdId]);
        await query('INSERT INTO employee_status_history(tenant_id,employee_id,previous_status,new_status,reason,changed_by) VALUES($1,$2,$3,$4,$5,$6)', [req.tenantId, createdId, null, 'Active', 'Employee created', req.user.id]);
        await audit({ tenantId: req.tenantId, userId: req.user.id, action: 'employee.created', entityType: 'employee', entityId: createdId, ipAddress: req.ip });
        return res.status(201).json({ employee: insertRes.rows[0] });
      } catch (err) {
        if (err.code !== '23505' || empCodeInput || biometricPinInput) throw err;
        const current = Number(finalEmpCode.slice(4));
        finalEmpCode = `EMP-${current + 1}`;
      }
    }
    return res.status(409).json({ error: 'Could not allocate a unique employee code. Please provide an employee code manually and try again.' });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Employee code or biometric PIN already exists in this organization.' });
    console.error('[Create Employee Error]', err);
    res.status(500).json({ error: 'Failed to create employee.' });
  }
});

router.get('/:id/profile', requireRoles('owner', 'admin', 'manager', 'viewer'), async (req, res) => {
  try {
    const employeeRes = await query(
      `SELECT e.*, b.name AS branch_name, b.code AS branch_code, s.name AS shift_name, d.name AS assigned_device_name,
              m.name AS reporting_manager_name
       FROM employees e
       LEFT JOIN branches b ON b.id=e.branch_id
       LEFT JOIN shifts s ON s.id=e.shift_id
       LEFT JOIN devices d ON d.id=e.assigned_device_id
       LEFT JOIN employees m ON m.id=e.reporting_manager_id
       WHERE e.id=$1 AND e.tenant_id=$2`,
      [req.params.id, req.tenantId]
    );
    if (!employeeRes.rows.length) return res.status(404).json({ error: 'Employee not found.' });
    const profileRes = await query('SELECT * FROM employee_profiles WHERE employee_id=$1', [req.params.id]);
    const privateRes = await query('SELECT encrypted_payload FROM employee_private_data WHERE employee_id=$1', [req.params.id]);
    const decrypted = privateRes.rows.length ? decryptObject(privateRes.rows[0].encrypted_payload) : {};
    const isSensitiveAllowed = ['owner', 'admin'].includes(req.user.role) && String(req.query.includeSensitive) === 'true';
    const safeEmployee = { ...employeeRes.rows[0] };
    if (!['owner', 'admin'].includes(req.user.role)) {
      delete safeEmployee.base_salary;
      delete safeEmployee.biometric_pin;
      delete safeEmployee.leave_balances;
    }
    res.json({
      employee: safeEmployee,
      profile: profileRes.rows[0] || null,
      private: isSensitiveAllowed ? decrypted : maskPrivateData(decrypted),
      sensitiveIncluded: isSensitiveAllowed,
    });
  } catch (err) {
    console.error('[Get Employee Profile Error]', err);
    res.status(500).json({ error: 'Failed to fetch employee profile.' });
  }
});

async function saveBasicProfile(req, res, allowSensitive) {
  const body = req.body || {};
  const employeeId = req.params.id;
  const employeeRes = await query('SELECT id FROM employees WHERE id=$1 AND tenant_id=$2', [employeeId, req.tenantId]);
  if (!employeeRes.rows.length) return res.status(404).json({ error: 'Employee not found.' });

  const foreignKeyError = await validateForeignKeys({ tenantId: req.tenantId, reportingManagerId: body.reportingManagerId, employeeId });
  if (foreignKeyError) return res.status(400).json({ error: foreignKeyError });

  try {
    const dateOfBirth = validateDate(body.dateOfBirth, 'Date of birth');
    let protectedExisting = {};
    if (!allowSensitive) {
      const existingProfile = await query(
        'SELECT monthly_ctc,basic_salary,hra,special_allowance,variable_pay,overtime_rate,pf_applicable,esic_applicable,pt_applicable,tds_applicable FROM employee_profiles WHERE employee_id=$1',
        [employeeId]
      );
      const row = existingProfile.rows[0] || {};
      protectedExisting = {
        monthlyCtc: row.monthly_ctc == null ? null : Number(row.monthly_ctc),
        basicSalary: row.basic_salary == null ? null : Number(row.basic_salary),
        hra: row.hra == null ? null : Number(row.hra),
        specialAllowance: row.special_allowance == null ? null : Number(row.special_allowance),
        variablePay: row.variable_pay == null ? null : Number(row.variable_pay),
        overtimeRate: row.overtime_rate == null ? null : Number(row.overtime_rate),
        pfApplicable: Boolean(row.pf_applicable),
        esicApplicable: Boolean(row.esic_applicable),
        ptApplicable: Boolean(row.pt_applicable),
        tdsApplicable: Boolean(row.tds_applicable),
      };
    }
    let protectedDateJoined = null;
    const currentEmployee = await query('SELECT date_joined FROM employees WHERE id=$1 AND tenant_id=$2', [employeeId, req.tenantId]);
    if (currentEmployee.rows.length) protectedDateJoined = currentEmployee.rows[0].date_joined;
    const nomineeDob = validateDate(body.nomineeDateOfBirth, 'Nominee date of birth');
    const profile = {
      dateOfBirth,
      currentAddress: cleanString(body.currentAddress, 2000),
      permanentAddress: cleanString(body.permanentAddress, 2000),
      city: cleanString(body.city, 100),
      state: cleanString(body.state, 100),
      pincode: cleanString(body.pincode, 20),
      country: cleanString(body.country, 100) || 'India',
      monthlyCtc: allowSensitive ? nullableNumber(body.monthlyCtc, 'Monthly CTC') : protectedExisting.monthlyCtc,
      basicSalary: allowSensitive ? nullableNumber(body.basicSalary, 'Basic salary') : protectedExisting.basicSalary,
      hra: allowSensitive ? nullableNumber(body.hra, 'HRA') : protectedExisting.hra,
      specialAllowance: allowSensitive ? nullableNumber(body.specialAllowance, 'Special allowance') : protectedExisting.specialAllowance,
      variablePay: allowSensitive ? nullableNumber(body.variablePay, 'Variable pay') : protectedExisting.variablePay,
      overtimeRate: allowSensitive ? nullableNumber(body.overtimeRate, 'Overtime rate') : protectedExisting.overtimeRate,
      pfApplicable: allowSensitive ? Boolean(body.pfApplicable) : protectedExisting.pfApplicable,
      esicApplicable: allowSensitive ? Boolean(body.esicApplicable) : protectedExisting.esicApplicable,
      ptApplicable: allowSensitive ? Boolean(body.ptApplicable) : protectedExisting.ptApplicable,
      tdsApplicable: allowSensitive ? Boolean(body.tdsApplicable) : protectedExisting.tdsApplicable,
      emergencyContactName: cleanString(body.emergencyContactName),
      emergencyContactRelationship: cleanString(body.emergencyContactRelationship, 100),
      emergencyContactPhone: cleanString(body.emergencyContactPhone, 50),
      emergencyContactAlternatePhone: cleanString(body.emergencyContactAlternatePhone, 50),
      emergencyContactAddress: cleanString(body.emergencyContactAddress, 2000),
      nomineeName: cleanString(body.nomineeName),
      nomineeRelationship: cleanString(body.nomineeRelationship, 100),
      nomineeDateOfBirth: nomineeDob,
      nomineePhone: cleanString(body.nomineePhone, 50),
      nomineeAddress: cleanString(body.nomineeAddress, 2000),
      nomineePercentage: nullableNumber(body.nomineePercentage, 'Nominee percentage', 100),
      documentsReceived: sanitizeDocuments(body.documentsReceived),
    };
    if (profile.nomineePercentage !== null && profile.nomineePercentage > 100) throw new Error('Nominee percentage cannot exceed 100.');

    await query(`
      INSERT INTO employee_profiles(
        employee_id,date_of_birth,current_address,permanent_address,city,state,pincode,country,
        monthly_ctc,basic_salary,hra,special_allowance,variable_pay,overtime_rate,
        pf_applicable,esic_applicable,pt_applicable,tds_applicable,
        emergency_contact_name,emergency_contact_relationship,emergency_contact_phone,emergency_contact_alternate_phone,emergency_contact_address,
        nominee_name,nominee_relationship,nominee_date_of_birth,nominee_phone,nominee_address,nominee_percentage,documents_received,updated_at
      ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,NOW())
      ON CONFLICT(employee_id) DO UPDATE SET
        date_of_birth=EXCLUDED.date_of_birth,current_address=EXCLUDED.current_address,permanent_address=EXCLUDED.permanent_address,
        city=EXCLUDED.city,state=EXCLUDED.state,pincode=EXCLUDED.pincode,country=EXCLUDED.country,
        monthly_ctc=EXCLUDED.monthly_ctc,basic_salary=EXCLUDED.basic_salary,hra=EXCLUDED.hra,special_allowance=EXCLUDED.special_allowance,
        variable_pay=EXCLUDED.variable_pay,overtime_rate=EXCLUDED.overtime_rate,pf_applicable=EXCLUDED.pf_applicable,
        esic_applicable=EXCLUDED.esic_applicable,pt_applicable=EXCLUDED.pt_applicable,tds_applicable=EXCLUDED.tds_applicable,
        emergency_contact_name=EXCLUDED.emergency_contact_name,emergency_contact_relationship=EXCLUDED.emergency_contact_relationship,
        emergency_contact_phone=EXCLUDED.emergency_contact_phone,emergency_contact_alternate_phone=EXCLUDED.emergency_contact_alternate_phone,
        emergency_contact_address=EXCLUDED.emergency_contact_address,nominee_name=EXCLUDED.nominee_name,nominee_relationship=EXCLUDED.nominee_relationship,
        nominee_date_of_birth=EXCLUDED.nominee_date_of_birth,nominee_phone=EXCLUDED.nominee_phone,nominee_address=EXCLUDED.nominee_address,
        nominee_percentage=EXCLUDED.nominee_percentage,documents_received=EXCLUDED.documents_received,updated_at=NOW()`,
      [employeeId, profile.dateOfBirth, profile.currentAddress, profile.permanentAddress, profile.city, profile.state, profile.pincode, profile.country,
       profile.monthlyCtc, profile.basicSalary, profile.hra, profile.specialAllowance, profile.variablePay, profile.overtimeRate,
       profile.pfApplicable, profile.esicApplicable, profile.ptApplicable, profile.tdsApplicable,
       profile.emergencyContactName, profile.emergencyContactRelationship, profile.emergencyContactPhone, profile.emergencyContactAlternatePhone, profile.emergencyContactAddress,
       profile.nomineeName, profile.nomineeRelationship, profile.nomineeDateOfBirth, profile.nomineePhone, profile.nomineeAddress, profile.nomineePercentage, JSON.stringify(profile.documentsReceived)]
    );

    const employeeFields = {
      personalEmail: cleanString(body.personalEmail, 255),
      gender: cleanString(body.gender, 30),
      employmentType: cleanString(body.employmentType, 50) || 'full_time',
      dateJoined: allowSensitive
        ? (body.dateJoined ? validateDate(body.dateJoined, 'Joining date') : protectedDateJoined)
        : protectedDateJoined,
      reportingManagerId: body.reportingManagerId || null,
      rfidCard: cleanString(body.rfidCard, 100),
      fingerprintEnrollmentStatus: cleanString(body.fingerprintEnrollmentStatus, 30) || 'not_enrolled',
      faceEnrollmentStatus: cleanString(body.faceEnrollmentStatus, 30) || 'not_enrolled',
      attendancePolicy: cleanString(body.attendancePolicy, 100),
      latePolicy: cleanString(body.latePolicy, 100),
    };
    const columns = {
      personalEmail: 'personal_email', gender: 'gender', employmentType: 'employment_type', dateJoined: 'date_joined', reportingManagerId: 'reporting_manager_id',
      rfidCard: 'rfid_card', fingerprintEnrollmentStatus: 'fingerprint_enrollment_status', faceEnrollmentStatus: 'face_enrollment_status',
      attendancePolicy: 'attendance_policy', latePolicy: 'late_policy',
    };
    const sets = [];
    const params = [];
    for (const [key, value] of Object.entries(employeeFields)) {
      params.push(value);
      sets.push(`${columns[key]}=$${params.length}`);
    }
    params.push(employeeId, req.tenantId);
    await query(`UPDATE employees SET ${sets.join(', ')}, updated_at=NOW() WHERE id=$${params.length - 1} AND tenant_id=$${params.length}`, params);

    if (allowSensitive) {
      const privatePayload = privatePayloadFromBody(body);
      const encrypted = encryptObject(privatePayload);
      await query(`INSERT INTO employee_private_data(employee_id,encrypted_payload,updated_at) VALUES($1,$2,NOW())
                   ON CONFLICT(employee_id) DO UPDATE SET encrypted_payload=EXCLUDED.encrypted_payload,updated_at=NOW()`, [employeeId, encrypted]);
    }

    await audit({ tenantId: req.tenantId, userId: req.user.id, action: 'employee.profile.updated', entityType: 'employee', entityId: employeeId, ipAddress: req.ip });
    const result = await query('SELECT * FROM employees WHERE id=$1 AND tenant_id=$2', [employeeId, req.tenantId]);
    res.json({ employee: result.rows[0], sensitiveUpdated: Boolean(allowSensitive) });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'An employee with that RFID card already exists in this organization.' });
    console.error('[Update Employee Profile Error]', err);
    res.status(400).json({ error: err.message || 'Failed to update employee profile.' });
  }
}

router.put('/:id/profile', requireRoles('owner', 'admin'), (req, res) => saveBasicProfile(req, res, true));
router.put('/:id/profile/basic', requireRoles('owner', 'admin', 'manager'), (req, res) => saveBasicProfile(req, res, false));

router.put('/:id/shift', requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  const rawShiftId = req.body?.shiftId;
  const shiftId = rawShiftId === undefined || rawShiftId === null || rawShiftId === '' ? null : String(rawShiftId).trim();
  const isUuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
  if (shiftId && !isUuid(shiftId)) return res.status(400).json({ error: 'Invalid shift ID.' });
  try {
    const employeeRes = await query('SELECT id, tenant_id FROM employees WHERE id=$1 AND tenant_id=$2', [req.params.id, req.tenantId]);
    if (!employeeRes.rows.length) return res.status(404).json({ error: 'Employee not found.' });
    if (shiftId) {
      const shiftRes = await query('SELECT id FROM shifts WHERE id=$1 AND tenant_id=$2', [shiftId, req.tenantId]);
      if (!shiftRes.rows.length) return res.status(400).json({ error: 'Selected shift does not belong to this organization.' });
    }
    const updated = await query('UPDATE employees SET shift_id=$1, updated_at=NOW() WHERE id=$2 AND tenant_id=$3 RETURNING *', [shiftId, req.params.id, req.tenantId]);
    if (!updated.rows.length) return res.status(404).json({ error: 'Employee not found.' });
    await audit({ tenantId:req.tenantId, userId:req.user.id, action:'employee.shift_updated', entityType:'employee', entityId:req.params.id, metadata:{shiftId}, ipAddress:req.ip });
    res.json({ employee: updated.rows[0] });
  } catch (err) {
    if (err.code === '23503') return res.status(400).json({ error: 'The selected shift is no longer available.' });
    if (err.code === '22P02') return res.status(400).json({ error: 'Invalid employee or shift ID.' });
    console.error('[Update Employee Shift Error]', err);
    res.status(500).json({ error: 'Failed to update employee shift.', code:'EMPLOYEE_SHIFT_UPDATE_FAILED' });
  }
});

router.put('/:id', requireRoles('owner', 'admin', 'manager'), async (req, res) => {
  const body = req.body || {};
  const fieldMap = {
    name: 'name', email: 'email', phone: 'phone', department: 'department', role: 'role',
    baseSalary: 'base_salary', salaryUnit: 'salary_unit', dateJoined: 'date_joined', shiftId: 'shift_id', assignedDeviceId: 'assigned_device_id',
    biometricPin: 'biometric_pin', branchId: 'branch_id', status: 'status',
  };
  const managerEditableFields = new Set(['name', 'email', 'phone', 'department', 'role', 'shiftId', 'branchId', 'assignedDeviceId']);
  const requestedFields = Object.keys(body).filter(key => Object.prototype.hasOwnProperty.call(fieldMap, key));

  if (req.user.role === 'manager') {
    const forbidden = requestedFields.filter(key => !managerEditableFields.has(key));
    if (forbidden.length) return res.status(403).json({ error: 'Managers may not change salary, joining date, biometric PIN, or employee status.' });
  }
  if (Object.prototype.hasOwnProperty.call(body, 'status') && !ALLOWED_EMPLOYEE_STATUSES.includes(String(body.status))) {
    return res.status(400).json({ error: 'Invalid employee status.' });
  }
  if (!requestedFields.length) return res.status(400).json({ error: 'No fields to update.' });

  try {
    const currentRes = await query(
      'SELECT id, status FROM employees WHERE id=$1 AND tenant_id=$2',
      [req.params.id, req.tenantId]
    );
    if (!currentRes.rows.length) return res.status(404).json({ error: 'Employee not found.' });
    const previousStatus = Object.prototype.hasOwnProperty.call(body, 'status') ? currentRes.rows[0].status : null;

    const normalized = {};
    for (const bodyKey of requestedFields) {
      if (['name', 'department', 'role'].includes(bodyKey)) {
        const value = typeof body[bodyKey] === 'string' ? body[bodyKey].trim() : '';
        if (!value) return res.status(400).json({ error: `${bodyKey} cannot be empty.` });
        normalized[bodyKey] = value;
      } else if (bodyKey === 'baseSalary') {
        if (!Number.isFinite(Number(body[bodyKey])) || Number(body[bodyKey]) < 0) {
          return res.status(400).json({ error: 'Base salary must be a non-negative number.' });
        }
        normalized[bodyKey] = Number(body[bodyKey]);
      } else if (bodyKey === 'salaryUnit') {
        const unit = String(body[bodyKey] || '').trim().toLowerCase();
        if (!['month', 'day', 'hour'].includes(unit)) return res.status(400).json({ error: 'Salary unit must be month, day, or hour.' });
        normalized[bodyKey] = unit;
      } else if (bodyKey === 'dateJoined') {
        normalized[bodyKey] = validateDate(body[bodyKey], 'Joining date');
      } else if (bodyKey === 'biometricPin') {
        const pin = body[bodyKey] === null || body[bodyKey] === '' ? null : String(body[bodyKey]).trim();
        if (pin !== null && !/^\d{1,20}$/.test(pin)) {
          return res.status(400).json({ error: 'Biometric PIN must contain digits only and be at most 20 digits.' });
        }
        normalized[bodyKey] = pin;
      } else if (['email', 'phone'].includes(bodyKey)) {
        const value = typeof body[bodyKey] === 'string' ? body[bodyKey].trim() : '';
        if (bodyKey === 'email' && value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
          return res.status(400).json({ error: 'Please provide a valid email address.' });
        }
        normalized[bodyKey] = value || null;
      } else if (['shiftId', 'assignedDeviceId', 'branchId'].includes(bodyKey)) {
        const value = body[bodyKey] === null || body[bodyKey] === '' ? null : String(body[bodyKey]).trim();
        if (value !== null && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
          return res.status(400).json({ error: `${bodyKey} must be a valid UUID.` });
        }
        normalized[bodyKey] = value;
      } else {
        normalized[bodyKey] = body[bodyKey];
      }
    }

    const foreignKeyError = await validateForeignKeys({
      tenantId: req.tenantId,
      shiftId: Object.prototype.hasOwnProperty.call(normalized, 'shiftId') ? normalized.shiftId : null,
      assignedDeviceId: Object.prototype.hasOwnProperty.call(normalized, 'assignedDeviceId') ? normalized.assignedDeviceId : null,
      branchId: Object.prototype.hasOwnProperty.call(normalized, 'branchId') ? normalized.branchId : null,
    });
    if (foreignKeyError) return res.status(400).json({ error: foreignKeyError });

    for (const bodyKey of requestedFields) {
      const column = fieldMap[bodyKey];
      await query(
        `UPDATE employees SET ${column}=$1, updated_at=NOW() WHERE id=$2 AND tenant_id=$3`,
        [normalized[bodyKey], req.params.id, req.tenantId]
      );
    }

    const updateRes = await query(
      'SELECT * FROM employees WHERE id=$1 AND tenant_id=$2',
      [req.params.id, req.tenantId]
    );
    if (!updateRes.rows.length) return res.status(404).json({ error: 'Employee not found.' });

    if (previousStatus !== null && previousStatus !== updateRes.rows[0].status) {
      await query(
        'INSERT INTO employee_status_history(tenant_id,employee_id,previous_status,new_status,reason,changed_by) VALUES($1,$2,$3,$4,$5,$6)',
        [req.tenantId, req.params.id, previousStatus, updateRes.rows[0].status, 'Status changed from employee management', req.user.id]
      );
      await audit({
        tenantId: req.tenantId, userId: req.user.id, action: 'employee.status_changed',
        entityType: 'employee', entityId: req.params.id,
        metadata: { from: previousStatus, to: updateRes.rows[0].status }, ipAddress: req.ip
      });
    }

    await audit({
      tenantId: req.tenantId, userId: req.user.id, action: 'employee.updated',
      entityType: 'employee', entityId: req.params.id,
      metadata: { fields: requestedFields }, ipAddress: req.ip
    });

    res.json({ employee: updateRes.rows[0] });
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Employee code or biometric PIN already exists in this organization.' });
    if (err.code === '23503') return res.status(400).json({ error: 'The selected shift, device, branch, or manager is no longer available.' });
    if (err.code === '22P02') return res.status(400).json({ error: 'One of the selected employee fields has an invalid ID format.' });
    console.error('[Update Employee Error]', err);
    res.status(500).json({ error: 'Failed to update employee.', code: 'EMPLOYEE_UPDATE_FAILED' });
  }
});

router.get('/:id/permanent-delete-preview', requireRoles('owner', 'admin'), async (req, res) => {
  try {
    const employeeRes = await query(
      'SELECT id, name, emp_code, status FROM employees WHERE id=$1 AND tenant_id=$2',
      [req.params.id, req.tenantId]
    );
    if (!employeeRes.rows.length) return res.status(404).json({ error: 'Employee not found in this organization.' });
    const employee = employeeRes.rows[0];
    const linkedRecords = await getEmployeeLinkedRecordCounts({ query }, employee.id, req.tenantId);
    return res.json({
      employee: { id: employee.id, name: employee.name, empCode: employee.emp_code, status: employee.status },
      linkedRecords,
      warning: 'Permanent deletion removes the employee and all linked attendance, leave, payroll, advances, documents, and profile records. The audit log is retained.',
    });
  } catch (err) {
    if (err.code === '22P02') return res.status(400).json({ error: 'Invalid employee ID.' });
    console.error('[Permanent Employee Delete Preview Error]', err);
    return res.status(500).json({ error: 'Failed to prepare employee deletion preview.' });
  }
});

router.delete('/:id/permanent', requireRoles('owner', 'admin'), async (req, res) => {
  let client;
  let transactionOpen = false;
  try {
    client = await getClient();
    await client.query('BEGIN');
    transactionOpen = true;

    const current = await client.query(
      'SELECT id, name, emp_code, status FROM employees WHERE id=$1 AND tenant_id=$2 FOR UPDATE',
      [req.params.id, req.tenantId]
    );
    if (!current.rows.length) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(404).json({ error: 'Employee not found in this organization.' });
    }

    const employee = current.rows[0];
    // Keep deletion auditable and measure the employee-linked rows that will be removed.
    // Table names come from this fixed list, never from request data.
    const deletedRecords = await getEmployeeLinkedRecordCounts(client, employee.id, req.tenantId);

    await client.query(
      'INSERT INTO audit_logs (tenant_id, user_id, action, entity_type, entity_id, metadata, ip_address) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [
        req.tenantId,
        req.user.id,
        'employee.permanently_deleted',
        'employee',
        employee.id,
        JSON.stringify({
          employeeName: employee.name,
          employeeCode: employee.emp_code,
          previousStatus: employee.status,
          deletedRecords,
        }),
        typeof req.ip === 'string' ? req.ip.slice(0, 45) : null,
      ]
    );

    // Employee foreign keys are configured with ON DELETE CASCADE. The audit event
    // remains because audit_logs intentionally has no foreign key to employees.
    const deleted = await client.query(
      'DELETE FROM employees WHERE id=$1 AND tenant_id=$2 RETURNING id',
      [employee.id, req.tenantId]
    );
    if (!deleted.rows.length) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(404).json({ error: 'Employee not found in this organization.' });
    }

    await client.query('COMMIT');
    transactionOpen = false;
    return res.json({
      message: 'Employee permanently deleted. Employee-linked attendance, leave, payroll approvals, advances, documents, and profile records were removed.',
      employee: { id: employee.id, name: employee.name, empCode: employee.emp_code },
      deletedRecords,
    });
  } catch (err) {
    if (client && transactionOpen) {
      try { await client.query('ROLLBACK'); } catch {}
    }
    if (err.code === '23503') {
      return res.status(409).json({
        error: 'This employee has linked records that prevent permanent deletion. Archive the employee to preserve business history.',
      });
    }
    if (err.code === '22P02') return res.status(400).json({ error: 'Invalid employee ID.' });
    console.error('[Permanent Employee Delete Error]', err);
    return res.status(500).json({ error: 'Failed to permanently delete employee.' });
  } finally {
    if (client) client.release();
  }
});

router.delete('/:id', requireRoles('owner', 'admin'), async (req, res) => {
  try {
    const current = await query('SELECT status FROM employees WHERE id=$1 AND tenant_id=$2', [req.params.id, req.tenantId]);
    if (!current.rows.length) return res.status(404).json({ error: 'Employee not found.' });
    const archiveRes = await query(`UPDATE employees SET status = 'Inactive', updated_at = NOW() WHERE id = $1 AND tenant_id = $2 RETURNING id, status`, [req.params.id, req.tenantId]);
    if (archiveRes.rows.length === 0) return res.status(404).json({ error: 'Employee not found.' });
    if (current.rows[0].status !== 'Inactive') {
      await query(
        'INSERT INTO employee_status_history(tenant_id,employee_id,previous_status,new_status,reason,changed_by) VALUES($1,$2,$3,$4,$5,$6)',
        [req.tenantId, req.params.id, current.rows[0].status, 'Inactive', 'Employee archived', req.user.id]
      );
    }
    await audit({ tenantId: req.tenantId, userId: req.user.id, action: 'employee.archived', entityType: 'employee', entityId: archiveRes.rows[0].id, ipAddress: req.ip });
    res.json({ message: 'Employee archived successfully. Attendance history was preserved.', employee: archiveRes.rows[0] });
  } catch (err) {
    console.error('[Archive Employee Error]', err);
    res.status(500).json({ error: 'Failed to archive employee.' });
  }
});


router.get('/:id/status-history', requireRoles('owner', 'admin', 'manager', 'viewer'), async (req, res) => {
  try {
    const employee = await query('SELECT id,name FROM employees WHERE id=$1 AND tenant_id=$2', [req.params.id, req.tenantId]);
    if (!employee.rows.length) return res.status(404).json({ error: 'Employee not found.' });
    const history = await query(
      `SELECT h.id,h.previous_status,h.new_status,h.effective_at,h.reason,h.changed_by,u.name AS changed_by_name
       FROM employee_status_history h LEFT JOIN users u ON u.id=h.changed_by
       WHERE h.employee_id=$1 AND h.tenant_id=$2 ORDER BY h.effective_at DESC,h.created_at DESC`,
      [req.params.id, req.tenantId]
    );
    res.json({ history: history.rows });
  } catch (err) {
    console.error('[Employee Status History Error]', err);
    res.status(500).json({ error: 'Failed to fetch employee status history.' });
  }
});

router.get('/:id/photo', requireRoles('owner', 'admin', 'manager', 'viewer'), async (req, res) => {
  try {
    const employee = await query('SELECT id FROM employees WHERE id=$1 AND tenant_id=$2', [req.params.id, req.tenantId]);
    if (!employee.rows.length) return res.status(404).json({ error: 'Employee not found.' });
    const result = await query(
      "SELECT id,original_name,mime_type,size_bytes,encrypted_content FROM employee_documents WHERE employee_id=$1 AND tenant_id=$2 AND document_type='profilePhoto' ORDER BY created_at DESC LIMIT 1",
      [req.params.id, req.tenantId]
    );
    if (!result.rows.length) return res.json({ photo: null });
    const row = result.rows[0];
    const buffer = decryptBuffer(row.encrypted_content);
    return res.json({ photo: { id: row.id, fileName: row.original_name, mimeType: row.mime_type, sizeBytes: Number(row.size_bytes), contentBase64: buffer.toString('base64') } });
  } catch (err) {
    console.error('[Employee Photo Read Error]', err);
    return res.status(500).json({ error: 'Failed to load employee photo.' });
  }
});

router.get('/:id/documents', requireRoles('owner', 'admin', 'manager', 'viewer'), async (req, res) => {
  try {
    const employee = await query('SELECT id,name FROM employees WHERE id=$1 AND tenant_id=$2', [req.params.id, req.tenantId]);
    if (!employee.rows.length) return res.status(404).json({ error: 'Employee not found.' });
    const documents = await query(
      `SELECT id,document_type,original_name,mime_type,size_bytes,uploaded_by,created_at,updated_at
       FROM employee_documents WHERE employee_id=$1 AND tenant_id=$2 ORDER BY created_at DESC`,
      [req.params.id, req.tenantId]
    );
    res.json({ documents: documents.rows });
  } catch (err) {
    console.error('[Employee Documents List Error]', err);
    res.status(500).json({ error: 'Failed to list employee documents.' });
  }
});

router.post('/:id/documents', requireRoles('owner', 'admin'), async (req, res) => {
  const documentType = String(req.body?.documentType || '').trim();
  const rule = DOCUMENT_RULES[documentType];
  if (!rule) return res.status(400).json({ error: 'Invalid document type.' });
  const originalName = safeDocumentName(req.body?.fileName);
  const mimeType = String(req.body?.mimeType || '').trim().toLowerCase();
  if (!rule[1].includes(mimeType)) return res.status(400).json({ error: 'Unsupported document file type.' });
  const encoded = normalizeDocumentBase64(req.body?.contentBase64);
  if (!encoded) return res.status(400).json({ error: 'contentBase64 is required.' });
  if (!/^[A-Za-z0-9+/=_-]+$/.test(encoded)) return res.status(400).json({ error: 'Invalid base64 document data.' });
  let buffer;
  try { buffer = Buffer.from(encoded, 'base64'); } catch { return res.status(400).json({ error: 'Invalid document content.' }); }
  if (!buffer.length) return res.status(400).json({ error: 'Document is empty.' });
  if (buffer.length > MAX_EMPLOYEE_DOCUMENT_BYTES) return res.status(413).json({ error: 'Employee documents are limited to 1.5 MB each.' });

  try {
    const employee = await query('SELECT id FROM employees WHERE id=$1 AND tenant_id=$2', [req.params.id, req.tenantId]);
    if (!employee.rows.length) return res.status(404).json({ error: 'Employee not found.' });
    const encryptedContent = encryptBuffer(buffer);
    const inserted = await query(
      `INSERT INTO employee_documents(tenant_id,employee_id,document_type,original_name,mime_type,size_bytes,encrypted_content,uploaded_by)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,document_type,original_name,mime_type,size_bytes,uploaded_by,created_at`,
      [req.tenantId, req.params.id, documentType, originalName, mimeType, buffer.length, encryptedContent, req.user.id]
    );
    if (documentType === 'profilePhoto') {
      await query("DELETE FROM employee_documents WHERE tenant_id=$1 AND employee_id=$2 AND document_type='profilePhoto' AND id<>$3", [req.tenantId, req.params.id, inserted.rows[0].id]);
    } else {
      const profileRes = await query('SELECT documents_received FROM employee_profiles WHERE employee_id=$1', [req.params.id]);
      const currentDocs = profileRes.rows[0]?.documents_received && typeof profileRes.rows[0].documents_received === 'object' ? profileRes.rows[0].documents_received : {};
      currentDocs[documentType] = true;
      await query('UPDATE employee_profiles SET documents_received=$1,updated_at=NOW() WHERE employee_id=$2', [JSON.stringify(currentDocs), req.params.id]);
    }
    await audit({ tenantId: req.tenantId, userId: req.user.id, action: documentType === 'profilePhoto' ? 'employee.photo_uploaded' : 'employee.document_uploaded', entityType: 'employee_document', entityId: inserted.rows[0].id, metadata: { employeeId: req.params.id, documentType, sizeBytes: buffer.length }, ipAddress: req.ip });
    res.status(201).json({ document: inserted.rows[0] });
  } catch (err) {
    console.error('[Employee Document Upload Error]', err);
    res.status(500).json({ error: 'Failed to store employee document.' });
  }
});

router.get('/:id/documents/:documentId/download', requireRoles('owner', 'admin'), async (req, res) => {
  try {
    const document = await query(
      'SELECT original_name,mime_type,size_bytes,encrypted_content FROM employee_documents WHERE id=$1 AND employee_id=$2 AND tenant_id=$3',
      [req.params.documentId, req.params.id, req.tenantId]
    );
    if (!document.rows.length) return res.status(404).json({ error: 'Document not found.' });
    const buffer = decryptBuffer(document.rows[0].encrypted_content);
    res.setHeader('Content-Type', document.rows[0].mime_type);
    res.setHeader('Content-Length', String(buffer.length));
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(document.rows[0].original_name)}`);
    res.send(buffer);
  } catch (err) {
    console.error('[Employee Document Download Error]', err);
    res.status(500).json({ error: 'Failed to download employee document.' });
  }
});

router.delete('/:id/documents/:documentId', requireRoles('owner', 'admin'), async (req, res) => {
  try {
    const document = await query('SELECT id,document_type FROM employee_documents WHERE id=$1 AND employee_id=$2 AND tenant_id=$3', [req.params.documentId, req.params.id, req.tenantId]);
    if (!document.rows.length) return res.status(404).json({ error: 'Document not found.' });
    await query('DELETE FROM employee_documents WHERE id=$1 AND tenant_id=$2', [req.params.documentId, req.tenantId]);
    if (document.rows[0].document_type === 'profilePhoto') await query('UPDATE employees SET photo_url=NULL,updated_at=NOW() WHERE id=$1 AND tenant_id=$2', [req.params.id, req.tenantId]);
    await audit({ tenantId: req.tenantId, userId: req.user.id, action: document.rows[0].document_type === 'profilePhoto' ? 'employee.photo_deleted' : 'employee.document_deleted', entityType: 'employee_document', entityId:req.params.documentId, metadata:{ employeeId:req.params.id, documentType:document.rows[0].document_type }, ipAddress:req.ip });
    res.status(204).end();
  } catch (err) {
    console.error('[Employee Document Delete Error]', err);
    res.status(500).json({ error: 'Failed to delete employee document.' });
  }
});

module.exports = router;
