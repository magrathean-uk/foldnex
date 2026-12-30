import assert from 'node:assert/strict';
import test from 'node:test';

let moduleNumber = 0;
const freshState = () => import(`../src/group-state.js?group-state-test=${++moduleNumber}`);

function installStorage() {
  const stores = { local: {}, session: {}, sync: {} };
  const calls = { get: [], set: [], remove: [] };
  const makeArea = (area, store) => ({
    async get(keys) {
      calls.get.push({ area, keys });
      const list = Array.isArray(keys) ? keys : [keys];
      return structuredClone(Object.fromEntries(list.filter(key => key in store).map(key => [key, store[key]])));
    },
    async set(values) {
      calls.set.push({ area, values: structuredClone(values) });
      Object.assign(store, structuredClone(values));
    },
    async remove(keys) {
      calls.remove.push({ area, keys });
      for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key];
    }
  });
  globalThis.chrome = { storage: Object.fromEntries(Object.entries(stores).map(([area, store]) => [area, makeArea(area, store)])) };
  return { ...stores, calls };
}

test('private programmatic updates and renamed baselines stay in module memory', async () => {
  const { local, session, sync, calls } = installStorage();
  const state = await freshState();
  await state.markProgrammaticGroupUpdate(71, 'Private research', { incognito: true });
  assert.equal(await state.getGroupTitleBaseline(71), 'Private research');
  assert.equal(await state.consumeProgrammaticGroupUpdate({ id: 71, title: 'Private research' }), true);
  assert.equal(await state.consumeProgrammaticGroupUpdate({ id: 71, title: 'Private research' }), false);
  await state.setGroupTitleBaseline(71, 'Private user rename');
  assert.equal(await state.getGroupTitleBaseline(71), 'Private user rename');
  assert.deepEqual({ local, session, sync }, { local: {}, session: {}, sync: {} });
  assert.deepEqual(calls.get, [], 'private lookups never read shared title bookkeeping');
  assert.deepEqual(calls.set, [], 'no private title or update record is written to any storage area');
  assert.equal(calls.remove.length, 1, 'first recognition only removes legacy session remnants');
  assert.ok(!JSON.stringify(calls).includes('Private'));
});

test('explicit private flags isolate title state across extension page and worker modules', async () => {
  const { session, calls } = installStorage();
  const page = await freshState();
  const worker = await freshState();
  await page.markProgrammaticGroupUpdate(72, 'Page private name', { incognito: true });
  assert.equal(await worker.getGroupTitleBaseline(72, { incognito: true }), undefined);
  assert.equal(await worker.consumeProgrammaticGroupUpdate({ id: 72, title: 'Page private name' }, { incognito: true }), false);
  await worker.setGroupTitleBaseline(72, 'Worker private name', { incognito: true });
  assert.equal(await worker.getGroupTitleBaseline(72), 'Worker private name');
  assert.equal(await page.getGroupTitleBaseline(72), 'Page private name');
  assert.equal(await page.consumeProgrammaticGroupUpdate({ id: 72, title: 'Page private name' }), true);
  assert.deepEqual(session, {});
  assert.deepEqual(calls.get, []);
  assert.deepEqual(calls.set, []);
});

test('ordinary windows retain shared session coordination and adjacent update records', async () => {
  const { local, session, sync, calls } = installStorage();
  const page = await freshState();
  const worker = await freshState();
  await page.markProgrammaticGroupUpdate(81, 'Coding', { incognito: false });
  await page.markProgrammaticGroupUpdate(82, 'Recipes');
  assert.equal(await worker.getGroupTitleBaseline(81), 'Coding');
  assert.equal(await worker.consumeProgrammaticGroupUpdate({ id: 81, title: 'Coding' }), true);
  assert.equal(await worker.consumeProgrammaticGroupUpdate({ id: 81, title: 'Coding' }), false);
  assert.equal(await worker.consumeProgrammaticGroupUpdate({ id: 82, title: 'Recipes' }), true);
  await worker.setGroupTitleBaseline(81, 'Edited by user');
  assert.equal(await page.getGroupTitleBaseline(81), 'Edited by user');
  assert.deepEqual(local, {});
  assert.deepEqual(sync, {});
  assert.equal(session.foldnex_group_title_baseline_81, 'Edited by user');
  assert.ok(calls.set.every(call => call.area === 'session'));
});

test('the record of a refused update is dropped, and what the strip shows stays the starting point', async () => {
  for (const incognito of [false, true]) {
    const { session } = installStorage();
    const state = await freshState();
    await state.markProgrammaticGroupUpdate(74, 'Recipes', { incognito, color: 'blue', shownTitle: 'Dinner' });
    await state.retireProgrammaticGroupUpdate(74, { incognito });
    assert.equal(await state.consumeProgrammaticGroupUpdate({ id: 74, title: 'Recipes', color: 'blue' }, { incognito }), false);
    assert.equal(await state.getGroupTitleBaseline(74, { incognito }), 'Dinner');
    assert.deepEqual(session, incognito ? {} : { foldnex_group_title_baseline_74: 'Dinner' });
  }
});

test('a private expected title waits out other titles, is consumed once and expires', async () => {
  const { calls } = installStorage();
  const state = await freshState();
  await state.markProgrammaticGroupUpdate(73, 'Original private name', { incognito: true });
  assert.equal(await state.consumeProgrammaticGroupUpdate({ id: 73, title: 'Different private name' }), false);
  assert.equal(await state.consumeProgrammaticGroupUpdate({ id: 73, title: 'Original private name' }), true);
  assert.equal(await state.consumeProgrammaticGroupUpdate({ id: 73, title: 'Original private name' }), false);
  await state.markProgrammaticGroupUpdate(73, 'Expired private name');
  const originalNow = Date.now;
  const future = originalNow() + 61_000;
  try {
    Date.now = () => future;
    assert.equal(await state.consumeProgrammaticGroupUpdate({ id: 73, title: 'Expired private name' }), false);
  } finally {
    Date.now = originalNow;
  }
  assert.equal(await state.consumeProgrammaticGroupUpdate({ id: 73, title: 'Expired private name' }), false);
  assert.deepEqual(calls.set, []);
});

test('seeding writes no private or unresolved title to storage and keeps it in memory', async () => {
  const rows = [
    {
      name: 'TabGroup privacy comes from its window and old private session titles are removed',
      chromeApis: windowCalls => ({
        windows: {
          async get(windowId) { windowCalls.push(windowId); return { id: windowId, incognito: windowId === 2 }; }
        }
      }),
      stored: {
        foldnex_group_title_baseline_92: 'Legacy private title',
        foldnex_expected_group_update_92: { title: 'Legacy private title', expiresAt: Date.now() + 60_000 }
      },
      groups: [
        { id: 90, windowId: 1, title: 'Public code' },
        { id: 91, windowId: 1, title: 'Public recipes' },
        { id: 92, windowId: 2, title: 'Private work' },
        { id: 93, windowId: 2, title: 'Private notes', incognito: false },
        { id: 94, windowId: 2, title: '' }
      ],
      windowsAsked: [[1, 2], 'each window is resolved once per seed'],
      session: { foldnex_group_title_baseline_90: 'Public code', foldnex_group_title_baseline_91: 'Public recipes' },
      baselines: [[92, 'Private work'], [93, 'Private notes']],
      renamed: [94, 'Later private title'],
      untouched: ['local', 'sync'],
      absentFromCalls: ['Private', 'Legacy private']
    },
    {
      name: 'legacy privacy flags are accepted and unresolved privacy is kept in memory',
      groups: [
        { id: 95, title: 'Legacy private', incognito: true },
        { id: 96, title: 'Legacy public', incognito: false },
        { id: 97, title: 'Unresolved title' },
        null,
        { id: -1, title: 'Invalid group' }
      ],
      session: { foldnex_group_title_baseline_96: 'Legacy public' },
      baselines: [[95, 'Legacy private'], [97, 'Unresolved title']],
      absentFromWrites: ['Legacy private', 'Unresolved']
    },
    {
      name: 'member tabs establish privacy when the window API is absent',
      chromeApis: () => ({
        tabs: {
          async query({ groupId }) {
            if (groupId === 100) return [{ incognito: true }, { incognito: false }];
            if (groupId === 101) return [{ incognito: false }];
            return [];
          }
        }
      }),
      groups: [
        { id: 100, title: 'Private member title' },
        { id: 101, title: 'Public member title' },
        { id: 102, title: 'Unavailable members' }
      ],
      session: { foldnex_group_title_baseline_101: 'Public member title' },
      baselines: [[100, 'Private member title'], [102, 'Unavailable members']]
    },
    {
      name: 'privacy lookups that fail leave the name unresolved',
      chromeApis: () => ({
        windows: { get() { throw new Error('Window closed'); } },
        tabs: { async query() { throw new Error('Group closed'); } }
      }),
      groups: [{ id: 103, windowId: 3, title: 'Unresolved private research' }],
      session: {},
      writes: [],
      baselines: [[103, 'Unresolved private research']]
    }
  ];

  for (const row of rows) {
    const storage = installStorage();
    const state = await freshState();
    const windowCalls = [];
    Object.assign(chrome, row.chromeApis?.(windowCalls));
    Object.assign(storage.session, structuredClone(row.stored));
    await state.seedGroupTitleBaselines(row.groups);
    if (row.windowsAsked) assert.deepEqual(windowCalls, row.windowsAsked[0], `${row.name}: ${row.windowsAsked[1]}`);
    assert.deepEqual(storage.session, row.session, row.name);
    if (row.writes) assert.deepEqual(storage.calls.set, row.writes, row.name);
    for (const [id, title] of row.baselines) assert.equal(await state.getGroupTitleBaseline(id), title, `${row.name}: group ${id}`);
    if (row.renamed) {
      const [id, title] = row.renamed;
      await state.setGroupTitleBaseline(id, title);
      assert.equal(await state.getGroupTitleBaseline(id), title, `${row.name}: group ${id}`);
    }
    for (const area of row.untouched || []) assert.deepEqual(storage[area], {}, `${row.name}: ${area}`);
    for (const text of row.absentFromCalls || []) assert.ok(!JSON.stringify(storage.calls).includes(text), `${row.name}: ${text}`);
    for (const text of row.absentFromWrites || []) assert.ok(!JSON.stringify(storage.calls.set).includes(text), `${row.name}: ${text}`);
  }
});

test('removing a private group clears memory and allows an ID reused by an ordinary group', async () => {
  const { session } = installStorage();
  const state = await freshState();
  await state.markProgrammaticGroupUpdate(104, 'Private title', { incognito: true });
  await state.removeGroupState(104);
  assert.equal(await state.getGroupTitleBaseline(104), undefined);
  assert.equal(await state.consumeProgrammaticGroupUpdate({ id: 104, title: 'Private title' }), false);
  await state.markProgrammaticGroupUpdate(104, 'Public replacement', { incognito: false });
  assert.equal(session.foldnex_group_title_baseline_104, 'Public replacement');
  assert.equal(await state.consumeProgrammaticGroupUpdate({ id: 104, title: 'Public replacement' }), true);
});

test('a worker start keeps the known title of a group and gives a starting point only to groups without one', async () => {
  const { session } = installStorage();
  const state = await freshState();
  chrome.windows = { async get(id) { return { id, incognito: false }; } };
  session.foldnex_group_title_baseline_110 = 'Shopping';
  await state.noteUntitledGroup(111, 5000);
  await state.seedGroupTitleBaselines([
    { id: 110, windowId: 1, title: 'Invoices' },
    { id: 111, windowId: 1, title: 'Reading list' },
    { id: 112, windowId: 1, title: 'Recipes' },
    { id: 113, windowId: 1, title: '' }
  ]);
  assert.equal(await state.getGroupTitleBaseline(110), 'Shopping', 'the rename that woke the worker still shows as a difference');
  assert.equal(await state.getGroupTitleBaseline(111), undefined, 'a first title is still to be learned');
  assert.equal(await state.untitledGroupSince(111), 5000);
  assert.equal(await state.getGroupTitleBaseline(112), 'Recipes');
  assert.equal(await state.untitledGroupSince(113), undefined, 'not noted unless asked: Chrome may still be restoring groups');

  await state.seedGroupTitleBaselines([{ id: 113, windowId: 1, title: '' }], { noteUntitled: true });
  assert.ok(await state.untitledGroupSince(113) > 0);
  assert.equal(await state.getGroupTitleBaseline(113), undefined, 'an empty title is never a starting point');
  await state.removeGroupState(113);
  assert.equal(await state.untitledGroupSince(113), undefined);
});

test('a group that Foldnex has titled is never noted as untitled, and a private one leaves no note in storage', async () => {
  const { session } = installStorage();
  const state = await freshState();
  await state.markProgrammaticGroupUpdate(120, 'Recipes');
  await state.noteUntitledGroup(120);
  assert.equal(await state.untitledGroupSince(120), undefined);
  await state.markProgrammaticGroupUpdate(121, 'Private title', { incognito: true });
  await state.noteUntitledGroup(121);
  assert.equal(await state.untitledGroupSince(121), undefined);
  assert.ok(!Object.keys(session).some(key => key.endsWith('_121')));
});
