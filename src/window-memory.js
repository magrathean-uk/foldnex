/**
 * Foldnex - Window memory
 * What is remembered of a window from one cleanup to the next: the names the
 * person gave, the plan that upkeep counts against, the strip as the last
 * cleanup left it, and what a stored result is bound to.
 */

import {
  ExactResultCache, fingerprintTab, hashToken, LearningCache, pageDigests, PlanMemory, tabSetSignature, WindowPlanStore
} from './cache-engine.js';
import { ownerEntries, ownersKey } from './locked-groups.js';
import { isLockedGroup, transferNames } from './planner.js';
import { getGroupableTabs, hasExplicitColor, inTabGroup, joinSplitViews, readLiveGroups, readMembership } from './strip.js';

export const DIGEST_CHARS = 16;

// The strip as the last finished cleanup of each window left it, in session
// storage, newest first: this many windows are remembered.
const STRIPS_KEY = 'foldnex_strips_v1';
const STRIPS_LIMIT = 20;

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

/** The groups as they go on the strip: under the names the person gave, one group for each name, split views whole. */
export async function settleGroups(groups, tabs, { incognito = false, keepUserGroups = false } = {}) {
  const named = incognito ? groups : await applyRenames(groups, tabs);
  return joinSplitViews(mergeGroupsByName(named, { keepUserGroups }), tabs);
}

/** Full title-and-address fingerprints of tabs, by tab id. */
export async function fingerprintsOf(tabs) {
  const values = await Promise.all(tabs.map(fingerprintTab));
  return new Map(tabs.map((tab, index) => [tab.id, values[index]]));
}

/** Short [address, title] digests of tabs, by tab id. */
export async function pagesOf(tabs) {
  const values = await Promise.all(tabs.map(pageDigests));
  return new Map(tabs.map((tab, index) => [tab.id, values[index].map(digest => digest.slice(0, DIGEST_CHARS))]));
}

/**
 * The model plan that upkeep counts against: each unlocked tab with a short
 * digest of its title and address, and the plan's groups without locked tabs.
 * A tab the person took out of its group, or put in the group of a rule, is in
 * none of these groups but still known, so upkeep does not take it for a new
 * one. `waiting` are tabs that still have to be placed. No title or URL is kept.
 */
export function planBase(groups, fingerprints, locked, waiting = []) {
  const lockedIds = new Set((locked || []).flatMap(group => group.tabIds || []));
  const left = new Set([...lockedIds, ...waiting]);
  const baseGroups = groups
    .filter(group => !isLockedGroup(group))
    .map(group => ({ ...group, tabIds: (group.tabIds || []).filter(id => !lockedIds.has(id)) }))
    .filter(group => group.tabIds.length > 0);
  const tabs = [...fingerprints]
    .filter(([id]) => !left.has(id))
    .map(([id, fingerprint]) => [id, fingerprint.slice(0, DIGEST_CHARS)]);
  return { tabs, groups: baseGroups };
}

/**
 * The scope of an exact result: the engine scope and the rule and Socials
 * groups it was made around, by name, colour and pages. A result made without
 * a rule saved meanwhile is then never found again. Pages, not tab IDs, because
 * IDs change when Chrome restarts and the stored result should still be found.
 */
export async function exactResultScope(cacheScope, locked, tabs) {
  const lockedIds = new Set((locked || []).flatMap(group => group.tabIds || []));
  if (lockedIds.size === 0) return cacheScope;
  const pages = await fingerprintsOf(tabs.filter(tab => lockedIds.has(tab.id)));
  const owners = ownerEntries(locked)
    .map(([name, color, ids]) => JSON.stringify([name, color, ids.map(id => pages.get(id) || '').sort()]))
    .sort();
  return `${cacheScope}:${hashToken(owners.join('\n'))}`;
}

/** What a remembered strip is bound to: the tabs with their pages and titles, the engine and strategy, and the rule and Socials groups. */
export async function stripKeyOf(tabs, locked, cacheScope) {
  return `${await tabSetSignature(tabs, { titles: true })}|${cacheScope}|${hashToken(ownersKey(ownerEntries(locked)))}`;
}

async function readStrips() {
  const stored = (await chrome.storage.session?.get(STRIPS_KEY))?.[STRIPS_KEY];
  return Array.isArray(stored) ? stored : [];
}

// All windows share one list, which only the worker changes: the changes take
// turns, so windows that close together do not bring each other's entry back.
let stripWrites = Promise.resolve();

/**
 * Replace a window's remembered strip with what `read` returns when its turn
 * comes, or forget it when that is null. A failure only costs the memory, never
 * the cleanup.
 */
function writeStrip(windowId, read) {
  stripWrites = stripWrites.then(async () => {
    const record = await read();
    const strips = await readStrips();
    const others = strips.filter(item => item?.windowId !== windowId);
    if (!record && others.length === strips.length) return;
    await chrome.storage.session?.set({ [STRIPS_KEY]: [...(record ? [record] : []), ...others].slice(0, STRIPS_LIMIT) });
  }).catch(err => {
    console.warn('[Foldnex] Could not remember how the tab groups were left:', err?.message);
  });
  return stripWrites;
}

/** Called before Foldnex changes the strip (until it has finished, a difference is not the person's) and for a closed window. */
export function forgetStrip(windowId) {
  return writeStrip(windowId, () => null);
}

/** Remember which group each tab is in now. `byHand`: the person arranged it, so it is kept again. */
async function rememberStrip(windowId, key, epoch, { byHand = false } = {}) {
  const readTabs = () => chrome.tabs.query({ windowId }).catch(() => null);
  // Read before waiting for a turn: a tab moved after that was moved by the person.
  const tabs = await readTabs();
  if (!tabs || tabs.some(tab => tab.incognito)) return;
  const record = { windowId, g: epoch, key, byHand, membership: readMembership(getGroupableTabs(tabs)) };
  // Nothing is kept of a window that has closed meanwhile.
  await writeStrip(windowId, async () => ((await readTabs())?.length === 0 ? null : record));
}

/**
 * The groups on the strip as the person rearranged them since the last
 * cleanup, or null when there is nothing of theirs to keep: the window or the
 * settings changed, no tab moved from one group to another, or a tab is now
 * in no group or in one that cleanup did not leave.
 */
export async function groupsKeptByHand(windowId, key, tabs, epoch) {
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
      const byUser = !plan || (name && !isLockedGroup(plan) && name !== plan.name);
      groups.set(tab.groupId, {
        ...(plan || { kind: 'folder' }), name: name || plan?.name || '', color: shown.color, tabIds: [], ...(byUser && { nameSource: 'user' })
      });
    }
    groups.get(tab.groupId).tabIds.push(tab.id);
  }
  return groups.size > 0 ? [...groups.values()] : null;
}

/**
 * An exact-cache hit keeps its membership but takes the user
 * renames PlanMemory learned since it was stored: a cached group whose tabs'
 * fingerprints cover a rename's tabs takes that name and colour, matched as a
 * set (transferNames' 'set' rule), unless another group already holds the
 * name. No model call.
 */
export async function overlayRememberedNames(groups, context) {
  const memory = await PlanMemory.read();
  const fingerprintById = new Map((context?.entries || []).map(entry => [entry.tab.id, entry.fingerprint]));
  return transferNames(groups, memory, { fingerprintById, userMatch: 'set' });
}

/**
 * Store what a cleanup or an applied late plan leaves behind, once it is on the
 * strip: the window's `plan` (WindowPlanStore), the `exact` result with the tabs
 * and scope it is found by, and the `strip` to compare with next time, each only
 * where given. A part that cannot be written does not cost the others.
 * `remember` is the run's createRemember().
 */
export async function storeResult(windowId, { plan = null, exact = null, strip = null }, { epoch, remember }) {
  if (plan) await remember(() => WindowPlanStore.put(windowId, plan, { epoch }));
  if (exact) {
    await remember(async () => {
      const context = exact.context || await ExactResultCache.makeContext(exact.tabs, exact.scope);
      await ExactResultCache.put(context, exact.groups, { epoch });
    });
  }
  if (strip) await rememberStrip(windowId, strip.key, epoch, { byHand: Boolean(strip.byHand) });
}
