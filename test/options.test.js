import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import * as ai from '../src/ai-engine.js';
import * as policy from '../src/group-policy.js';
import { describeQualityCode, normaliseQuality } from '../src/run-quality.js';
import * as behaviour from '../src/effective-behaviour.js';
import * as settingsStore from '../src/settings.js';
import * as resultText from '../src/result-text.js';
import * as runRecords from '../src/run-record.js';
import { enforcePlan } from '../src/planner.js';
import { ExactResultCache, LearningCache as RealLearningCache, MAX_RULE_CATEGORY_LENGTH } from '../src/cache-engine.js';
import { describeCommand } from '../src/shortcuts.js';

const OPTIONS_HTML = await readFile(new URL('../options/options.html', import.meta.url), 'utf8');
const OPTIONS_SOURCE = await readFile(new URL('../options/options.js', import.meta.url), 'utf8');
const OPTIONS_SCRIPT = OPTIONS_SOURCE.replace(/^import[\s\S]*?from ['"][^'"]+['"];\s*/gm, '');
// The script gets only the names it imports, so a call without its import fails here as it does in Chrome.
const IMPORTED = new Set([...OPTIONS_SOURCE.matchAll(/^import\s*\{([^}]*)\}\s*from/gm)]
  .flatMap(([, names]) => names.split(',').map(name => name.trim().split(/\s+as\s+/).at(-1))));
const imported = module => Object.fromEntries(Object.entries(module).filter(([name]) => IMPORTED.has(name)));
const MANIFEST_COMMANDS = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8')).commands;
const PROVIDER_NAME_XAI = ai.PROVIDER_CATALOG.xai.name;
const { ENGINE_HERE_KEY } = settingsStore;
const PROVIDER_USAGE_KEY = 'foldnex_provider_usage_v1';
const flush = () => new Promise(resolve => setImmediate(resolve));

const scrollLog = [];

class FakeElement {
  static created = 0;
  static walks = 0;
  constructor(tag, attributes = {}) {
    FakeElement.created++;
    this.tagName = tag.toUpperCase();
    this.attributes = new Map(Object.entries(attributes));
    this.id = attributes.id || '';
    this.name = attributes.name || '';
    this.value = attributes.value || '';
    this.checked = 'checked' in attributes;
    this.disabled = 'disabled' in attributes;
    this.open = false;
    this.children = [];
    this._up = null;
    this.stats = { inserts: 0, removes: 0 };
    this.listeners = {};
    this.dataset = Object.fromEntries(Object.entries(attributes).filter(([name]) => name.startsWith('data-'))
      .map(([name, value]) => [name.slice(5), value]));
    this.style = {};
    this._text = '';
    this.className = attributes.class || '';
  }
  set className(value) {
    const names = new Set(String(value).split(/\s+/).filter(Boolean));
    this.classList = {
      contains: name => names.has(name),
      add: (...values) => values.forEach(name => names.add(name)),
      remove: (...values) => values.forEach(name => names.delete(name)),
      toggle(name, force) {
        const on = force === undefined ? !names.has(name) : Boolean(force);
        if (on) names.add(name); else names.delete(name);
        return on;
      }
    };
  }
  get textContent() { return this._text; }
  set textContent(value) { this._text = String(value); this.children = []; }
  set innerHTML(value) { assert.equal(value, ''); this.children = []; }
  adopt(nodes) {
    const list = nodes.flatMap(node => node?.tagName === 'FRAGMENT' ? node.children.splice(0) : [node]);
    for (const node of list) { node._up?.detach(node); if (node instanceof FakeElement) node._up = this; }
    return list;
  }
  detach(node) { const at = this.children.indexOf(node); if (at >= 0) this.children.splice(at, 1); node._up = null; }
  insertBefore(node, reference) {
    const [added] = this.adopt([node]);
    const at = reference ? this.children.indexOf(reference) : -1;
    if (at < 0) this.children.push(added); else this.children.splice(at, 0, added);
    this.stats.inserts++;
    return added;
  }
  removeChild(node) { this.detach(node); this.stats.removes++; return node; }
  replaceChildren(...nodes) { this.children = []; this.children.push(...this.adopt(nodes)); }
  closest(selector) { return this.matches(selector) ? this : this._up?.closest?.(selector) ?? null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  toggleAttribute(name, force) { if (force) this.setAttribute(name, ''); else this.attributes.delete(name); }
  append(...nodes) { this.children.push(...this.adopt(nodes)); }
  appendChild(node) { this.children.push(...this.adopt([node])); return node; }
  addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
  /** A click on a disabled control does nothing, as in a browser. */
  async fire(type) {
    if (type === 'click' && this.disabled) return;
    await this.runHandlers(type);
  }
  /** Run the handlers themselves, for a check of what they refuse. */
  async runHandlers(type) {
    const handlers = [];
    for (let node = this; node; node = node._up) handlers.push(...(node.listeners[type] || []));
    await Promise.all(handlers.map(listener => listener({ target: this, preventDefault() {} })));
    // As in a browser, a click on a submit button submits its form.
    if (type === 'click' && this.tagName === 'BUTTON' && this.getAttribute('type') === 'submit') await this.closest('form').fire('submit');
    await flush();
  }
  focus() { this.focused = true; }
  click() {}
  scrollIntoView() { scrollLog.push(`into:${this.id}`); }
  descendants() { return this.children.flatMap(child => child instanceof FakeElement ? [child, ...child.descendants()] : []); }
  matches(selector) {
    const tag = selector.match(/^[a-z]+/)?.[0];
    if (tag && this.tagName !== tag.toUpperCase()) return false;
    if (![...selector.matchAll(/\.([\w-]+)/g)].every(([, name]) => this.classList.contains(name))) return false;
    return [...selector.matchAll(/\[([\w-]+)="([^"]*)"\]/g)]
      .every(([, name, value]) => String(this[name] ?? this.getAttribute(name)) === value);
  }
  querySelectorAll(selector) { return this.descendants().filter(element => element.matches(selector)); }
  /**
   * The element of the page with this ID, as document.getElementById finds it. One walk of the page notes every
   * ID; an element counts for as long as it stands in the page under its ID, else the page is walked again.
   */
  byId(id) {
    const inPage = node => node === this || Boolean(node?._up?.children.includes(node) && inPage(node._up));
    const found = this._byId?.get(id);
    if (found?.id === id && inPage(found)) return found;
    FakeElement.walks++;
    // The first element with an ID is the one that counts.
    this._byId = new Map(this.descendants().reverse().filter(item => item.id).map(item => [item.id, item]));
    return this._byId.get(id) || null;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function parseOptions() {
  const html = OPTIONS_HTML.slice(OPTIONS_HTML.indexOf('<body'), OPTIONS_HTML.indexOf('</body>'));
  const root = new FakeElement('body');
  const stack = [root];
  for (const [, closing, tag, rawAttributes, text] of html.matchAll(/<(\/?)([a-zA-Z0-9]+)([^>]*)>|([^<]+)/g)) {
    const parent = stack.at(-1);
    if (text !== undefined) { if (text.trim()) parent._text += text.trim(); continue; }
    if (closing) { stack.pop(); continue; }
    const attributes = Object.fromEntries([...rawAttributes.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)]
      .map(([, name, value]) => [name, value ?? '']));
    const element = new FakeElement(tag, attributes);
    parent.append(element);
    if (!['meta', 'link', 'img', 'input', 'br'].includes(tag.toLowerCase())) stack.push(element);
  }
  return root;
}

async function openOptions({
  sync = { provider: 'openai' }, run = null, usage = {},
  catalogError = null, connectionError = null, models = ['gpt-6'], storedLocal = {},
  catalogResponse = null, connectionResponse = null, savedSettingsResponse = null, saveSecretsResponse = null,
  permissions = undefined, rules = [], initialHash = '', syncGetHook = null, syncSetHook = null, localGetHook = null, localSetHook = null, syncRemoveFails = false,
  realRules = null, confirmAnswer = true, confirmPrompts = [], commands = undefined,
  bootFails = false, privateAccess = undefined
} = {}) {
  scrollLog.length = 0;
  const root = parseOptions();
  const local = { ...storedLocal, ...(run ? { foldnex_last_run: run } : {}),
    ...(realRules ? { foldnex_learning_schema_version: 2, foldnex_learned_rules: realRules } : {}) };
  const storageListeners = [];
  const documentListeners = {};
  const windowListeners = {};
  const location = { hash: initialHash, pathname: '/options/options.html', search: '' };
  const requests = [];
  const catalogRequests = [];
  const openedTabs = [];
  const sent = [];
  let settingsReads = 0;
  const warnings = [];
  let summary = usage;
  const emitStorage = async (key, value, areaName) => {
    storageListeners.forEach(listener => listener({ [key]: { newValue: value } }, areaName));
    await flush();
  };
  const makeArea = (store, areaName) => ({
    async get(keys) {
      if (areaName === 'sync') await syncGetHook?.(keys);
      else await localGetHook?.([].concat(keys));
      return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(key => key in store).map(key => [key, store[key]]));
    },
    async set(values) { await (areaName === 'sync' ? syncSetHook : localSetHook)?.(values); Object.assign(store, values); for (const [key, value] of Object.entries(values)) await emitStorage(key, value, areaName); },
    async remove(keys) {
      if (areaName === 'sync' && syncRemoveFails) throw new Error('synthetic remove failure');
      for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key];
    }
  });
  const syncArea = makeArea(sync, 'sync');
  const localArea = makeArea(local, 'local');
  const context = vm.createContext({
    ...imported(ai),
    ...imported(policy),
    MAX_RULE_CATEGORY_LENGTH,
    ...imported(settingsStore),
    describeCommand,
    describeQualityCode, normaliseQuality,
    ...imported(behaviour),
    ...imported(resultText),
    URL, Blob, AbortController,
    // The page's own chrome lives in this context, not in the test's realm.
    requestProviderHostAccess: (provider, baseUrl) => ai.requestProviderHostAccess(provider, baseUrl, permissions),
    hasProviderHostAccess: (provider, baseUrl) => ai.hasProviderHostAccess(provider, baseUrl, permissions),
    enforcePlan,
    PROVIDER_USAGE_KEY,
    readProviderUsageSummary: async () => summary,
    clearProviderUsage: async () => { summary = {}; },
    ...imported(runRecords),
    // The real one, on this page's storage.
    clearRunRecord: async () => {
      const saved = globalThis.chrome;
      globalThis.chrome = { storage: { local: localArea } };
      try { await runRecords.clearRunRecord(); } finally { globalThis.chrome = saved; }
    },
    loadSavedSettings: async () => savedSettingsResponse
      ? savedSettingsResponse(++settingsReads, { ...sync, ...local })
      : { ...sync, ...local },
    // The settings lock itself is covered in settings.test.js.
    saveEngineChoice: async (values, { onUnrecorded } = {}) => {
      await syncArea.set(values);
      if (values.provider) await localArea.set({ [ENGINE_HERE_KEY]: { provider: values.provider, groupingStrategy: sync.groupingStrategy || 'task' } }).catch(onUnrecorded);
    },
    saveGroupingStrategy: async (groupingStrategy, { onUnrecorded } = {}) => {
      await syncArea.set({ groupingStrategy });
      await localArea.set({ [ENGINE_HERE_KEY]: { provider: local[ENGINE_HERE_KEY]?.provider || sync.provider, groupingStrategy } }).catch(onUnrecorded);
    },
    readEngineChoice: async () => ({
      ...await syncArea.get(['provider', 'groupingStrategy']), [ENGINE_HERE_KEY]: undefined, ...await localArea.get(ENGINE_HERE_KEY)
    }),
    saveProviderSecrets: async values => {
      if (saveSecretsResponse) await saveSecretsResponse(values);
      Object.assign(local, values);
    },
    labelTabsWithAI: async () => { throw new Error('Settings must not send a label request'); },
    planWindowWithCloud: async (tabs, limit, settings) => {
      requests.push({ tabs, limit, settings });
      if (connectionResponse) return connectionResponse({ tabs, limit, settings }, requests.length);
      if (connectionError) throw connectionError instanceof Error ? connectionError : new Error(connectionError);
      return { json: { folders: [{ name: 'Project', ids: [0, 1] }] } };
    },
    listProviderModels: async (provider, context) => {
      const request = { provider, ...context };
      catalogRequests.push(request);
      if (catalogResponse) return catalogResponse(request, catalogRequests.length);
      if (catalogError) throw catalogError instanceof Error ? catalogError : new Error(catalogError);
      return models;
    },
    LearningCache: realRules ? RealLearningCache : Object.create(RealLearningCache, { getStoredRules: { value: async () => rules } }),
    ExactResultCache: realRules ? ExactResultCache : { clear: async () => {} },
    chrome: {
      storage: { sync: syncArea, local: localArea, onChanged: { addListener: listener => storageListeners.push(listener) } },
      runtime: {
        getManifest: () => ({ version: '0.0.0', commands: MANIFEST_COMMANDS }),
        async sendMessage(message) { sent.push(message); return { ok: true }; }
      },
      ...(commands === undefined ? {} : { commands: { async getAll() { if (commands instanceof Error) throw commands; return commands; } } }),
      tabs: { async create(details) { openedTabs.push(details.url); } },
      ...(privateAccess === undefined ? {} : { extension: { isAllowedIncognitoAccess: async () => privateAccess } }),
      ...(permissions ? { permissions } : {})
    },
    document: {
      visibilityState: 'hidden',
      getElementById: id => root.byId(id),
      querySelectorAll: selector => root.querySelectorAll(selector),
      querySelector: selector => root.querySelector(selector),
      createElement: tag => new FakeElement(tag),
      createDocumentFragment: () => new FakeElement('fragment'),
      createTextNode: text => ({ textContent: text }),
      addEventListener(type, listener) { (documentListeners[type] ||= []).push(listener); }
    },
    window: {
      matchMedia: () => ({ matches: true }),
      addEventListener(type, listener) { (windowListeners[type] ||= []).push(listener); },
      scrollTo() { scrollLog.push('window-top'); }
    },
    location,
    history: { replaceState() { location.hash = ''; } },
    requestAnimationFrame: callback => callback(),
    setTimeout: () => 0,
    clearTimeout() {},
    clearInterval() {},
    confirm: text => { confirmPrompts.push(text); return confirmAnswer; },
    console: { warn: (...args) => warnings.push(args) }
  });
  if (realRules) globalThis.chrome = context.chrome;
  vm.runInContext(OPTIONS_SCRIPT, context, { filename: 'options/options.js' });
  await Promise.all((documentListeners.DOMContentLoaded || []).map(listener => listener()));
  await flush();
  if (bootFails) assert.equal(warnings.length, 1, 'the failed first read is logged');
  else assert.deepEqual(warnings, [], 'settings initialization should succeed');
  return {
    root, sync, local, requests, scrollLog, catalogRequests, openedTabs, sent,
    byId: id => context.document.getElementById(id),
    async navigateHash(hash) {
      if (location.hash === hash) return;
      location.hash = hash;
      for (const listener of windowListeners.hashchange || []) listener();
      await flush();
      await flush();
    },
    async externalRules(rules) { local[RULES_KEY] = rules; await emitStorage(RULES_KEY, rules, 'local'); },
    async updateSync(values) { await syncArea.set(values); },
    async updateLocal(values) { await context.chrome.storage.local.set(values); },
    async updateRun(value) { local.foldnex_last_run = value; await emitStorage('foldnex_last_run', value, 'local'); },
    async updateUsage(value) { summary = value; await emitStorage(PROVIDER_USAGE_KEY, value, 'local'); },
    async selectProvider(provider) {
      const radios = root.querySelectorAll('input[name="providerSelect"]');
      radios.forEach(radio => { radio.checked = radio.value === provider; });
      await radios.find(radio => radio.value === provider).fire('change');
    }
  };
}

test('the OpenAI connection test honours the current Priority switch, including an unsaved OFF value', async () => {
  const options = await openOptions({ sync: { provider: 'openai', openaiPriority: true } });
  options.byId('compatibleApiKey').value = 'test-only-key';
  options.byId('prefOpenaiPriority').checked = false;
  await options.byId('btnTestCompatible').fire('click');
  assert.equal(options.requests.length, 1);
  assert.deepEqual([...options.requests[0].tabs].map(tab => tab.title), ['Project plan', 'Project notes'], 'one plan request on the two synthetic tabs');
  assert.equal(options.requests[0].settings.openaiPriority, false);
  assert.equal(options.sync.openaiPriority, true, 'the request uses the displayed control');
  options.byId('prefOpenaiPriority').checked = true;
  await options.byId('btnTestCompatible').fire('click');
  assert.equal(options.requests[1].settings.openaiPriority, true);
});

test('records of removed engines and pipelines are not explained, and only their own numbers show', async () => {
  const older = { provider: 'gemini_nano', source: 'nano', strategy: 'task', tabsGrouped: 23, groupsCreated: 8, modelCalls: { label: 1, naming: 0, consolidation: 0 } };
  const options = await openOptions({ run: older });
  const read = () => ['diagSource', 'diagTokens', 'diagReasoning', 'diagReasoningTokens'].map(id => options.byId(id).textContent);
  assert.equal(options.byId('diagEngine').textContent, 'An engine Foldnex no longer offers');
  assert.equal(options.byId('diagOutcome').textContent, '23 tabs in 8 groups');
  assert.deepEqual(read(), ['Older record: details not shown', 'Not recorded', 'Not recorded', 'Not recorded']);
  await options.updateRun({ ...older, provider: 'openai', source: 'cloud', model: 'gpt-6', promptTokens: 1200, completionTokens: 25, reasoningTokens: 15, reasoningEffort: 'low' });
  assert.equal(options.byId('diagEngine').textContent, 'OpenAI · gpt-6');
  assert.deepEqual(read(), ['Older record: details not shown', '1,200 in · 25 out · 0 cached', 'Low', '15']);
});

test('the stand-in page is walked once for its IDs, and never gives an element that has left it', async () => {
  const { byId } = await openOptions();
  const list = byId('rulesNoticeList');
  const walks = FakeElement.walks;
  for (let i = 0; i < 100; i++) assert.equal(byId('rulesNoticeList'), list);
  assert.equal(FakeElement.walks, walks);
  assert.equal(byId('addedLater'), null);
  const added = new FakeElement('span', { id: 'addedLater' });
  list.append(added);
  assert.equal(byId('addedLater'), added);
  list.textContent = '';
  assert.equal(byId('addedLater'), null);
});

test('minor 2: diagnostics show a plan run as a model run', async () => {
  const run = {
    provider: 'openai', source: 'cloud-plan', strategy: 'task', model: 'gpt-6-luna',
    modelCalls: { plan: 1 },
    promptTokens: 9000, completionTokens: 140, reasoningTokens: 0, reasoningEffort: 'none', latencyMs: 2340
  };
  const options = await openOptions({ run });
  assert.equal(options.byId('diagSource').textContent, 'New plan from the engine');
  assert.equal(options.byId('diagTokens').textContent, '9,000 in · 140 out · 0 cached');
  assert.equal(options.byId('diagLatency').textContent, '2.3 s');
  assert.equal(options.byId('diagReasoning').textContent, 'None');
  // A late plan: the request went out, its usage arrives with the answer.
  await options.updateRun({ ...run, source: 'plan-pending', promptTokens: 0, completionTokens: 0, reasoningTokens: null });
  assert.match(options.byId('diagSource').textContent, /engine’s plan is late/);
  assert.match(options.byId('diagTokens').textContent, /^Not reported yet/);
  // The answer came, but the provider reported no usage with it.
  await options.updateRun({ ...run, source: 'plan-pending', promptTokens: 0, completionTokens: 0, reasoningTokens: null, usageReported: false, providerLatencyMs: 7200 });
  assert.equal(options.byId('diagTokens').textContent, 'Not reported by the provider');
  // It ended without a plan: the record says so, with the reason.
  await options.updateRun({ ...run, source: 'plan-failed', promptTokens: 0, completionTokens: 0, reasoningTokens: null, fallbackCode: 'quota' });
  assert.equal(options.byId('diagSource').textContent, 'Local grouping, because the late plan failed');
  assert.equal(options.byId('diagTokens').textContent, 'Not reported by the provider');
  assert.equal(options.byId('diagFallback').textContent, 'Used local grouping instead: The provider reported that a rate limit, a quota or the credit is used up');
  await options.updateRun({ ...run, source: 'plan-failed', fallbackCode: null });
  assert.equal(options.byId('diagFallback').textContent, 'Used local grouping instead: The reason was not recorded');
  // Chrome refused the local groups as well.
  await options.updateRun({ ...run, source: 'offline-fallback', outcome: 'failed', fallbackCode: 'timeout' });
  assert.equal(options.byId('diagFallback').textContent, 'Tried local grouping instead: The provider took too long');
});

test('a cleanup that Chrome applied in part or refused does not read as a normal result', async () => {
  const run = { provider: 'offline', strategy: 'task', source: 'offline', outcome: 'complete', tabsGrouped: 1200, groupsCreated: 5, groupsAttempted: 5, duplicateTabsClosed: 1, groupLimit: 30 };
  const options = await openOptions({ run });
  const outcome = async values => { await options.updateRun({ ...run, ...values }); return options.byId('diagOutcome').textContent; };
  assert.equal(options.byId('diagOutcome').textContent, '1,200 tabs in 5 groups · 1 duplicate closed');
  assert.equal(await outcome({ outcome: 'partial', tabsGrouped: 12, groupsCreated: 2, duplicateTabsClosed: 0 }), 'Chrome applied 2 of 5 groups · 12 tabs in 2 groups');
  assert.equal(await outcome({ outcome: 'partial', tabsGrouped: 12 }), 'Chrome applied only part of the changes · 12 tabs in 5 groups · 1 duplicate closed',
    'every group is there, but a name or an ungrouping was refused');
  assert.equal(await outcome({ outcome: 'failed', tabsGrouped: 0, groupsCreated: 0 }), 'Chrome applied none of 5 groups · 1 duplicate closed');
  assert.equal(await outcome({ source: 'plan-offer', outcome: 'failed', tabsGrouped: 0, groupsCreated: 0, duplicateTabsClosed: 0 }), 'Chrome applied none of 5 groups');
  assert.equal(options.byId('diagSource').textContent, 'A late plan that you chose to apply');
  assert.equal(await outcome({ source: 'kept-changes', outcome: 'unchanged', groupsCreated: 0, tabsUnplaced: 2, duplicateTabsClosed: 0 }), 'No changes to the groups · 2 tabs left ungrouped');
  assert.equal(await outcome({ source: 'duplicates-only', groupsCreated: 0, tabsGrouped: 0, duplicateTabsClosed: 3 }), '3 duplicates closed');
  assert.equal(options.byId('diagEngine').textContent, 'Not used');
  assert.equal(options.byId('diagSource').textContent, 'Closed duplicates only');
});

test('provider usage updates after late replies independently of Last cleanup and clears separately', async () => {
  const options = await openOptions({ run: { provider: 'openai', source: 'label-cache', strategy: 'task' } });
  const sourceBefore = options.byId('diagSource').textContent;
  await options.updateUsage({
    calls: 3, promptTokens: 400, completionTokens: 50, totalTokens: 450,
    cachedTokens: 200, cacheWriteTokens: 20, reasoningTokens: 10, unknownUsageCalls: 1,
    byProvider: { openai: { calls: 2 }, 'private-title-URL-key': { calls: 1 } }
  });
  assert.equal(options.byId('usageRequests').textContent, '3');
  assert.equal(options.byId('usageTokens').textContent, '400 in · 50 out · 450 total');
  assert.equal(options.byId('usageCache').textContent, '200 read · 20 written');
  assert.equal(options.byId('usageCoverage').textContent, '1 request without token usage');
  assert.equal(options.byId('usageProviders').textContent, 'OpenAI: 2 · Other provider: 1');
  assert.equal(options.byId('diagSource').textContent, sourceBefore);
  await options.byId('btnClearProviderUsage').fire('click');
  assert.equal(options.byId('usageRequests').textContent, '0');
  assert.equal(options.byId('diagSource').textContent, sourceBefore);
});

test('the engine chooser lists all eight cloud engines in one group, in name order', async () => {
  const options = await openOptions({ sync: { provider: 'offline' } });
  const list = options.byId('providerList');
  const values = node => node.descendants().filter(item => item.tagName === 'INPUT' && item.name === 'providerSelect').map(radio => radio.value);
  const cloud = ['anthropic', 'cerebras', 'deepseek', 'gemini_api', 'groq', 'openai', 'openrouter', 'xai'];
  assert.deepEqual(values(list), ['offline', ...cloud, 'ollama']);
  assert.deepEqual(cloud.map(id => ai.PROVIDER_CATALOG[id].name),
    ['Anthropic · Claude', 'Cerebras', 'DeepSeek', 'Google Gemini', 'Groq', 'OpenAI', 'OpenRouter', 'xAI · Grok']);
  const group = list.children.find(section => values(section).includes('openai'));
  assert.deepEqual(values(group), cloud);
  assert.deepEqual(list.descendants().filter(node => ['DETAILS', 'SUMMARY'].includes(node.tagName)), []);
  assert.doesNotMatch(list.descendants().map(node => node.textContent).join(' '), /legacy/i);
  assert.doesNotMatch(OPTIONS_HTML, /legacy/i);
});

test('a saved Groq engine is shown like OpenAI and can be changed from the keyboard', async () => {
  const openai = await openOptions({ sync: { provider: 'openai' }, storedLocal: { openaiApiKey: 'synthetic-key' } });
  const options = await openOptions({ sync: { provider: 'groq' }, storedLocal: { groqApiKey: 'synthetic-key', xaiApiKey: 'synthetic-xai-key' } });
  assert.equal(options.byId('providerSelectorName').textContent, 'Groq');
  assert.equal(options.byId('providerSelectorMode').textContent, openai.byId('providerSelectorMode').textContent);
  assert.equal(options.byId('providerList').getAttribute('aria-hidden'), null);
  const radios = options.root.querySelectorAll('input[name="providerSelect"]');
  assert.equal(radios.find(item => item.value === 'groq').checked, true);
  // An arrow key only marks a row; the button makes it the engine in use.
  const key = type => options.byId('providerList').listeners[type].forEach(listener => listener({ key: 'ArrowDown' }));
  const radio = radios.find(item => item.value === 'xai');
  key('keydown');
  radios.forEach(item => { item.checked = item === radio; });
  await radio.fire('change');
  key('keyup');
  assert.equal(options.sync.provider, 'groq');
  await options.byId('btnUseEngine').fire('click');
  assert.equal(options.sync.provider, 'xai');
  assert.equal(options.local.groqApiKey, 'synthetic-key');
});

test('a saved Ollama address on another computer is shown as not used, and stays until the person changes it', async () => {
  const options = await openOptions({ sync: { provider: 'ollama', ollamaBaseUrl: 'https://ollama.example.com/v1' } });
  assert.match(options.byId('compatibleBaseUrlNote').textContent, /saved address is not used.*runs locally/);
  assert.equal(options.byId('ollamaBaseUrl').value, 'https://ollama.example.com/v1');
  assert.doesNotMatch(options.byId('providerSelectorDescription').textContent, /Local/);
  assert.equal(options.byId('compatibleBaseUrlNote').classList.contains('hidden'), false);
  assert.equal(options.sync.ollamaBaseUrl, 'https://ollama.example.com/v1');
});

test('Settings offers no Gemini Nano engine, describes Offline smart mode plainly and keeps the model memory setting for Ollama', async () => {
  const pageText = element => [element.textContent, ...element.descendants().map(child => child.textContent)].join(' ');
  const options = await openOptions({ sync: { provider: 'gemini_nano', backgroundPrep: true } });
  const engines = options.root.querySelectorAll('input[name="providerSelect"]').map(radio => radio.value);
  assert.ok(engines.includes('offline'));
  assert.equal(engines.includes('gemini_nano'), false);
  assert.equal(options.root.querySelectorAll('input[name="providerSelect"]').find(radio => radio.checked)?.value, 'offline', 'a stale engine shows as Offline smart mode');
  for (const id of ['panel-nano-details', 'btnRecheckNano', 'nanoStatusText', 'prefBackgroundPrep', 'modelMemoryRow', 'btnFreeModelMemory', 'autoGroupPrepNote']) {
    assert.equal(options.byId(id), null, id);
  }
  const text = pageText(options.root);
  assert.doesNotMatch(text, /Nano|on-device Gemini|Prompt API|chrome:\/\/on-device-internals|background preparation/i);
  assert.doesNotMatch(pageText(options.byId('panel-offline-details')), /\u2014/, 'no em dashes');
  assert.equal(options.byId('offlineSummary').textContent, 'Groups tabs on this device from their titles, words from their addresses and a small word table built into Foldnex. Nothing is sent.');
  assert.equal(options.byId('onDeviceSettings').classList.contains('hidden'), true);

  const ollama = await openOptions({ sync: { provider: 'ollama', modelUnloadAfter: '15m' } });
  assert.equal(ollama.byId('onDeviceSettings').classList.contains('hidden'), false);
  assert.equal(ollama.byId('prefModelUnloadAfter').value, '15m');
  await ollama.selectProvider('openai');
  assert.equal(ollama.byId('onDeviceSettings').classList.contains('hidden'), true);
});

test('model catalog and connection test errors never render echoed API credentials', async () => {
  const secret = 'synthetic-provider-echoed-key';
  const error = `HTTP 401: Incorrect API key provided: ${secret}`;
  const openai = await openOptions({ catalogError: error, connectionError: error, storedLocal: { openaiApiKey: 'synthetic-key' } });
  assert.equal(openai.byId('compatibleModelsStatus').textContent, 'API key missing or rejected. Check the key.');
  assert.doesNotMatch(openai.byId('compatibleModelsStatus').textContent, /synthetic-provider-echoed-key/);
  openai.byId('compatibleApiKey').value = secret;
  await openai.byId('btnTestCompatible').fire('click');
  assert.equal(openai.byId('toast').textContent, 'API key missing or rejected. Check the key.');
  assert.doesNotMatch(openai.byId('toast').textContent, /synthetic-provider-echoed-key/);

  const gemini = await openOptions({ sync: { provider: 'gemini_api' }, catalogError: `Provider body: ${secret}`, storedLocal: { geminiApiKey: 'synthetic-key' } });
  assert.equal(gemini.byId('compatibleModelsStatus').textContent, 'Model catalogue request failed. Check the model and provider status.');
  assert.doesNotMatch(gemini.byId('compatibleModelsStatus').textContent, /synthetic-provider-echoed-key/);
});

test('Settings names a failure as a cleanup does: a bad Gemini key, used-up credit, a refusing or absent Ollama, missing access', async () => {
  const failure = (status, message, extra = {}) => Object.assign(new Error(message), { status }, extra);
  const badKey = failure(400, 'HTTP 400: API key not valid. Please pass a valid API key.');
  const gemini = await openOptions({ sync: { provider: 'gemini_api' }, catalogError: badKey, connectionError: badKey, storedLocal: { geminiApiKey: 'synthetic-key' } });
  assert.equal(gemini.byId('compatibleModelsStatus').textContent, 'API key missing or rejected. Check the key.');
  await gemini.byId('btnTestCompatible').fire('click');
  assert.equal(gemini.byId('compatibleTestStatus').textContent, 'Test failed. API key missing or rejected. Check the key.');

  const cases = [
    ['deepseek', failure(402, 'HTTP 402: synthetic'), /credit of your provider account is used up/],
    ['openai', failure(403, 'HTTP 403: synthetic'), /^This account cannot access the selected model\.$/],
    ['gemini_api', failure(403, 'HTTP 403: synthetic'), /^Google refused access\. Check the key, its permissions and the account's billing\.$/],
    ['openai', new TypeError('Failed to fetch'), /^The provider could not be reached/],
    ['openai', Object.assign(new Error('synthetic'), { code: 'permission' }), /^Allow access to api\.openai\.com first/],
    ['ollama', failure(403, 'HTTP 403: synthetic', { code: 'origin' }), /^Ollama refused the extension\. Start it with OLLAMA_ORIGINS=chrome-extension:\/\/\* and try again\.$/],
    ['ollama', new TypeError('Failed to fetch'), /^Ollama could not be reached.*OLLAMA_ORIGINS/]
  ];
  for (const [provider, catalogError, words] of cases) {
    const options = await openOptions({ sync: { provider }, catalogError, storedLocal: { [`${provider === 'gemini_api' ? 'gemini' : provider}ApiKey`]: 'synthetic-key' } });
    assert.match(options.byId('compatibleModelsStatus').textContent, words, provider);
  }
});

test('Gemini asks Chrome for its host on Test and Save, and a refusal sends no test and is said beside the button', async () => {
  const asked = [];
  let grant = false;
  const permissions = { request(query) { asked.push(query.origins[0]); return Promise.resolve(grant); }, async contains() { return grant; } };
  const options = await openOptions({ sync: { provider: 'gemini_api' }, permissions });
  options.byId('compatibleApiKey').value = 'synthetic-key';
  const testing = options.byId('btnTestCompatible').fire('click');
  assert.deepEqual(asked, ['https://generativelanguage.googleapis.com/*'], 'asked inside the click');
  await testing;
  assert.equal(options.requests.length, 0);
  assert.match(options.byId('compatibleTestStatus').textContent, /^Test not run\. Chrome did not allow access to generativelanguage\.googleapis\.com/);
  await options.byId('btnSaveCompatible').fire('click');
  assert.equal(asked.length, 2);
  assert.equal(options.local.geminiApiKey, 'synthetic-key', 'the key is saved either way');
  assert.match(options.byId('compatibleSaveStatus').textContent, /^Saved, but Chrome did not allow access/);
  grant = true;
  await options.byId('btnTestCompatible').fire('click');
  assert.equal(options.requests.length, 1);
});

test('a new grant loads the models that were refused before it, and the status word follows', async () => {
  const added = [];
  let grant = false;
  const permissions = {
    request: () => Promise.resolve(grant), async contains() { return grant; },
    onAdded: { addListener: listener => added.push(listener) }, onRemoved: { addListener() {} }
  };
  const options = await openOptions({
    permissions, storedLocal: { openaiApiKey: 'synthetic-key' },
    catalogResponse: async () => { if (!grant) throw Object.assign(new Error('synthetic'), { code: 'permission' }); return ['gpt-6']; }
  });
  assert.equal(options.byId('figEngineStatus').textContent, 'Access needed');
  assert.match(options.byId('compatibleModelsStatus').textContent, /^Allow access to api\.openai\.com first/);
  grant = true;
  for (const listener of added) listener();
  await flush();
  await flush();
  assert.equal(options.byId('figEngineStatus').textContent, 'Configured');
  assert.deepEqual(options.byId('compatibleModelOptions').children.map(option => option.value), ['', 'gpt-6']);
});

test('the Ollama address is checked and completed before Save, and a token never goes to another server', async () => {
  const asked = [];
  const permissions = { request(query) { asked.push(query.origins[0]); return Promise.resolve(true); }, async contains() { return true; } };
  const options = await openOptions({ sync: { provider: 'ollama' }, storedLocal: { ollamaApiKey: 'synthetic-token' }, permissions });
  const field = options.byId('ollamaBaseUrl');
  const edit = async value => { field.value = value; await field.fire('input'); await field.fire('change'); };
  const save = () => options.byId('btnSaveCompatible').fire('click');
  assert.equal(field.value, 'http://localhost:11434/v1');
  assert.equal(options.byId('ollamaAddressSection').classList.contains('hidden'), false);

  await edit('https://ollama.example.com/v1');
  assert.equal(options.catalogRequests.at(-1).apiKey, '', 'the token of the saved server leaves the form with its address');
  for (const refused of ['https://ollama.example.com/v1', 'http://user:word@localhost:11434/v1', 'localhost:11434']) {
    await edit(refused);
    await save();
    assert.equal(options.sync.ollamaBaseUrl, undefined, refused);
    assert.match(options.byId('compatibleSaveStatus').textContent, /^Use an address on this computer/, refused);
  }
  assert.equal(options.local.ollamaApiKey, 'synthetic-token');

  await edit('http://localhost:11434/v1');
  assert.equal(options.byId('compatibleApiKey').value, 'synthetic-token', 'back at its own server the token returns');

  asked.length = 0;
  await edit('http://127.0.0.1:8080');
  assert.match(options.byId('compatibleBaseUrlNote').textContent, /saved token is for http:\/\/localhost:11434,/);
  assert.equal(options.catalogRequests.at(-1).apiKey, '');
  await save();
  assert.equal(options.sync.ollamaBaseUrl, 'http://127.0.0.1:8080/v1');
  assert.equal(options.local.ollamaApiKey, '');
  assert.equal(options.byId('compatibleBaseUrlNote').classList.contains('hidden'), true);
  assert.deepEqual(asked, [], 'Chrome can be asked only about the address in the manifest');

  await options.byId('btnDefaultOllamaAddress').fire('click');
  assert.equal(field.value, 'http://localhost:11434/v1');
  assert.equal(options.byId('compatibleSaveStatus').textContent, 'Not saved.');
  await save();
  assert.equal(options.sync.ollamaBaseUrl, 'http://localhost:11434/v1');
  assert.deepEqual(asked, ['http://localhost:11434/*']);

  await options.selectProvider('groq');
  assert.equal(options.byId('ollamaAddressSection').classList.contains('hidden'), true, 'no other engine has an address to edit');
});

const OLLAMA_ALLOWED = { request: () => Promise.resolve(true), async contains() { return true; } };
/** Settings with an Ollama at port 11434 and its token, and the actions that the token tests share. */
async function openOllama({ token = 'synthetic-token', address = 'http://localhost:11434/v1', ...rest } = {}) {
  const options = await openOptions({
    sync: { provider: 'ollama', ollamaBaseUrl: address }, storedLocal: { ollamaApiKey: token }, permissions: OLLAMA_ALLOWED, ...rest
  });
  const edit = async (id, value) => {
    const field = options.byId(id);
    field.value = value;
    await field.fire('input');
    await field.fire('change');
  };
  const listed = () => { const { baseUrl, apiKey } = options.catalogRequests.at(-1); return [baseUrl, apiKey]; };
  return { options, edit, listed, save: () => options.byId('btnSaveCompatible').fire('click') };
}

test('a saved Ollama token leaves the form when Sync brings the address of another server, and returns with its own', async () => {
  const { options, listed } = await openOllama();
  const refresh = () => options.byId('btnRefreshCompatibleModels').fire('click');
  await options.updateSync({ ollamaBaseUrl: 'http://localhost:9999/v1' });
  await refresh();
  assert.deepEqual(listed(), ['http://localhost:9999/v1', '']);
  assert.match(options.byId('compatibleBaseUrlNote').textContent, /saved token is for http:\/\/localhost:11434,/);
  await options.updateSync({ ollamaBaseUrl: 'http://localhost:11434/v1' });
  await refresh();
  assert.deepEqual(listed(), ['http://localhost:11434/v1', 'synthetic-token']);
  assert.equal(options.byId('compatibleBaseUrlNote').textContent, '');
});

test('the same host with another scheme is another server for the Ollama token', async () => {
  const { options, edit, listed, save } = await openOllama({ address: 'http://localhost/v1' });
  await edit('ollamaBaseUrl', 'https://localhost/v1');
  assert.deepEqual(listed(), ['https://localhost/v1', '']);
  await save();
  assert.equal(options.local.ollamaApiKey, '');
});

test('a token typed for a new Ollama address is saved for that server, also when it is the same text', async () => {
  const { options, edit, save } = await openOllama();
  await edit('ollamaBaseUrl', 'http://127.0.0.1:11434/v1');
  assert.equal(options.byId('compatibleApiKey').value, '');
  await edit('compatibleApiKey', 'synthetic-token');
  await save();
  assert.equal(options.byId('compatibleSaveStatus').textContent, 'Saved.');
  assert.deepEqual([options.sync.ollamaBaseUrl, options.local.ollamaApiKey, options.local.ollamaTokenServer],
    ['http://127.0.0.1:11434/v1', 'synthetic-token', 'http://127.0.0.1:11434']);
});

test('a new token is not used for the old Ollama address when the new address could not be saved', async () => {
  let refuse = false;
  const { options, edit, save } = await openOllama({ syncSetHook: () => { if (refuse) throw new Error('synthetic refusal'); } });
  await edit('ollamaBaseUrl', 'http://127.0.0.1:8080/v1');
  await edit('compatibleApiKey', 'synthetic-new-token');
  refuse = true;
  await save();
  assert.equal(options.byId('compatibleSaveStatus').textContent, 'Could not save. Try again.');
  assert.equal(options.sync.ollamaBaseUrl, 'http://localhost:11434/v1');
  assert.equal(ai.engineSettings({ ...options.sync, ...options.local }).apiKey, '');
  refuse = false;
  await save();
  assert.equal(ai.engineSettings({ ...options.sync, ...options.local }).apiKey, 'synthetic-new-token');
});

test('a connection test stops when the Ollama address changes while Chrome asks for access', async () => {
  let answer;
  const permissions = { ...OLLAMA_ALLOWED, request: () => new Promise(resolve => { answer = resolve; }) };
  const { options } = await openOllama({ permissions });
  const testing = options.byId('btnTestCompatible').fire('click');
  await flush();
  await options.updateSync({ ollamaBaseUrl: 'http://127.0.0.1:9999/v1' });
  answer(true);
  await testing;
  assert.equal(options.requests.length, 0);
  assert.equal(options.byId('btnTestCompatible').disabled, false);
});

test('an Ollama token saved in another window does not enter a form with the address of another server', async () => {
  const { options, edit, listed } = await openOllama({ token: '' });
  await edit('ollamaBaseUrl', 'http://127.0.0.1:8080/v1');
  await options.updateLocal({ ollamaApiKey: 'synthetic-token' });
  await options.byId('btnRefreshCompatibleModels').fire('click');
  assert.deepEqual(listed(), ['http://127.0.0.1:8080/v1', '']);
});

test('a typed Ollama token keeps the address it was typed for when Sync brings another', async () => {
  const { options, edit, listed } = await openOllama();
  await edit('compatibleApiKey', 'synthetic-new-token');
  await options.updateSync({ ollamaBaseUrl: 'http://localhost:9999/v1' });
  await options.byId('btnRefreshCompatibleModels').fire('click');
  assert.deepEqual(listed(), ['http://localhost:11434/v1', 'synthetic-new-token']);
  assert.match(options.byId('compatibleSaveStatus').textContent, /changed elsewhere meanwhile/);
});

test('a strategy chosen in the popup leaves an engine draft open in Settings', async () => {
  const options = await openOptions({
    sync: { provider: 'openai', groupingStrategy: 'site' }, permissions: OLLAMA_ALLOWED,
    storedLocal: { openaiApiKey: 'synthetic-key', [ENGINE_HERE_KEY]: { provider: 'openai', groupingStrategy: 'site' } }
  });
  await options.selectProvider('groq');
  options.byId('compatibleApiKey').value = 'synthetic-groq-key';
  await options.byId('compatibleApiKey').fire('input');
  // The setting and the record of this computer arrive one after the other.
  await options.updateSync({ groupingStrategy: 'task' });
  await options.updateLocal({ [ENGINE_HERE_KEY]: { provider: 'openai', groupingStrategy: 'task' } });
  assert.match(options.byId('pendingEngineNote').textContent, /^Draft, not saved: Groq\. Foldnex keeps using OpenAI /);
  assert.equal(options.byId('pendingEngineNote').classList.contains('hidden'), false);
  await options.byId('btnSaveCompatible').fire('click');
  assert.equal(options.local.groqApiKey, 'synthetic-groq-key');
  assert.equal(options.sync.provider, 'groq');
});

test('full catalog selects show every model independently of the configured text and keep custom models', async () => {
  const models = ['gpt-6-luna', 'gpt-6.1-sol', 'gpt-6-astra', 'another-account-model'];
  const options = await openOptions({ sync: { provider: 'openai', openaiModel: 'gpt-6-luna' }, models, storedLocal: { openaiApiKey: 'synthetic-key' } });
  const picker = options.byId('compatibleModelOptions');
  assert.equal(picker.tagName, 'SELECT');
  assert.deepEqual(picker.children.map(option => option.value), ['', ...models]);
  assert.deepEqual(picker.children.slice(1).map(option => option.textContent), models);
  assert.equal(picker.value, 'gpt-6-luna');
  assert.equal(options.byId('compatibleModel').value, 'gpt-6-luna');
  picker.value = 'gpt-6.1-sol';
  await picker.fire('change');
  assert.equal(options.byId('compatibleModel').value, 'gpt-6.1-sol');
  assert.equal(options.byId('compatibleCustomModel').classList.contains('hidden'), true);
  assert.equal(options.sync.openaiModel, 'gpt-6-luna', 'browsing does not save or change the active model');
  picker.value = '';
  await picker.fire('change');
  assert.equal(options.byId('compatibleCustomModel').classList.contains('hidden'), false);
  options.byId('compatibleModel').value = 'private-deployment-model';
  await options.byId('compatibleModel').fire('input');
  await options.byId('btnSaveCompatible').fire('click');
  assert.equal(options.sync.openaiModel, 'private-deployment-model');
  assert.equal(options.byId('compatibleModel').value, 'private-deployment-model');
  assert.equal(picker.value, '');

  const gemini = await openOptions({ sync: { provider: 'gemini_api', geminiModel: 'custom-gemini-deployment' }, models: ['gemini-flash-a', 'gemini-pro-b'], storedLocal: { geminiApiKey: 'synthetic-key' } });
  assert.equal(gemini.byId('compatibleModelOptions').tagName, 'SELECT');
  assert.deepEqual(gemini.byId('compatibleModelOptions').children.map(option => option.value), ['', 'gemini-flash-a', 'gemini-pro-b']);
  assert.equal(gemini.byId('compatibleModel').value, 'custom-gemini-deployment');
  assert.equal(gemini.byId('compatibleCustomModel').classList.contains('hidden'), false);
  const row = options.root.querySelectorAll('.api-key-row').find(element => element.descendants().some(child => child.id === 'compatibleApiKey'));
  assert.ok(row.descendants().some(child => child.id === 'btnTestCompatible'), 'test is adjacent to its key input');
});

test('committed credential edits fetch fresh catalogs without trusting old account caches', async () => {
  const options = await openOptions({
    storedLocal: { openaiApiKey: 'synthetic-old-account', openaiModelCatalog: { models: ['stale-account-model'], fetchedAt: Date.now() } },
    catalogResponse: async request => request.apiKey === 'synthetic-new-account' ? ['new-account-model'] : ['fresh-old-account-model']
  });
  assert.equal(options.catalogRequests.length, 1);
  assert.deepEqual(options.byId('compatibleModelOptions').children.map(option => option.value), ['', 'fresh-old-account-model']);
  options.byId('compatibleApiKey').value = 'synthetic-new-account';
  await options.byId('compatibleApiKey').fire('input');
  assert.equal(options.catalogRequests.length, 1, 'typing does not issue requests');
  assert.deepEqual(options.byId('compatibleModelOptions').children.map(option => option.value), ['']);
  await options.byId('compatibleApiKey').fire('change');
  assert.equal(options.catalogRequests.length, 2);
  assert.deepEqual(options.byId('compatibleModelOptions').children.map(option => option.value), ['', 'new-account-model']);
  assert.deepEqual(options.catalogRequests.map(request => request.baseUrl), Array(2).fill('https://api.openai.com/v1'), 'a fixed provider keeps its own endpoint');
  assert.equal(options.local.openaiApiKey, 'synthetic-old-account', 'fetching does not save a draft key');
  assert.deepEqual(options.local.openaiModelCatalog.models, ['stale-account-model'], 'catalog results are page-only');
  assert.equal(options.byId('compatibleModel').value, 'gpt-6-luna', 'refreshing does not select another model');
});

test('successful connection tests refresh catalogs and distinguish a catalog failure from grouping success', async () => {
  const options = await openOptions({ storedLocal: { openaiApiKey: 'synthetic-stored-key' }, catalogResponse: async (_request, number) => {
    if (number === 2) throw Object.assign(new Error('HTTP 503: synthetic-private-provider-body'), { status: 503 });
    return number === 1 ? ['initial-model'] : ['refreshed-model', 'another-model'];
  } });
  options.byId('compatibleApiKey').value = 'synthetic-test-key';
  await options.byId('btnTestCompatible').fire('click');
  assert.equal(options.catalogRequests.length, 2);
  assert.equal(options.byId('toast').textContent, 'OpenAI grouping test passed.');
  assert.equal(options.byId('compatibleModelsStatus').textContent, 'Provider returned HTTP 503.');
  assert.deepEqual(options.byId('compatibleModelOptions').children.map(option => option.value), ['', 'initial-model'],
    'a failed refresh of the same connection keeps the last list');
  await options.byId('btnTestCompatible').fire('click');
  assert.equal(options.catalogRequests.length, 3);
  assert.deepEqual(options.byId('compatibleModelOptions').children.map(option => option.value), ['', 'refreshed-model', 'another-model']);
  assert.equal(options.byId('compatibleModel').value, 'gpt-6-luna');

  const gemini = await openOptions({ sync: { provider: 'gemini_api' }, storedLocal: { geminiApiKey: 'synthetic-stored-key' } });
  gemini.byId('compatibleApiKey').value = 'synthetic-gemini-key';
  await gemini.byId('compatibleApiKey').fire('change');
  assert.equal(gemini.catalogRequests.length, 2);
  await gemini.byId('btnTestCompatible').fire('click');
  assert.equal(gemini.catalogRequests.length, 3);
  assert.equal(gemini.byId('toast').textContent, 'Google Gemini grouping test passed.');
});

test('a connection test whose answer leaves no usable folder fails, with one plan request', async () => {
  const options = await openOptions({ connectionResponse: async () => ({ json: { folders: [{ name: 'Imaginary', ids: [999] }] } }) });
  options.byId('compatibleApiKey').value = 'synthetic-test-key';
  await options.byId('btnTestCompatible').fire('click');
  assert.equal(options.requests.length, 1);
  assert.equal(options.byId('toast').textContent, 'Grouping test failed. Check the model and provider status.');
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('late catalogs cannot populate a changed account or provider', async () => {
  for (const change of ['key', 'provider']) {
    const old = deferred();
    const options = await openOptions({ storedLocal: { openaiApiKey: 'synthetic-key', xaiApiKey: 'synthetic-xai-key' }, catalogResponse: async (_request, number) => number === 1 ? old.promise : ['current-scope-model'] });
    if (change === 'provider') await options.selectProvider('xai');
    else {
      const field = options.byId('compatibleApiKey');
      field.value = 'synthetic-new-key';
      await field.fire('input');
      await field.fire('change');
    }
    assert.deepEqual(options.byId('compatibleModelOptions').children.map(option => option.value), ['', 'current-scope-model']);
    old.resolve(['obsolete-account-model']);
    await flush();
    assert.deepEqual(options.byId('compatibleModelOptions').children.map(option => option.value), ['', 'current-scope-model'], change);
    assert.equal(options.byId('btnRefreshCompatibleModels').disabled, false);
  }
});

test('late connection success or failure cannot describe a changed configuration or refresh its catalog', async () => {
  for (const outcome of ['success', 'failure', 'model', 'provider', 'priority']) {
    const result = deferred();
    const options = await openOptions({ connectionResponse: () => result.promise });
    options.byId('compatibleApiKey').value = 'synthetic-original-key';
    const running = options.byId('btnTestCompatible').fire('click');
    await flush();
    if (outcome === 'model') {
      options.byId('compatibleModel').value = 'another-model';
      await options.byId('compatibleModel').fire('input');
    } else if (outcome === 'priority') {
      options.byId('prefOpenaiPriority').checked = false;
      await options.byId('prefOpenaiPriority').fire('change');
    } else if (outcome === 'provider') await options.selectProvider('xai');
    else {
      options.byId('compatibleApiKey').value = 'synthetic-changed-key';
      await options.byId('compatibleApiKey').fire('input');
      await options.byId('compatibleApiKey').fire('change');
    }
    const before = options.catalogRequests.length;
    if (outcome === 'failure') result.reject(new Error('HTTP 401: synthetic-old-secret'));
    else result.resolve({ json: { folders: [{ name: 'Office', ids: [0, 1] }] } });
    await running;
    assert.equal(options.catalogRequests.length, before, outcome);
    assert.doesNotMatch(options.byId('toast').textContent, /grouping test passed|API key missing or rejected|synthetic-old-secret/, outcome);
    assert.equal(options.byId('btnTestCompatible').disabled, false);
    // No outdated test leaves its running text behind.
    assert.equal(options.byId('compatibleTestStatus').textContent,
      ['model', 'priority'].includes(outcome) ? 'Settings changed. Test again.' : '', outcome);
  }
});

test('Test and Save results name the tested model and go when the settings they describe change', async () => {
  const options = await openOptions({ sync: { provider: 'openai', openaiModel: 'gpt-6' }, models: ['gpt-6', 'gpt-6-mini'], storedLocal: { openaiApiKey: 'synthetic-key' } });
  const edits = {
    compatibleModel: ['input', field => { field.value = 'typed-model'; }],
    compatibleModelOptions: ['change', field => { field.value = 'gpt-6-mini'; }],
    prefOpenaiPriority: ['change', field => { field.checked = !field.checked; }],
    compatibleApiKey: ['input', field => { field.value = 'synthetic-other-key'; }]
  };
  for (const [id, [event, edit]] of Object.entries(edits)) {
    await options.byId('btnSaveCompatible').fire('click');
    await options.byId('btnTestCompatible').fire('click');
    assert.ok(options.byId('compatibleTestStatus').textContent.includes(`Test passed: ${options.byId('compatibleModel').value} `), id);
    assert.match(options.byId('compatibleSaveStatus').textContent, /^Saved/, id);
    edit(options.byId(id));
    await options.byId(id).fire(event);
    assert.equal(options.byId('compatibleTestStatus').textContent, '', id);
    // The Priority switch is stored at once; the other fields wait for Save.
    assert.equal(options.byId('compatibleSaveStatus').textContent, id === 'prefOpenaiPriority' ? '' : 'Not saved.', id);
  }
});

test('a key edited while Save still stores the previous one is not reported as saved', async () => {
  const [field, button, status] = ['compatibleApiKey', 'btnSaveCompatible', 'compatibleSaveStatus'];
  for (const [provider, stored] of [['openai', 'openaiApiKey'], ['gemini_api', 'geminiApiKey']]) {
    const save = deferred();
    const options = await openOptions({ sync: { provider }, saveSecretsResponse: () => save.promise });
    options.byId(field).value = 'synthetic-key-one';
    const saving = options.byId(button).fire('click');
    await flush();
    options.byId(field).value = 'synthetic-key-two';
    await options.byId(field).fire('input');
    save.resolve();
    await saving;
    assert.equal(options.local[stored], 'synthetic-key-one', provider);
    assert.equal(options.byId(status).textContent, 'Settings changed. Save again.', provider);
    await options.byId(button).fire('click');
    assert.equal(options.local[stored], 'synthetic-key-two', provider);
    assert.equal(options.byId(status).textContent, 'Saved.', provider);
  }
});

test('provider fields are unavailable during a pending saved-settings load', async () => {
  const saved = deferred();
  const options = await openOptions({ savedSettingsResponse: async (number, values) => number === 2 ? saved.promise : values });
  for (const id of ['compatibleApiKey', 'compatibleModel', 'compatibleModelOptions', 'prefOpenaiPriority',
    'btnSaveCompatible', 'btnTestCompatible']) {
    assert.equal(options.byId(id).disabled, true, id);
  }
  saved.resolve({ openaiApiKey: 'synthetic-loaded-key', openaiModel: 'saved-model' });
  await flush();
  assert.equal(options.byId('compatibleApiKey').disabled, false);
  assert.equal(options.byId('compatibleModel').value, 'saved-model');
});

test('a provider switch during Save cannot pair the original API key with the new provider', async () => {
  const gate = deferred();
  const options = await openOptions({ saveSecretsResponse: () => gate.promise });
  options.byId('compatibleApiKey').value = 'synthetic-openai-key';
  const saving = options.byId('btnSaveCompatible').fire('click');
  await flush();
  await options.selectProvider('xai');
  options.byId('compatibleApiKey').value = 'synthetic-xai-key';
  gate.resolve();
  await saving;
  assert.equal(options.local.openaiApiKey, 'synthetic-openai-key');
  assert.equal(options.sync.openaiBaseUrl, undefined, 'a fixed provider endpoint is never stored');
  assert.equal(options.local.xaiApiKey, undefined, 'the other draft is not saved with it');
  assert.equal(options.byId('compatibleApiKey').value, 'synthetic-xai-key');
  assert.equal(options.sync.openaiModel, 'gpt-6-luna');
  assert.equal(options.sync.provider, 'openai', 'xAI has no saved key, so it is only a draft');
  assert.equal(options.byId('providerSelectorName').textContent, PROVIDER_NAME_XAI);
  assert.equal(options.sync.xaiBaseUrl, undefined, 'switching or typing does not save the other draft');
  assert.equal(options.byId('btnSaveCompatible').textContent, 'Save provider', 'the engine shown now can be saved');
  assert.equal(options.byId('btnSaveCompatible').disabled, false);
});

test('Save ends when the settings are stored, and a form that is still loading stays closed', async () => {
  const save = deferred();
  const load = deferred();
  const list = deferred();
  const options = await openOptions({
    saveSecretsResponse: () => save.promise,
    savedSettingsResponse: async (number, values) => number === 3 ? load.promise : values,
    catalogResponse: async (_request, number) => number === 1 ? ['gpt-6'] : list.promise
  });
  const button = options.byId('btnSaveCompatible');
  options.byId('compatibleApiKey').value = 'synthetic-openai-key';
  const saving = button.fire('click');
  await flush();
  await options.selectProvider('xai');
  save.resolve();
  await saving;
  assert.equal(button.textContent, 'Save provider');
  assert.equal(button.disabled, true, 'the fields of the new engine are still empty');
  load.resolve({ xaiApiKey: 'synthetic-xai-key' });
  await flush();
  assert.equal(button.disabled, false);
  // The model list has not answered; it does not hold Save.
  const second = button.fire('click');
  // Each mocked storage write takes a turn of its own.
  for (let turn = 0; turn < 8; turn++) await flush();
  assert.equal(options.byId('compatibleSaveStatus').textContent, 'Saved. xAI · Grok is now the active engine.');
  assert.equal(button.textContent, 'Save provider');
  assert.equal(button.disabled, false);
  list.resolve(['synthetic-model']);
  await second;
});

test('a synced endpoint override for a fixed provider is never shown, used or saved again', async () => {
  const options = await openOptions({ sync: { provider: 'openai', openaiBaseUrl: 'https://stale-override.example/v1' }, storedLocal: { openaiApiKey: 'synthetic-key' } });
  assert.equal(options.byId('compatibleBaseUrl').value, 'https://api.openai.com/v1');
  assert.equal(options.catalogRequests[0].baseUrl, 'https://api.openai.com/v1');
  options.byId('compatibleApiKey').value = 'synthetic-test-key';
  await options.byId('btnTestCompatible').fire('click');
  assert.equal(options.requests.at(-1).settings.openaiBaseUrl, 'https://api.openai.com/v1');
  await options.byId('btnSaveCompatible').fire('click');
  assert.equal('openaiBaseUrl' in options.sync, false, 'saving removes the stale override');
});

test('Settings marks a saved Ollama address the resolver refuses as not used', async () => {
  const refused = await openOptions({ sync: { provider: 'ollama', ollamaBaseUrl: 'http://192.168.1.20:11434/v1' } });
  assert.equal(refused.byId('ollamaBaseUrl').value, 'http://192.168.1.20:11434/v1');
  assert.match(refused.byId('compatibleBaseUrlNote').textContent, /not used.*runs locally/i);
  assert.equal(refused.byId('compatibleBaseUrlNote').classList.contains('hidden'), false);
  const local = await openOptions({ sync: { provider: 'ollama', ollamaBaseUrl: 'http://localhost:11434/v1' } });
  assert.equal(local.byId('compatibleBaseUrlNote').classList.contains('hidden'), true);
});

test('Anthropic: choosing it, Save and Test connection each ask Chrome for its host, and a refusal sends nothing', async () => {
  const asked = [];
  let grant = false;
  const permissions = {
    request(query) { asked.push(query); return Promise.resolve(grant); },
    async contains() { return grant; }
  };
  const options = await openOptions({ sync: { provider: 'offline' }, models: ['claude-opus-5-5'], permissions });
  await options.selectProvider('anthropic');
  await flush();
  // The page runs in its own realm: compare its objects as JSON.
  assert.equal(JSON.stringify(asked), '[{"origins":["https://api.anthropic.com/*"]}]', 'selecting the engine asks once');
  assert.equal(options.sync.provider, 'offline', 'without a key the choice is a draft');
  assert.doesNotMatch(options.byId('toast').textContent, /cleanups run locally/, 'a refused draft says nothing about the active engine');
  assert.equal(options.byId('compatibleBaseUrl').value, 'https://api.anthropic.com/v1', 'the fixed endpoint is shown');

  options.byId('compatibleApiKey').value = 'synthetic-anthropic-key';
  await options.byId('btnTestCompatible').fire('click');
  await flush();
  assert.equal(asked.length, 2, 'Test connection asks');
  assert.equal(options.requests.length, 0, 'refused: no test request');

  grant = true;
  await options.byId('btnTestCompatible').fire('click');
  await flush();
  assert.equal(asked.length, 3);
  assert.equal(options.requests.length, 1, 'granted: one plan request');
  assert.equal(options.requests[0].settings.provider, 'anthropic');
  assert.equal(options.requests[0].settings.anthropicApiKey, 'synthetic-anthropic-key');

  await options.byId('btnSaveCompatible').fire('click');
  await flush();
  assert.equal(asked.length, 4, 'Save asks');
  assert.equal(options.sync.provider, 'anthropic', 'the saved key makes the draft active');
  assert.equal(options.local.anthropicApiKey, 'synthetic-anthropic-key', 'the key goes to local storage');
  assert.equal(Object.hasOwn(options.sync, 'anthropicApiKey'), false);
  assert.equal(Object.hasOwn(options.sync, 'anthropicBaseUrl'), false, 'no endpoint is stored');
});

test('Anthropic: the host is asked for after the checks and inside the click; Save stores the chosen model profile', async () => {
  const asked = [];
  const permissions = { request(query) { asked.push(query); return Promise.resolve(true); }, async contains() { return true; } };
  const options = await openOptions({ sync: { provider: 'anthropic' }, models: ['claude-opus-5-5'], permissions });
  await flush();
  asked.length = 0;

  // No key: nothing to test or save with, so Chrome is not asked.
  options.byId('compatibleApiKey').value = '';
  await options.byId('btnTestCompatible').fire('click');
  assert.equal(asked.length, 0, 'an empty key is refused before the prompt');
  await options.byId('btnSaveCompatible').fire('click');
  assert.equal(asked.length, 0, 'saving without a key does not ask either');

  // With a key the request is made before the handler's first await.
  options.byId('compatibleApiKey').value = 'synthetic-anthropic-key';
  const pending = options.byId('btnTestCompatible').fire('click');
  assert.equal(asked.length, 1, 'asked synchronously inside the click');
  await pending;
  const save = options.byId('btnSaveCompatible').fire('click');
  assert.equal(asked.length, 2);
  await save;

  // The listing gave this model's capabilities: Save keeps them with the settings.
  ai.registerAnthropicModelProfile({ model: 'claude-profile-h', efforts: ['low', 'high'], off: 'disabled' });
  options.byId('compatibleModel').value = 'claude-profile-h';
  await options.byId('btnSaveCompatible').fire('click');
  assert.equal(JSON.stringify(options.local[ai.ANTHROPIC_PROFILE_KEY]), JSON.stringify({ model: 'claude-profile-h', efforts: ['low', 'high'], off: 'disabled' }));
  assert.equal(JSON.stringify(options.local).includes('synthetic-anthropic-key'), true, 'the key is saved in local storage as before');
  assert.equal(JSON.stringify(options.local[ai.ANTHROPIC_PROFILE_KEY]).includes('synthetic'), false, 'no key in the profile record');

  // A model the listing never showed leaves no stale profile behind.
  options.byId('compatibleModel').value = 'claude-never-listed-z';
  await options.byId('btnSaveCompatible').fire('click');
  assert.equal(ai.ANTHROPIC_PROFILE_KEY in options.local, false);
});

test('N2: a catalogue refresh does not re-enable a Test connection that is still running', async () => {
  const permissions = { request() { return Promise.resolve(true); }, async contains() { return true; } };
  let release = null;
  const options = await openOptions({
    sync: { provider: 'anthropic' }, models: ['claude-opus-5-5'], permissions,
    connectionResponse: () => new Promise(resolve => { release = () => resolve({ json: { folders: [{ name: 'Project', ids: [0, 1] }] } }); }),
    catalogResponse: async request => {
      request.onProfiles?.(new Map([['claude-opus-5-5', { efforts: Object.freeze(['low']), off: null }]]));
      return ['claude-opus-5-5'];
    }
  });
  const button = options.byId('btnTestCompatible');
  options.byId('compatibleApiKey').value = 'synthetic-anthropic-key';
  const running = button.fire('click');
  await flush();
  assert.equal(button.textContent, 'Testing…');
  assert.equal(button.disabled, true);
  // The catalogue answers first and re-renders the effort control.
  await options.byId('btnRefreshCompatibleModels').fire('click');
  assert.equal(options.catalogRequests.length >= 1, true);
  assert.equal(button.disabled, true, 'still disabled while the test runs');
  assert.equal(button.textContent, 'Testing…');
  assert.equal(options.requests.length, 1);
  release();
  await running;
  await flush();
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, 'Test connection');
});

test('L3: editing the key retires the catalogue profiles listed for the old one', async () => {
  const permissions = { request() { return Promise.resolve(true); }, async contains() { return true; } };
  const options = await openOptions({
    sync: { provider: 'anthropic' }, permissions,
    catalogResponse: async request => {
      request.onProfiles?.(new Map([['claude-l3-listed-key', { efforts: Object.freeze(['low', 'high']), off: 'disabled' }]]));
      return ['claude-l3-listed-key'];
    }
  });
  options.byId('compatibleApiKey').value = 'synthetic-key-one';
  await options.byId('compatibleApiKey').fire('change');
  assert.deepEqual([...ai.getReasoningEffortOptions('anthropic', 'claude-l3-listed-key')], ['none', 'low', 'high']);
  options.byId('compatibleApiKey').value = 'synthetic-key-two';
  await options.byId('compatibleApiKey').fire('input');
  assert.deepEqual([...ai.getReasoningEffortOptions('anthropic', 'claude-l3-listed-key')], [], 'the old connection\'s listing is gone');
});

test('diagnostics show the fallback class with its fixed detail: the HTTP status, or that nothing could be sent', async () => {
  const run = {
    provider: 'anthropic', source: 'offline-fallback', strategy: 'task', model: 'claude-sonnet-5-5',
    modelCalls: { plan: 1 }, fallbackCode: 'rejected', fallbackDetail: 'Provider returned HTTP 400'
  };
  const options = await openOptions({ run });
  assert.equal(options.byId('diagFallback').textContent, 'Used local grouping instead: The provider rejected the request (Provider returned HTTP 400)');
  await options.updateRun({ ...run, fallbackCode: 'network', fallbackDetail: 'Provider request could not be sent' });
  assert.equal(options.byId('diagFallback').textContent, 'Used local grouping instead: The request could not be sent (Provider request could not be sent)');
  await options.updateRun({ ...run, source: 'cloud-plan', fallbackCode: null, fallbackDetail: null });
  assert.equal(options.byId('diagFallback').textContent, 'None');
});

test('rule search distinguishes no rules from no matches and restores focus when cleared', async () => {
  const empty = await openOptions();
  assert.equal(empty.byId('noRulesMsg').classList.contains('hidden'), false);
  const options = await openOptions({ rules: [{ pattern: 'example.com', category: 'Work', color: 'blue' }] });
  assert.equal(options.byId('noRulesMsg').classList.contains('hidden'), true);
  const search = options.byId('searchRulesInput');
  search.value = 'no match';
  await search.fire('input');
  assert.equal(options.byId('noRulesMsg').classList.contains('hidden'), true);
  assert.equal(options.byId('noRuleMatches').classList.contains('hidden'), false);
  await options.byId('btnClearRulesSearch').fire('click');
  assert.equal(search.value, '');
  assert.equal(search.focused, true);
  assert.equal(options.byId('noRuleMatches').classList.contains('hidden'), true);
  assert.equal(options.byId('rulesTableBody').children.length, 1);
});

test('run diagnostics reject unrecognised stored fallback text', async () => {
  const options = await openOptions({ run: { fallbackCode: 'provider_error', fallbackDetail: 'private vendor text' } });
  assert.doesNotMatch(options.byId('diagFallback').textContent, /private vendor text/);
});

test('Rules deep link selects the Rules and memory section', async () => {
  const options = await openOptions({ initialHash: '#rules' });
  assert.equal(options.byId('nav-learning').getAttribute('aria-selected'), 'true');
  assert.equal(options.byId('tab-learning').classList.contains('active'), true);
  assert.equal(options.byId('nav-providers').getAttribute('aria-selected'), 'false');
});

test('clearing the last run also removes the list earlier versions kept but leaves provider usage', async () => {
  const options = await openOptions({
    run: { source: 'offline', strategy: 'task' },
    storedLocal: {
      foldnex_run_history_v1: [{ source: 'offline' }],
      foldnex_provider_usage_v1: { calls: 2 },
      foldnex_learned_rules: [{ pattern: 'example.test', name: 'Synthetic' }]
    }
  });
  await options.byId('btnClearDiagnostics').fire('click');
  assert.equal(Object.hasOwn(options.local, 'foldnex_last_run'), false);
  assert.equal(Object.hasOwn(options.local, 'foldnex_run_history_v1'), false);
  assert.deepEqual(options.sent.map(message => message.type), ['CLEAR_FINISHED_OPERATIONS'], 'the worker drops the results it keeps for the popup');
  assert.equal(options.local.foldnex_provider_usage_v1.calls, 2);
  assert.equal(options.local.foldnex_learned_rules.length, 1);
  // Cleared is not the same as never recorded, and rules and usage stay.
  assert.equal(options.byId('diagEngine').textContent, 'Cleared');
  assert.equal(options.byId('diagQuality').textContent, 'Cleared');
  assert.equal(options.byId('figBehaviourLastRun').textContent, 'Cleared');
});

test('a device with no run history says none, not cleared', async () => {
  const none = await openOptions();
  assert.equal(none.byId('diagEngine').textContent, 'No run recorded');
  assert.equal(none.byId('figBehaviourLastRun').textContent, 'None');
});

test('quality codes render as plain descriptions and older free text is never shown raw', async () => {
  const options = await openOptions({ run: {
    provider: 'offline', strategy: 'task', source: 'offline',
    qualityFlags: ['oversized', 'too_many', 'plan_timeout'], qualityValues: { oversized: 24, too_many: 12 }
  } });
  assert.equal(options.byId('diagQuality').textContent,
    'A group was too broad at 24 tabs · 12 groups exceeded the maximum · The model plan arrived too late for this click');

  await options.updateRun({ provider: 'offline', strategy: 'task', source: 'offline', qualityFlags: ['table_unavailable'] });
  assert.match(options.byId('diagQuality').textContent, /word table could not be read/);

  // Older records: known sentences map to a code, others are withheld.
  await options.updateRun({ provider: 'offline', strategy: 'task', source: 'offline', qualityFlags: [
    'The group "Secret Holiday Plans" is too broad at 31 tabs',
    'The regional group "Quiet Project" contains Japan tabs outside its label; move them',
    'Something a person typed: Private Name'
  ] });
  const text = options.byId('diagQuality').textContent;
  assert.match(text, /too broad at 31 tabs/);
  assert.match(text, /regional group held tabs/);
  assert.match(text, /Older record: details not shown/);
  assert.doesNotMatch(text, /Secret Holiday|Quiet Project|Private Name|Japan/);
});

test('links route a Settings tab that is already open, including repeat visits', async () => {
  const options = await openOptions();
  await options.byId('nav-behavior').fire('click');
  assert.equal(options.byId('nav-behavior').getAttribute('aria-selected'), 'true');

  await options.navigateHash('#rules');
  assert.equal(options.byId('nav-learning').getAttribute('aria-selected'), 'true');
  assert.equal(options.byId('tab-learning').classList.contains('active'), true);

  await options.navigateHash('#engine');
  assert.equal(options.byId('nav-providers').getAttribute('aria-selected'), 'true');
  assert.equal(options.byId('tab-providers').classList.contains('active'), true);

  await options.navigateHash('#rules');
  assert.equal(options.byId('nav-learning').getAttribute('aria-selected'), 'true');
  await options.byId('nav-behavior').fire('click');
  await options.navigateHash('#rules');
  assert.equal(options.byId('nav-learning').getAttribute('aria-selected'), 'true');
});

test('a new interactive OpenAI setup drafts Standard and saves it only with credentials', async () => {
  const options = await openOptions({ sync: { provider: 'offline' } });
  await options.selectProvider('openai');
  assert.equal(options.byId('prefOpenaiPriority').checked, false);
  assert.equal(Object.hasOwn(options.sync, 'openaiPriority'), false);
  options.byId('compatibleApiKey').value = 'synthetic-key';
  await options.byId('btnTestCompatible').fire('click');
  assert.equal(options.requests[0].settings.openaiPriority, false);
  assert.equal(Object.hasOwn(options.sync, 'openaiPriority'), false);
  await options.byId('btnSaveCompatible').fire('click');
  assert.equal(options.sync.openaiPriority, false);
});

test('existing, cleared and partially configured OpenAI profiles retain their priority', async () => {
  for (const [sync, storedLocal, expected] of [
    [{ provider: 'openai' }, {}, true],
    [{ provider: 'offline', openaiModel: 'old' }, {}, true],
    [{ provider: 'offline', openaiReasoningEffort: 'low' }, {}, true],
    [{ provider: 'offline' }, { openaiApiKey: '' }, true],
    [{ provider: 'offline' }, { openaiOAuthToken: '' }, true],
    [{ provider: 'offline', openaiPriority: true }, {}, true],
    [{ provider: 'offline', openaiPriority: false }, {}, false]
  ]) {
    const options = await openOptions({ sync, storedLocal });
    if (sync.provider !== 'openai') await options.selectProvider('openai');
    assert.equal(options.byId('prefOpenaiPriority').checked, expected);
  }
});

test('a synced priority arriving during a new draft wins unless the user changed the draft', async () => {
  for (const touched of [false, true]) {
    const options = await openOptions({ sync: { provider: 'offline' } });
    await options.selectProvider('openai');
    if (touched) {
      options.byId('prefOpenaiPriority').checked = true;
      await options.byId('prefOpenaiPriority').fire('change');
      options.byId('prefOpenaiPriority').checked = false;
      await options.byId('prefOpenaiPriority').fire('change');
    }
    await options.updateSync({ openaiPriority: true });
    options.byId('compatibleApiKey').value = 'synthetic-key';
    await options.byId('btnSaveCompatible').fire('click');
    assert.equal(options.sync.openaiPriority, !touched);
  }
});

test('a failed credential save keeps the confirmed Priority choice and pending engine', async () => {
  const options = await openOptions({ sync: { provider: 'offline' }, saveSecretsResponse: async () => { throw new Error('save failed'); } });
  await options.selectProvider('openai');
  options.byId('compatibleApiKey').value = 'synthetic-key';
  await options.byId('btnSaveCompatible').fire('click');
  assert.equal(options.sync.openaiPriority, false);
  assert.equal(options.sync.provider, 'offline');
  assert.match(options.byId('toast').textContent, /Try again/i);
});

test('a new draft keeps historical priority when existing configuration arrives before Save', async () => {
  for (const update of [{ openaiModel: 'restored-model' }, { openaiReasoningEffort: 'high' }]) {
    const options = await openOptions({ sync: { provider: 'offline' } });
    await options.selectProvider('openai');
    await options.updateSync(update);
    options.byId('compatibleApiKey').value = 'synthetic-key';
    await options.byId('btnSaveCompatible').fire('click');
    assert.equal(options.sync.openaiPriority, true);
    assert.equal(options.byId('prefOpenaiPriority').checked, true);
  }
});

test('keyless Save retains the pending OpenAI draft without saving model or credentials', async () => {
  const options = await openOptions({ sync: { provider: 'offline' } });
  await options.selectProvider('openai');
  await options.byId('btnSaveCompatible').fire('click');
  assert.equal(options.sync.provider, 'offline');
  assert.equal(Object.hasOwn(options.sync, 'openaiModel'), false);
  assert.equal(Object.hasOwn(options.local, 'openaiApiKey'), false);
  assert.equal(options.byId('prefOpenaiPriority').checked, false);
  assert.match(options.byId('toast').textContent, /key|credential|token/i);
});

test('failed provenance reads preserve the pending engine and draft for retry', async () => {
  for (const failure of ['settings', 'priority']) {
    let fail = false;
    const options = await openOptions({
      sync: { provider: 'offline' },
      savedSettingsResponse: async (_number, values) => {
        if (fail && failure === 'settings') throw new Error('settings unavailable');
        return values;
      },
      syncGetHook: async keys => {
        if (fail && failure === 'priority' && Array.isArray(keys) && keys.includes('openaiPriority')) {
          throw new Error('priority unavailable');
        }
      }
    });
    await options.selectProvider('openai');
    options.byId('compatibleApiKey').value = 'synthetic-key';
    fail = true;
    await options.byId('btnSaveCompatible').fire('click');
    assert.equal(options.sync.provider, 'offline');
    assert.equal(Object.hasOwn(options.sync, 'openaiPriority'), false);
    assert.equal(options.byId('prefOpenaiPriority').checked, false);
    assert.match(options.byId('toast').textContent, /retry|try again/i);
    fail = false;
    await options.byId('btnSaveCompatible').fire('click');
    assert.equal(options.sync.provider, 'openai');
    assert.equal(options.sync.openaiPriority, false);
  }
});

test('a pending Save rejects concurrent saves and preserves the committed priority in its control', async () => {
  const gate = deferred();
  let saves = 0;
  const options = await openOptions({ sync: { provider: 'offline' }, saveSecretsResponse: async () => { saves++; await gate.promise; } });
  await options.selectProvider('openai');
  options.byId('compatibleApiKey').value = 'synthetic-key';
  options.byId('prefOpenaiPriority').checked = true;
  await options.byId('prefOpenaiPriority').fire('change');
  const saving = options.byId('btnSaveCompatible').fire('click');
  await flush();
  assert.equal(options.byId('prefOpenaiPriority').disabled, true);
  options.byId('prefOpenaiPriority').checked = false;
  await options.byId('prefOpenaiPriority').fire('change');
  const second = options.byId('btnSaveCompatible').fire('click');
  gate.resolve();
  await Promise.all([saving, second]);
  assert.equal(saves, 1);
  assert.equal(options.sync.openaiPriority, true);
  assert.equal(options.byId('prefOpenaiPriority').checked, true);
});

test('a synced provider-only OpenAI profile retains historical priority', async () => {
  const options = await openOptions({ sync: { provider: 'offline' } });
  await options.selectProvider('openai');
  await options.updateSync({ provider: 'openai' });
  options.byId('compatibleApiKey').value = 'synthetic-key';
  await options.byId('btnSaveCompatible').fire('click');
  assert.equal(Object.hasOwn(options.sync, 'openaiPriority'), false);
  assert.equal(options.byId('prefOpenaiPriority').checked, true);
});

test('pending OpenAI remains selected when returning from Rules to engine', async () => {
  const options = await openOptions({ sync: { provider: 'offline' } });
  await options.selectProvider('openai');
  await options.navigateHash('#rules');
  await options.navigateHash('#engine');
  assert.equal(options.byId('providerSelectorName').textContent, 'OpenAI');
  const checked = options.root.querySelectorAll('input[name="providerSelect"]').filter(radio => radio.checked);
  assert.equal(checked.length, 1);
  assert.equal(checked[0].value, 'openai');
});

test('a synced OpenAI selection does not start an interactive draft', async () => {
  const options = await openOptions({ sync: { provider: 'offline' } });
  await options.updateSync({ provider: 'openai' });
  await flush();
  assert.equal(options.byId('prefOpenaiPriority').checked, true);
});

test('Cloud setup opens a new OpenAI draft at Standard', async () => {
  const options = await openOptions({ sync: { provider: 'offline', setupChoice: 'cloud' }, initialHash: '#openai' });
  assert.equal(options.byId('prefOpenaiPriority').checked, false);
  assert.equal(Object.hasOwn(options.sync, 'openaiPriority'), false);
});

test('reopening a previously selected OpenAI provider without credentials is conservative', async () => {
  const options = await openOptions({ sync: { provider: 'openai', setupChoice: 'cloud' } });
  assert.equal(options.byId('prefOpenaiPriority').checked, true);
  assert.equal(Object.hasOwn(options.sync, 'openaiPriority'), false);
});

test('first OpenAI selection keeps the active engine until credentials are saved, including after reopening', async () => {
  const original = await openOptions({ sync: { provider: 'offline' } });
  await original.selectProvider('openai');
  assert.equal(original.sync.provider, 'offline');
  assert.equal(original.byId('prefOpenaiPriority').checked, false);
  assert.match(original.byId('pendingEngineNote').textContent, /keeps using Offline smart mode/);

  const reopened = await openOptions({ sync: original.sync, storedLocal: original.local });
  await reopened.selectProvider('openai');
  assert.equal(reopened.sync.provider, 'offline');
  assert.equal(reopened.byId('prefOpenaiPriority').checked, false);
  reopened.byId('compatibleApiKey').value = 'synthetic-key';
  await reopened.byId('btnSaveCompatible').fire('click');
  assert.equal(reopened.local.openaiApiKey, 'synthetic-key');
  assert.equal(reopened.sync.openaiPriority, false);
  assert.equal(reopened.sync.provider, 'openai');
});

test('selecting an OpenAI profile with a key or token switches immediately; without one the working engine stays', async () => {
  for (const [storedLocal, active] of [
    [{ openaiApiKey: 'synthetic-key' }, 'openai'], [{ openaiOAuthToken: 'synthetic-token' }, 'openai'], [{}, 'offline'], [{ openaiApiKey: '' }, 'offline']
  ]) {
    const options = await openOptions({ sync: { provider: 'offline', openaiModel: 'existing-model' }, storedLocal });
    await options.selectProvider('openai');
    assert.equal(options.sync.provider, active);
    assert.equal(options.byId('pendingEngineNote').classList.contains('hidden'), active === 'openai');
  }
});

test('an engine without a key chosen while the previous choice is still being saved keeps its form and the typed key', async () => {
  let release;
  const options = await openOptions({
    sync: { provider: 'groq', setupChoice: 'cloud' },
    storedLocal: { groqApiKey: 'synthetic-groq-key', deepseekApiKey: 'synthetic-deepseek-key' },
    syncSetHook: async values => { if (values.provider === 'deepseek') await new Promise(resolve => { release = resolve; }); }
  });
  const radios = options.root.querySelectorAll('input[name="providerSelect"]');
  const pick = provider => {
    radios.forEach(radio => { radio.checked = radio.value === provider; });
    return radios.find(radio => radio.value === provider).fire('change');
  };
  const first = pick('deepseek');
  await flush();
  await flush();
  await pick('xai');
  options.byId('compatibleApiKey').value = 'synthetic-typed-key';
  release();
  await first;
  await flush();
  assert.equal(options.sync.provider, 'deepseek');
  assert.equal(options.byId('compatibleApiKey').value, 'synthetic-typed-key');
  assert.match(options.byId('compatibleProviderTitle').textContent, /xAI/);
  assert.match(options.byId('pendingEngineNote').textContent, /keeps using DeepSeek/);
});

test('a new OpenAI draft preserves a configured working engine and switching elsewhere stays immediate', async () => {
  const options = await openOptions({
    sync: { provider: 'groq', groqModel: 'saved-groq' },
    storedLocal: { groqApiKey: 'synthetic-groq-key', xaiApiKey: 'synthetic-xai-key' }
  });
  await options.selectProvider('openai');
  assert.equal(options.sync.provider, 'groq');
  assert.equal(options.local.groqApiKey, 'synthetic-groq-key');
  assert.match(options.byId('pendingEngineNote').textContent, /keeps using Groq/);
  await options.selectProvider('xai');
  assert.equal(options.sync.provider, 'xai');
  assert.equal(options.byId('pendingEngineNote').classList.contains('hidden'), true);
});

test('looking at any cloud engine without a saved key keeps the working engine until its key is saved', async () => {
  for (const provider of ['anthropic', 'xai', 'gemini_api']) {
    const options = await openOptions({
      sync: { provider: 'groq', setupChoice: 'cloud' },
      storedLocal: { groqApiKey: 'synthetic-groq-key' }
    });
    const { name } = ai.PROVIDER_CATALOG[provider];
    await options.selectProvider(provider);
    assert.equal(options.sync.provider, 'groq', provider);
    assert.equal(options.byId('providerSelectorName').textContent, name, 'its settings are shown');
    assert.equal(options.byId('figEngine').textContent, 'Groq');
    assert.equal(options.byId('pendingEngineNote').textContent,
      `Draft, not saved: ${name}. Foldnex keeps using Groq until you save a key for ${name}.`);

    // Returning to this section shows the same draft, not the active engine's name over it.
    await options.navigateHash('#rules');
    await options.navigateHash('#engine');
    assert.equal(options.byId('providerSelectorName').textContent, name);
    assert.equal(options.sync.provider, 'groq');

    options.byId('compatibleApiKey').value = 'synthetic-new-key';
    await options.byId('btnSaveCompatible').fire('click');
    assert.equal(options.sync.provider, provider, 'saving the key switches');
    assert.equal(options.byId('pendingEngineNote').classList.contains('hidden'), true);
  }
});

test('leaving a keyless draft restores or switches the engine at once, and a saved key records the setup answer', async () => {
  const options = await openOptions({
    sync: { provider: 'groq', setupChoice: 'cloud' },
    storedLocal: { groqApiKey: 'synthetic-groq-key', deepseekApiKey: 'synthetic-deepseek-key' }
  });
  await options.selectProvider('xai');
  await options.selectProvider('groq');
  assert.equal(options.sync.provider, 'groq');
  assert.equal(options.byId('pendingEngineNote').classList.contains('hidden'), true);
  await options.selectProvider('xai');
  await options.selectProvider('deepseek');
  assert.equal(options.sync.provider, 'deepseek', 'an engine with a saved key still switches at once');
  await options.selectProvider('xai');
  await options.selectProvider('offline');
  assert.equal(options.sync.provider, 'offline');

  // An active engine whose key is missing is not offered as a draft of itself.
  const keyless = await openOptions({ sync: { provider: 'groq' } });
  await keyless.selectProvider('xai');
  await keyless.selectProvider('groq');
  assert.equal(keyless.sync.provider, 'groq');
  assert.equal(keyless.byId('pendingEngineNote').classList.contains('hidden'), true);

  const fresh = await openOptions({ sync: { provider: 'offline', setupChoice: 'offline' } });
  await fresh.selectProvider('groq');
  assert.equal(fresh.sync.setupChoice, 'offline');
  fresh.byId('compatibleApiKey').value = 'synthetic-groq-key';
  await fresh.byId('btnSaveCompatible').fire('click');
  assert.equal(fresh.sync.provider, 'groq');
  assert.equal(fresh.sync.setupChoice, 'cloud');
});

test('a failed later provenance read cannot expose credentials and is retryable', async () => {
  let reads = 0;
  let failed = false;
  const options = await openOptions({
    sync: { provider: 'offline' },
    syncGetHook: async keys => {
      if (Array.isArray(keys) && keys.includes('openaiPriority') && ++reads === 1 && !failed) {
        failed = true;
        throw new Error('read failed');
      }
    }
  });
  await options.selectProvider('openai');
  options.byId('compatibleApiKey').value = 'synthetic-key';
  await options.byId('btnSaveCompatible').fire('click');
  assert.equal(Object.hasOwn(options.local, 'openaiApiKey'), false);
  assert.equal(options.sync.provider, 'offline');
  assert.equal(Object.hasOwn(options.sync, 'openaiPriority'), false);
  assert.match(options.byId('toast').textContent, /Try again/i);
  const reopened = await openOptions({ sync: { ...options.sync }, storedLocal: options.local });
  await reopened.selectProvider('openai');
  assert.equal(reopened.byId('compatibleApiKey').value, '');
  assert.equal(reopened.byId('prefOpenaiPriority').checked, false);
  await options.byId('btnSaveCompatible').fire('click');
  assert.equal(options.sync.provider, 'openai');
  assert.equal(options.sync.openaiPriority, false);
});

test('a failed priority write cannot expose credentials and is retryable', async () => {
  let fail = true;
  const options = await openOptions({
    sync: { provider: 'offline' },
    syncSetHook: async values => {
      if (fail && Object.hasOwn(values, 'openaiPriority')) throw new Error('write failed');
    }
  });
  await options.selectProvider('openai');
  options.byId('compatibleApiKey').value = 'synthetic-key';
  await options.byId('btnSaveCompatible').fire('click');
  assert.equal(Object.hasOwn(options.local, 'openaiApiKey'), false);
  assert.equal(options.sync.provider, 'offline');
  assert.match(options.byId('toast').textContent, /Try again/i);
  const reopened = await openOptions({ sync: { ...options.sync }, storedLocal: options.local });
  await reopened.selectProvider('openai');
  assert.equal(reopened.byId('compatibleApiKey').value, '');
  assert.equal(reopened.byId('prefOpenaiPriority').checked, false);
  fail = false;
  await options.byId('btnSaveCompatible').fire('click');
  assert.equal(options.sync.openaiPriority, false);
  assert.equal(options.sync.provider, 'openai');
});

test('a partial credential write retains a durable confirmed processing tier and is retryable', async () => {
  let fail = true;
  let options;
  options = await openOptions({
    sync: { provider: 'offline' },
    saveSecretsResponse: async values => {
      if (fail) {
        options.local.openaiApiKey = values.openaiApiKey;
        throw new Error('partial write');
      }
    }
  });
  await options.selectProvider('openai');
  options.byId('compatibleApiKey').value = 'synthetic-key';
  await options.byId('btnSaveCompatible').fire('click');
  assert.equal(options.local.openaiApiKey, 'synthetic-key');
  assert.equal(options.sync.openaiPriority, false);
  assert.equal(options.sync.provider, 'offline');
  assert.match(options.byId('toast').textContent, /Try again/i);
  const reopened = await openOptions({ sync: { ...options.sync }, storedLocal: options.local });
  await reopened.selectProvider('openai');
  assert.equal(reopened.byId('compatibleApiKey').value, 'synthetic-key');
  assert.equal(reopened.byId('prefOpenaiPriority').checked, false);
  fail = false;
  await options.byId('btnSaveCompatible').fire('click');
  assert.equal(options.sync.provider, 'openai');
  assert.equal(options.sync.openaiPriority, false);
});

test('a synced provider and explicit Standard choice remains Standard', async () => {
  const options = await openOptions({ sync: { provider: 'offline' } });
  await options.selectProvider('openai');
  await options.updateSync({ openaiPriority: false });
  await options.updateSync({ provider: 'openai' });
  assert.equal(options.byId('prefOpenaiPriority').checked, false);
  options.byId('compatibleApiKey').value = 'synthetic-key';
  await options.byId('btnSaveCompatible').fire('click');
  assert.equal(options.sync.openaiPriority, false);
});

test('selected Ollama is Configured only when the endpoint resolver accepts its saved address', async () => {
  const statusOf = (options, provider) => options.byId('providerList').descendants()
    .find(node => node.tagName === 'LABEL' && node.children.some(child => child.name === 'providerSelect' && child.value === provider))
    .children.find(child => child.classList.contains('status'));
  const refused = await openOptions({ sync: { provider: 'ollama', ollamaBaseUrl: 'http://192.168.1.20:11434/v1' } });
  assert.equal(statusOf(refused, 'ollama').textContent, 'Address refused');
  assert.equal(statusOf(refused, 'ollama').classList.contains('st-warn'), true);
  assert.equal(statusOf(refused, 'ollama').classList.contains('st-ok'), false);
  const local = await openOptions({ sync: { provider: 'ollama', ollamaBaseUrl: 'http://localhost:11434/v1' } });
  assert.equal(statusOf(local, 'ollama').textContent, 'Configured');
  assert.equal(statusOf(local, 'ollama').classList.contains('st-ok'), true);
  const remote = await openOptions({ sync: { provider: 'ollama', ollamaBaseUrl: 'https://ollama.example.com/v1' } });
  assert.equal(statusOf(remote, 'ollama').textContent, 'Address refused');
});

test('the engine register shows a status word per engine and the bands show figures from saved data', async () => {
  const options = await openOptions({
    sync: { provider: 'openai', oneClickIconMode: true, groupingStrategy: 'site' },
    storedLocal: { openaiApiKey: 'synthetic-key' },
    usage: { calls: 3 },
    run: { source: 'offline', strategy: 'site', timestamp: Date.UTC(2026, 10, 14, 12) },
    rules: [{ pattern: 'example.com', category: 'Work', color: 'blue', source: 'manual_rule', matchCount: 4 }, { pattern: 'news.example', category: 'News', color: 'red', source: 'manual_rule', confidence: 0.3, matchCount: 2 }]
  });
  const statusOf = provider => {
    const row = options.byId('providerList').descendants()
      .find(node => node.tagName === 'LABEL' && node.children.some(child => child.name === 'providerSelect' && child.value === provider));
    return row.children.find(child => child.classList.contains('status'));
  };
  assert.equal(statusOf('offline').textContent, 'Ready');
  assert.equal(statusOf('openai').textContent, 'Configured');
  assert.equal(statusOf('openai').classList.contains('st-ok'), true);
  assert.equal(statusOf('groq').textContent, 'Not set up');
  assert.equal(statusOf('groq').classList.contains('st-n'), true);

  assert.equal(options.byId('figEngine').textContent, 'OpenAI');
  assert.equal(options.byId('figEngineStatus').textContent, 'Configured');
  assert.equal(options.byId('figRequests').textContent, '3');
  assert.equal(options.byId('figEngineLastRun').textContent, '14 Nov 2026');
  assert.equal(options.byId('figRulesSaved').textContent, '2');
  assert.equal(options.byId('figRulesActive').textContent, '1', 'the imported record below the threshold is not active');
  assert.equal(options.byId('figStrategy').textContent, 'By site category');
  assert.equal(options.byId('figToolbar').textContent, 'Awaiting setup', 'no setup answer is saved in this fixture');
  assert.equal(options.byId('figAutoGroup').textContent, 'Off');

  await options.updateUsage({ calls: 4 });
  assert.equal(options.byId('figRequests').textContent, '4');
  await options.updateRun(null);
  assert.equal(options.byId('figBehaviourLastRun').textContent, 'None');
});

// ---- Rule limits: one result for imports, one policy for manual additions ----

const RULES_KEY = 'foldnex_learned_rules';
const savedRule = (i, extra = {}) => ({
  pattern: `site${i}.example/*`, category: `Group ${i}`, color: 'blue', confidence: 1,
  matchCount: 1, userOverride: true, source: 'manual_rule', schemaVersion: 2, createdAt: 1, updatedAt: 1, ...extra
});
const savedRules = n => Array.from({ length: n }, (_, i) => savedRule(i));
const importFile = async (options, content, size = Buffer.byteLength(content)) => {
  const input = options.byId('importFileInput');
  input.files = [{ size, text: async () => content }];
  await input.fire('change');
};
const noticeText = options => options.byId('rulesNoticeText').textContent;
const visibleRows = options => options.byId('rulesTableBody').children.length;

test('a mixed import shows one persistent summary that a later toast does not replace', async () => {
  const options = await openOptions({ realRules: savedRules(298) });
  await importFile(options, JSON.stringify([
    { pattern: 'new1.example/*', category: 'A' },
    { pattern: 'new2.example/*', category: 'B' },
    { pattern: 'site1.example/*', category: 'Swapped' },
    { pattern: 'new1.example/*', category: 'Again' },
    { pattern: '*', category: 'Bad' },
    'nonsense',
    { pattern: 'new3.example/*', category: 'C' }
  ]));
  const summary = noticeText(options);
  assert.match(summary, /2 rules added\./);
  assert.match(summary, /2 invalid, 1 repeated in the file, 1 not processed because the limit of 300 rules is full/);
  assert.match(summary, /300 rules saved/);
  assert.equal(options.byId('rulesNotice').classList.contains('hidden'), false);
  // A later toast leaves the summary in place.
  await options.byId('searchRulesInput').fire('input');
  await options.byId('btnExportRules').fire('click');
  assert.equal(noticeText(options), summary);
  assert.match(summary, /1 rule in the file differs from yours/);
  assert.equal(options.local[RULES_KEY][1].category, 'Group 1', 'a saved rule waits for the choice');
  // The register, the summary figure and storage agree.
  assert.equal(options.local[RULES_KEY].length, 300);
  assert.equal(visibleRows(options), 300);
  assert.equal(options.byId('figRulesSaved').textContent, '300');
  await options.byId('btnDismissRulesNotice').fire('click');
  assert.equal(options.byId('rulesNotice').classList.contains('hidden'), true);
});

test('an import says which names it shortened and which colours it replaced, and reads gray as grey', async () => {
  const options = await openOptions({ realRules: savedRules(299) });
  const long = 'Synthetic project name '.repeat(3).trim();
  await importFile(options, JSON.stringify([
    { pattern: 'site1.example/*', category: long, color: 'Gray' },
    { pattern: 'site2.example/*', category: 'Plain' },
    { pattern: 'new1.example/*', category: long, color: 'teal' },
    { pattern: 'new2.example/*', category: long, color: 'teal' }
  ]));
  assert.match(noticeText(options), /Changed: 1 name shortened to 40 characters, 1 unknown colour replaced\./, 'the refused rule is not counted');
  assert.equal(options.byId('rulesNotice').dataset.type, 'warning');
  await options.byId('btnUseFile').fire('click');
  assert.match(noticeText(options), /2 rules taken from the file\. Changed: 1 name shortened to 40 characters\.$/);
  assert.equal(options.local[RULES_KEY][1].color, 'grey');
});

test('an exactly full final import batch gives no truncation warning', async () => {
  const options = await openOptions({ realRules: savedRules(298) });
  await importFile(options, JSON.stringify([
    { pattern: 'new1.example/*', category: 'A' }, { pattern: 'new2.example/*', category: 'B' }
  ]));
  assert.doesNotMatch(noticeText(options), /not processed|Not imported/);
  assert.match(noticeText(options), /2 rules added.*300 rules saved/);
  assert.equal(options.byId('rulesNotice').dataset.type, 'success');
});

test('malformed, non-array and oversized imports leave saved rules unchanged', async () => {
  const before = savedRules(3);
  const options = await openOptions({ realRules: before });
  for (const [content, size, pattern] of [
    ['{not json', undefined, /invalid JSON/],
    [JSON.stringify({ pattern: 'a.example/*' }), undefined, /must be an array/],
    ['[]', 2 * 1024 * 1024, /1 MB limit/]
  ]) {
    await importFile(options, content, size);
    assert.match(noticeText(options), pattern);
    assert.match(noticeText(options), /No rules were changed/);
    assert.deepEqual(options.local[RULES_KEY], before);
  }
});

test('importing into an over-limit store neither grows nor truncates it', async () => {
  const options = await openOptions({ realRules: savedRules(305) });
  await importFile(options, JSON.stringify([
    { pattern: 'new.example/*', category: 'N' }, { pattern: 'site2.example/*', category: 'Swap' }
  ]));
  assert.equal(options.local[RULES_KEY].length, 305);
  assert.match(noticeText(options), /1 not processed/);
  await options.byId('btnUseFile').fire('click');
  assert.match(noticeText(options), /1 rule taken from the file/);
  assert.equal(options.local[RULES_KEY].length, 305);
  assert.equal(options.local[RULES_KEY][2].category, 'Swap');
  assert.equal(options.byId('figRulesSaved').textContent, '305');
});

test('an import names the rules it would change, and Keep mine, Use the file and Undo do what they say', async () => {
  const before = [savedRule(0), savedRule(1, { color: 'red' }), savedRule(2), savedRule(3)];
  const file = JSON.stringify([
    { pattern: 'site0.example/*', category: 'Group 0' },
    { pattern: 'site1.example/*', category: 'Older name' },
    { pattern: 'site2.example/*', category: 'Group 2', color: 'green', confidence: 0.4 },
    { pattern: 'SITE3.example/*', category: 'Group 3', color: 'blue', confidence: 1 },
    { pattern: 'new.example/*', category: 'Group 1', color: 'pink' }
  ]);
  const shown = (options, id) => !options.byId(id).classList.contains('hidden');
  const openImport = async () => {
    const options = await openOptions({ realRules: structuredClone(before) });
    await importFile(options, file);
    return options;
  };

  const kept = await openImport();
  assert.match(noticeText(kept), /1 rule added\. 2 rules already the same\./);
  assert.match(noticeText(kept), /1 rule took the colour your group already has/);
  assert.match(noticeText(kept), /2 rules in the file differ from yours/);
  assert.deepEqual(kept.byId('rulesNoticeList').children.map(item => item.textContent), [
    'site1.example/*: “Group 1” becomes “Older name”',
    'site2.example/*: blue becomes green, confidence 100% becomes 40%'
  ]);
  assert.deepEqual(kept.local[RULES_KEY].slice(0, 4), before);
  assert.equal(kept.local[RULES_KEY][4].color, 'red', 'a new rule does not recolour the group it joins');
  await kept.byId('btnKeepMine').fire('click');
  assert.equal(shown(kept, 'btnUseFile'), false);
  assert.match(noticeText(kept), /2 rules of yours kept/);
  await kept.byId('btnUndoRules').fire('click');
  assert.deepEqual(kept.local[RULES_KEY], before);

  const replaced = await openImport();
  await replaced.byId('btnUseFile').fire('click');
  assert.deepEqual(replaced.local[RULES_KEY].map(rule => [rule.category, rule.color, rule.confidence]), [
    ['Group 0', 'blue', 1], ['Older name', 'red', 1], ['Group 2', 'green', 0.4], ['Group 3', 'blue', 1], ['Group 1', 'red', 1]
  ], 'a colour the file leaves out stays');
  await replaced.byId('btnUndoRules').fire('click');
  assert.deepEqual(replaced.local[RULES_KEY], before, 'one Undo takes back the whole import');
  assert.equal(shown(replaced, 'btnUndoRules'), false);

  // A change made elsewhere is not undone with the import.
  const changed = await openImport();
  await changed.byId('btnKeepMine').fire('click');
  await changed.externalRules([...changed.local[RULES_KEY], savedRule(9)]);
  const now = structuredClone(changed.local[RULES_KEY]);
  await changed.byId('btnUndoRules').fire('click');
  assert.match(noticeText(changed), /^Not undone/);
  assert.deepEqual(changed.local[RULES_KEY], now);
});

test('an import says when an added rule can never match, and when a name is reserved', async () => {
  const options = await openOptions({ realRules: [] });
  await importFile(options, JSON.stringify([
    { pattern: 'mail.*.example.com/*', category: 'Mail' }, { pattern: 'example.com:8080/*', category: 'Local' },
    { pattern: '*.example.com/*', category: 'Example' }, { pattern: 'news.example/*', category: 'Review Later' }
  ]));
  assert.match(noticeText(options), /3 rules added/);
  assert.match(noticeText(options), /2 added rules can never match an address; see Status in the list/);
  assert.match(noticeText(options), /Not imported: 1 for “Review Later”/);
  assert.equal(options.byId('rulesNotice').dataset.type, 'warning');
  assert.equal(options.local[RULES_KEY].length, 3, 'nothing from the file is lost');
  assert.equal(options.byId('figRulesActive').textContent, '1');
});

test('manual add at capacity replaces an existing pattern but refuses a new one with a persistent message', async () => {
  const options = await openOptions({ realRules: savedRules(300) });
  options.byId('newRulePattern').value = 'https://brand-new.example/*';
  options.byId('newRuleCategory').value = 'Fresh';
  await options.byId('btnAddRule').fire('click');
  assert.match(options.byId('addRuleStatus').textContent, /limit of 300 rules is full/);
  assert.equal(options.byId('addRuleStatus').classList.contains('is-warning'), true);
  assert.equal(options.local[RULES_KEY].length, 300);
  assert.ok(!options.local[RULES_KEY].some(r => r.pattern === 'brand-new.example/*'));

  options.byId('newRulePattern').value = 'WWW.site4.example/*';
  options.byId('newRuleCategory').value = 'Changed';
  await options.byId('btnAddRule').fire('click');
  assert.equal(options.local[RULES_KEY][4].category, 'Group 4', 'a normalised duplicate is not replaced silently');
  assert.equal(options.byId('ruleReplace').classList.contains('hidden'), false);
  await options.byId('btnConfirmReplace').fire('click');
  assert.equal(options.local[RULES_KEY].length, 300);
  assert.equal(options.local[RULES_KEY][4].category, 'Changed');
});

test('filtering and export agree with the saved count', async () => {
  const options = await openOptions({ realRules: savedRules(12) });
  options.byId('searchRulesInput').value = 'site1';
  await options.byId('searchRulesInput').fire('input');
  assert.equal(visibleRows(options), 3, 'site1, site10 and site11');
  assert.equal(options.byId('figRulesSaved').textContent, '12', 'the figure counts saved rules, not rows');
  let exported = null;
  const create = URL.createObjectURL;
  URL.createObjectURL = blob => { exported = blob; return 'blob:test'; };
  try { await options.byId('btnExportRules').fire('click'); } finally { URL.createObjectURL = create; }
  assert.equal(JSON.parse(await exported.text()).length, 12, 'export is not narrowed by the filter');
});

test('a cancelled reset keeps every rule and its confirmation names rules and grouping memory', async () => {
  const prompts = [];
  const options = await openOptions({
    realRules: savedRules(3), confirmAnswer: false, confirmPrompts: prompts,
    storedLocal: { foldnex_exact_results_v1: { entries: { a: 1 } } }
  });
  await options.byId('btnClearRules').fire('click');
  assert.equal(options.local[RULES_KEY].length, 3);
  assert.ok('foldnex_exact_results_v1' in options.local);
  assert.match(prompts[0], /3 saved rules/);
  assert.match(prompts[0], /grouping memory/);
});

test('a refused clear says what happened and lists the rules that are still saved', async () => {
  let refuseReads = false;
  const options = await openOptions({
    realRules: savedRules(3), localGetHook: () => { if (refuseReads) throw new Error('refused'); }
  });
  const shown = () => [options.byId('rulesNotice').dataset.type, options.byId('rulesNotice').classList.contains('hidden')];
  refuseReads = true;
  await options.byId('btnClearRules').fire('click');
  assert.match(noticeText(options), /^Nothing was cleared: Chrome could not read the saved rules/);
  assert.deepEqual(shown(), ['error', false]);
  refuseReads = false;

  const { local } = globalThis.chrome.storage;
  const { remove } = local;
  local.remove = async () => { throw new Error('refused'); };
  try { await options.byId('btnClearRules').fire('click'); } finally { local.remove = remove; }
  assert.match(noticeText(options), /^Not everything was cleared: Chrome refused a change/);
  assert.deepEqual(shown(), ['error', false]);
  assert.notEqual(options.byId('toast').textContent, 'Rules and grouping memory cleared.');
  assert.equal(options.local[RULES_KEY].length, 3);
  assert.equal(visibleRows(options), 3);

  await options.byId('btnClearRules').fire('click');
  assert.equal(options.byId('rulesNotice').classList.contains('hidden'), true, 'a clear that works answers the refusal');
  assert.equal(options.byId('toast').textContent, 'Rules and grouping memory cleared.');
});

test('a refused export says so and claims no file', async () => {
  let refuseReads = false;
  const options = await openOptions({
    realRules: savedRules(2), localGetHook: () => { if (refuseReads) throw new Error('refused'); }
  });
  const create = URL.createObjectURL;
  for (const refuse of ['read', 'file']) {
    options.byId('rulesNotice').classList.add('hidden');
    refuseReads = refuse === 'read';
    URL.createObjectURL = () => { throw new Error('refused'); };
    try { await options.byId('btnExportRules').fire('click'); } finally { URL.createObjectURL = create; }
    assert.match(noticeText(options), /^Export failed: .*Nothing was exported/, refuse);
    assert.equal(options.byId('rulesNotice').dataset.type, 'error', refuse);
    assert.equal(options.byId('rulesNotice').classList.contains('hidden'), false, refuse);
    assert.notEqual(options.byId('toast').textContent, 'Rules exported.', refuse);
  }
  refuseReads = false;
  URL.createObjectURL = () => 'blob:test';
  try { await options.byId('btnExportRules').fire('click'); } finally { URL.createObjectURL = create; }
  assert.equal(options.byId('rulesNotice').classList.contains('hidden'), true, 'an export that works answers the refusal');
  assert.equal(options.byId('toast').textContent, 'Rules exported.');

  await importFile(options, JSON.stringify([{ pattern: 'new.example/*', category: 'New' }]));
  const summary = noticeText(options);
  URL.createObjectURL = () => { throw new Error('refused'); };
  try { await options.byId('btnExportRules').fire('click'); } finally { URL.createObjectURL = create; }
  assert.equal(noticeText(options), summary, 'the import can still be undone');
  assert.equal(options.byId('btnUndoRules').classList.contains('hidden'), false);
  assert.match(options.byId('toast').textContent, /^Export failed/);
});

test('rules are described once for each change, with the same words as a fresh description', async () => {
  const rules = [
    savedRule(1, { pattern: '*.corp.example/projects/*' }), savedRule(2, { pattern: '*.dev.corp.example/*' }),
    savedRule(3, { pattern: 'low.example/*', confidence: 0.4 })
  ];
  const describe = RealLearningCache.describeRules;
  let calls = 0;
  RealLearningCache.describeRules = function (list) { calls++; return describe.call(this, list); };
  try {
    const options = await openOptions({ realRules: rules });
    const texts = () => [...rowsOf(options)].map(row => cellText(row, 2));
    const before = texts();
    assert.equal(calls, 1);
    assert.match(before[0], /Overlaps 1 other rule; where both match, the exact site wins, then the nearer site, then the longer pattern/);
    await options.externalRules(structuredClone(rules));
    options.byId('searchRulesInput').value = 'corp';
    await options.byId('searchRulesInput').fire('input');
    options.byId('searchRulesInput').value = '';
    await options.byId('searchRulesInput').fire('input');
    assert.equal(calls, 1, 'the same rules and a filter need no new description');
    assert.deepEqual(texts(), before);

    const changed = [rules[0], savedRule(3, { pattern: 'low.example/*' })];
    await options.externalRules(changed);
    assert.equal(calls, 2);
    const reopened = await openOptions({ realRules: structuredClone(changed) });
    assert.deepEqual(texts(), [...rowsOf(reopened)].map(row => cellText(row, 2)));
    assert.doesNotMatch(texts().join(), /Overlaps|below/);
  } finally {
    RealLearningCache.describeRules = describe;
  }
});

test('a later explicit offline choice supersedes Cloud setup and survives reopening at #engine', async () => {
  // An older Cloud answer beside a local engine does not bring OpenAI forward: #engine shows the engine in use.
  const contradictory = await openOptions({ sync: { provider: 'offline', setupChoice: 'cloud' }, initialHash: '#engine' });
  assert.equal(contradictory.byId('providerSelectorName').textContent, 'Offline smart mode');
  assert.equal(contradictory.byId('pendingEngineNote').classList.contains('hidden'), true);
  const options = await openOptions({ sync: { provider: 'offline', setupChoice: 'cloud' }, initialHash: '#openai' });
  assert.equal(options.byId('providerSelectorName').textContent, 'OpenAI');
  await options.selectProvider('offline');
  assert.equal(options.sync.provider, 'offline');
  assert.equal(options.sync.setupChoice, 'offline');
  const reopened = await openOptions({ sync: options.sync, storedLocal: options.local, initialHash: '#engine' });
  assert.equal(reopened.byId('providerSelectorName').textContent, 'Offline smart mode');
  assert.equal(reopened.byId('pendingEngineNote').classList.contains('hidden'), true);
  // The #openai route still opens the intended draft.
  const route = await openOptions({ sync: options.sync, storedLocal: options.local, initialHash: '#openai' });
  assert.equal(route.byId('providerSelectorName').textContent, 'OpenAI');
  assert.match(route.byId('pendingEngineNote').textContent, /Draft, not saved: OpenAI/);
  assert.equal(route.sync.provider, 'offline');
});

test('an unsaved draft is labelled and the active engine stays identified', async () => {
  const options = await openOptions({ sync: { provider: 'offline' } });
  await options.selectProvider('openai');
  assert.match(options.byId('pendingEngineNote').textContent, /Draft, not saved: OpenAI.*keeps using Offline smart mode/);
  assert.equal(options.byId('figEngine').textContent, 'Offline smart mode');
  const tags = Object.fromEntries(options.root.querySelectorAll('.engine-tag')
    .filter(tag => tag.textContent).map(tag => [tag.textContent, true]));
  assert.deepEqual(Object.keys(tags).sort(), ['Active', 'Draft']);
});

test('going back from the OpenAI link to the active cloud engine does not call that engine a draft', async () => {
  const options = await openOptions({
    sync: { provider: 'groq' }, storedLocal: { groqApiKey: 'synthetic-key' }, initialHash: '#openai'
  });
  assert.match(options.byId('pendingEngineNote').textContent, /Draft, not saved: OpenAI/);
  await options.selectProvider('groq');
  assert.equal(options.byId('pendingEngineNote').classList.contains('hidden'), true);
  assert.equal(options.byId('providerSelectorName').textContent, ai.PROVIDER_CATALOG.groq.name);
  assert.equal(options.sync.provider, 'groq');
});

test('a failed engine save restores the saved choice and explains it', async () => {
  let fail = false;
  const options = await openOptions({ sync: { provider: 'offline' }, storedLocal: { groqApiKey: 'synthetic-key' }, syncSetHook: () => { if (fail) throw new Error('quota'); } });
  fail = true;
  await options.selectProvider('groq');
  assert.equal(options.sync.provider, 'offline');
  const checked = options.root.querySelectorAll('input[name="providerSelect"]').filter(radio => radio.checked);
  assert.deepEqual(checked.map(radio => radio.value), ['offline']);
  assert.equal(options.byId('providerSelectorName').textContent, 'Offline smart mode');
  assert.equal(options.byId('figEngine').textContent, 'Offline smart mode');
});

const checkedEngines = options => options.root.querySelectorAll('input[name="providerSelect"]').filter(radio => radio.checked).map(radio => radio.value);
const activeTags = options => options.byId('providerList').querySelectorAll('.engine-tag').filter(tag => tag.textContent === 'Active').length;

test('an engine saved without the record of this computer is shown as cleanups use it, and one click settles it', async () => {
  let refuse = false;
  const options = await openOptions({
    sync: { provider: 'offline' }, storedLocal: { groqApiKey: 'synthetic-key', [ENGINE_HERE_KEY]: { provider: 'offline', groupingStrategy: 'task' } },
    localSetHook: values => { if (refuse && values[ENGINE_HERE_KEY]) throw new Error('synthetic write failure'); }
  });
  refuse = true;
  await options.selectProvider('groq');
  assert.equal(options.sync.provider, 'groq');
  assert.equal(settingsStore.settingsHere({ ...options.sync, ...options.local }).provider, 'offline', 'what a cleanup here uses');
  assert.equal(options.byId('figEngine').textContent, 'Offline smart mode');
  assert.deepEqual(checkedEngines(options), ['offline']);
  assert.match(options.byId('toast').textContent, /^Groq is saved, but Chrome did not store that it was chosen on this computer/);
  assert.match(options.byId('engineNoticeText').textContent, /^Groq is saved for By task, but Chrome did not store/);
  refuse = false;
  await options.byId('btnEngineNotice').fire('click');
  assert.deepEqual({ ...options.local[ENGINE_HERE_KEY] }, { provider: 'groq', groupingStrategy: 'task' });
  assert.equal(options.byId('figEngine').textContent, 'Groq');
  assert.equal(options.byId('engineNotice').classList.contains('hidden'), true);
});

test('a refused record and a refused read leave the engine unknown until Try again', async () => {
  let refuse = false;
  const refused = keys => { if (refuse && [].concat(keys).includes(ENGINE_HERE_KEY)) throw new Error('synthetic storage failure'); };
  const options = await openOptions({
    sync: { provider: 'offline' }, storedLocal: { groqApiKey: 'synthetic-key', [ENGINE_HERE_KEY]: { provider: 'offline', groupingStrategy: 'task' } },
    localSetHook: values => refused(Object.keys(values)), localGetHook: refused
  });
  refuse = true;
  await options.selectProvider('groq');
  assert.equal(options.byId('figEngine').textContent, 'Unavailable');
  assert.deepEqual(checkedEngines(options), []);
  assert.equal(activeTags(options), 0);
  assert.equal(options.byId('readFailure').classList.contains('hidden'), false);
  assert.match(options.byId('toast').textContent, /could not check whether this computer uses it/);
  // A change reported meanwhile does not say what the unread record is.
  await options.updateSync({ provider: 'groq' });
  assert.equal(options.byId('figEngine').textContent, 'Unavailable');
  refuse = false;
  await options.byId('btnReadAgain').fire('click');
  assert.equal(options.byId('figEngine').textContent, 'Offline smart mode');
  assert.deepEqual(checkedEngines(options), ['offline']);
  assert.equal(options.byId('readFailure').classList.contains('hidden'), true);
  assert.match(options.byId('engineNoticeText').textContent, /^Groq is saved for By task, but Chrome did not store/);
});

test('an engine read again after a change in Sync can be confirmed, and one that comes back through Sync was chosen elsewhere', async () => {
  let refuse = false;
  let refuseRead = false;
  const hit = keys => [].concat(keys).includes(ENGINE_HERE_KEY);
  const options = await openOptions({
    sync: { provider: 'offline' }, storedLocal: { groqApiKey: 'synthetic-key', [ENGINE_HERE_KEY]: { provider: 'offline', groupingStrategy: 'task' } },
    localSetHook: values => { if (refuse && hit(Object.keys(values))) throw new Error('synthetic write failure'); },
    localGetHook: keys => { if (refuseRead && hit(keys)) throw new Error('synthetic read failure'); }
  });
  const notice = () => options.byId('engineNoticeText').textContent;
  const failure = () => options.byId('readFailureText').textContent;
  refuse = refuseRead = true;
  await options.selectProvider('groq');
  assert.equal(options.byId('figEngine').textContent, 'Unavailable');
  assert.match(failure(), /cannot show the active engine or what is switched on/);
  assert.equal(notice(), '');

  refuseRead = false;
  await options.updateSync({ provider: 'groq' });
  for (let turn = 0; turn < 4; turn++) await flush();
  assert.equal(options.byId('figEngine').textContent, 'Offline smart mode');
  assert.match(failure(), /cannot show what is switched on/, 'the engine is known again');
  assert.match(notice(), /^Groq is saved for By task, but Chrome did not store/);
  assert.equal(options.byId('engineNotice').classList.contains('hidden'), false);

  await options.updateSync({ provider: 'offline' });
  assert.equal(notice(), '');
  await options.updateSync({ provider: 'groq' });
  assert.match(notice(), /^Groq was chosen for By task on another computer/);
});

test('a key saved for an engine whose record is refused is not reported as the active engine', async () => {
  const options = await openOptions({
    sync: { provider: 'offline' }, storedLocal: { [ENGINE_HERE_KEY]: { provider: 'offline', groupingStrategy: 'task' } },
    localSetHook: values => { if (values[ENGINE_HERE_KEY]) throw new Error('synthetic write failure'); }
  });
  await options.selectProvider('groq');
  options.byId('compatibleApiKey').value = 'synthetic-groq-key';
  await options.byId('btnSaveCompatible').fire('click');
  assert.equal(options.local.groqApiKey, 'synthetic-groq-key');
  assert.equal(options.byId('figEngine').textContent, 'Offline smart mode');
  assert.match(options.byId('compatibleSaveStatus').textContent, /^Groq is saved, but Chrome did not store/);
});

test('By task saved without the record of this computer does not show the cloud engine as in use', async () => {
  let refuse = false;
  const options = await openOptions({
    sync: { provider: 'openai', groupingStrategy: 'site' },
    storedLocal: { openaiApiKey: 'synthetic-key', [ENGINE_HERE_KEY]: { provider: 'openai', groupingStrategy: 'site' } },
    localSetHook: values => { if (refuse && values[ENGINE_HERE_KEY]) throw new Error('synthetic write failure'); }
  });
  refuse = true;
  const strategies = options.root.querySelectorAll('input[name="groupingStrategy"]');
  strategies.forEach(input => { input.checked = input.value === 'task'; });
  await strategies.find(input => input.value === 'task').fire('change');
  assert.equal(options.sync.groupingStrategy, 'task');
  assert.equal(options.byId('figEngine').textContent, 'Offline smart mode');
  assert.match(options.byId('toast').textContent, /^By task is saved, but Chrome did not store/);
});

test('two choices that both fail show the stored engine, not the first unsaved one', async () => {
  const waits = [];
  let hold = false;
  const options = await openOptions({
    sync: { provider: 'offline' }, storedLocal: { groqApiKey: 'synthetic-key', xaiApiKey: 'synthetic-key' },
    syncSetHook: () => { if (hold) { const wait = deferred(); waits.push(wait); return wait.promise.then(() => { throw new Error('quota'); }); } }
  });
  hold = true;
  const first = options.selectProvider('groq');
  await flush();
  const second = options.selectProvider('xai');
  await flush();
  waits[0].resolve();
  await first;
  assert.deepEqual(checkedEngines(options), ['xai'], 'the older failure leaves the newer choice alone');
  waits[1].resolve();
  await second;
  assert.equal(options.sync.provider, 'offline');
  assert.equal(options.byId('figEngine').textContent, 'Offline smart mode');
  assert.deepEqual(checkedEngines(options), ['offline']);
});

test('a switch that Chrome neither saves nor reads closes until Try again', async () => {
  let refuse = false;
  const fail = () => { if (refuse) throw new Error('synthetic storage failure'); };
  const options = await openOptions({ sync: { provider: 'offline' }, syncSetHook: fail, syncGetHook: fail });
  refuse = true;
  options.byId('prefAutoGroup').checked = true;
  await options.byId('prefAutoGroup').fire('change');
  assert.equal(options.byId('prefAutoGroup').disabled, true);
  assert.equal(options.byId('figAutoGroup').textContent, 'Unavailable');
  // The engine was read before and no choice of it failed.
  assert.equal(options.byId('figEngine').textContent, 'Offline smart mode');
  assert.equal(options.byId('readFailureText').textContent, 'Saved settings could not be read, so this page cannot show what is switched on. Cleanups keep using what is saved.');
  refuse = false;
  await options.byId('btnReadAgain').fire('click');
  assert.equal(options.byId('prefAutoGroup').disabled, false);
  assert.equal(options.byId('prefAutoGroup').checked, false);
  assert.equal(options.byId('figAutoGroup').textContent, 'Off');
});

for (const [provider, key, page] of [
  ['gemini_api', 'geminiApiKey', { models: [{ name: 'models/synthetic', supportedGenerationMethods: ['generateContent'] }], nextPageToken: 'more' }],
  ['anthropic', 'anthropicApiKey', { data: [{ type: 'model', id: 'claude-synthetic' }], has_more: true, last_id: 'claude-synthetic' }]
]) {
  test(`another engine chosen while page one of the ${provider} list is pending ends the walk`, async t => {
    const originalFetch = globalThis.fetch;
    t.after(() => { globalThis.fetch = originalFetch; });
    const asked = [];
    const answer = deferred();
    // The answer still arrives, as one that was already on its way when the request was cancelled.
    globalThis.fetch = async (url, { signal }) => { asked.push({ url: String(url), signal }); await answer.promise; return { ok: true, status: 200, json: async () => page }; };
    const options = await openOptions({
      sync: { provider: 'offline' }, storedLocal: { [key]: 'synthetic-key' },
      catalogResponse: request => ai.listProviderModels(request.provider, request)
    });
    const opening = options.selectProvider(provider);
    for (let turn = 0; turn < 5; turn++) await flush();
    assert.equal(asked.length, 1);
    assert.equal(asked[0].signal.aborted, false);
    await options.selectProvider('offline');
    assert.equal(asked[0].signal.aborted, true, 'the request itself is cancelled');
    answer.resolve();
    await opening;
    for (let turn = 0; turn < 5; turn++) await flush();
    assert.equal(asked.length, 1, 'no further page is asked for');
    assert.equal(options.sync.provider, 'offline');
    assert.equal(options.byId('figEngine').textContent, 'Offline smart mode');
  });
}

for (const grantFirst of [true, false]) {
  test(`one grant loads the models once, for Refresh models, Save and Test connection (${grantFirst ? 'event before' : 'event after'} the answer)`, async () => {
    for (const button of ['btnRefreshCompatibleModels', 'btnSaveCompatible', 'btnTestCompatible']) {
      let granted = false;
      const added = [];
      const tell = () => added.forEach(listener => listener());
      const permissions = {
        async request() {
          if (granted) return true;
          granted = true;
          if (grantFirst) tell(); else setImmediate(tell);
          return true;
        },
        async contains() { return granted; },
        onAdded: { addListener: listener => added.push(listener) }, onRemoved: { addListener() {} }
      };
      const listed = [];
      const options = await openOptions({
        permissions, storedLocal: { openaiApiKey: 'synthetic-key' },
        catalogResponse: async request => {
          if (!granted) throw Object.assign(new Error('synthetic'), { code: 'permission' });
          listed.push(request);
          await flush();
          return ['gpt-6'];
        }
      });
      await options.byId(button).fire('click');
      for (let turn = 0; turn < 8; turn++) await flush();
      assert.equal(listed.length, 1, button);
      assert.deepEqual(options.byId('compatibleModelOptions').children.map(option => option.value), ['', 'gpt-6'], button);
      // A grant for another engine changes nothing for a list that is there.
      tell();
      for (let turn = 0; turn < 4; turn++) await flush();
      assert.equal(listed.length, 1, button);
      // Without a new grant each click loads the list again.
      await options.byId(button).fire('click');
      for (let turn = 0; turn < 8; turn++) await flush();
      assert.equal(listed.length, 2, button);
    }
  });
}

test('a connection result goes when Chrome Sync changes Priority, and stays when it repeats it', async () => {
  const options = await openOptions({ sync: { provider: 'openai', openaiPriority: true }, storedLocal: { openaiApiKey: 'synthetic-key' } });
  await options.byId('btnTestCompatible').fire('click');
  assert.match(options.byId('compatibleTestStatus').textContent, /^Test passed/);
  await options.updateSync({ openaiPriority: true });
  assert.match(options.byId('compatibleTestStatus').textContent, /^Test passed/);
  await options.updateSync({ openaiPriority: false });
  assert.equal(options.byId('prefOpenaiPriority').checked, false);
  assert.equal(options.byId('compatibleTestStatus').textContent, '');
});

test('an unused address that cannot be removed does not turn a finished Save into a failure', async () => {
  const options = await openOptions({ sync: { provider: 'offline', groqBaseUrl: 'https://proxy.example.com/v1' }, syncRemoveFails: true });
  await options.selectProvider('groq');
  options.byId('compatibleApiKey').value = 'synthetic-groq-key';
  await options.byId('btnSaveCompatible').fire('click');
  assert.equal(options.byId('compatibleSaveStatus').textContent, 'Saved. Groq is now the active engine.');
  assert.equal(options.sync.provider, 'groq');
});

test('Save empties an old OpenAI address that cannot be removed, or says that it failed', async () => {
  for (const refused of [false, true]) {
    const options = await openOptions({
      sync: { provider: 'openai' }, storedLocal: { openaiApiKey: 'synthetic-key' }, syncRemoveFails: true,
      syncSetHook: values => { if (refused && 'openaiBaseUrl' in values) throw new Error('synthetic write failure'); }
    });
    // It arrives through Sync from a computer that still runs version 1.0.0.
    options.sync.openaiBaseUrl = 'https://proxy.example.com/v1';
    await options.byId('btnSaveCompatible').fire('click');
    assert.equal(options.sync.openaiBaseUrl, refused ? 'https://proxy.example.com/v1' : '');
    assert.equal(options.byId('compatibleSaveStatus').textContent, refused ? 'Could not save. Try again.' : 'Saved.');
  }
});

test('missing key and incompatible model are distinguishable from a usable configuration', async () => {
  const missing = await openOptions({ sync: { provider: 'groq' } });
  assert.equal(missing.byId('figEngineStatus').textContent, 'Key missing');
  const incompatible = await openOptions({ sync: { provider: 'openai', openaiModel: 'o3-pro' }, storedLocal: { openaiApiKey: 'synthetic-key' } });
  const word = incompatible.byId('figEngineStatus').textContent;
  const usable = await openOptions({ sync: { provider: 'openai', openaiModel: 'gpt-6' }, storedLocal: { openaiApiKey: 'synthetic-key' } });
  assert.equal(usable.byId('figEngineStatus').textContent, 'Configured');
  assert.equal(word, 'Model unsupported');
  incompatible.byId('compatibleModel').value = 'gpt-6';
  await incompatible.byId('compatibleModel').fire('input');
  await incompatible.byId('btnSaveCompatible').fire('click');
  assert.equal(incompatible.byId('figEngineStatus').textContent, 'Configured', 'saving a supported model clears the warning');
});

// Issue #8: stable provider forms.
test('switching providers starts masked, with matching sections and no stale outcomes', async () => {
  const gate = deferred();
  const slow = await openOptions({
    sync: { provider: 'openai' },
    catalogResponse: async request => request.provider === 'openai' ? ['openai-only-model'] : [],
    savedSettingsResponse: async (number, values) => number === 3 ? gate.promise : values
  });
  await slow.byId('btnToggleCompatibleKey').fire('click');
  assert.equal(slow.byId('compatibleApiKey').type, 'text');
  slow.byId('compatibleApiKey').value = 'synthetic-key';
  await slow.byId('btnSaveCompatible').fire('click');
  await slow.byId('btnTestCompatible').fire('click');
  assert.match(slow.byId('compatibleTestStatus').textContent, /^Test passed/);
  assert.equal(slow.byId('compatibleSaveStatus').textContent, 'Saved.');
  await slow.selectProvider('anthropic');
  // The new provider's read is still pending: nothing of OpenAI shows as current.
  assert.equal(slow.byId('compatibleApiKey').type, 'password');
  assert.equal(slow.byId('btnToggleCompatibleKey').getAttribute('aria-label'), 'Show API key');
  assert.equal(slow.byId('oauthSection').classList.contains('hidden'), true);
  assert.equal(slow.byId('openaiPrioritySection').classList.contains('hidden'), true);
  assert.equal(slow.byId('compatibleProviderTitle').textContent, 'Anthropic · Claude configuration');
  assert.equal(slow.byId('compatibleApiKey').value, '');
  assert.equal(slow.byId('compatibleModelOptions').children.length, 1);
  assert.equal(slow.byId('compatibleTestStatus').textContent, '');
  assert.equal(slow.byId('compatibleSaveStatus').textContent, '');
  gate.resolve({ provider: 'anthropic' });
  await flush();

  // A failed read leaves defaults for the chosen provider, not the previous one.
  const failing = await openOptions({
    sync: { provider: 'openai', xaiModel: 'saved-model' }, storedLocal: { xaiApiKey: 'synthetic-stored-key' },
    savedSettingsResponse: async (number, values) => { if (number === 3) throw new Error('read failed'); return values; }
  });
  await failing.selectProvider('xai');
  assert.equal(failing.byId('oauthSection').classList.contains('hidden'), true);
  assert.equal(failing.byId('openaiPrioritySection').classList.contains('hidden'), true);
  assert.equal(failing.byId('compatibleApiKey').value, '');
  assert.equal(failing.byId('compatibleProviderTitle').textContent, `${PROVIDER_NAME_XAI} configuration`);
  // The form was never filled, so Save cannot replace what is stored; Try again reads it.
  assert.equal(failing.byId('btnSaveCompatible').disabled, true);
  await failing.byId('btnSaveCompatible').fire('click');
  assert.equal(failing.local.xaiApiKey, 'synthetic-stored-key');
  assert.equal(failing.sync.xaiModel, 'saved-model');
  assert.equal(failing.byId('btnRefreshCompatibleModels').textContent, 'Try again');
  await failing.byId('btnRefreshCompatibleModels').fire('click');
  assert.equal(failing.byId('compatibleApiKey').value, 'synthetic-stored-key');
  assert.equal(failing.byId('compatibleModel').value, 'saved-model');
  assert.equal(failing.byId('btnSaveCompatible').disabled, false);
  assert.equal(failing.byId('btnRefreshCompatibleModels').textContent, 'Refresh models');
});

test('a form whose engine is chosen while settings cannot be read stays closed until Try again fills it', async () => {
  const options = await openOptions({
    sync: { provider: 'gemini_api', geminiModel: 'saved-gemini' }, storedLocal: { geminiApiKey: 'synthetic-gemini-key' }, bootFails: true,
    savedSettingsResponse: async (number, values) => { if (number <= 2) throw new Error('read failed'); return values; }
  });
  await options.selectProvider('gemini_api');
  assert.equal(options.byId('btnSaveCompatible').disabled, true);
  await options.byId('btnSaveCompatible').fire('click');
  assert.equal(options.local.geminiApiKey, 'synthetic-gemini-key');
  assert.equal(options.sync.geminiModel, 'saved-gemini');
  await options.byId('btnRefreshCompatibleModels').fire('click');
  assert.equal(options.byId('compatibleApiKey').value, 'synthetic-gemini-key');
  assert.equal(options.byId('compatibleModel').value, 'saved-gemini');
  assert.equal(options.byId('btnSaveCompatible').disabled, false);
});

test('a failed first read shows no engine as chosen, so Offline smart mode can still be chosen', async () => {
  const options = await openOptions({
    sync: { provider: 'openai' }, bootFails: true,
    savedSettingsResponse: async (number, values) => { if (number === 1) throw new Error('read failed'); return values; }
  });
  // A browser fires change only for a radio that was not checked before the click.
  const checked = options.root.querySelectorAll('input[name="providerSelect"]').filter(radio => radio.checked);
  assert.deepEqual(checked.map(radio => radio.value), []);
  assert.equal(options.byId('figEngine').textContent, 'Unavailable', 'the default engine is not presented as the saved one');
  await options.selectProvider('offline');
  assert.equal(options.sync.provider, 'offline');
  assert.equal(options.byId('figEngine').textContent, 'Offline smart mode');
});

test('settings that cannot be read show one message, no engine or switch as saved, and the rules all the same', async () => {
  const options = await openOptions({
    sync: { provider: 'openai', oneClickIconMode: true, setupChoice: 'cloud' }, storedLocal: { openaiApiKey: 'synthetic-key' },
    realRules: savedRules(2), bootFails: true,
    savedSettingsResponse: async (number, values) => { if (number === 1) throw new Error('read failed'); return values; }
  });
  assert.equal(options.byId('readFailure').classList.contains('hidden'), false);
  assert.match(options.byId('readFailureText').textContent, /^Saved settings could not be read/);
  for (const id of ['figEngine', 'figEngineStatus', 'figStrategy', 'figToolbar', 'figAutoGroup']) {
    assert.equal(options.byId(id).textContent, 'Unavailable', id);
  }
  assert.equal(options.byId('prefOneClickMode').disabled, true);
  assert.doesNotMatch(options.byId('toolbarStatus').textContent, /Off/);
  const tags = options.byId('providerList').querySelectorAll('.engine-tag').map(tag => tag.textContent);
  assert.ok(tags.every(text => text === ''), 'no engine is tagged Active');
  assert.equal(options.byId('rulesTableBody').children.length, 2);

  await options.byId('btnReadAgain').fire('click');
  assert.equal(options.byId('readFailure').classList.contains('hidden'), true);
  assert.equal(options.byId('figEngine').textContent, 'OpenAI');
  assert.equal(options.byId('figEngineStatus').textContent, 'Configured');
  assert.equal(options.byId('prefOneClickMode').disabled, false);
  assert.equal(options.byId('figToolbar').textContent, 'On');
});

test('rules that cannot be read are not shown as an empty list, and leave the settings alone', async () => {
  let fail = true;
  const options = await openOptions({
    sync: { provider: 'offline' }, realRules: savedRules(2), bootFails: true,
    localGetHook: async keys => { if (fail && keys.includes(RULES_KEY)) throw new Error('read failed'); }
  });
  assert.equal(options.byId('figEngine').textContent, 'Offline smart mode');
  assert.equal(options.byId('figRulesSaved').textContent, 'Unavailable');
  assert.match(options.byId('readFailureText').textContent, /^Saved rules could not be read/);
  assert.equal(options.byId('noRulesMsg').classList.contains('hidden'), true);
  assert.equal(options.byId('rulesTable').classList.contains('hidden'), true);
  fail = false;
  await options.byId('btnReadAgain').fire('click');
  assert.equal(options.byId('figRulesSaved').textContent, '2');
  assert.equal(options.byId('rulesTable').classList.contains('hidden'), false);
  assert.equal(options.byId('readFailure').classList.contains('hidden'), true);
});

test('slow rules hold back nothing else, and are not called unavailable while they load', async () => {
  const gate = deferred();
  const options = await openOptions({
    sync: { provider: 'offline' }, realRules: savedRules(2), usage: { calls: 3 },
    localGetHook: async keys => { if (keys.includes(RULES_KEY)) await gate.promise; }
  });
  assert.equal(options.byId('figEngineStatus').textContent, 'Ready');
  assert.equal(options.byId('figRequests').textContent, '3');
  assert.equal(options.byId('figRulesSaved').textContent, '–');
  assert.doesNotMatch(OPTIONS_HTML, /<(?:dd|span)[^>]*>Unavailable</);
  gate.resolve();
  await flush();
  assert.equal(options.byId('figRulesSaved').textContent, '2');
});

test('a preference Chrome refuses to save returns to the stored value and says so', async () => {
  let fail = false;
  const options = await openOptions({
    sync: { provider: 'offline', groupingStrategy: 'task', modelUnloadAfter: '15m', openaiPriority: false },
    syncSetHook: () => { if (fail) throw new Error('quota'); }
  });
  fail = true;
  const strategies = options.root.querySelectorAll('input[name="groupingStrategy"]');
  strategies.forEach(input => { input.checked = input.value === 'site'; });
  await strategies.find(input => input.value === 'site').fire('change');
  assert.deepEqual(strategies.filter(input => input.checked).map(input => input.value), ['task']);
  assert.equal(options.byId('figStrategy').textContent, 'By task');
  assert.equal(options.byId('toast').textContent, 'Chrome could not save this setting.');
  for (const id of ['prefOneClickMode', 'prefAutoGroup', 'prefCollapseGroups', 'prefOpenaiPriority']) {
    options.byId(id).checked = true;
    await options.byId(id).fire('change');
    assert.equal(options.byId(id).checked, false, id);
  }
  assert.equal(options.byId('figToolbar').textContent, 'Off');
  assert.equal(options.byId('figAutoGroup').textContent, 'Off');
  options.byId('prefModelUnloadAfter').value = 'never';
  await options.byId('prefModelUnloadAfter').fire('change');
  assert.equal(options.byId('prefModelUnloadAfter').value, '15m');
});

test('arrow keys mark an engine without activating it; Use this engine switches', async () => {
  const asked = [];
  const permissions = { request(query) { asked.push(query); return Promise.resolve(true); }, async contains() { return true; } };
  const options = await openOptions({ sync: { provider: 'offline' }, storedLocal: { anthropicApiKey: 'synthetic-key', groqApiKey: 'synthetic-key' }, permissions });
  const key = type => options.byId('providerList').listeners[type].forEach(listener => listener({ key: 'ArrowDown' }));
  const hidden = () => options.byId('engineConfirm').classList.contains('hidden');
  assert.equal(hidden(), true);
  key('keydown');
  await options.selectProvider('anthropic');
  await options.selectProvider('groq');
  key('keyup');
  assert.equal(options.sync.provider, 'offline');
  assert.equal(asked.length, 0, 'no permission prompt on the way');
  assert.equal(options.catalogRequests.length, 0, 'no stored key is sent on the way');
  assert.equal(hidden(), false);
  assert.match(options.byId('engineConfirmText').textContent, /keeps using Offline smart mode.*continue with Groq/);
  await options.byId('btnUseEngine').fire('click');
  assert.equal(options.sync.provider, 'groq');
  assert.equal(hidden(), true);
  // Marking a row and coming back leaves nothing to confirm.
  key('keydown');
  await options.selectProvider('offline');
  assert.equal(hidden(), false);
  await options.selectProvider('groq');
  key('keyup');
  assert.equal(hidden(), true);
});

test('clicking the engine marked by arrow keys activates it once, though its checked radio fires no change', async () => {
  const asked = [];
  const saved = [];
  const permissions = { request(query) { asked.push(query); return Promise.resolve(true); }, async contains() { return true; } };
  const options = await openOptions({
    sync: { provider: 'offline' }, storedLocal: { anthropicApiKey: 'synthetic-key', groqApiKey: 'synthetic-key', xaiApiKey: 'synthetic-key' }, permissions,
    syncSetHook: values => { if (Object.hasOwn(values, 'provider')) saved.push(values.provider); }
  });
  const hidden = () => options.byId('engineConfirm').classList.contains('hidden');
  const emit = (type, event = {}) => options.byId('providerList').listeners[type].forEach(listener => listener(event));
  // As in a browser: the radio is checked before its click event, and change follows only if it was unchecked.
  const activate = async provider => {
    const radios = options.root.querySelectorAll('input[name="providerSelect"]');
    const radio = radios.find(item => item.value === provider);
    const wasChecked = radio.checked;
    radios.forEach(item => { item.checked = item === radio; });
    await radio.fire('click');
    if (!wasChecked) await radio.fire('change');
  };
  const arrowTo = async provider => {
    emit('keydown', { key: 'ArrowDown' });
    await activate(provider);
    emit('keyup', { key: 'ArrowDown' });
  };
  const pointerClick = async provider => { emit('pointerdown'); await activate(provider); };

  await arrowTo('anthropic');
  assert.deepEqual(saved, [], 'the click a browser sends for an arrow key only marks the row');
  assert.equal(asked.length, 0);
  assert.equal(hidden(), false);

  await pointerClick('anthropic');
  assert.equal(options.sync.provider, 'anthropic');
  assert.equal(options.byId('providerSelectorName').textContent, ai.PROVIDER_CATALOG.anthropic.name);
  assert.equal(hidden(), true);
  await pointerClick('anthropic');
  assert.deepEqual(saved, ['anthropic'], 'clicking the active engine again does nothing');
  assert.equal(asked.length, 1, 'one permission prompt');

  // Clicking a different row than the marked one selects only that row, once.
  await arrowTo('groq');
  assert.equal(hidden(), false);
  await pointerClick('xai');
  assert.deepEqual(saved, ['anthropic', 'xai']);
  assert.equal(options.sync.provider, 'xai');
  assert.equal(hidden(), true);
});

test('Use this engine on a marked engine without a saved key opens its draft and keeps the working engine', async () => {
  const options = await openOptions({ sync: { provider: 'groq', setupChoice: 'cloud' }, storedLocal: { groqApiKey: 'synthetic-key' } });
  const emit = (type, event = {}) => options.byId('providerList').listeners[type].forEach(listener => listener(event));
  emit('keydown', { key: 'ArrowDown' });
  await options.selectProvider('xai');
  emit('keyup', { key: 'ArrowDown' });
  assert.equal(options.byId('pendingEngineNote').classList.contains('hidden'), true, 'marking starts no draft');
  await options.byId('btnUseEngine').fire('click');
  assert.equal(options.sync.provider, 'groq');
  assert.equal(options.byId('engineConfirm').classList.contains('hidden'), true);
  assert.match(options.byId('pendingEngineNote').textContent, /^Draft, not saved: xAI · Grok\. Foldnex keeps using Groq/);
});

test('choosing an engine moves focus and scrolls to its settings', async () => {
  const options = await openOptions({ sync: { provider: 'offline' } });
  options.scrollLog.length = 0;
  await options.selectProvider('groq');
  assert.deepEqual(options.scrollLog, ['into:panel-compatible-details']);
  assert.ok(options.byId('panel-compatible-details').focused || options.byId('compatibleApiKey').focused);
});

test('refreshing the same catalogue keeps the list and selection; empty and failed answers keep a custom entry route', async () => {
  const wait = deferred();
  const options = await openOptions({
    sync: { provider: 'openai', openaiModel: 'gpt-6' }, storedLocal: { openaiApiKey: 'synthetic-key' },
    catalogResponse: async (_request, number) => {
      if (number === 1) return ['gpt-6', 'gpt-6-mini'];
      if (number === 2) return wait.promise;
      if (number === 3) return [];
      throw new Error('HTTP 503');
    }
  });
  const select = options.byId('compatibleModelOptions');
  const values = () => select.children.map(option => option.value);
  assert.deepEqual(values(), ['', 'gpt-6', 'gpt-6-mini']);
  assert.equal(select.value, 'gpt-6');
  const refreshing = options.byId('btnRefreshCompatibleModels').fire('click');
  await flush();
  assert.deepEqual(values(), ['', 'gpt-6', 'gpt-6-mini'], 'the list stays while the same connection refreshes');
  assert.equal(select.value, 'gpt-6');
  assert.equal(options.byId('compatibleCustomModel').classList.contains('hidden'), true);
  wait.resolve(['gpt-6', 'gpt-6-nano']);
  await refreshing;
  assert.deepEqual(values(), ['', 'gpt-6', 'gpt-6-nano']);
  await options.byId('btnRefreshCompatibleModels').fire('click'); // empty answer
  assert.deepEqual(values(), ['', 'gpt-6', 'gpt-6-nano'], 'an empty answer keeps the last list');
  assert.equal(options.byId('compatibleModelsStatus').classList.contains('is-warning'), true);
  await options.byId('btnRefreshCompatibleModels').fire('click'); // failure
  assert.equal(options.byId('compatibleModelsStatus').classList.contains('is-warning'), true);
  assert.equal(options.byId('compatibleModel').value, 'gpt-6');

  // A genuine connection change clears the list and exposes the custom field.
  options.byId('compatibleApiKey').value = 'synthetic-other-key';
  await options.byId('compatibleApiKey').fire('input');
  assert.deepEqual(values(), ['']);
  assert.equal(options.byId('compatibleCustomModel').classList.contains('hidden'), false);
});

test('a refused or failed first catalogue leaves the custom model field open', async () => {
  const options = await openOptions({ catalogError: 'HTTP 403', storedLocal: { openaiApiKey: 'synthetic-key' } });
  assert.deepEqual(options.byId('compatibleModelOptions').children.map(option => option.value), ['']);
  assert.equal(options.byId('compatibleCustomModel').classList.contains('hidden'), false);
});

test('a model ID is written out only where the list cuts it off', async () => {
  const longId = `gpt-6-${'very-long-synthetic-model-name-'.repeat(4)}2026-12-01`;
  const options = await openOptions({ sync: { provider: 'openai', openaiModel: longId }, models: [longId, 'gpt-6'], storedLocal: { openaiApiKey: 'synthetic-key' } });
  assert.equal(options.byId('compatibleModelFull').textContent, longId);
  assert.equal(options.byId('compatibleModelFull').classList.contains('hidden'), false);
  assert.equal(options.byId('compatibleModelOptions').title, longId);
  assert.equal(options.byId('compatibleModelOptions').children[1].title, longId);
  options.byId('compatibleModelOptions').value = 'gpt-6';
  await options.byId('compatibleModelOptions').fire('change');
  assert.equal(options.byId('compatibleModelFull').classList.contains('hidden'), true, 'a short ID fits');
  options.byId('compatibleModel').value = `${longId}-typed`;
  await options.byId('compatibleModel').fire('input');
  assert.equal(options.byId('compatibleModelFull').classList.contains('hidden'), true, 'its own field shows a custom ID');
});

test('Test and Save show distinct busy and outcome states and the form explains both requests', async () => {
  const test = deferred();
  const save = deferred();
  const options = await openOptions({ connectionResponse: () => test.promise, saveSecretsResponse: () => save.promise });
  assert.match(options.root.descendants().map(e => e.textContent).join(' '), /Test connection sends one grouping request made of two synthetic tabs/);
  const explained = options.byId('panel-compatible-details').descendants().map(element => element.textContent).join(' ');
  assert.match(explained, /The key you type is sent to [^.]* to list models, even before you save\./);
  options.byId('compatibleApiKey').value = 'synthetic-key';
  const testing = options.byId('btnTestCompatible').fire('click');
  await flush();
  assert.equal(options.byId('btnTestCompatible').textContent, 'Testing…');
  assert.equal(options.byId('btnSaveCompatible').textContent, 'Save provider');
  assert.match(options.byId('compatibleTestStatus').textContent, /Testing/);
  test.resolve({ json: { folders: [{ name: 'Project', ids: [0, 1] }] } });
  await testing;
  assert.match(options.byId('compatibleTestStatus').textContent, /Test passed/);
  assert.equal(options.byId('compatibleSaveStatus').textContent, '');

  const saving = options.byId('btnSaveCompatible').fire('click');
  await flush();
  assert.equal(options.byId('btnSaveCompatible').textContent, 'Saving…');
  assert.equal(options.byId('btnSaveCompatible').disabled, true);
  assert.equal(options.byId('btnTestCompatible').textContent, 'Test connection');
  save.resolve();
  await saving;
  assert.equal(options.byId('btnSaveCompatible').textContent, 'Save provider');
  assert.equal(options.byId('btnSaveCompatible').disabled, false);
  assert.match(options.byId('compatibleSaveStatus').textContent, /^Saved/);

  const failing = await openOptions({ connectionError: 'HTTP 401' });
  failing.byId('compatibleApiKey').value = 'synthetic-key';
  await failing.byId('btnTestCompatible').fire('click');
  assert.match(failing.byId('compatibleTestStatus').textContent, /Test failed\. API key missing or rejected/);
  assert.equal(failing.byId('compatibleTestStatus').classList.contains('is-warning'), true);

  const gemini = await openOptions({ sync: { provider: 'gemini_api' } });
  gemini.byId('compatibleApiKey').value = 'synthetic-gemini-key';
  await gemini.byId('btnSaveCompatible').fire('click');
  assert.match(gemini.byId('compatibleSaveStatus').textContent, /^Saved/);
  await gemini.byId('btnTestCompatible').fire('click');
  assert.match(gemini.byId('compatibleTestStatus').textContent, /Test passed/);
});

test('the displayed effort is the one every request sends, and stored preferences survive Save', async () => {
  const cases = [['openai', 'gpt-6-luna'], ['openai', 'gpt-5.5'], ['xai', 'grok-4']];
  for (const [provider, model] of cases) {
    const options = await openOptions({ sync: { provider, [`${provider}Model`]: model, [`${provider}ReasoningEffort`]: 'high' } });
    const shown = options.byId('compatibleReasoningEffort');
    const sent = ai.planReasoningEffort(provider, model);
    assert.equal(shown.tagName, 'SPAN', 'a line of text, not a control that never reacts');
    if (sent) assert.match(shown.textContent.toLowerCase(), new RegExp(`^${sent}`));
    else assert.equal(shown.textContent, 'Provider default');
    options.byId('compatibleApiKey').value = 'synthetic-key';
    await options.byId('btnTestCompatible').fire('click');
    if (options.requests.length) {
      assert.equal(options.requests[0].settings[`${provider}ReasoningEffort`], undefined, 'Test sends no separate effort field');
    }
    await options.byId('btnSaveCompatible').fire('click');
    if (ai.getReasoningEffortOptions(provider, model).length) {
      assert.equal(options.sync[`${provider}ReasoningEffort`], 'high', 'an existing preference is kept');
    }
  }
});

test('model memory shows only for Ollama on this device', async () => {
  const local = await openOptions({ sync: { provider: 'ollama' } });
  assert.equal(local.byId('onDeviceSettings').classList.contains('hidden'), false);
  const remote = await openOptions({ sync: { provider: 'ollama', ollamaBaseUrl: 'https://ollama.example.com/v1' } });
  assert.equal(remote.byId('onDeviceSettings').classList.contains('hidden'), true);
  await local.selectProvider('xai');
  assert.equal(local.byId('onDeviceSettings').classList.contains('hidden'), true);
});


// ---- Rule register: state, editing and form checks (#9) ----

const rowsOf = options => options.byId('rulesTableBody').children;
const cellText = (row, index) => {
  const walk = node => (node._text || '') + node.children.map(walk).join(' ');
  return walk(row.children[index]);
};
const fill = (options, pattern, category = 'Docs', color = 'blue') => {
  options.byId('newRulePattern').value = pattern;
  options.byId('newRuleCategory').value = category;
  options.byId('newRuleColor').value = color;
};
const buttonIn = (row, label) => row.descendants().find(node => node.tagName === 'BUTTON' && node.textContent === label);

test('a new rule shows its state, not invented usage, and the table has no count columns', async () => {
  const options = await openOptions({ realRules: [] });
  fill(options, 'https://www.Docs.example/guide/*', 'Docs');
  await options.byId('btnAddRule').fire('click');
  assert.equal(rowsOf(options).length, 1);
  assert.match(cellText(rowsOf(options)[0], 2), /Active/);
  assert.doesNotMatch(rowsOf(options)[0].descendants().map(n => n._text).join(' '), /100%|^1$/);
  assert.equal(options.byId('rulesTable').descendants().filter(n => n.tagName === 'TH').length, 4);
  assert.doesNotMatch(OPTIONS_HTML, /Confidence<\/th>|>Matches<\/th>/);
  assert.equal(options.byId('figRulesActive').textContent, '1');
});

test('the register separates active, below-threshold, host-wildcard and overlapping records', async () => {
  const options = await openOptions({ realRules: [
    savedRule(1, { pattern: 'docs.example/*' }),
    savedRule(2, { pattern: 'docs.example/guide/*' }),
    savedRule(3, { pattern: 'low.example/*', confidence: 0.4 }),
    savedRule(4, { pattern: 'mail.*.wild.example/*' }),
    savedRule(5, { pattern: 'seen.example/*', source: 'observed' })
  ] });
  const text = [...rowsOf(options)].map(row => cellText(row, 2));
  assert.match(text[0], /Active.*Overlaps 1 other rule/);
  assert.match(text[1], /Active.*Overlaps “docs\.example\/\*”|Active.*Overlaps/);
  assert.match(text[2], /Inactive.*40% is below the 60%/);
  assert.match(text[3], /Inactive.*a wildcard works only as/);
  assert.match(text[4], /Inactive.*Only rules you add or import/);
  assert.equal(options.byId('figRulesActive').textContent, '2');
  assert.equal(options.byId('figRulesSaved').textContent, '5');
});

test('the form refuses a pattern no address can match and explains it live', async () => {
  const options = await openOptions({ realRules: [] });
  fill(options, 'mail.*.example.com/*');
  await options.byId('newRulePattern').fire('input');
  assert.match(options.byId('newRulePatternStatus').textContent, /a wildcard works only as/);
  await options.byId('btnAddRule').fire('click');
  assert.deepEqual(options.local[RULES_KEY], []);
  assert.match(options.byId('addRuleStatus').textContent, /Rule not saved\. In the host a wildcard works only as/);
  fill(options, 'example.com:8080/*');
  await options.byId('btnAddRule').fire('click');
  assert.deepEqual(options.local[RULES_KEY], []);
  fill(options, 'example.com/docs/');
  await options.byId('btnAddRule').fire('click');
  assert.deepEqual(options.local[RULES_KEY], [], 'a trailing slash can never match');
  fill(options, 'example.com/docs/*');
  await options.byId('newRulePattern').fire('input');
  assert.equal(options.byId('newRulePatternStatus').textContent,
    'Will be saved as “example.com/docs/*” when you choose Add rule. Foldnex can match this pattern.');
});

const scopes = options => options.root.querySelectorAll('input[name="ruleScope"]');
const chooseScope = async (options, value) => {
  scopes(options).forEach(input => { input.checked = input.value === value; });
  await scopes(options).find(input => input.value === value).fire('change');
};
const chosenScope = options => scopes(options).find(input => input.checked)?.value;

test('a rule covers this site only or also everything below it, and Edit shows which', async () => {
  const options = await openOptions({ realRules: [] });
  assert.equal(chosenScope(options), 'only');
  fill(options, 'https://www.bank.example', 'Bank');
  await chooseScope(options, 'below');
  assert.match(options.byId('newRulePatternStatus').textContent, /^Will be saved as “\*\.bank\.example\/\*”/);
  await options.byId('btnAddRule').fire('click');
  assert.deepEqual(options.local[RULES_KEY].map(rule => rule.pattern), ['*.bank.example/*']);
  assert.equal(chosenScope(options), 'only', 'the next rule starts narrow');
  assert.match(cellText(rowsOf(options)[0], 2), /^Active/);

  await buttonIn(rowsOf(options)[0], 'Edit').fire('click');
  assert.equal(options.byId('newRulePattern').value, 'bank.example/*');
  assert.equal(chosenScope(options), 'below');
  await chooseScope(options, 'only');
  await options.byId('btnAddRule').fire('click');
  assert.deepEqual(options.local[RULES_KEY].map(rule => rule.pattern), ['bank.example/*']);

  // Typing the wildcard chooses the wider scope; an ending many sites share is refused.
  fill(options, '*.co.uk/*');
  await options.byId('newRulePattern').fire('input');
  assert.equal(chosenScope(options), 'below');
  await options.byId('btnAddRule').fire('click');
  assert.match(options.byId('addRuleStatus').textContent, /Rule not saved\. Many unrelated sites share/);
  assert.equal(options.local[RULES_KEY].length, 1);
});

test('the rule form submits with Enter, drops an answered message and shows the colour a group already has', async () => {
  const options = await openOptions({ realRules: [savedRule(1, { category: 'Work', color: 'red' })] });
  fill(options, 'docs.example/*', '');
  await options.byId('ruleForm').fire('submit');
  assert.equal(options.byId('addRuleStatus').textContent, 'Please enter both a URL pattern and a group name.');
  options.byId('newRuleCategory').value = 'Work';
  await options.byId('newRuleCategory').fire('input');
  assert.equal(options.byId('addRuleStatus').textContent, '');
  assert.equal(options.byId('newRuleColor').value, 'red');
  options.byId('newRulePattern').focused = false;
  await options.byId('ruleForm').fire('submit');
  assert.deepEqual(options.local[RULES_KEY].map(rule => [rule.pattern, rule.color]), [['site1.example/*', 'red'], ['docs.example/*', 'red']]);
  assert.equal(options.byId('newRulePattern').focused, true, 'ready for the next rule');

  await buttonIn(rowsOf(options)[0], 'Edit').fire('click');
  options.byId('newRuleCategory').value = '';
  await options.byId('btnAddRule').fire('click');
  assert.notEqual(options.byId('addRuleStatus').textContent, '');
  await options.byId('btnCancelRuleEdit').fire('click');
  assert.equal(options.byId('addRuleStatus').textContent, '', 'Cancel removes the message as well');
});

test('an open edit does not put back values that were changed elsewhere, and keeps the text when its rule is gone', async () => {
  const options = await openOptions({ realRules: savedRules(2) });
  await buttonIn(rowsOf(options)[0], 'Edit').fire('click');
  options.byId('newRuleColor').value = 'green';
  await options.externalRules([savedRule(0, { category: 'Newer name', updatedAt: 5 }), savedRule(1)]);
  await options.byId('btnAddRule').fire('click');
  assert.match(options.byId('ruleReplaceText').textContent, /changed elsewhere.*“Newer name” \(blue\).*“Group 0” \(green\)/);
  assert.equal(options.local[RULES_KEY][0].category, 'Newer name');
  await options.byId('btnConfirmReplace').fire('click');
  assert.deepEqual([options.local[RULES_KEY][0].category, options.local[RULES_KEY][0].color], ['Group 0', 'green']);

  await buttonIn(rowsOf(options)[0], 'Edit').fire('click');
  options.byId('newRuleCategory').value = 'Half typed';
  await options.externalRules([savedRule(1)]);
  assert.equal(options.byId('btnAddRule').textContent, 'Add rule');
  assert.equal(options.byId('newRulePattern').value, 'site0.example/*');
  assert.equal(options.byId('newRuleCategory').value, 'Half typed');
  assert.match(options.byId('addRuleStatus').textContent, /removed or got another pattern elsewhere/);
  await options.byId('btnAddRule').fire('click');
  assert.deepEqual(options.local[RULES_KEY].map(rule => rule.category), ['Group 1', 'Half typed']);
});

test('Undo puts a removed rule back as it was, also one that was only observed', async () => {
  const before = [savedRule(0), savedRule(1, { source: 'observed', confidence: 0.7, color: 'pink' }), savedRule(2)];
  const options = await openOptions({ realRules: structuredClone(before) });
  await buttonIn(rowsOf(options)[1], 'Remove').fire('click');
  assert.equal(options.local[RULES_KEY].length, 2);
  assert.equal(noticeText(options), 'Removed site1.example/* (Group 1).');
  await options.byId('btnUndoRules').fire('click');
  assert.deepEqual(options.local[RULES_KEY], before);
  assert.match(cellText(rowsOf(options)[1], 2), /Inactive.*Only rules you add or import/);
  assert.equal(options.byId('btnUndoRules').classList.contains('hidden'), true);
});

test('Undo keeps a rule that was saved elsewhere at the moment of the removal', async () => {
  const options = await openOptions({ realRules: savedRules(2) });
  const remove = RealLearningCache.deleteRule;
  RealLearningCache.deleteRule = async function (...args) {
    RealLearningCache.deleteRule = remove;
    await RealLearningCache.applyRules([{ pattern: 'new.example/*', category: 'New' }]);
    return remove.apply(this, args);
  };
  try { await buttonIn(rowsOf(options)[0], 'Remove').fire('click'); } finally { RealLearningCache.deleteRule = remove; }
  await options.byId('btnUndoRules').fire('click');
  assert.deepEqual(options.local[RULES_KEY].map(rule => rule.pattern), ['site0.example/*', 'site1.example/*', 'new.example/*']);
});

test('rules cleared elsewhere come back neither with Undo nor with Use the file', async () => {
  const undone = await openOptions({ realRules: savedRules(1) });
  await buttonIn(rowsOf(undone)[0], 'Remove').fire('click');
  await RealLearningCache.resetRules();
  await undone.byId('btnUndoRules').fire('click');
  assert.match(noticeText(undone), /^Not undone/);
  assert.equal(undone.local[RULES_KEY]?.length ?? 0, 0);

  const imported = await openOptions({ realRules: savedRules(1) });
  await importFile(imported, JSON.stringify([{ pattern: 'site0.example/*', category: 'From the file' }]));
  await RealLearningCache.resetRules();
  await imported.byId('btnUseFile').fire('click');
  assert.match(noticeText(imported), /Rules were cleared meanwhile/);
  assert.equal(imported.local[RULES_KEY]?.length ?? 0, 0);
});

test('of two records with the same path in two spellings, the opened one changes, and the other only on request', async () => {
  const before = [savedRule(1, { pattern: 'a.example/café/*', category: 'Older' }), savedRule(2, { pattern: 'a.example/caf%c3%a9/*', category: 'Coffee' })];
  for (const [opened, other] of [[0, 'Coffee'], [1, 'Older']]) {
    const options = await openOptions({ realRules: structuredClone(before) });
    await buttonIn(rowsOf(options)[opened], 'Edit').fire('click');
    options.byId('newRuleCategory').value = 'New name';
    await options.byId('btnAddRule').fire('click');
    assert.match(options.byId('ruleReplaceText').textContent, new RegExp(`^A rule for .* already sends tabs to “${other}”`));
    assert.deepEqual(options.local[RULES_KEY], before);
    await options.byId('btnConfirmReplace').fire('click');
    assert.deepEqual(options.local[RULES_KEY].map(rule => [rule.pattern, rule.category]), [['a.example/café/*', 'New name']]);
  }
  // A new pattern leaves the other record alone without a question.
  const options = await openOptions({ realRules: structuredClone(before) });
  await buttonIn(rowsOf(options)[0], 'Edit').fire('click');
  options.byId('newRulePattern').value = 'a.example/tea/*';
  await options.byId('btnAddRule').fire('click');
  assert.deepEqual(options.local[RULES_KEY].map(rule => rule.category), ['Coffee', 'Older']);
});

test('a rule that is moved to a group by an edit or a file takes the colour of the group, unless one is chosen', async () => {
  const before = [savedRule(1, { category: 'Work', color: 'blue' }), savedRule(2, { category: 'Work', color: 'green', updatedAt: 5 }), savedRule(3, { category: 'Home' })];
  const colours = options => options.local[RULES_KEY].map(rule => rule.color);
  const open = () => openOptions({ realRules: structuredClone(before) });

  const edited = await open();
  await buttonIn(rowsOf(edited)[0], 'Edit').fire('click');
  assert.equal(edited.byId('newRuleColor').value, 'green', 'the form shows what will be saved');
  edited.byId('newRulePattern').value = 'site1.example/x/*';
  await edited.byId('btnAddRule').fire('click');
  assert.deepEqual(colours(edited), ['green', 'blue', 'green']);

  const chosen = await open();
  await buttonIn(rowsOf(chosen)[0], 'Edit').fire('click');
  chosen.byId('newRuleColor').value = 'red';
  await chosen.byId('newRuleColor').fire('change');
  await chosen.byId('btnAddRule').fire('click');
  assert.deepEqual(colours(chosen), ['red', 'red', 'blue']);

  const imported = await open();
  await importFile(imported, JSON.stringify([{ pattern: 'site3.example/*', category: 'Work', color: 'blue' }]));
  assert.deepEqual(imported.byId('rulesNoticeList').children.map(item => item.textContent),
    ['site3.example/*: “Home” becomes “Work”, blue becomes green']);
  await imported.byId('btnUseFile').fire('click');
  assert.deepEqual(colours(imported), ['green', 'green', 'green']);
});

/** Run `change` as another Settings page would, just before the next write of this one. */
const beforeNextWrite = change => {
  const apply = RealLearningCache.applyRules;
  RealLearningCache.applyRules = async function (...args) {
    RealLearningCache.applyRules = apply;
    await change();
    return apply.apply(this, args);
  };
};
const patternsAndNames = options => options.local[RULES_KEY].map(rule => [rule.pattern, rule.category]);

test('a yes to replacing a rule covers the rule that was shown, not one saved elsewhere since', async () => {
  const options = await openOptions({ realRules: [savedRule(0), savedRule(1)] });
  fill(options, 'site0.example/*', 'Mine');
  await options.byId('btnAddRule').fire('click');
  assert.match(options.byId('ruleReplaceText').textContent, /already sends tabs to “Group 0”/);

  // Changed while the question is open; the added rule has nothing to do with it.
  await options.externalRules([savedRule(0, { category: 'Newer', updatedAt: 5 }), savedRule(1), savedRule(2)]);
  await options.byId('btnConfirmReplace').fire('click');
  assert.equal(options.local[RULES_KEY][0].category, 'Newer');
  assert.equal(options.byId('ruleReplace').classList.contains('hidden'), false);
  assert.match(options.byId('ruleReplaceText').textContent, /already sends tabs to “Newer”/);

  // Changed between the read and the write that follows the answer.
  beforeNextWrite(() => options.externalRules([savedRule(0, { category: 'Newest', updatedAt: 6 }), savedRule(1), savedRule(2)]));
  await options.byId('btnConfirmReplace').fire('click');
  assert.equal(options.local[RULES_KEY][0].category, 'Newest');
  assert.match(options.byId('ruleReplaceText').textContent, /already sends tabs to “Newest”/);

  await options.byId('btnConfirmReplace').fire('click');
  assert.deepEqual(patternsAndNames(options), [['site0.example/*', 'Mine'], ['site1.example/*', 'Group 1'], ['site2.example/*', 'Group 2']]);
  assert.equal(options.byId('ruleReplace').classList.contains('hidden'), true);
});

test('a rule saved elsewhere with the same pattern at the moment of an add is asked about, another one is kept', async () => {
  const options = await openOptions({ realRules: [savedRule(1)] });
  fill(options, 'site0.example/*', 'Mine');
  beforeNextWrite(() => options.externalRules([savedRule(1), savedRule(0)]));
  await options.byId('btnAddRule').fire('click');
  assert.deepEqual(patternsAndNames(options), [['site1.example/*', 'Group 1'], ['site0.example/*', 'Group 0']]);
  assert.match(options.byId('ruleReplaceText').textContent, /already sends tabs to “Group 0”/);
  await options.byId('btnKeepExisting').fire('click');

  fill(options, 'site5.example/*', 'Mine');
  beforeNextWrite(() => options.externalRules([...options.local[RULES_KEY], savedRule(2)]));
  await options.byId('btnAddRule').fire('click');
  assert.deepEqual(patternsAndNames(options).map(([pattern]) => pattern), ['site1.example/*', 'site0.example/*', 'site2.example/*', 'site5.example/*']);
});

test('an edit asks again when its rule or the one it would replace changes before the write', async () => {
  const options = await openOptions({ realRules: savedRules(3) });
  await buttonIn(rowsOf(options)[0], 'Edit').fire('click');
  options.byId('newRulePattern').value = 'site1.example/*';
  await options.byId('btnAddRule').fire('click');
  await options.externalRules([savedRule(0), savedRule(1, { color: 'red', updatedAt: 5 }), savedRule(2)]);
  await options.byId('btnConfirmReplace').fire('click');
  assert.equal(options.local[RULES_KEY].length, 3, 'also a changed colour is a change');
  assert.equal(options.byId('ruleReplace').classList.contains('hidden'), false);
  await options.byId('btnConfirmReplace').fire('click');
  assert.deepEqual(patternsAndNames(options), [['site1.example/*', 'Group 0'], ['site2.example/*', 'Group 2']]);

  await buttonIn(rowsOf(options)[1], 'Edit').fire('click');
  options.byId('newRuleCategory').value = 'Edited';
  beforeNextWrite(() => options.externalRules([options.local[RULES_KEY][0], savedRule(2, { category: 'Elsewhere', updatedAt: 5 })]));
  await options.byId('btnAddRule').fire('click');
  assert.equal(options.local[RULES_KEY][1].category, 'Elsewhere');
  assert.match(options.byId('ruleReplaceText').textContent, /changed elsewhere.*“Elsewhere”.*“Edited”/);
});

test('a yes given before the rules were cleared elsewhere saves nothing', async () => {
  const options = await openOptions({ realRules: savedRules(1) });
  fill(options, 'site0.example/*', 'Mine');
  await options.byId('btnAddRule').fire('click');
  await RealLearningCache.resetRules();
  await options.byId('btnConfirmReplace').fire('click');
  assert.equal(options.local[RULES_KEY]?.length ?? 0, 0);
  assert.match(options.byId('toast').textContent, /Rules were cleared while saving/);
});

test('Use the file asks again about rules that changed elsewhere, and leaves removed ones out', async () => {
  const options = await openOptions({ realRules: savedRules(3) });
  await importFile(options, JSON.stringify([0, 1, 2].map(i => ({ pattern: `site${i}.example/*`, category: `File ${i}` }))));
  await options.externalRules([savedRule(0), savedRule(1, { category: 'Newer', updatedAt: 5 }), savedRule(7)]);
  const now = structuredClone(options.local[RULES_KEY]);
  await options.byId('btnUseFile').fire('click');
  assert.deepEqual(options.local[RULES_KEY], now);
  assert.match(noticeText(options), /changed elsewhere meanwhile, so nothing was replaced\. 1 rule removed meanwhile, not added again\. 2 rules in the file differ/);
  assert.deepEqual(options.byId('rulesNoticeList').children.map(item => item.textContent), [
    'site0.example/*: “Group 0” becomes “File 0”', 'site1.example/*: “Newer” becomes “File 1”'
  ]);
  await options.byId('btnUseFile').fire('click');
  assert.deepEqual(patternsAndNames(options), [['site0.example/*', 'File 0'], ['site1.example/*', 'File 1'], ['site7.example/*', 'Group 7']]);
});

test('an import does not overwrite a rule that is saved elsewhere while the file is read', async () => {
  const options = await openOptions({ realRules: [savedRule(1)] });
  beforeNextWrite(() => options.externalRules([savedRule(1), savedRule(0)]));
  await importFile(options, JSON.stringify([{ pattern: 'site0.example/*', category: 'File' }]));
  assert.deepEqual(patternsAndNames(options), [['site1.example/*', 'Group 1'], ['site0.example/*', 'Group 0']]);
  assert.match(noticeText(options), /^Import stopped: rules changed elsewhere/);
});

test('the colour that an import itself gives an older rule of a group does not count as a change elsewhere', async () => {
  const options = await openOptions({ realRules: [
    savedRule(0, { category: 'Work', color: 'red' }), savedRule(1, { category: 'Work', color: 'green', updatedAt: 5 })
  ] });
  await importFile(options, JSON.stringify([
    { pattern: 'new.example/*', category: 'Work' }, { pattern: 'site0.example/*', category: 'Home' }
  ]));
  assert.equal(options.local[RULES_KEY][0].color, 'green');
  await options.byId('btnUseFile').fire('click');
  assert.equal(options.local[RULES_KEY][0].category, 'Home');
});

test('stored records that are no rules are listed as invalid and can only be removed', async () => {
  const options = await openOptions({ realRules: [null, savedRule(1), { pattern: 7, note: 'hand edited' }] });
  assert.equal(rowsOf(options).length, 3);
  assert.equal(options.byId('figRulesActive').textContent, '1');
  assert.match(cellText(rowsOf(options)[2], 2), /Inactive.*Not a valid rule/);
  assert.equal(buttonIn(rowsOf(options)[2], 'Edit'), undefined);
  await buttonIn(rowsOf(options)[2], 'Remove').fire('click');
  await buttonIn(rowsOf(options)[0], 'Remove').fire('click');
  assert.deepEqual(options.local[RULES_KEY], [savedRule(1)]);
});

test('a duplicate needs an explicit replacement choice, and keeping the existing rule changes nothing', async () => {
  const before = [savedRule(1, { pattern: 'a.example/*', category: 'Old' }), savedRule(2)];
  const options = await openOptions({ realRules: structuredClone(before) });
  fill(options, 'HTTPS://A.example/*', 'New');
  await options.byId('btnAddRule').fire('click');
  assert.match(options.byId('ruleReplaceText').textContent, /already sends tabs to “Old”/);
  await options.byId('btnKeepExisting').fire('click');
  assert.equal(options.byId('ruleReplace').classList.contains('hidden'), true);
  assert.deepEqual(options.local[RULES_KEY], before);
  await options.byId('btnAddRule').fire('click');
  await options.byId('btnConfirmReplace').fire('click');
  assert.equal(options.local[RULES_KEY].length, 2);
  assert.equal(options.local[RULES_KEY][0].category, 'New');
  assert.deepEqual(options.local[RULES_KEY][1], before[1]);
});

test('Edit pre-fills the form, Save changes keeps other rules and the filter, Cancel changes nothing', async () => {
  const before = savedRules(4);
  const options = await openOptions({ realRules: structuredClone(before) });
  options.byId('searchRulesInput').value = 'site';
  await options.byId('searchRulesInput').fire('input');
  await buttonIn(rowsOf(options)[1], 'Edit').fire('click');
  assert.equal(options.byId('newRulePattern').value, 'site1.example/*');
  assert.equal(options.byId('newRuleCategory').value, 'Group 1');
  assert.equal(options.byId('btnAddRule').textContent, 'Save changes');
  assert.equal(options.byId('newRulePatternStatus').textContent, 'Foldnex can match this pattern.');
  options.byId('newRulePattern').value = 'moved.example/*';
  await options.byId('newRulePattern').fire('input');
  assert.match(options.byId('newRulePatternStatus').textContent, /^Will be saved as “moved\.example\/\*” when you choose Save changes\./);
  assert.equal(options.byId('btnCancelRuleEdit').classList.contains('hidden'), false);

  await options.byId('btnCancelRuleEdit').fire('click');
  assert.deepEqual(options.local[RULES_KEY], before);
  assert.equal(options.byId('btnAddRule').textContent, 'Add rule');
  assert.equal(options.byId('newRulePattern').value, '');
  assert.equal(options.byId('searchRulesInput').value, 'site');

  await buttonIn(rowsOf(options)[1], 'Edit').fire('click');
  options.byId('newRuleCategory').value = 'Renamed';
  await options.byId('btnAddRule').fire('click');
  assert.equal(options.local[RULES_KEY].length, 4);
  assert.equal(options.local[RULES_KEY][1].category, 'Renamed');
  for (const i of [0, 2, 3]) assert.deepEqual(options.local[RULES_KEY][i], before[i]);
  assert.equal(options.byId('searchRulesInput').value, 'site');
  assert.equal(rowsOf(options).length, 4);
});

test('editing a pattern replaces the old record, even at capacity, and onto an existing pattern only on request', async () => {
  const options = await openOptions({ realRules: savedRules(300) });
  await buttonIn(rowsOf(options)[2], 'Edit').fire('click');
  options.byId('newRulePattern').value = 'moved.example/*';
  await options.byId('btnAddRule').fire('click');
  assert.equal(options.local[RULES_KEY].length, 300);
  assert.ok(options.local[RULES_KEY].some(r => r.pattern === 'moved.example/*'));
  assert.ok(!options.local[RULES_KEY].some(r => r.pattern === 'site2.example/*'));

  await buttonIn(rowsOf(options)[0], 'Edit').fire('click');
  options.byId('newRulePattern').value = 'site7.example/*';
  await options.byId('btnAddRule').fire('click');
  assert.equal(options.byId('ruleReplace').classList.contains('hidden'), false);
  assert.equal(options.local[RULES_KEY].length, 300);
  await options.byId('btnConfirmReplace').fire('click');
  assert.equal(options.local[RULES_KEY].length, 299, 'the old record and the replaced one become one');
  assert.ok(!options.local[RULES_KEY].some(r => r.pattern === 'site0.example/*'));
});

test('filtering finds patterns and group names, and removal leaves an accurate register', async () => {
  const options = await openOptions({ realRules: [
    savedRule(1, { pattern: 'alpha.example/*', category: 'Reading' }),
    savedRule(2, { pattern: 'alpha.example/news/*', category: 'News' }),
    savedRule(3, { pattern: 'beta.example/*', category: 'Alpha tools' })
  ] });
  const search = options.byId('searchRulesInput');
  search.value = 'alpha';
  await search.fire('input');
  assert.equal(rowsOf(options).length, 3, 'two patterns and one group name');
  search.value = 'reading';
  await search.fire('input');
  assert.equal(rowsOf(options).length, 1);
  search.value = 'zzz';
  await search.fire('input');
  assert.equal(options.byId('noRuleMatches').classList.contains('hidden'), false);
  assert.equal(options.byId('noRulesMsg').classList.contains('hidden'), true);

  search.value = '';
  await search.fire('input');
  assert.match(cellText(rowsOf(options)[0], 2), /Overlaps/);
  await buttonIn(rowsOf(options)[1], 'Remove').fire('click');
  assert.equal(options.local[RULES_KEY].length, 2);
  assert.equal(rowsOf(options).length, 2);
  assert.doesNotMatch(cellText(rowsOf(options)[0], 2), /Overlaps/, 'the overlap note goes with the removed rule');
  assert.equal(options.byId('figRulesSaved').textContent, '2');
  for (const row of [...rowsOf(options)]) await buttonIn(row, 'Remove').fire('click');
  assert.equal(options.byId('noRulesMsg').classList.contains('hidden'), false);
  assert.equal(options.byId('noRuleMatches').classList.contains('hidden'), true);
});

test('removing the rule being edited closes the edit, and the group name limit shows before shortening', async () => {
  const options = await openOptions({ realRules: savedRules(2) });
  await buttonIn(rowsOf(options)[0], 'Edit').fire('click');
  await buttonIn(rowsOf(options)[0], 'Remove').fire('click');
  assert.equal(options.byId('btnAddRule').textContent, 'Add rule');
  assert.equal(options.byId('newRulePattern').value, '');

  options.byId('newRuleCategory').value = 'A'.repeat(45);
  await options.byId('newRuleCategory').fire('input');
  assert.match(options.byId('newRuleCategoryStatus').textContent, /45 characters\. Only the first 40 are kept/);
  assert.match(OPTIONS_HTML, /Names keep up to 40 characters/);
});

test('rule guidance says only active rules keep tabs out of provider requests', () => {
  assert.match(OPTIONS_HTML, /matched by an active rule[^<]*left out of provider requests/);
  assert.doesNotMatch(OPTIONS_HTML, /Never sent\.<\/b> Tabs a rule matches/);
});

// ---- Rule rows and model options are reused, not rebuilt (#17) ----

const rowsSnapshot = options => [...rowsOf(options)];
const created = async action => {
  const before = FakeElement.created;
  await action();
  return FakeElement.created - before;
};

test('300 synthetic rules: filtering and a single edit keep unrelated rows, and churn is measured', async t => {
  for (const size of [0, 5, 300]) {
    const before = FakeElement.created;
    const options = await openOptions({ realRules: savedRules(size) });
    const opening = FakeElement.created - before;
    assert.equal(rowsOf(options).length, size);
    if (size === 0) {
      assert.equal(options.byId('noRulesMsg').classList.contains('hidden'), false);
      continue;
    }
    const all = rowsSnapshot(options);
    const search = options.byId('searchRulesInput');
    search.value = 'site1';
    const narrowing = await created(() => search.fire('input'));
    const narrowed = rowsSnapshot(options);
    assert.ok(narrowed.length > 0 && narrowed.length < size || size === 5);
    assert.ok(narrowed.every(row => all.includes(row)), 'visible rows survive filtering');
    assert.equal(narrowing, 0, 'filtering creates no elements');
    search.value = '';
    const widening = await created(() => search.fire('input'));
    assert.equal(widening, 0, 'clearing the filter reuses the cached rows');
    assert.deepEqual(rowsSnapshot(options), all);

    // One edit: only that row is rebuilt.
    await buttonIn(rowsOf(options)[2], 'Edit').fire('click');
    options.byId('newRuleCategory').value = 'Renamed';
    const editing = await created(() => options.byId('btnAddRule').fire('click'));
    const after = rowsSnapshot(options);
    assert.equal(after.length, size);
    assert.notEqual(after[2], all[2]);
    assert.deepEqual(after.filter((_, i) => i !== 2), all.filter((_, i) => i !== 2), 'unrelated rows are the same elements');
    assert.match(cellText(after[2], 1), /Renamed/);
    assert.ok(editing < 60, `a single edit created ${editing} elements`);
    t.diagnostic(`${size} rules: open ${opening} elements, narrow ${narrowing}, widen ${widening}, one edit ${editing}`);
  }
});

test('a local write and its notification leave the filter, the edit form and the Remove target intact; external changes appear', async () => {
  const options = await openOptions({ realRules: savedRules(6) });
  const search = options.byId('searchRulesInput');
  search.value = 'group 4';
  await search.fire('input');
  assert.equal(rowsOf(options).length, 1);
  options.byId('newRulePattern').value = 'draft.example/*';
  options.byId('newRuleCategory').value = 'Draft';
  const row = rowsOf(options)[0];

  // An external addition: shown only if it matches; the filter and the draft stay.
  await options.externalRules([...options.local[RULES_KEY], savedRule(40, { category: 'Group 4 extra' })]);
  assert.equal(search.value, 'group 4');
  assert.equal(rowsOf(options).length, 2);
  assert.equal(rowsOf(options)[0], row, 'the existing row is kept');
  assert.equal(options.byId('newRulePattern').value, 'draft.example/*');
  assert.equal(options.byId('figRulesSaved').textContent, '7');

  // Remove acts on the row's own rule, even after the list changed under it.
  await buttonIn(rowsOf(options)[1], 'Remove').fire('click');
  assert.deepEqual(options.local[RULES_KEY].map(r => r.pattern), savedRules(6).map(r => r.pattern));
  assert.equal(rowsOf(options).length, 1);
  assert.equal(rowsOf(options)[0], row);

  // A local write and its notification together build nothing twice.
  const churn = await created(() => buttonIn(rowsOf(options)[0], 'Remove').fire('click'));
  assert.equal(churn, 0, 'removing the only visible row creates no elements');
  assert.equal(rowsOf(options).length, 0);
  assert.equal(options.byId('noRuleMatches').classList.contains('hidden'), false);
  assert.equal(search.value, 'group 4');
});

test('a changed rule list read while another read is running is coalesced and ends on the newest data', async () => {
  const options = await openOptions({ realRules: savedRules(3) });
  const before = rowsSnapshot(options);
  await options.externalRules(savedRules(3));
  assert.deepEqual(rowsSnapshot(options), before, 'an identical notification does no DOM work');
  await Promise.all([
    options.externalRules(savedRules(2)),
    options.externalRules(savedRules(4))
  ]);
  assert.equal(rowsOf(options).length, 4);
  assert.equal(rowsOf(options)[0], before[0]);
});

test('a 300-model catalogue keeps selection and a custom entry across refresh, and a late older answer never wins', async () => {
  const models = Array.from({ length: 300 }, (_, i) => `synthetic-model-${i}`);
  const first = deferred();
  const second = deferred();
  const options = await openOptions({
    sync: { provider: 'openai', openaiModel: 'synthetic-model-150' }, storedLocal: { openaiApiKey: 'synthetic-key' },
    catalogResponse: async (_request, number) => {
      if (number === 1) return models;
      if (number === 2) return first.promise;
      if (number === 3) return second.promise;
      return models;
    }
  });
  const select = options.byId('compatibleModelOptions');
  assert.equal(select.children.length, 301);
  assert.equal(select.value, 'synthetic-model-150');
  const optionsBefore = [...select.children];

  // An identical refresh reuses every option element.
  const same = options.byId('btnRefreshCompatibleModels').fire('click');
  first.resolve(models);
  await same;
  assert.ok(select.children.every((option, i) => option === optionsBefore[i]));
  assert.equal(select.value, 'synthetic-model-150');

  // A custom entry survives a refresh that does not list it.
  options.byId('compatibleModel').value = 'my-custom-model';
  const newer = ['synthetic-model-new', ...models.slice(0, 5)];
  const slow = options.byId('btnRefreshCompatibleModels').fire('click');
  second.resolve(newer);
  await slow;
  assert.equal(options.byId('compatibleModel').value, 'my-custom-model');
  assert.equal(select.value, '');
  assert.equal(options.byId('compatibleCustomModel').classList.contains('hidden'), false);
  assert.deepEqual(select.children.map(option => option.value), ['', ...newer]);
});

test('out-of-order catalogue answers: the newer request wins even when the older one arrives last', async () => {
  const older = deferred();
  const newer = deferred();
  const options = await openOptions({
    sync: { provider: 'openai', openaiModel: 'gpt-6' }, storedLocal: { openaiApiKey: 'synthetic-key' },
    catalogResponse: async (_request, number) => number === 1 ? ['gpt-6'] : number === 2 ? older.promise : newer.promise
  });
  const select = options.byId('compatibleModelOptions');
  const a = options.byId('btnRefreshCompatibleModels').fire('click');
  const b = options.byId('btnRefreshCompatibleModels').runHandlers('click');
  await flush();
  newer.resolve(['gpt-6', 'newer-model']);
  await b;
  older.resolve(['gpt-6', 'older-model']);
  await a;
  assert.deepEqual(select.children.map(option => option.value), ['', 'gpt-6', 'newer-model']);
});

test('Settings shows the shortcuts Chrome has assigned and labels suggested defaults only for unassigned ones', async () => {
  const assigned = await openOptions({ commands: [{ name: 'group-tabs', shortcut: 'Ctrl+Shift+Y' }, { name: 'ungroup-tabs', shortcut: '⇧⌘Z' }] });
  assert.equal(assigned.byId('shortcutTabKeys').textContent, 'Ctrl + Shift + Y');
  assert.equal(assigned.byId('shortcutTabKeys').classList.contains('hidden'), false);
  assert.equal(assigned.byId('shortcutTabNote').textContent, '');
  assert.equal(assigned.byId('shortcutUngroupKeys').textContent, '⇧⌘Z');
  assert.doesNotMatch(OPTIONS_HTML, /Alt \+ G|Alt \+ U/, 'no hard-coded suggestion in the page');

  const unassigned = await openOptions({ commands: [{ name: 'group-tabs', shortcut: '' }, { name: 'ungroup-tabs', shortcut: '' }] });
  assert.equal(unassigned.byId('shortcutTabKeys').classList.contains('hidden'), true);
  assert.match(unassigned.byId('shortcutTabNote').textContent, /^Not assigned\. Suggested default, not active: Alt \+ G \(Mac ⌃⇧G\)$/);
  assert.match(unassigned.byId('shortcutUngroupNote').textContent, /Suggested default, not active: Alt \+ U/);

  const unreadable = await openOptions({ commands: new Error('synthetic failure') });
  assert.match(unreadable.byId('shortcutTabNote').textContent, /could not be read/);
  // Chrome follows no link from a page to chrome://, so the click opens a tab.
  await unreadable.byId('shortcutsLink').fire('click');
  assert.deepEqual(unreadable.openedTabs, ['chrome://extensions/shortcuts']);
});

// ---- #14: effective behaviour beside the saved preference ----

test('site mode shows Auto-group inactive for that strategy, and task mode shows it on', async () => {
  const options = await openOptions({ sync: { provider: 'offline', groupingStrategy: 'site', autoGroupNewTabs: true } });
  assert.equal(options.byId('prefAutoGroup').checked, true, 'the saved preference stays on');
  assert.equal(options.byId('figAutoGroup').textContent, 'Inactive');
  assert.match(options.byId('autoGroupStatus').textContent, /^Now: Inactive\. Saved on, but Auto-group works only in By task/);
  await options.updateSync({ groupingStrategy: 'task' });
  assert.equal(options.byId('figAutoGroup').textContent, 'On');
  assert.match(options.byId('autoGroupStatus').textContent, /^Now: On\./);
  await options.updateSync({ autoGroupNewTabs: false });
  assert.equal(options.byId('figAutoGroup').textContent, 'Off');
});

test('direct toolbar mode awaiting setup reads the same in its figure, switch note and confirmation', async () => {
  const options = await openOptions({ sync: { provider: 'offline', oneClickIconMode: true } });
  assert.equal(options.byId('figToolbar').textContent, 'Awaiting setup');
  assert.match(options.byId('toolbarStatus').textContent, /^Now: Awaiting setup\. Saved on, but the icon still opens the popup until you answer setup/);
  await options.byId('prefOneClickMode').fire('change');
  const toast = options.root.descendants().map(node => node.textContent).find(text => /Run from toolbar saved/.test(text));
  assert.match(toast || '', /Run from toolbar saved, awaiting setup: the icon opens the popup until setup is answered/);
  await options.updateSync({ setupChoice: 'offline' });
  assert.equal(options.byId('figToolbar').textContent, 'On');
  assert.match(options.byId('toolbarStatus').textContent, /^Now: On\. The toolbar icon cleans up the current window immediately/);
  const answered = await openOptions({ sync: { provider: 'offline', oneClickIconMode: true, setupChoice: 'offline' } });
  assert.equal(answered.byId('figToolbar').textContent, 'On');
  const off = await openOptions({ sync: { provider: 'offline', setupChoice: 'offline' } });
  assert.equal(off.byId('figToolbar').textContent, 'Off');
});

test('a site run shows no ceiling, even when an older record stored one', async () => {
  const options = await openOptions({ run: { provider: 'offline', strategy: 'site', source: 'site-category', tabsGrouped: 40, groupsCreated: 5, groupCeiling: 12 } });
  assert.equal(options.byId('diagOutcome').textContent, '40 tabs in 5 groups');
  await options.updateRun({ provider: 'offline', strategy: 'site', source: 'site-category', groupCeiling: null, groupLimit: null });
  assert.doesNotMatch(options.byId('diagOutcome').textContent, /ceiling|target|limit/);
});

test('a reached limit, an unchecked result and a completed assessment read differently', async () => {
  const task = { provider: 'offline', strategy: 'task', source: 'offline', tabsGrouped: 20, groupsCreated: 4, groupCeiling: 6, groupLimit: 30 };
  const options = await openOptions({ run: { ...task, qualityAssessed: true, qualityFlags: [] } });
  assert.equal(options.byId('diagOutcome').textContent, '20 tabs in 4 groups', 'a target or limit that was not reached is not mentioned');
  assert.equal(options.byId('diagQuality').textContent, 'Checked · nothing to report');
  await options.updateRun({ ...task, groupsCreated: 30, tabsGrouped: 90, qualityAssessed: false });
  assert.equal(options.byId('diagOutcome').textContent, '90 tabs in 30 groups · limit of 30 groups reached');
  assert.equal(options.byId('diagQuality').textContent, 'Not checked');
  await options.updateRun({ provider: 'offline', strategy: 'site', source: 'site-category', qualityFlags: [] });
  assert.equal(options.byId('diagQuality').textContent, 'Not checked · grouping by site is not assessed');
  // An older task record without the marker is not claimed as passed.
  await options.updateRun({ ...task });
  assert.equal(options.byId('diagQuality').textContent, 'Nothing recorded · older record, perhaps not checked');
  await options.updateRun({ ...task, qualityAssessed: true, qualityFlags: ['oversized'], qualityValues: { oversized: 9 } });
  assert.equal(options.byId('diagQuality').textContent, 'A group was too broad at 9 tabs');
});

test('cached, local, late, upkeep and fallback runs describe model work and unknown usage', async () => {
  const base = { provider: 'openai', strategy: 'task', modelCalls: { plan: 0 } };
  const options = await openOptions({ run: { ...base, source: 'exact-cache' } });
  const read = () => ['diagSource', 'diagTokens', 'diagReasoning', 'diagReasoningTokens'].map(id => options.byId(id).textContent);
  assert.deepEqual(read(), ['Reused the last result', 'None: nothing was sent', 'Not used', 'Not used']);
  await options.updateRun({ ...base, source: 'plan-upkeep' });
  assert.deepEqual(read(), ['Kept the earlier plan and placed new tabs', 'None: nothing was sent', 'Not used', 'Not used']);
  await options.updateRun({ ...base, source: 'plan-offer' });
  assert.equal(options.byId('diagTokens').textContent, 'None: nothing was sent');
  await options.updateRun({ provider: 'offline', strategy: 'task', source: 'offline', modelCalls: {} });
  assert.deepEqual(read(), ['Grouped on this device', 'None: nothing was sent', 'Not used', 'Not used']);
  // A late plan still running has reported nothing yet.
  await options.updateRun({ ...base, source: 'plan-pending', modelCalls: { plan: 1 }, reasoningEffort: 'low' });
  assert.equal(options.byId('diagTokens').textContent, 'Not reported yet: the late plan is still running');
  // Fallback after a sent request: work happened, usage unknown, effort shown.
  const fell = { ...base, source: 'offline-fallback', modelCalls: { plan: 1 }, reasoningEffort: 'low', fallbackCode: 'timeout', fallbackDetail: 'Provider timed out' };
  await options.updateRun(fell);
  assert.deepEqual(read(), ['Local grouping, because the engine gave no usable plan', 'Not reported by the provider', 'Low', 'Not reported']);
  assert.equal(options.byId('diagFallback').textContent, 'Used local grouping instead: The provider took too long (Provider timed out)');
  // Fallback where nothing was sent.
  await options.updateRun({ ...base, source: 'offline-fallback', fallbackCode: 'permission', fallbackDetail: 'Host access for this engine is not allowed in Chrome' });
  assert.equal(options.byId('diagTokens').textContent, 'None: nothing was sent');
  // Reported zero differs from not reported.
  await options.updateRun({ ...base, source: 'cloud-plan', modelCalls: { plan: 1 }, usageReported: true, promptTokens: 0, completionTokens: 0, reasoningTokens: 0 });
  assert.equal(options.byId('diagTokens').textContent, '0 in · 0 out · 0 cached');
  assert.equal(options.byId('diagReasoningTokens').textContent, '0');
});

test('provider totals show HTTP attempts, known service tiers, and unknown usage rather than zero', async () => {
  const options = await openOptions();
  await options.updateUsage({ calls: 4, unknownUsageCalls: 4, promptTokens: 0, byProvider: { openai: { calls: 4 } }, serviceTiers: { priority: 3, unknown: 1, 'private-tier': 9 } });
  assert.equal(options.byId('usageRequests').textContent, '4');
  assert.equal(options.byId('usageTokens').textContent, 'Not reported by the provider');
  assert.equal(options.byId('usageReasoning').textContent, 'Not reported by the provider');
  assert.equal(options.byId('usageTiers').textContent, 'priority: 3 · not reported: 1');
  await options.updateUsage({ calls: 2, unknownUsageCalls: 1, promptTokens: 5, completionTokens: 1, totalTokens: 6, serviceTiers: {} });
  assert.equal(options.byId('usageTokens').textContent, '5 in · 1 out · 6 total');
  assert.equal(options.byId('usageTiers').textContent, 'None recorded');
  await options.updateUsage({ calls: 0 });
  assert.equal(options.byId('usageTokens').textContent, '0 in · 0 out · 0 total');
});

test('a form without a key is an empty form: no request, no warning and an open model field', async () => {
  for (const provider of ['openai', 'anthropic', 'gemini_api']) {
    const options = await openOptions({ sync: { provider } });
    assert.equal(options.catalogRequests.length, 0, provider);
    assert.equal(options.byId('compatibleModelsStatus').textContent, 'Add a key to load the provider’s live catalogue.');
    assert.equal(options.byId('compatibleModelsStatus').classList.contains('is-warning'), false);
    assert.equal(options.byId('compatibleCustomModel').classList.contains('hidden'), false);
    assert.equal(options.byId('compatibleModelFull').classList.contains('hidden'), true, 'the ID stands in its field already');
    assert.equal(options.byId('compatibleSaveStatus').textContent, '');
  }
  for (const provider of ['openrouter', 'ollama']) {
    const options = await openOptions({ sync: { provider } });
    assert.equal(options.catalogRequests.length, 1, `${provider} lists its models without a key`);
  }
});

test('a model that needs the Responses API says so beside the model, where Save is refused', async () => {
  const options = await openOptions({ sync: { provider: 'openai', openaiModel: 'o3-pro' }, storedLocal: { openaiApiKey: 'synthetic-key' } });
  const hidden = () => options.byId('compatibleModelNote').classList.contains('hidden');
  assert.equal(hidden(), false);
  assert.equal(options.byId('btnSaveCompatible').disabled, true);
  options.byId('compatibleModel').value = 'gpt-6';
  await options.byId('compatibleModel').fire('input');
  assert.equal(hidden(), true);
  assert.equal(options.byId('btnSaveCompatible').disabled, false);
});

// One form for every engine; Gemini's setting names do not start with its ID.
const FORMS = ['openai', 'gemini_api'].map(provider => ({
  provider, key: 'compatibleApiKey', model: 'compatibleModel', save: 'btnSaveCompatible', status: 'compatibleSaveStatus',
  keyName: ai.providerSettingKey(provider, 'apiKey'), modelName: ai.providerSettingKey(provider, 'model')
}));
const type = async (options, id, value) => {
  options.byId(id).value = value;
  await options.byId(id).fire('input');
};

test('a model or key stored elsewhere shows in an open form, and Save does not write the old one back', async () => {
  for (const form of FORMS) {
    const open = () => openOptions({
      sync: { provider: form.provider, [form.modelName]: 'old-model' }, storedLocal: { [form.keyName]: 'synthetic-old-key' }
    });
    const options = await open();
    await options.updateSync({ [form.modelName]: 'newer-model' });
    assert.equal(options.byId(form.model).value, 'newer-model', form.provider);
    assert.equal(options.byId(form.status).textContent, '');
    await type(options, form.key, 'synthetic-new-key');
    await options.byId(form.save).fire('click');
    assert.equal(options.local[form.keyName], 'synthetic-new-key');
    assert.equal(options.sync[form.modelName], 'newer-model');
    assert.equal(options.byId(form.status).textContent, 'Saved.');

    // A key removed in another Settings tab does not come back with a model.
    const removed = await open();
    await removed.updateLocal({ [form.keyName]: '' });
    assert.equal(removed.byId(form.key).value, '');
    await type(removed, form.model, 'another-model');
    await removed.byId(form.save).fire('click');
    assert.equal(removed.local[form.keyName], '');
    assert.equal(removed.sync[form.modelName], 'another-model');

    // An edited field keeps its text, the form says what happened, and Save writes the edit.
    const edited = await open();
    await type(edited, form.model, 'typed-model');
    await edited.updateSync({ [form.modelName]: 'newer-model' });
    assert.equal(edited.byId(form.model).value, 'typed-model');
    assert.match(edited.byId(form.status).textContent, /^Not saved\. The saved value was changed elsewhere/);
    await edited.byId(form.save).fire('click');
    assert.equal(edited.sync[form.modelName], 'typed-model');
    assert.equal(edited.byId(form.status).textContent, 'Saved.');
  }
});

test('a key that another device still syncs does not reach the key field', async () => {
  for (const form of FORMS) {
    const options = await openOptions({ sync: { provider: form.provider }, storedLocal: { [form.keyName]: 'synthetic-local-key' } });
    await options.updateSync({ [form.keyName]: 'synthetic-key-elsewhere' });
    assert.equal(options.byId(form.key).value, 'synthetic-local-key', form.provider);
    await options.updateSync({ [form.keyName]: undefined });
    assert.equal(options.byId(form.key).value, 'synthetic-local-key', form.provider);
  }
});

test('a change that lands while a form is being read is shown, and Save does not replace it with the default model', async () => {
  for (const form of FORMS) {
    const options = await openOptions({
      sync: { provider: form.provider }, storedLocal: { [form.keyName]: 'synthetic-key' }, realRules: [],
      // Another page stores a model after this read and before its answer is used.
      savedSettingsResponse: async (_, { [form.modelName]: later, ...earlier }) => {
        if (!later) await chrome.storage.sync.set({ [form.modelName]: 'newer-model' });
        return earlier;
      }
    });
    assert.equal(options.byId(form.model).value, 'newer-model', form.provider);
    await options.byId(form.save).fire('click');
    assert.equal(options.sync[form.modelName], 'newer-model', form.provider);
  }
});

test('Save writes only what was edited', async () => {
  for (const form of FORMS) {
    const synced = [];
    const secrets = [];
    const options = await openOptions({
      sync: { provider: form.provider, [form.modelName]: 'old-model' }, storedLocal: { [form.keyName]: 'synthetic-old-key' },
      syncSetHook: values => { synced.push(...Object.keys(values)); }, saveSecretsResponse: values => { secrets.push(...Object.keys(values)); }
    });
    await type(options, form.key, 'synthetic-new-key');
    await options.byId(form.save).fire('click');
    assert.deepEqual([secrets, synced], [[form.keyName], []], form.provider);
    await type(options, form.model, 'new-model');
    await options.byId(form.save).fire('click');
    assert.deepEqual([secrets, synced], [[form.keyName], [form.modelName]], form.provider);
  }
});

test('unsaved edits wait, marked as not saved, while another engine is shown', async () => {
  for (const form of FORMS) {
    const options = await openOptions({
      sync: { provider: form.provider, [form.modelName]: 'old-model' },
      storedLocal: { [form.keyName]: 'synthetic-old-key', xaiApiKey: 'synthetic-xai-key' }
    });
    await type(options, form.key, 'synthetic-typed-key');
    await type(options, form.model, 'typed-model');
    assert.equal(options.byId(form.status).textContent, 'Not saved.', form.provider);
    await options.selectProvider('xai');
    assert.equal(options.byId('compatibleApiKey').value, 'synthetic-xai-key', 'no other engine shows the typed key');
    assert.equal(options.byId('compatibleSaveStatus').textContent, '');
    await options.selectProvider(form.provider);
    assert.equal(options.byId(form.key).value, 'synthetic-typed-key');
    assert.equal(options.byId(form.model).value, 'typed-model');
    assert.equal(options.byId(form.status).textContent, 'Not saved.');
    assert.equal(options.local[form.keyName], 'synthetic-old-key');
    await options.byId(form.save).fire('click');
    assert.equal(options.local[form.keyName], 'synthetic-typed-key');
    assert.equal(options.sync[form.modelName], 'typed-model');
    // Typing the stored value again leaves nothing to save.
    await type(options, form.model, 'other-model');
    await type(options, form.model, 'typed-model');
    assert.equal(options.byId(form.status).textContent, '');
  }
});

test('a key that cannot stand in a request header is refused before it is saved, tested or sent', async () => {
  const refused = /character that a key cannot have/;
  for (const key of ['synthetic-key\u200b1', 'synthetic\u2026key', 'synthetic key']) {
    for (const form of FORMS) {
      const options = await openOptions({ sync: { provider: form.provider }, storedLocal: { [form.keyName]: 'synthetic-old-key' } });
      const before = options.catalogRequests.length;
      await type(options, form.key, key);
      await options.byId(form.key).fire('change');
      assert.match(options.byId('compatibleModelsStatus').textContent, refused);
      await options.byId(form.save).fire('click');
      assert.match(options.byId(form.status).textContent, refused);
      await options.byId('btnTestCompatible').fire('click');
      assert.match(options.byId('compatibleTestStatus').textContent, refused);
      assert.equal(options.local[form.keyName], 'synthetic-old-key');
      assert.deepEqual([options.requests.length, options.catalogRequests.length], [0, before]);
      // Clearing the field and saving still removes the key.
      await type(options, form.key, '');
      await options.byId(form.save).fire('click');
      assert.equal(options.local[form.keyName], '');
    }
  }
  const token = await openOptions();
  await type(token, 'openaiOAuthToken', 'synthetic\u200btoken');
  await token.byId('btnSaveCompatible').fire('click');
  assert.match(token.byId('compatibleSaveStatus').textContent, refused);
  assert.equal(Object.hasOwn(token.local, 'openaiOAuthToken'), false);
});

test('Settings says how Chrome lets Foldnex into private windows and whether it does', async () => {
  const status = async privateAccess => (await openOptions({ privateAccess })).byId('privateAccessStatus').textContent;
  assert.match(await status(false), /^Now: Not allowed/);
  assert.match(await status(true), /^Now: Allowed/);
  assert.equal(await status(undefined), '', 'nothing is claimed when Chrome does not say');
  assert.match(OPTIONS_HTML, /open chrome:\/\/extensions, choose Details for Foldnex and switch on Allow in Incognito/);
});

test('every control on Behaviour stores its own setting', async () => {
  const options = await openOptions({ sync: { provider: 'offline' } });
  for (const [id, key] of [['prefAutoGroup', 'autoGroupNewTabs'], ['prefCollapseGroups', 'collapseGroupsOnCreation'], ['prefOneClickMode', 'oneClickIconMode']]) {
    for (const value of [true, false]) {
      options.byId(id).checked = value;
      await options.byId(id).fire('change');
      assert.equal(options.sync[key], value, id);
    }
  }
  const strategies = options.root.querySelectorAll('input[name="groupingStrategy"]');
  for (const value of ['site', 'task']) {
    strategies.forEach(input => { input.checked = input.value === value; });
    await strategies.find(input => input.value === value).fire('change');
    assert.equal(options.sync.groupingStrategy, value);
  }
  for (const value of ['immediately', '60m', 'never']) {
    options.byId('prefModelUnloadAfter').value = value;
    await options.byId('prefModelUnloadAfter').fire('change');
    assert.equal(options.sync.modelUnloadAfter, value);
  }
});

test('an exported file brings back every rule after all of them were cleared', async () => {
  const options = await openOptions({ realRules: [
    savedRule(1, { category: 'Work', color: 'red' }), savedRule(2, { pattern: '*.docs.example/guide/*', category: 'Übersicht', color: 'grey' }),
    savedRule(3, { category: 'Reading', color: 'pink' })
  ] });
  const list = () => (options.local[RULES_KEY] || []).map(({ pattern, category, color }) => [pattern, category, color]);
  const before = list();
  let exported = null;
  const create = URL.createObjectURL;
  URL.createObjectURL = blob => { exported = blob; return 'blob:test'; };
  try { await options.byId('btnExportRules').fire('click'); } finally { URL.createObjectURL = create; }
  await options.byId('btnClearRules').fire('click');
  await flush();
  assert.deepEqual(list(), []);
  assert.equal(visibleRows(options), 0);
  await importFile(options, await exported.text());
  assert.deepEqual(list(), before);
  assert.match(noticeText(options), /^Import finished: 3 rules added\. 3 rules saved\.$/);
});

const exportRules = async options => {
  let exported = null;
  const create = URL.createObjectURL;
  URL.createObjectURL = blob => { exported = blob; return 'blob:test'; };
  try { await options.byId('btnExportRules').fire('click'); } finally { URL.createObjectURL = create; }
  return exported.text();
};
const ruleFor = (options, url) => RealLearningCache.matchUrl(url, RealLearningCache.buildDomainIndex(options.local[RULES_KEY]))?.category;

test('an exported file keeps which of two overlapping rules wins, whatever their places in the list', async () => {
  // The three patterns are equally long, so on /a/b/c the one saved last wins.
  const overlapping = [
    savedRule(1, { pattern: 'docs.example/a/*/*', category: 'First', updatedAt: 30 }),
    savedRule(2, { pattern: 'docs.example/*/b/*', category: 'Second', updatedAt: 10 }),
    savedRule(3, { pattern: 'docs.example/*/*/c', category: 'Third', updatedAt: 20 })
  ];
  const winners = options => ['a/b/c', 'x/b/c', 'a/b/x'].map(path => ruleFor(options, `https://docs.example/${path}`));
  const options = await openOptions({ realRules: structuredClone(overlapping) });
  assert.deepEqual(winners(options), ['First', 'Third', 'First']);
  const file = await exportRules(options);
  assert.deepEqual(options.local[RULES_KEY], overlapping, 'an export changes nothing');

  await importFile(options, file);
  assert.deepEqual(options.local[RULES_KEY], overlapping, 'rules that are the same keep their place and time');

  await options.byId('btnClearRules').fire('click');
  await importFile(options, file);
  assert.deepEqual(winners(options), ['First', 'Third', 'First'], 'restored into an empty list');

  // Restored over the same patterns with other names, in the other order.
  const changed = await openOptions({ realRules: overlapping.map((rule, i) => ({ ...rule, category: `Other ${i}`, updatedAt: 1 })) });
  await importFile(changed, file);
  await changed.byId('btnUseFile').fire('click');
  assert.deepEqual(winners(changed), ['First', 'Third', 'First'], 'taken from the file');
});

test('Use the file keeps the order of the file between the rules it added and the ones it replaces', async () => {
  const entries = [{ pattern: 'docs.example/a/*/*', category: 'First' }, { pattern: 'docs.example/*/b/*', category: 'Second' }];
  const page = 'https://docs.example/a/b/c';
  for (const mine of entries) {
    for (const file of [entries, [...entries].reverse()]) {
      const options = await openOptions({ realRules: [savedRule(1, { pattern: mine.pattern, category: 'Mine' })] });
      await importFile(options, JSON.stringify(file));
      await options.byId('btnUseFile').fire('click');
      assert.equal(ruleFor(options, page), file[1].category, 'the later rule of the file wins');
      assert.match(noticeText(options), /1 rule added\..* 1 rule taken from the file\.$/);
      await options.byId('btnUndoRules').fire('click');
      assert.equal(ruleFor(options, page), 'Mine');
    }
  }

  // An added rule that was changed or removed elsewhere before the answer stays so.
  const options = await openOptions({ realRules: [savedRule(1, { pattern: entries[0].pattern, category: 'Mine' })] });
  await importFile(options, JSON.stringify([...entries, { pattern: 'gone.example/*', category: 'Gone' }]));
  const [mine, second] = options.local[RULES_KEY];
  const edited = { ...second, category: 'Edited elsewhere' };
  await options.externalRules([mine, edited]);
  await options.byId('btnUseFile').fire('click');
  assert.deepEqual(options.local[RULES_KEY].map(rule => rule.category), ['First', 'Edited elsewhere']);
  assert.deepEqual(options.local[RULES_KEY][1], edited);
});

test('of two spellings of one pattern the file restores the one that wins', async () => {
  const twins = [
    savedRule(1, { pattern: 'a.example/caf%c3%a9/*', category: 'Older', updatedAt: 1 }),
    savedRule(2, { pattern: 'a.example/café/*', category: 'Newer', updatedAt: 2 }),
    savedRule(3, { pattern: 'a.example/CAFÉ/*', category: 'Inactive', updatedAt: 3, confidence: 0.2 })
  ];
  const options = await openOptions({ realRules: twins });
  assert.equal(ruleFor(options, 'https://a.example/café/x'), 'Newer');
  const file = await exportRules(options);
  assert.equal(JSON.parse(file).length, 3);
  await options.byId('btnClearRules').fire('click');
  await importFile(options, file);
  assert.equal(ruleFor(options, 'https://a.example/café/x'), 'Newer');
});

test('a file without a confidence leaves an inactive rule inactive, and an export always names it', async () => {
  const options = await openOptions({ realRules: [savedRule(0, { confidence: 0.3 }), savedRule(1, { confidence: undefined })] });
  assert.deepEqual(JSON.parse(await exportRules(options)).map(rule => rule.confidence), [0.3, 1]);
  await importFile(options, JSON.stringify([
    { pattern: 'site0.example/*', category: 'Renamed' }, { pattern: 'new.example/*', category: 'New' }
  ]));
  assert.deepEqual(options.byId('rulesNoticeList').children.map(item => item.textContent),
    ['site0.example/*: “Group 0” becomes “Renamed”']);
  await options.byId('btnUseFile').fire('click');
  assert.deepEqual(options.local[RULES_KEY].map(rule => [rule.category, rule.confidence]),
    [['Renamed', 0.3], ['Group 1', undefined], ['New', 1]]);
  assert.match(cellText(rowsOf(options)[0], 2), /Inactive.*30% is below the 60%/);

  // Saving the rule in the form is a choice to use it.
  await buttonIn(rowsOf(options)[0], 'Edit').fire('click');
  options.byId('newRuleCategory').value = 'By hand';
  await options.byId('btnAddRule').fire('click');
  assert.deepEqual([options.local[RULES_KEY][0].category, options.local[RULES_KEY][0].confidence], ['By hand', 1]);
});

test('removing a damaged record that is a bare text keeps the rule with that pattern', async () => {
  const before = [savedRule(0), 'site1.example/*', savedRule(1), savedRule(2)];
  const options = await openOptions({ realRules: structuredClone(before) });
  await buttonIn(rowsOf(options)[1], 'Remove').fire('click');
  assert.deepEqual(options.local[RULES_KEY], [before[0], before[2], before[3]]);
  assert.equal(noticeText(options), 'Removed a record without a pattern.');
  await options.byId('btnUndoRules').fire('click');
  assert.deepEqual(options.local[RULES_KEY], before);
});

test('a rule change that is saved is reported as saved when Chrome cannot clear the cached results', async () => {
  const open = async () => {
    const options = await openOptions({ realRules: savedRules(2) });
    const { remove } = chrome.storage.local;
    chrome.storage.local.remove = async keys => {
      if ([].concat(keys).includes(ExactResultCache.STORAGE_KEY)) throw new Error('Synthetic refusal');
      return remove(keys);
    };
    return options;
  };
  const categories = options => options.local[RULES_KEY].map(rule => rule.category);
  const uncleared = /Chrome could not clear the cached results; they expire within 6 hours\./;
  const checkNotice = (options, start) => {
    assert.match(noticeText(options), start);
    assert.match(noticeText(options), uncleared);
    assert.equal(options.byId('rulesNotice').dataset.type, 'warning');
  };

  const removed = await open();
  await buttonIn(rowsOf(removed)[0], 'Remove').fire('click');
  assert.deepEqual(categories(removed), ['Group 1']);
  checkNotice(removed, /^Removed site0\.example\/\* \(Group 0\)\./);
  await removed.byId('btnUndoRules').fire('click');
  assert.deepEqual(categories(removed), ['Group 0', 'Group 1']);
  checkNotice(removed, /^Undone\./);

  const typed = await open();
  fill(typed, 'new.example/*', 'New');
  await typed.byId('btnAddRule').fire('click');
  assert.deepEqual(categories(typed), ['Group 0', 'Group 1', 'New']);
  assert.match(typed.byId('addRuleStatus').textContent, /^Rule saved for "new\.example\/\*"\./);
  assert.match(typed.byId('addRuleStatus').textContent, uncleared);
  assert.equal(typed.byId('newRulePattern').value, '', 'the form is ready for the next rule');
  assert.equal(visibleRows(typed), 3);

  const file = JSON.stringify([{ pattern: 'new.example/*', category: 'New' }, { pattern: 'site1.example/*', category: 'Renamed' }]);
  const kept = await open();
  await importFile(kept, file);
  checkNotice(kept, /^Import finished: 1 rule added\..*Keep yours or use the file\?$/);
  await kept.byId('btnKeepMine').fire('click');
  checkNotice(kept, /1 rule of yours kept\.$/);

  const imported = await open();
  await importFile(imported, file);
  await imported.byId('btnUseFile').fire('click');
  assert.deepEqual(categories(imported), ['Group 0', 'Renamed', 'New']);
  checkNotice(imported, /1 rule taken from the file\./);
  await imported.byId('btnUndoRules').fire('click');
  assert.deepEqual(imported.local[RULES_KEY], savedRules(2), 'one Undo still takes back the whole import');
});

test('at the limit an import counts a changed colour only for the rules it added', async () => {
  const options = await openOptions({ realRules: savedRules(299) });
  await importFile(options, JSON.stringify([
    { pattern: 'new1.example/*', category: 'Group 1', color: 'red' },
    { pattern: 'new2.example/*', category: 'Group 2', color: 'red' },
    { pattern: 'new3.example/*', category: 'Other', color: 'teal' }
  ]));
  assert.match(noticeText(options), /1 rule added.*2 not processed/);
  assert.match(noticeText(options), /Changed: 1 rule took the colour your group already has\./);

  const full = await openOptions({ realRules: savedRules(300) });
  await importFile(full, JSON.stringify([{ pattern: 'new1.example/*', category: 'Group 1', color: 'red' }]));
  assert.match(noticeText(full), /no rules added/);
  assert.doesNotMatch(noticeText(full), /Changed/);
});

test('each clear action touches only its own records', async () => {
  const usage = { v: 1, epoch: 0, totals: { calls: 2 }, byProvider: {}, serviceTiers: {} };
  const options = await openOptions({
    run: { source: 'offline', strategy: 'task' },
    storedLocal: { foldnex_run_history_v1: [{ source: 'offline' }], [PROVIDER_USAGE_KEY]: usage }
  });
  await options.byId('btnClearProviderUsage').fire('click');
  assert.ok(options.local.foldnex_last_run, 'run record kept');
  assert.equal(options.local.foldnex_run_history_v1.length, 1);
  await options.byId('btnClearDiagnostics').fire('click');
  assert.equal(Object.hasOwn(options.local, 'foldnex_last_run'), false);
  assert.deepEqual(options.local[PROVIDER_USAGE_KEY], usage, 'usage ledger untouched by clearing run history');
});

const OPTIONS_CSS = await readFile(new URL('../options/options.css', import.meta.url), 'utf8');

test('deep links scroll once to their own target and never reset to the top afterwards', async () => {
  const rules = await openOptions({ initialHash: '#rules' });
  assert.equal(rules.byId('tab-learning').classList.contains('active'), true);
  assert.deepEqual(rules.scrollLog.filter(entry => entry !== 'into:undefined'), ['into:rulesRegister']);
  const engine = await openOptions({ initialHash: '#engine', sync: { provider: 'offline' } });
  assert.equal(engine.scrollLog.includes('window-top'), false);
  // A plain tab click still starts the new tab at the top.
  await engine.byId('nav-behavior').fire('click');
  assert.equal(engine.scrollLog.includes('window-top'), true);
});

test('the active engine is shown first and Change engine stays closed, whichever engine it is', async () => {
  for (const [provider, key] of [['groq', 'groqApiKey'], ['openai', 'openaiApiKey']]) {
    const options = await openOptions({ sync: { provider }, storedLocal: { [key]: 'synthetic-key' } });
    assert.equal(options.byId('providerSelectorName').textContent, ai.PROVIDER_CATALOG[provider].name);
    assert.equal(options.byId('engineChange').open, false, provider);
  }
  const html = OPTIONS_HTML;
  assert.ok(html.indexOf('id="providerSelectorName"') < html.indexOf('id="engineChange"'), 'configuration leads the Change engine disclosure');
  assert.match(html, /<summary class="change-summary">Change engine<\/summary>/);
});

test('actionable errors stay beside their controls until resolved', async () => {
  const gemini = await openOptions({ sync: { provider: 'gemini_api' } });
  await gemini.byId('btnTestCompatible').fire('click');
  assert.match(gemini.byId('compatibleTestStatus').textContent, /Enter a Google Gemini API key/);
  assert.equal(gemini.byId('compatibleTestStatus').classList.contains('is-warning'), true);
  const rules = await openOptions();
  await rules.byId('btnAddRule').fire('click');
  const status = rules.byId('addRuleStatus');
  assert.notEqual(status.textContent, '');
  assert.equal(status.classList.contains('is-warning'), true);
  assert.equal(status.getAttribute('role'), 'alert');
});

test('an engine chosen on another computer is not the active one here until it is confirmed', async () => {
  const hidden = options => options.byId('engineNotice').classList.contains('hidden');
  const options = await openOptions({
    sync: { provider: 'offline', groupingStrategy: 'task' },
    storedLocal: { openaiApiKey: 'synthetic-key', [ENGINE_HERE_KEY]: { provider: 'offline', groupingStrategy: 'task' } }
  });
  assert.equal(hidden(options), true);
  await options.updateSync({ provider: 'openai' });
  assert.equal(options.byId('figEngine').textContent, 'Offline smart mode');
  assert.equal(options.byId('providerSelectorName').textContent, 'Offline smart mode');
  assert.equal(options.catalogRequests.length, 0, 'the saved key is not used');
  assert.equal(hidden(options), false);
  assert.match(options.byId('engineNoticeText').textContent, /^OpenAI was chosen for By task on another computer\./);
  assert.equal(options.byId('btnEngineNotice').textContent, 'Use OpenAI here too');
  await options.byId('btnEngineNotice').fire('click');
  assert.deepEqual({ ...options.local[ENGINE_HERE_KEY] }, { provider: 'openai', groupingStrategy: 'task' });
  assert.equal(options.byId('figEngine').textContent, 'OpenAI');
  assert.equal(hidden(options), true);

  // Without a key on this computer the button opens the form, and the engine in use stays.
  const keyless = await openOptions({
    sync: { provider: 'groq' }, storedLocal: { [ENGINE_HERE_KEY]: { provider: 'offline', groupingStrategy: 'task' } }
  });
  await keyless.byId('btnEngineNotice').fire('click');
  assert.equal(keyless.byId('figEngine').textContent, 'Offline smart mode');
  assert.equal(keyless.byId('providerSelectorName').textContent, 'Groq');
  keyless.byId('compatibleApiKey').value = 'synthetic-groq-key';
  await keyless.byId('btnSaveCompatible').fire('click');
  assert.equal(keyless.byId('figEngine').textContent, 'Groq');
  assert.equal(hidden(keyless), true);

  // By task chosen elsewhere, on a computer that was set to By site category.
  const site = await openOptions({
    sync: { provider: 'openai', groupingStrategy: 'site' },
    storedLocal: { openaiApiKey: 'synthetic-key', [ENGINE_HERE_KEY]: { provider: 'openai', groupingStrategy: 'site' } }
  });
  assert.equal(hidden(site), true);
  await site.updateSync({ groupingStrategy: 'task' });
  assert.equal(hidden(site), false);
});

test('a saved key is removed without choosing its engine and without a request', async () => {
  const confirmPrompts = [];
  const options = await openOptions({
    sync: { provider: 'offline', setupChoice: 'offline' }, confirmPrompts,
    storedLocal: { groqApiKey: 'synthetic-groq-key', openaiOAuthToken: 'synthetic-token' }
  });
  const buttons = () => options.byId('savedKeysList').querySelectorAll('button');
  assert.deepEqual(buttons().map(button => button.getAttribute('aria-label')), ['Remove saved key: Groq', 'Remove saved key: OpenAI']);
  await buttons()[0].fire('click');
  assert.match(confirmPrompts[0], /Groq/);
  assert.equal(options.local.groqApiKey, '', 'an empty value keeps an old synced copy away');
  await buttons()[0].fire('click');
  assert.deepEqual([options.local.openaiApiKey, options.local.openaiOAuthToken], ['', '']);
  assert.equal(options.byId('savedKeys').classList.contains('hidden'), true);
  assert.equal(options.sync.provider, 'offline');
  assert.deepEqual([options.requests.length, options.catalogRequests.length], [0, 0]);

  // The engine in use loses its key: the page says so and offers the engine that needs none.
  const active = await openOptions({ sync: { provider: 'groq', setupChoice: 'cloud' }, storedLocal: { groqApiKey: 'synthetic-groq-key' } });
  assert.equal(active.byId('engineNotice').classList.contains('hidden'), true);
  await active.byId('savedKeysList').querySelector('button').fire('click');
  assert.match(active.byId('engineNoticeText').textContent, /^Groq is the active engine but has no saved key/);
  await active.byId('btnEngineNotice').fire('click');
  assert.deepEqual([active.sync.provider, active.sync.setupChoice], ['offline', 'offline']);
  assert.equal(active.byId('engineNotice').classList.contains('hidden'), true);

  const kept = await openOptions({ sync: { provider: 'offline' }, storedLocal: { groqApiKey: 'synthetic-groq-key' }, confirmAnswer: false });
  await kept.byId('savedKeysList').querySelector('button').fire('click');
  assert.equal(kept.local.groqApiKey, 'synthetic-groq-key');
});

test('a Save that Chrome refuses says so beside the button and gives the form back, for every engine', async () => {
  for (const provider of ['openai', 'gemini_api', 'anthropic']) {
    let fail = true;
    const options = await openOptions({ sync: { provider }, saveSecretsResponse: async () => { if (fail) throw new Error('synthetic write failure'); } });
    options.byId('compatibleApiKey').value = 'synthetic-key';
    await options.byId('btnSaveCompatible').fire('click');
    assert.equal(options.byId('compatibleSaveStatus').textContent, 'Could not save. Try again.', provider);
    assert.equal(options.byId('compatibleSaveStatus').classList.contains('is-warning'), true);
    assert.match(options.byId('toast').textContent, /^Could not save .* settings\. Try again\.$/);
    assert.equal(options.byId('btnSaveCompatible').disabled, false);
    assert.equal(options.byId('btnSaveCompatible').textContent, 'Save provider');
    assert.equal(options.byId('compatibleApiKey').value, 'synthetic-key');
    fail = false;
    await options.byId('btnSaveCompatible').fire('click');
    assert.equal(options.byId('compatibleSaveStatus').textContent, 'Saved.', provider);
  }
});

test('layout: forms stack by their own width, Rules gets spare width and the toast never blocks fields', () => {
  assert.match(OPTIONS_CSS, /container-type: inline-size/);
  assert.match(OPTIONS_CSS, /@container sheet-main \(max-width: 40rem\)[^}]*\n?[^}]*form-group \{ grid-template-columns: minmax\(0, 1fr\)/);
  // The window-width breakpoints no longer decide the label track.
  const narrow = OPTIONS_CSS.slice(OPTIONS_CSS.indexOf('@media (max-width: 760px)'));
  assert.doesNotMatch(narrow.slice(0, narrow.indexOf('@media (prefers')), /\.form-group \{/);
  assert.match(OPTIONS_CSS, /\.sheet-rules \{ grid-template-columns: minmax\(0, 1fr\) clamp\(13rem, 20%, 17rem\)/);
  assert.match(OPTIONS_HTML, /class="sheet sheet-rules"/);
  assert.match(OPTIONS_CSS, /\.model-picker-row, \.inline \{ flex-wrap: wrap/);
  assert.match(OPTIONS_CSS, /\.toast \{[^}]*pointer-events: none/);
  // Short desktop windows: the rail scrolls itself; 320px simplifies navigation.
  assert.match(OPTIONS_CSS, /\.rail \{[^}]*overflow-y: auto/);
  assert.match(OPTIONS_CSS, /@media \(max-height: 560px\)/);
  assert.match(OPTIONS_CSS, /@media \(max-width: 480px\)[\s\S]*\.nav-item \.material-symbols-rounded \{ display: none/);
  // Repeated figures are a compact line, not four large cells.
  assert.doesNotMatch(OPTIONS_CSS, /repeat\(4, minmax/);
  // The label carries the colon, so it stands before its value.
  assert.match(OPTIONS_CSS, /\.fig dt::after \{ content: ":"/);
  assert.doesNotMatch(OPTIONS_CSS, /\.fig \{[^}]*reverse/);
});

test('the page loads as the module Chrome runs, together with the real settings store', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const root = parseOptions();
  const listeners = {};
  const sync = { provider: 'openai', openaiModel: 'gpt-6' };
  const local = { openaiApiKey: 'synthetic-key' };
  const area = store => ({
    async get(keys) {
      return keys === undefined ? { ...store } : Object.fromEntries([].concat(keys).filter(key => key in store).map(key => [key, store[key]]));
    },
    async set(values) { Object.assign(store, values); },
    async remove(keys) { for (const key of [].concat(keys)) delete store[key]; }
  });
  const asked = [];
  const stands = {
    document: {
      getElementById: id => root.byId(id),
      querySelectorAll: selector => root.querySelectorAll(selector),
      querySelector: selector => root.querySelector(selector),
      createElement: tag => new FakeElement(tag),
      createDocumentFragment: () => new FakeElement('fragment'),
      addEventListener(type, listener) { listeners[type] = listener; }
    },
    window: { matchMedia: () => ({ matches: true }), addEventListener() {}, scrollTo() {} },
    location: { hash: '', pathname: '/options/options.html', search: '' },
    history: { replaceState() {} },
    requestAnimationFrame: callback => callback(),
    fetch: async url => { asked.push(String(url)); return { ok: true, status: 200, json: async () => ({ data: [{ id: 'gpt-6' }] }) }; },
    chrome: {
      storage: { sync: area(sync), local: area(local), onChanged: { addListener() {} } },
      runtime: { getManifest: () => ({ version: '0.0.0', commands: MANIFEST_COMMANDS }) },
      commands: { getAll: async () => [] }
    }
  };
  const replaced = Object.keys(stands).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
  for (const [name, value] of Object.entries(stands)) Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  // Storage, locks and requests answer over several turns.
  const settle = async () => { for (let turn = 0; turn < 20; turn++) await flush(); };
  try {
    await import('../options/options.js?instance=1');
    await listeners.DOMContentLoaded();
    await settle();
    const byId = id => stands.document.getElementById(id);
    assert.equal(byId('figEngine').textContent, 'OpenAI');
    assert.equal(byId('figRulesSaved').textContent, '0');
    assert.deepEqual(asked, ['https://api.openai.com/v1/models']);
    assert.equal(byId('compatibleModelOptions').value, 'gpt-6');
    byId('compatibleModel').value = 'gpt-6-luna';
    await byId('compatibleModel').fire('input');
    await byId('btnSaveCompatible').fire('click');
    await settle();
    assert.equal(byId('compatibleSaveStatus').textContent, 'Saved.');
    assert.equal(sync.openaiModel, 'gpt-6-luna');
    assert.equal(local.openaiApiKey, 'synthetic-key');
  } finally {
    for (const [name, descriptor] of replaced) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name];
    }
  }
});
