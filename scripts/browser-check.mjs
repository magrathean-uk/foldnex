#!/usr/bin/env node
// Loads the unpacked extension in a fresh, throwaway Chrome profile and drives
// the real toolbar popup: cleanup, a second cleanup, Ungroup, Settings. The
// Node tests replace `chrome` with a mock, so only this shows what Chrome does.
//
//   node scripts/browser-check.mjs [--chrome <path>] [--shots <folder>] [--headed]
//
// It needs Chrome for Testing or Chromium: branded Chrome ignores
// --load-extension. Every page is made up and served from this computer, and
// every host name resolves here, so nothing reaches the network.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const option = name => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
const CHROME = option('--chrome') || process.env.CHROME_PATH
  || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing']
    .find(file => existsSync(file));
const SHOTS = option('--shots');
const POPUP_WIDTH = 400;

// Two identical pages, one view that differs only after '#', and three subjects.
const PAGES = [
  ['kitchen.example', '/bread/sourdough', 'Sourdough bread for beginners'],
  ['bakery.example', '/sourdough-starter', 'Sourdough starter: feeding and storing'],
  ['flour.example', '/guide/bread', 'Which flour for sourdough bread'],
  ['trails.example', '/alps/hut-tour', 'Alps hut tour: seven days of hiking'],
  ['maps.example', '/hiking/alps', 'Hiking maps for the Alps'],
  ['huts.example', '/booking/alps', 'Book an Alps hiking hut'],
  ['docs.example', '/css/grid', 'CSS grid layout reference'],
  ['learn.example', '/css/flexbox-grid', 'CSS layout: grid or flexbox'],
  ['mail.example', '/app#inbox', 'Mail'],
  ['mail.example', '/app#sent', 'Mail'],
  ['kitchen.example', '/bread/sourdough', 'Sourdough bread for beginners']
];

// Chrome derives the identifier of an unpacked extension from its folder.
const EXTENSION_ID = [...createHash('sha256').update(ROOT).digest('hex').slice(0, 32)]
  .map(digit => String.fromCharCode(97 + parseInt(digit, 16))).join('');

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(what, probe, ms = 15000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    last = await probe();
    if (last) return last;
    await sleep(100);
  }
  throw new Error(`Timed out: ${what}`);
}

/** A flat DevTools session over one socket. When it closes, every open and later request fails. */
async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = socket.onclose = () => reject(new Error('Chrome refused the DevTools connection'));
  });
  let next = 0;
  let closed = false;
  const waiting = new Map();
  const listeners = [];
  const lost = method => new Error(`Chrome closed the DevTools connection, so ${method} got no answer`);
  socket.onclose = () => {
    closed = true;
    waiting.forEach(({ method, reject }) => reject(lost(method)));
    waiting.clear();
  };
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const { resolve, reject } = waiting.get(message.id) || {};
      waiting.delete(message.id);
      if (message.error) reject?.(new Error(message.error.message));
      else resolve?.(message.result);
    } else listeners.forEach(listener => listener(message));
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (closed) throw lost(method);
    const id = ++next;
    waiting.set(id, { method, resolve, reject });
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });
  return { send, on: listener => listeners.push(listener), close: () => socket.close() };
}

/** Ends Chrome before its profile goes: by force after 5 seconds, and without waiting longer than 10. */
async function stop(chrome) {
  if (chrome.exitCode !== null || chrome.signalCode !== null) return;
  const gone = new Promise(resolve => {
    chrome.once('exit', resolve);
    setTimeout(() => chrome.kill('SIGKILL'), 5000).unref();
    setTimeout(resolve, 10000).unref();
  });
  chrome.kill();
  await gone;
  chrome.unref();
}

const failures = [];
function check(name, passed, detail = '') {
  console.log(`${passed ? 'ok  ' : 'FAIL'} ${name}${passed || !detail ? '' : `: ${detail}`}`);
  if (!passed) failures.push(name);
}

async function main() {
  if (!CHROME) throw new Error('No Chrome found. Pass --chrome <path to Chrome for Testing>.');
  if (SHOTS) await mkdir(SHOTS, { recursive: true });

  const server = http.createServer((request, response) => {
    const host = String(request.headers.host || '').split(':')[0];
    const page = PAGES.find(([name, address]) => name === host && address.split('#')[0] === request.url);
    response.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' });
    response.end(page ? `<!doctype html><title>${page[2]}</title><h1>${page[2]}</h1>` : '');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const profile = await mkdtemp(path.join(tmpdir(), 'foldnex-check-'));
  const chrome = spawn(CHROME, [
    ...(argv.includes('--headed') ? [] : ['--headless=new']),
    `--user-data-dir=${profile}`, '--remote-debugging-port=0', `--load-extension=${ROOT}`,
    `--host-resolver-rules=MAP * 127.0.0.1:${port}`, '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-sync',
    '--window-size=1280,900', '--lang=en-GB',
    ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), 'about:blank'
  ], { stdio: 'ignore', env: { ...process.env, HTTPS_PROXY: '', HTTP_PROXY: '', https_proxy: '', http_proxy: '' } });

  let browser = null;
  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    const [debugPort, debugPath] = (await until('Chrome to start', () => readFile(portFile, 'utf8').then(text => text.includes('\n') && text, () => null))).trim().split('\n');
    browser = await connect(`ws://127.0.0.1:${debugPort}${debugPath}`);

    const problems = [];
    const requests = [];
    const names = new Map();
    browser.on(({ method, params, sessionId }) => {
      const where = names.get(sessionId) || 'page';
      if (method === 'Runtime.exceptionThrown') {
        problems.push(`${where}: ${params.exceptionDetails.exception?.description || params.exceptionDetails.text}`);
      } else if (method === 'Runtime.consoleAPICalled' && params.type === 'error') {
        problems.push(`${where}: ${params.args.map(arg => arg.value ?? arg.description).join(' ')}`);
      } else if (method === 'Network.requestWillBeSent' && /^https?:/.test(params.request.url)) {
        requests.push(`${where}: ${params.request.url}`);
      }
    });

    const targets = async () => (await browser.send('Target.getTargets')).targetInfos;
    const attach = async (target, name) => {
      const { sessionId } = await browser.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
      names.set(sessionId, name);
      await browser.send('Runtime.enable', {}, sessionId);
      await browser.send('Network.enable', {}, sessionId).catch(() => {});
      const evaluate = async (code) => {
        const { result, exceptionDetails } = await browser.send('Runtime.evaluate',
          { expression: `(async () => { ${code} })()`, awaitPromise: true, returnByValue: true, userGesture: true }, sessionId);
        if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
        return result.value;
      };
      const shot = async (file) => {
        if (!SHOTS) return;
        const { data } = await browser.send('Page.captureScreenshot', { format: 'png' }, sessionId);
        await writeFile(path.join(SHOTS, file), Buffer.from(data, 'base64'));
      };
      return { sessionId, targetId: target.targetId, evaluate, shot };
    };

    // In forced colours Chrome paints no tint or shadow, though it still reports the
    // tint as the computed colour. So the choice must have the system's own highlight.
    const forceColours = async (page) => {
      const media = value => browser.send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value }] }, page.sessionId);
      await media('active');
      await sleep(300);
      const unclear = await page.evaluate(`
        const probe = document.body.appendChild(document.createElement('i'));
        probe.style.background = 'Highlight';
        const highlight = getComputedStyle(probe).backgroundColor;
        probe.remove();
        const inputs = [...document.querySelectorAll('.strategy-choice input')];
        if (!inputs.some(input => input.checked)) return ['nothing is selected'];
        return inputs.filter(input => input.checked !== (getComputedStyle(input.nextElementSibling).backgroundColor === highlight))
          .map(input => input.name + ' ' + input.value);`);
      return { unclear, restore: () => media('') };
    };

    const extension = `chrome-extension://${EXTENSION_ID}`;
    const workerTarget = await until('the service worker', async () => (await targets()).find(t => t.type === 'service_worker' && t.url === `${extension}/background.js`));
    const worker = await attach(workerTarget, 'worker');

    await until('the worker to start', () => worker.evaluate('return Boolean(globalThis.chrome?.tabGroups)'));
    const windowId = await worker.evaluate('return (await chrome.windows.getLastFocused()).id');
    for (const [host, address] of PAGES) {
      await worker.evaluate(`await chrome.tabs.create({ windowId: ${windowId}, url: 'http://${host}${address}', active: false })`);
    }
    const strip = () => worker.evaluate(`
      const tabs = await chrome.tabs.query({ windowId: ${windowId} });
      const groups = await chrome.tabGroups.query({ windowId: ${windowId} });
      return { tabs: tabs.map(t => ({ url: t.url, title: t.title, status: t.status, groupId: t.groupId })), groups: groups.map(g => ({ id: g.id, title: g.title })) };`);
    // A tab has no address until its page answers, so the pages are counted.
    await until('the pages to load', async () => (await strip()).tabs
      .filter(t => t.url.startsWith('http') && t.status === 'complete' && PAGES.some(p => p[2] === t.title)).length === PAGES.length);

    const openPopup = async () => {
      await worker.evaluate('await chrome.action.openPopup()');
      const target = await until('the popup', async () => (await targets()).find(t => t.url === `${extension}/popup.html`));
      return attach(target, 'popup');
    };
    // The one main action; its text changes while it runs.
    const mainButton = `[...document.querySelectorAll('button')].find(b => /clean up/i.test(b.textContent))`;
    const ungroupButton = `[...document.querySelectorAll('button')].find(b => /ungroup/i.test(b.textContent) && !b.hidden)`;
    const press = (popup, button, what) => until(what, () => popup.evaluate(`const b = ${button}; if (!b || b.disabled) return false; b.click(); return true;`));

    let popup = await openPopup();
    await until('the popup to be ready', () => popup.evaluate(`const b = ${mainButton}; return Boolean(b && !b.disabled);`));
    const size = await popup.evaluate('return { width: document.documentElement.clientWidth, height: innerHeight, window: innerWidth, overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth }');
    check(`the popup is ${POPUP_WIDTH} pixels wide`, size.width === POPUP_WIDTH && !size.overflow, JSON.stringify(size));
    await popup.shot('popup-before.png');
    const forcedPopup = await forceColours(popup);
    check('the popup shows the selected strategy in forced colours', forcedPopup.unclear.length === 0, forcedPopup.unclear.join(', '));
    await forcedPopup.restore();

    await press(popup, mainButton, 'the main button');
    const ready = () => popup.evaluate(`const b = ${mainButton}; return Boolean(b && !b.disabled);`);
    await until('the first cleanup', async () => (await strip()).groups.length > 0 && await ready());
    const first = await strip();
    const web = first.tabs.filter(t => t.url.startsWith('http'));
    check('one of two identical tabs closed', web.filter(t => t.url === 'http://kitchen.example/bread/sourdough').length === 1);
    check('views that differ after # stay open', web.filter(t => t.url.startsWith('http://mail.example/')).length === 2);
    check('no other tab closed', web.length === PAGES.length - 1, `${web.length} of ${PAGES.length - 1}`);
    check('every group has a name', first.groups.every(g => g.title), JSON.stringify(first.groups));
    await sleep(300);
    await popup.shot('popup-after.png');

    await press(popup, mainButton, 'the main button again');
    await sleep(1500);
    await until('the button after a second cleanup', ready);
    const second = await strip();
    check('a second cleanup closes nothing', second.tabs.length === first.tabs.length);
    check('a second cleanup keeps the groups', JSON.stringify(second.groups.map(g => g.title).sort()) === JSON.stringify(first.groups.map(g => g.title).sort()));

    if (await popup.evaluate(`return !document.body.isConnected || document.hidden`).catch(() => true)) popup = await openPopup();
    await press(popup, ungroupButton, 'the Ungroup button');
    const last = await until('Ungroup', async () => { const now = await strip(); return now.groups.length === 0 && now; });
    check('Ungroup keeps every tab', last.tabs.length === second.tabs.length);
    await browser.send('Target.closeTarget', { targetId: popup.targetId }).catch(() => {});

    const { targetId } = await browser.send('Target.createTarget', { url: `${extension}/options/options.html` });
    const options = await attach({ targetId }, 'settings');
    await until('Settings', () => options.evaluate(`return document.readyState === 'complete' && Boolean(document.querySelector('input[type=radio]:checked'))`));
    await options.evaluate(`document.getElementById('engineChange').open = true`);
    for (const width of [1100, 700, 360]) {
      await browser.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false }, options.sessionId);
      await sleep(200);
      check(`Settings fits in ${width} pixels`, await options.evaluate('return document.documentElement.scrollWidth <= innerWidth'));
      await options.shot(`settings-${width}.png`);
    }
    const forcedSettings = await forceColours(options);
    check('Settings shows the selected strategy and rule scope in forced colours', forcedSettings.unclear.length === 0, forcedSettings.unclear.join(', '));
    for (const tab of ['learning', 'behavior']) {
      await options.evaluate(`document.querySelector('.nav-item[data-tab="${tab}"]').click()`);
      await sleep(200);
      await options.shot(`settings-${tab}-forced-colours.png`);
    }
    await forcedSettings.restore();

    check('nothing was requested from the network', requests.length === 0, requests.join('; '));
    check('no error in the worker or a page', problems.length === 0, problems.join('\n     '));
  } finally {
    browser?.close();
    await stop(chrome);
    server.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main().then(() => {
  console.log(failures.length ? `${failures.length} checks failed` : 'All browser checks passed');
  process.exitCode = failures.length ? 1 : 0;
}, err => {
  console.error(`The browser check stopped: ${err.message}`);
  process.exitCode = 1;
});
