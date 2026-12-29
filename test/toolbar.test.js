import assert from 'node:assert/strict';
import test from 'node:test';

import { badgeCount, BADGE_MAX, createToolbar, describeOutcome, TOOLBAR_TABS_KEY } from '../src/toolbar.js';
import { describeCommand, formatShortcut } from '../src/shortcuts.js';

/**
 * A toolbar over synthetic windows; each tab keeps the last badge, colour, title
 * and popup set for it. The first tab of a window is active until `active` says
 * otherwise. `store` is session storage, which outlasts a toolbar.
 */
function setup(windows = { 1: [101, 102], 2: [201] }, { store = {}, privateWindows = [] } = {}) {
  const active = Object.fromEntries(Object.entries(windows).map(([windowId, ids]) => [windowId, ids[0]]));
  const tabs = new Map();
  const calls = [];
  const timers = [];
  const record = (id, field, value) => {
    tabs.set(id, { ...(tabs.get(id) || {}), [field]: value });
    calls.push([id, field, value]);
  };
  const action = {
    async setBadgeText({ tabId, text }) { record(tabId, 'text', text); },
    async setBadgeBackgroundColor({ tabId, color }) { record(tabId, 'colour', color); },
    async setTitle({ tabId, title }) { record(tabId, 'title', title); },
    async setPopup({ tabId, popup }) { record(tabId, 'popup', popup); }
  };
  const toolbar = createToolbar({
    action,
    queryTabs: async windowId => (windows[windowId] || [])
      .map(id => ({ id, windowId, active: active[windowId] === id, incognito: privateWindows.includes(windowId) })),
    idleTitle: 'Idle title',
    session: () => ({
      async get(key) { return key in store ? { [key]: structuredClone(store[key]) } : {}; },
      async set(values) { Object.assign(store, structuredClone(values)); }
    }),
    timers: {
      set(fn, ms) { const timer = { fn, ms, live: true }; timers.push(timer); return timer; },
      clear(timer) { timer.live = false; }
    }
  });
  const fire = timer => { if (timer.live) { timer.live = false; timer.fn(); } };
  const settle = () => new Promise(resolve => setImmediate(resolve));
  return { toolbar, tabs, calls, timers, fire, settle, active, store };
}

test('badge counts never exceed four characters, even for very large counts', () => {
  for (const suffix of ['', 'G', 'U', 'D', '!']) {
    for (const n of [0, 1, 9, 10, 99, 100, 999, 1000, 1234, 9999, 12000, 99999, 100000, 5000000]) {
      assert.ok(badgeCount(n, suffix).length <= BADGE_MAX, `${n}${suffix} -> ${badgeCount(n, suffix)}`);
    }
  }
  assert.equal(badgeCount(7, 'G'), '7G');
  assert.equal(badgeCount(999, 'G'), '999G');
  assert.equal(badgeCount(12000, 'G'), '12kG');
  assert.equal(badgeCount(5000000, 'U'), '99+U');
  assert.equal(badgeCount(-3, 'G'), '0G');
});

test('every outcome has its own badge and a title naming operation, outcome and units', () => {
  const shown = new Map();
  const cases = {
    cleanupGrouped: ['cleanup', { success: true, outcome: 'complete', groupsCreated: 3 }],
    cleanupGroupedClosed: ['cleanup', { success: true, outcome: 'complete', groupsCreated: 3, duplicateTabsClosed: 2 }],
    cleanupDuplicateOnly: ['cleanup', { success: true, outcome: 'complete', groupsCreated: 0, duplicateTabsClosed: 4 }],
    cleanupUnchanged: ['cleanup', { success: true, outcome: 'unchanged', groupsCreated: 0 }],
    cleanupPending: ['cleanup', { success: true, outcome: 'unchanged', groupsCreated: 0, planPending: true }],
    cleanupOffer: ['cleanup', { success: true, outcome: 'unchanged', groupsCreated: 0, planOffer: true }],
    cleanupPartial: ['cleanup', { success: true, outcome: 'partial', groupsCreated: 2 }],
    cleanupFailed: ['cleanup', { success: true, outcome: 'failed', groupsCreated: 0 }],
    cleanupFallback: ['cleanup', { success: true, outcome: 'complete', groupsCreated: 3, fallbackUsed: true, fallbackCode: 'auth' }],
    cleanupFallbackUnknown: ['cleanup', { success: true, outcome: 'complete', groupsCreated: 3, fallbackUsed: true, fallbackCode: 'something_new' }],
    ungrouped: ['ungroup', { ungroupedCount: 5, outcome: 'complete' }],
    ungroupNothing: ['ungroup', { ungroupedCount: 0, outcome: 'unchanged' }],
    ungroupPartial: ['ungroup', { ungroupedCount: 5, outcome: 'partial' }],
    ungroupFailed: ['ungroup', { ungroupedCount: 0, outcome: 'failed' }],
    applied: ['apply', { success: true, groupsCreated: 2 }],
    applyChanged: ['apply', { success: false, reason: 'changed' }],
    applySettingsChanged: ['apply', { success: false, reason: 'settings-changed' }],
    applyPartial: ['apply', { success: false, reason: 'failed', groupsCreated: 1 }],
    applyPartialKept: ['apply', { success: false, reason: 'failed', groupsCreated: 1, offerKept: true }],
    applyFailed: ['apply', { success: false, reason: 'failed', groupsCreated: 0 }]
  };
  for (const [name, [kind, result]] of Object.entries(cases)) {
    const outcome = describeOutcome(kind, result);
    assert.ok(outcome.text.length <= BADGE_MAX, name);
    assert.match(outcome.title, /^Foldnex (cleanup|late grouping|ungroup): /, name);
    shown.set(name, outcome);
  }
  // The same pair of badge and title is never reused for a different meaning.
  const keys = [...shown].map(([name, o]) => [name, `${o.text}|${o.title}`]);
  assert.equal(new Set(keys.map(([, key]) => key)).size, keys.length);

  assert.equal(shown.get('cleanupGrouped').text, '3G');
  assert.match(shown.get('cleanupGrouped').title, /placed 3 groups/);
  assert.match(shown.get('cleanupGroupedClosed').title, /placed 3 groups; closed 2 duplicate tabs/);
  assert.equal(shown.get('cleanupDuplicateOnly').text, '4D');
  assert.match(shown.get('cleanupDuplicateOnly').title, /closed 4 duplicate tabs; no groups changed/);
  assert.equal(shown.get('cleanupUnchanged').text, '=');
  assert.match(shown.get('cleanupUnchanged').title, /nothing changed/);
  assert.equal(shown.get('cleanupPending').text, 'WAIT');
  assert.equal(shown.get('cleanupOffer').text, 'PLAN');
  assert.equal(shown.get('cleanupPartial').text, '2!');
  assert.match(shown.get('cleanupPartial').title, /partial/);
  assert.equal(shown.get('cleanupFailed').text, 'ERR');
  assert.equal(shown.get('ungrouped').text, '5U');
  assert.match(shown.get('ungrouped').title, /ungrouped 5 tabs/);
  assert.equal(shown.get('ungroupPartial').text, '5!');
  assert.equal(shown.get('applied').text, '2G');
  assert.equal(shown.get('applyPartial').text, '1!');
  assert.equal(shown.get('applyFailed').text, 'ERR');
  // Groups made on this device in place of the chosen engine are not shown as its success.
  assert.equal(shown.get('cleanupFallback').text, '3L');
  assert.notEqual(shown.get('cleanupFallback').colour, shown.get('cleanupGrouped').colour);
  assert.match(shown.get('cleanupFallback').title, /placed 3 groups on this device; the API key is missing or was rejected/);
  assert.match(shown.get('cleanupFallbackUnknown').title, /on this device; the engine failed/);
  assert.match(shown.get('applySettingsChanged').title, /not applied, it was made with another engine or strategy/);
  assert.match(shown.get('applyPartialKept').title, /open Foldnex to apply the rest/);
  // Success, partial, failed and neutral each have a different colour.
  const colours = new Set(['cleanupGrouped', 'cleanupPartial', 'cleanupFailed', 'cleanupUnchanged'].map(name => shown.get(name).colour));
  assert.equal(colours.size, 4);
  assert.equal(describeOutcome('cleanup', { success: false }).text, 'ERR');
  // A thrown cleanup that had already closed duplicates says so.
  assert.match(describeOutcome('cleanup', null, { error: true, duplicatesClosed: 2 }).title, /failed; closed 2 duplicate tabs/);
  // Large counts stay within the limit.
  assert.equal(describeOutcome('cleanup', { success: true, groupsCreated: 123456 }).text.length <= BADGE_MAX, true);
  assert.equal(describeOutcome('ungroup', { ungroupedCount: 123456, outcome: 'complete' }).text.length <= BADGE_MAX, true);
});

test('a result is shown only in its own window and the idle title returns on expiry', async () => {
  const { toolbar, tabs, timers, fire, settle } = setup();
  await toolbar.loading(1, 'cleanup');
  assert.equal(tabs.get(101).text, '...');
  assert.match(tabs.get(101).title, /cleaning up tabs in this window/);
  assert.equal(tabs.get(201), undefined, 'the other window shows nothing');

  await toolbar.finish(1, 'cleanup', { success: true, outcome: 'complete', groupsCreated: 3 });
  assert.equal(tabs.get(101).text, '3G');
  assert.equal(tabs.get(102), undefined, 'a tab nobody looks at is not painted');
  assert.equal(tabs.get(201), undefined);

  fire(timers.at(-1));
  await settle();
  assert.equal(tabs.get(101).text, '');
  assert.equal(tabs.get(101).title, 'Idle title');
});

test('switching between windows never attributes a result to the wrong window', async () => {
  const { toolbar, tabs, timers, fire, settle } = setup();
  await toolbar.finish(1, 'cleanup', { success: true, outcome: 'complete', groupsCreated: 3 });
  const firstTimer = timers.at(-1);
  await toolbar.loading(2, 'ungroup');
  await toolbar.finish(2, 'ungroup', { ungroupedCount: 4, outcome: 'complete' });
  assert.equal(tabs.get(201).text, '4U');
  assert.equal(tabs.get(101).text, '3G', 'window 1 keeps its own result');

  // Window 1's timer expiring leaves window 2's newer result in place.
  fire(firstTimer);
  await settle();
  assert.equal(tabs.get(101).text, '');
  assert.equal(tabs.get(201).text, '4U');
  assert.match(tabs.get(201).title, /ungrouped 4 tabs/);
});

test('a stale timer cannot clear newer work in the same window', async () => {
  const { toolbar, tabs, timers, fire, settle } = setup();
  await toolbar.finish(1, 'cleanup', { success: true, outcome: 'complete', groupsCreated: 1 });
  const stale = timers.at(-1);
  await toolbar.loading(1, 'cleanup');
  assert.equal(stale.live, false, 'starting work cancels the earlier timer');
  stale.live = true; // even if the earlier timer still fires
  fire(stale);
  await settle();
  assert.equal(tabs.get(101).text, '...', 'loading stays');

  await toolbar.finish(1, 'cleanup', { success: true, outcome: 'partial', groupsCreated: 1 });
  const partial = timers.at(-1);
  await toolbar.loading(1, 'apply');
  partial.live = true;
  fire(partial);
  await settle();
  assert.equal(tabs.get(101).text, '...');
  assert.match(tabs.get(101).title, /applying a late grouping/);
});

test('a waiting late grouping shows on its window only and reverts to idle when it clears', async () => {
  const { toolbar, tabs } = setup();
  await toolbar.setOffered(1, true);
  assert.equal(tabs.get(101).text, 'PLAN');
  assert.match(tabs.get(101).title, /late grouping is waiting/);
  assert.equal(tabs.get(201), undefined);

  await toolbar.setOffered(1, false);
  assert.equal(tabs.get(101).text, '');
  assert.equal(tabs.get(101).title, 'Idle title');
});

test('a transient result gives way to a waiting offer, then to idle', async () => {
  const { toolbar, tabs, timers, fire, settle } = setup();
  await toolbar.setOffered(1, true);
  await toolbar.finish(1, 'apply', { success: false, reason: 'changed' });
  assert.equal(tabs.get(101).text, '=');
  fire(timers.at(-1));
  await settle();
  assert.equal(tabs.get(101).text, 'PLAN', 'the offer is still waiting');
  await toolbar.setOffered(1, false);
  assert.equal(tabs.get(101).title, 'Idle title');
});

test('a late request in flight shows WAIT, and its settling clears it', async () => {
  const { toolbar, tabs, timers, fire, settle } = setup();
  await toolbar.finish(1, 'cleanup', { success: true, outcome: 'unchanged', groupsCreated: 0, planPending: true });
  assert.equal(tabs.get(101).text, 'WAIT');
  fire(timers.at(-1));
  await settle();
  assert.equal(tabs.get(101).text, 'WAIT', 'it persists past the result expiry');
  await toolbar.setPending(1, false);
  assert.equal(tabs.get(101).text, '');
  assert.equal(tabs.get(101).title, 'Idle title');
});

test('a late grouping shows its badge after that of a cleanup that Chrome refused in part or in full', async () => {
  for (const [flag, badge, clear] of [['planPending', 'WAIT', 'setPending'], ['planOffer', 'PLAN', 'setOffered']]) {
    for (const [outcome, first] of [['partial', '1!'], ['failed', 'ERR']]) {
      const { toolbar, tabs, timers, fire, settle } = setup();
      await toolbar.finish(1, 'cleanup', { success: true, outcome, groupsCreated: outcome === 'partial' ? 1 : 0, groupsAttempted: 2, [flag]: true });
      assert.equal(tabs.get(101).text, first);
      fire(timers.at(-1));
      await settle();
      assert.equal(tabs.get(101).text, badge, outcome);
      await toolbar[clear](1, false);
      assert.equal(tabs.get(101).text, '');
    }
  }
  // An operation that threw promises nothing.
  const { toolbar, tabs, timers, fire, settle } = setup();
  await toolbar.finish(1, 'cleanup', null, { error: true });
  fire(timers.at(-1));
  await settle();
  assert.equal(tabs.get(101).text, '');
});

test('the tab the person switches to takes the badge while there is something to show, and every painted tab is cleared', async () => {
  const many = Array.from({ length: 300 }, (_, index) => 1000 + index);
  const { toolbar, tabs, calls, timers, fire, settle, active } = setup({ 1: many, 2: [201] });
  await toolbar.showTab(1, 1001);
  assert.deepEqual(calls, [], 'an idle window paints nothing');

  await toolbar.finish(1, 'cleanup', { success: true, outcome: 'unchanged', groupsCreated: 0, planPending: true });
  fire(timers.at(-1));
  await settle();
  assert.deepEqual([...tabs.keys()], [1000], 'only the active tab of 300');

  // A new tab is opened and shown, or a shown tab loads another page and loses its values.
  active[1] = 1007;
  await toolbar.showTab(1, 1007);
  assert.equal(tabs.get(1007).text, 'WAIT');
  tabs.delete(1007);
  await toolbar.showTab(1, 1007);
  assert.equal(tabs.get(1007).text, 'WAIT');
  await toolbar.showTab(2, 201);
  assert.equal(tabs.get(201), undefined, 'a tab of another window takes nothing');

  await toolbar.setPending(1, false);
  assert.deepEqual([...tabs].map(([id, shown]) => [id, shown.text, shown.title]), [[1000, '', 'Idle title'], [1007, '', 'Idle title']]);
  calls.length = 0;
  await toolbar.setOffered(1, false);
  assert.deepEqual(calls, [], 'an idle window with nothing painted is left alone');
});

test('in direct mode only the tab in view of a window with a waiting grouping opens the popup', async () => {
  const { toolbar, tabs } = setup();
  toolbar.setDirect(true);
  await toolbar.loading(2);
  assert.equal(tabs.get(201).popup, '');
  await toolbar.setOffered(1, true);
  assert.equal(tabs.get(101).popup, 'popup.html');
  assert.equal(tabs.get(102), undefined);
  await toolbar.showTab(1, 102);
  assert.equal(tabs.get(102).popup, 'popup.html');
  await toolbar.setOffered(1, false);
  assert.deepEqual([101, 102].map(id => tabs.get(id).popup), ['', ''], 'the direct click returns');

  const other = setup();
  other.toolbar.setDirect(false);
  await other.toolbar.setOffered(1, true);
  assert.equal('popup' in other.tabs.get(101), false, 'popup mode sets no popup for a tab');
});

test('a restarted worker clears what an earlier one painted, and a private window is not recorded', async () => {
  const store = {};
  const first = setup(undefined, { store, privateWindows: [2] });
  await first.toolbar.setOffered(1, true);
  await first.toolbar.showTab(1, 102);
  await first.toolbar.loading(2);
  await first.settle();
  assert.deepEqual(store[TOOLBAR_TABS_KEY], { 1: [101, 102] });

  const second = setup(undefined, { store });
  assert.deepEqual(await second.toolbar.remembered(), [1]);
  assert.deepEqual(second.calls, [], 'nothing is painted by the start itself');
  await second.toolbar.setOffered(1, false);
  assert.deepEqual([101, 102].map(id => second.tabs.get(id).text), ['', '']);
  await second.settle();
  assert.deepEqual(store[TOOLBAR_TABS_KEY], {});
});

test('a painted tab that moves takes the values of its new window, and a closed one is forgotten', async () => {
  const { toolbar, tabs, calls, settle, store } = setup();
  await toolbar.setOffered(1, true);
  await toolbar.moveTab(101, 2);
  assert.equal(tabs.get(101).text, '', 'nothing waits in the new window');
  assert.equal(tabs.get(101).title, 'Idle title');
  calls.length = 0;
  await toolbar.moveTab(102, 2);
  assert.deepEqual(calls, [], 'a tab that was never painted is not touched');

  await toolbar.showTab(1, 102);
  await toolbar.forgetTab(102);
  await settle();
  assert.deepEqual(store[TOOLBAR_TABS_KEY], {});
});

test('a refusal because of another window shows in the window of the click only, and goes by itself', async () => {
  const { toolbar, tabs, timers, fire, settle } = setup();
  await toolbar.loading(1, 'cleanup');
  await toolbar.busy(2);
  assert.equal(tabs.get(201).text, 'BUSY');
  assert.equal(tabs.get(201).title, 'Foldnex: busy in another window; try again in a moment');
  assert.equal(tabs.get(101).text, '...');
  fire(timers.at(-1));
  await settle();
  assert.equal(tabs.get(201).text, '');
  assert.equal(tabs.get(101).text, '...');
});

test('shortcuts follow what Chrome reports on Mac and other desktop platforms', () => {
  assert.equal(formatShortcut('Alt+G'), 'Alt + G');
  assert.equal(formatShortcut('Ctrl+Shift+U'), 'Ctrl + Shift + U');
  assert.equal(formatShortcut('Command+Shift+G'), '⌘⇧G');
  assert.equal(formatShortcut('MacCtrl+Alt+U'), '⌃⌥U');
  assert.equal(formatShortcut('⇧⌘G'), '⇧⌘G');
  assert.equal(formatShortcut(''), '');
  assert.equal(formatShortcut(undefined), '');

  const suggested = { default: 'Alt+G', mac: 'Command+Shift+G' };
  const assigned = describeCommand([{ name: 'group-tabs', shortcut: 'Ctrl+Shift+Y' }], 'group-tabs', suggested);
  assert.deepEqual(assigned, { assigned: 'Ctrl + Shift + Y', unassigned: false, suggested: '' });
  const reassigned = describeCommand([{ name: 'group-tabs', shortcut: '⇧⌘Y' }], 'group-tabs', suggested);
  assert.equal(reassigned.assigned, '⇧⌘Y');
  const unassigned = describeCommand([{ name: 'group-tabs', shortcut: '' }, { name: 'ungroup-tabs', shortcut: 'Alt+U' }], 'group-tabs', suggested);
  assert.deepEqual(unassigned, { assigned: '', unassigned: true, suggested: 'Alt + G (Mac ⌘⇧G)' });
  assert.equal(describeCommand([], 'ungroup-tabs', suggested).unassigned, true);
  assert.equal(describeCommand(null, 'group-tabs').suggested, '');
});

test('the default timers run where setTimeout and clearTimeout check their receiver, as in Chrome', async context => {
  const { setTimeout: realSet, clearTimeout: realClear } = globalThis;
  const strict = real => function (...args) {
    if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
    return real(...args);
  };
  globalThis.setTimeout = strict(realSet);
  globalThis.clearTimeout = strict(realClear);
  context.after(() => { globalThis.setTimeout = realSet; globalThis.clearTimeout = realClear; });
  const badges = [];
  const toolbar = createToolbar({
    action: { async setBadgeText({ text }) { badges.push(text); } },
    queryTabs: async () => [{ id: 101, active: true }]
  });
  await toolbar.finish(1, 'cleanup', { success: true, outcome: 'complete', groupsCreated: 3 });
  await toolbar.finish(1, 'cleanup', { success: true, outcome: 'complete', groupsCreated: 4 });
  assert.deepEqual(badges, ['3G', '4G']);
  toolbar.forget(1);
});

test('the default timers pass on the delay, cancel the earlier timer and return to idle on expiry', async context => {
  const { setTimeout: realSet, clearTimeout: realClear } = globalThis;
  context.after(() => { globalThis.setTimeout = realSet; globalThis.clearTimeout = realClear; });
  const started = [];
  const cleared = [];
  globalThis.setTimeout = (callback, ms) => started.push({ callback, ms });
  globalThis.clearTimeout = id => { cleared.push(id); };
  const badges = [];
  const toolbar = createToolbar({
    action: { async setBadgeText({ text }) { badges.push(text); } },
    queryTabs: async () => [{ id: 101, active: true }]
  });
  await toolbar.finish(1, 'cleanup', { success: true, outcome: 'complete', groupsCreated: 3 });
  await toolbar.finish(1, 'cleanup', { success: true, outcome: 'partial', groupsCreated: 4 });
  assert.deepEqual(started.map(timer => timer.ms), [2200, 3000]);
  assert.deepEqual(cleared, [1], 'only the first timer is cancelled');

  started[1].callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(badges, ['3G', '4!', '']);
});
