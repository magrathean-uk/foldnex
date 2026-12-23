import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { exportedNames, staticImports } from '../eval/check-imports.mjs';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Separate processes: the scripts start on load and end with process.exit. No key is passed on.
function runScript(name, args = []) {
  const { ANTHROPIC_API_KEY, ...env } = process.env;
  const run = spawnSync(process.execPath, [path.join(REPO, 'eval', name), ...args], { env, encoding: 'utf8' });
  return { status: run.status, output: `${run.stdout}\n${run.stderr}` };
}

test('the evaluation windows are valid and hold no name from the example in the plan prompt', () => {
  const run = runScript('check.mjs');
  assert.equal(run.status, 0, run.output);
});

test('every live evaluation script imports only names that its modules export', () => {
  const run = runScript('check-imports.mjs');
  assert.equal(run.status, 0, run.output);
});

test('the import check reads the import and export forms the code uses', () => {
  assert.deepEqual(staticImports([
    "import fs from 'node:fs';",
    "import { one, two as other } from './a.js';",
    'import {',
    '  three,',
    '  four',
    "} from './b.js';",
    "import * as all from './c.js';",
    "export { five } from './d.js';",
    "const late = await import('./e.js');"
  ].join('\n')), [
    { specifier: 'node:fs', names: [] },
    { specifier: './a.js', names: ['one', 'two'] },
    { specifier: './b.js', names: ['three', 'four'] },
    { specifier: './c.js', names: [] },
    { specifier: './d.js', names: ['five'] }
  ]);
  assert.deepEqual([...exportedNames([
    "export const HOST = 'https://example.com/*';",
    'export async function load() {}',
    'export function read() {}',
    'function hidden() {}',
    'export { hidden as shown, plain };'
  ].join('\n'))], ['HOST', 'load', 'read', 'shown', 'plain']);
});

test('the paid provider script refuses a limit that cannot hold before it looks for a key', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'foldnex-run-provider-'));
  try {
    for (const amount of ['$2', '2,50', '0']) {
      const run = runScript('run-provider.mjs', ['--max-cost', amount, '--out', out]);
      assert.equal(run.status, 1, run.output);
      assert.match(run.output, /--max-cost must be a positive number of USD/);
    }
    const unpriced = runScript('run-provider.mjs', ['--model', 'claude-example-1', '--out', out]);
    assert.equal(unpriced.status, 1, unpriced.output);
    assert.match(unpriced.output, /No price for claude-example-1/);
    assert.deepEqual(fs.readdirSync(out), [], 'nothing was run');
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});
