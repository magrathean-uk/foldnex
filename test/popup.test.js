import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

// The popup's first-run setup card, run against the real popup.html markup
// with a minimal DOM and chrome.* stand-in.

const POPUP_HTML = await readFile(new URL('../popup.html', import.meta.url), 'utf8');
const VOID_TAGS = new Set(['meta', 'link', 'img', 'input', 'br']);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// Wait for an asynchronous refresh instead of a fixed sleep, which is tight under load.
const until = async (check, ms = 2000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await sleep(5);
};

class FakeClassList {
  constructor(names = []) { this.names = new Set(names); }
  add(...names) { names.forEach(name => this.names.add(name)); }
  remove(...names) { names.forEach(name => this.names.delete(name)); }
  contains(name) { return this.names.has(name); }
  toggle(name, force) {
    const on = force === undefined ? !this.names.has(name) : Boolean(force);
    if (on) this.names.add(name);
    else this.names.delete(name);
    return on;
  }
}

class FakeElement {
  constructor(tag, attributes = {}) {
    this.tagName = tag.toUpperCase();
    this.attributes = new Map(Object.entries(attributes));
    this.id = attributes.id || '';
    this.classList = new FakeClassList(String(attributes.class || '').split(/\s+/).filter(Boolean));
    this.dataset = Object.fromEntries(Object.entries(attributes)
      .filter(([name]) => name.startsWith('data-'))
      .map(([name, value]) => [name.slice(5), value]));
    this.children = [];
    this.listeners = {};
    this.text = '';
    this.value = attributes.value || '';
    this.checked = 'checked' in attributes;
    this.disabled = false;
    this.title = '';
  }
  // The element's own text; setting it removes the children, as in a browser.
  get textContent() { return this.text; }
  set textContent(value) { this.text = String(value); this.children = []; }
  get className() { return [...this.classList.names].join(' '); }
  set className(value) { this.classList = new FakeClassList(String(value).split(/\s+/).filter(Boolean)); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
  async click() {
    await Promise.all((this.listeners.click || []).map(listener => listener({ target: this, preventDefault() {} })));
  }
  append(...nodes) { this.children.push(...nodes); }
  focus() { globalThis.document.activeElement = this; }
  descendants() { return this.children.flatMap(child => [child, ...child.descendants()]); }
  matches(selector) {
    const match = selector.match(/^([a-z]+)?((?:\.[\w-]+)*)(?:\[([\w-]+)="([^"]*)"\])?$/);
    if (!match) throw new Error(`Unsupported selector: ${selector}`);
    const [, tag, classes, attribute, value] = match;
    if (tag && this.tagName !== tag.toUpperCase()) return false;
    if (classes && !classes.split('.').filter(Boolean).every(name => this.classList.contains(name))) return false;
    return !attribute || this.getAttribute(attribute) === value;
  }
  querySelectorAll(selector) { return this.descendants().filter(element => element.matches(selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

/** Parse popup.html's body into FakeElements: tags, attributes and leaf text. */
function parsePopup(html) {
  const body = html.slice(html.indexOf('<body'), html.indexOf('</body>'));
  const root = new FakeElement('body');
  const stack = [root];
  for (const [, closing, tag, rawAttributes, text] of body.matchAll(/<(\/?)([a-zA-Z0-9]+)([^>]*)>|([^<]+)/g)) {
    const parent = stack[stack.length - 1];
    if (text !== undefined) {
      if (text.trim()) parent.text += text.trim();
      continue;
    }
    if (closing) {
      stack.pop();
      continue;
    }
    const attributes = Object.fromEntries([...rawAttributes.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)]
      .map(([, name, value]) => [name, value ?? '']));
    const element = new FakeElement(tag, attributes);
    parent.append(element);
    if (!VOID_TAGS.has(tag.toLowerCase())) stack.push(element);
  }
  return root;
}

function makeArea(store, areaName, listeners, reads = null, failRuns = false) {
  return {
    async get(keys) {
      reads?.push({ areaName, keys });
      if (failRuns && [].concat(keys ?? []).includes('foldnex_last_run')) throw new Error('synthetic read failure');
      if (keys === undefined || keys === null) return { ...store };
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.filter(key => key in store).map(key => [key, store[key]]));
    },
    async set(values) {
      const changes = Object.fromEntries(Object.entries(values)
        .map(([key, value]) => [key, { oldValue: store[key], newValue: value }]));
      Object.assign(store, values);
      setTimeout(() => listeners.forEach(listener => listener(changes, areaName)), 0);
    },
    async remove(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key];
    }
  };
}

let popupInstance = 0;

/** Load a fresh popup instance over the given storage; every touch of Chrome's Prompt API is counted. */
async function openPopup({ sync = {}, local = {}, groupingResult = null, activeWindowId = 1, incognito = false, reply = null, permissions = undefined, windowTabs = null, groups = null, scan = null, failRuns = false, commands = [], session = null } = {}) {
  const root = parsePopup(POPUP_HTML);
  const documentListeners = {};
  globalThis.document = {
    activeElement: null,
    getElementById: id => root.descendants().find(element => element.id === id) || null,
    querySelectorAll: selector => root.querySelectorAll(selector),
    querySelector: selector => root.querySelector(selector),
    createElement: tag => new FakeElement(tag),
    addEventListener(type, listener) { (documentListeners[type] ||= []).push(listener); }
  };
  globalThis.window = globalThis;
  let promptApi = 0;
  Object.defineProperty(globalThis, 'LanguageModel', { configurable: true, get() { promptApi++; return {}; } });
  const listeners = [];
  const reads = [];
  const opened = [];
  const sent = [];
  const runtimeListeners = [];
  globalThis.chrome = {
    storage: {
      sync: makeArea(sync, 'sync', listeners),
      local: makeArea(local, 'local', listeners, reads, failRuns),
      ...(session ? { session: makeArea(session, 'session', listeners, reads) } : {}),
      onChanged: { addListener: listener => listeners.push(listener) }
    },
    tabs: {
      async query(query = {}) {
        // With windowTabs, a window query reads them; otherwise every query sees only the active tab.
        if (scan?.mode === 'hang' && !query.active) return new Promise(() => {});
        if (scan?.mode === 'fail' && !query.active) throw new Error('synthetic scan failure');
        if (windowTabs && !query.active) return windowTabs.map(tab => ({ ...tab }));
        return activeWindowId === null ? [] : [{ id: 1, windowId: activeWindowId, active: true, incognito }];
      },
      async create(details) { opened.push(details.url); return { id: 99 }; },
      async update(id, details) { opened.push(details.url); return { id }; }
    },
    windows: { async update() {} },
    ...(groups ? { tabGroups: { TAB_GROUP_ID_NONE: -1, async query(query = {}) { return groups.filter(group => query.windowId === undefined || group.windowId === query.windowId).map(group => ({ ...group })); } } } : {}),
    ...(permissions ? { permissions } : {}),
    commands: { async getAll() { return commands; } },
    runtime: {
      getURL: path => `chrome-extension://foldnex/${path}`,
      async sendMessage(message) {
        sent.push(message);
        const custom = reply?.(message);
        if (custom !== undefined) return custom;
        if (message.type === 'TRIGGER_GROUPING') return { success: true, result: groupingResult };
        return { ok: true };
      },
      onMessage: { addListener: listener => runtimeListeners.push(listener) },
      openOptionsPage() {}
    }
  };
  await import(`../popup.js?instance=${++popupInstance}`);
  const booted = Promise.all((documentListeners.DOMContentLoaded || []).map(listener => listener()));
  // A scan that never answers never finishes booting; the popup must still be usable.
  if (scan?.mode !== 'hang') await booted;
  await sleep(20);
  const byId = id => globalThis.document.getElementById(id);
  const choice = name => root.querySelectorAll('.setup-choice').find(element => element.dataset.choice === name);
  const deliver = message => runtimeListeners.forEach(listener => listener(message, {}, () => {}));
  return { root, byId, choice, sync, local, opened, sent, deliver, reads, promptApi: () => promptApi };
}

function allText(root) {
  return root.descendants().map(element => `${element.textContent} ${element.value}`).join(' ');
}

test('the setup card marks the saved engine Current and says where Ollama runs', async () => {
  const loopback = await openPopup({ sync: { provider: 'ollama' } });
  assert.equal(loopback.byId('setupCard').classList.contains('hidden'), false);
  assert.equal(loopback.choice('keep').classList.contains('hidden'), false);
  for (const name of ['cloud', 'offline']) {
    assert.equal(loopback.choice(name).getAttribute('aria-current'), null, name);
  }
  assert.equal(loopback.byId('setupKeepCopy').textContent, 'Runs through the Ollama server on this device, which can itself run cloud models.');

  // Ollama at another address is not on this device, and the card says so.
  const remote = await openPopup({ sync: { provider: 'ollama', ollamaBaseUrl: 'https://ollama.example.com/v1' } });
  assert.equal(remote.choice('keep').classList.contains('hidden'), false);
  assert.doesNotMatch(remote.byId('setupKeepCopy').textContent, /on this device/);
  assert.match(remote.byId('setupKeepCopy').textContent, /another address \(ollama\.example\.com\).*Eligible.*By task cleanup in regular windows/);

  // A saved address the resolver refuses is not named as a recipient.
  const refused = await openPopup({ sync: { provider: 'ollama', ollamaBaseUrl: 'http://192.168.1.20:11434/v1' } });
  assert.match(refused.byId('setupKeepCopy').textContent, /not used, so cleanup runs locally/);

  const cloud = await openPopup({ sync: { provider: 'groq' } });
  assert.equal(cloud.choice('cloud').getAttribute('aria-current'), 'true');
  assert.equal(cloud.choice('cloud').querySelector('.setup-pill.current').classList.contains('hidden'), false);
  assert.equal(cloud.choice('keep').classList.contains('hidden'), true);

  const answered = await openPopup({ sync: { provider: 'offline', setupChoice: 'offline' } });
  assert.equal(answered.byId('setupCard').classList.contains('hidden'), true);
});

test('Cloud setup without a saved key keeps the engine and opens Settings; with one it never shows the key', async () => {
  const popup = await openPopup({ sync: { provider: 'offline' } });
  await popup.choice('cloud').click();
  await sleep(10);
  assert.equal(popup.sync.setupChoice, 'cloud');
  assert.equal(popup.sync.provider, 'offline');
  assert.deepEqual(popup.opened, ['chrome-extension://foldnex/options/options.html#engine']);
  assert.equal(popup.byId('setupCard').classList.contains('hidden'), true);
  assert.equal(popup.byId('btnGroupTabs').disabled, false);

  const keyed = await openPopup({ sync: { provider: 'offline' }, local: { groqApiKey: 'gsk-secret-value' } });
  await keyed.choice('cloud').click();
  await sleep(10);
  assert.equal(keyed.sync.provider, 'groq');
  assert.equal(keyed.sync.setupChoice, 'cloud');
  assert.deepEqual(keyed.opened, []);
  assert.ok(!JSON.stringify(keyed.sync).includes('gsk-secret-value'));
  assert.ok(!allText(keyed.root).includes('gsk-secret-value'));
});

test('first-use cleanup needs no engine choice, and the setup card puts Offline first', async () => {
  const fresh = await openPopup({ groupingResult: { source: 'offline', groupsCreated: 2 } });
  const offered = fresh.root.querySelectorAll('.setup-choice').filter(element => !element.classList.contains('hidden'));
  assert.deepEqual(offered.map(element => element.dataset.choice), ['offline', 'cloud']);
  const readingOrder = fresh.root.descendants();
  assert.ok(readingOrder.indexOf(fresh.byId('btnGroupTabs')) < readingOrder.indexOf(offered[0]));
  assert.equal(fresh.choice('offline').getAttribute('aria-describedby'), 'setupOfflineCopy');
  const card = allText(fresh.byId('setupCard'));
  assert.doesNotMatch(card, /Nano|Gemini Nano|3 GB|model download|first load|Recommended/);
  assert.match(fresh.byId('setupOfflineCopy').textContent, /Suggests task groups.*on this device.*No API key.*Nothing is sent/);
  assert.doesNotMatch(card, /\u2014/, 'no em dashes');

  await fresh.byId('btnGroupTabs').click();
  assert.equal(fresh.sent.find(message => message.type === 'TRIGGER_GROUPING')?.windowId, 1);
  assert.match(fresh.byId('statusMessage').textContent, /Sorted into 2 groups/);
  assert.equal(fresh.sync.setupChoice, undefined);

  await fresh.choice('offline').click();
  await sleep(10);
  assert.deepEqual(fresh.sync, { provider: 'offline', setupChoice: 'offline' });
  assert.equal(fresh.byId('setupCard').classList.contains('hidden'), true);

  // A profile saved on Nano before its setup choice: Offline is the current engine.
  const legacy = await openPopup({ sync: { provider: 'gemini_nano' } });
  assert.equal(legacy.choice('offline').getAttribute('aria-current'), 'true');
  assert.equal(legacy.choice('cloud').getAttribute('aria-current'), null);
  assert.equal(legacy.choice('keep').classList.contains('hidden'), true);
  await sleep(20);
  assert.equal(legacy.sync.provider, 'offline', 'opening the popup moved the saved engine');

  // Keeping Ollama on this device records a local choice.
  const ollama = await openPopup({ sync: { provider: 'ollama' } });
  await ollama.choice('keep').click();
  await sleep(10);
  assert.deepEqual(ollama.sync, { provider: 'ollama', setupChoice: 'offline' });
  for (const popup of [fresh, legacy, ollama]) assert.equal(popup.promptApi(), 0, 'the popup never touches the Prompt API');
});

test('opening the popup migrates legacy Sync credentials without reviving an explicit local clear', async () => {
  const migrated = await openPopup({ sync: { provider: 'offline', groqApiKey: 'synthetic-legacy-key' } });
  assert.equal(Object.hasOwn(migrated.sync, 'groqApiKey'), false);
  assert.equal(migrated.local.groqApiKey, 'synthetic-legacy-key');
  assert.ok(!allText(migrated.root).includes('synthetic-legacy-key'));
  const cleared = await openPopup({ sync: { provider: 'offline', groqApiKey: 'synthetic-old-key' }, local: { groqApiKey: '' } });
  assert.equal(cleared.local.groqApiKey, '');
  assert.equal(Object.hasOwn(cleared.sync, 'groqApiKey'), false);
  await cleared.choice('cloud').click();
  assert.equal(cleared.sync.provider, 'offline');
  assert.deepEqual(cleared.opened, ['chrome-extension://foldnex/options/options.html#engine']);
});

test('saved cloud credentials mean configured without claiming an authenticated connection', async () => {
  const openai = await openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    local: { openaiApiKey: 'synthetic-unverified-key' }
  });
  assert.equal(openai.byId('engineBadge').textContent, 'OpenAI configured');
  assert.equal(openai.byId('engineBadge').classList.contains('ready'), false);
  assert.match(openai.byId('engineHint').textContent, /Connection not verified/);
  assert.ok(!allText(openai.root).includes('synthetic-unverified-key'));

  const gemini = await openPopup({
    sync: { provider: 'gemini_api', setupChoice: 'cloud' },
    local: { geminiApiKey: 'synthetic-gemini-key' }
  });
  assert.equal(gemini.byId('engineBadge').textContent, 'Gemini configured');
  assert.match(gemini.byId('engineHint').textContent,
    /^Cloud mode sends tab titles \(up to 160 characters\) and host\/path hints to Google Gemini when you group\./);

  const offline = await openPopup({ sync: { provider: 'offline', setupChoice: 'offline' } });
  assert.equal(offline.byId('engineBadge').textContent, 'Local');
  assert.equal(offline.byId('engineBadge').classList.contains('ready'), true);
});

test('matching cloud authentication failure is historical, actionable, and never renders an error body', async () => {
  const popup = await openPopup({
    sync: { provider: 'openai', openaiModel: 'selected-model', setupChoice: 'cloud' },
    local: {
      openaiApiKey: 'synthetic-configured-key',
      foldnex_last_run: {
        provider: 'openai', model: 'selected-model', strategy: 'task', fallbackCode: 'auth',
        fallbackDetail: 'Untrusted response with synthetic-secret', timestamp: Date.now(), groupsCreated: 4
      }
    }
  });
  assert.equal(popup.byId('engineBadge').textContent, 'Last run: auth failed');
  assert.equal(popup.byId('engineBadge').classList.contains('danger'), true);
  assert.match(popup.byId('engineHint').textContent, /Last cleanup ran offline because authentication failed/);
  assert.match(popup.byId('engineHint').textContent, /Check the API key in Settings/);
  assert.ok(!allText(popup.root).includes('synthetic-secret'));

  await chrome.storage.local.set({ foldnex_last_run: {
    provider: 'openai', model: 'selected-model', strategy: 'task', fallbackCode: 'auth',
    fallbackDetail: 'Provider returned HTTP 401'
  } });
  await until(() => /HTTP 401/.test(popup.byId('engineHint').textContent));
  assert.match(popup.byId('engineHint').textContent, /HTTP 401\. See Settings > Behaviour > Last cleanup/);

  await chrome.storage.sync.set({ openaiModel: 'another-model' });
  await until(() => popup.byId('engineBadge').textContent === 'OpenAI configured');
  assert.equal(popup.byId('engineBadge').textContent, 'OpenAI configured');
  assert.doesNotMatch(popup.byId('engineHint').textContent, /authentication failed/);
});

test('another provider or site cleanup cannot mark the selected cloud engine as failed', async () => {
  for (const run of [
    { provider: 'gemini_api', model: 'selected-model', strategy: 'task' },
    { provider: 'openai', model: 'selected-model', strategy: 'site' }
  ]) {
    const popup = await openPopup({
      sync: { provider: 'openai', openaiModel: 'selected-model', setupChoice: 'cloud' },
      local: { openaiApiKey: 'synthetic-key', foldnex_last_run: { ...run, fallbackCode: 'auth' } }
    });
    assert.equal(popup.byId('engineBadge').textContent, 'OpenAI configured');
    assert.doesNotMatch(popup.byId('engineHint').textContent, /authentication failed/);
  }
});

test('the badge follows a failed cleanup immediately, including a private result with no saved run', async () => {
  const popup = await openPopup({
    sync: { provider: 'openai', openaiModel: 'selected-model', setupChoice: 'cloud' },
    local: { openaiApiKey: 'synthetic-key' },
    groupingResult: {
      provider: 'openai', model: 'selected-model', strategy: 'task', incognito: true,
      groupsCreated: 4, fallbackUsed: true, fallbackCode: 'auth'
    }
  });
  await popup.byId('btnGroupTabs').click();
  assert.match(popup.byId('statusMessage').textContent, /offline \(API key missing or rejected\)/);
  assert.equal(popup.byId('engineBadge').textContent, 'Last run: auth failed');
  assert.equal(Object.hasOwn(popup.local, 'foldnex_last_run'), false);
});

test('stored cleanup failure changes refresh the badge and remote Ollama copy identifies data transfer', async () => {
  const popup = await openPopup({
    sync: { provider: 'ollama', ollamaModel: 'selected-model', ollamaBaseUrl: 'https://ollama.example.com/v1' }
  });
  assert.equal(popup.byId('engineBadge').textContent, 'Ollama configured');
  assert.doesNotMatch(popup.byId('engineHint').textContent, /on this device/);
  assert.match(popup.byId('engineHint').textContent, /sends eligible tab titles \(up to 160 characters\) and host\/path hints to Ollama/);
  await chrome.storage.local.set({ foldnex_last_run: {
    provider: 'ollama', model: 'selected-model', strategy: 'task', fallbackCode: 'timeout'
  } });
  await until(() => popup.byId('engineBadge').textContent === 'Last run: timed out');
  assert.equal(popup.byId('engineBadge').textContent, 'Last run: timed out');
  assert.match(popup.byId('engineHint').textContent, /Last cleanup ran offline because the provider timed out/);
});

test('a late plan is offered in one strip and applied only on Apply', async () => {
  let offer = { windowId: 41, groups: 3, createdAt: 1 };
  let applyResult = { success: true, groupsCreated: 3 };
  const popup = await openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    activeWindowId: 41,
    reply: message => {
      if (message.type === 'GET_PLAN_OFFER') return { ok: true, offer };
      if (message.type === 'APPLY_PLAN_OFFER') return { success: true, result: applyResult };
      return undefined;
    }
  });
  const strip = popup.byId('planOffer');
  assert.equal(strip.classList.contains('hidden'), false);
  assert.match(popup.byId('planOfferDetail').textContent, /Your current grouping stays in place until you apply it/);
  assert.ok(!popup.sent.some(message => message.type === 'APPLY_PLAN_OFFER'), 'nothing is applied without Apply');

  await popup.byId('btnApplyPlan').click();
  assert.deepEqual(popup.sent.find(message => message.type === 'APPLY_PLAN_OFFER'), { type: 'APPLY_PLAN_OFFER', windowId: 41 });
  assert.equal(strip.classList.contains('hidden'), true);
  assert.equal(popup.byId('statusMessage').textContent, 'Applied the late grouping: 3 groups.');
  applyResult = { success: true, groupsCreated: 1 };
  await popup.byId('btnApplyPlan').click();
  assert.equal(popup.byId('statusMessage').textContent, 'Applied the late grouping: 1 group.');
  applyResult = { success: true, groupsCreated: 3 };

  // An offer that arrives while the popup is open; the window then changed.
  offer = null;
  applyResult = { success: false, reason: 'changed' };
  const later = await openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    activeWindowId: 41,
    reply: message => {
      if (message.type === 'GET_PLAN_OFFER') return { ok: true, offer };
      if (message.type === 'APPLY_PLAN_OFFER') return { success: true, result: applyResult };
      return undefined;
    }
  });
  assert.equal(later.byId('planOffer').classList.contains('hidden'), true);
  offer = { windowId: 41, groups: 2, createdAt: 2 };
  later.deliver({ type: 'PLAN_OFFER_READY', windowId: 99 });
  await sleep(10);
  assert.equal(later.byId('planOffer').classList.contains('hidden'), true, 'another window\'s offer is not shown');
  later.deliver({ type: 'PLAN_OFFER_READY', windowId: 41 });
  await sleep(10);
  assert.equal(later.byId('planOffer').classList.contains('hidden'), false);
  await later.byId('btnApplyPlan').click();
  assert.equal(later.byId('planOffer').classList.contains('hidden'), true);
  assert.match(later.byId('statusMessage').textContent, /window changed, so the late grouping was dropped/);
});

test('a repeat cleanup with a pending offer shows the strip, and a busy worker is an error, not undefined groups', async () => {
  const pending = await openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    activeWindowId: 42,
    groupingResult: { success: true, groupsCreated: 0, planOffer: true, source: 'plan-offer-pending', provider: 'openai' }
  });
  await pending.byId('btnGroupTabs').click();
  assert.equal(pending.byId('planOffer').classList.contains('hidden'), false);
  assert.match(pending.byId('statusMessage').textContent, /late grouping for this window is waiting/);

  const busy = await openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    reply: message => (message.type === 'TRIGGER_GROUPING' ? { success: false, error: 'Grouping already in progress' } : undefined)
  });
  await busy.byId('btnGroupTabs').click();
  assert.equal(busy.byId('statusMessage').textContent, 'Grouping already in progress');
  assert.doesNotMatch(busy.byId('statusMessage').textContent, /undefined/);
});

test('finding 9: an announced offer is shown only after the verified lookup confirms it', async () => {
  let offer = null;
  const popup = await openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    activeWindowId: 43,
    reply: message => (message.type === 'GET_PLAN_OFFER' ? { ok: true, offer } : undefined)
  });
  const lookups = () => popup.sent.filter(message => message.type === 'GET_PLAN_OFFER').length;
  const before = lookups();
  popup.deliver({ type: 'PLAN_OFFER_READY', windowId: 43 });
  await sleep(10);
  assert.equal(lookups(), before + 1, 'the announcement is re-read');
  assert.equal(popup.byId('planOffer').classList.contains('hidden'), true, 'a stale announcement shows nothing');
  offer = { windowId: 43, groups: 2, createdAt: 3 };
  popup.deliver({ type: 'PLAN_OFFER_READY', windowId: 43 });
  await sleep(10);
  assert.equal(popup.byId('planOffer').classList.contains('hidden'), false);
});

test('finding 14: a private window\'s popup reads no offer', async () => {
  const popup = await openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    activeWindowId: 44,
    incognito: true,
    reply: message => (message.type === 'GET_PLAN_OFFER' ? { ok: true, offer: { windowId: 44, groups: 2, createdAt: 1 } } : undefined)
  });
  popup.deliver({ type: 'PLAN_OFFER_READY', windowId: 44 });
  await sleep(10);
  assert.ok(!popup.sent.some(message => message.type === 'GET_PLAN_OFFER'));
  assert.equal(popup.byId('planOffer').classList.contains('hidden'), true);
});

test('minor 1: a busy refusal keeps the offer strip, and a failed late plan updates the pending status', async () => {
  const busy = await openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    activeWindowId: 45,
    reply: message => {
      if (message.type === 'GET_PLAN_OFFER') return { ok: true, offer: { windowId: 45, groups: 2, createdAt: 1 } };
      if (message.type === 'TRIGGER_GROUPING') return { success: false, error: 'Grouping already in progress' };
      return undefined;
    }
  });
  assert.equal(busy.byId('planOffer').classList.contains('hidden'), false);
  await busy.byId('btnGroupTabs').click();
  assert.equal(busy.byId('statusMessage').textContent, 'Grouping already in progress');
  assert.equal(busy.byId('planOffer').classList.contains('hidden'), false, 'the strip survives the refusal');

  const pending = await openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    activeWindowId: 46,
    groupingResult: { success: true, groupsCreated: 2, planPending: true, source: 'plan-pending', provider: 'openai', qualityCodes: [] }
  });
  await pending.byId('btnGroupTabs').click();
  assert.match(pending.byId('statusMessage').textContent, /still answering/);
  pending.deliver({ type: 'PLAN_OFFER_FAILED', windowId: 46 });
  await sleep(10);
  assert.doesNotMatch(pending.byId('statusMessage').textContent, /still answering|will be offered/);
  assert.match(pending.byId('statusMessage').textContent, /local grouping stays/);
});

test('findings 2, 5 and 6: the popup shows the plan effort, unplaced tabs and a Review Later-only answer truthfully', async () => {
  const effort = await openPopup({ sync: { provider: 'openai', openaiReasoningEffort: 'max', setupChoice: 'cloud' } });
  assert.match(effort.byId('modelReasoningSummary').textContent, /Reasoning: None/);

  const review = await openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    activeWindowId: 47,
    groupingResult: { success: true, groupsCreated: 3, planReviewOnly: true, source: 'local', provider: 'openai', qualityFlags: ['plan_review_only'], qualityCodes: [] }
  });
  await review.byId('btnGroupTabs').click();
  assert.doesNotMatch(review.byId('statusMessage').textContent, /unavailable|offline/i);
  assert.match(review.byId('statusMessage').textContent, /Review Later/);

  const full = await openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    activeWindowId: 48,
    groupingResult: { success: true, groupsCreated: 10, unplacedTabs: 2, source: 'local', provider: 'openai', qualityCodes: [] }
  });
  await full.byId('btnGroupTabs').click();
  assert.match(full.byId('statusMessage').textContent, /2 tabs left ungrouped/);
});

test('an upkeep cleanup says how many new tabs joined existing groups', async () => {
  const popup = await openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    activeWindowId: 49,
    groupingResult: { success: true, groupsCreated: 3, source: 'plan-upkeep', upkeepAttached: 2, upkeepReview: 1, provider: 'openai', qualityCodes: [] }
  });
  await popup.byId('btnGroupTabs').click();
  assert.match(popup.byId('statusMessage').textContent, /Added 2 new tabs to existing groups, 1 tab to Review Later; no request sent\./);
});

test('an upkeep line states only what happened, then that no request was sent', async () => {
  const line = async result => {
    const popup = await openPopup({
      sync: { provider: 'openai', setupChoice: 'cloud' },
      activeWindowId: 49,
      groupingResult: { success: true, groupsCreated: 0, source: 'plan-upkeep', provider: 'openai', qualityCodes: [], ...result }
    });
    await popup.byId('btnGroupTabs').click();
    return popup.byId('statusMessage').textContent;
  };
  const review = await line({ upkeepAttached: 0, upkeepReview: 1 });
  assert.match(review, /Added 1 tab to Review Later; no request sent\./);
  assert.doesNotMatch(review, /Added 0/);
  const full = await line({ upkeepAttached: 0, upkeepReview: 0, unplacedTabs: 1 });
  assert.match(full, /1 tab left ungrouped; no request sent\./);
  assert.doesNotMatch(full, /Added 0|rules and Socials/);
  assert.match(await line({ upkeepAttached: 0, upkeepReview: 0 }), /Kept the groups; no request sent\./);
});

test('second review new 6 and minor 1: READY or FAILED before the cleanup response settles from the verified offer', async () => {
  const pendingResult = { success: true, groupsCreated: 2, planPending: true, source: 'plan-pending', provider: 'openai', qualityCodes: [] };
  let ready;
  let offered = false;
  ready = await openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    activeWindowId: 49,
    reply: async message => {
      if (message.type === 'GET_PLAN_OFFER') return { ok: true, offer: offered ? { windowId: 49, groups: 2, createdAt: 1 } : null };
      if (message.type === 'TRIGGER_GROUPING') {
        offered = true;
        ready.deliver({ type: 'PLAN_OFFER_READY', windowId: 49 });
        await sleep(5);
        return { success: true, result: pendingResult };
      }
      return undefined;
    }
  });
  await ready.byId('btnGroupTabs').click();
  await sleep(10);
  assert.equal(ready.byId('planOffer').classList.contains('hidden'), false, 'the stored offer is shown');
  assert.doesNotMatch(ready.byId('statusMessage').textContent, /still answering/);

  let failed;
  failed = await openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    activeWindowId: 50,
    reply: async message => {
      if (message.type === 'GET_PLAN_OFFER') return { ok: true, offer: null };
      if (message.type === 'TRIGGER_GROUPING') {
        failed.deliver({ type: 'PLAN_OFFER_FAILED', windowId: 50 });
        return { success: true, result: { ...pendingResult, groupsCreated: 0 } };
      }
      return undefined;
    }
  });
  await failed.byId('btnGroupTabs').click();
  await sleep(10);
  assert.equal(failed.byId('planOffer').classList.contains('hidden'), true);
  assert.doesNotMatch(failed.byId('statusMessage').textContent, /still answering|will be offered/);
});

test('the popup says loopback Ollama is the first hop and a private window sends nothing', async () => {
  const ollama = await openPopup({ sync: { provider: 'ollama' } });
  assert.ok(ollama.byId('engineHint').textContent.startsWith(
    'Sends tab titles and host/path hints to the Ollama server on this device when you group. That server can itself run cloud models.'));
  for (const provider of ['groq', 'ollama']) {
    const hidden = await openPopup({ sync: { provider, groqApiKey: 'synthetic-key' }, activeWindowId: 4, incognito: true });
    assert.equal(hidden.byId('engineHint').textContent, 'Private windows always use Offline smart mode: nothing is sent from them.');
  }
});

test('the popup names only the endpoint a request would use: no legacy override, no refused Ollama address', async () => {
  const groq = await openPopup({ sync: { provider: 'groq', groqApiKey: 'synthetic-key', groqBaseUrl: 'https://legacy-override.example/openai/v1' } });
  assert.doesNotMatch(allText(groq.root), /legacy-override/);
  assert.match(groq.byId('engineHint').textContent, /hints to Groq when you group/);

  const remote = await openPopup({ sync: { provider: 'ollama', ollamaBaseUrl: 'https://ollama.example.com/v1' } });
  assert.match(remote.byId('engineHint').textContent, /to Ollama at ollama\.example\.com during By task cleanup in regular windows/);

  for (const ollamaBaseUrl of [
    'http://192.168.1.20:11434/v1',
    'http://@localhost:11434/v1',
    'https://ollama.example.com/v1?token=synthetic',
    'not a url'
  ]) {
    const refused = await openPopup({ sync: { provider: 'ollama', ollamaBaseUrl } });
    const hint = refused.byId('engineHint').textContent;
    assert.doesNotMatch(hint, /192\.168|ollama\.example|on this device when you group|Sends tab titles|sends tab titles/, ollamaBaseUrl);
    assert.match(hint, /saved Ollama address is not used/i, ollamaBaseUrl);
    assert.match(hint, /runs locally/i, ollamaBaseUrl);
    assert.equal(refused.byId('engineBadge').textContent, 'Local', ollamaBaseUrl);
  }
});

test('Anthropic without its host permission: the popup says access must be allowed in Settings, and selecting it asks Chrome', async () => {
  const asked = [];
  let granted = false;
  const permissions = {
    async contains(query) { asked.push(['contains', query]); return granted; },
    request(query) { asked.push(['request', query]); return Promise.resolve(granted); },
    onAdded: { addListener() {} },
    onRemoved: { addListener() {} }
  };
  const popup = await openPopup({
    sync: { provider: 'anthropic', setupChoice: 'cloud' },
    local: { anthropicApiKey: 'synthetic-anthropic-key' },
    permissions
  });
  assert.equal(popup.byId('engineBadge').textContent, 'Access needed');
  assert.match(popup.byId('engineHint').textContent, /Allow access to api\.anthropic\.com in Settings/);
  assert.ok(asked.some(([kind, query]) => kind === 'contains' && query.origins[0] === 'https://api.anthropic.com/*'));
  assert.ok(!allText(popup.root).includes('synthetic-anthropic-key'));

  granted = true;
  const ready = await openPopup({
    sync: { provider: 'anthropic', setupChoice: 'cloud' },
    local: { anthropicApiKey: 'synthetic-anthropic-key' },
    permissions
  });
  assert.equal(ready.byId('engineBadge').textContent, 'Anthropic · Claude configured');
  assert.match(ready.byId('engineHint').textContent, /to Anthropic · Claude when you group/);

  // A cleanup that fell back because access was not allowed says so.
  const fallback = await openPopup({
    sync: { provider: 'anthropic', setupChoice: 'cloud' },
    local: { anthropicApiKey: 'synthetic-anthropic-key' },
    activeWindowId: 5,
    permissions,
    groupingResult: { success: true, provider: 'anthropic', strategy: 'task', groupsCreated: 3, fallbackUsed: true, fallbackCode: 'permission' }
  });
  await fallback.byId('btnGroupTabs').click();
  await sleep(10);
  assert.match(fallback.byId('statusMessage').textContent, /Sorted into 3 groups offline \(access not allowed; allow it in Settings\)/);

  // A rejected request and an unreachable provider each say what happened.
  for (const [code, detail, words] of [
    ['auth', 'Provider returned HTTP 401', /offline \(API key missing or rejected, HTTP 401\)\.$/],
    ['quota', 'Provider returned HTTP 429', /offline \(AI quota exceeded, HTTP 429\)\.$/],
    ['rejected', 'Provider returned HTTP 400', /offline \(the provider rejected the request, HTTP 400\)\.$/],
    ['rejected', 'Provider returned HTTP 404', /offline \(the provider rejected the request, HTTP 404\)\.$/],
    ['network', 'Provider request could not be sent', /offline \(could not reach the provider\)\.$/],
    ['provider_error', 'Provider returned HTTP 529', /offline \(AI unavailable, HTTP 529\)\.$/],
    ['provider_error', 'Provider request failed', /offline \(AI unavailable\)\.$/]
  ]) {
    const failed = await openPopup({
      sync: { provider: 'anthropic', setupChoice: 'cloud' },
      local: { anthropicApiKey: 'synthetic-anthropic-key' },
      activeWindowId: 5,
      permissions,
      groupingResult: { success: true, provider: 'anthropic', strategy: 'task', groupsCreated: 3, fallbackUsed: true, fallbackCode: code, fallbackReason: detail }
    });
    await failed.byId('btnGroupTabs').click();
    await sleep(10);
    assert.match(failed.byId('statusMessage').textContent, words, `${code}: ${detail}`);
  }

  const select = await openPopup({ sync: { provider: 'offline', setupChoice: 'offline' }, permissions });
  asked.length = 0;
  const providerSelect = select.byId('providerSelect');
  providerSelect.value = 'anthropic';
  await Promise.all((providerSelect.listeners.change || []).map(listener => listener({ target: providerSelect })));
  assert.equal(asked[0][0], 'request', 'the request comes first, on the gesture');
  assert.equal(select.sync.provider, 'anthropic');
});

test('Cloud setup with a saved Anthropic key asks Chrome first, on the click itself; the footer shows the manifest version', async () => {
  const asked = [];
  const permissions = {
    async contains() { return true; },
    request(query) { asked.push(query); return Promise.resolve(true); },
    onAdded: { addListener() {} },
    onRemoved: { addListener() {} }
  };
  const popup = await openPopup({ sync: { provider: 'anthropic' }, local: { anthropicApiKey: 'synthetic-anthropic-key' }, permissions });
  asked.length = 0;
  // Start the click and look before anything is awaited: the request must already be made.
  const pending = popup.choice('cloud').click();
  assert.equal(asked.length, 1, 'permissions.request runs synchronously inside the click');
  assert.equal(asked[0].origins[0], 'https://api.anthropic.com/*');
  await pending;
  await sleep(10);
  assert.equal(popup.sync.provider, 'anthropic');
  assert.equal(popup.sync.setupChoice, 'cloud');
  assert.equal(asked.length, 1, 'asked once');
  const { version } = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(popup.byId('appVersion').textContent, `Foldnex ${version}`, 'the static text matches the manifest');
  const optionsHtml = await readFile(new URL('../options/options.html', import.meta.url), 'utf8');
  assert.ok(optionsHtml.includes(`>Foldnex ${version}<`), 'Settings shows the manifest version');
});

test('L1: the setup card takes clicks only after the settings snapshot, and a stale snapshot never asks Chrome after the gesture is gone', async () => {
  const asked = [];
  const permissions = {
    async contains() { return false; },
    request(query) { asked.push(query); return Promise.resolve(true); },
    onAdded: { addListener() {} },
    onRemoved: { addListener() {} }
  };
  const popup = await openPopup({ sync: { provider: 'offline' }, permissions });
  assert.equal(popup.byId('setupCard').classList.contains('hidden'), false);
  for (const name of ['cloud', 'offline']) assert.equal(popup.choice(name).disabled, false, `${name} is active once the snapshot is in`);

  // A key and engine saved elsewhere after the snapshot: the click cannot ask Chrome from a live gesture.
  popup.sync.provider = 'anthropic';
  popup.local.anthropicApiKey = 'synthetic-anthropic-key';
  asked.length = 0;
  await popup.choice('cloud').click();
  await sleep(10);
  assert.equal(asked.length, 0, 'no permissions.request after an await');
  assert.equal(popup.sync.provider, 'anthropic');
  assert.equal(popup.sync.setupChoice, 'cloud');
  assert.ok(popup.opened.some(url => /options\.html#engine/.test(url)), 'Settings opens so the next click can ask');
  assert.match(popup.byId('statusMessage').textContent, /Allow its access in Settings/);
});

test('N3: a stale snapshot that newly resolves to Anthropic does not send the user to Settings when Chrome already granted access', async () => {
  const asked = [];
  const permissions = {
    async contains() { return true; },
    request(query) { asked.push(query); return Promise.resolve(true); },
    onAdded: { addListener() {} },
    onRemoved: { addListener() {} }
  };
  const popup = await openPopup({ sync: { provider: 'offline' }, permissions });
  popup.sync.provider = 'anthropic';
  popup.local.anthropicApiKey = 'synthetic-anthropic-key';
  asked.length = 0;
  await popup.choice('cloud').click();
  await sleep(10);
  assert.equal(asked.length, 0, 'no permissions.request after an await');
  assert.equal(popup.sync.provider, 'anthropic');
  assert.equal(popup.sync.setupChoice, 'cloud');
  assert.equal(popup.opened.some(url => /options\.html#engine/.test(url)), false, 'Settings stays closed');
  assert.match(popup.byId('statusMessage').textContent, /Anthropic · Claude selected with your saved key\.?$/);
  assert.doesNotMatch(popup.byId('statusMessage').textContent, /Allow its access/);
});

test('a refusal or a cut-off answer in the last run gets its own plain explanation', async () => {
  for (const [code, pattern] of [['refusal', /declined this window/], ['max_tokens', /cut off/], ['rejected', /rejected the request\. Settings > Behaviour > Last cleanup shows the HTTP status/], ['network', /could not be reached/]]) {
    const popup = await openPopup({
      sync: { provider: 'anthropic', setupChoice: 'cloud' },
      local: {
        anthropicApiKey: 'synthetic-anthropic-key',
        foldnex_last_run: { provider: 'anthropic', strategy: 'task', model: 'claude-opus-5-5', fallbackCode: code }
      },
      permissions: { async contains() { return true; }, onAdded: { addListener() {} }, onRemoved: { addListener() {} } }
    });
    assert.match(popup.byId('engineHint').textContent, pattern, code);
    assert.doesNotMatch(popup.byId('engineHint').textContent, /Check the connection in Settings/, code);
  }
});

test('cleanup and ungroup target the popup window, and missing windows fail closed', async () => {
  const popup = await openPopup({ activeWindowId: 41, groupingResult: { groupsCreated: 0 } });
  await popup.byId('btnGroupTabs').click();
  await popup.byId('btnUngroup').click();
  assert.equal(popup.sent.find(item => item.type === 'TRIGGER_GROUPING')?.windowId, 41);
  assert.equal(popup.sent.find(item => item.type === 'UNGROUP_ALL')?.windowId, 41);
  const missing = await openPopup({ activeWindowId: null });
  await missing.byId('btnGroupTabs').click();
  await missing.byId('btnUngroup').click();
  assert.equal(missing.sent.some(item => item.type === 'TRIGGER_GROUPING' || item.type === 'UNGROUP_ALL'), false);
  assert.equal(missing.byId('statusMessage').textContent, 'No target window');
});

test('one created group uses singular in each cleanup outcome', async () => {
  for (const result of [
    { groupsCreated: 1 },
    { groupsCreated: 1, fallbackUsed: true, fallbackCode: 'timeout' },
    { groupsCreated: 1, planReviewOnly: true }
  ]) {
    const popup = await openPopup({ activeWindowId: 41, groupingResult: result });
    await popup.byId('btnGroupTabs').click();
    assert.match(popup.byId('statusMessage').textContent, /Sorted into 1 group(?:[ .;(])/);
  }
});

test('Manage rules opens the Rules section', async () => {
  const popup = await openPopup({ activeWindowId: 41 });
  await popup.byId('linkManageRules').click();
  assert.ok(popup.opened.some(url => url.endsWith('options/options.html#rules')));
});

test('the popup groups legacy providers separately while retaining saved choices', async () => {
  const popup = await openPopup({ sync: { provider: 'groq', setupChoice: 'cloud' }, local: { groqApiKey: 'synthetic-key' } });
  const select = popup.byId('providerSelect');
  const groups = select.children.filter(node => node.tagName === 'OPTGROUP');
  assert.deepEqual(groups.map(group => group.label), ['Advanced', 'Legacy']);
  assert.deepEqual(groups[1].children.map(option => option.value), ['gemini_api', 'xai', 'groq', 'openrouter', 'deepseek', 'cerebras']);
  assert.equal(select.value, 'groq');
  assert.equal(popup.local.groqApiKey, 'synthetic-key');
});

test('fresh OpenAI dropdown opens its setup without changing the active engine', async () => {
  const popup = await openPopup({ sync: { provider: 'offline' } });
  const select = popup.byId('providerSelect');
  select.value = 'openai';
  await Promise.all(select.listeners.change.map(listener => listener({ target: select })));
  assert.equal(popup.sync.provider, 'offline');
  assert.equal(select.value, 'offline');
  assert.ok(popup.opened.some(url => url.endsWith('options/options.html#openai')));
});

test('saved or explicitly cleared OpenAI configurations select immediately', async () => {
  for (const local of [{ openaiApiKey: '' }, { openaiOAuthToken: '' }, { openaiApiKey: 'synthetic-key' }]) {
    const popup = await openPopup({ sync: { provider: 'offline' }, local });
    const select = popup.byId('providerSelect');
    select.value = 'openai';
    await Promise.all(select.listeners.change.map(listener => listener({ target: select })));
    assert.equal(popup.sync.provider, 'openai');
  }
});

test('the facts line counts only duplicates a cleanup would close, and a private window says so', async () => {
  const page = (id, url, extra = {}) => ({ id, index: id, windowId: 1, url, ...extra });
  const windowTabs = [
    page(1, 'https://example.com/a', { active: true }),
    page(2, 'https://example.com/a#section'),
    page(3, 'https://example.com/a', { pinned: true }),
    page(4, 'https://example.com/b'),
    page(5, 'https://example.com/b', { audible: true }),
    page(6, 'https://example.com/c')
  ];
  const popup = await openPopup({ sync: { provider: 'openai', setupChoice: 'cloud' }, local: { openaiApiKey: 'synthetic-key' }, windowTabs, incognito: true });
  // As the cleanup decides: the pinned and the playing copies are kept, an active copy is never closed,
  // and #section is another page. Only tab 4 would close.
  assert.equal(popup.byId('statDuplicates').textContent, '1 duplicate');
  assert.equal(popup.byId('windowKicker').textContent, 'Private window');
  assert.equal(popup.byId('engineBadge').textContent, 'Local');
  assert.equal(popup.byId('engineNote').classList.contains('hidden'), false);
  assert.equal(popup.byId('engineNote').classList.contains('wash-ok'), true);
  assert.equal(popup.byId('engineSummary').textContent, 'Offline smart mode');

  const regular = await openPopup({ windowTabs: windowTabs.slice(3, 4) });
  assert.equal(regular.byId('statDuplicates').textContent, 'Nothing to group');
  assert.equal(regular.byId('windowKicker').textContent, 'This window');
});

test('the big count is labelled as groupable tabs and leaves out pinned and browser pages', async () => {
  const page = (id, url, extra = {}) => ({ id, index: id, windowId: 1, url, ...extra });
  const windowTabs = [
    page(1, 'https://example.com/a', { active: true }),
    page(2, 'https://example.com/b'),
    page(3, 'https://example.com/c', { pinned: true }),
    page(4, 'chrome://settings/')
  ];
  const many = await openPopup({ windowTabs });
  assert.deepEqual(many.byId('tabCountLabel').children.map(child => child.textContent), ['2', ' groupable tabs']);
  const one = await openPopup({ windowTabs: windowTabs.slice(0, 1) });
  assert.deepEqual(one.byId('tabCountLabel').children.map(child => child.textContent), ['1', ' groupable tab']);
});

test('opening the popup and a cleanup list the window\'s groups in tab order with Chrome colours, and Ungroup clears the list', async () => {
  const windowTabs = [
    { id: 1, index: 0, windowId: 1, url: 'https://a.example/', groupId: 9 },
    { id: 2, index: 1, windowId: 1, url: 'https://b.example/', groupId: 4 },
    { id: 3, index: 2, windowId: 1, url: 'https://c.example/', groupId: 4 },
    { id: 4, index: 3, windowId: 1, url: 'https://d.example/', groupId: -1 }
  ];
  const groups = [
    { id: 4, windowId: 1, title: 'Research', color: 'blue' },
    { id: 9, windowId: 1, title: 'Docs and specs', color: 'purple' },
    { id: 12, windowId: 2, title: 'Other window', color: 'red' }
  ];
  const popup = await openPopup({
    windowTabs,
    groups,
    groupingResult: { source: 'offline', groupsCreated: 2, windowId: 1 },
    reply: message => (message.type === 'UNGROUP_ALL' ? { success: true, result: { ungroupedCount: 3 } } : undefined)
  });
  // Before anything is clicked: how many groups Ungroup would remove, and which.
  assert.equal(popup.byId('groupRegister').classList.contains('hidden'), false);
  assert.equal(popup.byId('groupSummary').textContent, '2 groups now · 3 tabs');
  assert.equal(popup.byId('groupCreated').classList.contains('hidden'), true, 'nothing was just created');
  assert.deepEqual(popup.byId('groupList').children.map(row => row.children[1].textContent), ['Docs and specs', 'Research']);
  assert.ok(!popup.sent.some(message => message.type === 'TRIGGER_GROUPING' || message.type === 'UNGROUP_ALL'));

  await popup.byId('btnGroupTabs').click();
  await sleep(10);
  const rows = popup.byId('groupList').children;
  assert.deepEqual(rows.map(row => row.children[1].textContent), ['Docs and specs', 'Research']);
  assert.deepEqual(rows.map(row => row.children[0].className), ['gmark g-purple', 'gmark g-blue']);
  assert.deepEqual(rows.map(row => `${row.children[2].textContent} ${row.children[2].children[0].textContent}`), ['1 tab', '2 tabs']);
  assert.equal(popup.byId('groupRegister').classList.contains('hidden'), false);
  assert.equal(popup.byId('statusWord').textContent, 'Done');

  await popup.byId('btnUngroup').click();
  assert.equal(popup.byId('groupRegister').classList.contains('hidden'), true);
});

test('a window without groups shows no list, and the list survives a failed cleanup and an earlier ungroup', async () => {
  const windowTabs = [
    { id: 1, index: 0, windowId: 1, url: 'https://a.example/', groupId: 4 },
    { id: 2, index: 1, windowId: 1, url: 'https://b.example/', groupId: 4 }
  ];
  const groups = [{ id: 4, windowId: 1, title: 'Research', color: 'blue' }];
  const none = await openPopup({ windowTabs: windowTabs.map(tab => ({ ...tab, groupId: -1 })), groups: [] });
  assert.equal(none.byId('groupRegister').classList.contains('hidden'), true);

  const failed = await openPopup({
    windowTabs,
    groups,
    reply: message => (message.type === 'TRIGGER_GROUPING' ? { success: false, error: 'Synthetic failure' } : undefined)
  });
  await failed.byId('btnGroupTabs').click();
  await sleep(10);
  assert.equal(failed.byId('statusMessage').textContent, 'Synthetic failure');
  assert.equal(failed.byId('groupRegister').classList.contains('hidden'), false);

  // Groups made after an ungroup are listed even while that ungroup is the recent outcome.
  const regrouped = await openPopup({
    windowTabs,
    groups,
    reply: withState({ recent: { operationId: 'op-ungroup', kind: 'ungroup', incognito: false, outcome: 'complete', startedAt: 1, finishedAt: 2, dispatched: false, summary: { ungroupedCount: 5 } } })
  });
  assert.equal(regrouped.byId('groupRegister').classList.contains('hidden'), false);
  assert.equal(regrouped.byId('groupSummary').textContent, '1 group now · 2 tabs');
});

test('Run from toolbar says one click closes duplicates and groups at once, and the setup card names what it waits for', async () => {
  const popup = await openPopup();
  assert.equal(popup.byId('toggleOneClickMode').getAttribute('aria-describedby'), 'oneClickDesc');
  assert.equal(popup.byId('oneClickDesc').textContent,
    'One click on the icon cleans up this window at once: it closes duplicates and groups the rest.');
  const intro = popup.byId('setupCard').querySelector('.setup-intro').textContent;
  assert.match(intro, /Run from toolbar starts once you choose one here; until then the icon opens this popup/);
});

test('an engine problem shows as one washed note with its fix; a ready engine shows none until the row opens', async () => {
  const missing = await openPopup({ sync: { provider: 'openai', setupChoice: 'cloud' } });
  assert.equal(missing.byId('engineBadge').textContent, 'Key missing');
  assert.equal(missing.byId('engineNote').classList.contains('hidden'), false);
  assert.equal(missing.byId('engineNote').classList.contains('wash-bad'), true);
  assert.match(missing.byId('engineNoteAction').textContent, /Add your OpenAI key in Settings, or choose Offline smart mode/);

  const ready = await openPopup({ sync: { provider: 'openai', setupChoice: 'cloud' }, local: { openaiApiKey: 'synthetic-key' } });
  assert.equal(ready.byId('engineNote').classList.contains('hidden'), true);
  assert.equal(ready.byId('enginePanel').classList.contains('hidden'), true);
  await ready.byId('btnEngineRow').click();
  assert.equal(ready.byId('btnEngineRow').getAttribute('aria-expanded'), 'true');
  assert.equal(ready.byId('enginePanel').classList.contains('hidden'), false);
  assert.equal(ready.byId('engineNote').classList.contains('hidden'), false, 'what is sent shows with the open row');
  await ready.byId('btnEngineSettings').click();
  await sleep(10);
  assert.ok(ready.opened.some(url => url.endsWith('options/options.html#engine')));
});

test('a partial cleanup says how many groups exist and what to do; a failed status read changes nothing', async () => {
  const partial = await openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    activeWindowId: 61,
    groupingResult: { success: true, outcome: 'partial', groupsCreated: 2, groupsAttempted: 5, duplicateTabsClosed: 1, source: 'local', provider: 'openai', qualityCodes: [] }
  });
  await partial.byId('btnGroupTabs').click();
  const text = partial.byId('statusMessage').textContent;
  assert.match(text, /2 of 5 groups placed/);
  assert.match(text, /Removed 1 duplicate tab/);
  assert.match(text, /Try again/);
  assert.doesNotMatch(text, /Sorted into 2 groups/);

  const failed = await openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    activeWindowId: 62,
    groupingResult: { success: true, outcome: 'failed', groupsCreated: 0, groupsAttempted: 3, duplicateTabsClosed: 2, source: 'local', provider: 'openai', qualityCodes: [] }
  });
  await failed.byId('btnGroupTabs').click();
  assert.match(failed.byId('statusMessage').textContent, /Chrome refused the grouping/);
  assert.match(failed.byId('statusMessage').textContent, /Removed 2 duplicate tabs/);
});

test('first-run card offers offline cleanup now and names the provider a Cloud click would reuse', async () => {
  const fresh = await openPopup({ sync: {} });
  assert.match(fresh.byId('setupTitle').textContent, /Optional/);
  assert.match(fresh.byId('setupCard').descendants().find(e => e.className?.includes?.('setup-intro'))?.textContent ?? 'Offline cleanup works now', /Offline cleanup works now/);
  assert.equal(fresh.byId('setupCloudCopy').textContent, 'Use your own API key to connect to a cloud provider.');
  const keyed = await openPopup({ sync: { provider: 'offline' }, local: { groqApiKey: 'synthetic-key' } });
  assert.match(keyed.byId('setupCloudCopy').textContent, /saved Groq key/);
  assert.doesNotMatch(allText(keyed.root), /synthetic-key/);
});

// Issue 2: the decision block beside the action.
const decisionText = popup => `${popup.byId('decisionWindow').textContent} ${popup.byId('decisionDestination').textContent}`;
const syntheticTab = (id, url, extra = {}) => ({ id, index: id, windowId: 1, url, ...extra });

test('a delayed scan waits, then offers Retry; a failed scan says so and Retry recovers', async () => {
  const realSetTimeout = globalThis.setTimeout;
  // Let the slow-read timer fire at once; leave every other timer alone.
  globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, ms >= 4000 && ms < 5000 ? 5 : ms, ...args);
  try {
    const scan = { mode: 'hang' };
    const windowTabs = [syntheticTab(1, 'https://example.test/a', { active: true }), syntheticTab(2, 'https://example.test/b')];
    const waiting = await openPopup({ windowTabs, scan });
    assert.equal(waiting.byId('btnGroupTabs').disabled, true);
    assert.match(waiting.byId('decisionWindow').textContent, /Still reading this window/);
    assert.equal(waiting.byId('decisionDestination').classList.contains('hidden'), true);
    assert.equal(waiting.byId('btnRetryScan').classList.contains('hidden'), false);
    scan.mode = 'ok';
    await waiting.byId('btnRetryScan').click();
    await until(() => waiting.byId('btnGroupTabs').disabled === false);
    assert.equal(waiting.byId('btnGroupTabs').disabled, false);
    assert.match(waiting.byId('decisionWindow').textContent, /will group 2 tabs/);

    const failScan = { mode: 'fail' };
    const failed = await openPopup({ windowTabs, scan: failScan });
    assert.equal(failed.byId('btnGroupTabs').disabled, true);
    assert.match(failed.byId('decisionWindow').textContent, /Could not read this window/);
    assert.doesNotMatch(allText(failed.root), /Tabs ready/);
    assert.equal(failed.byId('btnRetryScan').classList.contains('hidden'), false);
    failScan.mode = 'ok';
    await failed.byId('btnRetryScan').click();
    await until(() => failed.byId('btnGroupTabs').disabled === false);
    assert.equal(failed.byId('btnGroupTabs').disabled, false);
    assert.equal(failed.byId('btnRetryScan').classList.contains('hidden'), true);
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
});

test('estimates cover protected copies, duplicate-only cleanup, too few tabs and anchors', async () => {
  const line = async windowTabs => (await openPopup({ windowTabs })).byId('decisionWindow').textContent;
  // Protected copies stay; an address with another fragment is another page.
  const protectedWindow = [
    syntheticTab(1, 'https://example.test/a', { active: true }),
    syntheticTab(2, 'https://example.test/a#section'),
    syntheticTab(3, 'https://example.test/a', { pinned: true }),
    syntheticTab(4, 'https://example.test/b'),
    syntheticTab(5, 'https://example.test/b', { audible: true }),
    syntheticTab(6, 'https://example.test/app#/inbox'),
    syntheticTab(7, 'https://example.test/app#/sent'),
    syntheticTab(8, 'https://example.test/c')
  ];
  const text = await line(protectedWindow);
  assert.match(text, /will close 1 duplicate tab, then group 6\./);
  assert.match(text, /1 extra protected copy stays open \(pinned, playing or active\)/);
  // Duplicate-only: closing leaves one groupable tab.
  assert.match(await line([syntheticTab(1, 'https://example.test/a', { active: true }), syntheticTab(2, 'https://example.test/a')]),
    /will close 1 duplicate tab, leaving 1 groupable tab, so nothing is grouped/);
  // Duplicates that leave none (pinned original), and zero or one tab.
  assert.match(await line([syntheticTab(1, 'https://example.test/a', { pinned: true }), syntheticTab(2, 'https://example.test/a')]),
    /will close 1 duplicate tab, leaving no groupable tab/);
  assert.match(await line([]), /nothing to close or group/);
  assert.match(await line([syntheticTab(1, 'https://example.test/a')]), /1 groupable tab is too few to group/);
  assert.match(await line([syntheticTab(1, 'https://example.test/a'), syntheticTab(2, 'https://example.test/b')]), /no duplicates to close; will group 2 tabs/);
  assert.match(await line([syntheticTab(1, 'chrome://settings/'), syntheticTab(2, 'chrome://settings/')]), /nothing to close or group/);
  const popup = await openPopup({ windowTabs: protectedWindow });
  assert.match(popup.byId('actionNote').textContent, /same address and title close/);
});

test('the decision line says how many existing groups a cleanup would replace', async () => {
  const line = async (windowTabs, options = {}) => (await openPopup({ windowTabs, ...options })).byId('decisionWindow').textContent;
  const cloud = { sync: { provider: 'openai', setupChoice: 'cloud' }, local: { openaiApiKey: 'synthetic-key' } };
  const windowTabs = [
    syntheticTab(1, 'https://example.test/a', { active: true, groupId: 7 }),
    syntheticTab(2, 'https://example.test/b', { groupId: 7 }),
    syntheticTab(3, 'https://example.test/c', { groupId: 8 }),
    syntheticTab(4, 'https://example.test/d', { groupId: -1 }),
    // Left where they are: a browser page's group, and a group holding only a copy that closes.
    syntheticTab(5, 'chrome://settings/', { groupId: 9 }),
    syntheticTab(6, 'https://example.test/a', { groupId: 10 })
  ];
  assert.match(await line(windowTabs), /then sort the other 4 tabs again \(1 not in a group\) and may rename or replace 2 groups, including any you made\./);
  assert.match(await line(windowTabs.slice(0, 2)), /already grouped, 2 tabs in 1 group\. A cleanup sorts them again and may rename or replace 1 group, even if you made it\./);

  // A plan engine may keep the groups instead; By site category and a private window never do.
  assert.match(await line(windowTabs, cloud), /then may sort the other 4 tabs again.* and rename or replace 2 groups/);
  assert.match(await line(windowTabs, { ...cloud, sync: { ...cloud.sync, groupingStrategy: 'site' } }), /then sort the other 4 tabs again.* and may rename or replace 2 groups/);
  assert.match(await line(windowTabs, { ...cloud, incognito: true }), /^Private window.*then sort the other 4 tabs again.* and may rename or replace 2 groups/);

  // Nothing is said when no group exists or nothing would be grouped.
  assert.doesNotMatch(await line([syntheticTab(1, 'https://example.test/a'), syntheticTab(2, 'https://example.test/b', { groupId: -1 })]), /replace/);
  assert.doesNotMatch(await line([syntheticTab(1, 'https://example.test/a', { groupId: 7 })]), /replace/);
});

test('confirmed closures are reported apart from the estimate', async () => {
  const windowTabs = [
    syntheticTab(1, 'https://example.test/a', { active: true }), syntheticTab(2, 'https://example.test/a'),
    syntheticTab(3, 'https://example.test/b'), syntheticTab(4, 'https://example.test/b'), syntheticTab(5, 'https://example.test/c')
  ];
  const popup = await openPopup({ windowTabs, groupingResult: { success: true, groupsCreated: 1, duplicateTabsClosed: 1, source: 'local', provider: 'offline', qualityCodes: [] } });
  assert.match(popup.byId('decisionWindow').textContent, /will close 2 duplicate tabs/);
  await popup.byId('btnGroupTabs').click();
  const message = popup.byId('statusMessage').textContent;
  assert.match(message, /Removed 1 duplicate tab \(2 expected/);
  const exact = await openPopup({ windowTabs, groupingResult: { success: true, groupsCreated: 1, duplicateTabsClosed: 2, source: 'local', provider: 'offline', qualityCodes: [] } });
  await exact.byId('btnGroupTabs').click();
  assert.doesNotMatch(exact.byId('statusMessage').textContent, /expected/);
});

test('local modes say grouping stays local; cloud names the recipient, what is sent and charges', async () => {
  const windowTabs = [syntheticTab(1, 'https://example.test/a', { active: true }), syntheticTab(2, 'https://example.test/b')];
  const offline = await openPopup({ windowTabs });
  assert.match(offline.byId('decisionDestination').textContent, /stays on this device.*sends nothing/);
  const site = await openPopup({ windowTabs, sync: { provider: 'openai', groupingStrategy: 'site', setupChoice: 'cloud' }, local: { openaiApiKey: 'synthetic-key' } });
  assert.match(site.byId('decisionDestination').textContent, /stays on this device.*By site category/);
  const priv = await openPopup({ windowTabs, incognito: true, sync: { provider: 'openai', setupChoice: 'cloud' }, local: { openaiApiKey: 'synthetic-key' } });
  assert.match(priv.byId('decisionDestination').textContent, /stays on this device.*private windows/);
  assert.match(priv.byId('decisionWindow').textContent, /^Private window/);

  const cloud = await openPopup({ windowTabs, sync: { provider: 'openai', setupChoice: 'cloud' }, local: { openaiApiKey: 'synthetic-key' } });
  const cloudText = cloud.byId('decisionDestination').textContent;
  assert.match(cloudText, /May send eligible page titles and short site\/path hints to OpenAI/);
  assert.match(cloudText, /may charge/);
  // The engine panel stays closed; the facts and the Ungroup warning are still visible.
  assert.equal(cloud.byId('btnEngineRow').getAttribute('aria-expanded'), 'false');
  assert.equal(cloud.byId('decisionDestination').classList.contains('hidden'), false);
  assert.match(cloud.byId('actionNote').textContent, /Ungrouping does not reopen closed tabs/);
  assert.equal(cloud.byId('actionNote').classList.contains('hidden'), false);

  const keyless = await openPopup({ windowTabs, sync: { provider: 'openai', setupChoice: 'cloud' } });
  assert.match(keyless.byId('decisionDestination').textContent, /stays on this device for now.*key missing.*nothing is sent/);

  const loopback = await openPopup({ windowTabs, sync: { provider: 'ollama', setupChoice: 'offline' } });
  assert.match(loopback.byId('decisionDestination').textContent, /Ollama server on this device.*cloud models/);
  const remote = await openPopup({ windowTabs, sync: { provider: 'ollama', ollamaBaseUrl: 'https://ollama.example.test/v1', setupChoice: 'cloud' } });
  assert.match(remote.byId('decisionDestination').textContent, /remote Ollama server at ollama\.example\.test/);
  const refused = await openPopup({ windowTabs, sync: { provider: 'ollama', ollamaBaseUrl: 'http://ollama.example.test/v1', setupChoice: 'cloud' } });
  assert.match(refused.byId('decisionDestination').textContent, /Ollama address is refused.*nothing is sent/);
});

test('a settings change withdraws the old destination and the action until the new engine is read', async () => {
  const windowTabs = [syntheticTab(1, 'https://example.test/a', { active: true }), syntheticTab(2, 'https://example.test/b')];
  const popup = await openPopup({ windowTabs, sync: { provider: 'openai', setupChoice: 'cloud' }, local: { openaiApiKey: 'synthetic-key' } });
  assert.match(popup.byId('decisionDestination').textContent, /OpenAI/);
  assert.equal(popup.byId('btnGroupTabs').disabled, false);
  // Another page changes the engine in storage; the re-read is held open.
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const realGet = chrome.storage.local.get.bind(chrome.storage.local);
  chrome.storage.local.get = async keys => { await gate; return realGet(keys); };
  await chrome.storage.sync.set({ provider: 'offline' });
  await sleep(5);
  assert.equal(popup.byId('btnGroupTabs').disabled, true, 'disabled while the engine is re-read');
  assert.equal(popup.byId('decisionDestination').classList.contains('hidden'), true, 'no old destination beside the action');
  release();
  await sleep(30);
  chrome.storage.local.get = realGet;
  assert.equal(popup.byId('btnGroupTabs').disabled, false);
  assert.match(popup.byId('decisionDestination').textContent, /Offline smart mode sends nothing/);

  // The popup's own strategy switch withdraws them at once, before storage answers.
  const siteInput = popup.root.querySelectorAll('input').find(input => input.value === 'site');
  siteInput.checked = true;
  const pending = Promise.all(siteInput.listeners.change.map(listener => listener({ target: siteInput })));
  assert.equal(popup.byId('btnGroupTabs').disabled, true);
  await pending;
  await sleep(30);
  assert.match(popup.byId('decisionDestination').textContent, /By site category/);
});

const RUN = { timestamp: Date.now() - 5 * 60000, groupsCreated: 3, source: 'cloud-plan', provider: 'openai', model: 'synthetic-model', strategy: 'task' };
const runReads = popup => popup.reads.filter(read => read.areaName === 'local' && [].concat(read.keys ?? []).includes('foldnex_last_run'));

test('an ordinary popup labels the shared run as the last cleanup on this device', async () => {
  const first = await openPopup({ local: { foldnex_last_run: RUN }, activeWindowId: 1 });
  const second = await openPopup({ local: { foldnex_last_run: RUN }, activeWindowId: 2 });
  for (const popup of [first, second]) {
    assert.match(popup.byId('statLastGrouped').textContent, /^Last cleanup on this device: 5 min ago$/);
    assert.match(popup.byId('statLastGrouped').title, /any window/);
  }
});

test('a private popup never requests or shows the previous ordinary run, tooltip included', async () => {
  const popup = await openPopup({ incognito: true, local: { foldnex_last_run: RUN, foldnex_run_history_cleared_at: 1 }, sync: { provider: 'openai' } });
  assert.equal(runReads(popup).length, 0, JSON.stringify(popup.reads));
  assert.equal(popup.reads.some(read => [].concat(read.keys ?? []).includes('foldnex_run_history_cleared_at')), false);
  assert.equal(popup.byId('statLastGrouped').textContent, 'Private cleanups are not recorded');
  assert.equal(popup.byId('statLastGrouped').title, '');
  assert.doesNotMatch(allText(popup.root), /synthetic-model|cloud-plan/);
  // A storage change in the shared run does not make the private popup read it.
  popup.local.foldnex_last_run = { ...RUN, timestamp: Date.now() };
  await chrome.storage.local.set({ foldnex_last_run: popup.local.foldnex_last_run });
  await sleep(30);
  assert.equal(runReads(popup).length, 0);
});

test('the popup tells no history, a cleared history and an unreadable one apart', async () => {
  const none = await openPopup();
  assert.equal(none.byId('statLastGrouped').textContent, 'No cleanup recorded on this device');
  const cleared = await openPopup({ local: { foldnex_run_history_cleared_at: 1 } });
  assert.equal(cleared.byId('statLastGrouped').textContent, 'Cleanup history cleared');
  const unreadable = await openPopup({ local: { foldnex_last_run: RUN }, failRuns: true });
  assert.equal(unreadable.byId('statLastGrouped').textContent, 'Cleanup history unavailable');
});

/* ------------------------------------------------------------------------ */
/* Operation state: reopening during or after work                          */
/* ------------------------------------------------------------------------ */

const idleState = { active: null, other: null, recent: null, lateReply: false };
const activeOp = (extra = {}) => ({
  operationId: 'op-test-1', kind: 'cleanup', windowId: 1, incognito: false, phase: 'duplicates',
  startedAt: 1, updatedAt: 2, dispatched: false, ...extra
});
const withState = (state, rest) => message => {
  if (message.type === 'getOperationState') return { ok: true, state: { windowId: 1, ...idleState, ...state } };
  return rest?.(message);
};
const actionStates = popup => ['btnGroupTabs', 'btnUngroup', 'btnApplyPlan'].map(id => popup.byId(id).disabled);
const sentTypes = popup => popup.sent.map(message => message.type);

test('reopening during each phase shows that phase, offers no action and starts no second cleanup', async () => {
  const cases = [
    [{ phase: 'duplicates' }, /removing duplicate tabs/],
    [{ phase: 'planning' }, /planning groups on this device/],
    [{ phase: 'placing' }, /placing groups/],
    [{ phase: 'placing', reuse: 'exact-cache' }, /reusing the earlier grouping.*nothing is sent/],
    [{ kind: 'apply', phase: 'applying' }, /the late grouping/],
    [{ kind: 'ungroup', phase: 'ungrouping' }, /this window/]
  ];
  for (const [extra, pattern] of cases) {
    const popup = await openPopup({ sync: { provider: 'openai', setupChoice: 'cloud' }, reply: withState({ active: activeOp(extra) }) });
    assert.equal(popup.byId('statusBox').classList.contains('hidden'), false);
    assert.equal(popup.byId('statusBox').classList.contains('loading'), true);
    assert.match(popup.byId('statusMessage').textContent, pattern);
    assert.doesNotMatch(popup.byId('statusMessage').textContent, /OpenAI/, 'no provider is contacted in this phase');
    assert.deepEqual(actionStates(popup), [true, true, true]);
    await popup.byId('btnGroupTabs').click();
    await popup.byId('btnUngroup').click();
    await popup.byId('btnApplyPlan').click();
    assert.ok(!sentTypes(popup).some(type => ['TRIGGER_GROUPING', 'UNGROUP_ALL', 'APPLY_PLAN_OFFER'].includes(type)));
  }
});

test('only a dispatched request names the provider as being contacted', async () => {
  const popup = await openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    reply: withState({ active: activeOp({ phase: 'requesting', dispatched: true, provider: 'openai' }) })
  });
  assert.match(popup.byId('statusMessage').textContent, /waiting for OpenAI to answer/);

  // A click's own opening status claims no provider either, even with a cloud engine saved.
  const fresh = await openPopup({ sync: { provider: 'openai', setupChoice: 'cloud' }, reply: withState({}, message => (message.type === 'TRIGGER_GROUPING' ? new Promise(() => {}) : undefined)) });
  fresh.byId('btnGroupTabs').click();
  await sleep(10);
  assert.doesNotMatch(fresh.byId('statusMessage').textContent, /OpenAI|asking/);
});

test('work in another window is called busy and blocks every action until it ends', async () => {
  let state = { other: { kind: 'cleanup', phase: 'requesting', startedAt: 1 } };
  const popup = await openPopup({ reply: message => (message.type === 'getOperationState' ? { ok: true, state: { windowId: 1, ...idleState, ...state } } : undefined) });
  assert.match(popup.byId('statusMessage').textContent, /Another window/);
  assert.equal(popup.byId('statusBox').classList.contains('loading'), false);
  assert.deepEqual(actionStates(popup), [true, true, true]);
  await popup.byId('btnGroupTabs').click();
  assert.ok(!sentTypes(popup).includes('TRIGGER_GROUPING'));

  state = {};
  popup.deliver({ type: 'OPERATION_STATE_CHANGED' });
  await sleep(30);
  assert.equal(popup.byId('statusBox').classList.contains('hidden'), true, 'the notice goes');
  assert.equal(popup.byId('btnUngroup').disabled, false);
});

test('busy refusals, setup changes, late-plan events and stale timers neither replace progress nor re-enable actions', async () => {
  let state = { active: activeOp({ phase: 'planning' }) };
  const popup = await openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    activeWindowId: 1,
    reply: message => (message.type === 'getOperationState' ? { ok: true, state: { windowId: 1, ...idleState, ...state } } : message.type === 'GET_PLAN_OFFER' ? { ok: true, offer: null } : undefined)
  });
  const progress = popup.byId('statusMessage').textContent;
  assert.match(progress, /planning groups/);

  popup.deliver({ type: 'PLAN_OFFER_FAILED', windowId: 1 });
  popup.deliver({ type: 'PLAN_OFFER_READY', windowId: 1 });
  await sleep(20);
  const strategy = popup.root.querySelectorAll('input').find(input => input.getAttribute('name') === 'groupingStrategy' && input.value === 'site');
  strategy.checked = true;
  await Promise.all((strategy.listeners.change || []).map(listener => listener({ target: strategy })));
  await sleep(20);
  assert.equal(popup.byId('statusMessage').textContent, progress);
  assert.deepEqual(actionStates(popup), [true, true, true]);

  // The worker then says the work finished: the actions come back.
  state = { recent: { operationId: 'op-test-1', kind: 'cleanup', incognito: false, outcome: 'complete', startedAt: 1, finishedAt: 2, dispatched: false, summary: { groupsCreated: 2, source: 'local' } } };
  popup.deliver({ type: 'OPERATION_STATE_CHANGED' });
  await sleep(30);
  assert.deepEqual(actionStates(popup), [false, false, false]);
  assert.match(popup.byId('statusMessage').textContent, /Sorted into 2 groups on this device/);
});

test('a busy refusal to a stale popup shows the running work instead of an error', async () => {
  let state = idleState;
  const popup = await openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    reply: message => {
      if (message.type === 'getOperationState') return { ok: true, state: { windowId: 1, ...state } };
      if (message.type === 'TRIGGER_GROUPING') {
        state = { ...idleState, active: activeOp({ phase: 'placing' }) };
        return { success: false, error: 'Grouping already in progress' };
      }
      return undefined;
    }
  });
  await popup.byId('btnGroupTabs').click();
  await sleep(20);
  assert.match(popup.byId('statusMessage').textContent, /placing groups/);
  assert.doesNotMatch(popup.byId('statusMessage').textContent, /already in progress/);
  assert.equal(popup.byId('btnGroupTabs').disabled, true);
});

test('a result finished while the popup was closed is restored briefly, with access to the current groups', async () => {
  const windowTabs = [
    { id: 11, windowId: 1, index: 0, groupId: 7, url: 'https://a.example/1', title: 'One' },
    { id: 12, windowId: 1, index: 1, groupId: 7, url: 'https://a.example/2', title: 'Two' }
  ];
  const recent = (outcome, summary, extra = {}) => ({ operationId: `op-${outcome}-${JSON.stringify(summary).length}`, kind: 'cleanup', incognito: false, outcome, startedAt: 1, finishedAt: 2, dispatched: false, summary, ...extra });
  const open = state => openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    windowTabs,
    groups: [{ id: 7, windowId: 1, title: 'Synthetic group', color: 'blue' }],
    reply: withState(state)
  });

  const reused = await open({ recent: recent('complete', { groupsCreated: 2, source: 'exact-cache', duplicateTabsClosed: 1 }) });
  assert.match(reused.byId('statusMessage').textContent, /Reused the earlier grouping for unchanged tabs; nothing was sent\. Removed 1 duplicate tab\./);
  assert.equal(reused.byId('groupRegister').classList.contains('hidden'), false);
  assert.match(allText(reused.root), /Synthetic group/);
  assert.equal(sentTypes(reused).includes('TRIGGER_GROUPING'), false, 'restoring a result runs nothing');

  const refused = await open({ recent: recent('complete', { groupsCreated: 2, source: 'local', duplicateTabsClosed: 1, duplicateTabsRefused: 1 }) });
  assert.match(refused.byId('statusMessage').textContent, /Removed 1 duplicate tab \(1 tab did not close when asked and stays open\)\./);
  const onlyRefused = await open({ recent: recent('unchanged', { groupsCreated: 0, duplicateTabsClosed: 0, duplicateTabsRefused: 2 }) });
  assert.match(onlyRefused.byId('statusMessage').textContent, /^Removed no duplicate tabs \(2 tabs did not close when asked and stay open\)\.$/);

  const cloud = await open({ recent: recent('complete', { groupsCreated: 3, source: 'cloud-plan' }, { dispatched: true, provider: 'openai' }) });
  assert.match(cloud.byId('statusMessage').textContent, /Sorted into 3 groups from OpenAI's plan/);

  const local = await open({ recent: recent('complete', { groupsCreated: 3, source: 'local' }) });
  assert.match(local.byId('statusMessage').textContent, /Sorted into 3 groups on this device/);
  assert.doesNotMatch(local.byId('statusMessage').textContent, /OpenAI/);

  const fallback = await open({ recent: recent('complete', { groupsCreated: 3, source: 'offline-fallback', fallbackUsed: true, fallbackCode: 'timeout' }, { dispatched: true, provider: 'openai' }) });
  assert.match(fallback.byId('statusMessage').textContent, /Sorted into 3 groups offline \(AI timed out\)/);

  const late = await open({ lateReply: true, recent: recent('complete', { groupsCreated: 3, source: 'plan-pending' }, { dispatched: true, provider: 'openai' }) });
  assert.match(late.byId('statusMessage').textContent, /still answering; its grouping will be offered here/);
  assert.doesNotMatch(late.byId('statusMessage').textContent, /offline|Reused/);
  late.deliver({ type: 'PLAN_OFFER_FAILED', windowId: 1 });
  await sleep(20);
  assert.doesNotMatch(late.byId('statusMessage').textContent, /still answering/);

  const interrupted = await open({ recent: recent('interrupted', {}) });
  assert.match(interrupted.byId('statusMessage').textContent, /interrupted.*not resumed/);
  assert.equal(interrupted.byId('statusBox').classList.contains('warning'), true);
});

test('a result is not restored over this popup\'s own action, and a private popup asks as private', async () => {
  const own = await openPopup({
    sync: { provider: 'offline', setupChoice: 'offline' },
    groupingResult: { success: true, groupsCreated: 2, source: 'local', provider: 'offline', qualityCodes: [], windowId: 1 },
    reply: withState({})
  });
  await own.byId('btnGroupTabs').click();
  assert.match(own.byId('statusMessage').textContent, /Sorted into 2 groups/);

  const priv = await openPopup({ incognito: true, activeWindowId: 5, reply: withState({}) });
  const asked = priv.sent.find(message => message.type === 'getOperationState');
  assert.deepEqual({ windowId: asked.windowId, incognito: asked.incognito }, { windowId: 5, incognito: true });
});

test('the late grouping strip states the proposed count and age with the singular, and says the strip stays until Apply', async () => {
  let offer = { windowId: 61, groups: 1, createdAt: Date.now() - 2 * 60000 };
  const popup = await openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    activeWindowId: 61,
    reply: message => (message.type === 'GET_PLAN_OFFER' ? { ok: true, offer } : undefined)
  });
  assert.equal(popup.byId('planOffer').classList.contains('hidden'), false, 'a reopened popup finds the waiting offer');
  assert.equal(popup.byId('planOfferDetail').textContent,
    '1 group is proposed, found 2 minutes ago. Your current grouping stays in place until you apply it. Keep current drops the late one.');
  assert.equal(popup.byId('planOfferGroups').classList.contains('hidden'), true, 'no stored groups could be read');
  assert.ok(!popup.sent.some(message => message.type === 'TRIGGER_GROUPING'), 'finding the offer starts no cleanup');
  assert.equal(popup.byId('btnKeepPlan').classList.contains('hidden'), false);

  offer = { windowId: 61, groups: 3, createdAt: Date.now() };
  popup.deliver({ type: 'PLAN_OFFER_READY', windowId: 61 });
  await sleep(10);
  assert.match(popup.byId('planOfferDetail').textContent, /^3 groups are proposed, found just now\./);
});

test('the late grouping lists its groups with colours and tab counts, only for the offer that was verified', async () => {
  const createdAt = Date.now();
  const key = 'foldnex_plan_offer_v1:64';
  const record = {
    v: 1, g: 0, windowId: 64, createdAt, signature: 'synthetic', scope: '', locked: '', membership: [],
    groups: [
      { name: 'Trip planning', color: 'green', tabIds: [1, 2, 3] },
      { name: 'Review Later', color: 'grey', tabIds: [4] }
    ]
  };
  const open = (session, options = {}) => openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    activeWindowId: 64,
    session,
    reply: message => {
      if (message.type === 'GET_PLAN_OFFER') return { ok: true, offer: { windowId: 64, groups: 2, createdAt } };
      if (message.type === 'DISMISS_PLAN_OFFER') return { success: true };
      return undefined;
    },
    ...options
  });

  const popup = await open({ [key]: record });
  const list = popup.byId('planOfferGroups');
  assert.equal(list.classList.contains('hidden'), false);
  assert.deepEqual(list.children.map(row => [
    row.children[0].className, row.children[1].textContent, `${row.children[2].textContent} ${row.children[2].children[0].textContent}`
  ]), [['gmark g-green', 'Trip planning', '3 tabs'], ['gmark g-grey', 'Review Later', '1 tab']]);
  await popup.byId('btnKeepPlan').click();
  assert.equal(list.classList.contains('hidden'), true, 'the list goes with the offer');
  assert.equal(list.children.length, 0);

  // A record that is not the verified offer is not shown as if it were.
  const replaced = await open({ [key]: { ...record, createdAt: createdAt + 1 } });
  assert.equal(replaced.byId('planOffer').classList.contains('hidden'), false);
  assert.equal(replaced.byId('planOfferGroups').classList.contains('hidden'), true);

  // A private window's popup reads no stored offer at all.
  const hidden = await open({ [key]: record }, { incognito: true });
  assert.equal(hidden.byId('planOfferGroups').classList.contains('hidden'), true);
  assert.equal(hidden.reads.some(read => read.areaName === 'session'), false);
});

test('Keep current grouping drops the offer without applying it, and a refused drop leaves it waiting', async () => {
  let dismiss = { success: true };
  const popup = await openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    activeWindowId: 62,
    reply: message => {
      if (message.type === 'GET_PLAN_OFFER') return { ok: true, offer: { windowId: 62, groups: 2, createdAt: Date.now() } };
      if (message.type === 'DISMISS_PLAN_OFFER') return dismiss;
      return undefined;
    }
  });
  dismiss = { success: false, error: 'Grouping already in progress' };
  await popup.byId('btnKeepPlan').click();
  assert.equal(popup.byId('planOffer').classList.contains('hidden'), false, 'a refused drop keeps the offer');
  dismiss = { success: true };
  await popup.byId('btnKeepPlan').click();
  assert.deepEqual(popup.sent.filter(message => message.type === 'DISMISS_PLAN_OFFER').at(-1), { type: 'DISMISS_PLAN_OFFER', windowId: 62 });
  assert.equal(popup.byId('planOffer').classList.contains('hidden'), true);
  assert.ok(!popup.sent.some(message => message.type === 'APPLY_PLAN_OFFER'), 'keeping applies nothing');
});

test('a failed offer lookup is shown as a failure, not as no offer, and can be checked again', async () => {
  let lookup = { ok: false, offer: null, error: 'synthetic failure' };
  const popup = await openPopup({
    sync: { provider: 'openai', setupChoice: 'cloud' },
    activeWindowId: 63,
    reply: message => (message.type === 'GET_PLAN_OFFER' ? lookup : undefined)
  });
  assert.equal(popup.byId('planOffer').classList.contains('hidden'), false);
  assert.match(popup.byId('planOfferTitle').textContent, /Could not check/);
  assert.equal(popup.byId('btnApplyPlan').classList.contains('hidden'), true, 'a failed lookup offers no Apply');
  assert.equal(popup.byId('btnRetryOffer').classList.contains('hidden'), false);
  lookup = { ok: true, offer: null };
  await popup.byId('btnRetryOffer').click();
  assert.equal(popup.byId('planOffer').classList.contains('hidden'), true, 'a clean "none" shows nothing');
  lookup = { ok: true, offer: { windowId: 63, groups: 2, createdAt: Date.now() } };
  await popup.byId('btnRetryOffer').click();
  await sleep(10);
});

test('the popup shows the shortcut Chrome has assigned and hides it when none is', async () => {
  const mac = await openPopup({ commands: [{ name: 'group-tabs', shortcut: '⇧⌘Y' }, { name: 'ungroup-tabs', shortcut: 'Alt+U' }] });
  assert.equal(mac.byId('tabShortcut').textContent, '⇧⌘Y');
  assert.equal(mac.byId('tabShortcut').classList.contains('hidden'), false);

  const other = await openPopup({ commands: [{ name: 'group-tabs', shortcut: 'Ctrl+Shift+Y' }] });
  assert.equal(other.byId('tabShortcut').textContent, 'Ctrl + Shift + Y', 'a reassigned key replaces the suggestion');

  const mapped = await openPopup({ commands: [{ name: 'group-tabs', shortcut: 'Command+Shift+G' }] });
  assert.equal(mapped.byId('tabShortcut').textContent, '⌘⇧G');

  const none = await openPopup({ commands: [{ name: 'group-tabs', shortcut: '' }] });
  assert.equal(none.byId('tabShortcut').classList.contains('hidden'), true, 'an unassigned shortcut is not advertised');
});

const POPUP_CSS = await readFile(new URL('../popup.css', import.meta.url), 'utf8');

function syntheticGroups(count) {
  const tabs = [];
  const groups = [];
  for (let i = 0; i < count; i += 1) {
    groups.push({ id: 100 + i, windowId: 1, title: i === 0 ? 'A very long synthetic group name that has to wrap rather than clip across lines' : `Group ${i}`, color: 'blue' });
    tabs.push({ id: 1 + i * 2, index: i * 2, windowId: 1, url: `https://s${i}.example/a`, groupId: 100 + i });
    tabs.push({ id: 2 + i * 2, index: i * 2 + 1, windowId: 1, url: `https://s${i}.example/b`, groupId: 100 + i });
  }
  return { tabs, groups };
}

test('the group summary counts current groups apart from groups just created, for zero, one, ten and eleven groups', async () => {
  for (const [count, created, summary] of [
    [1, 1, '1 group now · 2 tabs'],
    [10, 4, '10 groups now · 20 tabs'],
    [11, 11, '11 groups now · 22 tabs']
  ]) {
    const { tabs, groups } = syntheticGroups(count);
    const popup = await openPopup({ windowTabs: tabs, groups, groupingResult: { source: 'offline', groupsCreated: created, windowId: 1 } });
    await popup.byId('btnGroupTabs').click();
    await sleep(10);
    assert.equal(popup.byId('groupSummary').textContent, summary);
    assert.equal(popup.byId('groupCreated').textContent, `${created} ${created === 1 ? 'group' : 'groups'} just created`);
    assert.equal(popup.byId('groupList').children.length, count);
    // Short results open by themselves; long ones wait behind the summary.
    assert.equal(popup.byId('btnGroupRegister').getAttribute('aria-expanded'), String(count <= 3));
  }
  const empty = await openPopup({ windowTabs: [], groups: [], groupingResult: { source: 'offline', groupsCreated: 0, windowId: 1 } });
  await empty.byId('btnGroupTabs').click();
  await sleep(10);
  assert.equal(empty.byId('groupSummary').textContent, 'No groups now');
  assert.equal(empty.byId('groupCreated').textContent, '0 groups just created');
  assert.equal(empty.byId('btnGroupRegister').disabled, true);
});

test('the register opens from its summary and keeps the user\'s choice when it refreshes', async () => {
  const { tabs, groups } = syntheticGroups(10);
  const popup = await openPopup({ windowTabs: tabs, groups, groupingResult: { source: 'offline', groupsCreated: 10, windowId: 1 } });
  await popup.byId('btnGroupTabs').click();
  await sleep(10);
  assert.equal(popup.byId('groupList').classList.contains('hidden'), true);
  await popup.byId('btnGroupRegister').click();
  assert.equal(popup.byId('groupList').classList.contains('hidden'), false);
  await popup.byId('btnGroupTabs').click();
  await sleep(10);
  assert.equal(popup.byId('btnGroupRegister').getAttribute('aria-expanded'), 'true');
});

test('core actions come before setup, the group register and engine explanations, so growing content never moves them', () => {
  const at = id => POPUP_HTML.indexOf(`id="${id}"`);
  assert.ok(at('btnGroupTabs') < at('btnEngineRow'));
  assert.ok(at('btnEngineRow') < at('enginePanel'));
  assert.ok(at('enginePanel') < at('engineNote'), 'an expanded explanation sits below its trigger');
  assert.ok(at('btnUngroup') < at('setupCard'));
  assert.ok(at('btnUngroup') < at('groupRegister'));
  assert.ok(at('btnEngineRow') < at('groupRegister'));
});

test('popup CSS keeps the first view compact, wraps long text and scrolls long registers in their own box', () => {
  assert.match(POPUP_CSS, /\.tab-count \{[^}]*line-height: 40px/);
  assert.match(POPUP_CSS, /\.tab-count-number \{[^}]*font-size: 34px/);
  assert.match(POPUP_CSS, /body \{ width: var\(--popup-width\);/, 'Chrome sizes the popup from this width');
  assert.doesNotMatch(POPUP_CSS, /body \{[^}]*\dvw/, 'a viewport unit follows the popup and collapses it');
  assert.match(POPUP_CSS, /\.register-list \{[^}]*max-height: 176px[^}]*overflow-y: auto/);
  assert.match(POPUP_CSS, /\.register-name \{[^}]*overflow-wrap: anywhere/);
  assert.match(POPUP_CSS, /\.register-count \{[^}]*tabular-nums[^}]*nowrap/);
  assert.match(POPUP_CSS, /\.engine-row \.row-k span \{[^}]*line-clamp: 2/);
});

test('a burst of settings changes shares one trailing engine read and still ends on the last value', async () => {
  const popup = await openPopup({ sync: { provider: 'offline', setupChoice: 'offline' } });
  const realGet = chrome.storage.local.get;
  let runReads = 0;
  chrome.storage.local.get = async keys => {
    if ([].concat(keys).includes('foldnex_last_run')) runReads++;
    return realGet.call(chrome.storage.local, keys);
  };
  // Five changes, each raising its own storage event.
  await Promise.all(['groq', 'openai', 'groq', 'openai', 'offline'].map(provider => chrome.storage.sync.set({ provider })));
  await sleep(80);
  // Before: one engine read per event (5). Now: at most one running plus one trailing.
  assert.ok(runReads >= 1 && runReads <= 2, `engine reads: ${runReads}`);
  assert.equal(popup.byId('providerSelect').value, 'offline', 'the last change is what shows');
  assert.equal(popup.byId('btnGroupTabs').disabled, false, 'the action returns once the read settles');
  chrome.storage.local.get = realGet;
});

test('a duplicate-heavy window keeps exact counts and protected survivors without per-insert copying', async () => {
  const copies = Array.from({ length: 1000 }, (_, i) => syntheticTab(i + 1, 'https://example.test/same', i === 0 ? { active: true } : {}));
  copies.push(syntheticTab(2001, 'https://example.test/same', { pinned: true }));
  copies.push(syntheticTab(2002, 'https://example.test/same', { audible: true }));
  copies.push(syntheticTab(2003, 'https://example.test/other'));
  copies.push(syntheticTab(2004, 'https://example.test/other#section'));
  copies.push(syntheticTab(2005, 'https://example.test/solo'));
  const started = performance.now();
  const popup = await openPopup({ windowTabs: copies });
  const text = popup.byId('decisionWindow').textContent;
  // 1002 same-page tabs: one pinned survivor, the active and audible copies stay (2 kept), 999 close; other#section is another page.
  assert.match(text, /will close 999 duplicate tabs/);
  assert.match(text, /2 extra protected copies stay open/);
  assert.ok(performance.now() - started < 5000);
  // Source check: buckets are appended to, never rebuilt with spread.
  const source = await readFile(new URL('../src/grouper.js', import.meta.url), 'utf8');
  const bucketCode = source.slice(source.indexOf('export function findDuplicateTabs'), source.indexOf('function modelForSettings'));
  assert.match(bucketCode, /copies\.push\(tab\)/);
  assert.doesNotMatch(bucketCode, /\[\.\.\.copies,/);
});

test('the activity meter reserves a 2px clipped track and moves with transform only', async () => {
  const css = await readFile(new URL('../popup.css', import.meta.url), 'utf8');
  assert.match(css, /\.meter \{[^}]*height: 2px[^}]*overflow: hidden/);
  const keyframes = css.match(/@keyframes meter-run \{[\s\S]*?\} \}/)[0];
  assert.match(keyframes, /transform: translateX/);
  assert.doesNotMatch(keyframes, /\b(left|right|top|width|height|margin)\s*:/);
  assert.doesNotMatch(css.match(/\.meter i \{[^}]*\}/)[0], /left: -/);
  // The strip is a hidden, display:none element when idle, so no animation runs.
  const tokens = await readFile(new URL('../tokens.css', import.meta.url), 'utf8');
  assert.match(tokens, /\.hidden \{ display: none !important; \}/);
  const html = await readFile(new URL('../popup.html', import.meta.url), 'utf8');
  assert.match(html, /id="activityMeter" class="meter hidden"/);
});
