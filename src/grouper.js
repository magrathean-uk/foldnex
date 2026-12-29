/**
 * Foldnex - Group Orchestrator
 * A cleanup from start to end: closes duplicates, chooses the groups, puts them
 * on the strip, and stores and records what came of it.
 */

import {
  ExactResultCache,
  LearningCache,
  PlanMemory,
  PlanOfferStore,
  WindowPlanStore,
  readResetEpoch,
  tabSetSignature
} from './cache-engine.js';
import { classifyProviderFailure, planReasoningEffort, planWindowWithCloud, sendsTabData } from './ai-engine.js';
import { createClickBudget, settleWithin } from './click-budget.js';
import { createTrace, noopTrace } from './debug-trace.js';
import { eliminateDuplicateTabs } from './duplicates.js';
import { embedWindow, loadTable, urlWords } from './embedder.js';
import { assessGroupingQuality, groupCeiling, MAX_GROUPS } from './group-policy.js';
import { cancelPlanWork, getPlanOffer, latePlans, offerState, planBinding, readWindowTabs, watchWindow } from './late-plan.js';
import { attachTabs, planLocally } from './local-engine.js';
import { buildLockedGroups, ownerChanges, ownersKey, readOwners } from './locked-groups.js';
import { enforcePlan, ensureUniqueNames, isLockedGroup, isReviewGroup, REVIEW_GROUP_NAME, transferNames } from './planner.js';
import { completeLateRun, createRemember, recordRun, runRecord, usageFields } from './run-record.js';
import { getRunScope, loadGroupingSettings, usesPlanRequest } from './run-scope.js';
import { clusterTabsBySite, isSocialSite } from './site-clusterer.js';
import {
  changeOutcome, createStripEditor, getGroupableTabs, inTabGroup, joinSplitViews, placeGroups, placeUpkeepOnStrip, readMembership, ungroupTabs, withPages
} from './strip.js';
import {
  DIGEST_CHARS, exactResultScope, fingerprintsOf, forgetStrip, groupsKeptByHand, overlayRememberedNames, pagesOf, planBase,
  settleGroups, storeResult, stripKeyOf
} from './window-memory.js';

// The popup and the tests take these names from here.
export { createClickBudget } from './click-budget.js';
export { eliminateDuplicateTabs, getDuplicateTabKey } from './duplicates.js';
export { applyPlanOffer, cancelPlanWork, getPlanOffer } from './late-plan.js';
export { buildLockedGroups, lockedPartitionKey } from './locked-groups.js';
export { scrubRunRecordNames } from './run-record.js';
export { getRunScope, loadGroupingSettings } from './run-scope.js';
export { changeOutcome, getGroupableTabs, hasExplicitColor } from './strip.js';
export { mergeGroupsByName } from './window-memory.js';

// One deadline governs a click. Model work stops APPLY_RESERVE_MS before it
// so the strip is always regrouped on time; late answers only fill caches.
export const CLICK_BUDGET_MS = 4500;
// A cloud or Ollama click waits this long in total for its one plan request.
export const PLAN_CLICK_BUDGET_MS = 6000;
// A click attaches new tabs to the last model plan, with no request, while
// they are at most this share of the window's unlocked tabs.
export const UPKEEP_SHARE = 0.1;
/** Sources that bring back or extend an earlier result instead of planning anew. */
const REUSED_SOURCES = new Set(['exact-cache', 'stored-plan', 'plan-upkeep']);
export const APPLY_RESERVE_MS = 600;
// While a plan request is out, the word table is read only this long before the
// click stops waiting: an answer in time needs no table.
const TABLE_LEAD_MS = 1000;

function mergeExplicitGroups(groups, explicitGroups) {
  if (!explicitGroups?.length) return groups;
  const explicitIds = new Set(explicitGroups.flatMap(group => group.tabs.map(tab => tab.id)));
  const retained = (groups || []).map(group => ({
    ...group,
    tabIds: (group.tabIds || []).filter(id => !explicitIds.has(id))
  })).filter(group => group.tabIds.length > 0);

  for (const explicit of explicitGroups) {
    const existing = retained.find(group => group.name.toLowerCase() === explicit.name.toLowerCase());
    const ids = explicit.tabs.map(tab => tab.id);
    if (existing) {
      existing.tabIds.push(...ids);
      // The person chose the rule's colour. Review Later stays grey.
      if (!isReviewGroup(existing)) Object.assign(existing, { color: explicit.color || 'blue', colorExplicit: true });
    } else retained.push({ name: explicit.name, color: explicit.color || 'blue', colorExplicit: true, tabIds: ids });
  }
  return retained;
}

/**
 * The embedding table if it is ready within `ms` (0: only if it has already
 * loaded), else null. `tableLoad` is loadTable()'s promise, which never
 * rejects. `unavailable`: the file could not be read, or not within the wait.
 */
async function tableWithin(tableLoad, ms) {
  const wait = Math.max(0, ms);
  const outcome = await settleWithin(tableLoad, wait);
  const table = outcome.value || null;
  return { table, unavailable: !table && (outcome.state !== 'timeout' || wait > 0) };
}

/**
 * Vectors for the local engine from the table: title plus URL words at 0.5,
 * idf on (as measured in eval/product-local.mjs). null without a table.
 */
function localVectors(table, tabs) {
  if (!table || tabs.length < 2) return null;
  try {
    const rows = embedWindow(table, tabs.map(tab => [String(tab.title || ''), urlWords(tab.url || tab.pendingUrl || '')]), { idf: true, urlWeight: 0.5 });
    return new Map(tabs.map((tab, index) => [tab.id, rows[index]]));
  } catch {
    return null;
  }
}

/**
 * The Offline smart mode click: the local engine plans the whole pool. No
 * request, and nothing is cached by tab. Pure of Chrome group changes.
 */
async function groupOffline(groupableTabs, locked, {
  budget = null,
  trace = noopTrace,
  windowId = null,
  incognito = false
} = {}) {
  const clickBudget = budget || createClickBudget(CLICK_BUDGET_MS);
  const lockedIds = new Set((locked || []).flatMap(group => group.tabIds || []));
  const pool = groupableTabs.filter(tab => !lockedIds.has(tab.id));
  const tabsById = new Map(groupableTabs.map(tab => [tab.id, tab]));
  const qualityFlags = [];
  // Locked groups fill every slot: as on the plan path, the other tabs get
  // no group and are reported, never an eleventh group.
  const lockedCount = (locked || []).filter(group => (group?.tabIds || []).length > 0).length;
  const noFreeSlot = lockedCount >= MAX_GROUPS && pool.length > 0;
  // Read while the rest is prepared, and only for a result that uses it.
  const tableLoad = pool.length >= 2 && !noFreeSlot ? loadTable() : null;

  // Fingerprints so user renames stick. Incognito reads and keeps nothing.
  const fingerprintById = incognito ? new Map() : await fingerprintsOf(pool);
  const memory = incognito ? null : await PlanMemory.read();
  const loaded = tableLoad ? await tableWithin(tableLoad, clickBudget.remaining() - APPLY_RESERVE_MS) : null;
  if (loaded?.unavailable) qualityFlags.push('table_unavailable');
  const local = placeLocally(pool, tabsById, locked, { fingerprintById, memory, table: loaded?.table });
  if (noFreeSlot) qualityFlags.push('no_free_slot');
  trace.mark('planned', { groups: local.groups.length, local: true });
  return {
    groups: noFreeSlot ? local.groups.filter(isLockedGroup) : local.groups,
    unplacedTabIds: noFreeSlot ? pool.map(tab => tab.id) : [],
    source: 'offline',
    meta: null,
    modelCalls: {},
    deadlineHit: false,
    fallbackCode: null,
    fallbackUsed: false,
    fallbackReason: null,
    localEmbedding: local.localEmbedding,
    qualityFlags,
    windowId
  };
}

/**
 * The local result with no provider request: the local engine over the pool
 * (src/local-engine.js), locked groups first and Review Later last, with
 * remembered user renames. Used by Offline smart mode, when a plan is late,
 * fails or is not worth sending, and in incognito. With the embedding table,
 * title words plus vectors; `localEmbedding` names what made the groups, as the
 * engine sets vectors aside that lump the window together.
 */
function placeLocally(pool, tabsById, locked, { fingerprintById, memory, table = null }) {
  const { groups, channel } = planLocally(pool, { locked, tabsById, vectors: localVectors(table, pool), memory, fingerprintById });
  return { groups, localEmbedding: channel === 'vectors' ? 'table' : 'words' };
}

/**
 * Upkeep of the last model plan for a changed window, with no request. New
 * tabs are unlocked tabs the plan did not cover, or whose title or address
 * changed since. At most UPKEEP_SHARE of the unlocked tabs: plan tabs keep
 * their groups, closed tabs drop out, new tabs join a group by attachTabs
 * (title words only) or go to Review Later, and locked groups win. User
 * renames recorded since the plan carry over. Returns null when a new plan
 * is due.
 */
function planUpkeep(base, groupableTabs, locked, { fingerprints, memory, appliedIds = new Set() }) {
  if (!base || !Array.isArray(base.tabs) || !Array.isArray(base.groups)) return null;
  let lockedGroups = (locked || []).filter(group => (group.tabIds || []).length > 0);
  const lockedIds = new Set(lockedGroups.flatMap(group => group.tabIds));
  const pool = groupableTabs.filter(tab => !lockedIds.has(tab.id));
  if (pool.length === 0) return null;
  const known = new Map(base.tabs);
  const fresh = pool.filter(tab => known.get(tab.id) !== fingerprints.get(tab.id)?.slice(0, DIGEST_CHARS));
  if (fresh.length > UPKEEP_SHARE * pool.length) return null;

  const freshIds = new Set(fresh.map(tab => tab.id));
  const kept = new Set(pool.map(tab => tab.id).filter(id => !freshIds.has(id)));
  const groups = base.groups
    .map(group => ({ ...group, tabIds: group.tabIds.filter(id => kept.has(id)) }))
    .filter(group => group.tabIds.length > 0);
  const tabsById = new Map(pool.map(tab => [tab.id, tab]));
  const { placed, unplaced } = attachTabs(groups, fresh, tabsById);
  for (const [id, index] of placed) groups[index].tabIds.push(id);
  // When the cap binds, the plan's groups and the rule or Socials groups the
  // last result placed keep their slots; a rule or Socials group that would be
  // an eleventh is not made, and its tabs stay ungrouped and are reported.
  let dropped = [];
  if (lockedGroups.length + groups.length > MAX_GROUPS) {
    const placedBefore = group => group.tabIds.some(id => appliedIds.has(id));
    const ordered = [...lockedGroups.filter(placedBefore), ...lockedGroups.filter(group => !placedBefore(group))];
    const room = Math.max(0, MAX_GROUPS - groups.length);
    lockedGroups = ordered.slice(0, room);
    dropped = ordered.slice(room).flatMap(group => group.tabIds);
  }
  // Unmatched new tabs go to Review Later; with no free slot for a new Review
  // Later they stay ungrouped and are reported, and no request is sent.
  let loose = [];
  if (unplaced.length > 0) {
    let review = groups.find(isReviewGroup);
    if (!review && lockedGroups.length + groups.length < MAX_GROUPS) {
      review = { name: REVIEW_GROUP_NAME, color: 'grey', tabIds: [], key: 'review', keys: ['review'], dominant: null, kind: 'review', nameSource: 'deterministic' };
      groups.push(review);
    }
    if (review) review.tabIds.push(...unplaced);
    else loose = [...unplaced];
  }
  const named = transferNames(groups, memory, { fingerprintById: fingerprints });
  const lockedOut = lockedGroups.map(group => ({ ...group, tabIds: [...group.tabIds], locked: true }));
  return {
    groups: ensureUniqueNames([...lockedOut, ...named], { tabsById: new Map(groupableTabs.map(tab => [tab.id, tab])) }),
    attached: placed.size,
    review: unplaced.length - loose.length,
    unplaced: [...loose, ...dropped],
    fresh: fresh.length,
    freshIds: [...freshIds]
  };
}

/**
 * The click path of cloud engines and Ollama: one plan request for the pool
 * (the groupable tabs minus the locked groups), validated by enforcePlan and
 * applied once if it is back within the budget. The deadline race starts at
 * dispatch. Otherwise the local placement is applied; a plan that lands later
 * is validated against the rows it was sent with, checked against the live
 * window, stored as an offer and announced. A private window never sends a
 * request. Nor is one sent with fewer than two free slots: Review Later
 * takes one as soon as a tab is left out, so no model folder would remain.
 * Nothing here sends label, naming or consolidation requests or leaves tabs
 * provisional. `latePlan.setBaseline(membership)` must be called once the local
 * result is on the strip, because the offer waits for it, and
 * `latePlan.setRecorded(timestamp)` once the run record is written. `signal`
 * aborts when the window closes: no request goes out after that, one in flight
 * is aborted, and the signal's reason is thrown.
 */
export async function groupByPlan(groupableTabs, locked, settings, {
  budget = null,
  trace = noopTrace,
  windowId = null,
  incognito = false,
  provider = settings?.provider,
  epoch = null,
  cacheScope = '',
  binding = null,
  onPlanOffer = null,
  onPlanFailed = null,
  onPhase = null,
  signal = null
} = {}) {
  const origin = epoch ?? await readResetEpoch();
  signal?.throwIfAborted();
  const clickBudget = budget || createClickBudget(PLAN_CLICK_BUDGET_MS);
  const lockedGroups = (locked || []).filter(group => (group.tabIds || []).length > 0);
  const lockedIds = new Set(lockedGroups.flatMap(group => group.tabIds));
  const pool = groupableTabs.filter(tab => !lockedIds.has(tab.id));
  const tabsById = new Map(groupableTabs.map(tab => [tab.id, tab]));
  const limit = MAX_GROUPS - lockedGroups.length;
  const modelCalls = { plan: 0 };
  const qualityFlags = [];
  const { requestedModel } = getRunScope(settings);
  const planEffort = planReasoningEffort(provider, requestedModel);

  // The request goes first; local work runs while it is in flight.
  let request = null;
  let raced = null;
  // A request may land late, unless its late work is cancelled (cancelPlanWork).
  const requestAbort = new AbortController();
  signal?.addEventListener('abort', () => requestAbort.abort(signal.reason), { once: true });
  // When the request went out and when it failed: a failed run records the
  // time from dispatch to failure (a few ms when it never left the browser,
  // the full round trip for an HTTP error).
  let dispatchedAt = null;
  let failedAt = null;
  // The local result needs the table; a valid answer in time does not.
  let tableLoad = null;
  const startTable = () => { tableLoad ??= loadTable(); };
  if (!incognito && pool.length >= 2 && limit >= 2) {
    request = planWindowWithCloud(pool, limit, settings, {
      trace,
      recordUsage: true,
      onDispatch: () => {
        modelCalls.plan++;
        dispatchedAt ??= performance.now();
        // Only now has a request left for the provider.
        onPhase?.({ phase: 'requesting', dispatched: true, provider });
      },
      signal: requestAbort.signal
    });
    request.catch(() => { failedAt = performance.now(); });
    // The deadline race starts at dispatch, so an answer that lands after the
    // deadline stays late however long the local work below takes, or a busy
    // event loop delays the timer.
    const cutoffAt = clickBudget.deadline - APPLY_RESERVE_MS;
    raced = settleWithin(request, 0, { strict: true, cutoffAt });
    // A late plan's stand-in cannot wait for the table, so it is read shortly before.
    const tableWaitMs = cutoffAt - TABLE_LEAD_MS - performance.now();
    if (tableWaitMs > 0) {
      const timer = setTimeout(startTable, tableWaitMs);
      raced.then(() => clearTimeout(timer));
    } else startTable();
  }

  const fingerprintById = incognito ? new Map() : await fingerprintsOf(pool);
  const memory = incognito ? null : await PlanMemory.read();
  const enforce = json => enforcePlan(json, pool, { locked: lockedGroups, tabsById, memory, fingerprintById });

  const outcome = raced ? await raced : { state: 'skipped' };
  signal?.throwIfAborted();
  // The local result, with the table when it is ready in time: it may wait for
  // the table until the apply reserve. The stand-in for a late plan has no time
  // left and takes the table only if it has already loaded.
  const tableWait = outcome.state === 'timeout' ? 0 : clickBudget.remaining() - APPLY_RESERVE_MS;
  // The local result is built only when the outcome needs it: no plan, a failed
  // or unusable one, a review-only one, or a late one. A valid plan replaces it,
  // so the clustering and placement it would cost are skipped.
  const shared = {
    source: 'local',
    meta: null,
    unplacedTabIds: [],
    modelCalls,
    deadlineHit: false,
    fallbackCode: null,
    fallbackUsed: false,
    fallbackReason: null,
    planApplied: false,
    planReviewOnly: false,
    latePlan: null,
    qualityFlags,
    windowId
  };
  let local = null;
  const localBase = async () => {
    if (!local) {
      let loaded = null;
      if (pool.length >= 2 && limit >= 1) {
        startTable();
        loaded = await tableWithin(tableLoad, tableWait);
        if (loaded.unavailable) qualityFlags.push('table_unavailable');
      }
      local = placeLocally(pool, tabsById, locked, { fingerprintById, memory, table: loaded?.table });
    }
    return { ...shared, groups: local.groups, localEmbedding: local.localEmbedding };
  };
  const planMeta = (extra = {}) => ({ provider, model: requestedModel, reasoningEffort: planEffort, usage: null, latencyMs: 0, calls: modelCalls.plan, ...extra });
  const failed = (reason, base) => {
    const fallback = classifyProviderFailure(reason);
    return {
      ...base,
      source: 'offline-fallback',
      meta: planMeta({
        reasoningEffort: modelCalls.plan > 0 ? planEffort : null,
        latencyMs: dispatchedAt !== null && failedAt !== null ? Math.max(1, Math.round(failedAt - dispatchedAt)) : 0
      }),
      fallbackCode: fallback.code,
      fallbackUsed: true,
      fallbackReason: fallback.detail
    };
  };

  if (outcome.state === 'skipped') {
    const base = await localBase();
    if (limit >= 1 || pool.length === 0) return base;
    // Locked groups fill every slot: the unlocked tabs get no group, so the
    // total stays within MAX_GROUPS, and the result says so.
    qualityFlags.push('no_free_slot');
    return {
      ...base,
      groups: local.groups.filter(group => isLockedGroup(group) || lockedGroups.some(lockedGroup => lockedGroup.name === group.name)),
      unplacedTabIds: pool.map(tab => tab.id)
    };
  }
  if (outcome.state === 'rejected') return failed(outcome.reason, await localBase());
  if (outcome.state === 'fulfilled') {
    const enforced = enforce(outcome.value?.json);
    trace.mark('plan_applied', { folders: enforced.folders, unassigned: enforced.unassigned.length, dropped: enforced.dropped });
    if (enforced.folders === 0 && enforced.reviewOnly) {
      // A valid answer, but one Review Later group for the whole window is a
      // worse cleanup than the local one: keep the local result, truthfully.
      qualityFlags.push('plan_review_only');
      return { ...await localBase(), meta: outcome.value?.meta || planMeta(), planReviewOnly: true };
    }
    if (enforced.folders === 0) return { ...failed(Object.assign(new Error('The provider returned no usable plan'), { code: 'unusable' }), await localBase()), meta: outcome.value?.meta || null };
    if (enforced.dropped > 0) qualityFlags.push('plan_over_limit');
    return {
      ...shared,
      groups: enforced.groups,
      source: 'cloud-plan',
      meta: outcome.value.meta,
      localEmbedding: null,
      planApplied: true
    };
  }

  // Late: the local result now; the plan, if it lands, is only ever offered.
  trace.mark('plan_deadline', { tabs: pool.length });
  qualityFlags.push('plan_timeout');
  const lateBase = await localBase();
  // From here on the late plan's own entry stops the request.
  signal?.throwIfAborted();
  let latePlan = null;
  if (Number.isInteger(windowId) && binding) {
    // `membership` is the strip the offer must find. A repeated click replaces
    // it, so tabs the person moved meanwhile do not cost the answer.
    const entry = { key: binding.key, cancelled: false, membership: null, abort: () => requestAbort.abort(new Error('Plan work cancelled')) };
    latePlans.set(windowId, entry);
    let setBaseline = () => {};
    const baseline = new Promise(resolve => { setBaseline = resolve; });
    let baselineSet = false;
    let setRecorded = () => {};
    const recorded = new Promise(resolve => { setRecorded = resolve; });
    // The first call counts, for both. Without a membership (the click failed
    // after the deadline) nothing can be offered: the entry goes at once, so
    // the next click on the window runs normally.
    latePlan = {
      setBaseline: membership => {
        if (baselineSet) return;
        baselineSet = true;
        entry.membership = membership || null;
        if (!membership) {
          entry.cancelled = true;
          if (latePlans.get(windowId) === entry) latePlans.delete(windowId);
        }
        setBaseline();
      },
      setRecorded: timestamp => setRecorded(timestamp)
    };
    const current = () => !entry.cancelled && latePlans.get(windowId) === entry;
    let ended = false;
    /** The request is over: free the window and complete the click's record, which may not be written yet. */
    const finish = changesFor => {
      ended = true;
      if (latePlans.get(windowId) === entry) latePlans.delete(windowId);
      recorded.then(timestamp => (timestamp === null ? null : completeLateRun(timestamp, changesFor)))
        .catch(err => console.warn('[Foldnex] Could not complete the record of a late plan:', err?.message));
    };
    // Anything but an announced offer tells the popup the plan is not coming,
    // and why where that is known, unless the work was cancelled (window
    // closed or a plan applied since). `meta` is the answer's, when one came.
    const drop = ({ error = null, meta = null, flags = [] } = {}) => {
      if (ended) return;
      const notify = current();
      const failure = notify && error ? classifyProviderFailure(error) : null;
      const status = Number(error?.status);
      finish(record => ({
        ...usageFields(meta || { latencyMs: dispatchedAt !== null && failedAt !== null ? Math.max(1, Math.round(failedAt - dispatchedAt)) : 0 }),
        source: 'plan-failed',
        fallbackCode: failure?.code ?? null,
        fallbackDetail: failure?.detail ?? null,
        qualityFlags: [...(record.qualityFlags || []), ...flags]
      }));
      if (notify) {
        onPlanFailed?.(windowId, {
          code: failure?.code ?? null,
          httpStatus: failure && Number.isInteger(status) && status >= 100 && status <= 599 ? status : null
        });
      }
    };
    request.then(async value => {
      const meta = value?.meta || null;
      const enforced = enforce(value?.json);
      if (enforced.folders === 0) {
        return drop(enforced.reviewOnly
          ? { meta, flags: ['plan_review_only'] }
          : { meta, error: Object.assign(new Error('The provider returned no usable plan'), { code: 'unusable' }) });
      }
      await baseline;
      if (!current()) return drop({ meta });
      const live = await readWindowTabs(windowId);
      const groupable = live ? getGroupableTabs(live) : null;
      if (!groupable || await readResetEpoch() !== origin || await tabSetSignature(groupable) !== binding.signature) return drop({ meta });
      if (!current()) return drop({ meta });
      const stored = await PlanOfferStore.put(windowId, {
        signature: binding.signature,
        scope: cacheScope,
        locked: binding.locked,
        membership: entry.membership,
        groups: enforced.groups
      }, { epoch: origin });
      if (!current()) {
        if (stored) await PlanOfferStore.remove(windowId);
        return drop({ meta });
      }
      if (stored && await getPlanOffer(windowId, { verify: true, settings, tabs: live })) {
        finish(() => usageFields(meta));
        onPlanOffer?.(windowId);
      } else {
        drop({ meta });
      }
    }, error => drop({ error })).catch(() => drop());
  }
  return {
    ...lateBase,
    source: 'plan-pending',
    deadlineHit: true,
    latePlan,
    meta: planMeta()
  };
}

/**
 * Execute grouping for the given window (or active window). Task mode runs
 * within one click budget (CLICK_BUDGET_MS by default), which starts once the
 * duplicates are closed: however many there are, the model gets its full time.
 * With `fresh`, this one run plans anew: it takes no exact result, stored plan
 * or upkeep, and does not keep tabs the person moved. A request already out
 * for this window is that new plan, so it is not sent twice.
 */
export async function executeTabGrouping(windowId, settings, { budgetMs = null, fresh = false, onPlanOffer = null, onPlanFailed = null, onPhase = null } = {}) {
  const effectiveSettings = settings || await loadGroupingSettings();
  const totalMs = Number.isFinite(budgetMs)
    ? budgetMs
    : usesPlanRequest(effectiveSettings) ? PLAN_CLICK_BUDGET_MS : CLICK_BUDGET_MS;
  const pending = { latePlan: null };
  try {
    return await groupWindow(windowId, effectiveSettings, totalMs, { fresh, onPlanOffer, onPlanFailed, onPhase, pending });
  } catch (err) {
    // Tabs already closed stay reported when a later step fails.
    if (pending.duplicatesClosed > 0 && err && typeof err === 'object') err.duplicateTabsClosed = pending.duplicatesClosed;
    throw err;
  } finally {
    pending.watch?.end();
    // Whatever threw after the deadline, the late plan is settled: no window stays pending.
    pending.latePlan?.setBaseline(null);
    pending.latePlan?.setRecorded(null);
  }
}

async function groupWindow(windowId, settings, budgetMs, { fresh = false, onPlanOffer = null, onPlanFailed = null, onPhase = null, pending = {} } = {}) {
  const opened = await openWindow(windowId, settings, budgetMs, { fresh, onPhase, pending });
  if (!opened) return { success: false, groupsCreated: 0, totalTabs: 0 };
  if (opened.tabs.length <= 1) return leaveStrip(opened);

  onPhase?.({ phase: 'planning' });
  const run = await readRunFacts(opened);
  const plan = run.groupingStrategy === 'site' ? await planBySite(run) : await planByTask(run, { onPlanOffer, onPlanFailed });
  run.signal.throwIfAborted();
  if (plan.waiting) return leaveStrip(run, plan.waiting);

  run.trace.mark('groups_ready', { groups: plan.groups.length, source: plan.source });
  // Reuse (an exact or stored result, or upkeep) is told apart from fresh planning.
  if (!run.kept) onPhase?.({ phase: 'placing', ...(REUSED_SOURCES.has(plan.source) ? { reuse: plan.source } : {}) });
  const placed = await placePlan(run, plan);
  run.trace.mark('groups_applied', { created: placed.created });
  return finishRun(run, plan, placed);
}

/**
 * The window a cleanup works on, after its duplicates are closed: `tabs` are the
 * groupable tabs that are left. The click budget starts here. null when the
 * window has no tabs.
 */
async function openWindow(windowId, settings, budgetMs, { fresh, onPhase, pending }) {
  const epoch = await readResetEpoch();
  const startedAt = performance.now();
  let targetWindowId = windowId;
  if (targetWindowId == null) {
    const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    targetWindowId = activeTab?.windowId;
  }

  const allTabs = await chrome.tabs.query(targetWindowId == null ? { currentWindow: true } : { windowId: targetWindowId });
  if (!allTabs || allTabs.length === 0) return null;

  const resolvedWindowId = allTabs[0].windowId;
  pending.watch = watchWindow(resolvedWindowId);
  const incognito = Boolean(allTabs[0].incognito);
  // Enforce single window & matching incognito boundary
  const boundedTabs = allTabs.filter(t => t.windowId === resolvedWindowId && Boolean(t.incognito) === incognito);
  // Incognito runs record nothing, not even development traces.
  const trace = incognito ? noopTrace : createTrace({ tabsInWindow: boundedTabs.length });
  trace.mark('start');
  onPhase?.({ phase: 'duplicates', incognito });
  // One editor, so one wait for a tab drag, for everything this click changes.
  const edit = createStripEditor();
  const { closed, refused, unknown = 0 } = await eliminateDuplicateTabs(boundedTabs, resolvedWindowId, edit);
  pending.duplicatesClosed = closed;
  const budget = createClickBudget(budgetMs);
  trace.mark('duplicates_closed', { closed });

  // Refresh after closing duplicates so AI, learning, and grouping see only
  // the canonical copies and current tab state.
  const tabsAfterDeduplication = await chrome.tabs.query({ windowId: resolvedWindowId });
  return {
    windowId: resolvedWindowId,
    incognito,
    tabs: getGroupableTabs(tabsAfterDeduplication.filter(t => Boolean(t.incognito) === incognito)),
    // A private window never sends anything: every engine runs as Offline smart
    // mode there, so no tab data leaves the browser.
    settings: incognito ? { ...settings, provider: 'offline' } : settings,
    fresh,
    epoch,
    startedAt,
    budget,
    trace,
    edit,
    remember: createRemember(),
    onPhase,
    pending,
    signal: pending.watch.signal,
    duplicateTabsClosed: closed,
    duplicateTabsRefused: refused,
    duplicateTabsUnknown: unknown
  };
}

/**
 * The result of a cleanup that changes no group. One that closed duplicates is
 * a run the person may ask about later, so it is recorded.
 */
async function leaveStrip(run, details = {}) {
  const { duplicateTabsClosed, duplicateTabsRefused, remember } = run;
  if (duplicateTabsClosed > 0 && !run.incognito) {
    await remember(async () => recordRun(runRecord(run.settings, {
      source: 'duplicates-only',
      outcome: 'complete',
      duplicateTabsClosed,
      latencyMs: Math.round(performance.now() - run.startedAt)
    })));
  }
  return {
    ...(remember.failed && { notRemembered: true }),
    success: true,
    groupsCreated: 0,
    totalTabs: run.tabs.length,
    duplicateTabsClosed,
    duplicateTabsRefused,
    ...(run.duplicateTabsUnknown > 0 && { duplicateTabsUnknown: run.duplicateTabsUnknown }),
    outcome: duplicateTabsClosed > 0 ? 'complete' : 'unchanged',
    ...details
  };
}

/** The opened window with its engine and strategy (getRunScope), its rule and Socials groups, and the groups the person rearranged (`kept`). */
async function readRunFacts(opened) {
  const { windowId, incognito, tabs, settings, epoch } = opened;
  if (!incognito) await LearningCache.ensureSchema();
  const scope = getRunScope(settings);
  const planEngine = usesPlanRequest(settings);
  const ceiling = groupCeiling(tabs.length);
  opened.trace.mark('settings_ready', { groupable: tabs.length, provider: scope.provider, strategy: scope.groupingStrategy, ceiling });

  // Explicit rules, then Socials, stay exactly as they are.
  const { locked } = await buildLockedGroups(tabs, { incognito });
  const stripKey = incognito ? null : await stripKeyOf(tabs, locked, scope.cacheScope);
  return {
    ...opened,
    ...scope,
    planEngine,
    planEffort: planEngine ? planReasoningEffort(scope.provider, scope.requestedModel) : null,
    ceiling,
    locked,
    stripKey,
    // Tabs the person moved between the groups of the last cleanup stay there.
    kept: stripKey && !opened.fresh ? await groupsKeptByHand(windowId, stripKey, tabs, epoch) : null
  };
}

/** What is stored of a window for the plan engines, or nothing of it for any other run. */
const NOTHING_STORED = Object.freeze({ binding: null, fingerprints: null, pages: new Map(), plan: null, applied: null, base: null });

/**
 * A choice of groups, with the values of one that asked no model. Every way to
 * choose returns these fields: `source` names the way, `upkeep` is set when the
 * last plan is extended, `reusable` says whether the unchanged window may reuse
 * the groups, `base` is the plan that later upkeep counts against, and `exact`
 * is where the result is cached (null: not at all).
 */
const PLAIN_CHOICE = Object.freeze({
  groups: [],
  source: 'unknown',
  meta: null,
  modelCalls: {},
  deadlineHit: false,
  fallbackCode: null,
  fallbackUsed: false,
  fallbackReason: null,
  planApplied: false,
  planReviewOnly: false,
  latePlan: null,
  localEmbedding: null,
  unplacedTabIds: [],
  qualityAssessed: false,
  qualityFlags: [],
  qualityCodes: [],
  qualityValues: {},
  upkeep: null,
  stored: NOTHING_STORED,
  reusable: false,
  base: null,
  exact: null,
  exactScope: null
});

/** By site category: fixed groups by address, with the person's names and rules. */
async function planBySite({ tabs, incognito, kept }) {
  if (kept) return { ...PLAIN_CHOICE, groups: kept, source: 'kept-changes' };
  let groups = clusterTabsBySite(tabs);
  // From the same read as the groups, because a rule can go while a cleanup runs.
  let ruled = new Set();
  if (!incognito) {
    groups = await LearningCache.applyGroupPreferences(groups, tabs);
    const { matchedGroups, matchedTabIds } = await LearningCache.classifyExplicit(tabs);
    groups = mergeExplicitGroups(groups, matchedGroups);
    ruled = matchedTabIds;
  }
  const isOwned = tab => ruled.has(tab.id) || isSocialSite(tab.url);
  return { ...PLAIN_CHOICE, groups: joinSplitViews(groups, tabs, isOwned), source: 'site-category' };
}

/**
 * By task: the groups as the person rearranged them, else an earlier result that
 * still fits, else the last model plan with its few new tabs, else a new plan.
 * Returns only `waiting`, the details of the result, while a late grouping for
 * this unchanged window is waiting or still being made.
 */
async function planByTask(run, { onPlanOffer, onPlanFailed }) {
  const { windowId, incognito, tabs, fresh, locked, kept, planEngine, cacheScope, trace } = run;
  const stored = planEngine && !incognito ? await readStoredPlan(run) : NOTHING_STORED;
  const { binding } = stored;
  const waiting = details => ({
    waiting: {
      strategy: run.groupingStrategy,
      provider: run.provider,
      planEngine: true,
      fallbackUsed: false,
      fallbackReason: null,
      fallbackCode: null,
      groups: [],
      qualityFlags: [],
      qualityCodes: [],
      deadlineHit: false,
      windowId,
      incognito: false,
      ...details
    }
  });

  // A late plan waiting for this unchanged window: leave the strip as it
  // is and send nothing; the popup offers the plan. This comes before any
  // stored result, because a result older than the request can still exist.
  const offer = binding ? await PlanOfferStore.get(windowId) : null;
  const offerNow = offer ? await offerState(offer, tabs, run.settings) : null;
  if (offerNow === 'fits' && !fresh) {
    trace.mark('plan_offer_pending');
    return waiting({ source: 'plan-offer-pending', planOffer: true });
  }
  // The request for this tab set already missed its click's deadline: it
  // is not sent again, and its answer will only be offered.
  const late = binding ? latePlans.get(windowId) : null;
  if (late && late.key === binding.key) {
    late.membership = readMembership(tabs);
    trace.mark('plan_still_pending');
    return waiting({ source: 'plan-pending', planPending: true });
  }

  const exactScope = incognito ? null : await exactResultScope(cacheScope, locked, tabs);
  const { found, context } = exactScope && !kept && !fresh
    ? await reuseResult(tabs, exactScope, stored) : { found: null, context: null };
  let choice = kept ? { ...PLAIN_CHOICE, groups: kept, source: 'kept-changes' } : found;
  let upkeep = null;
  if (!choice && binding) {
    // An offer or a request for the window as it was before.
    if (offerNow === 'changed') await PlanOfferStore.remove(windowId);
    if (late) cancelPlanWork(windowId);
    if (stored.base && !fresh) upkeep = await extendPlan(run, stored);
    if (upkeep?.groups.length > 0) choice = { ...PLAIN_CHOICE, groups: upkeep.groups, source: 'plan-upkeep', unplacedTabIds: upkeep.unplaced };
    // A stored plan that holds none of these tabs is replaced, not extended.
    else upkeep = null;
  }
  choice ||= await planAnew(run, binding, { onPlanOffer, onPlanFailed });

  // Groups kept as the person left them already show their names. The group
  // maximum is applied where a plan is made (enforcePlan, the local engine,
  // upkeep); the quality check below reports a result that still exceeds it.
  // A stored plan holds the strip as the last click left it, so groups the
  // user made or named there are not merged when it is replayed.
  const groups = kept
    ? joinSplitViews(choice.groups, tabs)
    : await settleGroups(choice.groups, tabs, { incognito, keepUserGroups: choice.source === 'stored-plan' });
  // A tab with no slot of its own can have a place beside its other half.
  const placedIds = new Set(groups.flatMap(group => group.tabIds));
  // A kept or stored plan holds only its groups, so who has no slot is worked out again.
  const unplacedTabIds = kept || choice.source === 'stored-plan'
    ? waitingForSlot(tabs, groups, stored) : choice.unplacedTabIds.filter(id => !placedIds.has(id));

  // Fixed codes only: the descriptions name groups, so they are never kept.
  const quality = assessGroupingQuality(groups, tabs);
  const qualityFlags = [...new Set([...choice.qualityFlags, ...quality.codes])];

  // A plan engine caches only an applied plan, never its local stand-in, and a
  // result made without the word table is not kept: the next click may read it.
  // Groups the person rearranged replace the result they started from.
  const cacheable = !incognito
    && choice.source !== 'exact-cache'
    && (!planEngine || choice.planApplied || kept)
    && !choice.fallbackUsed
    && !choice.fallbackCode
    && !choice.deadlineHit
    && !qualityFlags.includes('table_unavailable');
  return {
    ...choice,
    groups,
    upkeep,
    stored,
    unplacedTabIds,
    qualityAssessed: true,
    qualityFlags,
    qualityCodes: quality.codes,
    qualityValues: quality.values,
    // Only an applied model plan, or its upkeep, may be reused for its
    // unchanged window. Upkeep keeps counting against the last model plan.
    reusable: Boolean(binding && (choice.planApplied || kept || REUSED_SOURCES.has(choice.source))),
    base: baseAfter(run, stored, choice, groups),
    exact: cacheable ? { tabs, scope: exactScope, context } : null,
    exactScope
  };
}

/** What is stored of this window for a plan engine: its last plan, and the identity (planBinding) that says whether it still fits. */
async function readStoredPlan({ windowId, tabs, locked, cacheScope }) {
  const binding = await planBinding(tabs, locked, cacheScope);
  const fingerprints = await fingerprintsOf(tabs);
  const pages = await pagesOf(tabs);
  const plan = await WindowPlanStore.get(windowId);
  return {
    binding,
    fingerprints,
    pages,
    plan,
    applied: plan?.applied || null,
    // The last model plan for this engine scope, whatever has been applied since.
    base: plan?.base?.scope === binding.scope ? plan.base : null
  };
}

/**
 * The whole result of an unchanged window, as `found`, or null: the exact
 * result, else the plan applied to this window (a model plan or its upkeep),
 * when the exact cache has aged out or a rename cleared it. Other local results
 * carry no binding and are never reused here. `context` is the cache's own key,
 * for a result that is stored later.
 */
async function reuseResult(tabs, exactScope, { binding, applied }) {
  const { groups, context } = await ExactResultCache.get(tabs, exactScope);
  let found = null;
  if (groups?.length) {
    found = { ...PLAIN_CHOICE, groups: await overlayRememberedNames(groups, context), source: 'exact-cache' };
  } else if (binding && applied && applied.tabSet === binding.tabSet && applied.scope === binding.scope && applied.locked === binding.owners
    && applied.groups.length > 0) {
    const copies = applied.groups.map(group => ({ ...group, tabIds: [...group.tabIds] }));
    found = { ...PLAIN_CHOICE, groups: await overlayRememberedNames(copies, context), source: 'stored-plan' };
  }
  return { found, context };
}

/**
 * Upkeep: few new tabs since the last model plan for this engine scope are
 * attached locally, and no request is sent. planUpkeep's result with what
 * placeUpkeepOnStrip needs, or null when a new plan is due.
 */
async function extendPlan({ tabs, locked, trace }, { binding, fingerprints, applied, base }) {
  const memory = await PlanMemory.read();
  const appliedIds = new Set((applied?.groups || []).flatMap(group => group.tabIds || []));
  // Rules can change after a plan: only tabs whose owner changed since move.
  const previousOwners = readOwners(applied?.locked);
  const ownedBefore = new Set(previousOwners.flatMap(entry => entry[2]));
  const known = new Set([...appliedIds, ...ownedBefore, ...base.tabs.map(([id]) => id)]);
  const { moves, updates } = ownerChanges(previousOwners, readOwners(binding.owners), known, new Set(tabs.map(tab => tab.id)));
  const placedIds = new Set([...appliedIds].filter(id => !moves.has(id)));
  const upkeep = planUpkeep(base, tabs, locked, { fingerprints, memory, appliedIds: placedIds });
  if (!upkeep) return null;
  trace.mark('plan_upkeep', { fresh: upkeep.fresh, attached: upkeep.attached, review: upkeep.review });
  // The tabs this click places: new tabs, rule or Socials tabs the
  // last applied result did not place, and tabs a rule now claims.
  const lockedNew = locked.flatMap(group => group.tabIds || [])
    .filter(id => moves.get(id) === null || (!appliedIds.has(id) && !ownedBefore.has(id)));
  // A new tab the last result already placed is not placed again (the
  // user may have dragged it out); while it is in a group it still counts
  // as new against the base.
  // One that moved to another page since is found by placeUpkeepOnStrip.
  const newIds = [...new Set([...upkeep.freshIds.filter(id => !appliedIds.has(id)), ...lockedNew])];
  return { ...upkeep, moves, updates, previousOwners, newIds };
}

/** A new plan: the engine's one request, or the local engine alone. */
async function planAnew(run, binding, { onPlanOffer, onPlanFailed }) {
  const { tabs, locked, settings, planEngine, cacheScope, pending, onPhase } = run;
  const options = {
    budget: run.budget,
    trace: run.trace,
    windowId: run.windowId,
    incognito: run.incognito,
    provider: run.provider,
    epoch: run.epoch,
    signal: run.signal
  };
  const outcome = planEngine
    ? await groupByPlan(tabs, locked, settings, { ...options, cacheScope, binding, onPlanOffer, onPlanFailed, onPhase })
    : await groupOffline(tabs, locked, options);
  pending.latePlan = outcome.latePlan || null;
  if (outcome.fallbackUsed) console.warn(`[Foldnex] AI provider failed (${outcome.fallbackCode}); placed tabs locally.`);
  return { ...PLAIN_CHOICE, ...outcome };
}

/**
 * The tabs of an unchanged window that are in none of these groups because they
 * have not found a slot yet. One that the last model plan knows was taken out
 * of its group by the person.
 */
function waitingForSlot(tabs, groups, { base, fingerprints }) {
  const placed = new Set(groups.flatMap(group => group.tabIds));
  const knownPages = new Map(base?.tabs);
  return tabs
    .filter(tab => !placed.has(tab.id) && !(knownPages.has(tab.id) && knownPages.get(tab.id) === fingerprints.get(tab.id).slice(0, DIGEST_CHARS)))
    .map(tab => tab.id);
}

/**
 * The model plan that later upkeep counts against. The last one for this engine
 * scope survives a failed, late or review-only click; a click on another scope
 * or engine ends it. New tabs then join the groups as the person has them.
 */
function baseAfter({ tabs, locked, kept }, { binding, fingerprints, base }, choice, groups) {
  if (!binding || !(choice.planApplied || choice.source === 'exact-cache' || (kept && base))) return base;
  // In a kept strip, later clicks go on trying to place these.
  const waiting = kept ? waitingForSlot(tabs, groups, { base, fingerprints }) : [];
  return { scope: binding.scope, ...planBase(groups, fingerprints, locked, waiting) };
}

/**
 * Put the chosen groups on the strip and say what Chrome confirmed. Groups kept
 * as the person left them are on it already. Upkeep works on the strip as it is
 * unless the strip has no group at all, or no applied plan is stored: then the
 * strip does not hold the whole plan (Chrome refused part of it, or a local
 * result replaced it), and all of it is placed. `groups` are the groups to
 * store, `shown` those on the strip, `refused` the tabs upkeep could not add
 * and `waiting` those it left with an earlier owner.
 */
async function placePlan(run, plan) {
  const { windowId, incognito, edit, kept } = run;
  const { upkeep, stored, latePlan } = plan;
  const collapse = Boolean(run.settings.collapseGroupsOnCreation);
  if (!kept && run.stripKey) await forgetStrip(windowId);

  const onStrip = upkeep && stored.applied ? await placeUpkeepOnStrip(plan.groups, upkeep.newIds, windowId, {
    reviewGroupId: stored.plan?.reviewGroupId,
    placements: stored.plan?.placements,
    pages: stored.pages,
    moves: upkeep.moves,
    updates: upkeep.updates,
    collapse,
    edit
  }) : null;
  const placed = {
    onStrip: Boolean(onStrip),
    created: 0,
    attempted: 0,
    failed: 0,
    skipped: 0,
    titleFailed: 0,
    titlesKept: 0,
    ungroupFailed: 0,
    leftOut: 0,
    refused: 0,
    attached: upkeep?.attached ?? 0,
    review: upkeep?.review ?? 0,
    waiting: upkeep?.unplaced ?? [],
    unplacedTabIds: plan.unplacedTabIds
  };
  if (onStrip) {
    // A tab with no slot in its rule's group can still be in the group it was in.
    const groupedIds = new Set(onStrip.groups.flatMap(group => group.tabIds));
    Object.assign(placed, {
      groups: onStrip.groups,
      shown: onStrip.groups,
      created: onStrip.created,
      attempted: onStrip.attempted,
      failed: onStrip.failed,
      titleFailed: onStrip.titleFailed,
      titlesKept: onStrip.titlesKept,
      confirmedTabs: onStrip.confirmedTabs,
      attached: onStrip.attached,
      review: onStrip.review,
      refused: onStrip.refused.length,
      waiting: [...upkeep.unplaced, ...onStrip.unplaced, ...onStrip.stale],
      unplacedTabIds: [...new Set([...plan.unplacedTabIds, ...onStrip.unplaced])].filter(id => !groupedIds.has(id)),
      reviewGroupId: onStrip.reviewGroupId,
      placements: onStrip.placements
    });
  } else if (kept) {
    // A tab the person moved is no longer where Foldnex put it.
    const groupOf = new Map(readMembership(run.tabs));
    Object.assign(placed, {
      groups: plan.groups,
      shown: plan.groups,
      confirmedTabs: plan.groups.reduce((sum, group) => sum + group.tabIds.length, 0),
      reviewGroupId: stored.plan?.reviewGroupId,
      placements: (stored.plan?.placements || []).filter(([id, groupId]) => groupOf.get(id) === groupId)
    });
  } else {
    const { placedGroups, tabGroups, outcome, ...counts } = await placeGroups(plan.groups, windowId, { incognito, collapse, edit });
    Object.assign(placed, counts, {
      // An incomplete placement shows the groups that exist, not the plan.
      groups: counts.failed > 0 || counts.titleFailed > 0 ? placedGroups : plan.groups,
      shown: placedGroups,
      // A replayed plan can hold tabs the user grouped: only those Foldnex
      // had placed stay its placements, for the page each was placed for.
      placements: withPages(tabGroups, plan.source === 'stored-plan'
        ? new Map((stored.plan?.placements || []).map(([id, , ...page]) => [id, page]))
        : stored.pages)
    });
  }

  // Tabs reported as ungrouped (no free slot) leave any group they were in.
  // Upkeep never takes a tab out of a group, nor does a kept or stored plan: the
  // person or Auto-group can have found a place for the tab since.
  if (placed.unplacedTabIds.length > 0 && (kept || plan.source === 'stored-plan')) {
    const now = await chrome.tabs.query({ windowId }).catch(() => run.tabs);
    const loose = new Set(now.filter(tab => !inTabGroup(tab)).map(tab => tab.id));
    placed.unplacedTabIds = placed.unplacedTabIds.filter(id => loose.has(id));
  } else if (placed.unplacedTabIds.length > 0 && !upkeep) placed.ungroupFailed = await ungroupTabs(placed.unplacedTabIds, windowId, edit);
  // A late plan's offer is checked against the membership the local result left.
  if (latePlan) {
    const now = await chrome.tabs.query({ windowId });
    latePlan.setBaseline(readMembership(getGroupableTabs(now.filter(tab => !tab.incognito))));
  }
  return placed;
}

/** Whether Chrome refused any part of a placement. Such a result is never stored or cached as the applied plan. */
function isIncomplete({ refused, failed, titleFailed, ungroupFailed }) {
  return refused > 0 || failed > 0 || titleFailed > 0 || ungroupFailed > 0;
}

function placementOutcome(run, plan, placed) {
  const incomplete = isIncomplete(placed);
  // Upkeep keeps the other groups: it failed only when no new tab found a place.
  if (placed.onStrip && incomplete) {
    return placed.refused > 0 && placed.created + placed.attached + placed.review === 0 ? 'failed' : 'partial';
  }
  if (placed.attempted === 0 && !incomplete) {
    return placed.created > 0 || plan.upkeep || (run.kept && run.duplicateTabsClosed > 0) ? 'complete' : 'unchanged';
  }
  return changeOutcome({
    attempted: placed.attempted,
    confirmed: placed.created,
    failed: placed.failed + placed.ungroupFailed,
    issues: placed.titleFailed
  });
}

/** The window's plan as WindowPlanStore keeps it, for the strip as this cleanup left it. */
function planToStore({ locked }, { reusable, upkeep, stored, base }, placed) {
  const { binding, fingerprints } = stored;
  const { groups, reviewGroupId, placements } = placed;
  const applied = reusable ? { tabSet: binding.tabSet, scope: binding.scope, locked: binding.owners, groups } : null;
  if (applied && upkeep) {
    // A tab that could not join its owner's group keeps its earlier owner on
    // record, so the next click tries again.
    const waiting = new Set(placed.waiting);
    applied.locked = ownersKey([
      ...readOwners(binding.owners).map(([name, color, ids]) => [name, color, ids.filter(id => !waiting.has(id))]),
      ...upkeep.previousOwners.map(([name, color, ids]) => [name, color, ids.filter(id => waiting.has(id))])
    ]);
  }
  if (!placed.onStrip) return { groups, applied: isIncomplete(placed) ? null : applied, base, reviewGroupId, placements };

  // After a refusal the strip still holds the applied plan, with the groups as
  // the person has them, so it stays the plan that upkeep works on. With no tab
  // set of its own it is not replayed for this window, and the next click tries
  // the refused tabs again.
  if (applied && placed.refused > 0) applied.tabSet = '';
  // A tab the last result had in a group and that has none now was taken
  // out by the person: known from here on, or a later click, which no
  // longer finds it in that result, would take it for a new tab.
  const lockedIds = new Set(locked.flatMap(group => group.tabIds || []));
  const groupedIds = new Set(groups.flatMap(group => group.tabIds));
  const takenOut = stored.applied.groups.flatMap(group => group.tabIds || [])
    .filter(id => fingerprints.has(id) && !groupedIds.has(id) && !lockedIds.has(id));
  const tabs = [...new Map([...stored.base.tabs, ...takenOut.map(id => [id, fingerprints.get(id).slice(0, DIGEST_CHARS)])])];
  return { groups, applied, base: { ...stored.base, tabs }, reviewGroupId, placements };
}

/** After the strip is regrouped: store what the next cleanup may use, write the run record and return the result. */
async function finishRun(run, plan, placed) {
  const { windowId, incognito, epoch, remember, groupingStrategy, planEngine, planEffort, provider, settings, kept, stripKey } = run;
  const { meta, upkeep, latePlan, modelCalls } = plan;
  const bySite = groupingStrategy === 'site';
  const incomplete = isIncomplete(placed);
  const outcome = placementOutcome(run, plan, placed);

  if (!incognito) {
    const planRecord = bySite ? null : planToStore(run, plan, placed);
    let exact = null;
    if (plan.exact && !incomplete) exact = { ...plan.exact, groups: placed.groups };
    // The next click finishes the new groups instead of bringing back the
    // earlier result, so an empty one takes its place.
    else if (run.fresh && incomplete && plan.exactScope) exact = { tabs: run.tabs, scope: plan.exactScope, groups: [] };
    // Only a finished result of the selected engine is compared with the strip
    // next time. After a refusal the difference would not be the person's, a
    // local stand-in gives way to the model's plan, and a tab that waits for a
    // place in its rule's group is tried again.
    const ownerWaits = Boolean(upkeep && planRecord?.applied) && planRecord.applied.locked !== plan.stored.binding.owners;
    const finished = !incomplete && !plan.fallbackUsed && !plan.deadlineHit && !plan.planReviewOnly && !ownerWaits;
    await storeResult(windowId, {
      plan: planRecord,
      exact,
      strip: finished ? { key: stripKey, byHand: Boolean(kept) } : null
    }, { epoch, remember });
    if (plan.planApplied && !incomplete) {
      // This window took a plan: an offer or request from an earlier late click is stale.
      cancelPlanWork(windowId);
      await remember(() => PlanOfferStore.remove(windowId));
    }
    // The strip now shows By site category's groups, so no model plan is on it to keep.
    if (bySite && placed.created > 0) await remember(() => WindowPlanStore.remove(windowId));

    // A plan request reports the effort it sent, which ignores the saved one.
    const modelWork = Object.values(modelCalls).some(count => count > 0);
    await remember(async () => {
      const record = runRecord(settings, {
        meta,
        source: plan.source,
        outcome,
        reasoningEffort: planEngine && modelWork && sendsTabData(settings) ? meta?.reasoningEffort ?? planEffort : null,
        groupsCreated: placed.created,
        groupsAttempted: placed.attempted,
        tabsGrouped: placed.confirmedTabs,
        // Tabs with no group: those no slot was left for, and those Chrome refused.
        tabsUnplaced: placed.unplacedTabIds.length + placed.leftOut,
        duplicateTabsClosed: run.duplicateTabsClosed,
        latencyMs: Math.round(performance.now() - run.startedAt),
        modelCalls,
        qualityAssessed: plan.qualityAssessed,
        qualityFlags: plan.qualityFlags,
        qualityValues: plan.qualityValues,
        // By site category has no compactness target, so none is recorded for it.
        groupCeiling: bySite ? null : run.ceiling,
        groupLimit: bySite ? null : MAX_GROUPS,
        fallbackCode: plan.fallbackCode,
        fallbackDetail: plan.fallbackReason
      });
      await recordRun(record);
      latePlan?.setRecorded(record.timestamp);
    });
  }

  return {
    success: true,
    outcome,
    groupsAttempted: placed.attempted,
    groupsFailed: placed.failed,
    groupsSkipped: placed.skipped,
    titlesFailed: placed.titleFailed,
    titlesKept: placed.titlesKept,
    tabsConfirmed: placed.confirmedTabs,
    upkeepFailed: placed.refused,
    ungroupFailed: placed.ungroupFailed,
    ...(remember.failed && { notRemembered: true }),
    fallbackUsed: plan.fallbackUsed,
    fallbackReason: plan.fallbackReason,
    fallbackCode: plan.fallbackCode,
    groupsCreated: placed.created,
    totalTabs: run.tabs.length,
    duplicateTabsClosed: run.duplicateTabsClosed,
    duplicateTabsRefused: run.duplicateTabsRefused,
    ...(run.duplicateTabsUnknown > 0 && { duplicateTabsUnknown: run.duplicateTabsUnknown }),
    strategy: groupingStrategy,
    provider,
    source: plan.source,
    model: bySite ? null : meta?.model || run.requestedModel,
    reasoningEffort: plan.source === 'cloud-plan' ? meta?.reasoningEffort ?? planEffort : null,
    reasoningTokens: Number.isFinite(meta?.usage?.reasoningTokens) ? meta.usage.reasoningTokens : null,
    qualityFlags: plan.qualityFlags,
    qualityCodes: plan.qualityCodes,
    groups: placed.shown,
    plannedGroups: incomplete ? (placed.onStrip ? placed.groups : plan.groups) : undefined,
    groupCeiling: bySite ? null : run.ceiling,
    deadlineHit: plan.deadlineHit,
    planPending: plan.source === 'plan-pending',
    planReviewOnly: plan.planReviewOnly,
    unplacedTabIds: placed.unplacedTabIds,
    unplacedTabs: placed.unplacedTabIds.length + placed.leftOut,
    planEngine,
    localEmbedding: plan.localEmbedding,
    upkeepAttached: placed.attached,
    upkeepReview: placed.review,
    windowId,
    incognito
  };
}

/**
 * Ungroup all tabs in the window with resilient atomic fallback
 */
export async function ungroupAllTabs(windowId) {
  // Without a window, Chrome would list the tabs of every window.
  if (!Number.isInteger(windowId)) throw new Error('No target window');
  try {
    const tabs = await chrome.tabs.query({ windowId });
    // Ungroup ends the window's late plan: no request is sent after it, one in
    // flight offers nothing, and a waiting offer goes. Private windows have none.
    if (!tabs.some(tab => tab.incognito)) {
      cancelPlanWork(windowId);
      await forgetStrip(windowId);
      await PlanOfferStore.remove(windowId);
    }
    const groupedTabIds = tabs
      .filter(t => Number.isInteger(t.groupId) && t.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE)
      .map(t => t.id);

    if (groupedTabIds.length === 0) {
      return { ungroupedCount: 0, attempted: 0, skipped: 0, failed: 0, remainingGroups: 0, outcome: 'unchanged' };
    }
    const groupCount = new Set(tabs.filter(t => groupedTabIds.includes(t.id)).map(t => t.groupId)).size;
    const done = (ungrouped, skipped, failed, remainingGroups) => ({
      ungroupedCount: ungrouped,
      attempted: groupedTabIds.length,
      skipped,
      failed,
      remainingGroups,
      outcome: changeOutcome({ attempted: groupedTabIds.length - skipped, confirmed: ungrouped, failed })
    });

    const edit = createStripEditor();
    let pending = groupedTabIds;

    // Try batch ungrouping first
    try {
      await edit(async () => {
        // Read every time: a tab can have left this window or its group since, and is then not touched.
        const stillGrouped = new Set((await chrome.tabs.query({ windowId })).filter(inTabGroup).map(t => t.id));
        pending = groupedTabIds.filter(id => stillGrouped.has(id));
        if (pending.length > 0) await chrome.tabs.ungroup(pending);
      });
      return done(pending.length, groupedTabIds.length - pending.length, 0, 0);
    } catch (batchErr) {
      console.warn('[Foldnex] Batch ungroup failed. Retrying per-tab:', batchErr);
      let skipped = 0;
      for (const tabId of pending) {
        try {
          await edit(async () => {
            const tab = await chrome.tabs.get(tabId);
            if (tab.windowId === windowId && inTabGroup(tab)) await chrome.tabs.ungroup(tabId);
          });
        } catch { /* Counted from the live strip below */ }
      }
      // The strip says what happened: a closed or pinned tab is skipped, a
      // tab still grouped was refused.
      let live = null;
      try { live = await chrome.tabs.query({ windowId }); } catch { /* unknown */ }
      if (!live) return done(0, 0, groupedTabIds.length, groupCount);
      const byId = new Map(live.map(t => [t.id, t]));
      let failed = 0;
      const remaining = new Set();
      for (const tabId of groupedTabIds) {
        const tab = byId.get(tabId);
        if (!tab || tab.pinned) { skipped++; continue; }
        if (Number.isInteger(tab.groupId) && tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE) {
          failed++;
          remaining.add(tab.groupId);
        }
      }
      return done(groupedTabIds.length - skipped - failed, skipped, failed, remaining.size);
    }
  } catch (err) {
    console.error('[Foldnex] Critical error in ungroupAllTabs:', err);
    throw err;
  }
}
