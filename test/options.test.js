import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import * as ai from '../src/ai-engine.js';
import { describeQualityCode, normaliseQuality } from '../src/run-quality.js';
import * as behaviour from '../src/effective-behaviour.js';
import { hasOpenaiProfile } from '../src/settings.js';
import { isLocalOllama } from '../src/background-classifier.js';
import { enforcePlan } from '../src/planner.js';
import { ExactResultCache, LearningCache as RealLearningCache } from '../src/cache-engine.js';
import { describeCommand } from '../src/shortcuts.js';

const OPTIONS_HTML = await readFile(new URL('../options/options.html', import.meta.url), 'utf8');
const OPTIONS_SCRIPT = (await readFile(new URL('../options/options.js', import.meta.url), 'utf8'))
  .replace(/^import[\s\S]*?from ['"][^'"]+['"];\s*/gm, '');
const MANIFEST_COMMANDS = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8')).commands;
const PROVIDER_NAME_XAI = ai.PROVIDER_CATALOG.xai.name;
const PROVIDER_USAGE_KEY = 'foldnex_provider_usage_v1';
const flush = () => new Promise(resolve => setImmediate(resolve));

const scrollLog = [];

class FakeElement {
  static created = 0;
  constructor(tag, attributes = {}) {
    FakeElement.created++;
    this.tagName = tag.toUpperCase();
    this.attributes = new Map(Object.entries(attributes));
    this.id = attributes.id || '';
    this.name = attributes.name || '';
    this.value = attributes.value || '';
    this.checked = 'checked' in attributes;
    this.disabled = false;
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
  async fire(type) {
    const handlers = [];
    for (let node = this; node; node = node._up) handlers.push(...(node.listeners[type] || []));
    await Promise.all(handlers.map(listener => listener({ target: this, preventDefault() {} })));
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
  permissions = undefined, rules = [], initialHash = '', syncGetHook = null, syncSetHook = null,
  realRules = null, confirmAnswer = true, confirmPrompts = [], commands = undefined,
  bootFails = false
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
      return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).filter(key => key in store).map(key => [key, store[key]]));
    },
    async set(values) { if (areaName === 'sync') await syncSetHook?.(values); Object.assign(store, values); for (const [key, value] of Object.entries(values)) await emitStorage(key, value, areaName); },
    async remove(keys) { for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key]; }
  });
  const syncArea = makeArea(sync, 'sync');
  const context = vm.createContext({
    ...ai,
    hasOpenaiProfile,
    describeCommand,
    describeQualityCode, normaliseQuality,
    ...behaviour,
    URL, Blob,
    isLocalOllama,
    // The page's own chrome lives in this context, not in the test's realm.
    requestProviderHostAccess: provider => ai.requestProviderHostAccess(provider, permissions),
    enforcePlan,
    PROVIDER_USAGE_KEY,
    readProviderUsageSummary: async () => summary,
    clearProviderUsage: async () => { summary = {}; },
    loadSavedSettings: async () => savedSettingsResponse
      ? savedSettingsResponse(++settingsReads, { ...sync, ...local })
      : { ...sync, ...local },
    // The settings lock itself is covered in settings.test.js.
    saveEngineChoice: values => syncArea.set(values),
    saveProviderSecrets: async values => {
      if (saveSecretsResponse) await saveSecretsResponse(values);
      Object.assign(local, values);
    },
    labelTabsWithAI: async () => { throw new Error('Settings must not send a label request'); },
    planWindowWithCloud: async (tabs, limit, settings) => {
      requests.push({ tabs, limit, settings });
      if (connectionResponse) return connectionResponse({ tabs, limit, settings }, requests.length);
      if (connectionError) throw new Error(connectionError);
      return { json: { folders: [{ name: 'Project', ids: [0, 1] }] } };
    },
    listProviderModels: async (provider, context) => {
      const request = { provider, ...context };
      catalogRequests.push(request);
      if (catalogResponse) return catalogResponse(request, catalogRequests.length);
      if (catalogError) throw new Error(catalogError);
      return models;
    },
    LearningCache: realRules ? RealLearningCache : Object.create(RealLearningCache, { getRules: { value: async () => rules } }),
    ExactResultCache: realRules ? ExactResultCache : { clear: async () => {} },
    chrome: {
      storage: { sync: syncArea, local: makeArea(local, 'local'), onChanged: { addListener: listener => storageListeners.push(listener) } },
      runtime: { getManifest: () => ({ version: '0.0.0', commands: MANIFEST_COMMANDS }) },
      ...(commands === undefined ? {} : { commands: { async getAll() { if (commands instanceof Error) throw commands; return commands; } } }),
      ...(permissions ? { permissions } : {})
    },
    document: {
      visibilityState: 'hidden',
      getElementById: id => root.descendants().find(element => element.id === id) || null,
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
    root, sync, local, requests, scrollLog, catalogRequests,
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

test('cached labels with a paid refinement request report cloud usage and reasoning', async () => {
  const run = {
    provider: 'openai', source: 'label-cache', strategy: 'task', model: 'gpt-6',
    modelCalls: { label: 0, naming: 0, consolidation: 1 },
    promptTokens: 120, completionTokens: 25, reasoningTokens: 15, reasoningEffort: 'low'
  };
  const options = await openOptions({ run });
  assert.match(options.byId('diagSource').textContent, /label cache · 1 cloud request/);
  assert.match(options.byId('diagTokens').textContent, /120 in · 25 out/);
  assert.equal(options.byId('diagReasoning').textContent, 'Low');
  assert.equal(options.byId('diagReasoningTokens').textContent, '15');
  await options.updateRun({ ...run, promptTokens: 0, completionTokens: 0, reasoningTokens: null });
  assert.equal(options.byId('diagTokens').textContent, 'Provider usage not reported');
  assert.equal(options.byId('diagReasoningTokens').textContent, 'Not reported');
  await options.updateRun({ provider: 'openai', source: 'label-cache', strategy: 'task', modelCalls: { label: 0, naming: 0, consolidation: 0 } });
  assert.equal(options.byId('diagReasoning').textContent, 'Not used · cached result');
  assert.equal(options.byId('diagReasoningTokens').textContent, 'Not used');
});

test('minor 2: diagnostics count plan requests and show a plan run as a model run', async () => {
  const run = {
    provider: 'openai', source: 'cloud-plan', strategy: 'task', model: 'gpt-6-luna',
    modelCalls: { label: 0, naming: 0, consolidation: 0, plan: 1 },
    promptTokens: 900, completionTokens: 140, reasoningTokens: 0, reasoningEffort: 'none'
  };
  const options = await openOptions({ run });
  assert.match(options.byId('diagSource').textContent, /cloud plan · 1 cloud plan/);
  assert.match(options.byId('diagTokens').textContent, /900 in · 140 out/);
  assert.equal(options.byId('diagReasoning').textContent, 'None');
  // A late plan: the request went out, its usage arrives with the answer.
  await options.updateRun({ ...run, source: 'plan-pending', promptTokens: 0, completionTokens: 0, reasoningTokens: null });
  assert.match(options.byId('diagSource').textContent, /plan pending · 1 cloud plan/);
  assert.doesNotMatch(options.byId('diagTokens').textContent, /Local or cache result/);
});

test('task diagnostics describe the preferred group target without treating it as a hard ceiling', async () => {
  const options = await openOptions({ run: {
    provider: 'openai', strategy: 'task', source: 'cloud', tabsGrouped: 23,
    groupsCreated: 8, groupCeiling: 6, modelCalls: { label: 1, naming: 0, consolidation: 0 }
  } });
  assert.equal(options.byId('diagOutcome').textContent, '23 tabs · 8 groups · 0 duplicates · preferred target 6');
  assert.doesNotMatch(options.byId('diagOutcome').textContent, /ceiling/);
});

test('shared cloud results record zero new requests while legacy unknown counts remain unknown', async () => {
  const run = {
    provider: 'openai', strategy: 'task', source: 'cloud',
    modelCalls: { label: 0, naming: 0, consolidation: 0 },
    promptTokens: null, completionTokens: null, reasoningTokens: null, reasoningEffort: 'low'
  };
  const options = await openOptions({ run });
  assert.equal(options.byId('diagSource').textContent, 'cloud · shared result · 0 new requests');
  assert.doesNotMatch(options.byId('diagSource').textContent, /cloud request/);
  assert.equal(options.byId('diagTokens').textContent, 'No new request tokens · shared result');
  assert.equal(options.byId('diagReasoning').textContent, 'Low · shared result');
  assert.equal(options.byId('diagReasoningTokens').textContent, 'No new request tokens');
  await options.updateRun({ ...run, reasoningEffort: null });
  assert.equal(options.byId('diagReasoning').textContent, 'Shared result · no new request');

  for (const modelCalls of [undefined, { label: 0 }]) {
    await options.updateRun({ ...run, modelCalls });
    assert.equal(options.byId('diagSource').textContent, 'cloud · request count not recorded');
    assert.equal(options.byId('diagTokens').textContent, 'Provider usage not reported');
    assert.equal(options.byId('diagReasoning').textContent, 'Low');
    assert.equal(options.byId('diagReasoningTokens').textContent, 'Not reported');
  }
  await options.updateRun({ ...run, modelCalls: { label: 1, naming: 0, consolidation: 0 },
    promptTokens: 120, completionTokens: 25, reasoningTokens: 15 });
  assert.equal(options.byId('diagSource').textContent, 'cloud · 1 cloud request');
  assert.equal(options.byId('diagTokens').textContent, '120 in · 25 out · 0 cached');
  assert.equal(options.byId('diagReasoning').textContent, 'Low');
  assert.equal(options.byId('diagReasoningTokens').textContent, '15');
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

test('the engine chooser keeps legacy providers behind a native disclosure', async () => {
  const options = await openOptions({ sync: { provider: 'offline' } });
  const list = options.byId('providerList');
  const radios = list.descendants().filter(node => node.tagName === 'INPUT' && node.name === 'providerSelect');
  assert.deepEqual(radios.map(radio => radio.value), ['offline', 'anthropic', 'openai', 'ollama', 'gemini_api', 'xai', 'groq', 'openrouter', 'deepseek', 'cerebras']);
  const legacy = options.byId('providerLegacy');
  assert.equal(legacy.tagName, 'DETAILS');
  assert.equal(legacy.open, false);
  assert.equal(legacy.children[0].tagName, 'SUMMARY');
  assert.match(legacy.children[0].textContent, /Legacy/);
  assert.deepEqual(legacy.descendants().filter(node => node.name === 'providerSelect').map(radio => radio.value),
    ['gemini_api', 'xai', 'groq', 'openrouter', 'deepseek', 'cerebras']);
});

test('a saved legacy engine stays selected and can be changed from the keyboard-accessible register', async () => {
  const options = await openOptions({ sync: { provider: 'groq' }, storedLocal: { groqApiKey: 'synthetic-key', xaiApiKey: 'synthetic-xai-key' } });
  assert.equal(options.byId('providerSelectorName').textContent, 'Groq');
  assert.match(options.byId('providerSelectorMode').textContent, /Legacy/);
  // The register is always shown; a saved legacy engine opens its disclosure so the lit row is visible.
  assert.equal(options.byId('providerLegacy').open, true);
  assert.equal(options.byId('providerList').getAttribute('aria-hidden'), null);
  assert.equal(options.root.querySelectorAll('input[name="providerSelect"]').find(item => item.value === 'groq').checked, true);
  const radio = options.root.querySelectorAll('input[name="providerSelect"]').find(item => item.value === 'xai');
  radio.checked = true;
  await radio.fire('change');
  assert.equal(options.sync.provider, 'xai');
  assert.equal(options.local.groqApiKey, 'synthetic-key');
});

test('a saved remote Ollama endpoint is identified as legacy with its destination', async () => {
  const options = await openOptions({ sync: { provider: 'ollama', ollamaBaseUrl: 'https://ollama.example.com/v1' } });
  assert.match(options.byId('compatibleBaseUrlNote').textContent, /Legacy.*eligible.*ollama\.example\.com.*By task cleanup in regular windows/);
  assert.equal(options.byId('providerSelectorMode').textContent, 'Legacy');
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
  const openai = await openOptions({ catalogError: error, connectionError: error });
  assert.equal(openai.byId('compatibleModelsStatus').textContent, 'API key missing or rejected. Check the key.');
  assert.doesNotMatch(openai.byId('compatibleModelsStatus').textContent, /synthetic-provider-echoed-key/);
  openai.byId('compatibleApiKey').value = secret;
  await openai.byId('btnTestCompatible').fire('click');
  assert.equal(openai.byId('toast').textContent, 'API key missing or rejected. Check the key.');
  assert.doesNotMatch(openai.byId('toast').textContent, /synthetic-provider-echoed-key/);

  const gemini = await openOptions({ sync: { provider: 'gemini_api' }, catalogError: `Provider body: ${secret}` });
  assert.equal(gemini.byId('geminiModelsStatus').textContent, 'Model catalogue request failed. Check the model and provider status.');
  assert.doesNotMatch(gemini.byId('geminiModelsStatus').textContent, /synthetic-provider-echoed-key/);
});

test('full catalog selects show every model independently of the configured text and keep custom models', async () => {
  const models = ['gpt-6-luna', 'gpt-6.1-sol', 'gpt-6-astra', 'another-account-model'];
  const options = await openOptions({ sync: { provider: 'openai', openaiModel: 'gpt-6-luna' }, models });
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

  const gemini = await openOptions({ sync: { provider: 'gemini_api', geminiModel: 'custom-gemini-deployment' }, models: ['gemini-flash-a', 'gemini-pro-b'] });
  assert.equal(gemini.byId('geminiModelOptions').tagName, 'SELECT');
  assert.deepEqual(gemini.byId('geminiModelOptions').children.map(option => option.value), ['', 'gemini-flash-a', 'gemini-pro-b']);
  assert.equal(gemini.byId('geminiModel').value, 'custom-gemini-deployment');
  assert.equal(gemini.byId('geminiCustomModel').classList.contains('hidden'), false);
  for (const [key, button] of [['geminiApiKey', 'btnTestGemini'], ['compatibleApiKey', 'btnTestCompatible']]) {
    const row = options.root.querySelectorAll('.api-key-row').find(element => element.descendants().some(child => child.id === key));
    assert.ok(row.descendants().some(child => child.id === button), 'test is adjacent to its key input');
  }
});

test('committed credential and endpoint edits fetch fresh catalogs without trusting old account caches', async () => {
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
  options.byId('compatibleBaseUrl').value = 'https://another-gateway.example/v1';
  await options.byId('compatibleBaseUrl').fire('input');
  assert.equal(options.catalogRequests.length, 2);
  await options.byId('compatibleBaseUrl').fire('change');
  assert.equal(options.catalogRequests.length, 3);
  assert.equal(options.catalogRequests[2].baseUrl, 'https://api.openai.com/v1', 'a fixed provider keeps its own endpoint');
  assert.equal(options.local.openaiApiKey, 'synthetic-old-account', 'fetching does not save a draft key');
  assert.deepEqual(options.local.openaiModelCatalog.models, ['stale-account-model'], 'catalog results are page-only');
  assert.equal(options.byId('compatibleModel').value, 'gpt-6-luna', 'refreshing does not select another model');
});

test('successful connection tests refresh catalogs and distinguish a catalog failure from grouping success', async () => {
  const options = await openOptions({ catalogResponse: async (_request, number) => {
    if (number === 2) throw new Error('HTTP 503: synthetic-private-provider-body');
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

  const gemini = await openOptions({ sync: { provider: 'gemini_api' } });
  gemini.byId('geminiApiKey').value = 'synthetic-gemini-key';
  await gemini.byId('geminiApiKey').fire('change');
  assert.equal(gemini.catalogRequests.length, 2);
  await gemini.byId('btnTestGemini').fire('click');
  assert.equal(gemini.catalogRequests.length, 3);
  assert.equal(gemini.byId('toast').textContent, 'Gemini grouping test passed.');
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

test('late catalogs cannot populate a changed account, endpoint, or provider', async () => {
  for (const change of ['key', 'endpoint', 'provider']) {
    const old = deferred();
    const options = await openOptions({ catalogResponse: async (_request, number) => number === 1 ? old.promise : ['current-scope-model'] });
    if (change === 'provider') await options.selectProvider('xai');
    else {
      const field = options.byId(change === 'key' ? 'compatibleApiKey' : 'compatibleBaseUrl');
      field.value = change === 'key' ? 'synthetic-new-key' : 'https://changed-endpoint.example/v1';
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
    assert.equal(options.byId('compatibleSaveStatus').textContent, '', id);
  }
});

test('a key edited while Save still stores the previous one is not reported as saved', async () => {
  for (const [provider, field, button, status, stored] of [
    ['openai', 'compatibleApiKey', 'btnSaveCompatible', 'compatibleSaveStatus', 'openaiApiKey'],
    ['gemini_api', 'geminiApiKey', 'btnSaveGemini', 'geminiSaveStatus', 'geminiApiKey']
  ]) {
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
  for (const id of ['compatibleApiKey', 'compatibleModel', 'compatibleModelOptions', 'compatibleBaseUrl', 'compatibleReasoningEffort', 'prefOpenaiPriority',
    'btnSaveCompatible', 'btnTestCompatible']) {
    assert.equal(options.byId(id).disabled, true, id);
  }
  saved.resolve({ openaiApiKey: 'synthetic-loaded-key', openaiModel: 'saved-model' });
  await flush();
  assert.equal(options.byId('compatibleApiKey').disabled, false);
  assert.equal(options.byId('compatibleModel').value, 'saved-model');
});

test('a provider switch during Save cannot pair the original API key with the new provider endpoint or effort', async () => {
  const gate = deferred();
  const options = await openOptions({ saveSecretsResponse: () => gate.promise });
  options.byId('compatibleApiKey').value = 'synthetic-openai-key';
  options.byId('compatibleBaseUrl').value = 'https://original-openai-gateway.example/v1';
  options.byId('compatibleReasoningEffort').value = 'low';
  const saving = options.byId('btnSaveCompatible').fire('click');
  await flush();
  await options.selectProvider('xai');
  options.byId('compatibleApiKey').value = 'synthetic-xai-key';
  options.byId('compatibleBaseUrl').value = 'https://different-xai-gateway.example/v1';
  options.byId('compatibleReasoningEffort').value = 'high';
  gate.resolve();
  await saving;
  assert.equal(options.local.openaiApiKey, 'synthetic-openai-key');
  assert.equal(options.sync.openaiBaseUrl, undefined, 'a fixed provider endpoint is never stored');
  assert.equal(options.sync.openaiReasoningEffort, 'low');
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
  const options = await openOptions({ sync: { provider: 'openai', openaiBaseUrl: 'https://stale-override.example/v1' } });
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
  assert.equal(refused.byId('compatibleBaseUrl').value, 'http://192.168.1.20:11434/v1');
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

test('clearing run history removes the latest and retained runs but leaves provider usage', async () => {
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
  assert.equal(options.local.foldnex_provider_usage_v1.calls, 2);
  assert.equal(options.local.foldnex_learned_rules.length, 1);
  // Cleared is not the same as never recorded, and rules and usage stay.
  assert.equal(options.byId('diagEngine').textContent, 'History cleared');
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
  const options = await openOptions({ sync: { provider: 'offline', setupChoice: 'cloud' }, initialHash: '#engine' });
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
  for (const [provider, field, save] of [
    ['anthropic', 'compatibleApiKey', 'btnSaveCompatible'],
    ['xai', 'compatibleApiKey', 'btnSaveCompatible'],
    ['gemini_api', 'geminiApiKey', 'btnSaveGemini']
  ]) {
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

    options.byId(field).value = 'synthetic-new-key';
    await options.byId(save).fire('click');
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
  assert.equal(statusOf(remote, 'ollama').textContent, 'Configured');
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
  assert.equal(options.byId('figStrategy').textContent, 'By site');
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
  assert.match(summary, /2 rules added, 1 rule updated/);
  assert.match(summary, /2 invalid, 1 repeated in the file, 1 not processed because the limit of 300 rules is full/);
  assert.match(summary, /300 rules saved/);
  assert.equal(options.byId('rulesNotice').classList.contains('hidden'), false);
  // A later toast leaves the summary in place.
  await options.byId('searchRulesInput').fire('input');
  await options.byId('btnExportRules').fire('click');
  assert.equal(noticeText(options), summary);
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
  assert.match(noticeText(options), /Changed: 2 names shortened to 40 characters, 1 unknown colour set to blue\./, 'the refused rule is not counted');
  assert.equal(options.byId('rulesNotice').dataset.type, 'warning');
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
  assert.match(noticeText(options), /1 rule updated.*1 not processed/);
  assert.equal(options.byId('figRulesSaved').textContent, '305');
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

test('a later explicit offline choice supersedes Cloud setup and survives reopening at #engine', async () => {
  const options = await openOptions({ sync: { provider: 'offline', setupChoice: 'cloud' }, initialHash: '#engine' });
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
  const options = await openOptions({ sync: { provider: 'openai', openaiApiKey: 'synthetic-key', openaiOAuthToken: 'synthetic-token' } });
  const toggle = options.byId('btnToggleCompatibleKey');
  await toggle.fire('click');
  assert.equal(options.byId('compatibleApiKey').type, 'text');
  options.byId('compatibleApiKey').value = 'synthetic-key';
  await options.byId('btnTestCompatible').fire('click');
  assert.match(options.byId('compatibleTestStatus').textContent, /Test passed/);

  const gate = deferred();
  const slow = await openOptions({
    sync: { provider: 'openai' },
    catalogResponse: async request => request.provider === 'openai' ? ['openai-only-model'] : [],
    savedSettingsResponse: async (number, values) => number === 3 ? gate.promise : values
  });
  await slow.byId('btnToggleCompatibleKey').fire('click');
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

test('a failed first read keeps the Gemini form closed until Try again fills it', async () => {
  const options = await openOptions({
    sync: { provider: 'gemini_api', geminiModel: 'saved-gemini' }, storedLocal: { geminiApiKey: 'synthetic-gemini-key' }, bootFails: true,
    savedSettingsResponse: async (number, values) => { if (number === 1) throw new Error('read failed'); return values; }
  });
  await options.selectProvider('gemini_api');
  assert.equal(options.byId('btnSaveGemini').disabled, true);
  await options.byId('btnSaveGemini').fire('click');
  assert.equal(options.local.geminiApiKey, 'synthetic-gemini-key');
  assert.equal(options.sync.geminiModel, 'saved-gemini');
  await options.byId('btnRefreshGeminiModels').fire('click');
  assert.equal(options.byId('geminiApiKey').value, 'synthetic-gemini-key');
  assert.equal(options.byId('geminiModel').value, 'saved-gemini');
  assert.equal(options.byId('btnSaveGemini').disabled, false);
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
    sync: { provider: 'openai', openaiModel: 'gpt-6' },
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
  const options = await openOptions({ catalogError: 'HTTP 403' });
  assert.deepEqual(options.byId('compatibleModelOptions').children.map(option => option.value), ['']);
  assert.equal(options.byId('compatibleCustomModel').classList.contains('hidden'), false);
});

test('long model IDs are shown in full beside the picker', async () => {
  const longId = `gpt-6-${'very-long-synthetic-model-name-'.repeat(4)}2026-12-01`;
  const options = await openOptions({ sync: { provider: 'openai', openaiModel: longId }, models: [longId, 'gpt-6'] });
  assert.equal(options.byId('compatibleModelFull').textContent, longId);
  assert.equal(options.byId('compatibleModelFull').classList.contains('hidden'), false);
  assert.equal(options.byId('compatibleModelOptions').title, longId);
  assert.equal(options.byId('compatibleModelOptions').children[1].title, longId);
  options.byId('compatibleModel').value = 'typed-model';
  await options.byId('compatibleModel').fire('input');
  assert.equal(options.byId('compatibleModelFull').textContent, 'typed-model');
});

test('Test and Save show distinct busy and outcome states and the form explains both requests', async () => {
  const test = deferred();
  const save = deferred();
  const options = await openOptions({ connectionResponse: () => test.promise, saveSecretsResponse: () => save.promise });
  assert.match(options.root.descendants().map(e => e.textContent).join(' '), /Test connection sends one grouping request made of two synthetic tabs/);
  assert.match(options.byId('compatibleApiKey').parent?.textContent ?? 'sent to this provider’s address to list models, even before you save', /even before you save/);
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
  gemini.byId('geminiApiKey').value = 'synthetic-gemini-key';
  await gemini.byId('btnSaveGemini').fire('click');
  assert.match(gemini.byId('geminiSaveStatus').textContent, /^Saved/);
  await gemini.byId('btnTestGemini').fire('click');
  assert.match(gemini.byId('geminiTestStatus').textContent, /Test passed/);
});

test('the displayed effort is the one every request sends, and stored preferences survive Save', async () => {
  const cases = [['openai', 'gpt-6-luna'], ['openai', 'gpt-5.5'], ['xai', 'grok-4']];
  for (const [provider, model] of cases) {
    const options = await openOptions({ sync: { provider, [`${provider}Model`]: model, [`${provider}ReasoningEffort`]: 'high' } });
    const select = options.byId('compatibleReasoningEffort');
    const sent = ai.planReasoningEffort(provider, model);
    assert.equal(select.disabled, true, 'no editable effort affects this workflow');
    if (sent) assert.match(select.children[0].textContent.toLowerCase(), new RegExp(`^${sent}`));
    else assert.equal(select.children[0].textContent, 'Provider default');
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
    savedRule(4, { pattern: '*.wild.example/*' }),
    savedRule(5, { pattern: 'seen.example/*', source: 'observed' })
  ] });
  const text = [...rowsOf(options)].map(row => cellText(row, 2));
  assert.match(text[0], /Active.*Overlaps 1 other rule/);
  assert.match(text[1], /Active.*Overlaps “docs\.example\/\*”|Active.*Overlaps/);
  assert.match(text[2], /Inactive.*40% is below the 60%/);
  assert.match(text[3], /Inactive.*Wildcards work in the path only/);
  assert.match(text[4], /Inactive.*Only rules you add or import/);
  assert.equal(options.byId('figRulesActive').textContent, '2');
  assert.equal(options.byId('figRulesSaved').textContent, '5');
});

test('the form refuses a host wildcard and explains it live', async () => {
  const options = await openOptions({ realRules: [] });
  fill(options, '*.example.com/*');
  await options.byId('newRulePattern').fire('input');
  assert.match(options.byId('newRulePatternStatus').textContent, /Wildcards work in the path only/);
  await options.byId('btnAddRule').fire('click');
  assert.deepEqual(options.local[RULES_KEY], []);
  assert.match(options.byId('addRuleStatus').textContent, /Rule not saved\. Wildcards work in the path only/);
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
    sync: { provider: 'openai', openaiModel: 'synthetic-model-150' },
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
    sync: { provider: 'openai', openaiModel: 'gpt-6' },
    catalogResponse: async (_request, number) => number === 1 ? ['gpt-6'] : number === 2 ? older.promise : newer.promise
  });
  const select = options.byId('compatibleModelOptions');
  const a = options.byId('btnRefreshCompatibleModels').fire('click');
  const b = options.byId('btnRefreshCompatibleModels').fire('click');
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
  assert.match(unassigned.byId('shortcutTabNote').textContent, /^Not assigned\. Suggested default, not active: Alt \+ G \(Mac ⌘⇧G\)$/);
  assert.match(unassigned.byId('shortcutUngroupNote').textContent, /Suggested default, not active: Alt \+ U/);

  const unreadable = await openOptions({ commands: new Error('synthetic failure') });
  assert.match(unreadable.byId('shortcutTabNote').textContent, /could not be read/);
  assert.match(OPTIONS_HTML, /href="chrome:\/\/extensions\/shortcuts"/, 'the link to Chrome\'s shortcut settings stays');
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
  assert.equal(options.byId('diagOutcome').textContent, '40 tabs · 5 groups · 0 duplicates');
  await options.updateRun({ provider: 'offline', strategy: 'site', source: 'site-category', groupCeiling: null, groupLimit: null });
  assert.doesNotMatch(options.byId('diagOutcome').textContent, /ceiling|target|limit/);
});

test('a target, a limit, an unchecked result and a completed assessment read differently', async () => {
  const task = { provider: 'offline', strategy: 'task', source: 'offline', tabsGrouped: 20, groupsCreated: 4, groupCeiling: 6, groupLimit: 30 };
  const options = await openOptions({ run: { ...task, qualityAssessed: true, qualityFlags: [] } });
  assert.equal(options.byId('diagOutcome').textContent, '20 tabs · 4 groups · 0 duplicates · preferred target 6 · limit 30 groups');
  assert.equal(options.byId('diagQuality').textContent, 'Assessment completed · nothing flagged');
  await options.updateRun({ ...task, qualityAssessed: false });
  assert.equal(options.byId('diagQuality').textContent, 'Not checked · no assessment ran');
  await options.updateRun({ provider: 'offline', strategy: 'site', source: 'site-category', qualityFlags: [] });
  assert.equal(options.byId('diagQuality').textContent, 'Not checked · site grouping is not assessed');
  // An older task record without the marker is not claimed as passed.
  await options.updateRun({ ...task });
  assert.equal(options.byId('diagQuality').textContent, 'No flags recorded · older record, not known to be checked');
  await options.updateRun({ ...task, qualityAssessed: true, qualityFlags: ['oversized'], qualityValues: { oversized: 9 } });
  assert.equal(options.byId('diagQuality').textContent, 'A group was too broad at 9 tabs');
});

test('cached, local, late, upkeep and fallback runs describe model work and unknown usage', async () => {
  const base = { provider: 'openai', strategy: 'task', modelCalls: { plan: 0 } };
  const options = await openOptions({ run: { ...base, source: 'exact-cache' } });
  const read = () => ['diagSource', 'diagTokens', 'diagReasoning', 'diagReasoningTokens'].map(id => options.byId(id).textContent);
  assert.deepEqual(read(), ['exact cache', 'No new request · cached result', 'Not used · cached result', 'Not used']);
  await options.updateRun({ ...base, source: 'plan-upkeep' });
  assert.deepEqual(read(), ['plan upkeep', 'No new request · earlier plan kept', 'Not used · no new request', 'Not used']);
  await options.updateRun({ ...base, source: 'plan-offer' });
  assert.equal(options.byId('diagTokens').textContent, 'No new request · late plan applied');
  await options.updateRun({ provider: 'offline', strategy: 'task', source: 'offline', modelCalls: {} });
  assert.deepEqual(read(), ['offline', 'Local result · nothing sent', 'Not used · local grouping', 'Not used']);
  // A late plan still running has reported nothing yet.
  await options.updateRun({ ...base, source: 'plan-pending', modelCalls: { plan: 1 }, reasoningEffort: 'low' });
  assert.equal(options.byId('diagTokens').textContent, 'Not reported yet · the late plan is still running');
  // Fallback after a sent request: work happened, usage unknown, effort shown.
  const fell = { ...base, source: 'offline-fallback', modelCalls: { plan: 1 }, reasoningEffort: 'low', fallbackCode: 'timeout', fallbackDetail: 'Provider timed out' };
  await options.updateRun(fell);
  assert.deepEqual(read(), ['offline fallback · 1 cloud plan', 'Provider usage not reported', 'Low', 'Not reported']);
  assert.equal(options.byId('diagFallback').textContent, 'Used local grouping instead: The provider took too long (Provider timed out)');
  // Fallback where nothing was sent.
  await options.updateRun({ ...base, source: 'offline-fallback', fallbackCode: 'permission', fallbackDetail: 'Host access for this engine is not allowed in Chrome' });
  assert.equal(options.byId('diagTokens').textContent, 'Local result · nothing sent');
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

test('the active legacy engine is shown first and its disclosures open', async () => {
  const options = await openOptions({ sync: { provider: 'groq' }, storedLocal: { groqApiKey: 'synthetic-key' } });
  assert.equal(options.byId('providerLegacy').open, true);
  assert.equal(options.byId('engineChange').open, true);
  const html = OPTIONS_HTML;
  assert.ok(html.indexOf('id="providerSelectorName"') < html.indexOf('id="engineChange"'), 'configuration leads the Change engine disclosure');
  assert.match(html, /<summary class="change-summary">Change engine<\/summary>/);
  const closed = await openOptions({ sync: { provider: 'offline' } });
  assert.equal(closed.byId('engineChange').open, false);
});

test('actionable errors stay beside their controls until resolved', async () => {
  const gemini = await openOptions({ sync: { provider: 'gemini_api' } });
  await gemini.byId('btnTestGemini').fire('click');
  assert.match(gemini.byId('geminiTestStatus').textContent, /Enter a Gemini API key/);
  assert.equal(gemini.byId('geminiTestStatus').classList.contains('is-warning'), true);
  const rules = await openOptions();
  await rules.byId('btnAddRule').fire('click');
  const status = rules.byId('addRuleStatus');
  assert.notEqual(status.textContent, '');
  assert.equal(status.classList.contains('is-warning'), true);
  assert.equal(status.getAttribute('role'), 'alert');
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
