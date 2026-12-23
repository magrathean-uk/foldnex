import assert from 'node:assert/strict';
import test from 'node:test';

import { planOutputBudget } from '../src/ai-engine.js';
import { MAX_GROUPS } from '../src/group-policy.js';
import { ExactResultCache, LearningCache, PlanMemory, PlanOfferStore, WindowPlanStore } from '../src/cache-engine.js';
import { applyPlanOffer, cancelPlanWork, executeTabGrouping, getPlanOffer } from '../src/grouper.js';
import { enforcePlan, validateGroupName } from '../src/planner.js';

import { installBrowser, installProvider, makeTabs, membership, OPENAI, sleep, topicFolders, waitFor } from './plan-harness.js';

// Regression tests for the Phase 1 review (2026-11-22). Each test names the
// review finding it covers.

const LATE = { budgetMs: 300 };

/** Run a late click and wait until its plan is offered. */
async function lateOffer(windowId, settings = OPENAI, options = {}) {
  const offers = [];
  const result = await executeTabGrouping(windowId, settings, { ...LATE, onPlanOffer: id => offers.push(id), ...options });
  assert.equal(result.source, 'plan-pending');
  assert.ok(await waitFor(async () => offers.length > 0 && Boolean(await PlanOfferStore.get(windowId))), 'the late plan is offered');
  return { result, offers };
}

function addRule(local, host, category) {
  const rules = local[LearningCache.STORAGE_KEY] || [];
  local[LearningCache.STORAGE_KEY] = [...rules, { pattern: `${host}/*`, category, source: 'manual_rule', confidence: 1, userOverride: true }];
}

test('finding 1: a schema rejection falls back locally with no second request, and the next plan goes out in JSON mode', async () => {
  const tabs = makeTabs(501, 50100);
  installBrowser(tabs);
  const settings = { ...OPENAI, openaiModel: 'gpt-5.4-mini' };
  const original = globalThis.fetch;
  const formats = [];
  globalThis.fetch = async (url, { body }) => {
    const payload = JSON.parse(body);
    formats.push(payload.response_format.type);
    if (payload.response_format.type === 'json_schema') {
      return { ok: false, status: 400, async json() { return { error: { message: 'Unsupported response_format', param: 'response_format' } }; } };
    }
    const user = payload.messages.at(-1).content;
    const rows = JSON.parse(user.slice(user.indexOf('{"tabs":'))).tabs;
    return { ok: true, async json() { return { choices: [{ message: { content: JSON.stringify(topicFolders(rows)) } }] }; } };
  };
  try {
    const first = await executeTabGrouping(501, settings);
    assert.deepEqual(formats, ['json_schema'], 'the click sends one request');
    assert.equal(first.source, 'offline-fallback');
    assert.equal(first.fallbackUsed, true);

    const second = await executeTabGrouping(501, settings);
    assert.deepEqual(formats, ['json_schema', 'json_object'], 'the next plan request uses JSON mode');
    assert.equal(second.source, 'cloud-plan');
  } finally {
    globalThis.fetch = original;
  }
});

test('finding 2: the plan uses the lowest effort the model supports and a bounded budget, and reports the effort sent', async () => {
  const cases = [
    // [settings, tabs, expected effort, expected budget]
    [{ ...OPENAI, openaiModel: 'gpt-6-luna', openaiReasoningEffort: 'max' }, 8, 'none', planOutputBudget(8)],
    [{ ...OPENAI, openaiModel: 'gpt-5.5', openaiReasoningEffort: 'high' }, 8, 'low', planOutputBudget(8) + 2048],
    [{ ...OPENAI, openaiModel: 'gpt-5.5', openaiReasoningEffort: 'high' }, 200, 'low', planOutputBudget(200) + 2048],
    [{ ...OPENAI, openaiModel: 'gpt-5.5' }, 700, 'low', 8192]
  ];
  let windowId = 502;
  for (const [settings, count, effort, budget] of cases) {
    windowId++;
    const tabs = makeTabs(windowId, windowId * 1000, { count });
    installBrowser(tabs);
    const provider = installProvider();
    try {
      const result = await executeTabGrouping(windowId, settings);
      assert.equal(provider.requests.length, 1);
      const { payload } = provider.requests[0];
      assert.equal(payload.reasoning_effort, effort, `${settings.openaiModel} ${count}`);
      assert.equal(payload.max_completion_tokens, budget, `${settings.openaiModel} ${count}`);
      assert.equal(result.reasoningEffort, effort);
      const run = (await chrome.storage.local.get('foldnex_last_run')).foldnex_last_run;
      assert.equal(run.reasoningEffort, effort);
    } finally {
      provider.restore();
    }
  }
});

test('finding 3: an answer that lands after the deadline is late even while local work is still busy', async () => {
  const tabs = makeTabs(510, 51000);
  installBrowser(tabs);
  const provider = installProvider({ delayMs: 400 });
  const get = chrome.storage.local.get;
  chrome.storage.local.get = async keys => {
    if (Array.isArray(keys) ? keys.includes('foldnex_plan_memory_v1') : keys === 'foldnex_plan_memory_v1') await sleep(600);
    return get(keys);
  };
  try {
    const result = await executeTabGrouping(510, OPENAI, { budgetMs: 700 });
    assert.equal(result.source, 'plan-pending');
    assert.equal(result.deadlineHit, true);
  } finally {
    provider.restore();
  }
});

test('finding 4: a late request is only offered; a repeat click on reordered tabs sends nothing and applies nothing', async () => {
  const tabs = makeTabs(511, 51100);
  const { calls } = installBrowser(tabs);
  const provider = installProvider({ delayMs: 400 });
  const offers = [];
  try {
    const first = await executeTabGrouping(511, OPENAI, { ...LATE, onPlanOffer: id => offers.push(id) });
    assert.equal(first.source, 'plan-pending');
    const localGroups = calls.group.length;
    tabs.reverse();
    tabs.forEach((tab, index) => { tab.index = index; });
    const second = await executeTabGrouping(511, OPENAI);
    assert.equal(provider.requests.length, 1, 'the late request is not sent again');
    assert.equal(second.source, 'plan-pending');
    assert.equal(second.planPending, true);
    assert.equal(calls.group.length, localGroups, 'the strip is left as it is');
    assert.ok(await waitFor(() => offers.length === 1));
    assert.equal(calls.group.length, localGroups, 'a late answer is never applied without Apply');

    // The offer keeps the ordinal mapping of the request that was sent.
    const applied = await applyPlanOffer(511, OPENAI);
    assert.equal(applied.success, true);
    const coding = tabs.filter(tab => /react|rust/i.test(tab.title)).map(tab => tab.id);
    const side = applied.groups.find(group => group.name === 'Side Project');
    assert.deepEqual([...side.tabIds].sort(), [...coding].sort());
  } finally {
    provider.restore();
  }
});

test('finding 4: two windows with identical rows each send their own request', async () => {
  const a = makeTabs(512, 51200);
  const b = a.map(tab => ({ ...tab, id: tab.id + 100, windowId: 513 }));
  installBrowser([...a, ...b]);
  const provider = installProvider({ delayMs: 300 });
  const offers = [];
  try {
    await executeTabGrouping(512, OPENAI, { ...LATE, onPlanOffer: id => offers.push(id) });
    await executeTabGrouping(513, OPENAI, { ...LATE, onPlanOffer: id => offers.push(id) });
    assert.equal(provider.requests.length, 2);
    assert.ok(await waitFor(() => offers.length === 2));
    assert.deepEqual(offers.sort(), [512, 513]);
  } finally {
    provider.restore();
  }
});

test('finding 5: when locked groups fill the cap no request is sent and the total stays within MAX_GROUPS', async () => {
  const tabs = makeTabs(514, 51400, { count: 12 });
  const { local } = installBrowser(tabs);
  await LearningCache.ensureSchema();
  tabs.slice(0, 10).forEach((tab, index) => addRule(local, new URL(tab.url).hostname.replace(/^www\./, ''), `Rule ${index}`));
  const provider = installProvider({ answer: () => ({ folders: [{ name: 'Project', ids: [0, 1] }] }) });
  try {
    const result = await executeTabGrouping(514, OPENAI);
    assert.equal(provider.requests.length, 0);
    assert.ok(result.groups.length <= MAX_GROUPS, `${result.groups.length} groups`);
    assert.equal(result.groups.filter(group => group.locked).length, 10);
    assert.equal(result.unplacedTabs, 2);
  } finally {
    provider.restore();
  }
});

test('finding 6: a Review Later-only answer keeps the local result without calling the engine unavailable, and offers nothing when late', async () => {
  const answer = rows => ({ folders: [{ name: 'Review Later', ids: rows.map(row => row[0]) }] });
  const tabs = makeTabs(515, 51500);
  installBrowser(tabs);
  const provider = installProvider({ answer });
  try {
    const result = await executeTabGrouping(515, OPENAI);
    assert.equal(provider.requests.length, 1);
    assert.equal(result.fallbackUsed, false);
    assert.equal(result.fallbackCode, null);
    assert.equal(result.planReviewOnly, true);
    assert.ok(result.qualityFlags.includes('plan_review_only'));
    assert.ok(result.groups.length > 1, 'the local result is kept');
  } finally {
    provider.restore();
  }

  const lateTabs = makeTabs(516, 51600);
  installBrowser(lateTabs);
  const late = installProvider({ answer, delayMs: 200 });
  const offers = [];
  const failures = [];
  try {
    await executeTabGrouping(516, OPENAI, { ...LATE, onPlanOffer: id => offers.push(id), onPlanFailed: id => failures.push(id) });
    assert.ok(await waitFor(() => failures.length === 1));
    assert.deepEqual(offers, []);
    assert.equal(await PlanOfferStore.get(516), null);
  } finally {
    late.restore();
  }
});

test('finding 7: two cohorts the user renamed alike merge; two folders with the same local name stay apart', async () => {
  const tabs = makeTabs(517, 51700);
  installBrowser(tabs);
  const provider = installProvider();
  try {
    await LearningCache.learnGroupRename(tabs.filter((_, index) => index % 4 < 2), 'Same Name', 'blue');
    await LearningCache.learnGroupRename(tabs.filter((_, index) => index % 4 >= 2), 'Same Name', 'green');
    const result = await executeTabGrouping(517, OPENAI);
    assert.deepEqual(result.groups.map(group => [group.name, group.tabIds.length]), [['Same Name', 8]]);
  } finally {
    provider.restore();
  }

  const travel = makeTabs(518, 51800);
  installBrowser(travel);
  // Both folders hold travel tabs and have unusable names: each falls back to the local name.
  const fallback = installProvider({ answer: () => ({ folders: [{ name: '', ids: [2, 6] }, { name: '!!', ids: [3, 7] }] }) });
  try {
    const result = await executeTabGrouping(518, OPENAI);
    const folders = result.groups.filter(group => group.tabIds.some(id => [51802, 51803].includes(id)));
    assert.equal(folders.length, 2);
    assert.notEqual(folders[0].name.toLowerCase(), folders[1].name.toLowerCase());
    assert.deepEqual(membership(folders), ['51802,51806', '51803,51807']);
  } finally {
    fallback.restore();
  }
});

test('finding 8: an oversized raw folder name is rejected before normalising and validation stays linear', () => {
  assert.equal(validateGroupName(`Japan${' '.repeat(200)}Trip`), null);
  assert.equal(validateGroupName('Japan Trip'), 'Japan Trip');
  const tabs = makeTabs(519, 51900, { count: 2 });
  for (const length of [32000, 200000]) {
    const startedAt = performance.now();
    enforcePlan({ folders: [{ name: `A${'-'.repeat(length)}B`, ids: [0, 1] }] }, tabs);
    // Typically under 5 ms; a quadratic trim takes many seconds. The margin is wide so a loaded machine or a GC pause does not fail it.
    assert.ok(performance.now() - startedAt < 2000, `${length} characters`);
  }
  // Linear trimming of a name inside the limit.
  const startedAt = performance.now();
  validateGroupName(`A${' -'.repeat(99)}`);
  assert.ok(performance.now() - startedAt < 1000);
});

test('finding 9: closing the window stops its request, with no offer and no announcement', async () => {
  const tabs = makeTabs(520, 52000);
  installBrowser(tabs);
  const provider = installProvider({ delayMs: 200 });
  const told = [];
  try {
    const click = await executeTabGrouping(520, OPENAI, { ...LATE, onPlanOffer: id => told.push(['offer', id]), onPlanFailed: id => told.push(['failed', id]) });
    assert.equal(click.source, 'plan-pending');
    assert.equal(provider.requests.length, 1);
    assert.equal(provider.requests[0].aborted, false);
    // The tabs are still listed, so only the cancellation can end the work.
    cancelPlanWork(520);
    assert.equal(provider.requests[0].aborted, true, 'the running request is stopped');
    await sleep(350);
    assert.deepEqual(told, []);
    assert.equal(await PlanOfferStore.get(520), null);
  } finally {
    provider.restore();
  }
});

test('finding 9: an offer is verified against the live window before it is stored or announced', async () => {
  const tabs = makeTabs(521, 52100);
  installBrowser(tabs);
  const provider = installProvider({ delayMs: 200 });
  const offers = [];
  try {
    await executeTabGrouping(521, OPENAI, { ...LATE, onPlanOffer: id => offers.push(id) });
    // A tab is closed while the request is out; no removal event cancels it.
    tabs.pop();
    await sleep(350);
    assert.deepEqual(offers, []);
    assert.equal(await PlanOfferStore.get(521), null);
  } finally {
    provider.restore();
  }
});

test('finding 10: a fragment change or a manual group change since the local result drops the offer', async () => {
  const tabs = makeTabs(522, 52200);
  tabs[0].url += '#/old';
  const { session } = installBrowser(tabs);
  const provider = installProvider({ delayMs: 100 });
  try {
    await lateOffer(522);
    const stored = JSON.stringify(session);
    assert.ok(!stored.includes('#/old') && !stored.includes(tabs[0].url), 'no URL is stored in clear');
    tabs[0].url = tabs[0].url.replace('#/old', '#/new');
    assert.equal(await getPlanOffer(522, { verify: true, settings: OPENAI }), null);
  } finally {
    provider.restore();
  }

  const moved = makeTabs(523, 52300);
  const { calls } = installBrowser(moved);
  const again = installProvider({ delayMs: 100 });
  try {
    await lateOffer(523);
    const before = calls.group.length;
    moved[0].groupId = 42;
    const result = await applyPlanOffer(523, OPENAI);
    assert.equal(result.success, false);
    assert.equal(result.reason, 'changed');
    assert.equal(moved[0].groupId, 42);
    assert.equal(calls.group.length, before);
  } finally {
    again.restore();
  }
});

test('finding 11: with another engine, model or strategy the offer waits but is not applied; a changed manual rule drops it', async () => {
  const tabs = makeTabs(524, 52400);
  const { local } = installBrowser(tabs);
  const provider = installProvider({ delayMs: 100 });
  try {
    await lateOffer(524);
    const strip = tabs.map(tab => tab.groupId);
    const { createdAt } = await PlanOfferStore.get(524);
    for (const other of [{ provider: 'offline' }, { openaiModel: 'gpt-5.5' }, { groupingStrategy: 'site' }]) {
      const settings = { ...OPENAI, ...other };
      assert.deepEqual(await getPlanOffer(524, { verify: true, settings }), {
        windowId: 524, groups: 2, createdAt, settingsChanged: true, madeWith: { provider: 'openai', strategy: 'task' }
      });
      const refused = await applyPlanOffer(524, settings);
      assert.equal(refused.success, false);
      assert.equal(refused.reason, 'settings-changed');
    }
    assert.deepEqual(tabs.map(tab => tab.groupId), strip);
    assert.deepEqual(await getPlanOffer(524, { verify: true, settings: OPENAI }), { windowId: 524, groups: 2, createdAt }, 'the settings are back');

    await LearningCache.ensureSchema();
    addRule(local, 'site-52400.com', 'Manual Project');
    assert.equal(await getPlanOffer(524, { verify: true, settings: OPENAI }), null);
    local[LearningCache.STORAGE_KEY] = [];

    await lateOffer(524);
    const before = provider.requests.length;
    const repeat = await executeTabGrouping(524, { ...OPENAI, openaiModel: 'gpt-5.5' }, LATE);
    assert.notEqual(repeat.source, 'plan-offer-pending');
    assert.equal(provider.requests.length, before + 1);
  } finally {
    provider.restore();
  }
});

test('finding 12: Apply rechecks the epoch and the window immediately before it changes the strip', async () => {
  const tabs = makeTabs(525, 52500);
  const { calls } = installBrowser(tabs);
  const provider = installProvider({ delayMs: 100 });
  const original = LearningCache.applyGroupPreferences;
  try {
    await lateOffer(525);
    const before = calls.group.length;
    LearningCache.applyGroupPreferences = async (groups, live) => {
      await LearningCache.resetRules();
      return original.call(LearningCache, groups, live);
    };
    const reset = await applyPlanOffer(525, OPENAI);
    assert.equal(reset.success, false);
    assert.equal(calls.group.length, before);
  } finally {
    LearningCache.applyGroupPreferences = original;
    provider.restore();
  }

  const moving = makeTabs(526, 52600);
  const browser = installBrowser(moving);
  const again = installProvider({ delayMs: 100 });
  try {
    await lateOffer(526);
    const before = browser.calls.group.length;
    LearningCache.applyGroupPreferences = async (groups, live) => {
      moving[0].url = 'https://navigated.example/new-page';
      return original.call(LearningCache, groups, live);
    };
    const result = await applyPlanOffer(526, OPENAI);
    assert.equal(result.success, false);
    assert.equal(result.reason, 'changed');
    assert.equal(browser.calls.group.length, before);
  } finally {
    LearningCache.applyGroupPreferences = original;
    again.restore();
  }
});

test('finding 13: Apply reports a Chrome refusal and keeps the offer and the caches untouched', async () => {
  const tabs = makeTabs(527, 52700);
  const { local } = installBrowser(tabs);
  const provider = installProvider({ delayMs: 100 });
  try {
    await lateOffer(527);
    const exactBefore = JSON.stringify(local[ExactResultCache.STORAGE_KEY] || []);
    const planBefore = await WindowPlanStore.get(527);
    chrome.tabs.group = async () => { throw new Error('Synthetic Chrome grouping error'); };
    const result = await applyPlanOffer(527, OPENAI);
    assert.equal(result.success, false);
    assert.equal(result.reason, 'failed');
    assert.ok(await PlanOfferStore.get(527), 'the offer is kept');
    assert.equal(JSON.stringify(local[ExactResultCache.STORAGE_KEY] || []), exactBefore);
    assert.deepEqual(await WindowPlanStore.get(527), planBefore);
  } finally {
    provider.restore();
  }
});

test('finding 14: a private window reads no offer and no cache on lookup, Apply or click', async () => {
  const tabs = makeTabs(528, 52800, { incognito: true });
  installBrowser(tabs);
  const reads = [];
  for (const area of ['local', 'session']) {
    const get = chrome.storage[area].get;
    chrome.storage[area].get = async keys => {
      reads.push(...(Array.isArray(keys) ? keys : [keys]).map(String));
      return get(keys);
    };
  }
  const provider = installProvider();
  try {
    assert.equal(await getPlanOffer(528, { verify: true, settings: OPENAI }), null);
    assert.equal((await applyPlanOffer(528, OPENAI)).success, false);
    await executeTabGrouping(528, OPENAI);
    const forbidden = reads.filter(key => key.startsWith(PlanOfferStore.KEY_PREFIX) || key.startsWith(WindowPlanStore.KEY_PREFIX)
      || [ExactResultCache.STORAGE_KEY, 'foldnex_tab_labels_v1', 'foldnex_plan_memory_v1'].includes(key));
    assert.deepEqual(forbidden, []);
  } finally {
    provider.restore();
  }
});

test('finding 15: an unchanged window reuses its applied plan when the exact cache has aged out or a rename cleared it', async () => {
  const tabs = makeTabs(529, 52900);
  const { local } = installBrowser(tabs);
  const provider = installProvider();
  try {
    const first = await executeTabGrouping(529, OPENAI);
    assert.equal(first.source, 'cloud-plan');
    local[ExactResultCache.STORAGE_KEY][0].createdAt -= 7 * 60 * 60 * 1000;
    const second = await executeTabGrouping(529, OPENAI);
    assert.equal(provider.requests.length, 1);
    assert.equal(second.source, 'stored-plan');
    assert.deepEqual(membership(second.groups), membership(first.groups));

    const side = first.groups.find(group => group.name === 'Side Project');
    await LearningCache.learnGroupRename(tabs.filter(tab => side.tabIds.includes(tab.id)), 'Weekend Code', 'green');
    const third = await executeTabGrouping(529, OPENAI);
    assert.equal(provider.requests.length, 1);
    assert.equal(third.source, 'stored-plan');
    assert.ok(third.groups.some(group => group.name === 'Weekend Code'));
  } finally {
    provider.restore();
  }

  // A local stand-in is not reused.
  const failing = makeTabs(530, 53000);
  installBrowser(failing);
  const broken = installProvider({ status: 500 });
  try {
    await executeTabGrouping(530, OPENAI);
    await executeTabGrouping(530, OPENAI);
    assert.equal(broken.requests.length, 2);
  } finally {
    broken.restore();
  }
});

test('minor 1: a late request that fails is reported so the popup can update its status', async () => {
  const tabs = makeTabs(531, 53100);
  installBrowser(tabs);
  const provider = installProvider({ delayMs: 150, status: 500 });
  const failures = [];
  try {
    const result = await executeTabGrouping(531, OPENAI, { ...LATE, onPlanFailed: (...args) => failures.push(args) });
    assert.equal(result.source, 'plan-pending');
    assert.ok(await waitFor(() => failures.length === 1));
    assert.deepEqual(failures, [[531, { code: 'provider_error', httpStatus: 500 }]]);
    const run = async () => (await chrome.storage.local.get('foldnex_last_run')).foldnex_last_run;
    assert.ok(await waitFor(async () => (await run()).source === 'plan-failed'), 'the record no longer says that the request is running');
    const record = await run();
    assert.equal(record.fallbackCode, 'provider_error');
    assert.equal(record.fallbackDetail, 'Provider returned HTTP 500');
    assert.equal(record.groupsCreated, result.groupsCreated, 'the rest of the record stays');
  } finally {
    provider.restore();
  }
});

test('a late failure leaves the record of a newer cleanup alone, and cancelled work ends its record without a reason', async () => {
  const tabs = [...makeTabs(532, 53200), ...makeTabs(533, 53300)];
  installBrowser(tabs);
  let release;
  const provider = installProvider({ status: 500, gate: new Promise(resolve => { release = resolve; }) });
  const failures = [];
  const run = async () => (await chrome.storage.local.get('foldnex_last_run')).foldnex_last_run;
  try {
    await executeTabGrouping(532, OPENAI, { ...LATE, onPlanFailed: id => failures.push(id) });
    await executeTabGrouping(533, { provider: 'offline', groupingStrategy: 'task' });
    const newer = await run();
    assert.equal(newer.source, 'offline');
    release();
    assert.ok(await waitFor(() => failures.length === 1));
    await sleep(50);
    assert.deepEqual(await run(), newer);
  } finally {
    release();
    provider.restore();
  }

  let land;
  const flying = installProvider({ gate: new Promise(resolve => { land = resolve; }) });
  try {
    await executeTabGrouping(532, OPENAI, { ...LATE, onPlanFailed: id => failures.push(id) });
    assert.equal((await run()).source, 'plan-pending');
    cancelPlanWork(532);
    land();
    assert.ok(await waitFor(async () => (await run()).source === 'plan-failed'));
    assert.equal((await run()).fallbackCode, null);
    assert.equal(failures.length, 1, 'cancelled work announces nothing');
  } finally {
    land();
    flying.restore();
  }
});

test('a late plan that is offered completes the record with the usage the provider reported', async () => {
  installBrowser(makeTabs(534, 53400));
  const provider = installProvider({ delayMs: 100 });
  const run = async () => (await chrome.storage.local.get('foldnex_last_run')).foldnex_last_run;
  try {
    await lateOffer(534);
    assert.ok(await waitFor(async () => (await run()).usageReported === true));
    const record = await run();
    assert.equal(record.source, 'plan-pending', 'no plan is on the strip yet');
    assert.equal(record.promptTokens, 50);
    assert.equal(record.completionTokens, 20);
  } finally {
    provider.restore();
  }
});

test('Apply uses a group name the person typed while the answer was out, and a repeated cleanup keeps it', async () => {
  const tabs = makeTabs(535, 53500);
  installBrowser(tabs);
  const provider = installProvider({ delayMs: 100 });
  try {
    await lateOffer(535);
    // Two of the four tabs of the offered travel group.
    await PlanMemory.recordUserRename({ tabs: [tabs[2], tabs[6]], name: 'Japan 2027', color: 'pink', keys: [] });
    const applied = await applyPlanOffer(535, OPENAI);
    assert.equal(applied.success, true);
    const shown = result => result.groups.map(group => [group.name, group.tabIds.length]).sort();
    assert.deepEqual(shown(applied), [['Japan 2027', 4], ['Side Project', 4]]);
    assert.equal(applied.groups.find(group => group.name === 'Japan 2027').color, 'pink');
    const repeat = await executeTabGrouping(535, OPENAI);
    assert.equal(repeat.source, 'exact-cache');
    assert.deepEqual(shown(repeat), shown(applied));
  } finally {
    provider.restore();
  }
});

test('a URL rule keeps its name and colour over an earlier rename of the same tabs; a renamed Socials group keeps its name', async () => {
  const setUp = async W => {
    const tabs = makeTabs(W, W * 100);
    tabs[4].url = 'https://www.facebook.com/feed';
    tabs[5].url = 'https://www.facebook.com/events';
    const { local } = installBrowser(tabs);
    await LearningCache.ensureSchema();
    await LearningCache.learnGroupRename(tabs.slice(0, 2), 'Acme', 'blue');
    await LearningCache.learnGroupRename(tabs.slice(4, 6), 'Friends', 'pink');
    local[LearningCache.STORAGE_KEY] = tabs.slice(0, 2).map(tab => ({
      pattern: `${new URL(tab.url).hostname.replace(/^www\./, '')}/*`, category: 'Client work', color: 'red', source: 'manual_rule', confidence: 1, userOverride: true
    }));
    return tabs;
  };
  const check = (result, tabs) => {
    const groupOf = tab => result.groups.find(group => group.tabIds.includes(tab.id));
    assert.deepEqual([groupOf(tabs[0]).name, groupOf(tabs[0]).color, groupOf(tabs[0]).tabIds.length], ['Client work', 'red', 2]);
    assert.equal(groupOf(tabs[4]).name, 'Friends');
  };
  let tabs = await setUp(536);
  check(await executeTabGrouping(536, { provider: 'offline', groupingStrategy: 'task' }), tabs);

  tabs = await setUp(537);
  const provider = installProvider({ delayMs: 100 });
  try {
    await lateOffer(537);
    const applied = await applyPlanOffer(537, OPENAI);
    assert.equal(applied.success, true);
    check(applied, tabs);
  } finally {
    provider.restore();
  }
});

test('a rule saved while the answer is out takes effect at the next cleanup of the unchanged window', async () => {
  const tabs = makeTabs(538, 53800);
  const { local } = installBrowser(tabs);
  await LearningCache.ensureSchema();
  const provider = installProvider({
    answer: rows => {
      // As Settings does it: the rule is saved and the exact results are cleared.
      addRule(local, 'site-53800.com', 'Acme');
      delete local[ExactResultCache.STORAGE_KEY];
      return topicFolders(rows);
    }
  });
  try {
    const first = await executeTabGrouping(538, OPENAI);
    assert.equal(first.source, 'cloud-plan');
    assert.ok(!first.groups.some(group => group.name === 'Acme'), 'this cleanup had read the rules before');
    assert.equal(local[ExactResultCache.STORAGE_KEY].length, 1, 'its result is stored after the clearing');
    const second = await executeTabGrouping(538, OPENAI);
    assert.deepEqual(second.groups.find(group => group.name === 'Acme')?.tabIds, [53800]);
    assert.equal(provider.requests.length, 1);
  } finally {
    provider.restore();
  }
});

test('an exact result made with rules is found again after Chrome gave the tabs new IDs', async () => {
  const tabs = makeTabs(539, 53900);
  const { local, session } = installBrowser(tabs);
  await LearningCache.ensureSchema();
  addRule(local, 'site-53900.com', 'Acme');
  const provider = installProvider();
  try {
    await executeTabGrouping(539, OPENAI);
    for (const key of Object.keys(session)) delete session[key];
    tabs.forEach(tab => { tab.id += 50; tab.groupId = -1; });
    const restarted = await executeTabGrouping(539, OPENAI);
    assert.equal(restarted.source, 'exact-cache');
    assert.equal(provider.requests.length, 1);
  } finally {
    provider.restore();
  }
});

test('a fresh cleanup asks for a new plan once, whatever result is stored, and its answer replaces the earlier one', async () => {
  const tabs = makeTabs(540, 54000, { count: 20 });
  const { local } = installBrowser(tabs);
  let name = 'Side Project';
  const answer = rows => {
    const { folders } = topicFolders(rows);
    folders[0].name = name;
    return { folders };
  };
  const provider = installProvider({ answer });
  const names = result => result.groups.map(group => group.name).sort();
  try {
    await executeTabGrouping(540, OPENAI);
    assert.equal((await executeTabGrouping(540, OPENAI)).source, 'exact-cache');

    name = 'Alpha Project';
    const fresh = await executeTabGrouping(540, OPENAI, { fresh: true });
    assert.equal(fresh.source, 'cloud-plan');
    assert.deepEqual(names(fresh), ['Alpha Project', 'Japan Holiday']);
    const repeat = await executeTabGrouping(540, OPENAI);
    assert.equal(repeat.source, 'exact-cache');
    assert.deepEqual(names(repeat), names(fresh));

    // Neither the stored plan nor upkeep stands in for it.
    delete local[ExactResultCache.STORAGE_KEY];
    assert.equal((await executeTabGrouping(540, OPENAI, { fresh: true })).source, 'cloud-plan');
    tabs.push({ ...makeTabs(540, 54090, { count: 1 })[0], active: false, index: 20 });
    assert.equal((await executeTabGrouping(540, OPENAI, { fresh: true })).source, 'cloud-plan');
    assert.equal(provider.requests.length, 4);
  } finally {
    provider.restore();
  }

  // A late one is not sent twice, and the earlier result does not come back before it.
  let release;
  const held = installProvider({ gate: new Promise(resolve => { release = resolve; }) });
  try {
    assert.equal((await executeTabGrouping(540, OPENAI, { ...LATE, fresh: true })).source, 'plan-pending');
    assert.equal((await executeTabGrouping(540, OPENAI)).source, 'plan-pending');
    assert.equal((await executeTabGrouping(540, OPENAI, { fresh: true })).source, 'plan-pending');
    release();
    assert.ok(await waitFor(async () => Boolean(await PlanOfferStore.get(540))));
    assert.equal((await executeTabGrouping(540, OPENAI)).source, 'plan-offer-pending');
    assert.equal(held.requests.length, 1);
  } finally {
    release();
    held.restore();
  }
});
