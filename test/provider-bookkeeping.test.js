// The records around a plan request, usage totals and rejected schemas, when
// storage is slow or stuck: they must not hold the plan or lose a rejection.
import assert from 'node:assert/strict';
import test from 'node:test';

import { planWindowWithCloud } from '../src/ai-engine.js';
import { executeTabGrouping } from '../src/grouper.js';
import { PROVIDER_USAGE_KEY } from '../src/provider-usage.js';
import { installBrowser, installProvider, makeTabs, OPENAI, sleep, topicFolders, waitFor } from './plan-harness.js';

const JSON_MODE_KEY = 'foldnex_plan_json_mode_v1';
const never = () => new Promise(() => {});
const rows = makeTabs(990, 99000, { count: 4 });

/**
 * Hold one storage call for one key, by `wait`, and count how often it is made.
 * A slow read answers with what was stored when it was asked, so two can overlap.
 */
function hold(area, method, key, wait) {
  const original = area[method];
  const held = { calls: 0 };
  area[method] = async argument => {
    const matches = argument === key || Object.hasOwn(Object(argument), key);
    if (matches) held.calls++;
    if (matches && method === 'set') await wait();
    const result = await original(argument);
    if (matches && method === 'get') await wait();
    return result;
  };
  return held;
}

/** A failure instead of a test that hangs. The request limit is 30 seconds. */
function soon(promise) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('still held after 4 seconds')), 4000); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** An OpenAI stand-in that rejects every answer schema and answers in JSON mode. */
function installSchemaRejecter(t) {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const formats = [];
  globalThis.fetch = async (url, { body }) => {
    const payload = JSON.parse(body);
    formats.push(payload.response_format.type);
    if (payload.response_format.type === 'json_schema') {
      return { ok: false, status: 400, async json() { return { error: { param: 'response_format', message: 'Unsupported response_format' } }; } };
    }
    const user = payload.messages.at(-1).content;
    const content = JSON.stringify(topicFolders(JSON.parse(user.slice(user.indexOf('{"tabs":'))).tabs));
    return { ok: true, async json() { return { choices: [{ message: { content } }] }; } };
  };
  return formats;
}

const STUCK = [
  ['the read of the rejected schemas', () => hold(chrome.storage.session, 'get', JSON_MODE_KEY, never)],
  ['the read of the usage totals', () => hold(chrome.storage.local, 'get', PROVIDER_USAGE_KEY, never)],
  ['the write of the usage totals', () => hold(chrome.storage.local, 'set', PROVIDER_USAGE_KEY, never)]
];

for (const [what, stick] of STUCK) {
  test(`a plan is asked for once and arrives while ${what} is stuck`, async t => {
    installBrowser([]);
    const held = stick();
    const provider = installProvider();
    t.after(() => provider.restore());
    const plan = await soon(planWindowWithCloud(rows, 2, OPENAI));
    assert.equal(plan.json.folders.length, 2);
    assert.ok(held.calls > 0, 'the storage call was made');
    assert.equal(provider.requests.length, 1);
  });
}

test('a rejected schema that cannot be stored frees its window, and this worker still remembers it', async t => {
  installBrowser(makeTabs(991, 99100));
  const formats = installSchemaRejecter(t);
  const held = hold(chrome.storage.session, 'set', JSON_MODE_KEY, never);
  const settings = { ...OPENAI, openaiModel: 'gpt-5.4' };
  const failures = [];
  await soon(executeTabGrouping(991, settings, { budgetMs: 300, onPlanFailed: id => failures.push(id) }));
  assert.ok(await waitFor(() => failures.length === 1), 'the late plan is given up');
  assert.equal(held.calls, 1);
  const next = await soon(executeTabGrouping(991, settings));
  assert.equal(next.source, 'cloud-plan', 'the next cleanup asks again');
  assert.deepEqual(formats, ['json_schema', 'json_object']);
});

test('two schema rejections at the same time both outlive a worker restart', async t => {
  const { session } = installBrowser([]);
  const formats = installSchemaRejecter(t);
  hold(chrome.storage.session, 'get', JSON_MODE_KEY, () => sleep(50));
  const models = ['gpt-5.1', 'gpt-5.2'].map(openaiModel => ({ ...OPENAI, openaiModel }));
  // A new module instance has empty memory, as a new worker has.
  const worker = await import('../src/ai-engine.js?first-worker');
  const outcomes = await Promise.allSettled(models.map(settings => worker.planWindowWithCloud(rows, 2, settings)));
  assert.deepEqual(outcomes.map(outcome => outcome.reason?.schemaRejected), [true, true]);
  assert.equal(session[JSON_MODE_KEY].length, 2, 'both choices are stored');

  const restarted = await import('../src/ai-engine.js?restarted-worker');
  for (const settings of models) await restarted.planWindowWithCloud(rows, 2, settings);
  assert.deepEqual(formats, ['json_schema', 'json_schema', 'json_object', 'json_object'], 'one request each, and no schema after the restart');
});

test('only an engine and model that get a schema look up the rejected schemas', async t => {
  const lookups = async settings => {
    installBrowser([]);
    const held = hold(chrome.storage.session, 'get', JSON_MODE_KEY, async () => {});
    const original = globalThis.fetch;
    let payload = null;
    // The request is what counts here, so every engine gets the same failure.
    globalThis.fetch = async (url, { body }) => {
      payload = JSON.parse(body);
      return { ok: false, status: 503, async json() { return {}; } };
    };
    try {
      await assert.rejects(planWindowWithCloud(rows, 2, settings), error => error.status === 503);
    } finally { globalThis.fetch = original; }
    return { calls: held.calls, payload };
  };
  for (const settings of [
    { provider: 'xai', xaiApiKey: 'test-only' },
    { provider: 'groq', groqApiKey: 'test-only' },
    { provider: 'openrouter', openrouterApiKey: 'test-only' },
    { provider: 'deepseek', deepseekApiKey: 'test-only' },
    { provider: 'cerebras', cerebrasApiKey: 'test-only' },
    { provider: 'ollama' },
    { ...OPENAI, openaiModel: 'gpt-4-turbo' }
  ]) {
    const { calls, payload } = await lookups(settings);
    assert.equal(calls, 0, `${settings.provider} needs no lookup`);
    assert.deepEqual(payload.response_format, { type: 'json_object' });
  }
  for (const [settings, schemaOf] of [
    [{ ...OPENAI, openaiModel: 'gpt-5.3' }, payload => payload.response_format.json_schema],
    [{ provider: 'gemini_api', geminiApiKey: 'test-only' }, payload => payload.generationConfig.responseSchema],
    [{ provider: 'anthropic', anthropicApiKey: 'test-only' }, payload => payload.output_config.format]
  ]) {
    const { calls, payload } = await lookups(settings);
    assert.equal(calls, 1, `${settings.provider} looks once`);
    assert.ok(schemaOf(payload), `${settings.provider} still gets its schema`);
  }
});
