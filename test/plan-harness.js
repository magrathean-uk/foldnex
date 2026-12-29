// Shared stand-ins for the plan click tests: Chrome for one or more windows and an
// OpenAI-compatible provider. Not a test file of its own.

import { mock } from 'node:test';

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Timers that run only when the test says so, from here until `restore`.
 * `advance` lets that much time pass in steps, with the work that is ready done
 * before and after each, so that a timer set by an earlier one runs as well.
 */
export function controlTimers() {
  mock.timers.enable({ apis: ['setTimeout'] });
  const settle = async () => { for (let turn = 0; turn < 10; turn++) await new Promise(resolve => setImmediate(resolve)); };
  return {
    async advance(ms) {
      await settle();
      for (let passed = 0; passed < ms; passed += 50) {
        mock.timers.tick(50);
        await settle();
      }
    },
    restore() { mock.timers.reset(); }
  };
}

export async function waitFor(check, timeoutMs = 3000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await check()) return true;
    await sleep(10);
  }
  return false;
}

export function makeArea(store, writes) {
  return {
    async get(keys) {
      if (keys === undefined || keys === null) return structuredClone(store);
      const list = Array.isArray(keys) ? keys : [keys];
      return structuredClone(Object.fromEntries(list.filter(key => key in store).map(key => [key, store[key]])));
    },
    async set(values) {
      writes?.push(...Object.keys(values));
      Object.assign(store, structuredClone(values));
    },
    async remove(keys) {
      for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key];
    }
  };
}

export const TITLES = ['React hooks reference', 'Rust borrow checker issue', 'Cheap flights to Tokyo', 'Kyoto hotel deals'];

/** Eight tabs, two per title, each on its own site, in strip order. */
export function makeTabs(windowId, startId, { incognito = false, count = 8 } = {}) {
  return Array.from({ length: count }, (_, index) => ({
    id: startId + index,
    windowId,
    index,
    active: index === 0,
    pinned: false,
    incognito,
    status: 'complete',
    groupId: -1,
    title: `${TITLES[index % TITLES.length]} ${index}`,
    url: `https://www.site-${startId + index}.com/page/${index}`
  }));
}

const asList = value => (Array.isArray(value) ? value : [value]);

/**
 * Chrome for one or more windows: storage areas that record their writes, tabs
 * and tab groups. It refuses what Chrome refuses: a call that names an unknown
 * tab or group changes nothing and throws. A group exists while a tab is in it,
 * also when a test only sets a tab's groupId. `calls` holds what was asked for,
 * with `calls.pinned` for each pinned tab that was put in a group, which
 * unpins it.
 */
export function installBrowser(tabs, { sync = {} } = {}) {
  const local = {};
  const session = {};
  const writes = { local: [], session: [] };
  const calls = { group: [], update: [], remove: [], pinned: [] };
  const groups = new Map();
  let nextGroupId = 7000;
  const findTabs = ids => asList(ids).map(id => {
    const tab = tabs.find(item => item.id === id);
    if (!tab) throw new Error(`No tab with id: ${id}.`);
    return tab;
  });
  const liveGroup = id => {
    const member = tabs.find(tab => tab.groupId === id);
    if (id === -1 || !member) return null;
    if (!groups.has(id)) groups.set(id, { id, windowId: member.windowId, title: '', color: 'grey' });
    return groups.get(id);
  };
  const findGroup = id => {
    const group = liveGroup(id);
    if (!group) throw new Error(`No group with id: ${id}.`);
    return group;
  };
  globalThis.chrome = {
    storage: {
      local: makeArea(local, writes.local),
      session: makeArea(session, writes.session),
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
        return { ...findTabs(id)[0] };
      },
      async remove(ids) {
        calls.remove.push(...asList(ids));
        for (const tab of findTabs(ids)) tabs.splice(tabs.indexOf(tab), 1);
      },
      async group(details) {
        calls.group.push(JSON.parse(JSON.stringify(details)));
        const joining = findTabs(details.tabIds);
        const target = details.groupId === undefined
          ? { id: nextGroupId++, windowId: details.createProperties?.windowId ?? joining[0].windowId, title: '', color: 'grey' }
          : findGroup(details.groupId);
        groups.set(target.id, target);
        for (const tab of joining) {
          if (tab.pinned) calls.pinned.push(tab.id);
          Object.assign(tab, { groupId: target.id, windowId: target.windowId, pinned: false });
        }
        return target.id;
      },
      async ungroup(ids) {
        for (const tab of findTabs(ids)) tab.groupId = -1;
      }
    },
    tabGroups: {
      TAB_GROUP_ID_NONE: -1,
      async query(query = {}) {
        return [...new Set(tabs.map(tab => tab.groupId ?? -1))]
          .map(liveGroup)
          .filter(group => group && (query.windowId === undefined || group.windowId === query.windowId))
          .map(group => ({ ...group }));
      },
      async update(id, details) {
        calls.update.push({ id, ...details });
        return { ...Object.assign(findGroup(id), details) };
      }
    }
  };
  return { local, session, sync, writes, calls, groups };
}

/** Folders by title topic: coding rows and travel rows. */
export function topicFolders(rows) {
  const coding = rows.filter(([, title]) => /react|rust/i.test(title)).map(([id]) => id);
  const travel = rows.filter(([, title]) => !/react|rust/i.test(title)).map(([id]) => id);
  return { folders: [{ name: 'Side Project', ids: coding }, { name: 'Japan Holiday', ids: travel }] };
}

/**
 * An OpenAI-compatible provider. Plan requests (the plan system prompt) get
 * answer(rows); `delayMs` holds the answer, `gate` (a promise) holds it until
 * the test releases it; `status` fails it. Every call is in `requests`, also
 * one this stand-in cannot read, and one that is aborted rejects as fetch does.
 */
export function installProvider({ answer = topicFolders, delayMs = 0, status = 200, raw = null, gate = null } = {}) {
  const original = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options = {}) => {
    const { signal } = options;
    const request = { url, options, payload: null, system: '', user: '', rows: [], signal, aborted: false };
    requests.push(request);
    signal?.throwIfAborted();
    const aborted = new Promise((_, reject) => {
      signal?.addEventListener('abort', () => { request.aborted = true; reject(signal.reason); }, { once: true });
    });
    aborted.catch(() => {});
    const payload = JSON.parse(options.body);
    const user = payload.messages.at(-1).content;
    const rows = user.includes('{"tabs":') ? JSON.parse(user.slice(user.indexOf('{"tabs":'))).tabs : [];
    Object.assign(request, { payload, system: payload.messages[0].content, user, rows });
    if (delayMs > 0) await Promise.race([sleep(delayMs), aborted]);
    if (gate) await Promise.race([gate, aborted]);
    if (status !== 200) {
      return { ok: false, status, statusText: 'Server error', async json() { return { error: { message: 'Upstream failure' } }; } };
    }
    const content = raw ?? JSON.stringify(answer(rows));
    return {
      ok: true,
      async json() {
        return { model: payload.model, choices: [{ message: { content } }], usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 } };
      }
    };
  };
  return { requests, restore() { globalThis.fetch = original; } };
}

export const OPENAI = { provider: 'openai', openaiApiKey: 'test-only', groupingStrategy: 'task' };
export const OLLAMA = { provider: 'ollama', groupingStrategy: 'task' };

export const membership = groups => groups
  .map(group => [...group.tabIds].sort((a, b) => a - b).join(','))
  .sort();
