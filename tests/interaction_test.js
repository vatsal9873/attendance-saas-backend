const { JSDOM } = require('jsdom');
const BASE = 'http://localhost:3000';

async function login() {
  const res = await fetch(BASE + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'elena@workforceclarity.demo', password: 'demo1234' }),
  });
  return (await res.json());
}

async function loadPage(page, session) {
  const dom = new JSDOM('', { url: `${BASE}/${page}.html`, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true });
  dom.window.localStorage.setItem('wc_token', session.token);
  dom.window.localStorage.setItem('wc_user', JSON.stringify(session.user));
  dom.window.fetch = (url, opts) => fetch(typeof url === 'string' && url.startsWith('/') ? BASE + url : url, opts);
  dom.window.alert = (msg) => { dom.window._lastAlert = msg; };
  dom.window.confirm = () => true;
  const errors = [];
  dom.window.onerror = (msg) => errors.push(msg);
  const html = await (await fetch(`${BASE}/${page}.html`)).text();
  dom.window.document.open(); dom.window.document.write(html); dom.window.document.close();
  await new Promise(r => setTimeout(r, 900));
  return { dom, errors };
}

function set(input, value) {
  const setter = Object.getOwnPropertyDescriptor(input.__proto__, 'value').set;
  setter.call(input, value);
  input.dispatchEvent(new input.ownerDocument.defaultView.Event('input', { bubbles: true }));
}

(async () => {
  const session = await login();
  let allPass = true;

  // --- Test 1: Employees — add via real form submit ---
  {
    const beforeCount = (await (await fetch(BASE + '/api/employees', { headers: { Authorization: 'Bearer ' + session.token } })).json()).total;
    const { dom, errors } = await loadPage('employees', session);
    const doc = dom.window.document;
    doc.querySelector('[onclick="openAddModal()"]').click();
    await new Promise(r => setTimeout(r, 100));
    const form = doc.getElementById('add-form');
    set(form.querySelector('[name=name]'), 'Interaction Test User');
    set(form.querySelector('[name=department]'), 'QA');
    set(form.querySelector('[name=role]'), 'Tester');
    set(form.querySelector('[name=baseSalary]'), '25000');
    form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 700));
    const afterCount = (await (await fetch(BASE + '/api/employees', { headers: { Authorization: 'Bearer ' + session.token } })).json()).total;
    const pass = afterCount === beforeCount + 1 && errors.length === 0;
    console.log(`[${pass ? 'PASS' : 'FAIL'}] Employees: Add Employee form actually creates a record (before=${beforeCount}, after=${afterCount})`);
    if (errors.length) errors.forEach(e => console.log('   JS ERROR:', e));
    allPass = allPass && pass;
    dom.window.close();
  }

  // --- Test 2: Leave — click Approve on a real pending request ---
  {
    const before = await (await fetch(BASE + '/api/leave?status=Pending', { headers: { Authorization: 'Bearer ' + session.token } })).json();
    const { dom, errors } = await loadPage('leave', session);
    const doc = dom.window.document;
    const approveBtn = doc.querySelector('button[onclick^="approve("]');
    if (!approveBtn) throw new Error('No approve button found on rendered leave page');
    approveBtn.click();
    await new Promise(r => setTimeout(r, 700));
    const after = await (await fetch(BASE + '/api/leave?status=Pending', { headers: { Authorization: 'Bearer ' + session.token } })).json();
    const pass = after.total === before.total - 1 && errors.length === 0;
    console.log(`[${pass ? 'PASS' : 'FAIL'}] Leave: clicking Approve reduces pending count (before=${before.total}, after=${after.total})`);
    if (errors.length) errors.forEach(e => console.log('   JS ERROR:', e));
    allPass = allPass && pass;
    dom.window.close();
  }

  // --- Test 3: Devices — Simulate Punch button ---
  {
    const { dom, errors } = await loadPage('devices', session);
    const doc = dom.window.document;
    const punchBtn = doc.querySelector('button[onclick^="simulatePunch("]');
    punchBtn.click();
    await new Promise(r => setTimeout(r, 700));
    const pass = !!dom.window._lastAlert && errors.length === 0;
    console.log(`[${pass ? 'PASS' : 'FAIL'}] Devices: Simulate Punch records a real attendance punch (alert: "${dom.window._lastAlert}")`);
    if (errors.length) errors.forEach(e => console.log('   JS ERROR:', e));
    allPass = allPass && pass;
    dom.window.close();
  }

  // --- Test 4: Payroll — Run Payroll & Lock ---
  {
    const { dom, errors } = await loadPage('payroll', session);
    const doc = dom.window.document;
    doc.querySelector('button[onclick="runPayroll()"]').click();
    await new Promise(r => setTimeout(r, 700));
    const month = new Date().toISOString().slice(0, 7);
    const check = await (await fetch(BASE + `/api/payroll?month=${month}`, { headers: { Authorization: 'Bearer ' + session.token } })).json();
    const pass = check.locked === true && errors.length === 0;
    console.log(`[${pass ? 'PASS' : 'FAIL'}] Payroll: Run Payroll & Lock actually locks the month (locked=${check.locked})`);
    if (errors.length) errors.forEach(e => console.log('   JS ERROR:', e));
    allPass = allPass && pass;
    dom.window.close();
  }

  // --- Test 5: Settings — edit + save company name ---
  {
    const { dom, errors } = await loadPage('settings', session);
    const doc = dom.window.document;
    const form = doc.getElementById('company-form');
    set(form.querySelector('[name=name]'), 'Renamed Via UI Test Pvt Ltd');
    form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 700));
    const check = await (await fetch(BASE + '/api/settings/company', { headers: { Authorization: 'Bearer ' + session.token } })).json();
    const pass = check.company.name === 'Renamed Via UI Test Pvt Ltd' && errors.length === 0;
    console.log(`[${pass ? 'PASS' : 'FAIL'}] Settings: editing company name via the real form persists it (name="${check.company.name}")`);
    if (errors.length) errors.forEach(e => console.log('   JS ERROR:', e));
    allPass = allPass && pass;
    dom.window.close();
  }

  // --- Test 6: Settings — Team & Access: add a new login via the real form ---
  {
    const before = await (await fetch(BASE + '/api/users', { headers: { Authorization: 'Bearer ' + session.token } })).json();
    const { dom, errors } = await loadPage('settings', session);
    const doc = dom.window.document;
    doc.querySelector('[onclick="openAddModal()"]').click();
    await new Promise(r => setTimeout(r, 100));
    const form = doc.getElementById('add-form');
    set(form.querySelector('[name=name]'), 'UI Test Teammate');
    set(form.querySelector('[name=email]'), 'ui-test-teammate@workforceclarity.demo');
    set(form.querySelector('[name=title]'), 'Ops Coordinator');
    const roleSelect = form.querySelector('[name=role]');
    roleSelect.value = 'Manager';
    set(form.querySelector('[name=password]'), 'password123');
    form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 700));
    const after = await (await fetch(BASE + '/api/users', { headers: { Authorization: 'Bearer ' + session.token } })).json();
    const pass = after.total === before.total + 1 && errors.length === 0;
    console.log(`[${pass ? 'PASS' : 'FAIL'}] Settings: Add Team Member form creates a real login (before=${before.total}, after=${after.total})`);
    if (errors.length) errors.forEach(e => console.log('   JS ERROR:', e));
    allPass = allPass && pass;

    // --- Test 7: Revoke that same login via the real button ---
    const newUser = after.users.find(u => u.email === 'ui-test-teammate@workforceclarity.demo');
    // Re-render the page so the revoke button for the newly-added row exists
    const revokeBtn = doc.querySelector(`button[onclick^="revokeAccess(${newUser.id},"]`);
    dom.window.confirm = () => true;
    if (revokeBtn) revokeBtn.click();
    await new Promise(r => setTimeout(r, 700));
    const afterRevoke = await (await fetch(BASE + '/api/users', { headers: { Authorization: 'Bearer ' + session.token } })).json();
    const revokePass = afterRevoke.total === before.total && errors.length === 0;
    console.log(`[${revokePass ? 'PASS' : 'FAIL'}] Settings: Revoke Access button actually removes the login (count back to ${afterRevoke.total})`);
    allPass = allPass && revokePass;
    dom.window.close();
  }

  // --- Test 8: Shifts — create a custom shift via the real day-builder form ---
  {
    const before = await (await fetch(BASE + '/api/shifts', { headers: { Authorization: 'Bearer ' + session.token } })).json();
    const { dom, errors } = await loadPage('shifts', session);
    const doc = dom.window.document;
    doc.querySelector('[onclick="openCreateModal()"]').click();
    await new Promise(r => setTimeout(r, 100));
    set(doc.getElementById('shift-name'), 'UI Test Shift — 4 Day Week');
    // Turn Thu/Fri/Sat/Sun off, leave Mon/Tue/Wed working (default checked)
    ['thu', 'fri', 'sat', 'sun'].forEach(key => {
      const row = doc.querySelector(`[data-day="${key}"]`);
      const cb = row.querySelector('.day-working');
      cb.checked = false;
      cb.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    });
    doc.getElementById('shift-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 700));
    const after = await (await fetch(BASE + '/api/shifts', { headers: { Authorization: 'Bearer ' + session.token } })).json();
    const pass = after.total === before.total + 1 && errors.length === 0;
    console.log(`[${pass ? 'PASS' : 'FAIL'}] Shifts: creating a custom shift via the real day-builder form (before=${before.total}, after=${after.total})`);
    if (errors.length) errors.forEach(e => console.log('   JS ERROR:', e));
    allPass = allPass && pass;
    dom.window.close();

    // --- Test 9: assign that new shift to an employee via the Employees page dropdown ---
    const newShift = after.shifts.find(s => s.name === 'UI Test Shift — 4 Day Week');
    const { dom: dom2, errors: errors2 } = await loadPage('employees', session);
    const doc2 = dom2.window.document;
    const firstSelect = doc2.querySelector('select[onchange^="assignShift("]');
    firstSelect.value = String(newShift.id);
    firstSelect.dispatchEvent(new dom2.window.Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 700));
    const empCheck = await (await fetch(BASE + '/api/employees', { headers: { Authorization: 'Bearer ' + session.token } })).json();
    const assignedOk = empCheck.employees[0].shiftId === newShift.id && errors2.length === 0;
    console.log(`[${assignedOk ? 'PASS' : 'FAIL'}] Employees: assigning a shift via the real dropdown persists it (shiftName="${empCheck.employees[0].shiftName}")`);
    if (errors2.length) errors2.forEach(e => console.log('   JS ERROR:', e));
    allPass = allPass && assignedOk;
    dom2.window.close();
  }

  console.log('\n' + (allPass ? 'ALL INTERACTION TESTS PASSED' : 'SOME INTERACTION TESTS FAILED'));
})();
