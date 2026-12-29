// A window that closes: what the worker keeps about its strip goes, and its running cleanup ends.
import assert from 'node:assert/strict';
import test from 'node:test';

import { PlanOfferStore } from '../src/cache-engine.js';
import { executeTabGrouping } from '../src/grouper.js';

import { installWorkerEvents, sendMessage } from './background-harness.js';
import { installBrowser, installProvider, makeTabs, waitFor } from './plan-harness.js';

const OFFLINE = { provider: 'offline', groupingStrategy: 'task' };

test('closing a window forgets how its tab groups were left, and keeps the record of the other window', async () => {
  const { session } = installBrowser([...makeTabs(821, 82100), ...makeTabs(822, 82200)]);
  const listeners = {};
  const event = name => ({ addListener(listener) { listeners[name] = listener; } });
  Object.assign(chrome, {
    action: { onClicked: event('actionClicked'), async setBadgeText() {}, async setBadgeBackgroundColor() {}, async setPopup() {} },
    commands: { onCommand: event('command') },
    runtime: { onInstalled: event('installed'), onStartup: event('startup'), onMessage: event('message'), openOptionsPage() {} },
    windows: { onRemoved: event('windowRemoved') },
    management: { async getSelf() { return { installType: 'normal' }; } }
  });
  chrome.storage.local.setAccessLevel = async () => {};
  chrome.storage.onChanged = event('storageChanged');
  Object.assign(chrome.tabs, { onUpdated: event('tabUpdated') });
  Object.assign(chrome.tabGroups, { onUpdated: event('groupUpdated'), onRemoved: event('groupRemoved') });
  await import('../background.js');

  await executeTabGrouping(821, OFFLINE);
  await executeTabGrouping(822, OFFLINE);
  const remembered = () => session.foldnex_strips_v1.map(record => record.windowId).sort();
  assert.deepEqual(remembered(), [821, 822]);
  listeners.windowRemoved(821);
  assert.ok(await waitFor(() => remembered().length === 1));
  assert.deepEqual(remembered(), [822]);
});

/** The worker with a cloud engine and two windows; `close` closes one of them as Chrome does. */
async function openWorker(name, first, second) {
  const tabs = [...makeTabs(first, first * 100), ...makeTabs(second, second * 100)];
  const { session, local } = installBrowser(tabs, { sync: { provider: 'openai', setupChoice: 'cloud', groupingStrategy: 'task' } });
  session.foldnex_session_started_v1 = true;
  local.openaiApiKey = 'test-only';
  const listeners = installWorkerEvents();
  chrome.runtime.sendMessage = async () => {};
  await import(`../background.js?${name}`);
  return {
    cleanUp: windowId => sendMessage(listeners, { type: 'TRIGGER_GROUPING', windowId }),
    close(windowId) {
      tabs.splice(0, tabs.length, ...tabs.filter(tab => tab.windowId !== windowId));
      listeners.windowRemoved(windowId);
    }
  };
}
const quiet = async fn => {
  const saved = { warn: console.warn, error: console.error };
  console.warn = console.error = () => {};
  try { return await fn(); } finally { Object.assign(console, saved); }
};

test('a window that closes while its request is prepared sends nothing', () => quiet(async () => {
  const provider = installProvider();
  try {
    const worker = await openWorker('closed-while-preparing', 823, 824);
    const get = chrome.storage.session.get;
    let release;
    let reading = false;
    const held = new Promise(resolve => { release = resolve; });
    chrome.storage.session.get = async keys => {
      if ([].concat(keys).includes(PlanOfferStore.keyFor(823))) { reading = true; await held; }
      return get(keys);
    };
    const answer = worker.cleanUp(823);
    assert.ok(await waitFor(() => reading));
    worker.close(823);
    release();
    const { success, code } = await answer;
    assert.deepEqual([success, code], [false, 'window-closed']);
    assert.equal(provider.requests.length, 0);
  } finally {
    provider.restore();
  }
}));

test('a window that closes while its request is out stops it, leaves no offer and frees the other window', () => quiet(async () => {
  let release;
  const provider = installProvider({ gate: new Promise(resolve => { release = resolve; }) });
  try {
    const worker = await openWorker('closed-while-asking', 825, 826);
    const answer = worker.cleanUp(825);
    assert.ok(await waitFor(() => provider.requests.length === 1));
    worker.close(899);
    assert.equal(provider.requests[0].aborted, false, 'another window that closes stops nothing');
    assert.equal((await worker.cleanUp(826)).code, 'busy');

    worker.close(825);
    assert.equal(provider.requests[0].aborted, true);
    assert.equal((await answer).code, 'window-closed', 'the answer does not wait for the deadline');
    const other = worker.cleanUp(826);
    assert.ok(await waitFor(() => provider.requests.length === 2));
    release();
    assert.equal((await other).result.source, 'cloud-plan');
    assert.equal(await PlanOfferStore.get(825), null);
  } finally {
    release();
    provider.restore();
  }
}));
