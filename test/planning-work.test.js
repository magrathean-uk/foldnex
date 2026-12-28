// Issue #18: a valid provider plan must not pay for the local result it
// replaces, and the local clustering holds one similarity matrix, not two.
// Work is counted in typed-array bytes, never in wall time, so load cannot
// change the outcome. The other paths keep their local result and outcome.
import assert from 'node:assert/strict';
import test from 'node:test';

import { fingerprintTab, tabSetSignature } from '../src/cache-engine.js';
import { clusterTabs, planLocally } from '../src/local-engine.js';
import { applyPlanOffer, executeTabGrouping, getPlanOffer, ungroupAllTabs } from '../src/grouper.js';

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

/** How often `work` calls `object[name]`. */
async function callsOf(object, name, work) {
  const original = object[name];
  let calls = 0;
  object[name] = function (...args) { calls++; return original.apply(this, args); };
  try {
    return { value: await work(), calls };
  } finally {
    object[name] = original;
  }
}

const digestsOf = work => callsOf(Object.getPrototypeOf(crypto.subtle), 'digest', work);

test('a cleanup digests the title and address of a tab once for each use, at 100 and at 1,000 tabs', async () => {
  for (const count of [100, 1000]) {
    const windowId = 660 + count;
    installBrowser(windowOf(count, windowId));
    const local = await digestsOf(() => executeTabGrouping(windowId, OFFLINE));
    assert.equal(local.value.source, 'offline');
    // For the remembered strip and the exact result.
    assert.ok(local.calls >= 2 * count && local.calls <= 2 * count + 5, `offline: ${local.calls} for ${count} tabs`);

    installBrowser(windowOf(count, windowId));
    const provider = installProvider();
    try {
      for (const source of ['cloud-plan', 'exact-cache']) {
        const { calls, value } = await digestsOf(() => executeTabGrouping(windowId, OPENAI));
        assert.equal(value.source, source);
        // The late plan's address, and the address and title of a placement, are digests of their own.
        assert.ok(calls <= 5 * count + 10, `${source}: ${calls} for ${count} tabs`);
      }
    } finally {
      provider.restore();
    }
  }
});

test('another title or address of the same tab is digested anew', async () => {
  const [tab] = windowOf(1, 671);
  const read = async item => [await fingerprintTab(item), await tabSetSignature([item]), await tabSetSignature([item], { titles: true })];
  const seen = [];
  const same = async () => {
    const values = await read(tab);
    assert.deepEqual(values, await read({ ...tab }), 'as for a tab read afresh');
    seen.push(values);
  };
  await same();
  tab.title = 'Sourdough starter hydration';
  await same();
  tab.url = 'https://www.other.example/page';
  await same();
  tab.pendingUrl = 'https://www.next.example/page';
  await same();
  const [first, titled, moved, leaving] = seen;
  assert.deepEqual(titled.map((value, index) => value === first[index]), [false, true, false], 'the address alone does not count titles');
  assert.ok(moved.every((value, index) => value !== titled[index]));
  assert.deepEqual(leaving.map((value, index) => value === moved[index]), [true, false, false]);
});

test('a local plan reads the words of each title once, with the groups that clustering gives', async () => {
  for (const count of [100, 1000]) {
    const tabs = windowOf(count, 680);
    const cluster = await callsOf(Intl.Segmenter.prototype, 'segment', () => clusterTabs(tabs));
    assert.equal(cluster.calls, count);
    const plan = await callsOf(Intl.Segmenter.prototype, 'segment', () => planLocally(tabs));
    // Once for its tokens, and at most once more for the category in a group's name.
    assert.ok(plan.calls <= 2 * count, `${plan.calls} for ${count} tabs`);
    const members = groups => groups.map(group => group.tabIds.join()).sort();
    assert.deepEqual(members(plan.value.groups.filter(group => group.kind === 'folder')), members(cluster.value.groups));
  }
});

test('Ungroup counts the groups in one pass, also for the answer when the last read fails', async t => {
  t.mock.method(console, 'warn', () => {});
  const count = 1000;
  const tabs = windowOf(count, 690);
  installBrowser(tabs);
  tabs.forEach((tab, index) => { tab.groupId = index % 10 === 9 ? -1 : 100 + index % 7; });
  const { calls, value } = await callsOf(Array.prototype, 'includes', () => ungroupAllTabs(690));
  assert.deepEqual([value.ungroupedCount, value.remainingGroups, value.outcome], [900, 0, 'complete']);
  assert.ok(calls < 20, `${calls} searches of the tab list`);

  const few = windowOf(6, 691);
  installBrowser(few);
  few.forEach((tab, index) => { tab.groupId = [100, 100, 101, 102, 102, -1][index]; });
  chrome.tabs.ungroup = async () => {
    chrome.tabs.query = async () => { throw new Error('Synthetic read failure'); };
    throw new Error('Synthetic refusal');
  };
  const failed = await ungroupAllTabs(691);
  assert.deepEqual([failed.attempted, failed.failed, failed.remainingGroups, failed.outcome], [5, 5, 3, 'failed']);
});
