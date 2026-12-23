// What really leaves the browser: which key goes with a request, and what the
// request says about each tab. Read from the request itself, for every engine.
import assert from 'node:assert/strict';
import test from 'node:test';

import { listProviderModels, planWindowWithCloud, PROVIDER_CATALOG } from '../src/ai-engine.js';
import { executeTabGrouping } from '../src/grouper.js';
import { installBrowser, makeTabs, topicFolders } from './plan-harness.js';

const KEYS = {
  geminiApiKey: 'synthetic-key-for-gemini',
  anthropicApiKey: 'synthetic-key-for-anthropic',
  openaiApiKey: 'synthetic-key-for-openai',
  xaiApiKey: 'synthetic-key-for-xai',
  groqApiKey: 'synthetic-key-for-groq',
  openrouterApiKey: 'synthetic-key-for-openrouter',
  deepseekApiKey: 'synthetic-key-for-deepseek',
  cerebrasApiKey: 'synthetic-key-for-cerebras',
  ollamaApiKey: 'synthetic-key-for-ollama'
};
const ENGINES = Object.keys(PROVIDER_CATALOG).filter(id => PROVIDER_CATALOG[id].mode !== 'local');
const COMPATIBLE = ENGINES.filter(id => PROVIDER_CATALOG[id].mode === 'compatible');

/** The tab rows inside a plan request, in whichever shape the engine takes it. */
function rowsOf(body) {
  const user = body.contents ? body.contents[0].parts[0].text : body.messages.at(-1).content;
  return JSON.parse(user.slice(user.indexOf('{"tabs":'))).tabs;
}

/** Records every request in full and answers it in the engine's own shape. */
function captureRequests() {
  const original = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    requests.push({ url: String(url), headers: options.headers, body, raw: JSON.stringify([String(url), options.headers, options.body]) });
    return { ok: true, status: 200, async json() {
      if (!body) return { data: [{ id: 'synthetic-model' }] };
      const text = JSON.stringify(topicFolders(rowsOf(body)));
      if (body.contents) return { candidates: [{ content: { parts: [{ text }] } }] };
      if (String(url).endsWith('/messages')) return { stop_reason: 'end_turn', content: [{ type: 'text', text }] };
      return { choices: [{ message: { content: text } }] };
    } };
  };
  return { requests, restore() { globalThis.fetch = original; } };
}

test('each engine is sent its own key as a bearer token, and no other key anywhere', async () => {
  assert.equal(COMPATIBLE.length, 7);
  const rows = makeTabs(990, 99000, { count: 2 });
  const capture = captureRequests();
  try {
    for (const provider of COMPATIBLE) {
      const own = `${provider}ApiKey`;
      capture.requests.length = 0;
      await planWindowWithCloud(rows, 2, { ...KEYS, provider }, { recordUsage: false });
      await listProviderModels(provider, { apiKey: KEYS[own] });
      assert.equal(capture.requests.length, 2, provider);
      for (const { url, headers, raw } of capture.requests) {
        assert.equal(headers.Authorization, `Bearer ${KEYS[own]}`, `${provider}: ${url}`);
        assert.equal(raw.split(KEYS[own]).length, 2, `${provider}: the key is in that header only`);
        for (const [name, key] of Object.entries(KEYS)) {
          if (name !== own) assert.ok(!raw.includes(key), `${provider} was sent ${name}`);
        }
      }
    }

    capture.requests.length = 0;
    await planWindowWithCloud(rows, 2, { ...KEYS, ollamaApiKey: '', provider: 'ollama' }, { recordUsage: false });
    await listProviderModels('ollama', {});
    assert.equal(capture.requests.length, 2);
    for (const { headers } of capture.requests) assert.equal(Object.hasOwn(headers, 'Authorization'), false, 'Ollama needs no key');
  } finally {
    capture.restore();
  }
});

test('a cleanup sends every engine titles and short hints, never another part of an address', async () => {
  assert.equal(ENGINES.length, 9);
  // Every private part of these addresses holds the marker.
  const token = 'MARKERv1StGXR8Z5jdHi6';
  for (const [index, provider] of ENGINES.entries()) {
    const windowId = 991 + index;
    const tabs = makeTabs(windowId, windowId * 100);
    for (const [position, tab] of tabs.entries()) {
      tab.url = `https://marker-name:marker-word@www.site-${position}.example.com/share/${token}/page-${position}?note=marker-query#marker-fragment`;
    }
    installBrowser(tabs);
    const capture = captureRequests();
    try {
      const result = await executeTabGrouping(windowId, { ...KEYS, provider, groupingStrategy: 'task' });
      assert.equal(result.source, 'cloud-plan', provider);
      assert.equal(capture.requests.length, 1, provider);
      const [{ body, raw }] = capture.requests;
      assert.doesNotMatch(raw, /marker/i, provider);
      assert.deepEqual(rowsOf(body), tabs.map((tab, position) => [
        position, tab.title, `site-${position}.example.com/share/:id/page-${position}`
      ]), provider);
    } finally {
      capture.restore();
    }
  }
});
