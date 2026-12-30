// The evaluation reports, built from small recordings made here. The one script that asks a model gets a
// stand-in for fetch before it starts, so no provider is ever called.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { loadWindows } from '../eval/lib.mjs';
import { PLAN_EXAMPLE_NAME, makeUnit } from '../eval/phase1-lib.mjs';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const windows = await loadWindows();

function inFolder(work) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foldnex-eval-reports-'));
  try { return work(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function runScript(name, args, { preload, env = {} } = {}) {
  const { ANTHROPIC_API_KEY, ...rest } = process.env;
  const load = preload ? ['--import', `data:text/javascript,${encodeURIComponent(preload)}`] : [];
  const run = spawnSync(process.execPath, [...load, path.join(REPO, 'eval', name), ...args], { env: { ...rest, ...env }, encoding: 'utf8' });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  return run.stdout;
}

const read = (dir, name) => fs.readFileSync(path.join(dir, name), 'utf8');
const readJson = (dir, name) => JSON.parse(read(dir, name));
const save = (dir, name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
/** The gold tasks of a window as a plan. */
function goldPlan(tabs) {
  const folders = new Map();
  tabs.forEach((tab, ordinal) => {
    if (!tab.task) return;
    if (!folders.has(tab.task)) folders.set(tab.task, []);
    folders.get(tab.task).push(ordinal);
  });
  return { folders: [...folders].map(([name, ids]) => ({ name, ids })) };
}

/** A recorded unit as the runners write it. */
function recorded(window, repeat, { answer = goldPlan(windows[window]), failed = false, wall = 2000, cost = 0.01 } = {}) {
  const { _assignment, ...unit } = makeUnit({
    window, repeat, tabs: windows[window], answer: failed ? null : answer, failed, wall_ms: wall,
    input_tokens: 900, output_tokens: 100, thinking_tokens: 0, cost_usd: cost,
    request: { ok: !failed, error: failed ? 'HTTP 500' : null, sent: { note: 'test' } }
  });
  return unit;
}

const PRELOAD = `
let request = 0;
globalThis.fetch = async () => {
  const ids = request++ ? [0, 1, 2] : 7;
  const events = [
    { type: 'message_start', message: { usage: { input_tokens: 900 } } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: JSON.stringify({ folders: [{ name: 'Moving', ids }] }) } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 100 } }
  ];
  return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\\n\\n').join(''));
};`;

test('a standalone run survives a malformed plan and names the wording it sent; an older file stays readable', () => inFolder(dir => {
  runScript('run-provider.mjs', ['--windows', 'b-move,b-shop', '--out', dir], { preload: PRELOAD, env: { ANTHROPIC_API_KEY: 'test-only' } });
  const [file] = fs.readdirSync(dir).filter(name => name.endsWith('.json'));
  const run = readJson(dir, file);
  assert.deepEqual(run.units.map(unit => [unit.window, unit.failed, unit.groups]), [['b-move', false, 0], ['b-shop', false, 1]]);
  assert.deepEqual([run, ...run.units].map(item => item.plan_example_name), Array(3).fill(PLAN_EXAMPLE_NAME));

  runScript('report-phase1.mjs', [dir]);
  assert.deepEqual([readJson(dir, 'report.json').rows[0].pilotWording, readJson(dir, 'report.json').rows[0].bar.reason], [false, 'partial: 2 of 12 windows']);

  // The recordings of Phase 0 hold no example name: they used the pilot wording.
  delete run.plan_example_name;
  run.units.forEach(unit => delete unit.plan_example_name);
  save(dir, file, run);
  runScript('report-phase1.mjs', [dir]);
  const [old] = readJson(dir, 'report.json').rows;
  assert.deepEqual([old.pilotWording, old.units], [true, 2]);
  assert.match(old.bar.reason, /pilot wording/);
}));
