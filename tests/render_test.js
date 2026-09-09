const { JSDOM } = require('jsdom');

const BASE = 'http://localhost:3000';
const pages = ['dashboard', 'employees', 'attendance', 'shifts', 'devices', 'leave', 'payroll', 'reports', 'settings'];

async function login() {
  const res = await fetch(BASE + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'elena@workforceclarity.demo', password: 'demo1234' }),
  });
  const data = await res.json();
  return data;
}

async function testPage(page, session) {
  return new Promise(async (resolve) => {
    const errors = [];
    const dom = new JSDOM('', {
      url: `${BASE}/${page}.html`,
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
    });

    dom.window.localStorage.setItem('wc_token', session.token);
    dom.window.localStorage.setItem('wc_user', JSON.stringify(session.user));
    // jsdom has no native fetch; use Node's, resolving relative URLs against the server
    dom.window.fetch = (url, opts) => fetch(typeof url === 'string' && url.startsWith('/') ? BASE + url : url, opts);

    dom.window.onerror = (msg) => errors.push(msg);
    const vc = dom.window.console;
    const origError = vc.error.bind(vc);
    vc.error = (...args) => { errors.push(args.join(' ')); origError(...args); };

    const html = await (await fetch(`${BASE}/${page}.html`)).text();
    dom.window.document.open();
    dom.window.document.write(html);
    dom.window.document.close();

    // Give async page load() calls time to run and hit the real API
    setTimeout(() => {
      const contentEl = dom.window.document.getElementById('page-content');
      const hasContent = contentEl && contentEl.innerHTML.trim().length > 50;
      resolve({ page, errors, hasContent, snippet: contentEl ? contentEl.innerHTML.slice(0, 120).replace(/\s+/g, ' ') : '(no #page-content found)' });
      dom.window.close();
    }, 1200);
  });
}

(async () => {
  const session = await login();
  console.log('Logged in as', session.user.name);
  for (const page of pages) {
    const result = await testPage(page, session);
    const status = result.errors.length === 0 && result.hasContent ? 'PASS' : 'FAIL';
    console.log(`\n[${status}] ${result.page}.html`);
    if (result.errors.length) result.errors.forEach(e => console.log('   JS ERROR:', e));
    if (!result.hasContent) console.log('   -> page-content looks empty/too short');
    console.log('   rendered snippet:', result.snippet);
  }
})();
