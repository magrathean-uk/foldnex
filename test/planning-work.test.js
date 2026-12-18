// Issue #18: a valid provider plan must not pay for the local result it
// replaces, and the local clustering holds one similarity matrix, not two.
// Work is counted in typed-array bytes, never in wall time, so load cannot
// change the outcome. The other paths keep their local result and outcome.
import assert from 'node:assert/strict';
import test from 'node:test';

import { clusterTabs } from '../src/local-engine.js';
import { applyPlanOffer, executeTabGrouping, getPlanOffer } from '../src/grouper.js';

import { installBrowser, installProvider, makeTabs, membership, OPENAI, waitFor } from './plan-harness.js';

const OFFLINE = { provider: 'offline', groupingStrategy: 'task' };
const SITE = { provider: 'offline', groupingStrategy: 'site' };

/** Bytes of Float64Array created while `work` runs (the similarity matrices). */
async function float64Bytes(work) {
  const Original = globalThis.Float64Array;
  let bytes = 0;
  globalThis.Float64Array = new Proxy(Original, {
    construct(target, args) {
      const made = Reflect.construct(target, args);
      bytes += made.byteLength;
      return made;
    },
    get(target, key) {
      if (key === 'from') return (...args) => { const made = target.from(...args); bytes += made.byteLength; return made; };
      return Reflect.get(target, key);
    }
  });
  try {
    const value = await work();
    return { bytes, value };
  } finally {
    globalThis.Float64Array = Original;
  }
}

const matrixBytes = count => 8 * count * count;

function windowOf(count, startId) {
  return makeTabs(startId, startId * 100, { count });
}

test('clustering holds a single n*n matrix per pass, not a copy of it', () => {
  const tabs = windowOf(120, 601);
  return float64Bytes(() => clusterTabs(tabs)).then(({ bytes, value }) => {
    assert.ok(value.groups.length > 0);
    // One matrix, plus per-tab vectors of length n. A copy would add another n*n.
    assert.ok(bytes >= matrixBytes(tabs.length), 'the matrix is built');
    assert.ok(bytes < 1.5 * matrixBytes(tabs.length), `float64 bytes ${bytes} for ${tabs.length} tabs`);
  });
});

test('a valid provider plan does no local clustering; every other path still does', async () => {
  const count = 120;
  const cases = [];
  for (const [name, settings, provider, expectLocal] of [
    ['valid plan', OPENAI, {}, false],
    ['provider failed', OPENAI, { status: 500 }, true],
    ['unusable plan', OPENAI, { raw: '{"folders":[]}' }, true],
    ['review-only plan', OPENAI, { answer: rows => ({ folders: [{ name: 'Review Later', ids: rows.map(row => row[0]) }] }) }, true],
    ['offline', OFFLINE, null, true]
  ]) {
    const windowId = 610 + cases.length;
    installBrowser(windowOf(count, windowId));
    const stub = provider ? installProvider(provider) : null;
    try {
      const { bytes, value } = await float64Bytes(() => executeTabGrouping(windowId, settings));
      cases.push({ name, bytes, result: value });
      if (expectLocal) assert.ok(bytes >= matrixBytes(count), `${name}: local clustering ran`);
      else assert.ok(bytes < matrixBytes(count) / 4, `${name}: no local matrix (${bytes} bytes)`);
    } finally {
      stub?.restore();
    }
  }
  const by = Object.fromEntries(cases.map(item => [item.name, item.result]));
  assert.equal(by['valid plan'].source, 'cloud-plan');
  assert.equal(by['valid plan'].fallbackUsed, false);
  assert.deepEqual(by['valid plan'].groups.map(group => group.name).sort(), ['Japan Holiday', 'Side Project']);
  assert.equal(by['valid plan'].localEmbedding, null);
  assert.equal(by['provider failed'].source, 'offline-fallback');
  assert.equal(by['provider failed'].fallbackUsed, true);
  assert.equal(by['unusable plan'].source, 'offline-fallback');
  assert.equal(by['unusable plan'].fallbackUsed, true);
  assert.equal(by['review-only plan'].planReviewOnly, true);
  assert.equal(by['review-only plan'].fallbackUsed, false);
});

test('the fallback, unusable and review-only results are the offline result for the same window', async () => {
  const count = 40;
  const outcomes = {};
  for (const [name, settings, provider] of [
    ['offline', OFFLINE, null],
    ['failed', OPENAI, { status: 500 }],
    ['unusable', OPENAI, { raw: '{"folders":[]}' }],
    ['review-only', OPENAI, { answer: rows => ({ folders: [{ name: 'Review Later', ids: rows.map(row => row[0]) }] }) }]
  ]) {
    // The same tab ids and titles each time: only the path differs.
    const windowId = 630 + Object.keys(outcomes).length;
    installBrowser(makeTabs(windowId, 63000, { count }).map(tab => ({ ...tab, windowId })));
    const stub = provider ? installProvider(provider) : null;
    try {
      const result = await executeTabGrouping(windowId, settings);
      outcomes[name] = result;
    } finally {
      stub?.restore();
    }
  }
  const shape = result => result.groups.map(group => ({ name: group.name, ids: [...group.tabIds].sort((a, b) => a - b) }));
  for (const name of ['failed', 'unusable', 'review-only']) {
    assert.deepEqual(shape(outcomes[name]), shape(outcomes.offline), `${name} keeps the offline membership, names and order`);
    assert.deepEqual(outcomes[name].unplacedTabIds, outcomes.offline.unplacedTabIds);
  }
  assert.equal(outcomes.offline.fallbackUsed, false);
  assert.equal(outcomes.failed.fallbackUsed, true);
});

test('site mode never builds the planning matrix', async () => {
  installBrowser(windowOf(60, 640));
  const { bytes, value } = await float64Bytes(() => executeTabGrouping(640, SITE));
  assert.equal(value.success, true);
  assert.ok(bytes < matrixBytes(60) / 4);
});

test('a late plan keeps its local result, and Apply stays the user\'s decision', async () => {
  const windowId = 650;
  const tabs = windowOf(30, windowId);
  const { calls } = installBrowser(tabs);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const provider = installProvider({ gate });
  try {
    const { bytes, value: first } = await float64Bytes(() => executeTabGrouping(windowId, OPENAI, { budgetMs: 300 }));
    assert.equal(first.source, 'plan-pending');
    assert.ok(first.groups.length > 0, 'the local groups are placed while the plan is late');
    assert.ok(bytes >= matrixBytes(30), 'the late path still builds its local result');
    const placed = calls.group.length;
    release();
    assert.ok(await waitFor(async () => Boolean(await getPlanOffer(windowId))));
    assert.equal(calls.group.length, placed, 'nothing is applied until the user says so');
    const applied = await applyPlanOffer(windowId, OPENAI);
    assert.equal(applied.success, true);
    assert.equal(applied.source, 'plan-offer');
    assert.equal(membership(applied.groups).length, 2);
  } finally {
    provider.restore();
  }
});
