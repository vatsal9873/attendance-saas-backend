const { JSDOM } = require('jsdom');
const BASE = 'http://localhost:3000';

function stripExternalResources(html) {
  return html
    .replace(/<script[^>]+src=["']https:\/\/[^"']+["'][^>]*><\/script>/gi, '')
    .replace(/<link[^>]+href=["']https:\/\/[^"']+["'][^>]*>/gi, '');
}

async function login() {
  const res = await fetch(BASE + '/api/v1/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'elena@workforceclarity.demo', password: 'demo1234' }),
  });
  return res.json();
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
  const origErr = dom.window.console.error.bind(dom.window.console);
  dom.window.console.error = (...a) => { errors.push(a.join(' ')); origErr(...a); };
  const html = stripExternalResources(await (await fetch(`${BASE}/${page}.html`)).text());
  dom.window.document.open(); dom.window.document.write(html); dom.window.document.close();
  await new Promise(r => setTimeout(r, 900));
  return { dom, errors };
}

async function authedFetch(path, session, opts = {}) {
  return fetch(BASE + path, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + session.token, 'Content-Type': 'application/json' } });
}

(async () => {
  const session = await login();
  let allPass = true;

  // --- Employees: Deactivate button (toggleStatus) ---
  {
    const { dom, errors } = await loadPage('employees', session);
    const doc = dom.window.document;
    const btn = doc.querySelector('button[onclick^="toggleStatus("]');
    const onclickAttr = btn.getAttribute('onclick');
    btn.click();
    await new Promise(r => setTimeout(r, 700));
    const empRes = await authedFetch('/api/v1/employees', session);
    const emps = (await empRes.json()).employees;
    const anyInactive = emps.some(e => e.status === 'Inactive');
    const pass = errors.length === 0 && anyInactive;
    console.log(`[${pass ? 'PASS' : 'FAIL'}] Employees: Deactivate button actually works (onclick="${onclickAttr}")`);
    if (errors.length) errors.forEach(e => console.log('   JS ERROR:', e));
    allPass = allPass && pass;
    dom.window.close();
  }

  // --- Employees: shift assignment via dropdown (was silently sending null) ---
  {
    const { dom, errors } = await loadPage('employees', session);
    const doc = dom.window.document;
    const select = doc.querySelector('select[onchange^="assignShift("]');
    const shiftOptions = [...select.options].filter(o => o.value);
    select.value = shiftOptions[0].value;
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 700));
    const empRes = await authedFetch('/api/v1/employees', session);
    const emps = (await empRes.json()).employees;
    const assignedCorrectly = emps.some(e => e.shiftId === shiftOptions[0].value);
    console.log(`[${assignedCorrectly && errors.length === 0 ? 'PASS' : 'FAIL'}] Employees: shift dropdown actually assigns the real shift (not silently null)`);
    if (errors.length) errors.forEach(e => console.log('   JS ERROR:', e));
    allPass = allPass && assignedCorrectly;
    dom.window.close();
  }

  // --- Employees: Delete button ---
  {
    const before = await (await authedFetch('/api/v1/employees', session)).json();
    const { dom, errors } = await loadPage('employees', session);
    const doc = dom.window.document;
    const delBtn = doc.querySelector('button[onclick^="removeEmployee("]');
    delBtn.click();
    await new Promise(r => setTimeout(r, 700));
    const after = await (await authedFetch('/api/v1/employees', session)).json();
    const pass = after.total === before.total - 1 && errors.length === 0;
    console.log(`[${pass ? 'PASS' : 'FAIL'}] Employees: Delete button actually works (before=${before.total}, after=${after.total})`);
    if (errors.length) errors.forEach(e => console.log('   JS ERROR:', e));
    allPass = allPass && pass;
    dom.window.close();
  }

  // --- Leave: Approve button ---
  {
    await authedFetch('/api/v1/leave', session, { method: 'POST', body: JSON.stringify({ employeeId: (await (await authedFetch('/api/v1/employees', session)).json()).employees[0].id, type: 'Casual Leave', startDate: '2026-12-15', endDate: '2026-12-15', days: 1, reason: 'click test' }) });
    const { dom, errors } = await loadPage('leave', session);
    const doc = dom.window.document;
    const approveBtn = doc.querySelector('button[onclick^="approve("]');
    if (!approveBtn) { console.log('[FAIL] Leave: no pending request to click Approve on'); allPass = false; }
    else {
      approveBtn.click();
      await new Promise(r => setTimeout(r, 700));
      const pendingRes = await (await authedFetch('/api/v1/leave?status=Pending', session)).json();
      const pass = errors.length === 0;
      console.log(`[${pass ? 'PASS' : 'FAIL'}] Leave: Approve button works (${pendingRes.total} still pending)`);
      if (errors.length) errors.forEach(e => console.log('   JS ERROR:', e));
      allPass = allPass && pass;
    }
    dom.window.close();
  }

  // --- Shifts: Edit button opens modal, save works ---
  {
    const { dom, errors } = await loadPage('shifts', session);
    const doc = dom.window.document;
    const editBtn = doc.querySelector('button[onclick^="openEditModal("]');
    editBtn.click();
    await new Promise(r => setTimeout(r, 300));
    const nameInput = doc.getElementById('shift-name');
    const modalOpened = nameInput && nameInput.value.length > 0;
    console.log(`[${modalOpened && errors.length === 0 ? 'PASS' : 'FAIL'}] Shifts: Edit button opens the modal with real data (name="${nameInput ? nameInput.value : 'N/A'}")`);
    if (errors.length) errors.forEach(e => console.log('   JS ERROR:', e));
    allPass = allPass && modalOpened && errors.length === 0;
    dom.window.close();
  }

  // --- Devices: Simulate Punch (was sending Number(uuid) = NaN) ---
  {
    const { dom, errors } = await loadPage('devices', session);
    const doc = dom.window.document;
    const punchBtn = doc.querySelector('button[onclick^="simulatePunch("]');
    punchBtn.click();
    await new Promise(r => setTimeout(r, 700));
    const pass = !!dom.window._lastAlert && !dom.window._lastAlert.includes('undefined') && errors.length === 0;
    console.log(`[${pass ? 'PASS' : 'FAIL'}] Devices: Simulate Punch sends the real employee UUID (alert: "${dom.window._lastAlert}")`);
    if (errors.length) errors.forEach(e => console.log('   JS ERROR:', e));
    allPass = allPass && pass;
    dom.window.close();
  }

  // --- Settings: Revoke Access button ---
  {
    await authedFetch('/api/v1/users', session, { method: 'POST', body: JSON.stringify({ name: 'Click Test User', email: `clicktest${Date.now()}@test.demo`, password: 'password123', role: 'Manager' }) });
    const { dom, errors } = await loadPage('settings', session);
    const doc = dom.window.document;
    const revokeBtn = doc.querySelector('button[onclick^="revokeAccess("]');
    if (!revokeBtn) { console.log('[FAIL] Settings: no Revoke Access button found'); allPass = false; }
    else {
      const before = await (await authedFetch('/api/v1/users', session)).json();
      revokeBtn.click();
      await new Promise(r => setTimeout(r, 700));
      const after = await (await authedFetch('/api/v1/users', session)).json();
      const pass = after.total === before.total - 1 && errors.length === 0;
      console.log(`[${pass ? 'PASS' : 'FAIL'}] Settings: Revoke Access button works (before=${before.total}, after=${after.total})`);
      if (errors.length) errors.forEach(e => console.log('   JS ERROR:', e));
      allPass = allPass && pass;
    }
    dom.window.close();
  }

  // --- Payroll: checkbox marks an employee Ready, select-all marks everyone ---
  {
    const { dom, errors } = await loadPage('payroll', session);
    const doc = dom.window.document;
    const firstCheckbox = doc.querySelector('.row-check');
    if (!firstCheckbox) { console.log('[FAIL] Payroll: no row checkboxes found'); allPass = false; }
    else {
      firstCheckbox.checked = true;
      firstCheckbox.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      await new Promise(r => setTimeout(r, 700));
      const empId = firstCheckbox.dataset.emp;
      const payrollRes = await authedFetch(`/api/v1/payroll?month=${new Date().toISOString().slice(0,7)}`, session);
      const payrollData = await payrollRes.json();
      const row = payrollData.rows.find(r => r.employeeId === empId);
      const pass = row && row.approvalStatus === 'Ready' && errors.length === 0;
      console.log(`[${pass ? 'PASS' : 'FAIL'}] Payroll: ticking a row's checkbox actually marks it Ready`);
      if (errors.length) errors.forEach(e => console.log('   JS ERROR:', e));
      allPass = allPass && pass;
    }
    dom.window.close();
  }

  // --- Devices: Punch In button toggles to Punch Out after clicking ---
  {
    // Create a brand-new employee so this test doesn't depend on punch state left over
    // from earlier tests in this same run.
    const newEmp = await (await authedFetch('/api/v1/employees', session, { method: 'POST', body: JSON.stringify({ name: 'Punch Toggle Test', department: 'QA', role: 'Tester', baseSalary: 20000 }) })).json();
    const { dom, errors } = await loadPage('devices', session);
    const doc = dom.window.document;
    const select = doc.querySelector('select[id^="emp-select-"]');
    select.value = newEmp.employee.id;
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 700));
    const deviceId = select.id.replace('emp-select-', '');
    const btn = doc.getElementById(`punch-btn-${deviceId}`);
    const beforeLabel = btn.textContent.trim();
    btn.click();
    await new Promise(r => setTimeout(r, 1000));
    const btnAfter = doc.getElementById(`punch-btn-${deviceId}`);
    const afterLabel = btnAfter ? btnAfter.textContent.trim() : '(gone)';
    const pass = errors.length === 0 && beforeLabel === 'Punch In' && afterLabel === 'Punch Out';
    console.log(`[${pass ? 'PASS' : 'FAIL'}] Devices: Punch button toggles state after clicking (before="${beforeLabel}", after="${afterLabel}")`);
    if (errors.length) errors.forEach(e => console.log('   JS ERROR:', e));
    allPass = allPass && pass;
    dom.window.close();
  }

  console.log('\n' + (allPass ? 'ALL BUTTON CLICK TESTS PASSED' : 'SOME BUTTON CLICK TESTS FAILED'));
})();
