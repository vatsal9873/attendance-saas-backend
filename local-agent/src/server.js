const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('@playwright/test');
const { runSmoke } = require('./qa-runner');
const { runInteractive } = require('./interactive-runner');
const { runForms } = require('./form-runner');

const HOST = process.env.AGENT_HOST || '127.0.0.1';
const PORT = Number(process.env.AGENT_PORT || 47821);
const ALLOWED_ORIGIN = process.env.AGENT_ORIGIN || 'http://localhost';
const TARGET_ORIGIN = process.env.TARGET_ORIGIN || 'https://attendance-saas-backend-c7sb.onrender.com';
const ARTIFACT_DIR = path.resolve(process.env.AGENT_ARTIFACT_DIR || path.join(__dirname, '..', 'artifacts'));
let browser, context, page;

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

function targetUrl(raw) {
  const url = new URL(raw || '/', TARGET_ORIGIN);
  const target = new URL(TARGET_ORIGIN);
  if (url.origin !== target.origin) {
    throw new Error(`Blocked navigation outside target origin: ${url.origin}`);
  }
  return url;
}

async function action(body) {
  const p = await ensurePage();

  switch (body.action) {
    case 'open': {
      const url = targetUrl(body.url || body.path || '/');
      await p.goto(url.href, { waitUntil: 'domcontentloaded' });
      return { url: p.url(), title: await p.title() };
    }

    case 'click': {
      let locator;
      if (body.selector) {
        locator = p.locator(body.selector).first();
      } else if (body.text !== undefined) {
        locator = p.getByText(String(body.text), { exact: body.exact !== false }).first();
      } else {
        throw new Error('click requires either selector or text');
      }

      await locator.waitFor({ state: 'visible', timeout: 10000 });
      await locator.scrollIntoViewIfNeeded();
      await locator.click({ timeout: 10000 });
      return { ok: true, url: p.url() };
    }

    case 'fill': {
      if (!body.selector) throw new Error('fill requires selector');
      const locator = p.locator(body.selector).first();
      await locator.waitFor({ state: 'visible', timeout: 10000 });
      await locator.fill(String(body.value ?? ''));
      return { ok: true };
    }

    case 'select': {
      if (!body.selector) throw new Error('select requires selector');
      const locator = p.locator(body.selector).first();
      await locator.waitFor({ state: 'visible', timeout: 10000 });
      let result;
      if (body.value !== undefined) {
        result = await locator.selectOption(String(body.value));
      } else if (body.label !== undefined) {
        result = await locator.selectOption({ label: String(body.label) });
      } else {
        throw new Error('select requires value or label');
      }
      return { ok: true, selected: result };
    }

    case 'press': {
      if (!body.selector) throw new Error('press requires selector');
      await p.locator(body.selector).first().press(body.key);
      return { ok: true };
    }

    case 'wait': {
      const ms = Math.max(0, Math.min(Number(body.ms || 1000), 30000));
      await p.waitForTimeout(ms);
      return { ok: true, waitedMs: ms, url: p.url() };
    }

    case 'screenshot': {
      fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
      const pathName = body.path || path.join(ARTIFACT_DIR, `agent-${Date.now()}.png`);
      await p.screenshot({ path: pathName, fullPage: body.fullPage !== false });
      return { path: pathName };
    }

    case 'inspect': {
      const selector = body.selector || 'body';
      const locator = p.locator(selector);
      const count = await locator.count();
      const items = [];

      for (let i = 0; i < Math.min(count, 100); i++) {
        const el = locator.nth(i);
        if (!(await el.isVisible().catch(() => false))) continue;

        const item = await el.evaluate(node => {
          const tag = node.tagName.toLowerCase();
          return {
            tag,
            id: node.id || null,
            name: node.getAttribute('name'),
            type: node.getAttribute('type'),
            placeholder: node.getAttribute('placeholder'),
            ariaLabel: node.getAttribute('aria-label'),
            text: (node.innerText || node.textContent || node.value || '').trim().slice(0, 500),
            value: node.value ?? null,
            required: node.required ?? node.hasAttribute('required'),
            disabled: node.disabled ?? node.hasAttribute('disabled'),
            visible: true,
            options: tag === 'select'
              ? Array.from(node.options).map(option => ({
                  text: option.text,
                  value: option.value,
                  selected: option.selected
                }))
              : undefined
          };
        });
        items.push(item);
      }

      return { url: p.url(), title: await p.title(), selector, count, items };
    }

    case 'evaluate': {
      if (typeof body.expression !== 'string' || !body.expression.trim()) {
        throw new Error('evaluate requires expression');
      }
      if (body.expression.length > 5000) throw new Error('evaluate expression is too long');
      const value = await p.evaluate(expression => {
        // Evaluation is intentionally browser-page scoped; it cannot access Node APIs.
        return Function(`"use strict"; return (${expression})`)();
      }, body.expression);
      return { ok: true, value };
    }

    case 'qa-smoke': {
      const email = body.email || process.env.E2E_EMAIL;
      const password = body.password || process.env.E2E_PASSWORD;
      if (!email || !password) throw new Error('Missing E2E_EMAIL/E2E_PASSWORD environment variables.');
      const artifactDir = path.join(ARTIFACT_DIR, `smoke-${Date.now()}`);
      return { artifactDir, ...await runSmoke({ page: p, baseUrl: TARGET_ORIGIN, email, password, artifactDir }) };
    }

    case 'qa-interactive': {
      const email = body.email || process.env.E2E_EMAIL;
      const password = body.password || process.env.E2E_PASSWORD;
      if (!email || !password) throw new Error('Missing E2E_EMAIL/E2E_PASSWORD environment variables.');
      const artifactDir = path.join(ARTIFACT_DIR, `interactive-${Date.now()}`);
      return { artifactDir, ...await runInteractive({ page: p, baseUrl: TARGET_ORIGIN, email, password, artifactDir }) };
    }

    case 'qa-forms': {
      const email = body.email || process.env.E2E_EMAIL;
      const password = body.password || process.env.E2E_PASSWORD;
      if (!email || !password) throw new Error('Missing E2E_EMAIL/E2E_PASSWORD environment variables.');
      const artifactDir = path.join(ARTIFACT_DIR, `forms-${Date.now()}`);
      return { artifactDir, ...await runForms({ page: p, baseUrl: TARGET_ORIGIN, email, password, artifactDir });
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
    return json(res, 200, {
      ok: true,
      agent: 'workforce-local-agent',
      version: '0.5.0',
      targetOrigin: TARGET_ORIGIN,
      actions: ['open', 'click', 'fill', 'select', 'press', 'wait', 'screenshot', 'inspect', 'evaluate', 'qa-smoke', 'qa-interactive', 'qa-forms', 'back', 'reload', 'close']
    });
  }
  if (req.url !== '/action' || req.method !== 'POST') return json(res, 404, { error: 'Not found' });

  let raw = '';
  req.on('data', chunk => {
    raw += chunk;
    if (raw.length > 100000) req.destroy();
  });
  req.on('end', async () => {
    try {
      const body = JSON.parse(raw || '{}');
      const result = await action(body);
      json(res, 200, { ok: true, result });
    } catch (err) {
      console.error('[agent error]', err);
      json(res, 500, { ok: false, error: err.message, stack: err.stack });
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
