// An engine follows the person through Chrome Sync, but a computer sends its tabs
// to it only once it was chosen or confirmed there.
import assert from 'node:assert/strict';
import test from 'node:test';

import { executeTabGrouping } from '../src/grouper.js';
import {
  confirmEngineHere, ENGINE_HERE_KEY, engineToConfirm, loadSettings, OPENAI_ADDRESS_NOTICE_KEY,
  saveEngineChoice, saveGroupingStrategy, saveProviderSecrets, settingsHere, startEngineRecord
} from '../src/settings.js';
import { installBrowser, installProvider, makeArea, makeTabs, sleep, waitFor } from './plan-harness.js';

const here = (provider, groupingStrategy = 'task') => ({ [ENGINE_HERE_KEY]: { provider, groupingStrategy } });

test('only an engine that would send tab data and was not chosen here has to be confirmed', () => {
  const cases = [
    [{ provider: 'openai' }, null, 'no record: updated from a version without one'],
    [{ provider: 'openai', ...here('openai') }, null],
    [{ provider: 'openai', ...here('offline') }, 'openai'],
    [{ provider: 'openai', ...here('groq') }, 'openai'],
    [{ provider: 'openai', ...here('openai', 'site') }, 'openai', 'By task was chosen elsewhere'],
    [{ provider: 'openai', groupingStrategy: 'site', ...here('offline') }, null, 'By site category sends nothing'],
    [{ provider: 'ollama', ...here('offline') }, null, 'Ollama runs on this computer'],
    [{ provider: 'offline', ...here('openai') }, null],
    [{ provider: 'gemini_nano', ...here('openai') }, null]
  ];
  for (const [settings, expected, note] of cases) {
    assert.equal(engineToConfirm(settings), expected, note || JSON.stringify(settings));
    if (expected) assert.equal(settingsHere(settings).provider, 'offline');
  }
  assert.equal(settingsHere({ provider: 'openai', ...here('openai') }).provider, 'openai');
  assert.equal(settingsHere(null).provider, 'offline');
});

test('an engine chosen on another computer sends nothing until it is confirmed on this one', async () => {
  installBrowser([...makeTabs(961, 96100), ...makeTabs(962, 96200)]);
  await chrome.storage.local.set({ openaiApiKey: 'synthetic-key' });
  await saveEngineChoice({ provider: 'offline', setupChoice: 'offline' });
  // Chrome Sync brings the choice of the other computer.
  await chrome.storage.sync.set({ provider: 'openai', setupChoice: 'cloud' });
  const provider = installProvider();
  try {
    const before = await executeTabGrouping(961);
    assert.equal(before.source, 'offline');
    assert.equal(provider.requests.length, 0);
    await confirmEngineHere('openai');
    const after = await executeTabGrouping(962);
    assert.equal(after.source, 'cloud-plan');
    assert.equal(provider.requests.length, 1);
  } finally {
    provider.restore();
  }
});

test('a choice made here is noted with the strategy beside it, and a strategy alone confirms no engine', async () => {
  const { local } = installBrowser([]);
  await chrome.storage.sync.set({ groupingStrategy: 'site', [OPENAI_ADDRESS_NOTICE_KEY]: true });
  await saveEngineChoice({ provider: 'openai', setupChoice: 'cloud' });
  assert.deepEqual(local[ENGINE_HERE_KEY], { provider: 'openai', groupingStrategy: 'site' });
  assert.equal((await loadSettings())[OPENAI_ADDRESS_NOTICE_KEY], undefined, 'choosing an engine answers the notice');
  await saveGroupingStrategy('task');
  assert.equal(engineToConfirm(await loadSettings()), null);

  await chrome.storage.sync.set({ provider: 'groq', groupingStrategy: 'site' });
  await saveGroupingStrategy('task');
  assert.deepEqual(local[ENGINE_HERE_KEY], { provider: 'openai', groupingStrategy: 'task' });
  assert.equal(engineToConfirm(await loadSettings()), 'groq');

  // Only the setup answer: no engine was chosen.
  await saveEngineChoice({ setupChoice: 'cloud' });
  assert.equal(engineToConfirm(await loadSettings()), 'groq');

  // The choice itself is saved although the record cannot be.
  chrome.storage.local.set = async () => { throw new Error('synthetic write failure'); };
  assert.equal(await saveEngineChoice({ provider: 'xai' }), true);
  assert.equal((await loadSettings()).provider, 'xai');
  await assert.rejects(confirmEngineHere('xai'), /synthetic write failure/);
});

/** The worker's event sources on the installed Chrome stand-in; returns the listeners it registers. */
function installWorkerEvents() {
  const listeners = {};
  const event = name => ({ addListener(listener) { listeners[name] = listener; } });
  chrome.storage.local.setAccessLevel = async () => {};
  chrome.storage.onChanged = event('storageChanged');
  chrome.action = { onClicked: event('actionClicked'), async setBadgeText() {}, async setBadgeBackgroundColor() {}, async setPopup() {} };
  chrome.commands = { onCommand: event('command') };
  chrome.runtime = { onInstalled: event('installed'), onStartup: event('startup'), onMessage: event('message'), openOptionsPage() {} };
  chrome.tabs.onUpdated = event('tabUpdated');
  chrome.tabGroups.onUpdated = event('groupUpdated');
  chrome.tabGroups.onRemoved = event('groupRemoved');
  chrome.windows = { onRemoved: event('windowRemoved'), async getAll() { return []; } };
  return listeners;
}

test('an update keeps the saved engine in use; a new install beside synced settings has it confirmed first', async () => {
  for (const [reason, expected] of [['update', null], ['install', 'openai']]) {
    const { local } = installBrowser([]);
    await chrome.storage.sync.set({ provider: 'openai', setupChoice: 'cloud', groupingStrategy: 'task' });
    const listeners = installWorkerEvents();
    await import(`../background.js?engine-here-${reason}`);
    await listeners.installed({ reason });
    assert.ok(local[ENGINE_HERE_KEY], reason);
    assert.equal(engineToConfirm(await loadSettings()), expected, reason);
    // A later update changes nothing about that.
    await startEngineRecord();
    assert.equal(engineToConfirm(await loadSettings()), expected, reason);
  }
});

test('a new install whose first storage calls fail still has a synced engine confirmed', async () => {
  const synced = { provider: 'openai', setupChoice: 'cloud', groupingStrategy: 'task' };
  {
    const { local } = installBrowser([]);
    await chrome.storage.sync.set(synced);
    const listeners = installWorkerEvents();
    await import('../background.js?engine-here-no-read');
    const get = chrome.storage.sync.get;
    chrome.storage.sync.get = async () => { chrome.storage.sync.get = get; throw new Error('synthetic read failure'); };
    await listeners.installed({ reason: 'install' });
    assert.ok(local[ENGINE_HERE_KEY]);
    assert.equal(engineToConfirm(await loadSettings()), 'openai');
  }
  {
    const { local } = installBrowser([]);
    await chrome.storage.sync.set(synced);
    const listeners = installWorkerEvents();
    await import('../background.js?engine-here-no-write');
    const set = chrome.storage.local.set;
    chrome.storage.local.set = async values => {
      if (ENGINE_HERE_KEY in values) throw new Error('synthetic write failure');
      return set(values);
    };
    await listeners.installed({ reason: 'install' });
    assert.equal(local[ENGINE_HERE_KEY], undefined);
    chrome.storage.local.set = set;
    // Chrome starts the worker again for the next event.
    await import('../background.js?engine-here-next-start');
    assert.ok(await waitFor(() => local[ENGINE_HERE_KEY]));
    assert.equal(engineToConfirm(await loadSettings()), 'openai');
  }
});

test('an Ollama address from another computer does not get the token saved on this one', async () => {
  installBrowser([...makeTabs(964, 96400), ...makeTabs(965, 96500)]);
  await saveEngineChoice({ provider: 'ollama', setupChoice: 'offline', ollamaBaseUrl: 'http://localhost:11434/v1' });
  await saveProviderSecrets({ ollamaApiKey: 'synthetic-token' });
  const sent = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    sent.push([new URL(url).origin, options.headers.Authorization]);
    return { ok: false, status: 500, json: async () => ({}) };
  };
  try {
    await executeTabGrouping(964);
    await chrome.storage.sync.set({ ollamaBaseUrl: 'http://localhost:9999/v1' });
    await executeTabGrouping(965);
  } finally {
    globalThis.fetch = original;
  }
  assert.deepEqual(sent, [['http://localhost:11434', 'Bearer synthetic-token'], ['http://localhost:9999', undefined]]);
});

test('Settings clears the finished results that the worker keeps', async () => {
  const { session } = installBrowser(makeTabs(963, 96300));
  await chrome.storage.sync.set({ provider: 'offline', setupChoice: 'offline' });
  const listeners = installWorkerEvents();
  const message = body => new Promise(resolve => listeners.message(body, {}, resolve));
  await import('../background.js?engine-here-clear');
  assert.equal((await message({ type: 'TRIGGER_GROUPING', windowId: 963 })).success, true);
  const recent = () => session.foldnex_operation_state_v1?.recent;
  assert.ok(await waitFor(() => recent()?.length === 1));
  assert.deepEqual(await message({ type: 'CLEAR_FINISHED_OPERATIONS' }), { ok: true });
  assert.deepEqual(recent(), []);
});

/* The popup, with a minimal DOM: every id is an element, made when it is first asked for. */

class FakeElement {
  constructor() {
    this.names = new Set();
    this.attributes = new Map();
    this.listeners = {};
    this.children = [];
    this.dataset = {};
    this.textContent = '';
    this.classList = {
      add: (...names) => names.forEach(name => this.names.add(name)),
      remove: (...names) => names.forEach(name => this.names.delete(name)),
      contains: name => this.names.has(name),
      toggle: (name, force = !this.names.has(name)) => { if (force) this.names.add(name); else this.names.delete(name); return force; }
    };
  }
  set className(value) { this.names.clear(); String(value).split(/\s+/).filter(Boolean).forEach(name => this.names.add(name)); }
  get className() { return [...this.names].join(' '); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
  append(...nodes) { this.children.push(...nodes); }
  querySelector() { return this.inner ||= new FakeElement(); }
  querySelectorAll() { return []; }
  focus() {}
  fire(type) { return Promise.all((this.listeners[type] || []).map(listener => listener({ target: this, preventDefault() {} }))); }
}

let instance = 0;

async function openPopup({ sync, local = {}, incognito = false }) {
  const elements = new Map();
  const byId = id => {
    if (!elements.has(id)) elements.set(id, new FakeElement());
    return elements.get(id);
  };
  const boot = [];
  const asked = [];
  globalThis.document = {
    getElementById: byId,
    querySelectorAll: () => [],
    createElement: () => new FakeElement(),
    addEventListener: (type, listener) => { if (type === 'DOMContentLoaded') boot.push(listener); }
  };
  const tabs = makeTabs(1, 1, { incognito, count: 3 });
  globalThis.chrome = {
    storage: { sync: makeArea(sync), local: makeArea(local), session: makeArea({}), onChanged: { addListener() {} } },
    permissions: { request(query) { asked.push(query.origins[0]); return Promise.resolve(true); }, async contains() { return true; } },
    tabs: { async query(query = {}) { return tabs.filter(tab => !query.active || tab.active).map(tab => ({ ...tab })); } },
    commands: { async getAll() { return []; } },
    runtime: { async sendMessage() { return { ok: true }; }, onMessage: { addListener() {} } }
  };
  await import(`../popup.js?engine-here=${++instance}`);
  await Promise.all(boot.map(listener => listener()));
  await sleep(20);
  return { byId, asked, noticeHidden: () => byId('engineNotice').classList.contains('hidden') };
}

test('the popup says that an engine was chosen elsewhere, and one click uses it here too', async () => {
  const sync = { provider: 'openai', setupChoice: 'cloud' };
  const local = { openaiApiKey: 'synthetic-key', ...here('offline') };
  const popup = await openPopup({ sync, local });
  assert.equal(popup.noticeHidden(), false);
  assert.match(popup.byId('engineNoticeText').textContent, /^OpenAI was chosen for By task on another computer\./);
  assert.equal(popup.byId('btnEngineNotice').textContent, 'Use OpenAI here too');
  assert.equal(popup.byId('engineSummary').textContent, 'Offline smart mode');
  assert.equal(popup.byId('providerSelect').value, 'offline', 'choosing OpenAI in the list confirms it too');
  assert.match(popup.byId('decisionDestination').textContent, /Offline smart mode sends nothing/);

  const click = popup.byId('btnEngineNotice').fire('click');
  assert.deepEqual(popup.asked, ['https://api.openai.com/*'], 'Chrome is asked inside the click');
  await click;
  assert.deepEqual(local[ENGINE_HERE_KEY], { provider: 'openai', groupingStrategy: 'task' });
  assert.equal(popup.noticeHidden(), true);
  assert.equal(popup.byId('engineBadge').textContent, 'OpenAI configured');

  const chosenHere = await openPopup({ sync, local });
  assert.equal(chosenHere.noticeHidden(), true);
  const inPrivate = await openPopup({ sync, local: { ...local, ...here('offline') }, incognito: true });
  assert.equal(inPrivate.noticeHidden(), true);
});

test('the popup says once why OpenAI at an own address was left', async () => {
  const sync = { provider: 'offline', setupChoice: 'offline', [OPENAI_ADDRESS_NOTICE_KEY]: true };
  const inPrivate = await openPopup({ sync, incognito: true });
  assert.equal(inPrivate.noticeHidden(), true);
  const popup = await openPopup({ sync });
  assert.equal(popup.noticeHidden(), false);
  assert.match(popup.byId('engineNoticeText').textContent, /^Foldnex now groups on this device\. Your OpenAI engine was set to another server/);
  assert.equal(popup.byId('btnEngineNotice').textContent, 'Dismiss');
  await popup.byId('btnEngineNotice').fire('click');
  assert.equal(popup.noticeHidden(), true);
  assert.deepEqual(sync, { provider: 'offline', setupChoice: 'offline' });
  assert.deepEqual(popup.asked, []);
});

test('an engine chosen in the popup replaces the earlier setup answer', async () => {
  const sync = { provider: 'openai', setupChoice: 'cloud' };
  const popup = await openPopup({ sync, local: { openaiApiKey: 'synthetic-key', groqApiKey: 'synthetic-key' } });
  const list = popup.byId('providerSelect');
  for (const [engine, answer] of [['offline', 'offline'], ['groq', 'cloud'], ['ollama', 'offline']]) {
    list.value = engine;
    await list.fire('change');
    assert.deepEqual(sync, { provider: engine, setupChoice: answer });
  }
});
