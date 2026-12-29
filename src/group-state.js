/**
 * Shared transient state for Chrome tab-group mutations.
 *
 * Manifest V3 extension pages and the background service worker do not share
 * module memory. chrome.storage.session gives both contexts one short-lived
 * source of truth for ordinary windows. Private group titles and their update
 * bookkeeping stay only in this module's memory in each extension context.
 */

const EXPECTED_UPDATE_PREFIX = 'foldnex_expected_group_update_';
const GROUP_BASELINE_PREFIX = 'foldnex_group_title_baseline_';
const GROUP_COLOR_PREFIX = 'foldnex_group_color_baseline_';
const GROUP_UNTITLED_PREFIX = 'foldnex_group_untitled_';
const EXPECTED_UPDATE_TTL_MS = 60_000;
const privateGroupIds = new Set();
const privateBaselines = new Map();
const privateExpectedUpdates = new Map();

function expectedKey(groupId) {
  return `${EXPECTED_UPDATE_PREFIX}${groupId}`;
}

function baselineKey(groupId) {
  return `${GROUP_BASELINE_PREFIX}${groupId}`;
}

function colorKey(groupId) {
  return `${GROUP_COLOR_PREFIX}${groupId}`;
}

function untitledKey(groupId) {
  return `${GROUP_UNTITLED_PREFIX}${groupId}`;
}

const stateKeys = groupId => [expectedKey(groupId), baselineKey(groupId), colorKey(groupId), untitledKey(groupId)];

async function usePrivateState(groupId, options) {
  if (options?.incognito !== true && !privateGroupIds.has(groupId)) return false;
  if (!privateGroupIds.has(groupId)) {
    privateGroupIds.add(groupId);
    // Remove bookkeeping an older version may have stored for this private
    // group. No private title or record is sent to any storage area.
    await chrome.storage?.session?.remove(stateKeys(groupId));
  }
  return true;
}

const hasExpired = expected => !(Number(expected?.expiresAt) > Date.now());

/** An event shows Foldnex's own update when title, and colour if one was given, are the ones it set. */
function isExpected(expected, group) {
  return Boolean(expected && !hasExpired(expected) && expected.title === group.title
    && (expected.color === undefined || expected.color === group.color));
}

/**
 * Record an update Foldnex is about to make. `shownTitle` is what the strip
 * shows until then, and stays the baseline until Chrome reports the update:
 * Chrome can refuse it, and an event sent just before it (a collapsed group
 * opens when the active tab joins) still shows the old title.
 */
export async function markProgrammaticGroupUpdate(groupId, title, options) {
  const { color, shownTitle = title } = options || {};
  const expected = { title, ...(color ? { color } : {}), expiresAt: Date.now() + EXPECTED_UPDATE_TTL_MS };
  if (await usePrivateState(groupId, options)) {
    privateExpectedUpdates.set(groupId, expected);
    privateBaselines.set(groupId, shownTitle);
    return;
  }
  await chrome.storage.session.set({ [expectedKey(groupId)]: expected, [baselineKey(groupId)]: shownTitle });
}

/** Drop the record of an update that Chrome refused, or the same title given by the person would pass for it. */
export async function retireProgrammaticGroupUpdate(groupId, options) {
  if (await usePrivateState(groupId, options)) privateExpectedUpdates.delete(groupId);
  else await chrome.storage.session.remove(expectedKey(groupId));
}

/**
 * Whether an event shows the recorded update. If it does, the title and colour
 * become the baseline and the record is spent; any other event leaves it for
 * the update still to come, until it expires.
 */
export async function consumeProgrammaticGroupUpdate(group, options) {
  if (await usePrivateState(group.id, { incognito: options?.incognito || group.incognito })) {
    const expected = privateExpectedUpdates.get(group.id);
    if (!isExpected(expected, group)) {
      if (hasExpired(expected)) privateExpectedUpdates.delete(group.id);
      return false;
    }
    privateBaselines.set(group.id, group.title);
    privateExpectedUpdates.delete(group.id);
    return true;
  }
  const key = expectedKey(group.id);
  const expected = (await chrome.storage.session.get(key))[key];
  if (!isExpected(expected, group)) {
    if (expected && hasExpired(expected)) await chrome.storage.session.remove(key);
    return false;
  }
  await chrome.storage.session.set({
    [baselineKey(group.id)]: group.title, ...(group.color ? { [colorKey(group.id)]: group.color } : {})
  });
  await chrome.storage.session.remove(key);
  return true;
}

export async function getGroupTitleBaseline(groupId, options) {
  if (await usePrivateState(groupId, options)) return privateBaselines.get(groupId);
  const key = baselineKey(groupId);
  const data = await chrome.storage.session.get(key);
  return data[key];
}

export async function setGroupTitleBaseline(groupId, title, options) {
  if (await usePrivateState(groupId, options)) {
    privateBaselines.set(groupId, title);
    return;
  }
  await chrome.storage.session.set({ [baselineKey(groupId)]: title });
}

/**
 * Record the colour of a group in an ordinary window. Returns whether it differs
 * from the last one known; an unknown colour (after a browser restart) is only
 * recorded, because the event that brings it may be a collapse.
 */
export async function noteGroupColor(groupId, color) {
  const key = colorKey(groupId);
  const known = (await chrome.storage.session.get(key))[key];
  if (known === color) return false;
  await chrome.storage.session.set({ [key]: color });
  return known !== undefined;
}

/**
 * Note when a group without a title was first seen, so that its first title can
 * be told from one that was already there. An empty title is never stored as
 * the starting point: that write could land after markProgrammaticGroupUpdate
 * and turn Foldnex's own name into the person's.
 */
export async function noteUntitledGroup(groupId, seenAt = Date.now()) {
  if (await usePrivateState(groupId)) return;
  const stored = await chrome.storage.session.get([baselineKey(groupId), untitledKey(groupId)]);
  if (baselineKey(groupId) in stored || untitledKey(groupId) in stored) return;
  await chrome.storage.session.set({ [untitledKey(groupId)]: seenAt });
}

/** When the group was first seen without a title, or undefined. */
export async function untitledGroupSince(groupId) {
  if (await usePrivateState(groupId)) return undefined;
  const key = untitledKey(groupId);
  return (await chrome.storage.session.get(key))[key];
}

async function groupIsPrivate(group, windowLookups) {
  if (group.incognito === true) return true;
  if (typeof chrome.windows?.get === 'function' && Number.isInteger(group.windowId)) {
    if (!windowLookups.has(group.windowId)) {
      windowLookups.set(group.windowId, Promise.resolve()
        .then(() => chrome.windows.get(group.windowId)).catch(() => null));
    }
    const window = await windowLookups.get(group.windowId);
    if (typeof window?.incognito === 'boolean') return window.incognito;
  }
  // TabGroup has no incognito field in Chrome. Accept it in older callers or
  // mocks, and otherwise resolve privacy from the member tabs when possible.
  if (typeof group.incognito === 'boolean') return group.incognito;
  if (typeof chrome.tabs?.query === 'function') {
    try {
      const tabs = await chrome.tabs.query({ groupId: group.id });
      if (Array.isArray(tabs) && tabs.length > 0) return tabs.some(tab => tab.incognito);
    } catch {
      // A closed window or inaccessible group cannot establish public state.
    }
  }
  // Avoid storing a title whose window privacy could not be established.
  return true;
}

/**
 * Give every group without a starting point one, on a worker start. A stored
 * one is kept: the rename that woke the worker is told by the difference. So
 * is a note that the group had no title, whose first title is still to be
 * learned. `noteUntitled` notes the groups that have no title now.
 */
export async function seedGroupTitleBaselines(groups, { noteUntitled = false } = {}) {
  const titles = new Map();
  const colors = new Map();
  const windowLookups = new Map();
  for (const group of Array.isArray(groups) ? groups : []) {
    if (!group || !Number.isInteger(group.id) || group.id < 0) continue;
    const incognito = await groupIsPrivate(group, windowLookups);
    if (await usePrivateState(group.id, { incognito })) {
      if (group.title) privateBaselines.set(group.id, group.title);
    } else if (group.title || noteUntitled) {
      titles.set(group.id, group.title || '');
      if (group.title && group.color) colors.set(group.id, group.color);
    }
  }
  const shared = [...titles].filter(([groupId]) => !privateGroupIds.has(groupId));
  if (shared.length === 0) return;
  const known = await chrome.storage.session.get(shared.flatMap(([groupId]) => stateKeys(groupId)));
  const fresh = {};
  for (const [groupId, title] of shared) {
    if (!(baselineKey(groupId) in known) && !(untitledKey(groupId) in known)) {
      if (title) fresh[baselineKey(groupId)] = title;
      else fresh[untitledKey(groupId)] = Date.now();
    }
    // The event that woke the worker may be a new pick, so a known colour stays.
    if (colors.has(groupId) && !(colorKey(groupId) in known)) fresh[colorKey(groupId)] = colors.get(groupId);
  }
  if (Object.keys(fresh).length > 0) await chrome.storage.session.set(fresh);
}

export async function removeGroupState(groupId) {
  privateGroupIds.delete(groupId);
  privateBaselines.delete(groupId);
  privateExpectedUpdates.delete(groupId);
  await chrome.storage.session.remove(stateKeys(groupId));
}
