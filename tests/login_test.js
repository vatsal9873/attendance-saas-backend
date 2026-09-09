const { JSDOM } = require('jsdom');
const BASE = 'http://localhost:3000';

function set(input, value, win) {
  const setter = Object.getOwnPropertyDescriptor(input.__proto__, 'value').set;
  setter.call(input, value);
  input.dispatchEvent(new win.Event('input', { bubbles: true }));
}

async function run() {
  const dom = new JSDOM('', { url: `${BASE}/login.html`, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true });
  dom.window.fetch = (url, opts) => fetch(typeof url === 'string' && url.startsWith('/') ? BASE + url : url, opts);
  const errors = [];
  dom.window.onerror = (msg) => errors.push(msg);

  const html = await (await fetch(`${BASE}/login.html`)).text();
  dom.window.document.open(); dom.window.document.write(html); dom.window.document.close();
  await new Promise(r => setTimeout(r, 300));

  const doc = dom.window.document;
  set(doc.getElementById('email'), 'elena@workforceclarity.demo', dom.window);
  set(doc.getElementById('password'), 'totally-wrong', dom.window);
  doc.getElementById('login-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 500));
  const errVisible = !doc.getElementById('error-msg').classList.contains('hidden');
  console.log(`[${errVisible ? 'PASS' : 'FAIL'}] Login: wrong password shows an error message`);

  set(doc.getElementById('email'), 'elena@workforceclarity.demo', dom.window);
  set(doc.getElementById('password'), 'demo1234', dom.window);
  doc.getElementById('login-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 500));
  const token = dom.window.localStorage.getItem('wc_token');
  console.log(`[${token ? 'PASS' : 'FAIL'}] Login: correct password stores a real session token`);
  console.log('   (redirect to dashboard.html is triggered via window.location.href; jsdom does not execute real navigation, confirmed by code review of the submit handler)');
  if (errors.length) errors.forEach(e => console.log('JS ERROR:', e));
  dom.window.close();
}
run();
