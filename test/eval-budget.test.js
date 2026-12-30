// The cost cap of the evaluation runners. A stand-in for fetch is loaded before the script starts, so no
// provider is ever called; it writes down the output limit of every request it gets.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { planAttemptBudgets, planWindowWithCloud } from '../src/ai-engine.js';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// A window of 54 tabs, so its plan is limited to 400 + 12 x 54 = 1,048 output tokens.
const WINDOW = 'b-move';
const PLAN = '{"folders":[{"name":"Moving","ids":[0,1,2]}]}';

// Runs in the script's own process, so it uses nothing from this file.
const PRELOAD = `
import fs from 'node:fs';
const { rejectThinking, usage, log } = JSON.parse(process.env.STUB);
const json = (status, body) => new Response(JSON.stringify(body), { status });
globalThis.fetch = async (url, { body }) => {
  const sent = JSON.parse(body);
  fs.appendFileSync(log, (sent.max_tokens ?? sent.max_completion_tokens ?? sent.generationConfig?.maxOutputTokens) + '\\n');
  if (rejectThinking && sent.thinking) return json(400, { type: 'error', error: { message: 'thinking.type is not accepted' } });
  const text = ${JSON.stringify(PLAN)};
  if (sent.stream) {
    const events = [
      { type: 'message_start', message: { usage: {} } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage }
    ];
    return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\\n\\n').join(''));
  }
  if (String(url).includes('googleapis')) return json(200, { candidates: [{ content: { parts: [{ text }] }, finishReason: 'STOP' }], usageMetadata: usage });
  if (String(url).includes('anthropic')) return json(200, { type: 'message', stop_reason: 'end_turn', content: [{ type: 'text', text }], usage });
  return json(200, { choices: [{ message: { content: text }, finish_reason: 'stop' }], usage });
};`;

/** Runs an evaluation script; `limits` are the output limits of its requests and `runs` the files it wrote. */
function evaluate(script, args, { rejectThinking = false, usage = {} } = {}) {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'foldnex-eval-budget-'));
  try {
    const log = path.join(out, 'requests.log');
    fs.writeFileSync(log, '');
    const run = spawnSync(process.execPath, [
      '--import', `data:text/javascript,${encodeURIComponent(PRELOAD)}`, path.join(REPO, 'eval', script), '--windows', WINDOW, '--out', out, ...args
    ], {
      encoding: 'utf8',
      env: { ...process.env, ANTHROPIC_API_KEY: 'test-only', GEMINI_API_KEY: 'test-only', OPENAI_API_KEY: 'test-only', STUB: JSON.stringify({ rejectThinking, usage, log }) }
    });
    assert.equal(run.status, 0, run.stderr);
    return {
      output: run.stdout,
      limits: fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(Number),
      runs: fs.readdirSync(out).filter(name => name.endsWith('.json')).map(name => JSON.parse(fs.readFileSync(path.join(out, name), 'utf8')))
    };
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
}

const HAIKU = ['--engine', 'anthropic', '--model', 'claude-haiku-5-5', '--repeats', '1', '--price-in', '0', '--price-out', '10'];

test('the limits named for each attempt of a plan are the ones it sends', async () => {
  const original = globalThis.fetch;
  const tabs = Array.from({ length: 54 }, (_, id) => ({ id, title: `Page ${id}`, url: `https://site-${id}.example/` }));
  try {
    for (const [provider, model, keys] of [
      ['anthropic', 'claude-haiku-5-5', { anthropicApiKey: 'test-only', anthropicModel: 'claude-haiku-5-5' }],
      ['anthropic', 'claude-sonnet-5-6', { anthropicApiKey: 'test-only', anthropicModel: 'claude-sonnet-5-6' }],
      ['anthropic', 'claude-unknown-9', { anthropicApiKey: 'test-only', anthropicModel: 'claude-unknown-9' }],
      ['openai', 'gpt-6', { openaiApiKey: 'test-only', openaiModel: 'gpt-6' }]
    ]) {
      const sent = [];
      globalThis.fetch = async (url, { body }) => {
        const payload = JSON.parse(body);
        sent.push(payload.max_tokens ?? payload.max_completion_tokens);
        return new Response(JSON.stringify({ error: { message: 'thinking and effort are not accepted' } }), { status: 400 });
      };
      await assert.rejects(planWindowWithCloud(tabs, 5, { provider, ...keys }, { recordUsage: false }));
      assert.deepEqual(planAttemptBudgets(provider, model, tabs.length), sent, model);
    }
  } finally {
    globalThis.fetch = original;
  }
});

test('an engine run reserves the cost of each attempt before sending it and keeps what no usage report settles', () => {
  for (const { name, maxCost, usage, limits, output, sentLimit } of [
    { name: 'a limit below the estimate sends nothing', maxCost: '0.025',
      limits: [], output: /estimate for this window 0\.0414 USD/ },
    // The rejected request keeps its reservation; the answer costs what it reports.
    { name: 'a repeat that reports usage', maxCost: '0.05', usage: { input_tokens: 900, output_tokens: 100 },
      limits: [1048, 3096], output: /cost \$0\.01148 /, sentLimit: 3096 },
    { name: 'a repeat that reports no usage', maxCost: '0.05',
      limits: [1048, 3096], output: /cost \$0\.04144 / }
  ]) {
    const run = evaluate('run-engine.mjs', [...HAIKU, '--max-cost', maxCost], { rejectThinking: true, usage });
    assert.deepEqual(run.limits, limits, name);
    assert.match(run.output, output, name);
    if (sentLimit !== undefined) assert.equal(run.runs[0].units[0].requests[0].sent.output_limit, sentLimit, name);
  }
});

test('thinking tokens are counted once, and their share is still reported', () => {
  const prices = ['--repeats', '1', '--price-in', '0', '--price-out', '10'];
  const gemini = evaluate('run-engine.mjs', ['--engine', 'gemini_api', ...prices],
    { usage: { promptTokenCount: 900, candidatesTokenCount: 60, thoughtsTokenCount: 75, totalTokenCount: 1035 } });
  const [unit] = gemini.runs[0].units;
  assert.deepEqual([unit.output_tokens, unit.thinking_tokens], [135, 75]);
  assert.match(gemini.output, /cost \$0\.00135 /);

  const openai = evaluate('run-engine.mjs', ['--engine', 'openai', ...prices], { usage: { prompt_tokens: 900, completion_tokens: 60 } });
  assert.deepEqual([openai.runs[0].units[0].output_tokens, openai.runs[0].units[0].thinking_tokens], [60, null]);
});

test('a provider run checks its limit before the first window and keeps room for a request without usage', () => {
  const plan = ['--price-in', '0', '--price-out', '10', '--repeats', '2'];
  const denied = evaluate('run-provider.mjs', [...plan, '--max-cost', '0.01']);
  assert.deepEqual(denied.limits, []);
  assert.deepEqual(denied.runs, []);
  assert.match(denied.output, /Stopping before window b-move/);

  // 0.02 holds one request of up to 0.01048, and a second one only when the first is known to have cost less.
  const known = evaluate('run-provider.mjs', [...plan, '--max-cost', '0.02'], { usage: { input_tokens: 900, output_tokens: 100 } });
  assert.deepEqual(known.limits, [1048, 1048]);
  assert.deepEqual([known.runs[0].cost_usd, known.runs[0].reserved_usd, known.runs[0].stopped_early], [0.002, 0, false]);
  const unknown = evaluate('run-provider.mjs', [...plan, '--max-cost', '0.02']);
  assert.deepEqual(unknown.limits, [1048]);
  assert.deepEqual([unknown.runs[0].cost_usd, unknown.runs[0].reserved_usd, unknown.runs[0].stopped_early], [0, 0.01048, true]);

  // A stream that ends before it gives its output: the input is counted once, not again in the reservation.
  const half = evaluate('run-provider.mjs', ['--price-in', '10', '--price-out', '0', '--repeats', '1', '--max-cost', '1'], { usage: { input_tokens: 900 } });
  const { cost_usd: cost, reserved_usd: reserved } = half.runs[0];
  const whole = evaluate('run-provider.mjs', ['--price-in', '10', '--price-out', '0', '--repeats', '1', '--max-cost', '1']).runs[0].reserved_usd;
  assert.equal(cost, 0.009);
  assert.ok(Math.abs(cost + reserved - whole) < 1e-9, `${cost} + ${reserved} is not ${whole}`);
});
