// What a run of the evaluation scripts may do: send nothing for a command line that can be read in two ways,
// keep its recording apart from another run's, read the answer stream and leave no scratch files behind.
// A stand-in for fetch is loaded before a script starts, so no provider is ever called.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { refCheck } from '../eval/local-refcheck.mjs';
import { requestMessage } from '../eval/provider-claude.mjs';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLAN = '{"folders":[{"name":"Moving","ids":[0,1,2]}]}';
const EVENTS = [
  { type: 'message_start', message: { usage: { input_tokens: 40, output_tokens: 1 } } },
  { type: 'content_block_delta', delta: { type: 'text_delta', text: PLAN } },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 12 } }
];
const streamText = lineEnd => EVENTS.map(event => `event: ${event.type}${lineEnd}data: ${JSON.stringify(event)}${lineEnd}${lineEnd}`).join('');

// Runs in the script's own process: every run starts in the same second, and each request adds a line to the log.
const PRELOAD = `
import fs from 'node:fs';
const RealDate = Date;
globalThis.Date = class extends RealDate { constructor(...args) { super(...(args.length ? args : ['2026-11-22T18:15:43.000Z'])); } };
globalThis.fetch = async () => {
  fs.appendFileSync(process.env.REQUEST_LOG, 'request\\n');
  return new Response(${JSON.stringify(streamText('\n'))});
};`;

function withFolder(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foldnex-eval-runs-'));
  try { return run(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** Runs a script in `dir`; {status, output, requests} (requests: how many it sent). */
function evaluate(dir, script, args) {
  const log = path.join(dir, 'requests.log');
  fs.writeFileSync(log, '');
  const run = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(PRELOAD)}`, path.join(REPO, 'eval', script), ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...process.env, ANTHROPIC_API_KEY: 'test-only', REQUEST_LOG: log }
  });
  return { status: run.status, output: `${run.stdout}\n${run.stderr}`, requests: fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length };
}

const ENGINE = ['--engine', 'anthropic', '--windows', 'b-move'];
const AMBIGUOUS = [
  ['run-provider.mjs', ['--windows', 'b-move', '--out', '--summary-only'], /--out needs a value/],
  ['run-provider.mjs', ['--windows', 'b-move', '--out', 'runs', '--model'], /--model needs a value/],
  ['run-provider.mjs', ['--windows', 'b-move', '--out', 'runs', '--price-in', '', '--price-out', ''], /--price-in needs a value/],
  ['run-provider.mjs', ['--windows', 'b-move', '--out', 'runs', '--max-cost', '1', '--max-cost', '2'], /--max-cost is given twice/],
  ['run-provider.mjs', ['--windows', 'b-move', '--out', 'runs', 'toString', 'x'], /Unknown option toString/],
  ['run-provider.mjs', ['--windows', 'b-move,b-move', '--out', 'runs'], /--windows names b-move twice/],
  ['run-provider.mjs', ['--windows', 'b-move', '--out', 'runs', '--repeats', '2x'], /--repeats must be a whole number/],
  ['run-provider.mjs', ['--windows', 'b-move', '--out', 'runs', '--repeats', '0'], /--repeats must be a whole number/],
  ['run-provider.mjs', ['--windows', 'b-move', '--out', 'runs', '--matrix', '--summary-only'], /--summary-only sends nothing and --matrix does/],
  ['run-provider.mjs', ['--windows', 'b-move', '--out', 'runs', '--matrix', '--model', 'claude-haiku-5-5'], /--model does not apply to --matrix/],
  ['run-engine.mjs', [...ENGINE, '--out', '--stub'], /--out needs a value/],
  ['run-engine.mjs', [...ENGINE, '--out', 'runs', '--model', '--help'], /--model needs a value/],
  ['run-engine.mjs', [...ENGINE, '--out', 'runs', '--model', '-h'], /--model needs a value/],
  ['run-engine.mjs', [...ENGINE, '--out', 'runs', '--engine', 'openai'], /--engine is given twice/],
  ['run-engine.mjs', [...ENGINE, '--out', 'runs', '--repeats', '1.5'], /--repeats must be a whole number/],
  ['run-upkeep-plans.mjs', ['--windows', 'b-move', '--out', '--dry-run'], /--out needs a value/],
  ['run-upkeep-plans.mjs', ['--windows', 'b-move', '--windows', 'b-expat', '--out', 'runs'], /--windows is given twice/]
];

test('an ambiguous command line stops a paid script before it sends a request', () => {
  for (const [script, args, message] of AMBIGUOUS) {
    withFolder(dir => {
      const run = evaluate(dir, script, args);
      const line = `${script} ${args.join(' ')}`;
      assert.equal(run.requests, 0, line);
      assert.equal(run.status, 1, line);
      assert.match(run.output, message, line);
      assert.deepEqual(fs.readdirSync(dir, { recursive: true }).filter(name => name.endsWith('.json')), [], `${line}: nothing is recorded`);
    });
  }
});

test('runs that start in the same second write different files', () => {
  for (const [script, args, filesPerRun] of [
    ['run-provider.mjs', [], 1],
    ['run-provider.mjs', ['--matrix', '--repeats', '1'], 5],
    ['run-engine.mjs', ['--engine', 'groq', '--stub', '--repeats', '1'], 1],
    ['run-upkeep-plans.mjs', [], 1],
    ['run-upkeep-plans.mjs', ['--stub'], 1]
  ]) {
    withFolder(dir => {
      const recordings = () => fs.readdirSync(path.join(dir, 'runs')).filter(name => name.endsWith('.json'));
      for (const run of [1, 2]) {
        const { status, output } = evaluate(dir, script, ['--windows', 'b-move', '--out', 'runs', ...args]);
        assert.equal(status, 0, output);
        assert.equal(recordings().length, run * filesPerRun, `${script} ${args.join(' ')}: ${recordings().join(', ')}`);
      }
      for (const name of recordings()) assert.match(name, /^upkeep-stub\.json$|_2026-11-22T18-15-43-[0-9a-f]{8}\.json$/);
    });
  }
});

test('the Claude stream reader accepts each line ending, wherever the stream is cut', async () => {
  const original = { fetch: globalThis.fetch, key: process.env.ANTHROPIC_API_KEY };
  process.env.ANTHROPIC_API_KEY = 'test-only';
  try {
    for (const lineEnd of ['\n', '\r\n', '\r']) {
      const bytes = new TextEncoder().encode(streamText(lineEnd));
      for (const size of [bytes.length, 7, 1]) {
        globalThis.fetch = async () => new Response(new ReadableStream({
          start(controller) {
            for (let at = 0; at < bytes.length; at += size) controller.enqueue(bytes.slice(at, at + size));
            controller.close();
          }
        }));
        const record = await requestMessage({ model: 'claude-haiku-5-5', system: 's', user: 'u', schema: {}, maxTokens: 10, thinking: 'off', effort: '' });
        const label = `${JSON.stringify(lineEnd)} in pieces of ${size}`;
        assert.equal(record.ok, true, `${label}: ${record.error}`);
        assert.equal(record.text, PLAN, label);
        assert.deepEqual([record.input_tokens, record.output_tokens], [40, 12], label);
      }
    }
  } finally {
    globalThis.fetch = original.fetch;
    if (original.key === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = original.key;
  }
});

test('the reference check removes its scratch directory when Python or its JSON fails', () => {
  withFolder(dir => {
    const scratch = path.join(dir, 'scratch');
    fs.mkdirSync(scratch);
    const original = process.env.TMPDIR;
    process.env.TMPDIR = scratch;
    try {
      // $5 is the file that the reference writes; ".used" keeps its path, which shows that a scratch directory was made.
      for (const [name, ending, error] of [
        ['python-fails', 'exit 3', { status: 3 }],
        ['json-is-cut-off', `printf '{"_ids": [' > "$5"`, { name: 'SyntaxError' }],
        ['json-is-missing', 'exit 0', { code: 'ENOENT' }]
      ]) {
        const python = path.join(dir, name);
        fs.writeFileSync(python, `#!/bin/sh\nprintf '%s' "$5" > "$0.used"\n${ending}\n`, { mode: 0o755 });
        assert.throws(() => refCheck(path.join(dir, 'models'), python), error, name);
        assert.ok(fs.readFileSync(`${python}.used`, 'utf8').startsWith(scratch), name);
        assert.deepEqual(fs.readdirSync(scratch), [], name);
      }
    } finally {
      if (original === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = original;
    }
  });
});
