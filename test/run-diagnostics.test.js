import assert from 'node:assert/strict';
import test from 'node:test';

import { applyPlanOffer, executeTabGrouping, scrubRunRecordNames } from '../src/grouper.js';

import { installBrowser, installProvider, makeArea, makeTabs, OPENAI, waitFor } from './plan-harness.js';

const names = ['Side Project', 'Japan Holiday'];

function noNames(value) {
  const stored = JSON.stringify(value);
  for (const name of names) assert.ok(!stored.includes(name), `${name} must not be stored`);
}

test('a cleanup run record keeps group sizes and no names', async () => {
  installBrowser(makeTabs(901, 90100));
  const provider = installProvider();
  try {
    await executeTabGrouping(901, OPENAI);
    const { foldnex_last_run: run, foldnex_run_history_v1: history } = await chrome.storage.local.get(['foldnex_last_run', 'foldnex_run_history_v1']);
    assert.deepEqual(run.groups.map(group => Object.keys(group)), [['size'], ['size']]);
    assert.ok(run.groups.every(group => group.size > 0));
    noNames(run);
    noNames(history);
  } finally {
    provider.restore();
  }
});

test('a late-plan run record keeps group sizes and no names', async () => {
  installBrowser(makeTabs(902, 90200));
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const provider = installProvider({ gate });
  try {
    let offered = false;
    await executeTabGrouping(902, OPENAI, { budgetMs: 300, onPlanOffer: () => { offered = true; } });
    release();
    assert.ok(await waitFor(() => offered));
    const applied = await applyPlanOffer(902, OPENAI);
    assert.equal(applied.source, 'plan-offer');
    const { foldnex_last_run: run, foldnex_run_history_v1: history } = await chrome.storage.local.get(['foldnex_last_run', 'foldnex_run_history_v1']);
    assert.equal(run.source, 'plan-offer');
    assert.deepEqual(run.groups.map(group => Object.keys(group)), [['size'], ['size']]);
    noNames(run);
    noNames(history);
  } finally {
    provider.restore();
  }
});

function installStorage(initial) {
  const local = { ...initial };
  const writes = [];
  globalThis.chrome = { storage: { local: makeArea(local, writes) } };
  return { local, writes };
}

test('the scrub removes names from both keys, keeping other fields and order', async () => {
  const old = (tag, extra = {}) => ({ timestamp: tag, source: 'cloud-plan', groups: [{ name: 'Secret A', size: 3 }, { name: 'Secret B', size: 1 }], ...extra });
  const { local, writes } = installStorage({
    foldnex_last_run: old(3),
    foldnex_run_history_v1: [old(3), { timestamp: 2, groups: [{ size: 2 }] }, old(1, { nameSources: { model: 2 } })],
    openaiApiKey: 'keep'
  });
  await scrubRunRecordNames();
  assert.deepEqual(local.foldnex_last_run, { timestamp: 3, source: 'cloud-plan', groups: [{ size: 3 }, { size: 1 }] });
  assert.deepEqual(local.foldnex_run_history_v1, [
    { timestamp: 3, source: 'cloud-plan', groups: [{ size: 3 }, { size: 1 }] },
    { timestamp: 2, groups: [{ size: 2 }] },
    { timestamp: 1, source: 'cloud-plan', groups: [{ size: 3 }, { size: 1 }], nameSources: { model: 2 } }
  ]);
  assert.equal(local.openaiApiKey, 'keep');
  assert.deepEqual([...new Set(writes)].sort(), ['foldnex_last_run', 'foldnex_run_history_v1']);
});

test('the scrub writes nothing when no record has a name', async () => {
  const { writes } = installStorage({
    foldnex_last_run: { timestamp: 1, groups: [{ size: 2 }] },
    foldnex_run_history_v1: [{ timestamp: 1, groups: [{ size: 2 }] }, { timestamp: 2 }]
  });
  await scrubRunRecordNames();
  assert.deepEqual(writes, []);
  installStorage({});
  await scrubRunRecordNames();
});

test('the scrub tolerates malformed stored values', async () => {
  const { local } = installStorage({
    foldnex_last_run: 'oops',
    foldnex_run_history_v1: [null, 7, { groups: 'x' }, { groups: [null, 4, { name: 'Gone', size: 1 }] }]
  });
  await scrubRunRecordNames();
  assert.deepEqual(local.foldnex_run_history_v1, [null, 7, { groups: 'x' }, { groups: [null, 4, { size: 1 }] }]);
  assert.equal(local.foldnex_last_run, 'oops');
  installStorage({ foldnex_last_run: null, foldnex_run_history_v1: { not: 'an array' } });
  await scrubRunRecordNames();
});

test('a quality warning is stored as a fixed code and number, never the group name', async () => {
  installBrowser(makeTabs(903, 90300, { count: 14 }));
  const provider = installProvider({ answer: rows => ({ folders: [{ name: 'Side Project', ids: rows.map(([id]) => id) }] }) });
  try {
    const result = await executeTabGrouping(903, OPENAI);
    const { foldnex_last_run: run, foldnex_run_history_v1: history } = await chrome.storage.local.get(['foldnex_last_run', 'foldnex_run_history_v1']);
    assert.ok(run.qualityFlags.includes('oversized'), JSON.stringify(run.qualityFlags));
    assert.ok(run.qualityFlags.every(flag => /^[a-z_]+$/.test(flag)));
    assert.ok(Number.isInteger(run.qualityValues.oversized));
    noNames(run);
    noNames(history);
    noNames(result.qualityFlags);
  } finally {
    provider.restore();
  }
});

test('the scrub turns older quality descriptions into codes and withholds unknown text', async () => {
  const old = {
    timestamp: 5,
    qualityFlags: ['The group "Japan Holiday" is too broad at 22 tabs', 'plan_timeout', 'free text Side Project']
  };
  const { local } = installStorage({ foldnex_last_run: old, foldnex_run_history_v1: [old] });
  await scrubRunRecordNames();
  for (const record of [local.foldnex_last_run, local.foldnex_run_history_v1[0]]) {
    assert.deepEqual(record.qualityFlags, ['oversized', 'plan_timeout']);
    assert.deepEqual(record.qualityValues, { oversized: 22 });
    noNames(record);
  }
});

// ---- #14: records say what was enforced, assessed and reported ----

test('a site run records no ceiling and no assessment; a task run records its target, limit and assessment', async () => {
  installBrowser(makeTabs(911, 91100));
  await executeTabGrouping(911, { provider: 'offline', groupingStrategy: 'site' });
  let { foldnex_last_run: run } = await chrome.storage.local.get('foldnex_last_run');
  assert.equal(run.strategy, 'site');
  assert.equal(run.groupCeiling, null, 'By site category enforces no ceiling');
  assert.equal(run.groupLimit, null);
  assert.equal(run.qualityAssessed, false);

  installBrowser(makeTabs(912, 91200));
  const provider = installProvider();
  try {
    await executeTabGrouping(912, OPENAI);
    ({ foldnex_last_run: run } = await chrome.storage.local.get('foldnex_last_run'));
    assert.equal(run.strategy, 'task');
    assert.ok(Number.isFinite(run.groupCeiling) && Number.isFinite(run.groupLimit));
    assert.equal(run.qualityAssessed, true);
    assert.equal(run.modelCalls.plan, 1);
  } finally {
    provider.restore();
  }
});

test('an applied late plan records its limit, no target, no assessment and no new request', async () => {
  installBrowser(makeTabs(913, 91300));
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const provider = installProvider({ gate });
  try {
    let offered = false;
    await executeTabGrouping(913, OPENAI, { budgetMs: 300, onPlanOffer: () => { offered = true; } });
    release();
    assert.ok(await waitFor(() => offered));
    await applyPlanOffer(913, OPENAI);
    const { foldnex_last_run: run } = await chrome.storage.local.get('foldnex_last_run');
    assert.equal(run.source, 'plan-offer');
    assert.equal(run.groupCeiling, null);
    assert.ok(Number.isFinite(run.groupLimit));
    assert.equal(run.qualityAssessed, false);
    assert.equal(run.modelCalls.plan, 0);
  } finally {
    provider.restore();
  }
});
