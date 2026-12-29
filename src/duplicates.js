/**
 * Foldnex - Duplicates
 * Which tabs are the same page, which copy stays, and the closing of the rest.
 */

import { settleWithin } from './click-budget.js';
import { createStripEditor, inSplitView, inTabGroup, isDragRefusal, otherHalf } from './strip.js';

const SAFE_INTERNAL_DUPLICATE_PAGES = new Set([
  'extensions', 'downloads', 'history', 'bookmarks'
]);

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

/**
 * Close redundant pages before grouping, as findDuplicateTabs chooses them. A
 * survivor in no tab group first joins the group of the copy that closes, and
 * leaves it again when that copy stays open. `closed` counts the copies that
 * are gone, `refused` those still open because Chrome refused (a "Leave site?"
 * dialog, a tab being dragged). `unknown` counts the copies that could not be
 * read after their close, and is given only when there are any. `edit` is the
 * operation's createStripEditor().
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
    return found?.survivor.id === survivorId && found.closing.length > 0 ? { liveCandidate, liveSurvivor, live } : null;
  };

  // A group closes with its last tab, so the survivor joins it before the close.
  const needsGroup = pair => inTabGroup(pair.liveCandidate) && !inTabGroup(pair.liveSurvivor) && !pair.liveSurvivor.pinned;
  // Whether a tab is open, or null when Chrome does not say. A failed read
  // proves nothing unless Chrome names the reason: otherwise the tab is gone
  // only when no window lists it.
  const isOpen = async id => {
    try {
      await edit(() => chrome.tabs.get(id));
      return true;
    } catch (err) {
      if (/no tab with id/i.test(String(err?.message))) return false;
      return edit(() => chrome.tabs.query({})).then(live => live.some(tab => tab.id === id), () => null);
    }
  };
  const leaveGroup = async (joinedIds, candidateId, groupId) => {
    try {
      await edit(async () => {
        // The person closed the copy, or may have: the survivor now holds its place.
        if (!await isOpen(candidateId)) return;
        const live = await chrome.tabs.query({ windowId });
        // Another window or group since then is the person's choice, and so is
        // a split view with a tab that did not join: it would leave too.
        const leaving = live.filter(tab => joinedIds.includes(tab.id) && tab.groupId === groupId
          && joinedIds.includes((otherHalf(tab, live) || tab).id)).map(tab => tab.id);
        if (leaving.length > 0) await chrome.tabs.ungroup(leaving);
      });
    } catch (err) {
      console.warn('[Foldnex] A tab could not leave the group of its open copy:', err?.message);
    }
  };

  let closed = 0;
  let refused = 0;
  let unknown = 0;
  for (const { survivor, closing } of findDuplicateTabs(tabs.filter(inWindow))) {
    let joined = false;
    for (const candidate of closing) {
      // The group the survivor joined for this copy, and the tabs that joined it.
      let joinedGroup = null;
      let joinedIds = [];
      let proven = false;
      try {
        // Chrome does not list the tabs either while one is being dragged.
        let pair = await edit(() => readPair(survivor.id, candidate.id, joined));
        if (pair && needsGroup(pair)) {
          await edit(async recheck => {
            if (recheck) pair = await readPair(survivor.id, candidate.id, joined);
            if (!pair || !needsGroup(pair)) return;
            const { groupId } = pair.liveCandidate;
            // A half of a split view takes the other half along.
            const joining = [pair.liveSurvivor, otherHalf(pair.liveSurvivor, pair.live)].filter(Boolean).map(tab => tab.id);
            await chrome.tabs.group({ groupId, tabIds: joining });
            joinedGroup = groupId;
            joinedIds = joining;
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
        const open = await isOpen(candidate.id);
        if (open === false) {
          if (outcome.state !== 'rejected') closed++;
          continue;
        }
        if (open) refused++;
        else unknown++;
      }
      if (joinedGroup !== null) await leaveGroup(joinedIds, candidate.id, joinedGroup);
      // After a refused or unknown close the other copies of this page are left alone too.
      if (proven) break;
    }
  }
  return { closed, refused, ...(unknown > 0 && { unknown }) };
}
