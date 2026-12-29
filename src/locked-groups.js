/**
 * Foldnex - Locked groups
 * The groups a plan must not change, rules and Socials, and what changed about
 * the tabs they own since the last applied plan.
 */

import { hashToken, LearningCache } from './cache-engine.js';
import { isLockedGroup } from './planner.js';
import { isSocialSite } from './site-clusterer.js';

/**
 * Groups the planner must not change: explicit manual rules first (skipped in
 * incognito, as rules are stored data), then Socials for the remaining social
 * sites.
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
    // A rule the user named Socials takes the social tabs as well.
    const rule = locked.find(group => group.name.toLowerCase() === 'socials');
    if (rule) rule.tabIds.push(...socialIds);
    else locked.push({ name: 'Socials', color: 'blue', tabIds: socialIds, kind: 'social', locked: true });
  }

  return { locked };
}

/**
 * A plan's rule and Socials groups as they are now. A new colour or another
 * spelling of the name does not end the plan (lockedPartitionKey), so the plan
 * can still hold the earlier ones.
 */
export function withCurrentOwners(groups, locked) {
  const owners = new Map((locked || []).map(group => [group.name.toLowerCase(), group]));
  return groups.map(group => {
    const owner = isLockedGroup(group) && owners.get(String(group.name || '').toLowerCase());
    return owner ? { ...group, name: owner.name, color: owner.color, kind: owner.kind } : group;
  });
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
export function ownerEntries(locked) {
  return (locked || [])
    .filter(group => (group?.tabIds || []).length > 0)
    .map(group => [String(group.name || ''), String(group.color || ''), [...group.tabIds]]);
}

/**
 * Owners as text. An applied plan stores it as its locked partition, so the
 * next click sees which tabs changed owner, not only that something changed.
 */
export function ownersKey(entries) {
  return JSON.stringify(entries
    .filter(([, , ids]) => ids.length > 0)
    .map(([name, color, ids]) => [name, color, [...ids].sort((a, b) => a - b)])
    .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)));
}

/** The owners an applied plan stored, or none when it holds no readable record. */
export function readOwners(key) {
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
export function ownerChanges(previous, current, known, liveIds) {
  const key = entry => entry[0].toLowerCase();
  const byTab = entries => new Map(entries.flatMap(entry => entry[2].map(id => [id, entry])));
  const before = byTab(previous);
  const now = byTab(current);
  const openIn = entry => entry[2].filter(id => liveIds.has(id)).length;
  const heir = new Map();
  for (const entry of previous) {
    const same = current.find(item => key(item) === key(entry));
    const owners = new Set(entry[2].filter(id => liveIds.has(id)).map(id => now.get(id)));
    const [owner] = owners;
    // Of earlier groups whose names differ only in case, the one with the most
    // open tabs is the group now, and the tabs of the others move.
    if (same && previous.filter(item => key(item) === key(entry)).sort((a, b) => openIn(b) - openIn(a))[0] !== entry) continue;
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
