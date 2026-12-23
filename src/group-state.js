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

async function usePrivateState(groupId, options) {
  if (options?.incognito !== true && !privateGroupIds.has(groupId)) return false;
  if (!privateGroupIds.has(groupId)) {
    privateGroupIds.add(groupId);
    // Remove bookkeeping an older version may have stored for this private
    // group. No private title or record is sent to any storage area.
    await chrome.storage?.session?.remove([expectedKey(groupId), baselineKey(groupId), colorKey(groupId)]);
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

export async function seedGroupTitleBaselines(groups) {
  const baselines = new Map();
  const colors = new Map();
  const windowLookups = new Map();
  for (const group of Array.isArray(groups) ? groups : []) {
    if (!group || !Number.isInteger(group.id) || group.id < 0) continue;
    const incognito = await groupIsPrivate(group, windowLookups);
    if (await usePrivateState(group.id, { incognito })) {
      if (group.title) privateBaselines.set(group.id, group.title);
    } else if (group.title) {
      baselines.set(group.id, group.title);
      if (group.color) colors.set(group.id, group.color);
    }
  }
  const shared = Object.fromEntries([...baselines]
    .filter(([groupId]) => !privateGroupIds.has(groupId))
    .map(([groupId, title]) => [baselineKey(groupId), title]));
  if (Object.keys(shared).length > 0) await chrome.storage.session.set(shared);
  // Only colours not known yet: the event that woke the worker may be a new pick.
  const keys = [...colors.keys()].filter(groupId => !privateGroupIds.has(groupId)).map(colorKey);
  if (keys.length === 0) return;
  const known = await chrome.storage.session.get(keys);
  const missing = [...colors].filter(([groupId]) => keys.includes(colorKey(groupId)) && known[colorKey(groupId)] === undefined);
  if (missing.length > 0) await chrome.storage.session.set(Object.fromEntries(missing.map(([groupId, color]) => [colorKey(groupId), color])));
}

export async function removeGroupState(groupId) {
  privateGroupIds.delete(groupId);
  privateBaselines.delete(groupId);
  privateExpectedUpdates.delete(groupId);
  await chrome.storage.session.remove([expectedKey(groupId), baselineKey(groupId), colorKey(groupId)]);
}

export const GROUP_STATE_KEYS = Object.freeze({
  EXPECTED_UPDATE_PREFIX,
  GROUP_BASELINE_PREFIX
});
