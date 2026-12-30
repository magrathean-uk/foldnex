import assert from 'node:assert/strict';
import test from 'node:test';

import { applyPlanOffer, executeTabGrouping, scrubRunRecordNames } from '../src/grouper.js';

import { installBrowser, installProvider, makeArea, makeTabs, OPENAI, waitFor } from './plan-harness.js';

const names = ['Side Project', 'Japan Holiday'];

function noNames(value, row = '') {
  const stored = JSON.stringify(value);
  for (const name of names) assert.ok(!stored.includes(name), `${row}${name} must not be stored`);
}

test('a cleanup keeps one run record without group names, and removes the list of earlier runs', async () => {
  const { local } = installBrowser(makeTabs(901, 90100));
  local.foldnex_run_history_v1 = [{ timestamp: 1, source: 'offline' }];
  const provider = installProvider();
  try {
    await executeTabGrouping(901, OPENAI);
    const { foldnex_last_run: run, ...stored } = await chrome.storage.local.get();
    assert.equal(run.groupsCreated, 2);
    assert.equal('groups' in run, false);
    noNames(run);
    assert.equal('foldnex_run_history_v1' in stored, false);
  } finally {
    provider.restore();
  }
});

test('a late-plan run record keeps no group names and starts no list', async () => {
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
    const { foldnex_last_run: run, ...stored } = await chrome.storage.local.get();
    assert.equal(run.source, 'plan-offer');
    assert.equal(run.groupsCreated, 2);
    assert.equal('groups' in run, false);
    noNames(run);
    assert.equal('foldnex_run_history_v1' in stored, false);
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

test('the scrub takes group names out of the stored run records, whatever it finds there', async () => {
  const old = tag => ({ timestamp: tag, source: 'cloud-plan', groups: [{ name: 'Secret A', size: 3 }, { name: 'Secret B', size: 1 }] });
  const malformed = (value, left) => ({
    name: `a malformed last run ${JSON.stringify(value)}`,
    stored: { foldnex_last_run: value, foldnex_run_history_v1: { not: 'an array' } },
    left: { foldnex_last_run: left }
  });
  const rows = [
    {
      name: 'a last run and a list of earlier runs',
      stored: { foldnex_last_run: old(3), foldnex_run_history_v1: [old(3), old(1)], openaiApiKey: 'keep' },
      left: { foldnex_last_run: { timestamp: 3, source: 'cloud-plan' }, openaiApiKey: 'keep' },
      writes: ['foldnex_last_run']
    },
    { name: 'a record with nothing to remove', stored: { foldnex_last_run: { timestamp: 1, qualityFlags: ['oversized'], qualityValues: { oversized: 22 } } }, writes: [] },
    { name: 'empty storage', stored: {}, writes: [] },
    malformed('oops', 'oops'),
    malformed(null, null),
    malformed(7, 7),
    malformed({ groups: 'x' }, {}),
    malformed({ groups: [null, 4, { name: 'Gone' }] }, {}),
    {
      name: 'older quality descriptions',
      stored: {
        foldnex_last_run: {
          timestamp: 5,
          qualityFlags: ['The group "Japan Holiday" is too broad at 22 tabs', 'plan_timeout', 'free text Side Project']
        }
      },
      check: ({ foldnex_last_run: record }, name) => {
        assert.deepEqual(record.qualityFlags, ['oversized', 'plan_timeout'], name);
        assert.deepEqual(record.qualityValues, { oversized: 22 }, name);
        noNames(record, `${name}: `);
      }
    }
  ];
  for (const row of rows) {
    const { local, writes } = installStorage(row.stored);
    await scrubRunRecordNames().catch(error => assert.fail(`${row.name}: ${error.stack}`));
    if (row.left) assert.deepEqual(local, row.left, row.name);
    if (row.writes) assert.deepEqual(writes, row.writes, row.name);
    row.check?.(local, row.name);
  }
});

test('a quality warning is stored as a fixed code and number, never the group name', async () => {
  installBrowser(makeTabs(903, 90300, { count: 14 }));
  const provider = installProvider({ answer: rows => ({ folders: [{ name: 'Side Project', ids: rows.map(([id]) => id) }] }) });
  try {
    const result = await executeTabGrouping(903, OPENAI);
    const { foldnex_last_run: run } = await chrome.storage.local.get();
    assert.ok(run.qualityFlags.includes('oversized'), JSON.stringify(run.qualityFlags));
    assert.ok(run.qualityFlags.every(flag => /^[a-z_]+$/.test(flag)));
    assert.ok(Number.isInteger(run.qualityValues.oversized));
    noNames(run);
    noNames(result.qualityFlags);
  } finally {
    provider.restore();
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
