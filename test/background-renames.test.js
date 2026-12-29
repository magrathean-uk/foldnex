// What the service worker learns from the names and colours people give their groups.
import assert from 'node:assert/strict';
import test from 'node:test';

import { LearningCache, PlanMemory } from '../src/cache-engine.js';
import { executeTabGrouping } from '../src/grouper.js';
import { markProgrammaticGroupUpdate } from '../src/group-state.js';

import { installBrowser, installWorkerEvents, makeTopicTabs, sendMessage, sleep, waitFor } from './background-harness.js';

test('the worker resolves private group members before reading or writing group-title state', async () => {
  const W = 237;
  const group = { id: 237, windowId: W, title: 'Private research', color: 'blue' };
  const tabs = makeTopicTabs(W, 23700, { dev: 2 }).map(tab => ({ ...tab, incognito: true, groupId: group.id }));
  const { local, session } = installBrowser(tabs, { chromeGroups: [group] });
  const listeners = installWorkerEvents();
  await import('../background.js?private-group-event-boundary');
  await listeners.groupUpdated(group);
  await listeners.groupUpdated({ ...group, title: 'Private changed name' });
  assert.deepEqual(Object.keys(session).filter(key => /^foldnex_(expected_group_update|group_title_baseline)_/.test(key)), []);
  assert.ok(!(PlanMemory.STORAGE_KEY in local));
  assert.deepEqual(local[LearningCache.STORAGE_KEY] || [], []);
});

test('a colour picked after naming a group is learned and survives the next cleanup; one on an automatic name is not', async () => {
  const W = 322;
  const tabs = makeTopicTabs(W, 32200, { food: 3 }).map(tab => ({ ...tab, groupId: 71 }));
  const group = { id: 71, windowId: W, title: 'Food & Recipes', color: 'orange' };
  const { session } = installBrowser(tabs, { chromeGroups: [group] });
  const listeners = installWorkerEvents();
  await import('../background.js?colour-after-name');
  assert.ok(await waitFor(() => session.foldnex_group_title_baseline_71 === 'Food & Recipes'));
  const learned = async () => (await PlanMemory.read()).names.map(record => [record.n, record.c]);

  await listeners.groupUpdated({ ...group, color: 'cyan' });
  await listeners.groupUpdated({ ...group, color: 'red' });
  assert.deepEqual(await learned(), [], 'a colour does not turn an automatic name into the user\'s');

  const named = { ...group, title: 'Weeknight Dinners', color: 'red' };
  await listeners.groupUpdated(named);
  assert.deepEqual(await learned(), [['Weeknight Dinners', 'red']]);
  await listeners.groupUpdated({ ...named, color: 'purple' });
  assert.deepEqual(await learned(), [['Weeknight Dinners', 'purple']]);

  const result = await executeTabGrouping(W, { provider: 'offline', groupingStrategy: 'task' });
  assert.deepEqual(result.groups.map(item => [item.name, item.color]), [['Weeknight Dinners', 'purple']]);

  // Foldnex's own update is not a choice, and the colour picked after it is.
  await listeners.groupUpdated({ ...named, color: 'purple' });
  await listeners.groupUpdated({ ...named, color: 'green' });
  assert.deepEqual(await learned(), [['Weeknight Dinners', 'green']]);

  // Both listeners can run at once: a pick during Foldnex's own update is still the user's.
  await markProgrammaticGroupUpdate(71, named.title, { color: 'blue', shownTitle: named.title });
  await Promise.all([listeners.groupUpdated({ ...named, color: 'yellow' }), listeners.groupUpdated({ ...named, color: 'blue' })]);
  assert.deepEqual(await learned(), [['Weeknight Dinners', 'yellow']]);

  // A new browser session may not know the colour yet: a collapse then teaches nothing, a later pick does.
  delete session.foldnex_group_color_baseline_71;
  await listeners.groupUpdated({ ...named, color: 'pink', collapsed: true });
  assert.deepEqual(await learned(), [['Weeknight Dinners', 'yellow']]);
  await listeners.groupUpdated({ ...named, color: 'cyan' });
  assert.deepEqual(await learned(), [['Weeknight Dinners', 'cyan']]);
  listeners.groupRemoved({ id: 71 });
  assert.ok(await waitFor(() => !Object.keys(session).some(key => key.endsWith('_71'))), 'a closed group leaves no state');
});

test('an event from just before Foldnex\'s own title change, or after a refused one, is not a rename', async () => {
  const W = 323;
  const tabs = makeTopicTabs(W, 32300, { food: 3 }).map(tab => ({ ...tab, groupId: 72 }));
  const group = { id: 72, windowId: W, title: 'Old automatic name', color: 'orange', collapsed: true };
  const { session } = installBrowser(tabs, { chromeGroups: [group] });
  const listeners = installWorkerEvents();
  await import('../background.js?event-before-own-update');
  assert.ok(await waitFor(() => session.foldnex_group_color_baseline_72 === 'orange'));
  const learned = async () => (await PlanMemory.read()).names.map(record => [record.n, record.c]);
  const mark = () => markProgrammaticGroupUpdate(72, 'Recipes', { color: 'blue', shownTitle: group.title });

  // The active tab joins, so Chrome opens the group before the new title is set.
  await mark();
  await Promise.all([
    listeners.groupUpdated({ ...group, collapsed: false }),
    listeners.groupUpdated({ ...group, collapsed: false, title: 'Recipes', color: 'blue' })
  ]);
  await listeners.groupUpdated({ ...group, title: 'Recipes', color: 'blue' });
  assert.deepEqual(await learned(), []);
  assert.equal(session.foldnex_expected_group_update_72, undefined);
  // The old name typed again is the person's choice.
  await listeners.groupUpdated({ ...group, collapsed: false });
  assert.deepEqual(await learned(), [['Old automatic name', 'orange']]);

  // Chrome refused the title: the group still shows the old one, also when the record has expired.
  const before = await learned();
  await mark();
  await listeners.groupUpdated(group);
  session.foldnex_expected_group_update_72.expiresAt = 0;
  await listeners.groupUpdated({ ...group, collapsed: false });
  assert.deepEqual(await learned(), before);
  assert.equal(session.foldnex_group_title_baseline_72, group.title);
});

/** A window with one group of food tabs, and what the worker has learned about names. */
async function startNamingWorker(name, W, group, { quiet = false } = {}) {
  const tabs = makeTopicTabs(W, W * 100, { food: 3, travel: 2 }).map((tab, index) => ({ ...tab, groupId: index < 3 ? group.id : -1 }));
  const { session, sync } = installBrowser(tabs, { sync: { provider: 'offline', setupChoice: 'offline', groupingStrategy: 'task' }, chromeGroups: [{ windowId: W, color: 'grey', ...group }] });
  if (!quiet) session.foldnex_session_started_v1 = true;
  const listeners = installWorkerEvents();
  chrome.runtime.sendMessage = async () => {};
  await import(`../background.js?naming-${name}`);
  await sleep(20);
  const retitle = title => listeners.groupUpdated({ windowId: W, color: 'grey', ...group, title });
  /** One title after another, as the group editor reports them; resolves once the last one is settled. */
  const type = async titles => {
    const events = [];
    for (const title of titles) {
      events.push(retitle(title));
      await sleep(15);
    }
    await Promise.all(events);
  };
  const learned = async () => (await PlanMemory.read()).names.filter(record => record.s === 'user').map(record => record.n);
  return { listeners, session, sync, retitle, type, learned };
}

test('a name the person gives after Chrome refused Foldnex the same one is learned as theirs', async t => {
  t.mock.method(console, 'warn', () => {});
  t.mock.method(console, 'error', () => {});
  const W = 277;
  const { listeners, sync, session, learned } = await startNamingWorker('refused-title', W, { id: 77, title: 'Untidy' });
  const wanted = [];
  const { update } = chrome.tabGroups;
  chrome.tabGroups.update = async (id, details) => { wanted.push({ id, ...details }); throw new Error('Synthetic refusal'); };
  const answer = await sendMessage(listeners, { type: 'TRIGGER_GROUPING', windowId: W });
  chrome.tabGroups.update = update;
  assert.ok(answer.result.titlesFailed > 0);
  assert.deepEqual(Object.keys(session).filter(key => key.startsWith('foldnex_expected_group_update_')), []);
  const { title, color } = wanted.find(({ id }) => id === 77);
  await listeners.groupUpdated({ id: 77, windowId: W, title, color });
  assert.deepEqual(await learned(), [title]);
  sync.groupingStrategy = 'site';
});

test('only a name that stands is learned: not the letters on the way, nor what is left of a cleared one', async () => {
  const { retitle, type, learned } = await startNamingWorker('typing', 278, { id: 78, title: 'Side Project' });
  await type(['Side Projec', 'Side Pro', 'Side', 'S', '']);
  assert.deepEqual(await learned(), [], 'a cleared name teaches nothing');

  await type(['W', 'We', 'Weeknight Dinners']);
  assert.deepEqual(await learned(), ['Weeknight Dinners']);

  await type(['Weeknight', 'Weeknight Dinners']);
  assert.deepEqual(await learned(), ['Weeknight Dinners'], 'a name put back changes nothing');

  // Events so close together that they are handled side by side: the last one counts.
  await Promise.all(['Weeknight', 'W', ''].map(title => retitle(title)));
  assert.deepEqual(await learned(), ['Weeknight Dinners']);
});

test('a name typed just before the click is learned before the cleanup starts', async () => {
  const W = 279;
  const { listeners, sync, retitle, learned } = await startNamingWorker('before-click', W, { id: 79, title: 'Food & Recipes' });
  retitle('Weeknight Dinners');
  await sleep(50);
  assert.deepEqual(await learned(), []);
  const answer = await sendMessage(listeners, { type: 'TRIGGER_GROUPING', windowId: W });
  assert.equal(answer.success, true);
  assert.deepEqual(await learned(), ['Weeknight Dinners']);
  assert.ok(answer.result.groups.some(group => group.name === 'Weeknight Dinners'), 'and this cleanup already uses it');
  sync.groupingStrategy = 'site';
});

test('a half-typed name is not learned when Foldnex removes its group, whenever Chrome reports the removal', async () => {
  for (const [W, reported] of [[285, 'during'], [286, 'after']]) {
    const { listeners, sync, retitle, learned } = await startNamingWorker(`removed-${reported}`, W, { id: W, title: 'Food & Recipes' });
    const group = { id: W, windowId: W, title: 'Wee', color: 'grey' };
    const { ungroup } = chrome.tabs;
    const { query } = chrome.tabGroups;
    let removed = null;
    chrome.tabs.ungroup = async ids => {
      retitle('Wee');
      await sleep(20);
      await ungroup(ids);
      chrome.tabGroups.query = async details => (await query(details)).filter(item => item.id !== W);
      if (reported === 'during') removed = listeners.groupRemoved(group);
      await sleep(20);
    };
    const answer = await sendMessage(listeners, { type: 'UNGROUP_ALL', windowId: W });
    assert.equal(answer.success, true);
    if (reported === 'after') removed = listeners.groupRemoved(group);
    await removed;
    await sleep(50);
    assert.deepEqual(await learned(), [], reported);
    sync.groupingStrategy = 'site';
  }
});

test('a rename that wakes the worker is learned although the start reads the new title', async () => {
  const W = 280;
  const { session, sync } = await startNamingWorker('first-start', W, { id: 80, title: 'Shopping' });
  assert.equal(session.foldnex_group_title_baseline_80, 'Shopping');
  // The worker stops; the person pastes a name, which starts the next one.
  const [group] = await chrome.tabGroups.query({});
  await chrome.tabGroups.update(80, { title: 'Invoices' });
  const next = installWorkerEvents();
  await import('../background.js?naming-woken');
  await sleep(20);
  await next.groupUpdated({ ...group, title: 'Invoices' });
  assert.deepEqual((await PlanMemory.read()).names.map(record => record.n), ['Invoices']);
  sync.groupingStrategy = 'site';
});

test('the first name of a person\'s own new group is learned in one step; Foldnex\'s and restored ones are not', async () => {
  const own = await startNamingWorker('own-group', 281, { id: 81, title: '' });
  await own.listeners.groupCreated({ id: 81, windowId: 281, title: '', color: 'grey' });
  await sleep(550);
  await own.retitle('Weeknight Dinners');
  assert.deepEqual(await own.learned(), ['Weeknight Dinners']);

  const made = await startNamingWorker('foldnex-group', 282, { id: 82, title: '' });
  await made.listeners.groupCreated({ id: 82, windowId: 282, title: '', color: 'grey' });
  await sleep(550);
  await markProgrammaticGroupUpdate(82, 'Food & Recipes', { color: 'grey' });
  await made.retitle('Food & Recipes');
  await made.retitle('Food & Recipes');
  assert.deepEqual(await made.learned(), []);

  // Chrome titles a group it reopens at once.
  const reopened = await startNamingWorker('reopened-group', 283, { id: 83, title: 'Food & Recipes' });
  delete reopened.session.foldnex_group_title_baseline_83;
  await reopened.listeners.groupCreated({ id: 83, windowId: 283, title: '', color: 'grey' });
  await reopened.retitle('Food & Recipes');
  assert.deepEqual(await reopened.learned(), []);

  // Just after a browser start nothing is noted, however late the title comes.
  const restored = await startNamingWorker('restored-group', 284, { id: 84, title: '' }, { quiet: true });
  await restored.listeners.groupCreated({ id: 84, windowId: 284, title: '', color: 'grey' });
  await sleep(550);
  await restored.retitle('Food & Recipes');
  assert.deepEqual(await restored.learned(), []);
  assert.equal(restored.session.foldnex_group_title_baseline_84, 'Food & Recipes');
});
