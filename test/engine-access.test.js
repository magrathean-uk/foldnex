// The facts every engine shares: the names of its settings, whether its requests
// leave this computer, and that Chrome's access is checked before each request.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  classifyProviderFailure,
  engineSettings,
  hasProviderHostAccess,
  listProviderModels,
  OLLAMA_TOKEN_SERVER_KEY,
  planWindowWithCloud,
  PROVIDER_CATALOG,
  providerHostPermission,
  providerSettingKey,
  requestProviderHostAccess,
  sendsPlanRequest,
  sendsTabData,
  setupAnswerFor
} from '../src/ai-engine.js';
import { describeFallback } from '../src/effective-behaviour.js';
import { describeResult } from '../src/result-text.js';
import { PROVIDER_SECRET_KEYS } from '../src/settings.js';

const ENGINES = Object.keys(PROVIDER_CATALOG).filter(sendsPlanRequest);
const rows = [
  { id: 1, title: 'React hooks reference', url: 'https://react.example.com/reference' },
  { id: 2, title: 'Tokyo hotel', url: 'https://travel.example.com/tokyo' }
];
const keyed = provider => ({ provider, [providerSettingKey(provider, 'apiKey')]: 'synthetic-key' });
const plan = settings => planWindowWithCloud(rows, 2, settings, { recordUsage: false });

/** Runs `work` with the given answer of Chrome's permissions and of every request. */
async function withStandIns({ granted = true, answer = () => ({ ok: true, status: 200, json: async () => ({ data: [], models: [] }) }) }, work) {
  const original = { chrome: globalThis.chrome, fetch: globalThis.fetch };
  const checked = [];
  const sent = [];
  globalThis.chrome = { permissions: { async contains(query) { checked.push(query.origins[0]); return granted; } } };
  globalThis.fetch = async url => { sent.push(String(url)); return answer(); };
  try {
    return await work({ checked, sent });
  } finally {
    globalThis.fetch = original.fetch;
    if (original.chrome === undefined) delete globalThis.chrome; else globalThis.chrome = original.chrome;
  }
}

test('the setting names of every engine are the names the key store protects', () => {
  assert.deepEqual([...ENGINES.map(id => providerSettingKey(id, 'apiKey')), 'openaiOAuthToken'].sort(), [...PROVIDER_SECRET_KEYS].sort());
  assert.deepEqual(['model', 'apiKey', 'reasoningEffort'].map(name => providerSettingKey('gemini_api', name)),
    ['geminiModel', 'geminiApiKey', 'geminiReasoningEffort'], 'the names earlier versions stored');
  const gemini = engineSettings({ provider: 'gemini_api', geminiModel: 'gemini-a', geminiApiKey: 'synthetic-key', geminiReasoningEffort: 'high' });
  assert.deepEqual([gemini.model, gemini.apiKey, gemini.effort], ['gemini-a', 'synthetic-key', 'high']);
  assert.equal(engineSettings({}, 'groq').model, PROVIDER_CATALOG.groq.defaultModel);
  assert.equal(engineSettings({ openaiOAuthToken: 'synthetic-token' }, 'openai').apiKey, 'synthetic-token');
  assert.equal(engineSettings({ groqBaseUrl: 'https://other.example.com/v1' }, 'groq').baseUrl, PROVIDER_CATALOG.groq.baseUrl);
});

test('an Ollama token is given out only for the server it was saved for', () => {
  const tokenAt = (ollamaBaseUrl, server) => engineSettings({
    provider: 'ollama', ollamaApiKey: 'synthetic-token', ollamaBaseUrl, ...(server === undefined ? {} : { [OLLAMA_TOKEN_SERVER_KEY]: server })
  }).apiKey;
  const server = 'http://localhost:11434';
  for (const address of ['', undefined, 'http://localhost:11434', 'http://localhost:11434/other/v1']) {
    assert.equal(tokenAt(address, server), 'synthetic-token', address);
  }
  for (const address of ['http://localhost:9999/v1', 'https://localhost:11434/v1', 'http://127.0.0.1:11434/v1', 'not an address']) {
    assert.equal(tokenAt(address, server), '', address);
  }
  assert.equal(tokenAt('http://localhost:9999/v1'), 'synthetic-token', 'without a note it belongs to the address beside it');
});

test('which engines are asked for a plan, and whose requests leave this computer', () => {
  const cases = [
    [{ provider: 'offline' }, false, false],
    [{ provider: 'an-engine-that-left' }, false, false],
    [{}, false, false],
    [{ provider: 'ollama' }, true, false],
    [{ provider: 'ollama', ollamaBaseUrl: 'http://127.0.0.1:8080/v1' }, true, false],
    [{ provider: 'ollama', ollamaBaseUrl: 'http://[::1]:11434/v1' }, true, false],
    [{ provider: 'ollama', ollamaBaseUrl: 'https://ollama.example.com/v1' }, true, true],
    [{ provider: 'ollama', ollamaBaseUrl: 'http://localhost.example.com/v1' }, true, true],
    ...ENGINES.filter(id => id !== 'ollama').map(provider => [{ provider }, true, true])
  ];
  assert.equal(cases.length, 16);
  for (const [settings, asked, leaves] of cases) {
    const name = JSON.stringify(settings);
    assert.equal(sendsPlanRequest(settings.provider), asked, name);
    assert.equal(sendsTabData(settings), leaves, name);
    assert.equal(setupAnswerFor(settings), leaves ? 'cloud' : 'offline', name);
  }
});

test('no engine sends a plan or lists models while Chrome has not allowed its host', async () => {
  await withStandIns({ granted: false }, async ({ checked, sent }) => {
    for (const provider of ENGINES) {
      checked.length = 0;
      const refused = error => classifyProviderFailure(error).code === 'permission';
      await assert.rejects(plan(keyed(provider)), refused, provider);
      await assert.rejects(listProviderModels(provider, { apiKey: 'synthetic-key' }), refused, provider);
      const origin = providerHostPermission(provider);
      assert.deepEqual(checked, [origin, origin], provider);
    }
    assert.deepEqual(sent, []);
  });
});

test('every optional host is asked for by its engine, and no host is granted at install', async () => {
  const manifest = JSON.parse(await readFile(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.host_permissions, undefined);
  const asked = [];
  const permissions = { request(query) { asked.push(query.origins[0]); return Promise.resolve(true); } };
  for (const provider of ENGINES) assert.equal(await requestProviderHostAccess(provider, '', permissions), true);
  assert.deepEqual(asked.sort(), [...manifest.optional_host_permissions].sort());
});

test('Chrome is asked about an Ollama address only where the manifest names it', async () => {
  await withStandIns({ granted: false }, async ({ checked, sent }) => {
    const elsewhere = 'http://127.0.0.1:8080/v1';
    assert.equal(providerHostPermission('ollama', 'http://localhost:11434'), 'http://localhost:11434/*');
    assert.equal(providerHostPermission('ollama', elsewhere), null);
    assert.equal(providerHostPermission('ollama', 'https://ollama.example.com/v1'), null, 'a refused address asks for nothing');
    assert.equal(await hasProviderHostAccess('ollama', elsewhere), true);
    await listProviderModels('ollama', { baseUrl: elsewhere });
    assert.deepEqual(checked, []);
    assert.deepEqual(sent, [`${elsewhere}/models`]);
  });
});

test('a 403 from Ollama is a refusal of the extension, and from another provider it is not', async () => {
  const answer = () => ({ ok: false, status: 403, json: async () => ({}) });
  await withStandIns({ answer }, async () => {
    const codeOf = work => work.then(() => null, error => classifyProviderFailure(error).code);
    assert.equal(await codeOf(plan({ provider: 'ollama' })), 'origin');
    assert.equal(await codeOf(listProviderModels('ollama')), 'origin');
    assert.equal(await codeOf(plan(keyed('groq'))), 'provider_error');
  });
  const cleanup = { success: true, outcome: 'complete', source: 'offline-fallback', groupsCreated: 3, fallbackUsed: true };
  const { text } = describeResult('cleanup', { ...cleanup, fallbackCode: 'origin', fallbackReason: 'Provider returned HTTP 403' });
  assert.match(text, /Ollama refused the extension, HTTP 403; start it with OLLAMA_ORIGINS=chrome-extension:\/\/\* and try again/);
  assert.match(describeFallback('origin', 'Provider returned HTTP 403'), /Ollama refused the extension \(Provider returned HTTP 403\)$/);
});

test('used-up credit is named as credit, not as an outage or a rate limit', () => {
  const failure = classifyProviderFailure(Object.assign(new Error('synthetic'), { status: 402 }));
  assert.equal(failure.code, 'quota');
  const { text } = describeResult('cleanup', {
    success: true, outcome: 'complete', source: 'offline-fallback', groupsCreated: 3,
    fallbackUsed: true, fallbackCode: failure.code, fallbackReason: failure.detail
  });
  assert.match(text, /the credit of your provider account is used up, HTTP 402/);
});
