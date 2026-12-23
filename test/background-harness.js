// Shared stand-ins for the service worker tests: Chrome with its event sources,
// cloud replies and the toolbar. Not a test file of its own.
import assert from 'node:assert/strict';

import { buildLockedGroups, getGroupableTabs, getRunScope, loadGroupingSettings, lockedPartitionKey } from '../src/grouper.js';
import { PlanOfferStore, readResetEpoch, tabSetSignature } from '../src/cache-engine.js';

import { sleep, waitFor } from './plan-harness.js';

export { sleep, waitFor };

/** A storage area over a plain object. As in Chrome, reading and writing copies the values. */
export function makeArea(store) {
  return {
    async get(keys) {
      if (keys === undefined || keys === null) return structuredClone(store);
      const list = Array.isArray(keys) ? keys : [keys];
      return structuredClone(Object.fromEntries(list.filter(key => key in store).map(key => [key, store[key]])));
    },
    async set(values) {
      Object.assign(store, structuredClone(values));
    },
    async remove(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key];
    }
  };
}

/** Deterministic category per title, standing in for a model. */
export function keyForTitle(title) {
  const text = String(title).toLowerCase();
  if (/recipe|ramen|kitchen/.test(text)) return 'food';
  if (/flight|hotel|trip/.test(text)) return 'travel';
  if (/react|rust|issue|pull request/.test(text)) return 'dev';
  return 'learn';
}

const TOPIC_TITLES = {
  food: 'Easy ramen recipe',
  travel: 'Cheap flights to Tokyo',
  dev: 'React hooks reference'
};

export function makeTopicTabs(windowId, startId, counts) {
  const tabs = [];
  for (const [topic, count] of Object.entries(counts)) {
    for (let i = 0; i < count; i++) {
      const index = tabs.length;
      tabs.push({
        id: startId + index,
        windowId,
        index,
        active: index === 0,
        pinned: false,
        incognito: false,
        status: 'complete',
        groupId: -1,
        title: `${TOPIC_TITLES[topic]} ${i}`,
        url: `https://www.${topic}-site-${startId + index}.com/page/${i}`
      });
    }
  }
  return tabs;
}

/**
 * Chrome for the tabs given: storage areas, tabs filtered by window and
 * group, and tab groups. With `liveGroups`, titled groups exist while they
 * have members, as in Chrome.
 */
export function installBrowser(tabs, { sync = {}, chromeGroups = [], liveGroups = false } = {}) {
  const local = {};
  const session = {};
  const calls = { group: [], update: [], remove: [] };
  let nextGroupId = 3000;
  const groups = chromeGroups.map(group => ({ ...group }));
  // Chrome refuses a call that names a tab it does not have, and changes nothing.
  const tabWithId = id => {
    const tab = tabs.find(item => item.id === id);
    if (!tab) throw new Error(`No tab with id: ${id}`);
    return tab;
  };
  globalThis.chrome = {
    storage: {
      local: makeArea(local),
      session: makeArea(session),
      sync: makeArea(sync)
    },
    tabs: {
      async query(query = {}) {
        return tabs
          .filter(tab => query.windowId === undefined || tab.windowId === query.windowId)
          .filter(tab => query.groupId === undefined || tab.groupId === query.groupId)
          .map(tab => ({ ...tab }));
      },
      async get(id) {
        return { ...tabWithId(id) };
      },
      async group(details) {
        calls.group.push(JSON.parse(JSON.stringify(details)));
        const joining = details.tabIds.map(tabWithId);
        const groupId = details.groupId ?? nextGroupId++;
        for (const tab of joining) tab.groupId = groupId;
        return groupId;
      },
      async ungroup(ids) {
        for (const tab of [].concat(ids).map(tabWithId)) tab.groupId = -1;
      },
      async remove(ids) {
        calls.remove.push(...[].concat(ids));
        for (const tab of [].concat(ids).map(tabWithId)) tabs.splice(tabs.indexOf(tab), 1);
      }
    },
    tabGroups: {
      TAB_GROUP_ID_NONE: -1,
      async query(query = {}) {
        return groups
          .filter(group => query.windowId === undefined || group.windowId === query.windowId)
          .filter(group => !liveGroups || tabs.some(tab => tab.groupId === group.id))
          .map(group => ({ ...group }));
      },
      async update(id, details) {
        calls.update.push({ id, ...details });
        const group = groups.find(item => item.id === id);
        const member = tabs.find(tab => tab.groupId === id);
        if (!group && !member) throw new Error(`No group with id: ${id}`);
        if (group) Object.assign(group, details);
        else groups.push({ id, windowId: member.windowId, ...details });
      }
    }
  };
  return { local, session, sync, calls, groups };
}

/** The service worker's event sources on the installed Chrome mock; returns the listeners it registers. */
export function installWorkerEvents() {
  const listeners = {};
  const event = name => ({ addListener(listener) { listeners[name] = listener; } });
  chrome.storage.local.setAccessLevel = async () => {};
  chrome.storage.onChanged = event('storageChanged');
  chrome.action = { onClicked: event('actionClicked'), async setBadgeText() {}, async setBadgeBackgroundColor() {}, async setPopup() {} };
  chrome.commands = { onCommand: event('command') };
  chrome.runtime = { onInstalled: event('installed'), onStartup: event('startup'), onMessage: event('message'), openOptionsPage() {} };
  chrome.tabs.onCreated = event('tabCreated');
  chrome.tabs.onUpdated = event('tabUpdated');
  chrome.tabs.onRemoved = event('tabRemoved');
  chrome.tabs.onActivated = event('tabActivated');
  chrome.tabGroups.onCreated = event('groupCreated');
  chrome.tabGroups.onUpdated = event('groupUpdated');
  chrome.tabGroups.onRemoved = event('groupRemoved');
  chrome.windows = {
    onRemoved: event('windowRemoved'),
    async getAll() {
      const tabs = await chrome.tabs.query({});
      return [...new Set(tabs.map(tab => tab.windowId))].map(id => ({ id, type: 'normal', incognito: tabs.some(tab => tab.windowId === id && tab.incognito) }));
    }
  };
  chrome.management = { async getSelf() { return { installType: 'normal' }; } };
  return listeners;
}

/**
 * Sends the worker a message, as a page does. Chrome keeps the reply open only
 * when the listener returns true; a later answer to any other listener is lost.
 */
export function sendMessage(listeners, body) {
  return new Promise((resolve, reject) => {
    if (listeners.message(body, {}, resolve) !== true) {
      reject(new Error(`The reply to ${body.type} was not kept open`));
    }
  });
}

/** An OpenAI-compatible endpoint that labels every row and tracks concurrency. */
export function installCloudFetch({ delayMs = 0, failFirst = false } = {}) {
  const original = globalThis.fetch;
  const requests = [];
  let inFlight = 0;
  let peak = 0;
  globalThis.fetch = async (url, options) => {
    // Recorded before it is read, so that a body this cannot parse still counts as sent.
    const request = { url, rows: [], signal: options.signal };
    requests.push(request);
    const payload = JSON.parse(options.body);
    const content = payload.messages.at(-1).content;
    const rows = content.includes('{"tabs":')
      ? JSON.parse(content.slice(content.lastIndexOf('{"tabs":'))).tabs
      : [];
    request.rows = rows;
    if (failFirst && requests.length === 1) return { ok: false, status: 503, async text() { return 'temporarily unavailable'; } };
    inFlight++;
    peak = Math.max(peak, inFlight);
    try {
      if (delayMs > 0) await sleep(delayMs);
    } finally {
      inFlight--;
    }
    const answer = Object.fromEntries(rows.map(([id, title]) => [String(id), keyForTitle(title)]));
    return {
      ok: true,
      async json() {
        return { model: payload.model, choices: [{ message: { content: JSON.stringify(answer) } }], usage: null };
      }
    };
  };
  return {
    requests,
    peak: () => peak,
    titles: () => requests.flatMap(request => request.rows.map(row => row[1])),
    restore() { globalThis.fetch = original; }
  };
}

/** A held OpenAI plan reply: the request is dispatched, then answers when released. */
export function installHeldPlanFetch() {
  const original = globalThis.fetch;
  let release = () => {};
  let held = new Promise(resolve => { release = resolve; });
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push(String(url));
    await held;
    const user = JSON.parse(options.body).messages.at(-1).content;
    const rows = JSON.parse(user.slice(user.indexOf('{"tabs":'))).tabs;
    const content = JSON.stringify({ folders: [{ name: 'Ramen Nights', ids: rows.slice(0, 3).map(row => row[0]) },
      { name: 'Tokyo Getaway', ids: rows.slice(3).map(row => row[0]) }] });
    return { ok: true, async json() { return { choices: [{ message: { content } }] }; } };
  };
  return {
    requests,
    release: () => release(),
    rearm: () => { held = new Promise(resolve => { release = resolve; }); },
    restore: () => { globalThis.fetch = original; }
  };
}

/** Records the badge, colour and title each tab last received, and every text set in order. */
export function recordToolbar() {
  const shown = new Map();
  const texts = [];
  const set = (tabId, field, value) => {
    assert.ok(Number.isInteger(tabId), `${field} is set for a tab, never globally`);
    shown.set(tabId, { ...(shown.get(tabId) || {}), [field]: value });
  };
  chrome.action.setBadgeText = async ({ tabId, text }) => {
    if (tabId === undefined) return; // the worker's one-off clear at start-up
    set(tabId, 'text', text);
    texts.push([tabId, text]);
  };
  chrome.action.setBadgeBackgroundColor = async ({ tabId, color }) => { set(tabId, 'colour', color); };
  chrome.action.setTitle = async ({ tabId, title }) => { set(tabId, 'title', title); };
  return { shown, texts };
}

/** Stores an offer that fits the window as it now is. */
export async function storeFittingOffer(windowId) {
  const groupable = getGroupableTabs(await chrome.tabs.query({ windowId }));
  await PlanOfferStore.put(windowId, {
    signature: await tabSetSignature(groupable),
    scope: getRunScope(await loadGroupingSettings()).cacheScope,
    locked: lockedPartitionKey((await buildLockedGroups(groupable)).locked),
    membership: groupable.map(tab => [tab.id, Number.isInteger(tab.groupId) ? tab.groupId : -1]).sort((a, b) => a[0] - b[0]),
    groups: [{ name: 'Food Plan', color: 'red', tabIds: groupable.slice(0, 3).map(tab => tab.id), kind: 'folder' },
      { name: 'Trip Plan', color: 'blue', tabIds: groupable.slice(3).map(tab => tab.id), kind: 'folder' }]
  }, { epoch: await readResetEpoch() });
}
