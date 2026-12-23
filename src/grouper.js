/**
 * Foldnex - Group Orchestrator
 * Connects tab querying, the caches, the plan request, the local engine
 * and the native Chrome tabGroups API.
 */

import {
  ExactResultCache,
  LearningCache,
  PlanMemory,
  PlanOfferStore,
  WindowPlanStore,
  fingerprintTab,
  hashToken,
  pageDigests,
  readResetEpoch,
  tabSetSignature
} from './cache-engine.js';
import {
  assessGroupingQuality,
  CHROME_GROUP_COLORS,
  getEffectiveReasoningEffort,
  groupCeiling,
  isCloudProvider,
  isLoopbackUrl,
  labelCacheScope,
  MAX_GROUPS,
  planReasoningEffort,
  planWindowWithCloud,
  PROVIDER_CATALOG,
  providerSettingKey,
  resolveProvider
} from './ai-engine.js';
import {
  categoryFromSite,
  enforceGroupCeiling,
  enforcePlan,
  ensureUniqueNames,
  planSignature,
  REVIEW_GROUP_NAME,
  transferNames
} from './planner.js';
import { attachTabs, planLocally } from './local-engine.js';
import { embedWindow, loadTable, urlWords } from './embedder.js';
import { clusterTabsBySite, isSocialSite } from './site-clusterer.js';
import { markProgrammaticGroupUpdate } from './group-state.js';
import { createTrace, noopTrace } from './debug-trace.js';
import { loadSettings } from './settings.js';
import { QUALITY_CODES, normaliseQuality } from './run-quality.js';

const RUN_KEY = 'foldnex_last_run';
// Earlier versions kept their last twenty runs here, which nothing showed.
const OLD_RUN_HISTORY_KEY = 'foldnex_run_history_v1';
const RUN_CLEARED_KEY = 'foldnex_run_history_cleared_at';
// Cloud engines and Ollama now plan the window in one request; results
// cached under the label pipeline are not reused.
const PROMPT_VERSION = 'plan-v1-window';
const SAFE_INTERNAL_DUPLICATE_PAGES = new Set([
  'extensions', 'downloads', 'history', 'bookmarks'
]);

// One deadline governs a click. Model work stops APPLY_RESERVE_MS before it
// so the strip is always regrouped on time; late answers only fill caches.
export const CLICK_BUDGET_MS = 4500;
// A cloud or Ollama click waits this long in total for its one plan request.
export const PLAN_CLICK_BUDGET_MS = 6000;
// A click attaches new tabs to the last model plan, with no request, while
// they are at most this share of the window's unlocked tabs.
export const UPKEEP_SHARE = 0.1;
const DIGEST_CHARS = 16;
export const APPLY_RESERVE_MS = 600;
// While a plan request is out, the word table is read only this long before the
// click stops waiting: an answer in time needs no table.
const TABLE_LEAD_MS = 1000;
// A change refused while the user drags a tab is tried again this often, up to
// this many times per operation: about two seconds in total.
const STRIP_RETRY_MS = 80;
const STRIP_RETRY_LIMIT = 25;
// Owner decision pending: By site category keeps its 15-30 group contract.
export const APPLY_CEILING_TO_SITE_MODE = false;

// The strip as the last finished cleanup of each window left it, in session
// storage, newest first: this many windows are remembered.
const STRIPS_KEY = 'foldnex_strips_v1';
const STRIPS_LIMIT = 20;

// A close that has not finished after this long may be waiting for the page's
// "Leave site?" dialog: the tab is read again instead of holding the cleanup.
const CLOSE_SETTLE_MS = 2000;

/**
 * Return a conservative page identity. The whole fragment is part of it: many
 * applications name a view with a bare word (#inbox, #drafts), which nothing
 * tells apart from a document anchor. Only an empty fragment is dropped.
 * A short allowlist of stateless Chrome pages may also be deduplicated exactly.
 */
export function getDuplicateTabKey(tab) {
  const rawUrl = tab?.url || tab?.pendingUrl;
  if (!rawUrl || typeof rawUrl !== 'string') return null;

  try {
    const url = new URL(rawUrl);
    if (url.protocol === 'chrome:' && SAFE_INTERNAL_DUPLICATE_PAGES.has(url.hostname)) {
      return url.href;
    }
    if (!['http:', 'https:'].includes(url.protocol)) return null;

    if (!url.hash) url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

/** The title as duplicates compare it: spaces collapsed, a leading unread count such as (3) ignored. */
function duplicateTitle(tab) {
  return String(tab?.title || '')
    .replace(/[\u0000-\u001F\u007F-\u009F\s]+/g, ' ')
    .trim()
    .replace(/^\([\d.,]+\+?\)\s*/, '');
}

/** Whether a tab is one half of a split view. Chrome reports splitViewId from version 140. */
export function inSplitView(tab) {
  return Number.isInteger(tab?.splitViewId) && tab.splitViewId !== (chrome.tabs?.SPLIT_VIEW_ID_NONE ?? -1);
}

/** The other half of a tab's split view among these tabs, or null. */
function otherHalf(tab, tabs) {
  if (!inSplitView(tab)) return null;
  return tabs.find(item => item.id !== tab.id && item.windowId === tab.windowId && item.splitViewId === tab.splitViewId) || null;
}

/**
 * Chrome keeps both halves of a split view in one tab group, so a plan that
 * parts them would end the split view. Both go where a rule or Socials puts
 * one of them, else to the group of the active half, else of the left one.
 */
function joinSplitViews(groups, tabs) {
  const halves = new Map();
  for (const tab of tabs) {
    if (inSplitView(tab)) halves.set(tab.splitViewId, [...(halves.get(tab.splitViewId) || []), tab]);
  }
  let joined = groups;
  for (const pair of halves.values()) {
    pair.sort((a, b) => Number(Boolean(b.active)) - Number(Boolean(a.active)) || (a.index ?? 0) - (b.index ?? 0));
    const ids = pair.map(tab => tab.id);
    const homes = ids.map(id => joined.findIndex(group => group.tabIds.includes(id))).filter(index => index >= 0);
    const home = homes.find(index => isLockedPlanGroup(joined[index])) ?? homes[0];
    if (home === undefined || ids.every(id => joined[home].tabIds.includes(id))) continue;
    joined = joined.map((group, index) => {
      const others = group.tabIds.filter(id => !ids.includes(id));
      return { ...group, tabIds: index === home ? [...others, ...ids] : others };
    });
  }
  return joined === groups ? groups : joined.filter(group => group.tabIds.length > 0);
}

/**
 * The duplicate pages among these tabs of one window: the same page identity
 * and the same title. Each set names the copy that stays (a pinned or playing
 * one, then the active one, then one in a split view, then a loaded one, then
 * the last one used, then the leftmost), the copies to close, and the further
 * pinned, playing, active or split-view copies that stay too: both halves of a
 * split view can be on screen, and only one of them is the active tab. The
 * cleanup and the popup's estimate both use it.
 */
export function findDuplicateTabs(tabs) {
  const byPage = new Map();
  for (const tab of tabs) {
    if (!tab?.url) continue;
    const key = getDuplicateTabKey(tab);
    if (!key || (tab.pendingUrl && getDuplicateTabKey({ url: tab.pendingUrl }) !== key)) continue;
    const page = `${key}\n${duplicateTitle(tab)}`;
    const copies = byPage.get(page);
    if (copies) copies.push(tab);
    else byPage.set(page, [tab]);
  }
  const isProtected = tab => Boolean(tab.pinned || tab.audible);
  const isUnloaded = tab => Boolean(tab.discarded || tab.status === 'unloaded');
  const sets = [];
  for (const copies of byPage.values()) {
    if (copies.length < 2) continue;
    const [survivor, ...rest] = [...copies].sort((a, b) => {
      if (isProtected(a) !== isProtected(b)) return isProtected(a) ? -1 : 1;
      if (Boolean(a.active) !== Boolean(b.active)) return a.active ? -1 : 1;
      if (inSplitView(a) !== inSplitView(b)) return inSplitView(a) ? -1 : 1;
      if (isUnloaded(a) !== isUnloaded(b)) return isUnloaded(a) ? 1 : -1;
      // Chrome reports lastAccessed from version 121.
      const used = (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0);
      if (used !== 0) return used;
      return (a.index ?? Infinity) - (b.index ?? Infinity);
    });
    const others = rest.filter(tab => tab.id !== survivor.id);
    const stays = tab => isProtected(tab) || Boolean(tab.active) || inSplitView(tab);
    sets.push({ survivor, closing: others.filter(tab => !stays(tab)), kept: others.filter(stays) });
  }
  return sets;
}

function modelForSettings(settings) {
  const provider = resolveProvider(settings.provider);
  const config = PROVIDER_CATALOG[provider];
  if (provider === 'gemini_api') return settings.geminiModel || config.defaultModel || 'gemini';
  if (config.mode === 'compatible' || config.mode === 'anthropic') {
    return settings[providerSettingKey(provider, 'model')] || config.defaultModel || 'default';
  }
  return provider;
}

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
      if (!isReviewPlanGroup(existing)) Object.assign(existing, { color: explicit.color || 'blue', colorExplicit: true });
    } else retained.push({ name: explicit.name, color: explicit.color || 'blue', colorExplicit: true, tabIds: ids });
  }
  return retained;
}

/**
 * A colour the user chose: a rule's colour, a saved rename's colour, or Review
 * Later's grey (which keeps that group recognisable). Only other colours are
 * rotated to avoid a repeated neighbour.
 */
export function hasExplicitColor(group) {
  return Boolean(group?.colorExplicit || group?.kind === 'rule' || group?.kind === 'review')
    && CHROME_GROUP_COLORS.includes(group?.color);
}

/**
 * The names and colours the person gave to exactly these sets of tabs. A URL
 * rule states its group's name and colour, so a rename made on the strip does
 * not change a rule's group. A Socials group keeps its rename.
 */
async function applyRenames(groups, tabs) {
  const before = groups.filter(group => group.kind !== 'rule');
  const after = await LearningCache.applyGroupPreferences(before, tabs);
  const renamed = new Map(before.map((group, index) => [
    group, after[index].name !== group.name ? { ...after[index], nameSource: 'user' } : after[index]
  ]));
  return groups.map(group => renamed.get(group) || group);
}

/**
 * Merge groups that share a name (case-insensitively). Tie-break: the first
 * group with an explicit colour wins; with none, the first group's colour.
 * Groups without a name never merge. With `keepUserGroups` (a replayed plan,
 * which can hold groups made by hand), neither do groups the user named.
 */
export function mergeGroupsByName(groups, { keepUserGroups = false } = {}) {
  const byName = new Map();
  const merged = [];
  for (const group of groups || []) {
    const key = String(group.name || '').toLowerCase();
    const separate = !key.trim() || (keepUserGroups && group.nameSource === 'user');
    const existing = separate ? null : byName.get(key);
    if (existing) {
      existing.tabIds = [...existing.tabIds, ...(group.tabIds || [])];
      if (!hasExplicitColor(existing) && hasExplicitColor(group)) {
        existing.color = group.color;
        existing.colorExplicit = true;
      }
    } else {
      const copy = { ...group, tabIds: [...(group.tabIds || [])] };
      merged.push(copy);
      if (!separate) byName.set(key, copy);
    }
  }
  return merged;
}

// Changes to the run record read before they write, so they take turns: a late
// request that ends while a newer cleanup is recorded overwrites nothing.
let runRecordWrites = Promise.resolve();
function changeRunRecord(task) {
  const turn = runRecordWrites.then(task);
  runRecordWrites = turn.catch(() => {});
  return turn;
}

/** Keep the record of the last run, in place of the one before it. */
function recordRun(run) {
  return changeRunRecord(async () => {
    await chrome.storage.local.remove?.([RUN_CLEARED_KEY, OLD_RUN_HISTORY_KEY]);
    await chrome.storage.local.set({ [RUN_KEY]: run });
  });
}

/**
 * Complete the record of a cleanup whose plan was late, once the request has
 * ended. Only that cleanup's own record is changed, and only where it still
 * exists: a newer cleanup, or a record cleared meanwhile, stays as it is.
 */
function completeLateRun(timestamp, changesFor) {
  return changeRunRecord(async () => {
    const record = (await chrome.storage.local.get(RUN_KEY))[RUN_KEY];
    if (record?.timestamp !== timestamp || record.source !== 'plan-pending') return;
    await chrome.storage.local.set({ [RUN_KEY]: { ...record, ...changesFor(record) } });
  });
}

/**
 * The record of one run. Every kind of run is built here, so that none lacks a
 * field that Settings or the popup reads. Only codes, counts and the engine:
 * no title, address, group name, prompt or answer. `tabsGrouped` counts the
 * tabs Chrome confirmed in a group, `tabsUnplaced` those left without one.
 */
function runRecord(settings, { meta = null, ...run }) {
  const { provider, requestedModel, groupingStrategy } = getRunScope(settings);
  return {
    timestamp: Date.now(),
    source: 'unknown',
    outcome: 'unchanged',
    strategy: groupingStrategy,
    provider,
    model: groupingStrategy === 'task' ? meta?.model || requestedModel : null,
    reasoningEffort: null,
    groupsCreated: 0,
    groupsAttempted: 0,
    tabsGrouped: 0,
    tabsUnplaced: 0,
    duplicateTabsClosed: 0,
    ...usageFields(meta),
    latencyMs: 0,
    modelCalls: {},
    qualityAssessed: false,
    qualityFlags: [],
    qualityValues: {},
    groupCeiling: null,
    groupLimit: null,
    fallbackCode: null,
    fallbackDetail: null,
    ...run
  };
}

/**
 * Runs what is stored once the strip is regrouped, one write at a time. By then
 * a full disk costs only the memory of the result, never the cleanup, so a
 * failure is noted in `failed` and not thrown.
 */
function createRemember() {
  const remember = async write => {
    try {
      await write();
    } catch (err) {
      remember.failed = true;
      console.error('[Foldnex] The tabs are grouped, but the result could not be stored:', err?.message);
    }
  };
  remember.failed = false;
  return remember;
}

/** What the provider reported for a request, as a run record keeps it. */
function usageFields(meta) {
  const usage = meta?.usage || {};
  return {
    promptTokens: Number(usage.promptTokens || 0),
    completionTokens: Number(usage.completionTokens || 0),
    cachedTokens: Number(usage.cachedTokens || 0),
    cacheWriteTokens: Number(usage.cacheWriteTokens || 0),
    reasoningTokens: Number.isFinite(usage.reasoningTokens) ? usage.reasoningTokens : null,
    providerLatencyMs: Number(meta?.latencyMs || 0),
    usageReported: Boolean(meta?.usage)
  };
}

/** Remove what earlier versions kept in run records: the list of earlier runs, group names and quality descriptions. Idempotent; writes only on change. */
export function scrubRunRecordNames() {
  return changeRunRecord(async () => {
    await chrome.storage.local.remove?.(OLD_RUN_HISTORY_KEY);
    const record = (await chrome.storage.local.get(RUN_KEY))[RUN_KEY];
    if (!record || typeof record !== 'object') return;
    // The list of groups held their names, later only their sizes.
    const { groups, ...rest } = record;
    let next = groups === undefined ? null : rest;
    // Older quality entries were descriptions that could name groups: keep fixed codes only.
    const flags = record.qualityFlags;
    if (Array.isArray(flags) && flags.some(flag => typeof flag !== 'string' || !QUALITY_CODES.includes(flag))) {
      const quality = normaliseQuality(flags, record.qualityValues);
      next = { ...(next || record), qualityFlags: quality.codes, qualityValues: quality.values };
    }
    if (next) await chrome.storage.local.set({ [RUN_KEY]: next });
  });
}

// HTTP statuses that mean the provider refused this request as sent (not an outage).
const REJECTED_STATUSES = new Set([400, 404, 405, 409, 413, 415, 422]);

/**
 * The fallback code and a short fixed detail for a failed plan request. The
 * detail is built only from the error's fixed code and numeric HTTP status:
 * never provider wording, tab titles or group names (run records keep it).
 */
export function classifyProviderFailure(error) {
  // The engine's optional host permission is not granted: nothing was sent.
  if (error?.code === 'permission') return { code: 'permission', detail: 'Host access for this engine is not allowed in Chrome' };
  // The provider declined this window, or its answer was cut off (Anthropic).
  if (error?.code === 'refusal') return { code: 'refusal', detail: 'The provider declined this window' };
  if (error?.code === 'max_tokens') return { code: 'max_tokens', detail: 'The answer was cut off at its output limit' };
  const status = Number(error?.status);
  const httpDetail = Number.isInteger(status) && status >= 100 && status <= 599 ? `Provider returned HTTP ${status}` : null;
  const message = String(error?.message || '');
  if (error?.name === 'AbortError') return { code: 'timeout', detail: 'Provider timed out' };
  // A known HTTP status decides the class; the message is read only for Gemini's
  // 400 "API key not valid" (never for a 403, which is not always a key problem).
  if (httpDetail) {
    if (status === 429) return { code: 'quota', detail: httpDetail };
    if (status === 401 || (status === 400 && /API key/i.test(message))) return { code: 'auth', detail: httpDetail };
    return { code: REJECTED_STATUSES.has(status) ? 'rejected' : 'provider_error', detail: httpDetail };
  }
  if (/429|quota/i.test(message)) return { code: 'quota', detail: 'Provider quota or rate limit reached' };
  if (/401|API key/i.test(message)) return { code: 'auth', detail: 'Provider authentication failed' };
  if (/timed out|abort/i.test(message)) return { code: 'timeout', detail: 'Provider timed out' };
  // Nothing came back: the request failed in the browser before any HTTP status
  // (offline, DNS, TLS, a blocked or refused connection). Anthropic marks it.
  if (error?.code === 'network' || (error?.name === 'TypeError' && /fetch|network/i.test(message))) {
    return { code: 'network', detail: 'Provider request could not be sent' };
  }
  if (error?.code === 'unreadable' || error?.code === 'unusable') return { code: 'provider_error', detail: 'Provider answer could not be used' };
  return { code: 'provider_error', detail: 'Provider request failed' };
}

function inTabGroup(tab) {
  return Number.isInteger(tab?.groupId) && tab.groupId !== (chrome.tabGroups?.TAB_GROUP_ID_NONE ?? -1);
}

/**
 * Close redundant pages before grouping, as findDuplicateTabs chooses them. A
 * survivor in no tab group first joins the group of the copy that closes, and
 * leaves it again when that copy stays open. `closed` counts the copies that
 * are gone, `refused` those still open because Chrome refused (a "Leave site?"
 * dialog, a tab being dragged). `edit` is the operation's createStripEditor().
 */
export async function eliminateDuplicateTabs(tabs, windowId, edit = createStripEditor()) {
  const incognito = Boolean(tabs.find(tab => tab.windowId === windowId)?.incognito);
  const inWindow = tab => tab.windowId === windowId && Boolean(tab.incognito) === incognito;
  // Both copies as they are now, or null when the candidate must stay open.
  const readPair = async (survivorId, candidateId, joined) => {
    // One read for both, immediately before each removal: with two, the first
    // copy could be pinned or start playing during the second.
    const live = await chrome.tabs.query({ windowId });
    const liveCandidate = live.find(tab => tab.id === candidateId);
    const liveSurvivor = live.find(tab => tab.id === survivorId);
    if (!liveCandidate || !liveSurvivor) return null;
    // The same choice again on the live pair: still one page, and still this
    // copy to close. Joining a group moved the survivor, so its place in the
    // strip no longer counts then.
    const survivor = joined ? { ...liveSurvivor, index: -1 } : liveSurvivor;
    const [found] = findDuplicateTabs([survivor, liveCandidate].filter(inWindow));
    return found?.survivor.id === survivorId && found.closing.length > 0 ? { liveCandidate, liveSurvivor } : null;
  };

  // A group closes with its last tab, so the survivor joins it before the close.
  const needsGroup = pair => inTabGroup(pair.liveCandidate) && !inTabGroup(pair.liveSurvivor) && !pair.liveSurvivor.pinned;
  // A half of a split view takes the other half along.
  const withOtherHalf = tab => [tab, otherHalf(tab, tabs)].filter(Boolean).map(item => item.id);
  const isOpen = id => chrome.tabs.get(id).then(() => true, () => false);
  const leaveGroup = async (survivorId, candidateId, groupId) => {
    try {
      await edit(async () => {
        // The person closed the copy: the survivor now holds its place.
        if (!await isOpen(candidateId)) return;
        const live = await chrome.tabs.get(survivorId);
        // Another group since then is the person's choice.
        if (live.groupId === groupId) await chrome.tabs.ungroup(withOtherHalf(live));
      });
    } catch (err) {
      console.warn('[Foldnex] A tab could not leave the group of its open copy:', err?.message);
    }
  };

  let closed = 0;
  let refused = 0;
  for (const { survivor, closing } of findDuplicateTabs(tabs.filter(inWindow))) {
    let joined = false;
    for (const candidate of closing) {
      // The group the survivor joined for this copy.
      let joinedGroup = null;
      let proven = false;
      try {
        // Chrome does not list the tabs either while one is being dragged.
        let pair = await edit(() => readPair(survivor.id, candidate.id, joined));
        if (pair && needsGroup(pair)) {
          await edit(async recheck => {
            if (recheck) pair = await readPair(survivor.id, candidate.id, joined);
            if (!pair || !needsGroup(pair)) return;
            const { groupId } = pair.liveCandidate;
            await chrome.tabs.group({ groupId, tabIds: withOtherHalf(pair.liveSurvivor) });
            joinedGroup = groupId;
            joined = true;
          });
          if (pair) pair = await edit(() => readPair(survivor.id, candidate.id, joined));
        }
        proven = Boolean(pair);
      } catch (err) {
        // A tab can disappear or change while grouping is in progress. A drag
        // that outlasts the wait is a refusal by Chrome.
        if (isDragRefusal(err)) refused++;
      }
      if (proven) {
        // Chrome may answer only once the tab is gone, or not at all while the
        // page asks whether to leave, so the tab itself says what happened.
        const outcome = await settleWithin(chrome.tabs.remove(candidate.id), CLOSE_SETTLE_MS);
        if (!await isOpen(candidate.id)) {
          if (outcome.state !== 'rejected') closed++;
          continue;
        }
        refused++;
      }
      if (joinedGroup !== null) await leaveGroup(survivor.id, candidate.id, joinedGroup);
      // After a refused close the other copies of this page are left alone too.
      if (proven) break;
    }
  }
  return { closed, refused };
}

/**
 * Filter valid groupable tabs from window
 * Pinned tabs and internal browser pages cannot be grouped by Chrome tabGroups API.
 */
export function getGroupableTabs(tabs) {
  const UNGROUPABLE_PREFIXES = [
    'chrome://', 'chrome-devtools://', 'chrome-extension://',
    'about:', 'edge://', 'brave://', 'devtools://'
  ];
  return tabs
    .map(t => ({ ...t, url: t.url || t.pendingUrl || '' }))
    .filter(t =>
      !t.pinned &&
      t.url &&
      !UNGROUPABLE_PREFIXES.some(p => t.url.startsWith(p))
    );
}

/** Saved settings with the engine resolved: a value that names no engine runs as Offline smart mode. */
export async function loadGroupingSettings() {
  const settings = await loadSettings();
  return { ...settings, provider: resolveProvider(settings.provider) };
}

export function usesCloudEngine(settings = {}) {
  const provider = resolveProvider(settings.provider);
  if (provider === 'ollama') return !isLoopbackUrl(settings.ollamaBaseUrl || PROVIDER_CATALOG.ollama.baseUrl);
  return !isLocalEngine(provider);
}

/** Engine, strategy, and the cache scope that results for them are stored under. */
export function getRunScope(settings) {
  const provider = resolveProvider(settings.provider);
  const requestedModel = modelForSettings(settings);
  const groupingStrategy = settings.groupingStrategy === 'site' ? 'site' : 'task';
  const savedReasoningEffort = provider === 'gemini_api'
    ? settings.geminiReasoningEffort
    : settings[providerSettingKey(provider, 'reasoningEffort')];
  const effectiveReasoningEffort = groupingStrategy === 'task'
    ? getEffectiveReasoningEffort(provider, requestedModel, savedReasoningEffort)
    : null;
  // A plan request ignores the saved effort (planReasoningEffort), so its
  // results are scoped by the effort it sends, not the saved one.
  const planEngine = usesPlanRequest(settings);
  const scopeSettings = planEngine
    ? { ...settings, [provider === 'gemini_api' ? 'geminiReasoningEffort' : providerSettingKey(provider, 'reasoningEffort')]: planReasoningEffort(provider, requestedModel) ?? undefined }
    : settings;
  return {
    provider,
    requestedModel,
    groupingStrategy,
    effectiveReasoningEffort,
    labelScope: labelCacheScope(settings),
    // Offline smart mode results come from the local engine (local-v1), not
    // the rule cascade cached under 'refined' before it.
    cacheScope: `${PROMPT_VERSION}:${groupingStrategy}:${labelCacheScope(scopeSettings)}:${planEngine ? 'plan'
      : provider === 'offline' ? 'local-v1'
        : 'refined'}`
  };
}

/** Engines whose click sends one plan request for the window: cloud engines and Ollama, By task. */
export function usesPlanRequest(settings = {}) {
  return settings?.groupingStrategy !== 'site' && isCloudProvider(resolveProvider(settings?.provider));
}

/** Engines that run on this device: offline smart mode and Ollama. */
export function isLocalEngine(provider) {
  const id = resolveProvider(provider);
  return id === 'offline' || PROVIDER_CATALOG[id]?.local === true;
}

/**
 * One deadline for a click. remaining() counts down to it; abortAt(ms) returns
 * a signal that aborts ms before it. dispose() clears pending timers.
 */
export function createClickBudget(totalMs, now = () => performance.now()) {
  const deadline = now() + Math.max(0, Number(totalMs) || 0);
  const timers = new Set();
  return {
    deadline,
    remaining() {
      return Math.max(0, deadline - now());
    },
    abortAt(msBeforeDeadline = 0) {
      const controller = new AbortController();
      const reason = () => new Error('The click budget ran out');
      const wait = deadline - Math.max(0, Number(msBeforeDeadline) || 0) - now();
      if (wait <= 0) {
        controller.abort(reason());
        return controller.signal;
      }
      const timer = setTimeout(() => {
        timers.delete(timer);
        controller.abort(reason());
      }, wait);
      timers.add(timer);
      return controller.signal;
    },
    dispose() {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    }
  };
}

/**
 * Settle with the promise's outcome, or with 'timeout' after ms (or at
 * `cutoffAt`), never rejecting. With `strict`, an outcome that settles after the cutoff is a
 * timeout too, even when a busy event loop has not run the timer yet.
 */
function settleWithin(promise, ms, { strict = false, cutoffAt = null } = {}) {
  // `cutoffAt` is a fixed performance.now() timestamp: the cutoff then cannot
  // move when the caller is slow to get here.
  const cutoff = Number.isFinite(cutoffAt) ? cutoffAt : performance.now() + Math.max(0, Number(ms) || 0);
  const wait = Math.max(0, cutoff - performance.now());
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve({ state: 'timeout' }), wait);
    const settle = outcome => {
      clearTimeout(timer);
      resolve(strict && performance.now() > cutoff ? { state: 'timeout' } : outcome);
    };
    Promise.resolve(promise).then(value => settle({ state: 'fulfilled', value }), reason => settle({ state: 'rejected', reason }));
  });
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
 * Groups the planner must not change: explicit manual rules first (skipped in
 * incognito, as rules are stored data), then Socials for the remaining social
 * sites. Returns the locked groups and the pool of tabs left to label.
 */
export async function buildLockedGroups(tabs, { incognito = false } = {}) {
  const list = tabs || [];
  const locked = [];
  const claimed = new Set();

  if (!incognito) {
    const { matchedGroups } = await LearningCache.classifyExplicit(list);
    for (const group of matchedGroups || []) {
      const tabIds = group.tabs.map(tab => tab.id).filter(id => !claimed.has(id));
      if (tabIds.length === 0) continue;
      tabIds.forEach(id => claimed.add(id));
      locked.push({ name: group.name, color: group.color || 'blue', tabIds, kind: 'rule', locked: true });
    }
  }

  const socialIds = list
    .filter(tab => !claimed.has(tab.id) && isSocialSite(tab.url || tab.pendingUrl || ''))
    .map(tab => tab.id);
  if (socialIds.length > 0) {
    socialIds.forEach(id => claimed.add(id));
    // A rule the user named Socials takes the social tabs as well.
    const rule = locked.find(group => group.name.toLowerCase() === 'socials');
    if (rule) rule.tabIds.push(...socialIds);
    else locked.push({ name: 'Socials', color: 'blue', tabIds: socialIds, kind: 'social', locked: true });
  }

  return { locked, pool: list.filter(tab => !claimed.has(tab.id)) };
}

function isLockedPlanGroup(group) {
  return group?.locked === true || group?.kind === 'rule' || group?.kind === 'social';
}

function isReviewPlanGroup(group) {
  return group?.kind === 'review' || String(group?.name || '').toLowerCase() === REVIEW_GROUP_NAME.toLowerCase();
}

/**
 * The Offline smart mode click: the local engine plans the whole pool. No
 * request, and nothing is cached by tab. Pure of Chrome group changes.
 */
async function groupOffline(groupableTabs, locked, settings, {
  budget = null,
  trace = noopTrace,
  windowId = null,
  incognito = false
} = {}) {
  const scope = labelCacheScope(settings);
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
  const memory = incognito ? null : await PlanMemory.read({ scope });
  const loaded = tableLoad ? await tableWithin(tableLoad, clickBudget.remaining() - APPLY_RESERVE_MS) : null;
  if (loaded?.unavailable) qualityFlags.push('table_unavailable');
  const vectors = localVectors(loaded?.table, pool);
  const local = planLocally(pool, { locked, tabsById, vectors, memory, fingerprintById });
  if (noFreeSlot) qualityFlags.push('no_free_slot');
  trace.mark('planned', { groups: local.groups.length, local: true });
  return {
    groups: noFreeSlot ? local.groups.filter(isLockedPlanGroup) : local.groups,
    unplacedTabIds: noFreeSlot ? pool.map(tab => tab.id) : [],
    source: 'offline',
    meta: null,
    modelCalls: {},
    deadlineHit: false,
    fallbackCode: null,
    fallbackUsed: false,
    fallbackReason: null,
    localEngine: true,
    localEmbedding: vectors ? 'table' : 'words',
    qualityFlags,
    windowId
  };
}

/**
 * The local result with no provider request: the local engine over the pool
 * (src/local-engine.js), locked groups first and Review Later last, with
 * remembered user renames. Used when a plan is late, fails or is not worth
 * sending, and in incognito. With the embedding table, title words plus vectors.
 */
function placeLocally(pool, groupableTabs, locked, { fingerprintById, memory, table = null }) {
  const tabsById = new Map(groupableTabs.map(tab => [tab.id, tab]));
  const vectors = localVectors(table, pool);
  const local = planLocally(pool, { locked, tabsById, vectors, memory, fingerprintById });
  return { groups: local.groups, localEmbedding: vectors ? 'table' : 'words' };
}

/** Full title-and-address fingerprints of tabs, by tab id. */
async function fingerprintsOf(tabs) {
  const values = await Promise.all(tabs.map(fingerprintTab));
  return new Map(tabs.map((tab, index) => [tab.id, values[index]]));
}

/** Short [address, title] digests of tabs, by tab id. */
async function pagesOf(tabs) {
  const values = await Promise.all(tabs.map(pageDigests));
  return new Map(tabs.map((tab, index) => [tab.id, values[index].map(digest => digest.slice(0, DIGEST_CHARS))]));
}

/** The placements WindowPlanStore keeps: [tabId, groupId] pairs with the page each tab was placed for. */
function withPages(tabGroups, pages) {
  return tabGroups.filter(([id]) => pages.has(id)).map(([id, groupId]) => [id, groupId, ...pages.get(id)]);
}

/**
 * The model plan that upkeep counts against: each unlocked tab with a short
 * digest of its title and address, and the plan's groups without locked tabs.
 * A tab the person took out of its group, or put in the group of a rule, is in
 * none of these groups but still known, so upkeep does not take it for a new
 * one. `waiting` are tabs that still have to be placed. No title or URL is kept.
 */
function planBase(groups, fingerprints, locked, waiting = []) {
  const lockedIds = new Set((locked || []).flatMap(group => group.tabIds || []));
  const left = new Set([...lockedIds, ...waiting]);
  const baseGroups = groups
    .filter(group => !isLockedPlanGroup(group))
    .map(group => ({ ...group, tabIds: (group.tabIds || []).filter(id => !lockedIds.has(id)) }))
    .filter(group => group.tabIds.length > 0);
  const tabs = [...fingerprints]
    .filter(([id]) => !left.has(id))
    .map(([id, fingerprint]) => [id, fingerprint.slice(0, DIGEST_CHARS)]);
  return { tabs, groups: baseGroups };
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
    let review = groups.find(isReviewPlanGroup);
    if (!review && lockedGroups.length + groups.length < MAX_GROUPS) {
      review = { name: REVIEW_GROUP_NAME, color: 'grey', tabIds: [], key: 'review', keys: ['review'], dominant: null, kind: 'review', nameSource: 'deterministic' };
      groups.push(review);
    }
    if (review) review.tabIds.push(...unplaced);
    else loose = [...unplaced];
  }
  const userMemory = memory ? { names: (memory.names || []).filter(record => record?.s === 'user') } : null;
  const named = transferNames(groups, userMemory, { tabsById, fingerprintById: fingerprints });
  const lockedOut = lockedGroups.map(group => ({ ...group, tabIds: [...group.tabIds], locked: true }));
  return {
    groups: ensureUniqueNames([...lockedOut, ...named], [], { tabsById: new Map(groupableTabs.map(tab => [tab.id, tab])), joinLocked: false }),
    attached: placed.size,
    review: unplaced.length - loose.length,
    unplaced: [...loose, ...dropped],
    fresh: fresh.length,
    freshIds: [...freshIds]
  };
}

/** Chrome refuses changes to the tab strip while the user drags a tab. */
function isDragRefusal(err) {
  return /tabs cannot be (?:edited|queried) right now|user may be dragging a tab/i.test(String(err?.message || ''));
}

/** For a failed tab read: null for a closed tab; a drag refusal is thrown on, as the tab still exists. */
function goneUnlessDragged(err) {
  if (isDragRefusal(err)) throw err;
  return null;
}

/**
 * Makes one operation's tab-group changes, waiting out a tab drag. A change
 * Chrome refuses because of a drag is tried again every STRIP_RETRY_MS; the
 * tries are shared by the whole operation, so a long drag delays it by about
 * two seconds in total, not per group. Any other error, and a drag that
 * outlasts the tries, is thrown to the caller. `change` is called with true
 * once anything has waited: the strip may differ from what the caller read, so
 * it must read its tabs again before changing them.
 */
function createStripEditor() {
  let waits = 0;
  return async change => {
    for (;;) {
      try {
        return await change(waits > 0);
      } catch (err) {
        if (!isDragRefusal(err) || waits >= STRIP_RETRY_LIMIT) throw err;
        waits++;
        await new Promise(resolve => setTimeout(resolve, STRIP_RETRY_MS));
      }
    }
  };
}

/**
 * Upkeep on the strip as it is. When the stored plan's groups are on the
 * strip (matched to live groups by member overlap), only three kinds of tab
 * are placed: new tabs that are still ungrouped, tabs that navigated to
 * another page while in the group Foldnex put them in, and tabs in `moves`,
 * whose rule or Socials owner changed (ownerChanges). Each joins the live group
 * matching the plan group attachTabs chose, or the live Review Later group
 * (whatever the user named it). A Review Later, rule or Socials group that is
 * not on the strip is made while a slot is free, and so is a plan group that is
 * gone because a rule took all its tabs, for the tabs the rule let go. With no
 * such place a grouped tab stays where it is. `updates` are rules whose name or
 * colour changed, and their live group follows. No other tab moves, no other
 * group is recreated or renamed. A change Chrome refuses is tried once more
 * with the tabs that still qualify: `refused` in the result are the tabs that
 * then found no place, `titleFailed` the groups without their name or colour. Returns null only when the strip has no tab
 * group at all; the caller then applies the groups as on any click.
 * `reviewGroupId` and `placements` are the stored plan's (WindowPlanStore),
 * `pages` the tabs' pages now (pagesOf); `stale` in the result are tabs whose
 * group Chrome did not let follow its rule.
 */
async function placeUpkeepOnStrip(groups, newIds, windowId, {
  reviewGroupId = null, placements = [], pages = new Map(), moves = new Map(), updates = [],
  incognito = false, collapse = false, edit = createStripEditor()
} = {}) {
  const read = async () => getGroupableTabs((await chrome.tabs.query({ windowId })).filter(tab => Boolean(tab.incognito) === incognito));
  const ungrouped = tab => !inTabGroup(tab);
  const sameName = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
  let live = await read();
  const liveGroups = await chrome.tabGroups.query({ windowId }).catch(() => []);
  const membersOf = new Map(liveGroups.map(group => [group.id, new Set(live.filter(tab => tab.groupId === group.id).map(tab => tab.id))]));
  const liveById = new Map(live.map(tab => [tab.id, tab]));
  const liveTitles = new Map(liveGroups.map(group => [group.id, group.title]));

  // Tabs on another page since Foldnex put them in the group they are still
  // in: address and title both changed. One that changes alone (an unread
  // count, a map rewriting its address) is still the same page, and a tab the
  // user put in its group is theirs.
  const stored = new Map(placements.map(entry => [entry[0], entry]));
  const stillPlaced = tab => !ungrouped(tab) && stored.get(tab.id)?.[1] === tab.groupId;
  // Groups Foldnex put a tab in. Any other is the user's, also when it holds
  // the tabs of a plan group or a rule.
  const ours = new Set(placements.map(entry => entry[1]));
  const navigated = new Set(live.filter(tab => {
    const [, , address, title] = stored.get(tab.id) || [];
    const page = pages.get(tab.id);
    return stillPlaced(tab) && page && page[0] !== address && page[1] !== title;
  }).map(tab => tab.id));

  const liveFor = new Map();
  const usedLive = new Set();
  const match = (index, liveId) => { liveFor.set(index, liveId); usedLive.add(liveId); };
  const findLive = test => liveGroups.find(group => !usedLive.has(group.id) && membersOf.get(group.id).size > 0 && test(group));

  // Review Later is the group Foldnex made for it, whatever its name now, else
  // the group with that name. Its members do not identify it: the user may
  // have dragged them into a group of their own.
  const reviewIndex = groups.findIndex(isReviewPlanGroup);
  const liveReview = findLive(group => group.id === reviewGroupId) || findLive(group => sameName(group.title, REVIEW_GROUP_NAME));
  if (reviewIndex >= 0 && liveReview) match(reviewIndex, liveReview.id);

  // One live group per other plan group, largest member overlap first. A tab
  // on another page, or with another owner, still sits in its old group: no
  // evidence for the new one.
  const pairs = [];
  groups.forEach((group, index) => {
    if (index === reviewIndex) return;
    for (const [liveId, members] of membersOf) {
      const overlap = group.tabIds.filter(id => members.has(id) && !navigated.has(id) && !moves.has(id)).length;
      if (overlap > 0) pairs.push({ index, liveId, overlap });
    }
  });
  pairs.sort((a, b) => b.overlap - a.overlap || a.index - b.index || a.liveId - b.liveId);
  for (const { index, liveId } of pairs) {
    if (!liveFor.has(index) && !usedLive.has(liveId)) match(index, liveId);
  }
  // A strip without a single group is regrouped in full. Any live group, even
  // unrelated to the plan, keeps upkeep to placing new tabs.
  if (!live.some(tab => !ungrouped(tab))) return null;

  // With no member to match, a rule or Socials group is known by its name, and
  // a plan group by its name when a navigated tab that belongs to it is in it.
  groups.forEach((group, index) => {
    if (liveFor.has(index)) return;
    const named = findLive(item => sameName(item.title, group.name)
      && (isLockedPlanGroup(group) || group.tabIds.some(id => navigated.has(id) && membersOf.get(item.id).has(id))));
    if (named) match(index, named.id);
  });
  // A navigated tab whose new page belongs to the group it is in stays there.
  for (const [index, liveId] of liveFor) {
    for (const id of groups[index].tabIds) if (liveById.get(id)?.groupId === liveId) navigated.delete(id);
  }

  const fresh = new Set(newIds);
  // A tab a rule now claims moves from any group. A tab its rule let go moves
  // only out of that rule's group: elsewhere the user put it there.
  const mayMove = tab => {
    if (ungrouped(tab)) return fresh.has(tab.id);
    if (navigated.has(tab.id)) return true;
    if (!moves.has(tab.id)) return false;
    const from = moves.get(tab.id);
    return from === null || sameName(liveTitles.get(tab.groupId), from);
  };
  // A split view moves as a whole: a half that is placed takes the other along.
  const movesNow = tab => {
    const half = otherHalf(tab, live);
    return mayMove(tab) || Boolean(half && mayMove(half));
  };
  /** Whether one of these tabs for a plan group is still in the group of a rule that let it go. */
  const released = ids => ids.some(id => moves.has(id) && !ungrouped(liveById.get(id)));
  // Tabs placed by this click, with the group each joined.
  const joined = new Map();
  /** Live groups that still hold a tab once these have left. */
  const occupied = leaving => liveGroups.filter(({ id }) => [...joined.values()].includes(id)
    || [...membersOf.get(id)].some(tabId => !joined.has(tabId) && !leaving.includes(tabId))).length;
  const stale = [];
  const refused = [];
  let attached = 0;
  let reviewed = 0;
  let created = 0;
  let attempted = 0;
  let failed = 0;
  let titleFailed = 0;
  const unplaced = [];
  // Each candidate is read again just before its placement: still in this
  // window and still where it was, otherwise the user moved it and it stays.
  const inPlace = tab => (ungrouped(tab) ? ungrouped(liveById.get(tab.id)) : tab.groupId === liveById.get(tab.id).groupId);
  const stillThere = async (ids, unread = () => null) => (await Promise.all(ids.map(id => chrome.tabs.get(id).catch(unread))))
    .filter(tab => tab && tab.windowId === windowId && !tab.pinned && inPlace(tab)).map(tab => tab.id);
  for (const [index, group] of groups.entries()) {
    const liveId = liveFor.get(index);
    const update = ours.has(liveId) && isLockedPlanGroup(group) && updates.find(({ to }) => sameName(to[0], group.name));
    if (update) {
      // The rule's name or colour changed: its group follows, unless the user
      // has changed that name or colour on the strip.
      const { from, to } = update;
      const shown = liveGroups.find(item => item.id === liveId);
      const title = from[0] !== to[0] && sameName(shown.title, from[0]) ? to[0] : shown.title;
      const color = from[1] !== to[1] && shown.color === from[1] ? to[1] : shown.color;
      if (title !== shown.title || color !== shown.color) {
        try {
          await markProgrammaticGroupUpdate(liveId, title, { incognito, color, shownTitle: shown.title });
          await edit(() => chrome.tabGroups.update(liveId, { title, color }));
        } catch (error) {
          console.warn('[Foldnex] Could not update a rule group:', error?.message);
          stale.push(...group.tabIds);
          titleFailed++;
        }
      }
    }
    const candidates = group.tabIds.filter(id => liveById.has(id)
      && !(Number.isInteger(liveId) && liveById.get(id).groupId === liveId) && movesNow(liveById.get(id)));
    if (candidates.length === 0) continue;
    const ids = await stillThere(candidates);
    if (ids.length === 0) continue;
    if (Number.isInteger(liveId)) {
      let joining = ids;
      const join = async recheck => {
        if (recheck) {
          // The user may have placed a tab, or moved the group to another window, meanwhile.
          joining = await stillThere(ids, goneUnlessDragged);
          if (joining.length === 0) return;
          const here = await chrome.tabGroups.query({ windowId });
          if (!here.some(item => item.id === liveId)) throw new Error('The group is no longer in this window');
        }
        await chrome.tabs.group({ groupId: liveId, tabIds: joining });
      };
      try {
        try {
          await edit(join);
        } catch (error) {
          console.warn('[Foldnex] Retrying new tabs after a tab state change:', error?.message);
          await edit(() => join(true));
        }
        joining.forEach(id => joined.set(id, liveId));
        if (index === reviewIndex) reviewed += joining.length;
        else attached += joining.length;
      } catch (error) {
        console.warn('[Foldnex] Could not add new tabs to a live group:', error?.message);
        refused.push(...joining);
      }
    } else if ((index === reviewIndex || isLockedPlanGroup(group) || released(ids)) && occupied(ids) + created < MAX_GROUPS) {
      // Always a new group: the live one these tabs are in belongs to another plan group.
      const result = await placeGroups([{ ...group, tabIds: ids }], windowId, { incognito, collapse, liveGroups: [], edit, keep: inPlace });
      created += result.created;
      attempted += result.attempted;
      failed += result.failed;
      titleFailed += result.titleFailed;
      if (result.created > 0) {
        // A tab that left while Chrome refused the change is not in the new group.
        for (const [id, groupId] of result.tabGroups) {
          joined.set(id, groupId);
          liveFor.set(index, groupId);
          ours.add(groupId);
        }
        if (index === reviewIndex) reviewed += result.confirmedTabs;
      } else if (result.failed > 0) refused.push(...ids);
    } else {
      // Its plan group is not on the strip, or no slot is free: left where it is.
      unplaced.push(...ids);
    }
  }

  // The result is the strip as it now is: each live group with the plan
  // group it matches (named as the user sees it), and groups the user made.
  live = await read();
  const planFor = new Map([...liveFor].map(([index, liveId]) => [liveId, groups[index]]));
  const titles = new Map((await chrome.tabGroups.query({ windowId }).catch(() => [])).map(group => [group.id, group]));
  const placed = [];
  for (const liveId of new Set(live.filter(tab => !ungrouped(tab)).map(tab => tab.groupId))) {
    const tabIds = live.filter(tab => tab.groupId === liveId).map(tab => tab.id);
    const shown = titles.get(liveId);
    const plan = planFor.get(liveId);
    const name = String(shown?.title || '').trim();
    // A name that is not the plan's is the user's, and so is any group they made.
    const byUser = !ours.has(liveId) || (name && !isLockedPlanGroup(plan || {}) && !sameName(name, plan?.name));
    placed.push(plan
      ? { ...plan, name: name || (ours.has(liveId) ? plan.name : ''), color: shown?.color || plan.color, tabIds, ...(byUser && { nameSource: 'user' }) }
      : { name, color: shown?.color || 'grey', colorExplicit: Boolean(shown?.color), tabIds, kind: 'folder', nameSource: 'user' });
  }
  // What Foldnex placed and the user has not moved since. A navigated tab that
  // found no place keeps the page it was placed for, so a later click retries.
  const kept = live.filter(tab => joined.get(tab.id) === tab.groupId || stillPlaced(tab));
  const waiting = tab => navigated.has(tab.id) && joined.get(tab.id) !== tab.groupId;
  // A tab that closed, or that the user placed, waits for nothing.
  const stillRefused = live.filter(tab => refused.includes(tab.id) && inPlace(tab)).map(tab => tab.id);
  return {
    groups: placed,
    created,
    attempted,
    failed,
    titleFailed,
    confirmedTabs: placed.reduce((sum, group) => sum + group.tabIds.length, 0),
    attached,
    review: reviewed,
    unplaced: [...unplaced, ...stillRefused],
    refused: stillRefused,
    stale,
    reviewGroupId: liveFor.get(reviewIndex) ?? liveReview?.id ?? null,
    placements: [
      ...withPages(kept.filter(tab => !waiting(tab)).map(tab => [tab.id, tab.groupId]), pages),
      ...kept.filter(waiting).map(tab => stored.get(tab.id))
    ]
  };
}

// Per window: the plan request that missed its click's deadline, until it
// settles into an offer or is dropped. Keyed by the window; the entry holds
// the tab set, engine scope and locked partition the request was made for.
const latePlans = new Map();

/**
 * Stop pending plan work for a window (closed, ungrouped, or superseded by an
 * applied plan): a request not yet dispatched is not sent, and one in flight
 * is aborted and offers nothing.
 */
export function cancelPlanWork(windowId) {
  const entry = latePlans.get(windowId);
  if (entry) {
    entry.cancelled = true;
    entry.abort?.();
  }
  latePlans.delete(windowId);
}

/** A local key for the locked groups (rules and Socials) a plan was made around. */
export function lockedPartitionKey(locked) {
  const parts = (locked || [])
    .filter(group => (group?.tabIds || []).length > 0)
    .map(group => [String(group.name || '').toLowerCase(), [...group.tabIds].sort((a, b) => a - b)])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return hashToken(JSON.stringify(parts));
}

/** The rule or Socials owner of each locked tab: [name, colour, tab IDs] per group. */
function ownerEntries(locked) {
  return (locked || [])
    .filter(group => (group?.tabIds || []).length > 0)
    .map(group => [String(group.name || ''), String(group.color || ''), [...group.tabIds]]);
}

/**
 * Owners as text. An applied plan stores it as its locked partition, so the
 * next click sees which tabs changed owner, not only that something changed.
 */
function ownersKey(entries) {
  return JSON.stringify(entries
    .filter(([, , ids]) => ids.length > 0)
    .map(([name, color, ids]) => [name, color, [...ids].sort((a, b) => a - b)])
    .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)));
}

/** The owners an applied plan stored, or none when it holds no readable record. */
function readOwners(key) {
  try {
    const entries = JSON.parse(key);
    return Array.isArray(entries) ? entries.filter(entry => Array.isArray(entry) && Array.isArray(entry[2])) : [];
  } catch {
    return [];
  }
}

/**
 * What changed between the owners of the last applied plan and the present
 * ones. `moves`: each tab the last result knew (`known`) that has another
 * owner now, with null when a rule or Socials claims it, else the name of the
 * owner that let it go. `updates`: owners whose name or colour changed, as
 * {from, to} entries. A new name that took over every tab of an old one is the
 * same rule renamed, so its tabs do not move.
 */
function ownerChanges(previous, current, known, liveIds) {
  const key = entry => entry[0].toLowerCase();
  const byTab = entries => new Map(entries.flatMap(entry => entry[2].map(id => [id, entry])));
  const before = byTab(previous);
  const now = byTab(current);
  const heir = new Map();
  for (const entry of previous) {
    const same = current.find(item => key(item) === key(entry));
    const owners = new Set(entry[2].filter(id => liveIds.has(id)).map(id => now.get(id)));
    const [owner] = owners;
    if (same) heir.set(entry, same);
    else if (owners.size === 1 && owner && !previous.some(item => key(item) === key(owner))
      && ![...heir.values()].includes(owner)) heir.set(entry, owner);
  }
  const moves = new Map();
  for (const id of known) {
    if (!liveIds.has(id)) continue;
    const from = before.get(id);
    const to = now.get(id);
    if (from ? to && heir.get(from) === to : !to) continue;
    moves.set(id, to ? null : from[0]);
  }
  const updates = [...heir].filter(([from, to]) => from[0] !== to[0] || from[1] !== to[1]).map(([from, to]) => ({ from, to }));
  return { moves, updates };
}

/** Tab-group membership of the groupable tabs: [tabId, groupId] pairs by tab ID. */
function readMembership(tabs) {
  return (tabs || [])
    .map(tab => [tab.id, Number.isInteger(tab.groupId) ? tab.groupId : -1])
    .sort((a, b) => a[0] - b[0]);
}

function sameMembership(a, b) {
  return JSON.stringify(a || null) === JSON.stringify(b || null);
}

/**
 * The identity a plan is bound to: tab set, engine scope and locked partition.
 * A late plan is bound to `signature` (tab IDs and addresses); an applied plan
 * is reused only for `tabSet`, which counts titles too.
 */
async function planBinding(groupableTabs, locked, cacheScope) {
  const signature = await tabSetSignature(groupableTabs);
  const tabSet = await tabSetSignature(groupableTabs, { titles: true });
  const lockedKey = lockedPartitionKey(locked);
  return { signature, tabSet, scope: cacheScope, locked: lockedKey, owners: ownersKey(ownerEntries(locked)), key: `${signature}|${cacheScope}|${lockedKey}` };
}

/**
 * The scope of an exact result: the engine scope and the rule and Socials
 * groups it was made around, by name, colour and pages. A result made without
 * a rule saved meanwhile is then never found again. Pages, not tab IDs, because
 * IDs change when Chrome restarts and the stored result should still be found.
 */
async function exactResultScope(cacheScope, locked, tabs) {
  const lockedIds = new Set((locked || []).flatMap(group => group.tabIds || []));
  if (lockedIds.size === 0) return cacheScope;
  const pages = await fingerprintsOf(tabs.filter(tab => lockedIds.has(tab.id)));
  const owners = ownerEntries(locked)
    .map(([name, color, ids]) => JSON.stringify([name, color, ids.map(id => pages.get(id) || '').sort()]))
    .sort();
  return `${cacheScope}:${hashToken(owners.join('\n'))}`;
}

/** What a remembered strip is bound to: the tabs with their pages and titles, the engine and strategy, and the rule and Socials groups. */
async function stripKeyOf(tabs, locked, cacheScope) {
  return `${await tabSetSignature(tabs, { titles: true })}|${cacheScope}|${hashToken(ownersKey(ownerEntries(locked)))}`;
}

async function readStrips() {
  const stored = (await chrome.storage.session?.get(STRIPS_KEY))?.[STRIPS_KEY];
  return Array.isArray(stored) ? stored : [];
}

/** Replace a window's remembered strip, or forget it with null. A failure only costs the memory, never the cleanup. */
async function writeStrip(windowId, record) {
  try {
    const strips = await readStrips();
    const others = strips.filter(item => item?.windowId !== windowId);
    if (!record && others.length === strips.length) return;
    await chrome.storage.session?.set({ [STRIPS_KEY]: [...(record ? [record] : []), ...others].slice(0, STRIPS_LIMIT) });
  } catch (err) {
    console.warn('[Foldnex] Could not remember how the tab groups were left:', err?.message);
  }
}

/** Called before Foldnex changes the strip (until it has finished, a difference is not the person's) and for a closed window. */
export function forgetStrip(windowId) {
  return writeStrip(windowId, null);
}

/** Remember which group each tab is in now. `byHand`: the person arranged it, so it is kept again. */
async function rememberStrip(windowId, key, epoch, { byHand = false } = {}) {
  const tabs = await chrome.tabs.query({ windowId }).catch(() => null);
  if (!tabs || tabs.some(tab => tab.incognito)) return;
  await writeStrip(windowId, { windowId, g: epoch, key, byHand, membership: readMembership(getGroupableTabs(tabs)) });
}

/**
 * The groups on the strip as the person rearranged them since the last
 * cleanup, or null when there is nothing of theirs to keep: the window or the
 * settings changed, no tab moved from one group to another, or a tab is now
 * in no group or in one that cleanup did not leave.
 */
async function groupsKeptByHand(windowId, key, tabs, epoch) {
  const record = (await readStrips().catch(() => [])).find(item => item?.windowId === windowId);
  if (record?.key !== key || record.g !== epoch || !Array.isArray(record.membership)) return null;
  const before = new Map(record.membership);
  const known = new Set([...before.values()].filter(groupId => groupId !== -1));
  let moved = Boolean(record.byHand);
  for (const [id, groupId] of readMembership(tabs)) {
    const from = before.get(id);
    if (groupId === from) continue;
    if (from === undefined || !known.has(groupId)) return null;
    // A tab that had no group can have been placed by Auto-group.
    if (from !== -1) moved = true;
  }
  if (!moved) return null;

  const live = new Map((await readLiveGroups(windowId)).map(group => [group.id, group]));
  const planned = (await WindowPlanStore.get(windowId))?.groups || [];
  const groups = new Map();
  for (const tab of tabs) {
    if (!inTabGroup(tab)) continue;
    const shown = live.get(tab.groupId);
    if (!shown) return null;
    if (!groups.has(tab.groupId)) {
      const plan = planned.find(group => group.tabIds.some(id => before.get(id) === tab.groupId));
      const name = String(shown.title || '').trim();
      const byUser = !plan || (name && !isLockedPlanGroup(plan) && name !== plan.name);
      groups.set(tab.groupId, {
        ...(plan || { kind: 'folder' }), name: name || plan?.name || '', color: shown.color, tabIds: [], ...(byUser && { nameSource: 'user' })
      });
    }
    groups.get(tab.groupId).tabIds.push(tab.id);
  }
  return groups.size > 0 ? [...groups.values()] : null;
}

/** A window's tabs, or null for a private or empty window. Read before any store. */
async function readWindowTabs(windowId) {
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
async function offerState(offer, groupable, settings) {
  if (!groupable?.length || !offerMadeWith(offer)) return 'changed';
  if (await tabSetSignature(groupable) !== offer.signature) return 'changed';
  const { locked } = await buildLockedGroups(groupable);
  if (lockedPartitionKey(locked) !== offer.locked) return 'changed';
  if (!sameMembership(readMembership(groupable), offer.membership)) return 'changed';
  return usesPlanRequest(settings) && offer.scope === getRunScope(settings).cacheScope ? 'fits' : 'settings-changed';
}

/**
 * The click path of cloud engines and Ollama: one plan request for the pool
 * (the groupable tabs minus the locked groups), validated by enforcePlan and
 * applied once if it is back within the budget. The deadline race starts at
 * dispatch. Otherwise the local placement is applied; a plan that lands later
 * is validated against the rows it was sent with, checked against the live
 * window, stored as an offer and announced. A private window never sends a
 * request (D40). Nor is one sent with fewer than two free slots: Review Later
 * takes one as soon as a tab is left out, so no model folder would remain.
 * Nothing here sends label, naming or consolidation requests or leaves tabs
 * provisional. `latePlan.setBaseline(membership)` must be called once the local
 * result is on the strip, because the offer waits for it, and
 * `latePlan.setRecorded(timestamp)` once the run record is written.
 */
export async function groupByPlan(groupableTabs, locked, settings, {
  budget = null,
  trace = noopTrace,
  windowId = null,
  incognito = false,
  provider = settings?.provider,
  epoch = null,
  scope = null,
  cacheScope = '',
  binding = null,
  onPlanOffer = null,
  onPlanFailed = null,
  onPhase = null
} = {}) {
  const origin = epoch ?? await readResetEpoch();
  const labelScope = scope ?? labelCacheScope(settings);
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
  const memory = incognito ? null : await PlanMemory.read({ scope: labelScope });
  const enforce = json => enforcePlan(json, pool, { locked: lockedGroups, tabsById, memory, fingerprintById });

  const outcome = raced ? await raced : { state: 'skipped' };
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
    localEngine: true,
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
      local = placeLocally(pool, groupableTabs, locked, { fingerprintById, memory, table: loaded?.table });
    }
    return { ...shared, groups: local.groups, localEmbedding: local.localEmbedding };
  };
  const planMeta = (extra = {}) => ({ provider, model: requestedModel, reasoningEffort: planEffort, usage: null, latencyMs: 0, calls: modelCalls.plan, ...extra });
  const failed = (reason, base) => {
    const fallback = { ...classifyProviderFailure(reason), used: true };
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
      groups: local.groups.filter(group => isLockedPlanGroup(group) || lockedGroups.some(lockedGroup => lockedGroup.name === group.name)),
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
      localEngine: false,
      localEmbedding: null,
      planApplied: true
    };
  }

  // Late: the local result now; the plan, if it lands, is only ever offered.
  trace.mark('plan_deadline', { tabs: pool.length });
  qualityFlags.push('plan_timeout');
  const lateBase = await localBase();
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
  const none = { success: false, reason: 'none', message: 'No late grouping is waiting for this window.' };
  const tabs = await readWindowTabs(windowId);
  if (!tabs) return none;
  const offer = await PlanOfferStore.get(windowId);
  if (!offer) return none;
  const effectiveSettings = settings || await loadGroupingSettings();
  const changed = async () => {
    await PlanOfferStore.remove(offer.windowId);
    return { success: false, reason: 'changed', message: 'The window changed, so the late grouping was dropped.' };
  };
  const groupable = getGroupableTabs(tabs);
  const state = await offerState(offer, groupable, effectiveSettings);
  if (state === 'changed') return changed();
  if (state === 'settings-changed') {
    return {
      success: false,
      reason: 'settings-changed',
      message: 'The late grouping was made with other settings. Select them again to apply it.'
    };
  }
  const startedAt = performance.now();
  const epoch = offer.g;

  let groups = offer.groups.map(group => ({ ...group, tabIds: [...group.tabIds] }));
  // The person can have named a group while the answer was out: the offer takes
  // that name as a repeated cleanup would.
  const pages = await ExactResultCache.makeContext(groupable, offer.scope);
  groups = await overlayRememberedNames(groups, groupable, pages, getRunScope(effectiveSettings).labelScope);
  groups = mergeGroupsByName(await applyRenames(groups, groupable));
  groups = joinSplitViews(groups, groupable);

  // Immediately before the strip changes: the same window, then the same
  // epoch, read after the last policy read.
  const liveGroups = await readLiveGroups(offer.windowId);
  const liveTabs = await readWindowTabs(offer.windowId);
  const live = liveTabs ? getGroupableTabs(liveTabs) : null;
  if (await offerState(offer, live, effectiveSettings) !== 'fits' || await readResetEpoch() !== epoch) return changed();
  cancelPlanWork(offer.windowId);
  await forgetStrip(offer.windowId);
  const {
    created, failed, attempted, skipped, titleFailed, outcome, placedGroups, tabGroups, reviewGroupId, confirmedTabs, leftOut
  } = await placeGroups(groups, offer.windowId, {
    incognito: false,
    collapse: Boolean(effectiveSettings.collapseGroupsOnCreation),
    liveTabs,
    liveGroups
  });
  const remember = createRemember();
  const { provider } = getRunScope(effectiveSettings);
  // A late grouping is held to the group maximum; no compactness target applied,
  // no assessment ran and Apply sends nothing.
  const record = () => remember(async () => recordRun(runRecord(effectiveSettings, {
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
  if (failed > 0 || titleFailed > 0) {
    // The strip is not recorded as the applied plan. The offer now belongs to
    // the strip as it is, unless the window itself changed meanwhile.
    let offerKept = false;
    await remember(async () => {
      const now = await readWindowTabs(offer.windowId);
      if (now) await PlanOfferStore.put(offer.windowId, { ...offer, membership: readMembership(getGroupableTabs(now)) }, { epoch });
      offerKept = Boolean(await getPlanOffer(offer.windowId, { verify: true, settings: effectiveSettings }));
    });
    await record();
    const total = attempted || created + failed;
    return {
      success: false,
      reason: 'failed',
      outcome,
      message: created > 0
        ? `${created} of ${total} groups placed. ${offerKept ? 'Apply again to finish.' : 'Run cleanup again to retry.'}`
        : 'Chrome refused the late grouping, so it was not applied.',
      offerKept,
      tabsConfirmed: confirmedTabs,
      groupsCreated: created,
      groupsAttempted: total,
      groupsFailed: failed,
      groupsSkipped: skipped,
      titlesFailed: titleFailed,
      groups: placedGroups,
      windowId: offer.windowId
    };
  }
  await remember(() => PlanOfferStore.remove(offer.windowId));
  await remember(async () => {
    const { locked: liveLocked } = await buildLockedGroups(live);
    await WindowPlanStore.put(offer.windowId, {
      K: MAX_GROUPS, signature: planSignature(groups), groups,
      applied: { tabSet: await tabSetSignature(live, { titles: true }), scope: offer.scope, locked: ownersKey(ownerEntries(liveLocked)), groups },
      base: { scope: offer.scope, ...planBase(groups, await fingerprintsOf(live), liveLocked) },
      reviewGroupId,
      placements: withPages(tabGroups, await pagesOf(live))
    }, { epoch });
    await rememberStrip(offer.windowId, await stripKeyOf(live, liveLocked, offer.scope), epoch);
    await ExactResultCache.put(await ExactResultCache.makeContext(live, await exactResultScope(offer.scope, liveLocked, live)), groups, { epoch });
  });
  await record();
  return {
    success: true,
    outcome,
    source: 'plan-offer',
    message: `Applied the late grouping: ${created} groups.`,
    groupsCreated: created,
    tabsConfirmed: confirmedTabs,
    ...(remember.failed && { notRemembered: true }),
    totalTabs: live.length,
    strategy: 'task',
    provider,
    groups: placedGroups,
    windowId: offer.windowId,
    incognito: false
  };
}

/**
 * C4 (part): an exact-cache hit keeps its membership but takes the user
 * renames PlanMemory learned since it was stored: a cached group whose tabs'
 * fingerprints cover a rename's tabs takes that name and colour, matched as a
 * set (transferNames' 'set' rule), unless another group already holds the
 * name. No model call.
 */
async function overlayRememberedNames(groups, tabs, context = null, scope = null) {
  const memory = await PlanMemory.read({ scope });
  const userMemory = { names: memory.names.filter(record => record?.s === 'user') };
  if (userMemory.names.length === 0) return groups;
  const tabsById = new Map(tabs.map(tab => [tab.id, tab]));
  const fingerprintById = new Map((context?.entries || []).map(entry => [entry.tab.id, entry.fingerprint]));
  return transferNames(groups, userMemory, { tabsById, fingerprintById, userMatch: 'set' });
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
  const pending = { latePlan: null, budget: null };
  try {
    return await groupWindow(windowId, effectiveSettings, totalMs, { fresh, onPlanOffer, onPlanFailed, onPhase, pending });
  } catch (err) {
    // Tabs already closed stay reported when a later step fails.
    if (pending.duplicatesClosed > 0 && err && typeof err === 'object') err.duplicateTabsClosed = pending.duplicatesClosed;
    throw err;
  } finally {
    pending.budget?.dispose();
    // Whatever threw after the deadline, the late plan is settled: no window stays pending.
    pending.latePlan?.setBaseline(null);
    pending.latePlan?.setRecorded(null);
  }
}

async function groupWindow(windowId, settings, budgetMs, { fresh = false, onPlanOffer = null, onPlanFailed = null, onPhase = null, pending = {} } = {}) {
  const epoch = await readResetEpoch();
  const runStartedAt = performance.now();
  // 1. Resolve and lock explicit target window
  let targetWindowId = windowId;
  if (targetWindowId == null) {
    const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    targetWindowId = activeTab?.windowId;
  }

  const allTabs = await chrome.tabs.query(targetWindowId == null ? { currentWindow: true } : { windowId: targetWindowId });
  if (!allTabs || allTabs.length === 0) {
    return {
      success: false,
      message: 'No tabs found in target window',
      groupsCreated: 0,
      totalTabs: 0
    };
  }

  const resolvedWindowId = allTabs[0].windowId;
  const isIncognitoWindow = Boolean(allTabs[0].incognito);

  // Enforce single window & matching incognito boundary
  const boundedTabs = allTabs.filter(t => t.windowId === resolvedWindowId && Boolean(t.incognito) === isIncognitoWindow);
  // Incognito runs record nothing, not even development traces.
  const trace = isIncognitoWindow ? noopTrace : createTrace({ tabsInWindow: boundedTabs.length });
  trace.mark('start');
  onPhase?.({ phase: 'duplicates', incognito: isIncognitoWindow });
  // One editor, so one wait for a tab drag, for everything this click changes.
  const edit = createStripEditor();
  const { closed: duplicateTabsClosed, refused: duplicateTabsRefused } = await eliminateDuplicateTabs(boundedTabs, resolvedWindowId, edit);
  pending.duplicatesClosed = duplicateTabsClosed;
  const budget = createClickBudget(budgetMs);
  pending.budget = budget;
  trace.mark('duplicates_closed', { closed: duplicateTabsClosed });

  // Refresh after closing duplicates so AI, learning, and grouping see only
  // the canonical copies and current tab state.
  const tabsAfterDeduplication = await chrome.tabs.query({ windowId: resolvedWindowId });
  const groupableTabs = getGroupableTabs(
    tabsAfterDeduplication.filter(t => Boolean(t.incognito) === isIncognitoWindow)
  );

  const remember = createRemember();
  // A run that closed duplicates and changed no group is a run the person may
  // ask about later, so it is recorded too.
  const recordClosuresOnly = async () => {
    if (duplicateTabsClosed === 0 || isIncognitoWindow) return {};
    await remember(async () => recordRun(runRecord(settings, {
      source: 'duplicates-only',
      outcome: 'complete',
      duplicateTabsClosed,
      latencyMs: Math.round(performance.now() - runStartedAt)
    })));
    return remember.failed ? { notRemembered: true } : {};
  };

  if (groupableTabs.length <= 1) {
    return {
      ...await recordClosuresOnly(),
      success: true,
      message: 'Not enough tabs to group (minimum 2 unpinned tabs required)',
      groupsCreated: 0,
      totalTabs: groupableTabs.length,
      duplicateTabsClosed,
      duplicateTabsRefused,
      outcome: duplicateTabsClosed > 0 ? 'complete' : 'unchanged'
    };
  }

  onPhase?.({ phase: 'planning' });
  const savedSettings = settings || await loadGroupingSettings();
  // A private window never sends anything: every engine runs as Offline smart
  // mode there, so no tab data leaves the browser (D40).
  const effectiveSettings = isIncognitoWindow ? { ...savedSettings, provider: 'offline' } : savedSettings;
  let fallbackUsed = false;
  let fallbackReason = null;
  let fallbackCode = null;
  let resultSource = 'unknown';
  let aiMeta = null;
  let qualityIssues = [];
  let qualityCodes = [];
  let qualityValues = {};
  let qualityAssessed = false;
  let deadlineHit = false;
  let modelCalls = {};
  let planForStore = null;
  let exactCacheToWrite = null;
  let planApplied = false;
  let planReviewOnly = false;
  let unplacedTabIds = [];
  let latePlan = null;
  let binding = null;
  let localEmbedding = null;
  let fingerprints = null;
  let pages = new Map();
  let storedPlan = null;
  let storedApplied = null;
  let storedBase = null;
  let upkeep = null;

  if (!isIncognitoWindow) await LearningCache.ensureSchema();
  const { provider, requestedModel, groupingStrategy, effectiveReasoningEffort, cacheScope, labelScope } = getRunScope(effectiveSettings);
  const n = groupableTabs.length;
  const ceiling = groupCeiling(n);
  const planEngine = usesPlanRequest(effectiveSettings);
  const planEffort = planEngine ? planReasoningEffort(provider, requestedModel) : null;

  trace.mark('settings_ready', { groupable: n, provider, strategy: groupingStrategy, ceiling });

  let finalGroups = [];

  // C3: explicit rules, then Socials, stay exactly as they are.
  const { locked } = await buildLockedGroups(groupableTabs, { incognito: isIncognitoWindow });
  const stripKey = isIncognitoWindow ? null : await stripKeyOf(groupableTabs, locked, cacheScope);
  // Tabs the person moved between the groups of the last cleanup stay there.
  const kept = stripKey && !fresh ? await groupsKeptByHand(resolvedWindowId, stripKey, groupableTabs, epoch) : null;
  let exactScope = null;

  if (kept && groupingStrategy === 'site') {
    finalGroups = kept;
    resultSource = 'kept-changes';
  } else if (groupingStrategy === 'site') {
    finalGroups = clusterTabsBySite(groupableTabs);
    resultSource = 'site-category';

    let explicitGroups = [];
    if (!isIncognitoWindow) {
      finalGroups = await LearningCache.applyGroupPreferences(finalGroups, groupableTabs);
      ({ matchedGroups: explicitGroups } = await LearningCache.classifyExplicit(groupableTabs));
      finalGroups = mergeExplicitGroups(finalGroups, explicitGroups);
    }
    if (APPLY_CEILING_TO_SITE_MODE) {
      const tabsById = new Map(groupableTabs.map(tab => [tab.id, tab]));
      finalGroups = enforceGroupCeiling(finalGroups, {
        ceiling,
        protectedNames: explicitGroups.map(group => group.name),
        dominantOf: group => categoryFromSite(tabsById.get(group.tabIds?.[0])?.url)
      });
    }
    finalGroups = joinSplitViews(finalGroups, groupableTabs);
  } else {
    const lockedNames = locked.map(group => group.name);

    const leaveStrip = async (source, message, extra = {}) => ({
      ...await recordClosuresOnly(),
      success: true,
      message,
      groupsCreated: 0,
      totalTabs: n,
      duplicateTabsClosed,
      duplicateTabsRefused,
      outcome: duplicateTabsClosed > 0 ? 'complete' : 'unchanged',
      strategy: groupingStrategy,
      provider,
      source,
      planEngine: true,
      fallbackUsed: false,
      fallbackReason: null,
      fallbackCode: null,
      groups: [],
      qualityFlags: [],
      qualityCodes: [],
      deadlineHit: false,
      windowId: resolvedWindowId,
      incognito: false,
      ...extra
    });

    if (planEngine && !isIncognitoWindow) {
      binding = await planBinding(groupableTabs, locked, cacheScope);
      fingerprints = await fingerprintsOf(groupableTabs);
      pages = await pagesOf(groupableTabs);
      storedPlan = await WindowPlanStore.get(resolvedWindowId);
      storedApplied = storedPlan?.applied || null;
      // The last model plan for this engine scope, whatever has been applied since.
      storedBase = storedPlan?.base?.scope === binding.scope ? storedPlan.base : null;
    }

    // A late plan waiting for this unchanged window: leave the strip as it
    // is and send nothing; the popup offers the plan. This comes before any
    // stored result, because a result older than the request can still exist.
    const offer = binding ? await PlanOfferStore.get(resolvedWindowId) : null;
    const offerNow = offer ? await offerState(offer, groupableTabs, effectiveSettings) : null;
    if (offerNow === 'fits' && !fresh) {
      trace.mark('plan_offer_pending');
      return leaveStrip('plan-offer-pending', 'A late grouping for this window is waiting. Apply it from the popup.', { planOffer: true });
    }
    // The request for this tab set already missed its click's deadline: it
    // is not sent again, and its answer will only be offered.
    const late = binding ? latePlans.get(resolvedWindowId) : null;
    if (late && late.key === binding.key) {
      late.membership = readMembership(groupableTabs);
      trace.mark('plan_still_pending');
      return leaveStrip('plan-pending', 'The model is still answering for this window. Its grouping will be offered here.', { planPending: true });
    }

    if (kept) {
      finalGroups = kept;
      resultSource = 'kept-changes';
    }

    // C4: an unchanged window reuses its whole result.
    let exactCacheContext = null;
    if (!isIncognitoWindow) exactScope = await exactResultScope(cacheScope, locked, groupableTabs);
    if (exactScope && !kept && !fresh) {
      const cached = await ExactResultCache.get(groupableTabs, exactScope);
      exactCacheContext = cached.context;
      if (cached.groups?.length) {
        finalGroups = await overlayRememberedNames(cached.groups, groupableTabs, cached.context, labelScope);
        resultSource = 'exact-cache';
      }
    }

    // C4 for plan engines: the plan applied to this unchanged window (a model
    // plan or its upkeep), when the exact cache has aged out or a rename
    // cleared it. Other local results carry no binding and are never reused here.
    if (finalGroups.length === 0 && binding && !fresh) {
      const applied = storedApplied;
      if (applied && applied.tabSet === binding.tabSet && applied.scope === binding.scope && applied.locked === binding.owners) {
        const copies = applied.groups.map(group => ({ ...group, tabIds: [...group.tabIds] }));
        finalGroups = await overlayRememberedNames(copies, groupableTabs, exactCacheContext, labelScope);
        resultSource = 'stored-plan';
      }
    }

    if (finalGroups.length === 0 && binding) {
      // An offer or a request for the window as it was before.
      if (offerNow === 'changed') await PlanOfferStore.remove(resolvedWindowId);
      if (late) cancelPlanWork(resolvedWindowId);

      // Upkeep: few new tabs since the last model plan for this engine scope
      // are attached locally, and no request is sent.
      if (storedBase && !fresh) {
        const memory = await PlanMemory.read({ scope: labelScope });
        const appliedIds = new Set((storedApplied?.groups || []).flatMap(group => group.tabIds || []));
        // Rules can change after a plan: only tabs whose owner changed since move.
        const previousOwners = readOwners(storedApplied?.locked);
        const ownedBefore = new Set(previousOwners.flatMap(entry => entry[2]));
        const known = new Set([...appliedIds, ...ownedBefore, ...storedBase.tabs.map(([id]) => id)]);
        const { moves, updates } = ownerChanges(previousOwners, readOwners(binding.owners), known, new Set(groupableTabs.map(tab => tab.id)));
        const placedIds = new Set([...appliedIds].filter(id => !moves.has(id)));
        upkeep = planUpkeep(storedBase, groupableTabs, locked, { fingerprints, memory, appliedIds: placedIds });
        if (upkeep) {
          finalGroups = upkeep.groups;
          unplacedTabIds = upkeep.unplaced;
          // The tabs this click places: new tabs, rule or Socials tabs the
          // last applied result did not place, and tabs a rule now claims.
          const lockedNew = locked.flatMap(group => group.tabIds || [])
            .filter(id => moves.get(id) === null || (!appliedIds.has(id) && !ownedBefore.has(id)));
          Object.assign(upkeep, { moves, updates, previousOwners });
          // A new tab the last result already placed is not placed again (the
          // user may have dragged it out); while it is in a group it still counts
          // as new against the base.
          // One that moved to another page since is found by placeUpkeepOnStrip.
          upkeep.newIds = [...new Set([...upkeep.freshIds.filter(id => !appliedIds.has(id)), ...lockedNew])];
          resultSource = 'plan-upkeep';
          trace.mark('plan_upkeep', { fresh: upkeep.fresh, attached: upkeep.attached, review: upkeep.review });
        }
      }
    }

    let localEngine = false;
    if (finalGroups.length === 0) {
      const options = {
        budget,
        trace,
        windowId: resolvedWindowId,
        incognito: isIncognitoWindow,
        provider,
        epoch
      };
      const outcome = planEngine
        ? await groupByPlan(groupableTabs, locked, effectiveSettings, { ...options, scope: labelScope, cacheScope, binding, onPlanOffer, onPlanFailed, onPhase })
        : await groupOffline(groupableTabs, locked, effectiveSettings, options);
      planApplied = Boolean(outcome.planApplied);
      localEngine = Boolean(outcome.localEngine);
      finalGroups = outcome.groups;
      resultSource = outcome.source;
      aiMeta = outcome.meta;
      deadlineHit = outcome.deadlineHit;
      modelCalls = outcome.modelCalls;
      fallbackCode = outcome.fallbackCode;
      fallbackUsed = outcome.fallbackUsed;
      fallbackReason = outcome.fallbackReason;
      qualityIssues = [...outcome.qualityFlags];
      planReviewOnly = Boolean(outcome.planReviewOnly);
      unplacedTabIds = outcome.unplacedTabIds || [];
      latePlan = outcome.latePlan || null;
      pending.latePlan = latePlan;
      localEmbedding = outcome.localEmbedding || null;
      if (fallbackUsed) console.warn(`[Foldnex] AI provider failed (${fallbackCode}); placed tabs locally.`);
    }

    // C10: exact-cohort renames, then the ceiling as a safety net on every
    // source. Groups kept as the person left them already show their names.
    if (!isIncognitoWindow && !kept) finalGroups = await applyRenames(finalGroups, groupableTabs);
    // A stored plan holds the strip as the last click left it, so groups the
    // user made or named there are not merged when it is replayed.
    if (!kept) finalGroups = mergeGroupsByName(finalGroups, { keepUserGroups: resultSource === 'stored-plan' });
    // A model plan keeps the measured policy: MAX_GROUPS in total is its only
    // cap, so the compactness target does not apply to it or its cached copy.
    const keepsPlan = planEngine && (planApplied || ['exact-cache', 'stored-plan', 'plan-upkeep', 'kept-changes'].includes(resultSource));
    // The local engine's result keeps its measured policy too (clusters within
    // MAX_GROUPS), as does an offline result served from the exact cache.
    const keepsPolicy = keepsPlan || localEngine || kept || (provider === 'offline' && resultSource === 'exact-cache');
    if (!keepsPolicy) finalGroups = enforceGroupCeiling(finalGroups, { ceiling, protectedNames: lockedNames });
    finalGroups = joinSplitViews(finalGroups, groupableTabs);
    // A tab with no slot of its own can have a place beside its other half.
    const placedIds = new Set(finalGroups.flatMap(group => group.tabIds));
    unplacedTabIds = unplacedTabIds.filter(id => !placedIds.has(id));

    const quality = assessGroupingQuality(finalGroups, groupableTabs);
    // Fixed codes only: the descriptions name groups, so they are never kept.
    qualityIssues = [...new Set([...qualityIssues, ...quality.codes])];
    qualityValues = quality.values;
    qualityCodes = quality.codes;
    qualityAssessed = true;
    // In a kept strip, a tab without a group that the plan does not know has not
    // found a slot yet, so later clicks go on trying to place it.
    const knownPages = new Map(storedBase?.tabs);
    const waiting = kept && fingerprints
      ? groupableTabs.filter(tab => !inTabGroup(tab) && knownPages.get(tab.id) !== fingerprints.get(tab.id).slice(0, DIGEST_CHARS)).map(tab => tab.id)
      : [];
    planForStore = {
      K: keepsPolicy ? MAX_GROUPS : ceiling,
      signature: planSignature(finalGroups),
      groups: finalGroups,
      // Only an applied model plan, or its upkeep, may be reused for its
      // unchanged window. Upkeep keeps counting against the last model plan.
      applied: keepsPlan && binding ? {
        tabSet: binding.tabSet,
        scope: binding.scope,
        locked: binding.owners,
        groups: finalGroups
      } : null,
      // The last model plan for this engine scope survives a failed, late or
      // review-only click; a click on another scope or engine ends it. New
      // tabs then join the groups as the person has them.
      base: binding && planEngine && (planApplied || resultSource === 'exact-cache' || (kept && storedBase))
        ? { scope: binding.scope, ...planBase(finalGroups, fingerprints, locked, waiting) }
        : storedBase
    };

    // C12 (part): the exact cache holds only final results.
    // A plan engine caches only an applied plan, never its local stand-in, and a
    // result made without the word table is not kept: the next click may read it.
    // Groups the person rearranged replace the result they started from.
    const cacheable = resultSource !== 'exact-cache'
      && (!planEngine || planApplied || kept)
      && !fallbackUsed
      && !fallbackCode
      && !deadlineHit
      && !qualityIssues.includes('table_unavailable');
    if (!isIncognitoWindow && cacheable) {
      exactCacheToWrite = exactCacheContext || await ExactResultCache.makeContext(groupableTabs, exactScope);
    }
  }

  trace.mark('groups_ready', { groups: finalGroups.length, source: resultSource });
  // Reuse (an exact or stored result, or upkeep) is told apart from fresh planning.
  if (!kept) onPhase?.({ phase: 'placing', ...(['exact-cache', 'stored-plan', 'plan-upkeep'].includes(resultSource) ? { reuse: resultSource } : {}) });

  let groupsCreatedCount = 0;
  let plannedGroups = null;
  // What Chrome confirmed: counts for the result, the run record and the badge.
  // Groups kept as the person left them are all on the strip.
  let placement = {
    attempted: 0, failed: 0, skipped: 0, titleFailed: 0, leftOut: 0, ungroupFailed: 0, placedGroups: null,
    confirmedTabs: kept ? kept.reduce((sum, group) => sum + group.tabIds.length, 0) : 0
  };
  let onStrip = null;
  try {
    if (!kept && stripKey) await forgetStrip(resolvedWindowId);
    // Upkeep works on the strip as it is unless the strip has no group at all,
    // or no applied plan is stored: then the strip does not hold the whole plan
    // (Chrome refused part of it, or a local result replaced it), and all of it
    // is placed.
    onStrip = upkeep && storedApplied ? await placeUpkeepOnStrip(finalGroups, upkeep.newIds, resolvedWindowId, {
      reviewGroupId: storedPlan?.reviewGroupId,
      placements: storedPlan?.placements,
      pages,
      moves: upkeep.moves,
      updates: upkeep.updates,
      collapse: Boolean(effectiveSettings.collapseGroupsOnCreation),
      edit
    }) : null;
    if (onStrip) {
      groupsCreatedCount = onStrip.created;
      finalGroups = onStrip.groups;
      const { attempted, failed, titleFailed, confirmedTabs } = onStrip;
      placement = { ...placement, attempted, failed, titleFailed, confirmedTabs };
      upkeep.unplaced = [...upkeep.unplaced, ...onStrip.unplaced, ...onStrip.stale];
      // A tab with no slot in its rule's group can still be in the group it was in.
      const groupedIds = new Set(finalGroups.flatMap(group => group.tabIds));
      unplacedTabIds = [...new Set([...unplacedTabIds, ...onStrip.unplaced])].filter(id => !groupedIds.has(id));
      upkeep = { ...upkeep, attached: onStrip.attached, review: onStrip.review };
      if (planForStore) {
        planForStore.groups = finalGroups;
        planForStore.signature = planSignature(finalGroups);
        if (planForStore.applied) planForStore.applied.groups = finalGroups;
        planForStore.reviewGroupId = onStrip.reviewGroupId;
        planForStore.placements = onStrip.placements;
        // A tab the last result had in a group and that has none now was taken
        // out by the person: known from here on, or a later click, which no
        // longer finds it in that result, would take it for a new tab.
        const lockedIds = new Set(locked.flatMap(group => group.tabIds || []));
        const takenOut = storedApplied.groups.flatMap(group => group.tabIds || [])
          .filter(id => fingerprints.has(id) && !groupedIds.has(id) && !lockedIds.has(id));
        planForStore.base = {
          ...storedBase,
          tabs: [...new Map([...storedBase.tabs, ...takenOut.map(id => [id, fingerprints.get(id).slice(0, DIGEST_CHARS)])])]
        };
      }
    } else if (kept) {
      if (planForStore) {
        // A tab the person moved is no longer where Foldnex put it.
        const groupOf = new Map(readMembership(groupableTabs));
        planForStore.reviewGroupId = storedPlan?.reviewGroupId;
        planForStore.placements = (storedPlan?.placements || []).filter(([id, groupId]) => groupOf.get(id) === groupId);
      }
    } else {
      const placed = await placeGroups(finalGroups, resolvedWindowId, {
        incognito: isIncognitoWindow,
        collapse: Boolean(effectiveSettings.collapseGroupsOnCreation),
        edit
      });
      groupsCreatedCount = placed.created;
      placement = { ...placement, ...placed };
      if (planForStore) {
        planForStore.reviewGroupId = placed.reviewGroupId;
        // A replayed plan can hold tabs the user grouped: only those Foldnex
        // had placed stay its placements, for the page each was placed for.
        planForStore.placements = withPages(placed.tabGroups, resultSource === 'stored-plan'
          ? new Map((storedPlan?.placements || []).map(([id, , ...page]) => [id, page]))
          : pages);
      }
      // An incomplete placement shows the groups that exist, not the plan.
      if (placed.failed > 0 || placed.titleFailed > 0) {
        plannedGroups = finalGroups;
        finalGroups = placed.placedGroups;
      }
    }
    if (upkeep && planForStore?.applied) {
      // A tab that could not join its owner's group keeps its earlier owner on
      // record, so the next click tries again.
      const waiting = new Set(upkeep.unplaced);
      planForStore.applied.locked = ownersKey([
        ...readOwners(planForStore.applied.locked).map(([name, color, ids]) => [name, color, ids.filter(id => !waiting.has(id))]),
        ...upkeep.previousOwners.map(([name, color, ids]) => [name, color, ids.filter(id => waiting.has(id))])
      ]);
    }
    // Tabs reported as ungrouped (no free slot) leave any group they were in;
    // upkeep never takes a tab out of a group.
    if (unplacedTabIds.length > 0 && !upkeep) placement.ungroupFailed = await ungroupTabs(unplacedTabIds, resolvedWindowId, edit);
    // A late plan's offer is checked against the membership the local result left.
    if (latePlan) {
      const placed = await chrome.tabs.query({ windowId: resolvedWindowId });
      latePlan.setBaseline(readMembership(getGroupableTabs(placed.filter(tab => !tab.incognito))));
    }
  } finally {
    latePlan?.setBaseline(null);
  }
  trace.mark('groups_applied', { created: groupsCreatedCount });
  const upkeepFailed = onStrip?.refused.length ?? 0;
  // An incomplete placement is never stored or cached as the applied plan.
  const incomplete = upkeepFailed > 0 || placement.failed > 0 || placement.titleFailed > 0 || placement.ungroupFailed > 0;
  const outcome = onStrip && incomplete
    // Upkeep keeps the other groups: it failed only when no new tab found a place.
    ? (upkeepFailed > 0 && groupsCreatedCount + upkeep.attached + upkeep.review === 0 ? 'failed' : 'partial')
    : placement.attempted === 0 && !incomplete
    ? (groupsCreatedCount > 0 || upkeep || (kept && duplicateTabsClosed > 0) ? 'complete' : 'unchanged')
    : changeOutcome({
      attempted: placement.attempted,
      confirmed: groupsCreatedCount,
      failed: placement.failed + placement.ungroupFailed,
      issues: placement.titleFailed
    });
  if (incomplete) {
    exactCacheToWrite = null;
    if (onStrip) {
      // The strip still holds the applied plan, with the groups as the person
      // has them, so it stays the plan that upkeep works on. With no tab set of
      // its own it is not replayed for this window, and the next click tries
      // the refused tabs again.
      if (upkeepFailed > 0) planForStore.applied.tabSet = '';
    } else if (planForStore) {
      planForStore.applied = null;
      planForStore.groups = finalGroups;
      planForStore.signature = planSignature(finalGroups);
    }
  }

  // C12: persist after the strip is regrouped.
  if (!isIncognitoWindow && groupingStrategy === 'task') {
    if (planForStore) await remember(() => WindowPlanStore.put(resolvedWindowId, planForStore, { epoch }));
    if (exactCacheToWrite) await remember(() => ExactResultCache.put(exactCacheToWrite, finalGroups, { epoch }));
    else if (fresh && incomplete && exactScope) {
      // The next click finishes the new groups instead of bringing back the
      // earlier result, so an empty one takes its place.
      await remember(async () => ExactResultCache.put(await ExactResultCache.makeContext(groupableTabs, exactScope), [], { epoch }));
    }
    if (planApplied && !incomplete) {
      // This window took a plan: an offer or request from an earlier late click is stale.
      cancelPlanWork(resolvedWindowId);
      await remember(() => PlanOfferStore.remove(resolvedWindowId));
    }
  }

  // The strip now shows By site category's groups, so no model plan is on it to keep.
  if (!isIncognitoWindow && groupingStrategy === 'site' && groupsCreatedCount > 0) {
    await remember(() => WindowPlanStore.remove(resolvedWindowId));
  }

  // Only a finished result of the selected engine is compared with the strip
  // next time. After a refusal the difference would not be the person's, a
  // local stand-in gives way to the model's plan, and a tab that waits for a
  // place in its rule's group is tried again.
  const ownerWaits = Boolean(upkeep && planForStore?.applied) && planForStore.applied.locked !== binding.owners;
  if (stripKey && !incomplete && !fallbackUsed && !deadlineHit && !planReviewOnly && !ownerWaits) {
    await rememberStrip(resolvedWindowId, stripKey, epoch, { byHand: Boolean(kept) });
  }

  // Tabs with no group: those no slot was left for, and those Chrome refused.
  const tabsUnplaced = unplacedTabIds.length + placement.leftOut;
  if (!isIncognitoWindow) {
    const modelWork = Object.values(modelCalls).some(count => count > 0);
    // A plan request reports the effort it sent, which ignores the saved one.
    const recordedReasoningEffort = !usesCloudEngine(effectiveSettings) || !modelWork ? null
      : planEngine ? aiMeta?.reasoningEffort ?? planEffort
        : aiMeta?.reasoningEffort || effectiveReasoningEffort;
    await remember(async () => {
      const record = runRecord(effectiveSettings, {
        meta: aiMeta,
        source: resultSource,
        outcome,
        reasoningEffort: recordedReasoningEffort,
        groupsCreated: groupsCreatedCount,
        groupsAttempted: placement.attempted,
        tabsGrouped: placement.confirmedTabs,
        tabsUnplaced,
        duplicateTabsClosed,
        latencyMs: Math.round(performance.now() - runStartedAt),
        modelCalls,
        qualityAssessed,
        qualityFlags: qualityIssues,
        qualityValues,
        // By site category enforces no ceiling, so none is recorded for it.
        groupCeiling: groupingStrategy === 'site' && !APPLY_CEILING_TO_SITE_MODE ? null : ceiling,
        groupLimit: groupingStrategy === 'site' ? null : MAX_GROUPS,
        fallbackCode,
        fallbackDetail: fallbackReason
      });
      await recordRun(record);
      latePlan?.setRecorded(record.timestamp);
    });
  }

  const grouped = placement.confirmedTabs;
  const shortfall = onStrip && incomplete
    ? `${upkeepFailed > 0
      ? `${upkeepFailed} new ${upkeepFailed === 1 ? 'tab' : 'tabs'} could not be added`
      : 'Chrome refused the name or colour of a group'}; the other groups were kept. Run cleanup again to retry.`
    : incomplete
    ? `Chrome applied only part of the grouping: ${groupsCreatedCount} of ${placement.attempted || groupsCreatedCount} groups placed${placement.ungroupFailed > 0 ? `; ${placement.ungroupFailed} unplaced tabs could not be ungrouped` : ''}. Run cleanup again to retry.`
    : null;
  return {
    success: true,
    outcome,
    groupsAttempted: placement.attempted,
    groupsFailed: placement.failed,
    groupsSkipped: placement.skipped,
    titlesFailed: placement.titleFailed,
    tabsConfirmed: grouped,
    upkeepFailed,
    ungroupFailed: placement.ungroupFailed,
    ...(remember.failed && { notRemembered: true }),
    fallbackUsed,
    fallbackReason,
    fallbackCode,
    message: shortfall || (kept
      ? 'Kept your changes to the groups.'
      : groupingStrategy === 'site'
      ? `Organized ${grouped} tabs into ${groupsCreatedCount} groups by site category.`
      : planReviewOnly
        ? `Organized ${grouped} tabs into ${groupsCreatedCount} groups locally; the model put every tab in Review Later.`
      : upkeep
        ? `Kept the model's groups for ${n} tabs${upkeep.attached > 0 ? ` and added ${upkeep.attached} new ${upkeep.attached === 1 ? 'tab' : 'tabs'} to existing groups` : ''}; no request sent.`
      : fallbackUsed && fallbackCode === 'permission' && Object.values(modelCalls).some(count => count > 0)
        ? `Organized ${grouped} tabs into ${groupsCreatedCount} groups locally; access to ${PROVIDER_CATALOG[provider]?.name || 'the engine'} was withdrawn while the request was running, so it may already have been sent. Allow it in Settings to use it again.`
      : fallbackUsed && fallbackCode === 'permission'
        ? `Organized ${grouped} tabs into ${groupsCreatedCount} groups locally; nothing was sent because access to ${PROVIDER_CATALOG[provider]?.name || 'the engine'} is not allowed. Allow it in Settings.`
      : fallbackUsed
        ? `Organized ${grouped} tabs into ${groupsCreatedCount} groups using Offline Smart Mode (AI unavailable/blocked).`
        : `Successfully organized ${grouped} tabs into ${groupsCreatedCount} groups!`),
    groupsCreated: groupsCreatedCount,
    totalTabs: n,
    duplicateTabsClosed,
    duplicateTabsRefused,
    strategy: groupingStrategy,
    provider,
    source: resultSource,
    model: groupingStrategy === 'task' ? aiMeta?.model || requestedModel : null,
    reasoningEffort: resultSource === 'cloud-plan' ? aiMeta?.reasoningEffort ?? planEffort : null,
    reasoningTokens: Number.isFinite(aiMeta?.usage?.reasoningTokens) ? aiMeta.usage.reasoningTokens : null,
    qualityFlags: qualityIssues,
    qualityCodes,
    groups: placement.placedGroups || finalGroups,
    plannedGroups: incomplete ? plannedGroups || finalGroups : undefined,
    groupCeiling: groupingStrategy === 'site' && !APPLY_CEILING_TO_SITE_MODE ? null : ceiling,
    deadlineHit,
    planPending: resultSource === 'plan-pending',
    planReviewOnly,
    unplacedTabIds,
    unplacedTabs: unplacedTabIds.length,
    planEngine,
    localEmbedding,
    upkeepAttached: upkeep ? upkeep.attached : 0,
    upkeepReview: upkeep ? upkeep.review : 0,
    windowId: resolvedWindowId,
    incognito: isIncognitoWindow
  };
}

/**
 * The outcome of a change Chrome may only part-complete. 'unchanged': nothing
 * was attempted; 'complete': everything attempted is confirmed; 'partial':
 * some of it is confirmed and some refused; 'failed': nothing attempted took.
 * A vanished or newly pinned tab is skipped, not failed.
 */
export function changeOutcome({ attempted = 0, confirmed = 0, failed = 0, issues = 0 } = {}) {
  if ((attempted === 0 && failed === 0) || (confirmed === 0 && failed === 0 && issues === 0)) return 'unchanged';
  if (failed === 0 && issues === 0) return 'complete';
  return confirmed > 0 ? 'partial' : 'failed';
}

/** The window's tab groups as Chrome lists them, or none when they cannot be read. */
async function readLiveGroups(windowId) {
  try {
    return await chrome.tabGroups.query({ windowId }) || [];
  } catch {
    return [];
  }
}

/**
 * The live group each planned group keeps: the one that already holds more
 * than half of its live tabs, and not more tabs that no planned group takes:
 * those would go under the new name. The largest overlap chooses first and a
 * live group serves one planned group. Returns Map<planned group, live group>.
 */
function matchLiveGroups(groups, liveTabMap, liveGroups) {
  const liveById = new Map(liveGroups.map(group => [group.id, group]));
  const planned = new Set(groups.flatMap(group => group.tabIds || []));
  const strays = new Map();
  for (const tab of liveTabMap.values()) {
    if (!planned.has(tab.id)) strays.set(tab.groupId, (strays.get(tab.groupId) || 0) + 1);
  }
  const pairs = [];
  groups.forEach((group, index) => {
    const ids = (group.tabIds || []).filter(id => liveTabMap.has(id));
    const held = new Map();
    for (const id of ids) {
      const { groupId } = liveTabMap.get(id);
      if (liveById.has(groupId)) held.set(groupId, (held.get(groupId) || 0) + 1);
    }
    for (const [liveId, overlap] of held) {
      if (overlap * 2 > ids.length && overlap > (strays.get(liveId) || 0)) pairs.push({ group, index, liveId, overlap });
    }
  });
  pairs.sort((a, b) => b.overlap - a.overlap || a.index - b.index);
  const kept = new Map();
  const used = new Set();
  for (const { group, liveId } of pairs) {
    if (used.has(liveId)) continue;
    kept.set(group, liveById.get(liveId));
    used.add(liveId);
  }
  return kept;
}

/**
 * applyGroupsToWindow's work. A planned group whose tabs are mostly in one
 * live group keeps that group, and its collapsed state, and only the missing
 * tabs join it; any other is created. `created` counts both.
 * A group is attempted when it still has a live, unpinned tab. It is failed
 * when Chrome refused it and its retry, or when its title and colour were
 * refused (it exists, untitled: `titleFailed`). Groups whose tabs all vanished
 * or were pinned meanwhile are skipped. After any trouble the window is read
 * again, so `created`, `confirmedTabs` and `placedGroups` describe the strip as
 * Chrome holds it, not what was requested, and `leftOut` counts the planned
 * tabs that are still open without their group.
 * `liveTabs` is a snapshot the caller has just verified, with the `liveGroups`
 * it read before it; otherwise the window is read here. No `liveGroups` at all
 * ([]) makes every group a new one.
 * With `collapse`, a new group is collapsed unless it holds the active tab:
 * Chrome would leave the page the person is reading for another one.
 * `edit` is the operation's createStripEditor(); `keep` is a further check a
 * tab must pass when it is read again just before it is grouped.
 */
async function placeGroups(finalGroups, windowId, {
  incognito = false, collapse = false, liveTabs = null, liveGroups = null, edit = createStripEditor(), keep = () => true
} = {}) {
  // Tab strip ordering & anti-thrashing
  const currentLiveGroups = liveGroups || await readLiveGroups(windowId);
  // Re-verify current live tabs to prevent "No tab with id" errors during async gap
  const currentLiveTabs = liveTabs || await chrome.tabs.query({ windowId: windowId });
  const liveTabMap = new Map(currentLiveTabs.filter(t => !t.pinned).map(t => [t.id, t]));
  const tabIndexMap = new Map(currentLiveTabs.map(t => [t.id, t.index]));

  // Sort tabIds within each group to preserve natural left-to-right order
  for (const grp of finalGroups) {
    grp.tabIds.sort((a, b) => (tabIndexMap.get(a) ?? 0) - (tabIndexMap.get(b) ?? 0));
  }

  // Sort groups by their leftmost tab index so groups form sequentially from left to right
  finalGroups.sort((g1, g2) => {
    const minA = g1.tabIds.length > 0 ? Math.min(...g1.tabIds.map(id => tabIndexMap.get(id) ?? Infinity)) : Infinity;
    const minB = g2.tabIds.length > 0 ? Math.min(...g2.tabIds.map(id => tabIndexMap.get(id) ?? Infinity)) : Infinity;
    return minA - minB;
  });

  // Step 4: Apply groups to Chrome Tab Strip
  const keptGroups = matchLiveGroups(finalGroups, liveTabMap, currentLiveGroups);
  let attempted = 0;
  let groupsFailed = 0;
  let skipped = 0;
  let titleFailed = 0;
  let lastAssignedColor = null;
  const made = [];

  for (let i = 0; i < finalGroups.length; i++) {
    const grp = finalGroups[i];
    if (!grp.tabIds || grp.tabIds.length === 0) continue;

    // Filter tabIds to only those that currently exist and are unpinned
    const validTabIds = grp.tabIds.filter(id => liveTabMap.has(id));
    if (validTabIds.length === 0) {
      skipped++;
      continue;
    }

    // Color fallback: ensure valid Chrome color and prevent adjacent duplicate colors
    let assignedColor = grp.color;
    if (!assignedColor || !CHROME_GROUP_COLORS.includes(assignedColor)) {
      assignedColor = CHROME_GROUP_COLORS[i % CHROME_GROUP_COLORS.length];
    }
    // Rotation applies to automatic colours only; a deliberate colour is kept
    // even beside an identical neighbour.
    if (i > 0 && assignedColor === lastAssignedColor && !hasExplicitColor(grp)) {
      const nextColorIdx = (CHROME_GROUP_COLORS.indexOf(assignedColor) + 1) % CHROME_GROUP_COLORS.length;
      assignedColor = CHROME_GROUP_COLORS[nextColorIdx];
    }
    lastAssignedColor = assignedColor;

    let kept = keptGroups.get(grp) || null;
    const title = async groupId => {
      // Chrome sends no event for an update that changes nothing, so its
      // record would never be spent.
      if (kept && kept.title === grp.name && kept.color === assignedColor) return;
      // Register in shared session state before the title event reaches the
      // background worker's rename listener.
      await markProgrammaticGroupUpdate(groupId, grp.name, {
        incognito: incognito, color: assignedColor, shownTitle: kept ? kept.title || '' : ''
      });
      await edit(async () => {
        const collapsed = collapse && !kept
          && !(await chrome.tabs.query({ windowId, active: true })).some(tab => tab.active && ids.includes(tab.id));
        await chrome.tabGroups.update(groupId, {
          title: grp.name,
          color: assignedColor,
          ...(kept ? {} : { collapsed })
        });
      });
    };

    attempted++;
    let groupId = null;
    let ids = validTabIds;
    // The group's ID, or null when no tab is left to group.
    const place = async () => {
      // Read every time: while the groups before this one were placed, the
      // person may have pinned a tab, closed it or moved it to another window.
      const now = new Map((await chrome.tabs.query({ windowId })).map(tab => [tab.id, tab]));
      ids = validTabIds.filter(id => now.has(id) && !now.get(id).pinned && keep(now.get(id)));
      if (ids.length === 0) return null;
      for (const id of ids) liveTabMap.set(id, now.get(id));
      // A live group none of them is in any more may be gone: create one instead.
      if (kept && !ids.some(id => liveTabMap.get(id).groupId === kept.id)) kept = null;
      if (!kept) return chrome.tabs.group({ tabIds: ids, createProperties: { windowId: windowId } });
      // One of its tabs was just read in this window, so the group is here too.
      const isHere = async () => (await chrome.tabGroups.query({ windowId })).some(group => group.id === kept.id);
      const joining = ids.filter(id => liveTabMap.get(id).groupId !== kept.id);
      if (joining.length === 0) return kept.id;
      await chrome.tabs.group({ groupId: kept.id, tabIds: joining });
      if (await isHere()) return kept.id;
      // It left at that very moment and took these tabs along: they come back.
      kept = null;
      ids = joining;
      return chrome.tabs.group({ tabIds: ids, createProperties: { windowId: windowId } });
    };
    try {
      groupId = await edit(place);
    } catch (err) {
      // Group names stay out of logs: they can reveal browsing context.
      console.warn('[Foldnex] Retrying a group after a tab state change:', err?.message);
      try {
        groupId = await edit(place);
      } catch (retryErr) {
        groupsFailed++;
        console.error('[Foldnex] A group could not be placed:', retryErr?.message);
        continue;
      }
    }
    if (groupId === null) {
      // Every tab vanished or was pinned: nothing was refused.
      attempted--;
      skipped++;
      continue;
    }

    let titled = true;
    try {
      await title(groupId);
    } catch (err) {
      console.warn('[Foldnex] Retrying a group title:', err?.message);
      try {
        await title(groupId);
      } catch (retryErr) {
        titled = false;
        titleFailed++;
        console.error('[Foldnex] A group title could not be set:', retryErr?.message);
      }
    }
    made.push({ groupId, tabIds: ids, group: grp, titled });
  }

  let placed = made;
  let confirmedGroups = made.length;
  let leftOut = 0;
  if (groupsFailed > 0 || titleFailed > 0 || skipped > 0) {
    // Uncertain placement: read the strip again before reporting anything.
    try {
      const after = await chrome.tabs.query({ windowId });
      const byId = new Map(after.map(tab => [tab.id, tab]));
      placed = [];
      for (const entry of made) {
        const members = entry.tabIds.filter(id => byId.get(id)?.groupId === entry.groupId);
        if (members.length > 0) placed.push({ ...entry, tabIds: members });
        else if (entry.tabIds.some(id => byId.has(id) && !byId.get(id).pinned)) groupsFailed++;
        else skipped++;
      }
      confirmedGroups = placed.length;
      titleFailed = placed.filter(entry => !entry.titled).length;
      const confirmed = new Set(placed.flatMap(entry => entry.tabIds));
      leftOut = finalGroups.flatMap(group => group.tabIds || [])
        .filter(id => byId.has(id) && !byId.get(id).pinned && !confirmed.has(id)).length;
    } catch { /* keep what Chrome reported */ }
  }

  const confirmedTabs = placed.reduce((sum, entry) => sum + entry.tabIds.length, 0);
  return {
    created: confirmedGroups,
    failed: groupsFailed,
    attempted,
    skipped,
    titleFailed,
    confirmedTabs,
    leftOut,
    // The planned groups that exist, each with the tabs Chrome confirmed in it.
    placedGroups: placed.map(entry => ({ ...entry.group, tabIds: entry.tabIds })),
    // The strip as placed: each tab with its tab group, and Review Later's.
    tabGroups: placed.flatMap(entry => entry.tabIds.map(id => [id, entry.groupId])),
    reviewGroupId: placed.find(entry => entry.group.kind === 'review')?.groupId ?? null,
    outcome: changeOutcome({ attempted, confirmed: confirmedGroups, failed: groupsFailed, issues: titleFailed })
  };
}

/** Remove these tabs from any group they are in, where they are still in the window. Returns how many are still grouped after a refusal. */
async function ungroupTabs(tabIds, windowId, edit = createStripEditor()) {
  const ids = new Set(tabIds);
  const readGrouped = async () => (await chrome.tabs.query({ windowId }))
    .filter(tab => ids.has(tab.id) && Number.isInteger(tab.groupId) && tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE)
    .map(tab => tab.id);
  let grouped = await readGrouped();
  if (grouped.length === 0) return 0;
  try {
    await edit(async recheck => {
      if (recheck) grouped = await readGrouped();
      if (grouped.length > 0) await chrome.tabs.ungroup(grouped);
    });
    return 0;
  } catch (err) {
    console.warn('[Foldnex] Could not ungroup the unplaced tabs:', err);
    // Read again: tabs that left their group meanwhile were not refused.
    try {
      const after = await chrome.tabs.query({ windowId });
      return after.filter(tab => grouped.includes(tab.id) && tab.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE && Number.isInteger(tab.groupId)).length;
    } catch {
      return grouped.length;
    }
  }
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
    // After a wait, a tab that left this window or its group is not touched.
    let pending = groupedTabIds;
    const readPending = async () => {
      const stillGrouped = new Set((await chrome.tabs.query({ windowId }))
        .filter(t => Number.isInteger(t.groupId) && t.groupId !== chrome.tabGroups.TAB_GROUP_ID_NONE)
        .map(t => t.id));
      pending = groupedTabIds.filter(id => stillGrouped.has(id));
    };

    // Try batch ungrouping first
    try {
      await edit(async recheck => {
        if (recheck) await readPending();
        if (pending.length > 0) await chrome.tabs.ungroup(pending);
      });
      return done(pending.length, groupedTabIds.length - pending.length, 0, 0);
    } catch (batchErr) {
      console.warn('[Foldnex] Batch ungroup failed. Retrying per-tab:', batchErr);
      let skipped = 0;
      for (const tabId of pending) {
        try {
          await edit(async recheck => {
            if (recheck) await readPending();
            if (pending.includes(tabId)) await chrome.tabs.ungroup(tabId);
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
