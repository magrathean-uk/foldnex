import assert from 'node:assert/strict';
import test from 'node:test';

import { createOperationTracker, OPERATION_STATE_KEY, RECENT_OUTCOME_MS } from '../src/operation-state.js';

// Synthetic windows and results only: the tracker never sees a tab, address or group name.

function sessionArea() {
  const store = {};
  return {
    store,
    area: {
      async get(key) { return key in store ? { [key]: JSON.parse(JSON.stringify(store[key])) } : {}; },
      async set(values) { Object.assign(store, JSON.parse(JSON.stringify(values))); }
    }
  };
}

function makeTracker(session, { clock = { t: 1_000_000 }, privateWindows = new Set(), changes = [] } = {}) {
  const tracker = createOperationTracker({
    now: () => clock.t,
    session: () => session.area,
    isPrivate: async windowId => privateWindows.has(windowId),
    onChange: () => changes.push(clock.t)
  });
  return { tracker, clock, changes };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 5));

test('one operation holds the lock; a second of any kind or window is refused and cannot replace it', async () => {
  const session = sessionArea();
  const { tracker } = makeTracker(session);
  const first = tracker.begin('cleanup', 11);
  assert.ok(first);
  assert.equal(tracker.begin('ungroup', 11), null);
  assert.equal(tracker.begin('apply', 11), null);
  assert.equal(tracker.begin('cleanup', 12), null);
  first.phase({ phase: 'duplicates' });
  const seen = await tracker.snapshot(11, { incognito: false });
  assert.equal(seen.active.operationId, first.operationId);
  assert.equal(seen.active.kind, 'cleanup');
  assert.equal(seen.active.phase, 'duplicates');
  first.finish({ success: true, groupsCreated: 2 });
  assert.ok(tracker.begin('ungroup', 11), 'the lock is free after the outcome is recorded');
});

test('work in another window is reported as such, without detail that identifies the window', async () => {
  const { tracker } = makeTracker(sessionArea());
  tracker.begin('cleanup', 21).phase({ phase: 'planning' });
  const seen = await tracker.snapshot(22, { incognito: false });
  assert.equal(seen.active, null);
  assert.deepEqual(Object.keys(seen.other).sort(), ['kind', 'phase', 'startedAt']);
});

test('a provider is named only once a request was dispatched; reuse and local work name none', async () => {
  const { tracker } = makeTracker(sessionArea());
  const op = tracker.begin('cleanup', 31);
  op.phase({ phase: 'planning', provider: 'openai' });
  assert.equal((await tracker.snapshot(31)).active.provider, undefined, 'a provider named before dispatch is ignored');
  assert.equal((await tracker.snapshot(31)).active.dispatched, false);
  op.phase({ phase: 'requesting', dispatched: true, provider: 'openai' });
  const sent = (await tracker.snapshot(31)).active;
  assert.equal(sent.dispatched, true);
  assert.equal(sent.provider, 'openai');
  op.finish({ success: true, groupsCreated: 2, source: 'cloud-plan', provider: 'openai', duplicateTabsRefused: 1 });
  assert.equal((await tracker.snapshot(31)).recent.provider, 'openai');
  assert.equal((await tracker.snapshot(31)).recent.summary.duplicateTabsRefused, 1);

  const reused = tracker.begin('cleanup', 31);
  reused.phase({ phase: 'placing', reuse: 'exact-cache' });
  const view = (await tracker.snapshot(31)).active;
  assert.equal(view.reuse, 'exact-cache');
  assert.equal(view.dispatched, false);
  assert.equal(view.provider, undefined);
  reused.finish({ success: true, groupsCreated: 2, source: 'exact-cache' });
  const recent = (await tracker.snapshot(31)).recent;
  assert.equal(recent.dispatched, false);
  assert.equal(recent.provider, undefined);
});

test('a promised late reply is recorded until it lands, fails or a new run supersedes it', async () => {
  const { tracker, clock } = makeTracker(sessionArea());
  const finishLate = () => {
    const op = tracker.begin('cleanup', 41);
    op.phase({ phase: 'duplicates', incognito: false });
    op.finish({ success: true, groupsCreated: 2, planPending: true }, { lateReply: true });
  };
  finishLate();
  assert.equal((await tracker.snapshot(41, { incognito: false })).lateReply, true);
  tracker.lateSettled(41);
  assert.equal((await tracker.snapshot(41, { incognito: false })).lateReply, false);

  // It landed before the click that promised it returned: nothing is left waiting.
  const racing = tracker.begin('cleanup', 41);
  racing.phase({ phase: 'duplicates', incognito: false });
  tracker.lateSettled(41);
  racing.finish({ success: true, planPending: true }, { lateReply: true });
  assert.equal((await tracker.snapshot(41, { incognito: false })).lateReply, false);

  finishLate();
  clock.t += 61_000;
  assert.equal((await tracker.snapshot(41, { incognito: false })).lateReply, false, 'a reply that never came is not promised for ever');
  finishLate();
  tracker.begin('ungroup', 41).finish({ success: true, ungroupedCount: 0 });
  assert.equal((await tracker.snapshot(41, { incognito: false })).lateReply, false, 'a later run supersedes it');
});

test('private work stays in worker memory; ordinary work is mirrored to session storage only', async () => {
  const session = sessionArea();
  const { tracker } = makeTracker(session, { privateWindows: new Set([52]) });
  const regular = tracker.begin('cleanup', 51);
  await settle();
  regular.phase({ phase: 'duplicates', incognito: false });
  await settle();
  assert.equal(session.store[OPERATION_STATE_KEY].active.windowId, 51);
  regular.finish({ success: true, groupsCreated: 1 });
  await settle();

  const priv = tracker.begin('cleanup', 52);
  await settle();
  priv.phase({ phase: 'duplicates', incognito: true });
  await settle();
  assert.equal(session.store[OPERATION_STATE_KEY].active, null, 'a private window\'s run is never written');
  priv.finish({ success: true, groupsCreated: 3 });
  await settle();
  assert.deepEqual(session.store[OPERATION_STATE_KEY].recent.map(entry => entry.windowId), [51]);
  assert.doesNotMatch(JSON.stringify(session.store), /"windowId":52/);
  assert.equal((await tracker.snapshot(52, { incognito: true })).recent.summary.groupsCreated, 3, 'the private popup still sees it');
});

test('a regular window and a private window never inherit each other\'s results, even under one window number', async () => {
  const { tracker } = makeTracker(sessionArea());
  const priv = tracker.begin('cleanup', 61);
  priv.phase({ phase: 'duplicates', incognito: true });
  priv.finish({ success: true, groupsCreated: 4 });
  assert.equal((await tracker.snapshot(61, { incognito: false })).recent, null);
  assert.ok((await tracker.snapshot(61, { incognito: true })).recent);

  const regular = tracker.begin('cleanup', 62);
  regular.phase({ phase: 'duplicates', incognito: false });
  regular.finish({ success: true, groupsCreated: 5 });
  assert.equal((await tracker.snapshot(62, { incognito: true })).recent, null);
  assert.ok((await tracker.snapshot(62, { incognito: false })).recent);
});

test('a restarted worker reports interrupted work as interrupted and never resumes it', async () => {
  const session = sessionArea();
  const first = makeTracker(session);
  const op = first.tracker.begin('cleanup', 71);
  await settle();
  op.phase({ phase: 'requesting', dispatched: true, provider: 'openai', incognito: false });
  await settle();
  assert.equal(session.store[OPERATION_STATE_KEY].active.phase, 'requesting');

  // The worker is gone; a new one starts over the same session storage.
  const second = makeTracker(session, { clock: { t: first.clock.t + 5000 } });
  const seen = await second.tracker.snapshot(71, { incognito: false });
  assert.equal(seen.active, null);
  assert.equal(seen.other, null);
  assert.equal(seen.recent.outcome, 'interrupted');
  assert.equal(seen.recent.kind, 'cleanup');
  assert.equal(seen.lateReply, false);
  await settle();
  const noted = JSON.parse(JSON.stringify(session.store));
  assert.ok(second.tracker.begin('cleanup', 71), 'the restarted worker is free; the lost run is not restarted');
  await settle();

  // Without that second run, which would be a newer interrupted one.
  Object.assign(session.store, noted);
  const third = makeTracker(session, { clock: { t: first.clock.t + RECENT_OUTCOME_MS + 60_000 } });
  assert.equal((await third.tracker.snapshot(71, { incognito: false })).recent, null, 'the interrupted note expires');
});

test('an interrupted run replaces the window\'s earlier outcome, but not a later run of the new worker', async () => {
  const session = sessionArea();
  const first = makeTracker(session);
  const earlier = first.tracker.begin('cleanup', 72);
  earlier.phase({ phase: 'duplicates', incognito: false });
  earlier.finish({ success: true, groupsCreated: 7 });
  first.clock.t += 180_000;
  first.tracker.begin('cleanup', 72).phase({ phase: 'placing', incognito: false });
  await settle();
  const left = JSON.parse(JSON.stringify(session.store));
  assert.equal(left[OPERATION_STATE_KEY].recent[0].summary.groupsCreated, 7, 'both records were stored');

  const second = makeTracker(session, { clock: { t: first.clock.t + 5000 } });
  const seen = (await second.tracker.snapshot(72, { incognito: false })).recent;
  assert.equal(seen.outcome, 'interrupted');
  assert.equal(seen.startedAt, first.clock.t);

  // The next worker finishes a run of its own before it has read what was left.
  Object.assign(session.store, left);
  const third = makeTracker(session, { clock: { t: first.clock.t + 6000 } });
  const own = third.tracker.begin('ungroup', 72);
  own.phase({ phase: 'ungrouping', incognito: false });
  own.finish({ success: true, ungroupedCount: 3 });
  const later = (await third.tracker.snapshot(72, { incognito: false })).recent;
  assert.equal(later.kind, 'ungroup');
  assert.equal(later.outcome, 'complete');
});

test('closing a window forgets its outcome, and nothing stored holds content', async () => {
  const session = sessionArea();
  const { tracker } = makeTracker(session);
  const op = tracker.begin('cleanup', 81);
  op.phase({ phase: 'duplicates', incognito: false });
  op.finish({ success: true, groupsCreated: 2, groups: [{ name: 'Secret plans', tabIds: [1, 2] }], message: 'https://example.invalid/private' });
  await settle();
  assert.doesNotMatch(JSON.stringify(session.store), /Secret|example\.invalid|tabIds/);
  tracker.forgetWindow(81);
  assert.equal((await tracker.snapshot(81, { incognito: false })).recent, null);
});
