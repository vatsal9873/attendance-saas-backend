const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('@playwright/test');
const { runSmoke } = require('./qa-runner');
const { runInteractive } = require('./interactive-runner');

const HOST = process.env.AGENT_HOST || '127.0.0.1';
const PORT = Number(process.env.AGENT_PORT || 47821);
const ALLOWED_ORIGIN = process.env.AGENT_ORIGIN || 'http://localhost';
const TARGET_ORIGIN = process.env.TARGET_ORIGIN || 'https://attendance-saas-backend-c7sb.onrender.com';
const ARTIFACT_DIR = path.resolve(process.env.AGENT_ARTIFACT_DIR || path.join(__dirname, '..', 'artifacts'));

let browser;
let context;
let page;

function json(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(JSON.stringify(body));
}

async function ensurePage() {
  if (!browser) browser = await chromium.launch({ headless: false });
  if (!context) context = await browser.newContext();
  if (!page || page.isClosed()) page = await context.newPage();
  return page;
}

async function closeBrowser() {
  if (browser) await browser.close();
  browser = undefined;
  context = undefined;
  page = undefined;
}

async function action(body) {
  const p = await ensurePage();
  switch (body.action) {
    case 'open': {
      const url = new URL(body.url || TARGET_ORIGIN);
      const target = new URL(TARGET_ORIGIN);
      if (url.origin !== target.origin) throw new Error(`Blocked navigation outside target origin: ${url.origin}`);
      await p.goto(url.href, { waitUntil: 'domcontentloaded' });
      return { url: p.url(), title: await p.title() };
    }
    case 'click':
      await p.getByText(body.text, { exact: body.exact !== false }).first().click();
      return { ok: true, url: p.url() };
    case 'fill':
      await p.locator(body.selector).fill(String(body.value ?? ''));
      return { ok: true };
    case 'press':
      await p.locator(body.selector).press(body.key);
      return { ok: true };
    case 'screenshot': {
      fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
      const pathName = body.path || path.join(ARTIFACT_DIR, `agent-${Date.now()}.png`);
      await p.screenshot({ path: pathName, fullPage: body.fullPage !== false });
      return { path: pathName };
    }
    case 'inspect':
      return {
        url: p.url(),
        title: await p.title(),
        text: (await p.locator('body').innerText()).slice(0, 20000)
      };
    case 'qa-smoke': {
      const email = body.email || process.env.E2E_EMAIL;
      const password = body.password || process.env.E2E_PASSWORD;
      if (!email || !password) throw new Error('Missing E2E_EMAIL/E2E_PASSWORD environment variables.');
      const artifactDir = path.join(ARTIFACT_DIR, `smoke-${Date.now()}`);
      const result = await runSmoke({ page: p, baseUrl: TARGET_ORIGIN, email, password, artifactDir });
      return { artifactDir, ...result };
    }
    case 'qa-interactive': {
      const email = body.email || process.env.E2E_EMAIL;
      const password = body.password || process.env.E2E_PASSWORD;
      if (!email || !password) throw new Error('Missing E2E_EMAIL/E2E_PASSWORD environment variables.');
      const artifactDir = path.join(ARTIFACT_DIR, `interactive-${Date.now()}`);
      const result = await runInteractive({ page: p, baseUrl: TARGET_ORIGIN, email, password, artifactDir });
      return { artifactDir, ...result };
    }
    case 'back':
      await p.goBack({ waitUntil: 'domcontentloaded' });
      return { url: p.url() };
    case 'reload':
      await p.reload({ waitUntil: 'domcontentloaded' });
      return { url: p.url() };
    case 'close':
      await closeBrowser();
      return { ok: true };
    default:
      throw new Error(`Unknown action: ${body.action}`);
  }
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return json(res, 204, {});
  if (req.url === '/health' && req.method === 'GET') {
    return json(res, 200, { ok: true, agent: 'workforce-local-agent', version: '0.3.0', targetOrigin: TARGET_ORIGIN });
  }
  if (req.url !== '/action' || req.method !== 'POST') return json(res, 404, { error: 'Not found' });

  let raw = '';
  req.on('data', chunk => { raw += chunk; if (raw.length > 100000) req.destroy(); });
  req.on('end', async () => {
    try {
      const body = JSON.parse(raw || '{}');
      const result = await action(body);
      json(res, 200, { ok: true, result });
    } catch (err) {
      json(res, 500, { ok: false, error: err.message });
    }
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Workforce Local Agent running at http://${HOST}:${PORT}`);
  console.log(`Target origin: ${TARGET_ORIGIN}`);
  console.log(`Artifacts: ${ARTIFACT_DIR}`);
});

process.on('SIGINT', async () => { await closeBrowser(); process.exit(0); });
process.on('SIGTERM', async () => { await closeBrowser(); process.exit(0); });
