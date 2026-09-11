const { JSDOM } = require('jsdom');
const BASE = 'http://localhost:3000';
const pages = ['dashboard', 'employees', 'attendance', 'shifts', 'devices', 'leave', 'payroll', 'reports', 'settings'];

// Strip external CDN tags (Tailwind, Google Fonts) before loading into jsdom — this
// sandbox blocks that network path, and none of it is needed to test the actual JS logic.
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

async function testPage(page, session) {
  return new Promise(async (resolve) => {
    const errors = [];
    const dom = new JSDOM('', { url: `${BASE}/${page}.html`, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true });
    dom.window.localStorage.setItem('wc_token', session.token);
    dom.window.localStorage.setItem('wc_user', JSON.stringify(session.user));
    dom.window.fetch = (url, opts) => fetch(typeof url === 'string' && url.startsWith('/') ? BASE + url : url, opts);
    dom.window.onerror = (msg) => errors.push(msg);
    const origError = dom.window.console.error.bind(dom.window.console);
    dom.window.console.error = (...args) => { errors.push(args.join(' ')); origError(...args); };

    const html = stripExternalResources(await (await fetch(`${BASE}/${page}.html`)).text());
    dom.window.document.open(); dom.window.document.write(html); dom.window.document.close();

    setTimeout(() => {
      const el = dom.window.document.getElementById('page-content');
      const hasContent = el && el.innerHTML.trim().length > 50;
      resolve({ page, errors, hasContent, snippet: el ? el.innerHTML.slice(0, 100).replace(/\s+/g, ' ') : '(none)' });
      dom.window.close();
    }, 1200);
  });
}

(async () => {
  const session = await login();
  console.log('Logged in as', session.user.name, '/ role:', session.user.role);
  let allPass = true;
  for (const page of pages) {
    const result = await testPage(page, session);
    const pass = result.errors.length === 0 && result.hasContent;
    allPass = allPass && pass;
    console.log(`[${pass ? 'PASS' : 'FAIL'}] ${page}.html`);
    if (result.errors.length) result.errors.forEach(e => console.log('   JS ERROR:', e));
    if (!result.hasContent) console.log('   -> #page-content empty/too short:', result.snippet);
  }
  console.log('\n' + (allPass ? 'ALL PAGES RENDERED CLEANLY' : 'SOME PAGES FAILED'));
})();
