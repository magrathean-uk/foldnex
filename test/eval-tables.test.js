// eval/lib.mjs table reading and eval/table-candidates.mjs --report, on made-up files.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeFingerprint, cutDimensions, fixturesSha256, loadModel, loadWindows, toInt8 } from '../eval/lib.mjs';

const SCRIPT = fileURLToPath(new URL('../eval/table-candidates.mjs', import.meta.url));
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'foldnex-tables-'));
after(() => fs.rmSync(ROOT, { recursive: true, force: true }));

/** A model folder with a safetensors file of 2 rows; `extra` names further tensors. */
function writeModel(name, dtype, values, extra = []) {
  const dir = path.join(ROOT, name);
  fs.mkdirSync(dir);
  const data = Buffer.from((dtype === 'I8' ? Int8Array : Float32Array).from(values).buffer);
  const tensor = { dtype, shape: [2, values.length / 2], data_offsets: [0, data.length] };
  const header = Buffer.from(JSON.stringify({ embeddings: tensor, ...Object.fromEntries(extra.map(key => [key, tensor])) }));
  const length = Buffer.alloc(8);
  length.writeBigUInt64LE(BigInt(header.length));
  fs.writeFileSync(path.join(dir, 'model.safetensors'), Buffer.concat([length, header, data]));
  fs.writeFileSync(path.join(dir, 'tokenizer.json'), JSON.stringify({ model: { vocab: { '[UNK]': 0, word: 1 } } }));
  return name;
}

test('an I8 table is read with its exact values and one common scale', () => {
  const values = [127, -128, 1, 0, -3, 5, 7, 64];
  const model = loadModel(ROOT, writeModel('i8', 'I8', values));
  assert.deepEqual([model.rows, model.dim], [2, 4]);
  assert.deepEqual([...model.matrix], values);
  const packed = toInt8(model);
  assert.deepEqual([...packed.q], values);
  assert.deepEqual([...packed.scales], [1, 1]);
});

test('an I8 table with mapping or weights is refused', () => {
  for (const extra of ['mapping', 'weights']) {
    const name = writeModel(`i8-${extra}`, 'I8', [1, 2, 3, 4], [extra]);
    assert.throws(() => loadModel(ROOT, name), new RegExp(`I8 table with ${extra} tensors`));
  }
});

test('a cut table keeps the first dimensions and gets its own row scales', () => {
  const model = loadModel(ROOT, writeModel('i8-cut', 'I8', [2, -4, 127, 0, 10, 5, 0, -127]));
  const cut = cutDimensions(model, 2);
  assert.deepEqual([...cut.matrix], [2, -4, 10, 5]);
  const packed = toInt8(cut);
  assert.deepEqual([...packed.scales], [Math.fround(4 / 127), Math.fround(10 / 127)]);
  assert.deepEqual([...packed.q], [64, -127, 127, 64]);
});

test('F32 reading and toInt8 stay as they were', () => {
  const values = [0.5, -1, 0.25, 0, 0, 0];
  const model = loadModel(ROOT, writeModel('f32', 'F32', values));
  assert.deepEqual([...model.matrix], values);
  assert.equal(model.int8, undefined);
  const packed = toInt8(model);
  assert.deepEqual([...packed.q], [64, -127, 32, 0, 0, 0]);
  assert.deepEqual([...packed.scales], [Math.fround(1 / 127), 0]);
});

// --- --report ------------------------------------------------------------------

const windows = await loadWindows();
const names = Object.keys(windows).sort();
const CODE = codeFingerprint([
  'eval/lib.mjs', 'eval/local-cluster.mjs', 'eval/local-upkeep.mjs', 'eval/scoring.mjs', 'eval/table-candidates.mjs',
  'src/embedder.js', 'src/local-engine.js'
]);

/** A result with the fields that --report reads, every score 0.5. */
function madeUpResult(table) {
  const each = value => Object.fromEntries(names.map(name => [name, value]));
  const scores = () => ({ all: 0.5, withoutPilot: 0.5, withoutMixed: 0.5, mixed: 0.5, perWindow: each(0.5) });
  const choice = () => ({ heldOut: scores(), inSample: { ...scores(), setting: 'idf-wl1-t0.2' }, heldOutSettings: each('idf-wl1-t0.005') });
  const shares = () => [0.1, 0.2, 0.3, 0.5].map(share => ({ share, ...scores() }));
  return {
    kind: 'foldnex-word-table-result',
    table,
    dim: 2,
    fingerprint: { model: ['model.safetensors', 'tokenizer.json', 'config.json'].map(file => ({ file, sha256: 'aa' })), code: { ...CODE }, fixtures: fixturesSha256(windows) },
    protocol: { windows: names, tau: [0.15, 0.2], wideTau: [0.005, 0.15, 0.2], wl: [0, 0.5, 1], theta: ['-Infinity', '0', '0.7'] },
    cluster: { earlier: choice(), wide: choice() },
    upkeep: { heldOut: shares(), heldOutSettings: each('idf-wl1|mean|0') },
    product: {
      tasked: scores(), all: scores(), windows: each({ channel: 'vectors', planLocallyAgrees: true }),
      rechosen: { tasked: scores(), all: scores(), channels: each('vectors'), heldOutTaus: each(0.2) }
    },
    attach: { shipped: shares(), withVectors: { heldOut: shares(), heldOutThetas: each('0') } },
    cost: { bytes: 1, deflatedBytes: 1, parseMs: 1, embedMs: { 100: 1, 500: 1 }, memory: null },
    controls: {}
  };
}

function reportOn(label, files) {
  const dir = path.join(ROOT, label);
  fs.mkdirSync(dir);
  for (const [file, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), typeof content === 'string' ? content : JSON.stringify(content));
  const run = spawnSync(process.execPath, [SCRIPT, '--report', dir], { encoding: 'utf8' });
  return { ...run, dir };
}

test('--report ignores foreign JSON', () => {
  const run = reportOn('foreign', {
    'potion-base-4M.json': madeUpResult('potion-base-4M'),
    'broken.json': '{',
    'list.json': [1],
    'none.json': 'null',
    'other.json': { table: 'potion-base-4M' }
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /ignored[^\n]*broken\.json, list\.json, none\.json, other\.json/);
  const written = JSON.parse(fs.readFileSync(path.join(run.dir, 'report.json'), 'utf8'));
  assert.deepEqual(written.tables.map(result => result.table), ['potion-base-4M']);
  assert.match(fs.readFileSync(path.join(run.dir, 'report.md'), 'utf8'), /lowest 0\.005 \(12 of 12\)/);
});

test('--report refuses results with another fingerprint and names the file', () => {
  const otherCode = madeUpResult('other');
  otherCode.fingerprint.code['src/planner.js'] = 'changed';
  const otherFixtures = madeUpResult('third');
  otherFixtures.fingerprint.fixtures = 'changed';
  const run = reportOn('stale', { 'potion-base-4M.json': madeUpResult('potion-base-4M'), 'other.json': otherCode, 'third.json': otherFixtures });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /other\.json: made with another src\/planner\.js/);
  assert.match(run.stderr, /third\.json: made with another eval\/fixtures/);
  assert.equal(fs.existsSync(path.join(run.dir, 'report.md')), false);
});
