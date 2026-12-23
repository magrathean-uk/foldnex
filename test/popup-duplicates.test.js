import assert from 'node:assert/strict';
import test from 'node:test';

import { eliminateDuplicateTabs } from '../src/grouper.js';

import { queryTabs } from './popup-tabs.js';

// The popup's estimate, its result line and how long that line stays, with a
// minimal DOM: every id is an element, made when it is first asked for.

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

class FakeElement {
  constructor() {
    this.names = new Set();
    this.attributes = new Map();
    this.listeners = {};
    this.children = [];
    this.dataset = {};
    this.textContent = '';
    this.classList = {
      add: (...names) => names.forEach(name => this.names.add(name)),
      remove: (...names) => names.forEach(name => this.names.delete(name)),
      contains: name => this.names.has(name),
      toggle: (name, force = !this.names.has(name)) => { if (force) this.names.add(name); else this.names.delete(name); return force; }
    };
  }
  set className(value) { this.names.clear(); String(value).split(/\s+/).filter(Boolean).forEach(name => this.names.add(name)); }
  get className() { return [...this.names].join(' '); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
  append(...nodes) { this.children.push(...nodes); }
  querySelector() { return this.inner ||= new FakeElement(); }
  querySelectorAll() { return []; }
  focus() {}
  /** As in Chrome, a disabled control gets no click. */
  click() { return Promise.all((this.disabled ? [] : this.listeners.click || []).map(listener => listener({ target: this, preventDefault() {} }))); }
}

let instance = 0;

/** A fresh popup for window 1 over these tabs; `cleanup` answers the cleanup request. */
async function openPopup(windowTabs, cleanup = () => ({})) {
  const elements = new Map();
  const byId = id => {
    if (!elements.has(id)) elements.set(id, new FakeElement());
    return elements.get(id);
  };
  const boot = [];
  globalThis.document = {
    getElementById: byId,
    querySelectorAll: () => [],
    createElement: () => new FakeElement(),
    addEventListener: (type, listener) => { if (type === 'DOMContentLoaded') boot.push(listener); }
  };
  const area = () => ({ async get() { return {}; }, async set() {}, async remove() {} });
  globalThis.chrome = {
    storage: { sync: area(), local: area(), session: area(), onChanged: { addListener() {} } },
    tabs: {
      async query(query) { return queryTabs(windowTabs, query); }
    },
    commands: { async getAll() { return []; } },
    runtime: {
      async sendMessage(message) {
        if (message.type === 'TRIGGER_GROUPING') return { success: true, result: await cleanup() };
        return { ok: true };
      },
      onMessage: { addListener() {} }
    }
  };
  await import(`../popup.js?duplicates=${++instance}`);
  await Promise.all(boot.map(listener => listener()));
  await sleep(20);
  return { byId };
}

const page = (id, url, extra = {}) => ({ id, index: id, windowId: 1, active: id === 1, incognito: false, groupId: -1, title: 'Synthetic page', url, ...extra });
const line = popup => popup.byId('decisionWindow').textContent;

test('the popup announces exactly the duplicates the cleanup closes', async () => {
  const tabs = [
    page(1, 'https://mail.example.test/u/0/#inbox', { title: '(2) Mail' }),
    page(2, 'https://mail.example.test/u/0/#drafts', { title: 'Mail' }),
    page(3, 'https://mail.example.test/u/0/#inbox', { title: '(5) Mail' }),
    page(4, 'https://chat.example.test/', { title: 'Chat' }),
    page(5, 'https://chat.example.test/', { title: 'Calendar' }),
    page(6, 'https://form.example.test/', { discarded: true }),
    page(7, 'https://form.example.test/'),
    page(8, 'https://form.example.test/', { pinned: true })
  ];
  const popup = await openPopup(tabs);
  // Tab 3 is a copy of tab 1; tabs 6 and 7 are copies of the pinned tab 8.
  assert.match(line(popup), /^Closes 3 duplicates and sorts the other 4 tabs into groups\./);

  const open = tabs.map(tab => ({ ...tab }));
  chrome.tabs.get = async id => {
    const tab = open.find(item => item.id === id);
    if (!tab) throw new Error('No tab with id');
    return { ...tab };
  };
  chrome.tabs.remove = async id => { open.splice(open.findIndex(tab => tab.id === id), 1); };
  assert.deepEqual(await eliminateDuplicateTabs(tabs, 1), { closed: 3, refused: 0 });
  assert.deepEqual(open.map(tab => tab.id), [1, 2, 4, 5, 8]);
});

test('a tab that did not close is reported apart from tabs that changed', async () => {
  const tabs = [page(1, 'https://example.test/a'), page(2, 'https://example.test/a'), page(3, 'https://example.test/b'), page(4, 'https://example.test/c')];
  const result = { success: true, outcome: 'complete', source: 'offline', groupsCreated: 1, duplicateTabsClosed: 0, duplicateTabsRefused: 1 };
  const popup = await openPopup(tabs, () => result);
  await popup.byId('btnGroupTabs').click();
  const text = popup.byId('statusMessage').textContent;
  assert.match(text, /Closed no duplicate tabs \(1 expected; 1 tab did not close when asked and stays open\)\./);
  assert.doesNotMatch(text, /changed or were protected/);
});

test('the window line says what is grouped already and that a cleanup sorts it again', async () => {
  const grouped = (id, groupId) => page(id, `https://example.test/${id}`, { groupId });
  assert.match(line(await openPopup([grouped(1, 5), grouped(2, 5), grouped(3, 6)])),
    /^These tabs are in groups already\. A cleanup sorts them again and may rename or replace the groups here, including any you made\./);
  assert.match(line(await openPopup([grouped(1, 5), grouped(2, 5), grouped(3, -1)])),
    /^1 tab is not in a group yet\. A cleanup sorts all the tabs again and may rename or replace the group here, even if you made it\./);
  assert.match(line(await openPopup([grouped(1, -1), grouped(2, -1)])), /^Sorts these tabs into groups\./);
});

test('the estimate is hidden while the cleanup runs, and the result stays with no timer', async () => {
  const realSetTimeout = globalThis.setTimeout;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const popup = await openPopup([page(1, 'https://example.test/a'), page(2, 'https://example.test/b')], async () => {
    await gate;
    return { success: true, outcome: 'complete', source: 'offline', groupsCreated: 1, duplicateTabsClosed: 0 };
  });
  // Any timer long enough to hide a result fires at once.
  globalThis.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, ms >= 1000 && ms !== 4000 ? 0 : ms, ...args);
  try {
    const click = popup.byId('btnGroupTabs').click();
    await sleep(10);
    assert.equal(popup.byId('decision').classList.contains('hidden'), true);
    release();
    await click;
    await sleep(30);
    assert.equal(popup.byId('decision').classList.contains('hidden'), false);
    assert.equal(popup.byId('statusBox').classList.contains('hidden'), false);
    assert.match(popup.byId('statusMessage').textContent, /Sorted into 1 group on this device\./);
  } finally {
    globalThis.setTimeout = realSetTimeout;
  }
});

test('a stored plan that Chrome again takes only in part is not reported as kept', async () => {
  const popup = await openPopup([page(1, 'https://example.test/a'), page(2, 'https://example.test/b')],
    () => ({ success: true, outcome: 'partial', source: 'plan-upkeep', groupsCreated: 1, groupsAttempted: 3, duplicateTabsClosed: 0 }));
  await popup.byId('btnGroupTabs').click();
  assert.match(popup.byId('statusMessage').textContent, /1 of 3 groups placed\. Try again\./);
});
