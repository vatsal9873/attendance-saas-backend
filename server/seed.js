// Generates a realistic starting dataset so the app is immediately usable/demoable.
// Run with: npm run seed  (this OVERWRITES server/data.json)

const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { dayKeyFor, timeToMinutes } = require('./logic');

const DB_PATH = path.join(__dirname, 'data.json');

const shiftsSeed = [
  {
    id: 1,
    name: 'Slot 1 — Full Week (Mon–Sat, Sun Off)',
    days: {
      mon: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
      tue: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
      wed: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
      thu: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
      fri: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
      sat: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
      sun: { working: false },
    },
  },
  {
    id: 2,
    name: 'Slot 2 — Mon–Fri Full, Sat Half Day',
    days: {
      mon: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
      tue: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
      wed: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
      thu: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
      fri: { working: true, start: '09:00', end: '18:00', isHalfDay: false },
      sat: { working: true, start: '09:00', end: '13:00', isHalfDay: true },
      sun: { working: false },
    },
  },
];

const employeesSeed = [
  { empCode: 'EMP-0104', name: 'Marcus Vance', department: 'Operations', role: 'Operations Lead', baseSalary: 55000, shiftId: 1 },
  { empCode: 'EMP-0219', name: 'Amina Patel', department: 'Product & Engineering', role: 'Lead Systems Engineer', baseSalary: 72000, shiftId: 1 },
  { empCode: 'EMP-0082', name: 'David Lin', department: 'Warehouse Logistics', role: 'Warehouse Lead', baseSalary: 42000, shiftId: 1 },
  { empCode: 'EMP-0312', name: 'Sofia Larsen', department: 'Regional Sales', role: 'Client Director', baseSalary: 65000, shiftId: 2 },
  { empCode: 'EMP-0415', name: 'Rohan Nambiar', department: 'Customer Support', role: 'Support Specialist', baseSalary: 32000, shiftId: 2 },
  { empCode: 'EMP-0188', name: 'Priya Sharma', department: 'Finance & Tax', role: 'Financial Controller', baseSalary: 78000, shiftId: 1 },
  { empCode: 'EMP-0205', name: 'Carlos Mendez', department: 'Warehouse Logistics', role: 'Dispatch Supervisor', baseSalary: 38000, shiftId: 1 },
  { empCode: 'EMP-0511', name: 'Hannah Becker', department: 'Human Resources', role: 'People Ops Coordinator', baseSalary: 45000, shiftId: 2 },
  { empCode: 'EMP-0094', name: 'Tyler Brooks', department: 'Product & Engineering', role: 'QA Specialist', baseSalary: 40000, shiftId: 1 },
  { empCode: 'EMP-0327', name: 'Neha Kulkarni', department: 'Finance & Tax', role: 'Accounts Executive', baseSalary: 36000, shiftId: 2 },
  { empCode: 'EMP-0140', name: 'Arjun Rao', department: 'Regional Sales', role: 'Sales Associate', baseSalary: 30000, shiftId: 2 },
  { empCode: 'EMP-0276', name: 'Kabir Shah', department: 'Operations', role: 'Facilities Coordinator', baseSalary: 28000, shiftId: 1 },
];

const devicesSeed = [
  { name: 'Main Gate', location: 'Downtown Office', type: 'Fingerprint', serial: 'SN-9011-A', status: 'Online' },
  { name: 'Warehouse Entrance', location: 'Industrial Logistics Hub', type: 'Face Recognition', serial: 'SN-7741-K', status: 'Online' },
  { name: '2nd Floor Turnstile', location: 'Downtown Office', type: 'Card & Fingerprint', serial: 'SN-4819-T', status: 'Online' },
  { name: 'Back Exit Gate', location: 'Industrial Logistics Hub', type: 'Fingerprint', serial: 'SN-2201-B', status: 'Offline' },
  { name: 'Sales Floor Annex', location: 'Regional Branch', type: 'Face Recognition', serial: 'SN-1029-S', status: 'Online' },
];

function pad(n) { return String(n).padStart(2, '0'); }
function dateStr(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function minutesToTimeStr(mins) { return `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`; }

function buildAttendance(employees, devices, shifts) {
  const records = [];
  const today = new Date();
  for (let dayOffset = 20; dayOffset >= 0; dayOffset--) {
    const d = new Date(today);
    d.setDate(d.getDate() - dayOffset);
    const dKey = dayKeyFor(d);

    employees.forEach((emp, idx) => {
      const shift = shifts.find(s => s.id === emp.shiftId) || shifts[0];
      const dayConfig = shift.days[dKey];
      if (!dayConfig || !dayConfig.working) return; // employee's day off under their own shift — no record, not an absence

      const expectedMinutes = timeToMinutes(dayConfig.end) - timeToMinutes(dayConfig.start);
      const startMinutes = timeToMinutes(dayConfig.start);
      const endMinutes = timeToMinutes(dayConfig.end);
      const device = devices[idx % devices.length];
      const roll = Math.random();
      let status, firstIn = null, lastOut = null, effectiveMinutes = 0, note = null;

      if (roll < 0.06) {
        status = 'Absent';
      } else if (roll < 0.10) {
        status = 'On Leave';
      } else if (roll < 0.20) {
        status = 'Late';
        firstIn = minutesToTimeStr(startMinutes + 30 + Math.floor(Math.random() * 10));
        lastOut = minutesToTimeStr(endMinutes + Math.floor(Math.random() * 15));
        effectiveMinutes = timeToMinutes(lastOut) - timeToMinutes(firstIn);
      } else {
        status = 'Present';
        const inMinute = startMinutes + Math.floor(Math.random() * 15); // on time, small variance
        const outMinute = endMinutes + Math.floor(Math.random() * 25); // leaves on/slightly after time
        firstIn = minutesToTimeStr(inMinute);
        lastOut = minutesToTimeStr(outMinute);
        effectiveMinutes = outMinute - inMinute;
      }

      const isToday = dayOffset === 0;
      if (isToday && status === 'Present' && Math.random() < 0.3) {
        lastOut = null;
        note = 'Active shift';
        effectiveMinutes = 0;
      }

      records.push({
        employeeId: idx + 1,
        date: dateStr(d),
        shift: shift.name,
        deviceId: device.id,
        status,
        firstIn,
        lastOut,
        effectiveMinutes,
        expectedMinutes,
        isHalfDay: !!dayConfig.isHalfDay,
        correctionRequested: false,
        note,
      });
    });
  }
  return records;
}

function seed() {
  const data = { users: [], employees: [], devices: [], attendance: [], leaveRequests: [], payrollRuns: [], shifts: [], company: {} };

  data.shifts = shiftsSeed;

  // Devices
  data.devices = devicesSeed.map((d, i) => ({
    id: i + 1,
    ...d,
    lastSyncedAt: new Date().toISOString(),
  }));

  // Employees
  data.employees = employeesSeed.map((e, i) => ({
    id: i + 1,
    ...e,
    assignedDeviceId: data.devices[i % data.devices.length].id,
    status: 'Active',
    email: `${e.name.toLowerCase().replace(/\s+/g, '.')}@workforceclarity.demo`,
    dateJoined: '2023-06-01',
    leaveBalances: {
      sick: { total: 12, used: Math.floor(Math.random() * 6) },
      casual: { total: 10, used: Math.floor(Math.random() * 5) },
      paid: { total: 15, used: Math.floor(Math.random() * 5) },
    },
  }));

  // Attendance history (shift-aware — respects each employee's assigned slot)
  data.attendance = buildAttendance(data.employees, data.devices, data.shifts).map((r, i) => ({ id: i + 1, ...r }));

  // A few pending leave requests
  data.leaveRequests = [
    { id: 1, employeeId: 1, type: 'Sick Leave', startDate: dateStr(new Date(Date.now() + 3 * 86400000)), endDate: dateStr(new Date(Date.now() + 5 * 86400000)), days: 3, reason: 'Down with fever, resting under doctor\'s advice.', status: 'Pending', appliedOn: dateStr(new Date()) },
    { id: 2, employeeId: 2, type: 'Casual Leave', startDate: dateStr(new Date(Date.now() + 10 * 86400000)), endDate: dateStr(new Date(Date.now() + 10 * 86400000)), days: 1, reason: 'Family function.', status: 'Pending', appliedOn: dateStr(new Date()) },
    { id: 3, employeeId: 3, type: 'Paid Leave', startDate: dateStr(new Date(Date.now() + 20 * 86400000)), endDate: dateStr(new Date(Date.now() + 24 * 86400000)), days: 5, reason: 'Annual family vacation.', status: 'Pending', appliedOn: dateStr(new Date()) },
  ];

  // Company / billing settings
  data.company = {
    name: 'Acme Technologies India Pvt. Ltd.',
    plan: 'Plus',
    monthlyPrice: 4999,
    maxStaff: 200,
    billingAddress: 'Tech Hub Tower B, Bengaluru',
    renewsOn: dateStr(new Date(Date.now() + 30 * 86400000)),
  };

  // Login user (owner/admin)
  data.users = [
    {
      id: 1,
      name: 'Elena Vasquez',
      email: 'elena@workforceclarity.demo',
      passwordHash: bcrypt.hashSync('demo1234', 8),
      role: 'Owner',
      title: 'Operations Lead',
    },
  ];

  fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2));
  console.log('Seeded database at', DB_PATH);
  console.log('Login with: elena@workforceclarity.demo / demo1234');
}

seed();
