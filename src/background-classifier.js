/**
 * Foldnex - Background classifier
 * The background sends and prepares nothing on any engine: cloud engines and
 * Ollama plan a window in one request on a click, and Offline smart mode
 * groups on this device.
 *
 * Auto-group places new tabs by the local attach (attachNewTab) on every
 * engine, from the tab events the classifier below watches.
 */

import { hashToken, WindowPlanStore } from './cache-engine.js';
import { attachTabs } from './local-engine.js';
import { buildLockedGroups } from './locked-groups.js';
import { REVIEW_GROUP_NAME } from './planner.js';
import { getRunScope, loadGroupingSettings } from './run-scope.js';
import { getGroupableTabs, inSplitView } from './strip.js';

export const NEW_TABS_KEY = 'foldnex_new_tabs_v1';
const NO_GROUP = -1;
/** How long after a refused or overtaken attach the tab gets its one more try. */
const RETRY_MS = 1000;
/** How long after its page has loaded a new tab may still be placed by a changed title. */
const TITLE_SETTLE_MS = 10_000;
/** Stands for the page of a tab taken out of a group before that page arrived. */
const PAGE_PENDING = 'pending';

/** Address identity for "a new page": the URL without its fragment, hashed. */
export function pageKey(url) {
  return hashToken(String(url || '').replace(/#.*$/, ''));
}

/** What a tab taken out of a group stays out for: its page, or the one still on its way. */
function takenOutKey(tab) {
  return !tab?.url || tab.pendingUrl ? PAGE_PENDING : pageKey(tab.url);
}

/** Whether Chrome restored a tab, or put it to sleep, without loading its page. */
function isAsleep(tab) {
  return tab?.status === 'unloaded' || Boolean(tab?.discarded);
}

/**
 * Whether a tab has a title of its own. Chrome shows the address, usually
 * without its scheme, as the title of a page that has none (yet).
 */
function hasOwnTitle(tab) {
  const title = String(tab?.title || '').trim();
  if (!title) return false;
  // Parsed on both sides, so encoding, a leading www., the query and a closing slash make no difference.
  const page = address => {
    if (!URL.canParse(address)) return null;
    const { host, pathname } = new URL(address);
    return host ? `${host.replace(/^www\./, '')}${pathname.replace(/\/$/, '')}` : null;
  };
  const shown = title.replace(/^view-source:/i, '');
  const written = page(/^[a-z][a-z0-9+.-]*:\/\//i.test(shown) ? shown : `https://${shown}`);
  return ![tab.url, tab.pendingUrl].some(address => address
    && (title === address || (written !== null && written === page(address.replace(/^view-source:/i, '')))));
}

// ---------------------------------------------------------------------------
// Auto-group by local attach
// ---------------------------------------------------------------------------

/*
 * With Auto-group on, a new tab that has its title joins one of its window's
 * existing tab groups on this device: a manual rule or Socials first (only
 * into the live group that is mostly theirs), otherwise the group whose
 * member titles it is most like (attachTabs, title words only). Nothing
 * reaching the threshold leaves it ungrouped. No group is created, no tab the
 * user placed is moved, no other window is touched, a private window is left
 * alone, and no provider request is sent on any engine. A half of a split view
 * is left alone too: Chrome keeps both halves in one group, so moving one tab
 * would move the other or end the split view.
 */

const lowerName = value => String(value || '').toLocaleLowerCase();

/**
 * Attach one new tab to an existing group in its window. With `windowId`, only
 * while the tab is still in that window: the person put it into another one.
 * @returns {Promise<{placed: boolean, groupId?: number, reason?: string}>}
 */
export async function attachNewTab(tabId, { settings = null, signal = null, windowId = null } = {}) {
  const resolved = settings || await loadGroupingSettings();
  if (!resolved.autoGroupNewTabs) return { placed: false, reason: 'off' };
  // By site category groups by address on a click; Auto-group stays with By task.
  if (getRunScope(resolved).groupingStrategy !== 'task') return { placed: false, reason: 'site' };

  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || tab.incognito || tab.pinned || !hasOwnTitle(tab) || tab.windowId !== (windowId ?? tab.windowId)) return { placed: false, reason: 'tab' };
  if ((tab.groupId ?? NO_GROUP) !== NO_GROUP) return { placed: false, reason: 'grouped' };
  // Chrome keeps both halves of a split view in one group, so the tab beside
  // this one would move as well.
  if (inSplitView(tab)) return { placed: false, reason: 'split' };
  const windowTabs = getGroupableTabs(await chrome.tabs.query({ windowId: tab.windowId }));
  if (windowTabs.some(item => item.incognito) || !windowTabs.some(item => item.id === tab.id)) return { placed: false, reason: 'tab' };

  const chromeGroups = (await chrome.tabGroups.query({ windowId: tab.windowId }))
    .filter(group => windowTabs.some(item => item.groupId === group.id));
  const { locked } = await buildLockedGroups(windowTabs, { incognito: false });
  const claimOf = id => locked.find(group => (group.tabIds || []).includes(id)) || null;
  const claim = claimOf(tab.id);
  // Review Later is known by its name or as the tab group the stored plan made
  // it. Without that group, it is the one that mostly holds the plan's review
  // tabs: a few of them sorted into another group do not make that one a queue.
  const record = await WindowPlanStore.get(tab.windowId).catch(() => null);
  const reviewIds = new Set([...(record?.groups || []), ...(record?.applied?.groups || [])]
    .filter(group => group?.kind === 'review').flatMap(group => group.tabIds || []));

  // A live group is a rule's, Socials' or an ordinary group by what more than
  // half of its members are, never by its title. An even split says nothing,
  // and such a group is left alone.
  const chooseTarget = (liveGroups, liveTabs) => {
    const membersOf = group => liveTabs.filter(item => item.groupId === group.id).map(item => item.id);
    const share = (group, test) => membersOf(group).filter(test).length;
    const mostly = (group, test) => share(group, test) * 2 > membersOf(group).length;
    const reviewIsLive = liveGroups.some(group => group.id === record?.reviewGroupId);
    const isReview = group => lowerName(group.title) === lowerName(REVIEW_GROUP_NAME)
      || (reviewIsLive ? group.id === record.reviewGroupId : mostly(group, id => reviewIds.has(id)));
    if (claim) {
      // A rule or Socials owns the tab: the one group that is mostly that
      // owner's, unless another group holds more of the owner's tabs.
      const owned = id => claimOf(id) === claim;
      const most = Math.max(0, ...liveGroups.map(group => share(group, owned)));
      const holding = liveGroups.filter(group => mostly(group, owned) && share(group, owned) === most);
      return holding.length === 1 ? holding[0] : null;
    }
    const free = id => claimOf(id) === null;
    const candidates = liveGroups.filter(group => mostly(group, free) && !isReview(group));
    const groups = candidates.map(group => ({ tabIds: membersOf(group).filter(free) }));
    const { placed } = attachTabs(groups, [tab], new Map(liveTabs.map(item => [item.id, item])));
    return placed.has(tab.id) ? candidates[placed.get(tab.id)] : null;
  };
  const target = chooseTarget(chromeGroups, windowTabs);
  if (!target) return { placed: false, reason: 'no_match' };

  // Recheck everything the decision rested on, immediately before the move:
  // consent first, then the choice of the group on the window as it now is,
  // the tab's window, group, pin and page, and the classifier's lifecycle.
  // Nothing is awaited between the last check and the move. Another tab that
  // joins the group meanwhile, or a new unread count in it, changes nothing.
  const now = await loadGroupingSettings();
  const shownGroups = await chrome.tabGroups.query({ windowId: tab.windowId }).catch(() => []);
  const liveTabs = getGroupableTabs(await chrome.tabs.query({ windowId: tab.windowId }).catch(() => []));
  const current = await chrome.tabs.get(tab.id).catch(() => null);
  const liveGroups = shownGroups.filter(group => liveTabs.some(item => item.groupId === group.id));
  // Whose a page is was read for the pages the window had then.
  const readFor = new Map(windowTabs.map(item => [item.id, item.url]));
  if (liveTabs.some(item => item.groupId === target.id && item.url !== readFor.get(item.id))
    || chooseTarget(liveGroups, liveTabs)?.id !== target.id) return { placed: false, reason: 'moved' };
  if (!now.autoGroupNewTabs || getRunScope(now).groupingStrategy !== 'task') return { placed: false, reason: 'off' };
  if (!current || current.windowId !== tab.windowId || current.pinned || current.incognito
    || (current.groupId ?? NO_GROUP) !== NO_GROUP || inSplitView(current) || current.status !== 'complete'
    || current.url !== tab.url || (current.pendingUrl || '') !== (tab.pendingUrl || '') || current.title !== tab.title) {
    return { placed: false, reason: 'moved' };
  }
  if (signal?.aborted) return { placed: false, reason: 'cancelled' };
  await chrome.tabs.group({ groupId: target.id, tabIds: [tab.id] });
  return { placed: true, groupId: target.id };
}

/**
 * Tabs opened or navigated to a new page while Auto-group was on ("fresh"),
 * the subset still waiting to be auto-grouped ("candidates", with the window
 * they opened in and when their page had loaded), the page key of each tab
 * taken out of a group, the page key every open tab last showed, and the
 * restored tabs that have not loaded yet ("asleep"). Session
 * storage keeps them across service-worker restarts and drops them with the
 * browser session.
 */
export function createNewTabTracker({ area = () => globalThis.chrome?.storage?.session } = {}) {
  let state = null;
  let loading = null;
  let saving = Promise.resolve();
  let queued = false;

  function ready() {
    if (state) return Promise.resolve(state);
    loading ??= Promise.resolve()
      .then(() => area()?.get(NEW_TABS_KEY))
      .catch(() => null)
      .then(stored => {
        const record = stored?.[NEW_TABS_KEY] || {};
        const byTab = entries => new Map(Object.entries(entries || {}).map(([id, value]) => [Number(id), value]));
        state = {
          first: !stored?.[NEW_TABS_KEY],
          fresh: new Set(Array.isArray(record.fresh) ? record.fresh : []),
          candidates: byTab(record.candidates),
          outKeys: byTab(record.out),
          pages: byTab(record.pages),
          asleep: new Set(Array.isArray(record.asleep) ? record.asleep : [])
        };
        return state;
      });
    return loading;
  }

  /** One write for all changes made before it starts. */
  function save() {
    if (!queued) {
      queued = true;
      saving = saving.then(() => {
        queued = false;
        return area()?.set({
          [NEW_TABS_KEY]: {
            fresh: [...state.fresh],
            candidates: Object.fromEntries(state.candidates),
            out: Object.fromEntries(state.outKeys),
            pages: Object.fromEntries(state.pages),
            asleep: [...state.asleep]
          }
        });
      }).catch(() => {});
    }
    return saving;
  }

  return {
    ready,
    async markNew(tabId, { grouped = false, windowId = null, page, isCurrent = () => true } = {}) {
      const s = await ready();
      if (!isCurrent()) return;
      if (page !== undefined) s.pages.set(tabId, page);
      s.fresh.add(tabId);
      s.outKeys.delete(tabId);
      if (!grouped) s.candidates.set(tabId, { windowId, loadedAt: null });
      else s.candidates.delete(tabId);
      await save();
    },
    /** The page of a candidate has loaded: its title may still settle for a while. */
    async markLoaded(tabId, loadedAt) {
      const s = await ready();
      const candidate = s.candidates.get(tabId);
      if (!candidate) return;
      s.candidates.set(tabId, { ...candidate, loadedAt });
      await save();
    },
    /** Placed, or no longer to be placed: not a candidate until a new page. */
    async markGrouped(tabIds) {
      const s = await ready();
      let changed = false;
      for (const id of tabIds || []) changed = s.candidates.delete(id) || changed;
      if (changed) await save();
    },
    /** Taken out of a group, or ungrouped by Ungroup all: stays out until a new page. */
    async markTakenOut(entries) {
      const s = await ready();
      for (const [tabId, key] of entries || []) {
        s.candidates.delete(tabId);
        s.outKeys.set(tabId, key);
      }
      await save();
    },
    async forget(tabId) {
      const s = await ready();
      const changed = [s.fresh, s.candidates, s.outKeys, s.pages, s.asleep].map(kept => kept.delete(tabId)).some(Boolean);
      if (changed) await save();
    },
    /** Forget which tabs are new or taken out. The pages stay: they are noted with Auto-group off as well. */
    async clear() {
      const s = await ready();
      s.fresh.clear();
      s.candidates.clear();
      s.outKeys.clear();
      await save();
    },
    /** Retire old admissions while preserving explicit Ungroup choices. */
    async retireAdmissions() {
      const s = await ready();
      s.fresh.clear();
      s.candidates.clear();
      await save();
    },
    /**
     * Note the page a tab shows, unless `onlyFirst` and one is known. `asleep`:
     * the tab has yet to load it. Returns the page known before; the write is
     * not waited for.
     */
    async notePage(tabId, key, { onlyFirst = false, asleep = false } = {}) {
      const s = await ready();
      const before = s.pages.get(tabId);
      if (before === key || (onlyFirst && before !== undefined)) return before;
      s.pages.set(tabId, key);
      if (asleep) s.asleep.add(tabId);
      save();
      return before;
    },
    /** A tab loads: whether it was restored asleep and this is its first load. */
    async wake(tabId) {
      const s = await ready();
      const woke = s.asleep.delete(tabId);
      if (woke) save();
      return woke;
    },
    /** Whether this browser session had no record yet when it was read. */
    async isFirstRun() {
      return (await ready()).first;
    },
    async outKey(tabId) {
      return (await ready()).outKeys.get(tabId);
    },
    async freshIds() {
      return [...(await ready()).fresh];
    },
    async candidateIds() {
      return [...(await ready()).candidates.keys()];
    },
    async candidate(tabId) {
      return (await ready()).candidates.get(tabId);
    },
    flushed() {
      return saving;
    }
  };
}

/**
 * Watches tab events for Auto-group: which tabs are new (createNewTabTracker)
 * and, once a candidate has loaded with its title, its local attach. Attaches
 * in flight are part of the pause and idle lifecycle, so a cleanup, Ungroup or
 * Apply cancels or waits for them. Nothing else is queued or sent.
 */
export function createBackgroundClassifier({
  tracker = createNewTabTracker(),
  attach = attachNewTab,
  retryMs = RETRY_MS,
  now = () => Date.now()
} = {}) {
  let holds = 0;
  // Time spent paused does not count against a candidate's settling title.
  let pausedSince = 0;
  let pausedTotal = 0;
  const pausedBeforeLoad = new Map();
  // Bumped by every pause: a tab event admitted before it never starts an attach.
  let pauses = 0;
  let configuration = 0;
  let admissionsReady = Promise.resolve();
  // Auto-group attaches in flight, by tab: part of the pause and idle
  // lifecycle, so a cleanup, Ungroup or Apply waits for or cancels them.
  const attaches = new Map();
  // Tabs whose event was skipped, or whose attach was cancelled, overtaken or
  // refused: each gets one more try, as no further event may come.
  const missed = new Set();
  let retryTimer = null;

  const paused = () => holds > 0;
  const pausedMs = () => pausedTotal + (paused() ? now() - pausedSince : 0);

  /** A tab moved to another window was put there by the person. */
  const changedWindow = (candidate, tab) => candidate.windowId !== null && tab?.windowId !== candidate.windowId;

  // Tabs already open when a browser session, or the extension, starts: with
  // their pages noted, the first load of a restored tab is not a new page and
  // the next page of any other one is.
  async function noteOpenTabs() {
    if (!await tracker.isFirstRun()) return;
    for (const tab of await globalThis.chrome?.tabs?.query?.({}) || []) {
      const address = tab.pendingUrl || tab.url;
      if (!tab.incognito && address) await tracker.notePage(tab.id, pageKey(address), { onlyFirst: true, asleep: isAsleep(tab) });
    }
  }
  noteOpenTabs().catch(() => {});

  function cancelAttaches(reason, tabId = null) {
    for (const [id, work] of attaches) if (tabId === null || id === tabId) work.controller.abort(new Error(reason));
  }

  function pause() {
    if (!paused()) pausedSince = now();
    holds++;
    pauses++;
    cancelAttaches('Paused for cleanup');
  }

  function resume() {
    if (holds === 1) pausedTotal = pausedMs();
    holds = Math.max(0, holds - 1);
    if (holds === 0) retryMissed().catch(() => {});
  }

  function retrySoon() {
    retryTimer ??= setTimeout(() => {
      retryTimer = null;
      retryMissed().catch(() => {});
    }, retryMs);
  }

  /** Try each missed tab once more, if it is still a loaded, titled, ungrouped candidate. */
  async function retryMissed() {
    const version = configuration;
    await admissionsReady;
    if (paused() || version !== configuration) return;
    const ids = [...missed];
    missed.clear();
    for (const tabId of ids) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      // Read last: an Ungroup during the wait above takes its tabs out.
      const candidate = await tracker.candidate(tabId);
      if (version !== configuration) return;
      if (paused() || attaches.has(tabId)) {
        // The end of the pause or of the running attach brings the retry.
        missed.add(tabId);
        continue;
      }
      if (candidate && !changedWindow(candidate, tab) && tab?.status === 'complete' && hasOwnTitle(tab)
        && (tab.groupId ?? NO_GROUP) === NO_GROUP) startAttach(tabId, candidate, { again: true });
    }
  }

  /** Attach a candidate in the window it opened in, registered until it settles. */
  function startAttach(tabId, { windowId }, { again = false } = {}) {
    const controller = new AbortController();
    const admitted = pauses;
    const work = { controller, done: null };
    work.done = (async () => {
      let lost = false;
      try {
        const result = await attach(tabId, { signal: controller.signal, windowId });
        if (result?.placed) await tracker.markGrouped([tabId]);
        lost = result?.reason === 'moved' || result?.reason === 'cancelled';
      } catch (error) {
        // The tab may close or move while it is placed.
        console.warn('[Foldnex] Auto-group could not place a tab:', error?.message);
        lost = true;
      } finally {
        if (attaches.get(tabId) === work) attaches.delete(tabId);
      }
      // A second try is not repeated, unless a pause cut it short: that pause
      // may have ended before the try settled.
      if (lost && (!again || admitted !== pauses)) missed.add(tabId);
      if (missed.has(tabId) && !paused()) retrySoon();
    })();
    attaches.set(tabId, work);
    return work.done;
  }

  /** Configuration changes invalidate work immediately without changing holds. */
  function invalidate() {
    configuration++;
    missed.clear();
    admissionsReady = admissionsReady.then(() => tracker.retireAdmissions());
    // Prevent an unhandled rejection; tab events still await the original
    // barrier and fail closed if admission retirement cannot complete.
    admissionsReady.catch(() => {});
    cancelAttaches('Background settings changed');
  }

  /** Settles once every attach in flight has finished or stopped. */
  function whenIdle() {
    const work = [...attaches.values()].map(item => item.done);
    return work.length > 0 ? Promise.all(work).then(() => {}) : Promise.resolve();
  }

  return {
    async noteTabCreated(tab, { autoGroup = false } = {}) {
      if (!tab || tab.incognito || !Number.isInteger(tab.id)) return;
      const version = configuration;
      await admissionsReady;
      if (version !== configuration) return;
      // A tab Chrome restores without loading is not new.
      const address = tab.pendingUrl || tab.url;
      if (autoGroup && !isAsleep(tab)) {
        await tracker.markNew(tab.id, {
          grouped: (tab.groupId ?? NO_GROUP) !== NO_GROUP,
          windowId: tab.windowId ?? null,
          page: pageKey(address),
          isCurrent: () => version === configuration
        });
      } else if (address) {
        // Without an address yet, the first one it reports is noted, not new.
        await tracker.notePage(tab.id, pageKey(address), { asleep: isAsleep(tab) });
      }
    },
    async noteTabUpdated(tabId, changeInfo = {}, tab = {}, { autoGroup = false } = {}) {
      if (!Number.isInteger(tabId) || tab?.incognito) return;
      const version = configuration;
      const admitted = pauses;
      await admissionsReady;
      if (version !== configuration) return;
      // A tab placed by hand or navigating away is no longer the tab an
      // attach in flight decided on.
      if (Number.isInteger(changeInfo.groupId) || typeof changeInfo.url === 'string' || changeInfo.status === 'loading') {
        cancelAttaches('Tab changed', tabId);
      }
      if (Number.isInteger(changeInfo.groupId)) {
        if (changeInfo.groupId === NO_GROUP) await tracker.markTakenOut([[tabId, takenOutKey(tab)]]);
        else await tracker.markGrouped([tabId]);
      }

      let out = await tracker.outKey(tabId);
      const shown = changeInfo.url || (changeInfo.status === 'complete' ? tab?.url : '');
      if (out === PAGE_PENDING && shown && !tab?.pendingUrl) {
        // The page that was on its way when the tab was taken out, wherever a
        // redirect led it, or the old one if the navigation came to nothing.
        out = pageKey(shown);
        await tracker.markTakenOut([[tabId, out]]);
      }

      // The first load of a restored tab can end at another address (a redirect).
      const woke = (typeof changeInfo.url === 'string' || changeInfo.status === 'complete') && await tracker.wake(tabId);
      if (typeof changeInfo.url === 'string') {
        const key = pageKey(changeInfo.url);
        const page = await tracker.notePage(tabId, key);
        if (version !== configuration) return;
        // Chrome reports the address of a restored tab when it first loads. The
        // page it already had is a reload, and a tab never seen before is old:
        // new ones are noted as they open.
        const known = out !== undefined || page !== undefined;
        const reload = woke || key === out || key === page || out === PAGE_PENDING;
        // A same-document change (fragment, history API, a map rewriting its
        // address as it pans) is never a new page.
        const sameDocument = tab?.status === 'complete' && changeInfo.status !== 'loading';
        if (known && !reload && !sameDocument && autoGroup) {
          await tracker.markNew(tabId, {
            grouped: (tab?.groupId ?? NO_GROUP) !== NO_GROUP, windowId: tab?.windowId ?? null, isCurrent: () => version === configuration
          });
        }
      }

      if (version !== configuration) return;
      if (!autoGroup || tab?.status !== 'complete' || !(changeInfo.status === 'complete' || changeInfo.title)
        || (tab.groupId ?? NO_GROUP) !== NO_GROUP) return;
      const candidate = await tracker.candidate(tabId);
      if (!candidate || version !== configuration) return;
      // A tab left ungrouped stays where it is once its title has settled: a
      // later one (the next video, an unread count) must not move it.
      const settled = candidate.loadedAt !== null
        && now() - candidate.loadedAt - (pausedMs() - (pausedBeforeLoad.get(tabId) ?? 0)) > TITLE_SETTLE_MS;
      if (settled || changedWindow(candidate, tab)) {
        await tracker.markGrouped([tabId]);
        return;
      }
      if (candidate.loadedAt === null) {
        pausedBeforeLoad.set(tabId, pausedMs());
        await tracker.markLoaded(tabId, now());
        // Meanwhile the person can have placed the tab or taken it out of a
        // group, or it has gone on to another page, which has its own events.
        const still = await tracker.candidate(tabId);
        if (version !== configuration || !still || still.loadedAt === null) return;
      }
      // Auto-group: a new tab with its title joins an existing group on this
      // device, on every engine and with no request. Not during a cleanup,
      // which may leave the tab out: it is tried once the last pause ends.
      if (hasOwnTitle({ ...tab, title: tab.title || changeInfo.title })) {
        if (paused() || admitted !== pauses || attaches.has(tabId)) {
          missed.add(tabId);
          // The end of the pause or of the running attach brings the retry; a
          // pause that has already ended does not.
          if (!paused() && !attaches.has(tabId)) retrySoon();
          return;
        }
        await startAttach(tabId, candidate);
      }
    },
    async noteTabRemoved(tabId) {
      pausedBeforeLoad.delete(tabId);
      missed.delete(tabId);
      await tracker.forget(tabId);
    },
    /** After Ungroup all: the window's tabs stop being candidates until they open a new page. */
    async noteWindowUngrouped(windowId) {
      if (!Number.isInteger(windowId)) return;
      const tabs = await chrome.tabs.query({ windowId });
      await tracker.markTakenOut(tabs.filter(tab => !tab.incognito).map(tab => [tab.id, takenOutKey(tab)]));
    },
    /** Turning Auto-group off forgets which tabs were new. */
    async setAutoGroup(enabled) {
      if (!enabled) await tracker.clear();
    },
    /**
     * The engine, Auto-group or a credential changed: cancel every attach in
     * flight and retire old admissions. Waits up to `waitMs` for the cancelled
     * attaches to stop.
     */
    async clear({ waitMs = 1000 } = {}) {
      pause();
      invalidate();
      let timer = null;
      try {
        await Promise.race([whenIdle(), new Promise(resolve => { timer = setTimeout(resolve, waitMs); })]);
      } finally {
        clearTimeout(timer);
        resume();
      }
    },
    pause,
    invalidate,
    resume,
    whenIdle
  };
}
