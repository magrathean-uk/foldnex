/**
 * Toolbar badge and title feedback, scoped to the window it belongs to.
 *
 * Chrome keeps one global badge, and a window's result would read as another
 * window's, so every value is set per tab (`tabId`) on the tabs of the window
 * that did the work. Each window has a generation: a timer from earlier work
 * cannot clear what a newer operation shows. Nothing here holds a tab title,
 * address or group name; only fixed words and counts.
 *
 * Badge letters (at most four characters): G groups created, U tabs ungrouped,
 * D duplicate tabs closed, = nothing changed, ! partial (with a count),
 * ERR failed, ... working, WAIT a late grouping still being prepared,
 * PLAN a late grouping waiting to be applied.
 */

export const BADGE_MAX = 4;
export const DEFAULT_IDLE_TITLE = 'Foldnex - Clean up and group tabs';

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
    if (result.success) return { text: badgeCount(n, 'G'), colour: COLOURS.done, expires: EXPIRY_MS.done, title: `${label}: created ${plural(n, 'group')}` };
    if (result.reason === 'failed') {
      if (n > 0) return { text: badgeCount(n, '!'), colour: COLOURS.partial, expires: EXPIRY_MS.partial, title: `${label}: partial, created ${plural(n, 'group')}; run cleanup again` };
      return failed('; Chrome refused the groups');
    }
    return { text: '=', colour: COLOURS.neutral, expires: EXPIRY_MS.neutral, title: `${label}: nothing changed, the offer no longer applies` };
  }

  if (result.success === false) return failed();
  const n = whole(result.groupsCreated);
  if (result.outcome === 'failed') return failed();
  if (result.outcome === 'partial') {
    return { text: badgeCount(n, '!'), colour: COLOURS.partial, expires: EXPIRY_MS.partial, title: `${label}: partial, created ${plural(n, 'group')}${closedNote}; run cleanup again` };
  }
  if (result.planPending) {
    return { text: 'WAIT', colour: COLOURS.waiting, persistent: 'pending', title: `${label}: a late grouping is being prepared for this window${closedNote}` };
  }
  if (result.planOffer) {
    return { text: 'PLAN', colour: COLOURS.waiting, persistent: 'offer', title: `${label}: a late grouping is waiting; open Foldnex to apply it${closedNote}` };
  }
  if (n > 0) return { text: badgeCount(n, 'G'), colour: COLOURS.done, expires: EXPIRY_MS.done, title: `${label}: created ${plural(n, 'group')}${closedNote}` };
  if (closed > 0) return { text: badgeCount(closed, 'D'), colour: COLOURS.done, expires: EXPIRY_MS.done, title: `${label}: closed ${plural(closed, 'duplicate tab')}; no groups changed` };
  return { text: '=', colour: COLOURS.neutral, expires: EXPIRY_MS.neutral, title: `${label}: nothing changed` };
}

// Browsers refuse setTimeout and clearTimeout when they are called as methods of another object.
const BROWSER_TIMERS = { set: (callback, ms) => setTimeout(callback, ms), clear: id => clearTimeout(id) };

export function createToolbar({ action, queryTabs, idleTitle = DEFAULT_IDLE_TITLE, timers = BROWSER_TIMERS }) {
  const windows = new Map();
  const stateOf = windowId => {
    if (!windows.has(windowId)) windows.set(windowId, { gen: 0, transient: null, timer: null, pending: false, offered: false, chain: Promise.resolve() });
    return windows.get(windowId);
  };
  const quiet = call => { try { return Promise.resolve(call).catch(() => {}); } catch { return Promise.resolve(); } };

  async function paint(windowId) {
    const state = windows.get(windowId);
    if (!state) return;
    const shown = state.transient
      || (state.pending && { text: 'WAIT', colour: COLOURS.waiting, title: 'Foldnex: a late grouping is being prepared for this window' })
      || (state.offered && { text: 'PLAN', colour: COLOURS.waiting, title: 'Foldnex: a late grouping is waiting; open Foldnex to apply it' })
      || { text: '', colour: null, title: idleTitle };
    let tabs = [];
    try { tabs = await queryTabs(windowId); } catch { return; }
    await Promise.all(tabs.filter(tab => Number.isInteger(tab?.id)).map(async tab => {
      await quiet(action.setBadgeText?.({ tabId: tab.id, text: shown.text }));
      if (shown.colour) await quiet(action.setBadgeBackgroundColor?.({ tabId: tab.id, color: shown.colour }));
      await quiet(action.setTitle?.({ tabId: tab.id, title: shown.title }));
    }));
  }

  /** Paint the window's current state; paints queue so the last request wins. */
  function render(windowId) {
    const state = stateOf(windowId);
    state.chain = state.chain.then(() => paint(windowId)).catch(() => {});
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
      if (shown.persistent === 'pending') state.pending = true;
      if (shown.persistent === 'offer') state.offered = true;
      // The waiting states are not transient: they are shown from the window's own flags.
      return show(windowId, shown.persistent ? { ...shown, expires: EXPIRY_MS.done, title: shown.title } : shown);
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
      const state = stateOf(windowId);
      state.offered = Boolean(on);
      return render(windowId);
    },
    /** Re-apply a window's state to its tabs (new tabs carry no per-tab values). */
    refresh(windowId) { return stateOf(windowId) && render(windowId); },
    forget(windowId) {
      const state = windows.get(windowId);
      if (state?.timer) timers.clear(state.timer);
      windows.delete(windowId);
    }
  };
}
