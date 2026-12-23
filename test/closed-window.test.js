// What the worker keeps about the strip of a window goes when that window closes.
import assert from 'node:assert/strict';
import test from 'node:test';

import { executeTabGrouping } from '../src/grouper.js';

import { installBrowser, makeTabs, waitFor } from './plan-harness.js';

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
