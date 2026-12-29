/**
 * Toolbar badge and title feedback, scoped to the window it belongs to.
 *
 * Chrome keeps one global badge, and a window's result would read as another
 * window's, so every value is set per tab (`tabId`), in the window that did the
 * work. Chrome shows the values of a window's active tab only, so that tab is
 * painted, and the next one when the person switches to it while there is still
 * something to show. The painted tabs are remembered and cleared again. Each
 * window has a generation: a timer from earlier work cannot clear what a newer
 * operation shows. Nothing here holds a tab title, address or group name; only
 * fixed words and counts, and the numbers of painted tabs.
 *
 * Badge letters (at most four characters): G groups placed, L groups placed on
 * this device because the chosen engine failed, U tabs ungrouped, D duplicate
 * tabs closed, = nothing changed, ! partial (with the count of what was done), ERR failed,
 * ... working, BUSY refused because another window is being worked on, WAIT a
 * late grouping still being prepared, PLAN a late grouping waiting to be applied.
 */

import { FALLBACK_REASONS } from './result-text.js';

export const BADGE_MAX = 4;
export const DEFAULT_IDLE_TITLE = 'Foldnex - Clean up and group tabs';
/** Session storage: the painted tabs of each ordinary window, so that a restarted worker can clear them. */
export const TOOLBAR_TABS_KEY = 'foldnex_toolbar_tabs_v1';

const COLOURS = {
  working: '#6366f1', done: '#10b981', neutral: '#64748b',
  partial: '#f59e0b', failed: '#ef4444', waiting: '#0ea5e9'
};
const EXPIRY_MS = { done: 2200, neutral: 2200, partial: 3000, failed: 3500 };

/** A count and a one-letter unit within the badge limit: 7G, 999G, 12kG, 99k+. */
export function badgeCount(count, suffix = '') {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  const room = BADGE_MAX - suffix.length;
  const digits = String(n);
  if (digits.length <= room) return `${digits}${suffix}`;
  const thousands = `${Math.floor(n / 1000)}k`;
  if (thousands.length <= room) return `${thousands}${suffix}`;
  return `${'9'.repeat(Math.max(0, room - 1))}+${suffix}`.slice(0, BADGE_MAX);
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const whole = value => Math.max(0, Math.floor(Number(value) || 0));

const OPERATION_NAMES = { cleanup: 'cleanup', apply: 'late grouping', ungroup: 'ungroup' };

/**
 * The badge, colour, title and expiry for a finished operation. `kind` is
 * cleanup, apply or ungroup; `result` is its result, or null with `error`.
 */
export function describeOutcome(kind, result, { error = false, duplicatesClosed = 0 } = {}) {
  const name = OPERATION_NAMES[kind] || 'cleanup';
  const label = `Foldnex ${name}`;
  const closed = whole(result?.duplicateTabsClosed ?? duplicatesClosed);
  const closedNote = closed > 0 ? `; closed ${plural(closed, 'duplicate tab')}` : '';
  const failed = (extra = '') => ({ text: 'ERR', colour: COLOURS.failed, expires: EXPIRY_MS.failed, title: `${label}: failed${closedNote}${extra}` });

  if (error || !result) return failed();

  if (kind === 'ungroup') {
    const n = whole(result.ungroupedCount);
    if (result.outcome === 'failed') return failed('; no tabs were ungrouped');
    if (result.outcome === 'partial') {
      return { text: badgeCount(n, '!'), colour: COLOURS.partial, expires: EXPIRY_MS.partial, title: `${label}: partial, ungrouped ${plural(n, 'tab')}; some could not be ungrouped` };
    }
    if (n > 0) return { text: badgeCount(n, 'U'), colour: COLOURS.done, expires: EXPIRY_MS.done, title: `${label}: ungrouped ${plural(n, 'tab')}` };
    return { text: '=', colour: COLOURS.neutral, expires: EXPIRY_MS.neutral, title: `${label}: nothing changed, no grouped tabs` };
  }

  if (kind === 'apply') {
    const n = whole(result.groupsCreated);
    if (result.success) return { text: badgeCount(n, 'G'), colour: COLOURS.done, expires: EXPIRY_MS.done, title: `${label}: placed ${plural(n, 'group')}` };
    if (result.reason === 'failed') {
      if (n > 0) return { text: badgeCount(n, '!'), colour: COLOURS.partial, expires: EXPIRY_MS.partial, title: `${label}: partial, placed ${plural(n, 'group')}; ${result.offerKept ? 'open Foldnex to apply the rest' : 'run cleanup again'}` };
      return failed('; Chrome refused the groups');
    }
    if (result.reason === 'settings-changed') {
      return { text: '=', colour: COLOURS.neutral, expires: EXPIRY_MS.neutral, title: `${label}: not applied, it was made with another engine or strategy` };
    }
    return { text: '=', colour: COLOURS.neutral, expires: EXPIRY_MS.neutral, title: `${label}: nothing changed, the offer no longer applies` };
  }

  if (result.success === false) return failed();
  const n = whole(result.groupsCreated);
  const engineNote = result.fallbackUsed ? `; ${FALLBACK_REASONS[result.fallbackCode] || 'the engine failed'}` : '';
  if (result.outcome === 'failed') return failed(whole(result.upkeepFailed) > 0 ? '; some new tabs could not be added' : engineNote);
  if (result.outcome === 'partial') {
    // Refused new tabs leave the other groups as they were, so often no group was placed.
    const refused = whole(result.upkeepFailed) > 0;
    const done = [n > 0 || !refused ? `placed ${plural(n, 'group')}` : '', refused ? 'some new tabs could not be added' : ''].filter(Boolean).join('; ');
    return { text: n > 0 ? badgeCount(n, '!') : '!', colour: COLOURS.partial, expires: EXPIRY_MS.partial, title: `${label}: partial, ${done}${engineNote}${closedNote}; run cleanup again` };
  }
  if (result.planPending) {
    return { text: 'WAIT', colour: COLOURS.waiting, persistent: 'pending', title: `${label}: a late grouping is being prepared for this window${closedNote}` };
  }
  if (result.planOffer) {
    return { text: 'PLAN', colour: COLOURS.waiting, persistent: 'offer', title: `${label}: a late grouping is waiting; open Foldnex to apply it${closedNote}` };
  }
  // The groups are there, but the person chose an engine that did not make them.
  if (result.fallbackUsed) {
    return { text: badgeCount(n, 'L'), colour: COLOURS.partial, expires: EXPIRY_MS.partial, title: `${label}: placed ${plural(n, 'group')} on this device${engineNote}${closedNote}` };
  }
  if (n > 0) return { text: badgeCount(n, 'G'), colour: COLOURS.done, expires: EXPIRY_MS.done, title: `${label}: placed ${plural(n, 'group')}${closedNote}` };
  if (closed > 0) return { text: badgeCount(closed, 'D'), colour: COLOURS.done, expires: EXPIRY_MS.done, title: `${label}: closed ${plural(closed, 'duplicate tab')}; no groups changed` };
  return { text: '=', colour: COLOURS.neutral, expires: EXPIRY_MS.neutral, title: `${label}: nothing changed` };
}

// Browsers refuse setTimeout and clearTimeout when they are called as methods of another object.
const BROWSER_TIMERS = { set: (callback, ms) => setTimeout(callback, ms), clear: id => clearTimeout(id) };

/**
 * @param {object} deps
 * @param {object} deps.action chrome.action
 * @param {(windowId: number) => Promise<object[]>} deps.queryTabs the window's tabs; only the active one is painted
 * @param {string} [deps.idleTitle]
 * @param {{set: Function, clear: Function}} [deps.timers]
 * @param {() => object|null} [deps.session] chrome.storage.session, when available
 */
export function createToolbar({
  action, queryTabs, idleTitle = DEFAULT_IDLE_TITLE, timers = BROWSER_TIMERS,
  session = () => globalThis.chrome?.storage?.session
}) {
  const windows = new Map();
  // Whether a click runs a cleanup instead of opening the popup; null until the worker says.
  let direct = null;
  let saving = Promise.resolve();

  const stateOf = windowId => {
    if (!windows.has(windowId)) {
      windows.set(windowId, {
        gen: 0, transient: null, timer: null, pending: false, offered: false, incognito: false, painted: new Set(), chain: Promise.resolve()
      });
    }
    return windows.get(windowId);
  };
  const quiet = call => { try { return Promise.resolve(call).catch(() => {}); } catch { return Promise.resolve(); } };

  /** The painted tabs an earlier worker left; resolves to the numbers of their windows. */
  const restored = (async () => {
    const stored = (await session()?.get?.(TOOLBAR_TABS_KEY))?.[TOOLBAR_TABS_KEY];
    const ids = [];
    for (const [key, tabIds] of Object.entries(stored || {})) {
      const windowId = Number(key);
      if (!Number.isInteger(windowId) || !Array.isArray(tabIds)) continue;
      for (const id of tabIds) if (Number.isInteger(id)) stateOf(windowId).painted.add(id);
      ids.push(windowId);
    }
    return ids;
  })().catch(() => []);

  /** Mirror the painted tabs of ordinary windows; a private window's stay in memory. */
  function save() {
    const record = {};
    for (const [windowId, state] of windows) if (state.painted.size > 0 && !state.incognito) record[windowId] = [...state.painted];
    saving = saving.then(() => session()?.set?.({ [TOOLBAR_TABS_KEY]: record })).catch(() => {});
  }

  /** What the window has to show, or null when it is idle. */
  const shownBy = state => state.transient
    || (state.pending && { text: 'WAIT', colour: COLOURS.waiting, title: 'Foldnex: a late grouping is being prepared for this window' })
    || (state.offered && { text: 'PLAN', colour: COLOURS.waiting, title: 'Foldnex: a late grouping is waiting; open Foldnex to apply it' })
    || null;

  async function paintTab(tabId, state, shown) {
    // In direct mode a waiting grouping opens the popup, where Apply and Keep are.
    if (direct) await quiet(action.setPopup?.({ tabId, popup: state.offered ? 'popup.html' : '' }));
    await quiet(action.setBadgeText?.({ tabId, text: shown.text }));
    if (shown.colour) await quiet(action.setBadgeBackgroundColor?.({ tabId, color: shown.colour }));
    await quiet(action.setTitle?.({ tabId, title: shown.title }));
  }

  /** Paint the active tab and every tab painted before, or only the tab given; an idle window's tabs are cleared and forgotten. */
  async function paint(windowId, onlyTabId = null) {
    await restored;
    const state = windows.get(windowId);
    if (!state) return;
    let shown = shownBy(state);
    if (shown) {
      let ids = [onlyTabId];
      if (onlyTabId === null) {
        let tabs = [];
        try { tabs = await queryTabs(windowId); } catch { /* the tabs painted before are still painted */ }
        if (tabs.length > 0) state.incognito = tabs.some(tab => tab?.incognito);
        ids = tabs.filter(tab => tab?.active && Number.isInteger(tab.id)).map(tab => tab.id);
        shown = shownBy(state);
      }
      const known = state.painted.size;
      if (shown) for (const id of ids) state.painted.add(id);
      if (state.painted.size !== known) save();
    }
    const targets = shown && onlyTabId !== null ? [onlyTabId] : [...state.painted];
    if (targets.length === 0) return;
    await Promise.all(targets.map(id => paintTab(id, state, shown || { text: '', colour: null, title: idleTitle })));
    if (shown) return;
    for (const id of targets) state.painted.delete(id);
    save();
  }

  /** Paint the window's current state; paints queue so the last request wins. */
  function render(windowId, onlyTabId = null) {
    const state = stateOf(windowId);
    state.chain = state.chain.then(() => paint(windowId, onlyTabId)).catch(() => {});
    return state.chain;
  }

  function show(windowId, shown) {
    const state = stateOf(windowId);
    const gen = ++state.gen;
    if (state.timer) timers.clear(state.timer);
    state.timer = null;
    state.transient = shown;
    if (shown?.expires) {
      state.timer = timers.set(() => {
        // Newer work in this window has its own generation.
        if (state.gen !== gen) return;
        state.timer = null;
        state.transient = null;
        render(windowId);
      }, shown.expires);
    }
    return render(windowId);
  }

  return {
    /** Work started in this window. */
    loading(windowId, kind = 'cleanup') {
      const verbs = { cleanup: 'cleaning up tabs', apply: 'applying a late grouping', ungroup: 'ungrouping tabs' };
      return show(windowId, { text: '...', colour: COLOURS.working, title: `Foldnex: ${verbs[kind] || verbs.cleanup} in this window` });
    },
    /** Work ended: show its outcome (a late grouping still waiting stays until it settles). */
    finish(windowId, kind, result, options) {
      const shown = describeOutcome(kind, result, options);
      const state = stateOf(windowId);
      // The waiting states are not transient: they are shown from the window's own
      // flags, also after the badge of a cleanup that Chrome refused in part.
      if (!options?.error && result?.planPending) state.pending = true;
      if (!options?.error && result?.planOffer) state.offered = true;
      return show(windowId, shown.persistent ? { ...shown, expires: EXPIRY_MS.done, title: shown.title } : shown);
    },
    /** A click or shortcut in this window was refused because another window is being worked on. */
    busy(windowId) {
      return show(windowId, { text: 'BUSY', colour: COLOURS.neutral, expires: EXPIRY_MS.neutral, title: 'Foldnex: busy in another window; try again in a moment' });
    },
    /** A late request is in flight for this window, or has settled. */
    setPending(windowId, on) {
      const state = stateOf(windowId);
      if (state.pending === Boolean(on)) return Promise.resolve();
      state.pending = Boolean(on);
      return render(windowId);
    },
    /** A verified late grouping waits (or no longer waits) in this window. */
    setOffered(windowId, on) {
      if (!on && !windows.has(windowId)) return Promise.resolve();
      const state = stateOf(windowId);
      const same = state.offered === Boolean(on);
      state.offered = Boolean(on);
      // Tabs an earlier worker painted are cleared although nothing changed for this one.
      const leftOver = !shownBy(state) && state.painted.size > 0;
      return same && !leftOver ? state.chain : render(windowId);
    },
    /** Whether a click on the icon runs a cleanup: painted tabs then carry their own popup setting. */
    setDirect(on) { direct = Boolean(on); },
    /** Paint the window's tabs again, if it has anything to show. */
    refresh(windowId) {
      const state = windows.get(windowId);
      return state && shownBy(state) ? render(windowId) : Promise.resolve();
    },
    /** This tab is now the one the window shows, or it loaded another page, which drops its values. */
    showTab(windowId, tabId) {
      const state = windows.get(windowId);
      if (!state || !shownBy(state) || !Number.isInteger(tabId)) return Promise.resolve();
      return render(windowId, tabId);
    },
    /** A painted tab moved to this window: it takes that window's values. */
    async moveTab(tabId, windowId) {
      await restored;
      for (const [id, state] of windows) {
        if (id === windowId || !state.painted.delete(tabId)) continue;
        const target = stateOf(windowId);
        target.incognito = state.incognito;
        target.painted.add(tabId);
        save();
        return render(windowId);
      }
    },
    /** A tab closed. */
    async forgetTab(tabId) {
      await restored;
      let known = false;
      for (const state of windows.values()) known = state.painted.delete(tabId) || known;
      if (known) save();
    },
    /** The windows an earlier worker left painted. */
    remembered() { return restored; },
    forget(windowId) {
      const state = windows.get(windowId);
      if (state?.timer) timers.clear(state.timer);
      if (windows.delete(windowId) && state.painted.size > 0) save();
    }
  };
}
