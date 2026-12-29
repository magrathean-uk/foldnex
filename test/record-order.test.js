// What is remembered of runs and windows, when writes overlap: storage is slow here, so that every read and
// write of one change lets another one in.
import assert from 'node:assert/strict';
import test from 'node:test';

import { createOperationTracker, OPERATION_STATE_KEY } from '../src/operation-state.js';

import { makeArea, sleep } from './plan-harness.js';

/** A storage area whose every call waits a moment before it acts and before it answers. */
function slowArea(store) {
  const area = makeArea(store);
  const slow = call => async (...args) => {
    await sleep(2);
    const answer = await area[call](...args);
    await sleep(2);
    return answer;
  };
  return { get: slow('get'), set: slow('set'), remove: slow('remove') };
}

/** One lock manager for every module that is loaded, as the worker and Settings share the browser's. */
function shareLocks(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  t.after(() => { if (original) Object.defineProperty(globalThis, 'navigator', original); else delete globalThis.navigator; });
  const queues = new Map();
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks: {
    request(name, task) {
      const result = (queues.get(name) || Promise.resolve()).then(task);
      queues.set(name, result.catch(() => {}));
      return result;
    }
  } } });
}

const LATE = { timestamp: 5, source: 'plan-pending', outcome: 'complete', qualityFlags: [], groups: [{ name: 'Old name' }] };

test('a run cleared in Settings is not brought back by a late answer or by the clean-up of old records', async t => {
  shareLocks(t);
  const worker = await import('../src/run-record.js?worker');
  const settings = await import('../src/run-record.js?settings');
  for (const write of [
    () => worker.completeLateRun(LATE.timestamp, () => ({ source: 'plan-failed' })),
    () => worker.scrubRunRecordNames()
  ]) {
    for (const wait of [0, 3, 5]) {
      const local = { foldnex_last_run: structuredClone(LATE), foldnex_run_history_v1: [LATE] };
      globalThis.chrome = { storage: { local: slowArea(local) } };
      const writing = write();
      await sleep(wait);
      await Promise.all([writing, settings.clearRunRecord()]);
      assert.deepEqual(Object.keys(local), [settings.RUN_CLEARED_KEY]);
    }
  }

  // The control: without a clear the late answer completes the record, and a run recorded after a clear stays.
  const local = { foldnex_last_run: structuredClone(LATE) };
  globalThis.chrome = { storage: { local: slowArea(local) } };
  await worker.completeLateRun(LATE.timestamp, () => ({ source: 'plan-failed' }));
  assert.equal(local.foldnex_last_run.source, 'plan-failed');
  await Promise.all([settings.clearRunRecord(), worker.recordRun({ ...LATE, timestamp: 6 })]);
  assert.deepEqual([local.foldnex_last_run.timestamp, settings.RUN_CLEARED_KEY in local], [6, false]);
});

test('two windows that close together are both forgotten, also while a cleanup remembers one of them', async () => {
  const session = {};
  const tabsOf = new Map([[1, 11], [2, 21], [3, 31]]);
  globalThis.chrome = {
    storage: { session: slowArea(session) },
    tabs: { async query({ windowId }) {
      await sleep(1);
      return tabsOf.has(windowId) ? [{ id: tabsOf.get(windowId), windowId, groupId: 7, incognito: false, url: 'https://page.example/' }] : [];
    } }
  };
  const { forgetStrip, storeResult } = await import('../src/window-memory.js?strips');
  const remember = windowId => storeResult(windowId, { strip: { key: `key-${windowId}` } }, { epoch: 0, remember: async write => write() });
  const windows = () => session.foldnex_strips_v1.map(record => record.windowId).sort();

  await Promise.all([1, 2, 3].map(remember));
  assert.deepEqual(windows(), [1, 2, 3], 'no window overwrites another');
  tabsOf.delete(1);
  tabsOf.delete(2);
  await Promise.all([forgetStrip(1), forgetStrip(2)]);
  assert.deepEqual(windows(), [3]);

  // The cleanup of window 3 ends as the window closes, whichever comes first.
  for (const order of [['remember', 'forget'], ['forget', 'remember']]) {
    tabsOf.set(3, 31);
    await remember(3);
    assert.deepEqual(windows(), [3]);
    tabsOf.delete(3);
    await Promise.all(order.map(step => (step === 'remember' ? remember(3) : forgetStrip(3))));
    assert.deepEqual(windows(), [], order.join(', '));
  }
});

test('a tab moved by hand while the strip waits for its turn is not taken for the cleanup\'s own placing', async () => {
  const session = {};
  const tab = { id: 41, windowId: 4, groupId: 7, incognito: false, url: 'https://page.example/' };
  globalThis.chrome = {
    storage: { session: slowArea(session) },
    tabs: { async query({ windowId }) { return windowId === 4 ? [{ ...tab }] : []; } }
  };
  const { forgetStrip, storeResult } = await import('../src/window-memory.js?strip-turn');
  const turn = forgetStrip(9);
  const stored = storeResult(4, { strip: { key: 'key-4' } }, { epoch: 0, remember: async write => write() });
  await sleep(1);
  tab.groupId = 8;
  await Promise.all([turn, stored]);
  assert.deepEqual(session.foldnex_strips_v1[0].membership, [[41, 7]]);
});

/** A tracker over this session storage; `run` starts and ends a cleanup of a window at a time. */
function makeTracker(store, clock, onWrite = () => {}) {
  const area = slowArea(store);
  const write = area.set;
  area.set = async values => {
    await write(values);
    onWrite(values[OPERATION_STATE_KEY]);
  };
  const tracker = createOperationTracker({ now: () => clock.t, session: () => area, isPrivate: async () => false });
  const run = (windowId, at, options) => {
    clock.t = at;
    const operation = tracker.begin('cleanup', windowId);
    operation.phase({ phase: 'planning', incognito: false });
    operation.finish({ success: true, groupsCreated: 1 }, options);
  };
  return { tracker, run };
}
const outcomes = async (tracker, windowIds) => {
  const kept = [];
  for (const id of windowIds) if ((await tracker.snapshot(id, { incognito: false })).recent) kept.push(id);
  return kept;
};
const WINDOWS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

test('the eight outcomes that are kept are the last eight to end, not the first eight windows', async () => {
  const store = {};
  const clock = { t: 0 };
  const { tracker, run } = makeTracker(store, clock);
  for (const id of [1, 2, 3, 4, 5, 6, 7, 8]) run(id, 1000 + id);
  // Window 1 is worked on again, so window 2 is now the oldest.
  run(1, 2000);
  run(9, 2001);
  assert.deepEqual(await outcomes(tracker, WINDOWS), [1, 3, 4, 5, 6, 7, 8, 9]);

  // The same for replies that failed, and at one and the same time the later one counts.
  for (const id of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
    run(id, 3000, { lateReply: true });
    tracker.lateSettled(id, { code: 'timeout' });
  }
  const failures = [];
  for (const id of WINDOWS) if ((await tracker.snapshot(id, { incognito: false })).lateFailure) failures.push(id);
  assert.deepEqual(failures, [2, 3, 4, 5, 6, 7, 8, 9]);
});

test('a run that ends before a restarted worker has read the earlier outcomes is not the one to go', async () => {
  const store = {};
  const clock = { t: 1000 };
  const saved = Promise.withResolvers();
  const first = makeTracker(store, clock, state => {
    if (state.recent.at(-1)?.windowId === 8) saved.resolve();
  });
  for (const id of [1, 2, 3, 4, 5, 6, 7, 8]) first.run(id, 1000);
  await saved.promise;
  assert.equal(store[OPERATION_STATE_KEY].recent.length, 8);

  const second = makeTracker(store, clock);
  second.run(9, 1000); // Same timestamp, later completion.
  assert.deepEqual(await outcomes(second.tracker, WINDOWS), [2, 3, 4, 5, 6, 7, 8, 9]);
});

test('windows whose closing wakes the worker are forgotten, although their outcomes are read only later', async () => {
  const store = {};
  const clock = { t: 0 };
  const saved = Promise.withResolvers();
  const first = makeTracker(store, clock, state => {
    if (state.recent.at(-1)?.windowId === 3) saved.resolve();
  });
  for (const id of [1, 2, 3]) first.run(id, 1000 + id);
  await saved.promise;

  const forgotten = Promise.withResolvers();
  const { tracker } = makeTracker(store, clock, state => {
    if (state.recent.length === 1 && state.recent[0].windowId === 3) forgotten.resolve();
  });
  tracker.forgetWindow(1);
  tracker.forgetWindow(2);
  assert.deepEqual(await outcomes(tracker, WINDOWS), [3]);
  await forgotten.promise;
  assert.deepEqual(store[OPERATION_STATE_KEY].recent.map(outcome => outcome.windowId), [3]);
});
