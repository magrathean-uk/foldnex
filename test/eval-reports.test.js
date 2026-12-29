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
import { PLAN_EXAMPLE_NAME, makeUnit, readAnswer } from '../eval/phase1-lib.mjs';
import { writeSummary } from '../eval/provider-summary.mjs';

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
/** The cells of the first table row that starts with `label`, by the names in the table's header. */
function tableRow(markdown, label) {
  const lines = markdown.split('\n');
  const at = lines.findIndex(line => line.startsWith(`| ${label} |`));
  assert.ok(at >= 0, `no row "${label}" in:\n${markdown}`);
  let header = at;
  while (lines[header - 1].startsWith('|')) header--;
  const cells = line => line.slice(2, -2).split(' | ');
  return Object.fromEntries(cells(lines[header]).map((name, i) => [name, cells(lines[at])[i]]));
}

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

const MALFORMED = [7, 'all', { first: 1 }, null, ['1', { toString: 1, valueOf: 1 }, -1, 1.5, null]];

test('a plan with malformed identifiers is recorded and gets no credit for them', () => {
  const tabs = windows['b-move'];
  const answer = { folders: [{ name: 'Good', ids: [0, 1, 1] }, ...MALFORMED.map(ids => ({ name: 'Bad', ids })), null] };
  const facts = readAnswer(answer, tabs);
  assert.deepEqual([facts.groups, facts.left_out, facts.invalid_ids, facts.duplicate_ids], [1, tabs.length - 2, 5, 1]);
  assert.deepEqual(facts.group_sizes, [2, 0, 0, 0, 0, 0, 0]);
});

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

test('the p90 in the Phase 1 table is the calculated one, and "over" only when it falls on a failure', () => inFolder(dir => {
  const small = Object.keys(windows).filter(name => windows[name].length <= 66);
  assert.equal(small.length, 8, 'the bar is judged on eight windows, so on sixteen runs');
  // The fifteenth of the sixteen latencies is the p90: one failure leaves it at 5 seconds, two take it over.
  for (const [model, failures] of [['one-failure', 1], ['two-failures', 2]]) {
    const failed = new Set(small.slice(0, failures));
    save(dir, `${model}.json`, {
      model, mode: 'plan', thinking: 'off', plan_example_name: PLAN_EXAMPLE_NAME,
      units: [0, 1].flatMap(repeat => Object.keys(windows).map(name => recorded(name, repeat, { failed: repeat === 1 && failed.has(name), wall: 5000 })))
    });
  }
  runScript('report-phase1.mjs', [dir]);
  const rows = readJson(dir, 'report.json').rows;
  const shown = rows.map(row => {
    const cells = tableRow(read(dir, 'report.md'), row.label);
    return [row.id.split('|')[0], row.latency.bar.p90, cells['p90, up to 66 tabs'], cells.Bar];
  });
  assert.deepEqual(shown, [
    ['one-failure', 5000, '5.00 s', 'meets'],
    ['two-failures', null, 'over (a failure)', 'misses (p90 over budget)']
  ]);
}));

test('the provider summary keeps tiers and engines apart and shows an unknown price', () => inFolder(dir => {
  const run = (fields, costs) => ({ mode: 'plan', thinking: 'default', effort: 'none', ...fields, units: costs.map((cost, repeat) => recorded('b-move', repeat, { cost })) });
  save(dir, 'a.json', run({ engine: 'openai', model: 'example-1', priority: 'on' }, [null, null]));
  save(dir, 'b.json', run({ engine: 'openai', model: 'example-1', priority: 'off' }, [0.02, null]));
  save(dir, 'c.json', run({ engine: 'openrouter', model: 'example-1' }, [0.02, 0.04]));
  save(dir, 'd.json', run({ model: 'example-1', thinking: 'off', effort: null }, [0, 0]));
  writeSummary(dir);
  const rows = read(dir, 'summary.md').split('\n## ')[0].split('\n').filter(line => /^\| .*example-1 /.test(line)).map(line => line.split(' | '));
  assert.deepEqual(rows.map(cells => [cells[0], cells[2], cells[3], cells[9]]), [
    ['| example-1', 'off', '2', '0.00000'],
    ['| openai example-1', 'default / effort none / priority off', '2', '0.02000 (1 of 2 known)'],
    ['| openai example-1', 'default / effort none / priority on', '2', 'n/a'],
    ['| openrouter example-1', 'default / effort none', '2', '0.03000']
  ]);
}));

test('upkeep recommends no threshold until two windows have a plan for every share', () => inFolder(dir => {
  runScript('run-upkeep-plans.mjs', ['--stub', '--windows', 'b-move,b-shop', '--out', dir]);
  const report = keep => {
    const run = readJson(dir, 'upkeep-stub.json');
    const out = path.join(dir, 'report');
    fs.mkdirSync(path.join(dir, 'part'), { recursive: true });
    save(path.join(dir, 'part'), 'run.json', { ...run, units: run.units.filter(keep) });
    runScript('upkeep-unseen.mjs', [path.join(dir, 'part'), '--out', out]);
    return { json: readJson(out, 'report.json'), markdown: read(out, 'report.md') };
  };

  const complete = report(() => true);
  for (const decision of Object.values(complete.json.decisions)) {
    assert.equal(decision.windows, 2);
    assert.notEqual(decision.modal_theta, null);
  }
  assert.match(complete.markdown, /Most-chosen threshold/);

  for (const [keep, sentence] of [
    [unit => unit.window === 'b-move' || unit.share !== 0.5, /no threshold is recommended\. 1 of 2 windows has a plan for every share/],
    [unit => unit.share !== 0.5, /no threshold is recommended\. 0 of 2 windows have a plan for every share/]
  ]) {
    const { json, markdown } = report(keep);
    assert.ok(Object.keys(json.decisions).length);
    for (const decision of Object.values(json.decisions)) {
      assert.equal(decision.modal_theta, null);
      assert.match(decision.sentence, sentence);
    }
    assert.match(markdown, sentence);
    assert.doesNotMatch(markdown, /Most-chosen threshold|is chosen in|worth a request/);
  }

  // Nobody measured the share of 50%, so its row holds no figure. A score of 0 would be one.
  const { json, markdown } = report(unit => unit.share !== 0.5);
  assert.equal(json.reference.at(-1).left_out.all, null);
  assert.deepEqual(Object.values(tableRow(markdown, '50%')).slice(1), ['- / -', '- / -', '- / -', '-']);
}));
