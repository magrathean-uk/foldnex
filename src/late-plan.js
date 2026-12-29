/**
 * Foldnex - Late plans
 * A plan that missed its click's deadline: the request still out for a window,
 * the offer its answer becomes, and applying that offer on the person's word.
 */

import { PROVIDER_CATALOG } from './ai-engine.js';
import { ExactResultCache, PlanOfferStore, readResetEpoch, tabSetSignature } from './cache-engine.js';
import { MAX_GROUPS } from './group-policy.js';
import { buildLockedGroups, lockedPartitionKey, ownerEntries, ownersKey, withCurrentOwners } from './locked-groups.js';
import { createRemember, recordRun, runRecord } from './run-record.js';
import { getRunScope, loadGroupingSettings, usesPlanRequest } from './run-scope.js';
import { getGroupableTabs, placeGroups, readLiveGroups, readMembership, withPages } from './strip.js';
import {
  exactResultScope, fingerprintsOf, forgetStrip, overlayRememberedNames, pagesOf, planBase, settleGroups, storeResult, stripKeyOf
} from './window-memory.js';

// Per window: the plan request that missed its click's deadline, until it
// settles into an offer or is dropped. Keyed by the window; the entry holds
// the tab set, engine scope and locked partition the request was made for.
export const latePlans = new Map();

/**
 * Stop a window's late plan (window closed or ungrouped, or superseded by an
 * applied plan): the request still in flight is aborted and offers nothing.
 */
export function cancelPlanWork(windowId) {
  const entry = latePlans.get(windowId);
  if (entry) {
    entry.cancelled = true;
    entry.abort?.();
  }
  latePlans.delete(windowId);
}

// The cleanups that are running, each with its window and the controller that stops it.
const runningClicks = new Set();

/**
 * Watch the window of a cleanup until `end`: `signal` aborts when the window
 * closes. This covers the time before a request is late, when latePlans does
 * not know it yet.
 */
export function watchWindow(windowId) {
  const click = { windowId, controller: new AbortController() };
  runningClicks.add(click);
  return { signal: click.controller.signal, end: () => runningClicks.delete(click) };
}

/** A window closed: stop the cleanup running in it, before or after its request goes out, and its late plan. */
export function stopWindowWork(windowId) {
  for (const click of runningClicks) {
    if (click.windowId === windowId) click.controller.abort(Object.assign(new Error('The window was closed'), { code: 'window-closed' }));
  }
  cancelPlanWork(windowId);
}

function sameMembership(a, b) {
  return JSON.stringify(a || null) === JSON.stringify(b || null);
}

/**
 * The identity a plan is bound to: tab set, engine scope and locked partition.
 * A late plan is bound to `signature` (tab IDs and addresses); an applied plan
 * is reused only for `tabSet`, which counts titles too.
 */
export async function planBinding(groupableTabs, locked, cacheScope) {
  const signature = await tabSetSignature(groupableTabs);
  const tabSet = await tabSetSignature(groupableTabs, { titles: true });
  const lockedKey = lockedPartitionKey(locked);
  return { signature, tabSet, scope: cacheScope, locked: lockedKey, owners: ownersKey(ownerEntries(locked)), key: `${signature}|${cacheScope}|${lockedKey}` };
}

/** A window's tabs, or null for a private or empty window. Read before any store. */
export async function readWindowTabs(windowId) {
  if (!Number.isInteger(windowId)) return null;
  const tabs = await chrome.tabs.query({ windowId });
  if (!tabs?.length || tabs.some(tab => tab.incognito)) return null;
  return tabs;
}

/** The engine and strategy an offer was made with, read from its scope (getRunScope), or null when it names none. */
function offerMadeWith(offer) {
  const [, strategy, , provider] = String(offer?.scope || '').split(':');
  return strategy && Object.hasOwn(PROVIDER_CATALOG, provider || '') ? { provider, strategy } : null;
}

/**
 * How a stored offer stands. 'changed': the window is not the one it was made
 * for, so it is of no more use. The tab set (IDs and full URLs; a title may
 * change by itself), the locked partition and the tab-group membership the
 * offer was stored with must be the same. 'settings-changed': the window fits
 * but another engine, model or strategy is selected; the answer is paid for,
 * so the offer waits until the person goes back. 'fits': it can be applied.
 */
export async function offerState(offer, groupable, settings) {
  return (await judgeOffer(offer, groupable, settings)).state;
}

/** offerState with the rule and Socials groups (`locked`) that it read. */
async function judgeOffer(offer, groupable, settings) {
  const changed = { state: 'changed' };
  if (!groupable?.length || !offerMadeWith(offer)) return changed;
  if (await tabSetSignature(groupable) !== offer.signature) return changed;
  const { locked } = await buildLockedGroups(groupable);
  if (lockedPartitionKey(locked) !== offer.locked) return changed;
  if (!sameMembership(readMembership(groupable), offer.membership)) return changed;
  return { state: usesPlanRequest(settings) && offer.scope === getRunScope(settings).cacheScope ? 'fits' : 'settings-changed', locked };
}

/**
 * The offer waiting for a window, or null. A private window reads nothing.
 * With `verify`, an offer that no longer fits the window is dropped and null
 * returned; one made with other settings than `settings` (else the saved ones)
 * is kept and returned with `settingsChanged` and `madeWith`. `tabs` is a
 * window read the caller made an instant ago (never a stale one), so the
 * announcement does not read the same window twice.
 * @returns {Promise<{windowId: number, groups: number, createdAt: number, settingsChanged?: true, madeWith?: {provider: string, strategy: string}}|null>}
 */
export async function getPlanOffer(windowId, { verify = false, settings = null, tabs: readTabs = null } = {}) {
  const tabs = readTabs || await readWindowTabs(windowId);
  if (!tabs) return null;
  const offer = await PlanOfferStore.get(windowId);
  if (!offer) return null;
  const state = verify ? await offerState(offer, getGroupableTabs(tabs), settings || await loadGroupingSettings()) : null;
  if (state === 'changed') {
    await PlanOfferStore.remove(offer.windowId);
    return null;
  }
  return {
    windowId: offer.windowId,
    groups: offer.groups.length,
    createdAt: offer.createdAt,
    ...(state === 'settings-changed' && { settingsChanged: true, madeWith: offerMadeWith(offer) })
  };
}

/**
 * Apply the stored late plan for a window, on the user's word. It is applied
 * only while it still fits the window and the settings (offerState), checked
 * again with the reset epoch just before the strip changes, using that
 * snapshot. The offer is consumed and the caches written only after Chrome
 * took every group; until then it stays, with the strip as it now is, so that
 * a second Apply places the rest without a new request. A changed window drops
 * the offer, changed settings keep it. Callers hold the worker's grouping lock.
 */
export async function applyPlanOffer(windowId, settings = null) {
  const none = { success: false, reason: 'none' };
  const tabs = await readWindowTabs(windowId);
  if (!tabs) return none;
  const offer = await PlanOfferStore.get(windowId);
  if (!offer) return none;
  const effectiveSettings = settings || await loadGroupingSettings();
  const changed = async () => {
    await PlanOfferStore.remove(offer.windowId);
    return { success: false, reason: 'changed' };
  };
  const groupable = getGroupableTabs(tabs);
  const { state, locked } = await judgeOffer(offer, groupable, effectiveSettings);
  if (state === 'changed') return changed();
  if (state === 'settings-changed') return { success: false, reason: 'settings-changed' };
  const startedAt = performance.now();
  const epoch = offer.g;

  // The person can have named a group while the answer was out: the offer takes
  // that name as a repeated cleanup would. A rule can have another colour or
  // spelling by now too. The rules applied are the ones stored below, so the
  // next cleanup sees a change made after they were read.
  const pages = await ExactResultCache.makeContext(groupable, offer.scope);
  const copies = withCurrentOwners(offer.groups, locked).map(group => ({ ...group, tabIds: [...group.tabIds] }));
  const groups = await settleGroups(await overlayRememberedNames(copies, pages), groupable);

  // Immediately before the strip changes: the same window, then the same
  // epoch, read after the last policy read.
  const liveGroups = await readLiveGroups(offer.windowId);
  const liveTabs = await readWindowTabs(offer.windowId);
  const live = liveTabs ? getGroupableTabs(liveTabs) : null;
  if (await offerState(offer, live, effectiveSettings) !== 'fits' || await readResetEpoch() !== epoch) return changed();
  cancelPlanWork(offer.windowId);
  await forgetStrip(offer.windowId);
  const {
    created, failed, attempted, skipped, titleFailed, titlesKept, outcome, placedGroups, tabGroups, reviewGroupId, confirmedTabs, leftOut
  } = await placeGroups(groups, offer.windowId, {
    incognito: false,
    collapse: Boolean(effectiveSettings.collapseGroupsOnCreation),
    liveTabs,
    liveGroups
  });
  const remember = createRemember();
  const complete = failed === 0 && titleFailed === 0;
  let offerKept = false;
  if (complete) {
    await remember(() => PlanOfferStore.remove(offer.windowId));
    await remember(async () => {
      const { tabSet, scope, owners } = await planBinding(live, locked, offer.scope);
      await storeResult(offer.windowId, {
        plan: {
          groups,
          applied: { tabSet, scope, locked: owners, groups },
          base: { scope, ...planBase(groups, await fingerprintsOf(live), locked) },
          reviewGroupId,
          placements: withPages(tabGroups, await pagesOf(live))
        },
        exact: { tabs: live, scope: await exactResultScope(scope, locked, live), groups },
        strip: { key: await stripKeyOf(live, locked, scope) }
      }, { epoch, remember });
    });
  } else {
    // The strip is not recorded as the applied plan. The offer now belongs to
    // the strip as it is, unless the window itself changed meanwhile.
    await remember(async () => {
      const now = await readWindowTabs(offer.windowId);
      if (now) await PlanOfferStore.put(offer.windowId, { ...offer, membership: readMembership(getGroupableTabs(now)) }, { epoch });
      offerKept = Boolean(await getPlanOffer(offer.windowId, { verify: true, settings: effectiveSettings }));
    });
  }
  // A late grouping is held to the group maximum; no compactness target applied,
  // no assessment ran and Apply sends nothing.
  await remember(async () => recordRun(runRecord(effectiveSettings, {
    source: 'plan-offer',
    outcome,
    groupsCreated: created,
    groupsAttempted: attempted,
    tabsGrouped: confirmedTabs,
    tabsUnplaced: leftOut,
    groupLimit: MAX_GROUPS,
    modelCalls: { plan: 0 },
    latencyMs: Math.round(performance.now() - startedAt)
  })));
  const result = { outcome, groupsCreated: created, tabsConfirmed: confirmedTabs, groups: placedGroups, windowId: offer.windowId };
  if (!complete) {
    return {
      ...result,
      success: false,
      reason: 'failed',
      offerKept,
      groupsAttempted: attempted || created + failed,
      groupsFailed: failed,
      groupsSkipped: skipped,
      titlesFailed: titleFailed,
      titlesKept,
      unplacedTabs: leftOut
    };
  }
  return {
    ...result,
    success: true,
    source: 'plan-offer',
    ...(remember.failed && { notRemembered: true }),
    totalTabs: live.length,
    strategy: 'task',
    provider: getRunScope(effectiveSettings).provider,
    incognito: false
  };
}
