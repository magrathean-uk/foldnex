/**
 * Foldnex - Tab strip
 * Everything that reads or changes the tab groups of a window, except closing
 * duplicates (duplicates.js). Results say what Chrome confirmed.
 */

import { CHROME_GROUP_COLORS, MAX_GROUPS } from './group-policy.js';
import { markProgrammaticGroupUpdate, retireProgrammaticGroupUpdate } from './group-state.js';
import { isLockedGroup, isReviewGroup, REVIEW_GROUP_NAME } from './planner.js';

// A change refused while the user drags a tab is tried again this often, up to
// this many times per operation: about two seconds in total.
const STRIP_RETRY_MS = 80;
const STRIP_RETRY_LIMIT = 25;

/** Whether a tab is one half of a split view. Chrome reports splitViewId from version 140. */
export function inSplitView(tab) {
  return Number.isInteger(tab?.splitViewId) && tab.splitViewId !== (chrome.tabs?.SPLIT_VIEW_ID_NONE ?? -1);
}

/** The other half of a tab's split view among these tabs, or null. */
export function otherHalf(tab, tabs) {
  if (!inSplitView(tab)) return null;
  return tabs.find(item => item.id !== tab.id && item.windowId === tab.windowId && item.splitViewId === tab.splitViewId) || null;
}

/**
 * Chrome keeps both halves of a split view in one tab group, so a plan that
 * parts them would end the split view. Both go where a rule or Socials puts
 * one of them, else to the group of the active half, else of the left one.
 * `isOwned` tells the tabs of rules and Socials, for groups that also hold
 * others (By site category); without it the locked groups are theirs.
 */
export function joinSplitViews(groups, tabs, isOwned = null) {
  const halves = new Map();
  for (const tab of tabs) {
    if (inSplitView(tab)) halves.set(tab.splitViewId, [...(halves.get(tab.splitViewId) || []), tab]);
  }
  let joined = groups;
  for (const pair of halves.values()) {
    pair.sort((a, b) => Number(Boolean(b.active)) - Number(Boolean(a.active)) || (a.index ?? 0) - (b.index ?? 0));
    const ids = pair.map(tab => tab.id);
    const homes = pair.map(tab => [tab, joined.findIndex(group => group.tabIds.includes(tab.id))]).filter(([, index]) => index >= 0);
    const [, home] = homes.find(([tab, index]) => (isOwned ? isOwned(tab) : isLockedGroup(joined[index]))) ?? homes[0] ?? [];
    if (home === undefined || ids.every(id => joined[home].tabIds.includes(id))) continue;
    joined = joined.map((group, index) => {
      const others = group.tabIds.filter(id => !ids.includes(id));
      return { ...group, tabIds: index === home ? [...others, ...ids] : others };
    });
  }
  return joined === groups ? groups : joined.filter(group => group.tabIds.length > 0);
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

export function inTabGroup(tab) {
  return Number.isInteger(tab?.groupId) && tab.groupId !== (chrome.tabGroups?.TAB_GROUP_ID_NONE ?? -1);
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

/** The placements WindowPlanStore keeps: [tabId, groupId] pairs with the page each tab was placed for. */
export function withPages(tabGroups, pages) {
  return tabGroups.filter(([id]) => pages.has(id)).map(([id, groupId]) => [id, groupId, ...pages.get(id)]);
}

/** Chrome refuses changes to the tab strip while the user drags a tab. */
export function isDragRefusal(err) {
  return /tabs cannot be (?:edited|queried) right now|user may be dragging a tab/i.test(String(err?.message || ''));
}

/** After a refused title or colour. If the record cannot be dropped either, it expires. */
async function forgetRefusedUpdate(groupId, incognito) {
  await retireProgrammaticGroupUpdate(groupId, { incognito }).catch(() => {});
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
export function createStripEditor() {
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
export async function placeUpkeepOnStrip(groups, newIds, windowId, {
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
  const reviewIndex = groups.findIndex(isReviewGroup);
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
      && (isLockedGroup(group) || group.tabIds.some(id => navigated.has(id) && membersOf.get(item.id).has(id))));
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
  let titlesKept = 0;
  const unplaced = [];
  const unread = [];
  // Each candidate is read again just before its placement: still in this
  // window and still where it was, otherwise the user moved it and it stays.
  const inPlace = tab => (ungrouped(tab) ? ungrouped(liveById.get(tab.id)) : tab.groupId === liveById.get(tab.id).groupId);
  // The window lists them all, so a failed read is not taken for a closed tab.
  const stillThere = async ids => {
    const now = new Map((await chrome.tabs.query({ windowId })).map(tab => [tab.id, tab]));
    return ids.filter(id => now.has(id) && !now.get(id).pinned && inPlace(now.get(id)));
  };
  // Recheck the destination before a first join as well as a retry.
  const isHere = async id => (await chrome.tabGroups.query({ windowId })).some(item => item.id === id);
  for (const [index, group] of groups.entries()) {
    const liveId = liveFor.get(index);
    const update = ours.has(liveId) && isLockedGroup(group) && updates.find(({ to }) => sameName(to[0], group.name));
    if (update) {
      // The rule's name or colour changed: its group follows, unless the user
      // has changed that name or colour on the strip.
      const { from, to } = update;
      const shown = liveGroups.find(item => item.id === liveId);
      const title = from[0] !== to[0] && sameName(shown.title, from[0]) ? to[0] : shown.title;
      const color = from[1] !== to[1] && shown.color === from[1] ? to[1] : shown.color;
      if (title !== shown.title || color !== shown.color) {
        try {
          await edit(async () => {
            // Recorded only for an update that is made: a record left over would hide the person's own rename.
            if (!await isHere(liveId)) return;
            await markProgrammaticGroupUpdate(liveId, title, { incognito, color, shownTitle: shown.title });
            await chrome.tabGroups.update(liveId, { title, color });
          });
        } catch (error) {
          console.warn('[Foldnex] Could not update a rule group:', error?.message);
          await forgetRefusedUpdate(liveId, incognito);
          stale.push(...group.tabIds);
          titleFailed++;
          if (shown.title?.trim()) titlesKept++;
        }
      }
    }
    const candidates = group.tabIds.filter(id => liveById.has(id)
      && !(Number.isInteger(liveId) && liveById.get(id).groupId === liveId) && movesNow(liveById.get(id)));
    if (candidates.length === 0) continue;
    // A live group to join, or a new group that may be made.
    const hasPlace = ids => Number.isInteger(liveId)
      || ((index === reviewIndex || isLockedGroup(group) || released(ids)) && occupied(ids) + created < MAX_GROUPS);
    const readCandidates = () => edit(() => stillThere(candidates));
    const ids = await readCandidates().catch(readCandidates).catch(() => null);
    if (ids === null) {
      // Nobody knows where they are now. Those with a place are work left
      // undone, which the next click tries again.
      console.warn('[Foldnex] Could not read the tabs for a group.');
      (hasPlace(candidates) ? refused : unread).push(...candidates);
      continue;
    }
    if (ids.length === 0) continue;
    if (Number.isInteger(liveId)) {
      let joining = ids;
      const join = async recheck => {
        // The user may have placed a tab, or moved the group to another window, meanwhile.
        if (recheck) joining = await stillThere(ids);
        if (joining.length === 0) return;
        if (!await isHere(liveId)) throw new Error('The group is no longer in this window');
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
    } else if (hasPlace(ids)) {
      // Always a new group: the live one these tabs are in belongs to another plan group.
      const result = await placeGroups([{ ...group, tabIds: ids }], windowId, { incognito, collapse, liveGroups: [], edit, keep: inPlace });
      created += result.created;
      attempted += result.attempted;
      failed += result.failed;
      titleFailed += result.titleFailed;
      titlesKept += result.titlesKept;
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
    const byUser = !ours.has(liveId) || (name && !isLockedGroup(plan || {}) && !sameName(name, plan?.name));
    placed.push(plan
      ? { ...plan, name: name || (ours.has(liveId) ? plan.name : ''), color: shown?.color || plan.color, tabIds, ...(byUser && { nameSource: 'user' }) }
      : { name, color: shown?.color || 'grey', colorExplicit: Boolean(shown?.color), tabIds, kind: 'folder', nameSource: 'user' });
  }
  // What Foldnex placed and the user has not moved since. A navigated tab that
  // found no place keeps the page it was placed for, so a later click retries.
  const kept = live.filter(tab => joined.get(tab.id) === tab.groupId || stillPlaced(tab));
  const waiting = tab => navigated.has(tab.id) && joined.get(tab.id) !== tab.groupId;
  // A tab that closed, or that the user placed, waits for nothing.
  const stillWaiting = ids => live.filter(tab => ids.includes(tab.id) && inPlace(tab)).map(tab => tab.id);
  const stillRefused = stillWaiting(refused);
  return {
    groups: placed,
    created,
    attempted,
    failed,
    titleFailed,
    titlesKept,
    confirmedTabs: placed.reduce((sum, group) => sum + group.tabIds.length, 0),
    attached,
    review: reviewed,
    unplaced: [...unplaced, ...stillWaiting(unread), ...stillRefused],
    refused: stillRefused,
    stale,
    reviewGroupId: liveFor.get(reviewIndex) ?? liveReview?.id ?? null,
    placements: [
      ...withPages(kept.filter(tab => !waiting(tab)).map(tab => [tab.id, tab.groupId]), pages),
      ...kept.filter(waiting).map(tab => stored.get(tab.id))
    ]
  };
}

/** Tab-group membership of the groupable tabs: [tabId, groupId] pairs by tab ID. */
export function readMembership(tabs) {
  return (tabs || [])
    .map(tab => [tab.id, Number.isInteger(tab.groupId) ? tab.groupId : -1])
    .sort((a, b) => a[0] - b[0]);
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
export async function readLiveGroups(windowId) {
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
 * Put the planned groups on the strip. A planned group whose tabs are mostly in one
 * live group keeps that group, and its collapsed state, and only the missing
 * tabs join it; any other is created. `created` counts both.
 * A group is attempted when it still has a live, unpinned tab. It is failed
 * when Chrome refused it and its retry, or when its title and colour were
 * refused (`titleFailed`): a new one is there without a name, and `titlesKept`
 * of them still show an earlier one. Groups whose tabs all vanished or were
 * pinned meanwhile are skipped. After any trouble the window is read again, so
 * `created`, `confirmedTabs` and `placedGroups` describe the strip as Chrome
 * holds it, not what was requested, and `leftOut` counts the planned tabs that
 * are still open and in no group.
 * `liveTabs` is a snapshot the caller has just verified, with the `liveGroups`
 * it read before it; otherwise the window is read here. No `liveGroups` at all
 * ([]) makes every group a new one.
 * With `collapse`, a new group is collapsed unless it holds the active tab:
 * Chrome would leave the page the person is reading for another one.
 * `edit` is the operation's createStripEditor(); `keep` is a further check a
 * tab must pass when it is read again just before it is grouped.
 */
export async function placeGroups(finalGroups, windowId, {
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
        await forgetRefusedUpdate(groupId, incognito);
        console.error('[Foldnex] A group title could not be set:', retryErr?.message);
      }
    }
    made.push({ groupId, tabIds: ids, group: grp, titled, named: Boolean(kept?.title?.trim()) });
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
      // A refused tab can still be in the group it was in.
      leftOut = finalGroups.flatMap(group => group.tabIds || [])
        .filter(id => byId.has(id) && !byId.get(id).pinned && !confirmed.has(id) && !inTabGroup(byId.get(id))).length;
    } catch { /* keep what Chrome reported */ }
  }

  const confirmedTabs = placed.reduce((sum, entry) => sum + entry.tabIds.length, 0);
  return {
    created: confirmedGroups,
    failed: groupsFailed,
    attempted,
    skipped,
    titleFailed,
    titlesKept: placed.filter(entry => !entry.titled && entry.named).length,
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
export async function ungroupTabs(tabIds, windowId, edit = createStripEditor()) {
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
