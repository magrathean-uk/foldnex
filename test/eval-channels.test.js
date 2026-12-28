import assert from 'node:assert/strict';
import test from 'node:test';

import { createChannelScorer } from '../eval/local-channels.mjs';
import { buildWindow } from '../eval/lib.mjs';

const TAUS = [0.2, 0.5, 0.8];
const THETAS = [-Infinity, 0.3, 0.7];
const SHARES = [0.2, 0.5];
const SEEDS = 3;
const REPRESENTATIONS = 3;
const SWITCHES = 4; // idf and centring, each on or off

const WORDS = ['oak', 'pine', 'lamp', 'desk', 'soup', 'bread', 'guide', 'shop'];

/** A word table small enough to read: one row for each word, unlike for each `salt`. */
function table(salt) {
  const dim = 4;
  const matrix = Float32Array.from({ length: WORDS.length * dim }, (_, i) => Math.sin((i + 1) * salt));
  return { rows: WORDS.length, dim, matrix, vocab: new Map(WORDS.map((word, id) => [word, id])) };
}

const row = (title, path, task) => [title, `https://${path}.example.com/`, 'other', task];
const windows = {
  first: buildWindow([
    row('Oak pine guide', 'oak', 'trees'), row('Pine shop', 'pine', 'trees'), row('Oak guide', 'guide', 'trees'),
    row('Lamp desk shop', 'lamp', 'office'), row('Desk guide', 'desk', 'office'), row('Lamp shop', 'shop', 'office')
  ], 1),
  second: buildWindow([
    row('Soup bread guide', 'soup', 'food'), row('Bread shop', 'bread', 'food'), row('Soup guide', 'guide', 'food'),
    row('Pine desk', 'pine', 'office'), row('Desk lamp guide', 'desk', 'office'), row('Oak shop', 'oak', null)
  ], 2)
};
const models = { small: table(1.7), large: table(2.3) };
const newScorer = () => createChannelScorer({ windows, models, shares: SHARES, seeds: SEEDS });

const channel = (model, wls, extra = {}) => ({ id: `${model}-${wls}`, model, wls, taus: TAUS, thetas: THETAS, ...extra });
const dense = channel('small', [0]);
const blend = channel('small', [0, 0.5, 1]);

/** What `weights` blend weights cost over both windows when nothing is reused. */
const cost = weights => ({
  cluster: 2 * SWITCHES * weights * TAUS.length,
  upkeep: 2 * SWITCHES * weights * REPRESENTATIONS * THETAS.length * SHARES.length * SEEDS
});

/** Settings from best to worst mean over the windows; equal ones stay in the order of the grid, which decides a tie. */
const ranking = configs => configs
  .map(({ key, perWindow }) => {
    const values = Object.values(perWindow).flat();
    return { key, mean: values.reduce((sum, value) => sum + value, 0) / values.length };
  })
  .sort((a, b) => b.mean - a.mean)
  .map(({ key }) => key);

test('the blend reuses the zero-weight scores of the dense channel and scores only the other weights', () => {
  const alone = newScorer();
  const expected = alone.score(blend);
  assert.deepEqual(alone.calls, cost(3), 'without a dense channel before it, all three weights are scored');

  const shared = newScorer();
  shared.score(dense);
  assert.deepEqual(shared.calls, cost(1));
  const actual = shared.score(blend);
  assert.deepEqual(shared.calls, cost(3), 'four weights in the two channels, three scored');

  assert.deepEqual(actual, expected);
  assert.deepEqual(ranking(actual.cluster), ranking(expected.cluster));
  assert.deepEqual(ranking(actual.upkeep), ranking(expected.upkeep));
});

test('the reused scores are those of the zero weight, and a non-zero weight scores differently', () => {
  const scorer = newScorer();
  const baseline = scorer.score(dense);
  const all = scorer.score(blend);
  for (const kind of ['cluster', 'upkeep']) {
    const of = weight => all[kind].filter(({ key }) => key.split(/-t|\|/)[0].endsWith(`-wl${weight}`));
    assert.ok(of(0).length && of(1).length);
    assert.deepEqual(of(0), baseline[kind]);
    const perWindow = weight => of(weight).map(config => config.perWindow);
    assert.notDeepEqual(perWindow(1), perWindow(0));
  }
});

test('a non-zero weight is scored again each time', () => {
  const weighted = channel('small', [0.5]);
  const scorer = newScorer();
  const once = scorer.score(weighted);
  assert.deepEqual(scorer.score(weighted), once);
  assert.deepEqual(scorer.calls, cost(2));
});

test('two models do not share a baseline', () => {
  const scorer = newScorer();
  const small = scorer.score(dense);
  const large = scorer.score(channel('large', [0]));
  assert.deepEqual(scorer.calls, cost(2));
  assert.notDeepEqual(large, small);
  assert.deepEqual(large, newScorer().score(channel('large', [0])));
});

test('a channel with its own thresholds scores only those it adds', () => {
  const wider = { taus: [0.1, ...TAUS], thetas: [...THETAS, 0.9] };
  const scorer = newScorer();
  scorer.score(dense);
  const before = { ...scorer.calls };
  const actual = scorer.score(channel('small', [0], wider));
  assert.equal(scorer.calls.cluster - before.cluster, 2 * SWITCHES);
  assert.equal(scorer.calls.upkeep - before.upkeep, 2 * SWITCHES * REPRESENTATIONS * SHARES.length * SEEDS);
  assert.deepEqual(actual, newScorer().score(channel('small', [0], wider)));
});
