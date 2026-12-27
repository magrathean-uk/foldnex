/**
 * Foldnex - Background Service Worker (Manifest V3)
 * Handles toolbar clicks, keyboard shortcuts, background grouping, and continuous learning.
 */

import { executeTabGrouping, ungroupAllTabs } from './src/grouper.js';
import { applyPlanOffer, cancelPlanWork, getPlanOffer } from './src/late-plan.js';
import { scrubRunRecordNames } from './src/run-record.js';
import { forgetStrip } from './src/window-memory.js';
import {
  fingerprintTab, LearningCache, normalizeUserGroupName, PlanMemory, PlanOfferStore, readResetEpoch, WindowPlanStore
} from './src/cache-engine.js';
import { PROVIDER_CATALOG, providerSettingKey } from './src/ai-engine.js';
import { classifyFailure, createOperationTracker } from './src/operation-state.js';
import { createToolbar, DEFAULT_IDLE_TITLE } from './src/toolbar.js';
import { createBackgroundClassifier } from './src/background-classifier.js';
import { ENGINE_HERE_KEY, loadSettings, retryEngineRecord, saveEngineChoice, startEngineRecord } from './src/settings.js';
import {
  consumeProgrammaticGroupUpdate,
  getGroupTitleBaseline,
  noteGroupColor,
  noteUntitledGroup,
  removeGroupState,
  seedGroupTitleBaselines,
  setGroupTitleBaseline,
  untitledGroupSince
} from './src/group-state.js';

// API keys live in storage.local and should only be readable by trusted
// extension pages and the service worker, never by a future content script.
chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

// A new installation whose record of the engine could not be written tries again.
retryEngineRecord().catch(err => {
  console.warn('[Foldnex] Could not note the engine used on this computer:', err?.message);
});

// Transient runtime locks & timers

// The one operation in flight (also the shared lock) and each window's recent
// outcome. Private windows are kept in memory only.
const operations = createOperationTracker({
  isPrivate: async windowId => {
    const tabs = await chrome.tabs.query({ windowId });
    return tabs.length > 0 ? tabs.some(tab => tab.incognito) : null;
  },
  onChange: () => {
    tellPopup({ type: 'OPERATION_STATE_CHANGED' });
    checkToolbar();
  }
});

// Watches tab events for Auto-group's local attach. No engine labels or
// prepares anything in the background.
const backgroundClassifier = createBackgroundClassifier();
let backgroundSettingsRevision = 0;
const BACKGROUND_SETTING_KEYS = new Set([
  'autoGroupNewTabs', 'provider', 'groupingStrategy', 'openaiPriority',
  ...Object.keys(PROVIDER_CATALOG).flatMap(provider => ['baseUrl', 'model'].map(suffix => providerSettingKey(provider, suffix)))
]);
const BACKGROUND_SECRET_KEYS = new Set([
  'openaiOAuthToken',
  ...Object.keys(PROVIDER_CATALOG).map(provider => providerSettingKey(provider, 'apiKey'))
]);

// Tabs Chrome restores in the first seconds after startup are not new tabs.
const STARTUP_QUIET_MS = 20000;
const SESSION_STARTED_KEY = 'foldnex_session_started_v1';
let startupQuietUntil = 0;
let autoGroupSetting = null;

// Session storage is empty after a browser start (or an install, update or
// reload), so the first worker run of a session starts the quiet period even
// when restored tabs' events reach the worker before onStartup.
const workerStartedAt = Date.now();
const sessionChecked = Promise.resolve()
  .then(() => chrome.storage.session.get(SESSION_STARTED_KEY))
  .then(data => {
    if (data?.[SESSION_STARTED_KEY]) return;
    startupQuietUntil = Math.max(startupQuietUntil, workerStartedAt + STARTUP_QUIET_MS);
    return chrome.storage.session.set({ [SESSION_STARTED_KEY]: true });
  })
  .catch(() => {});

/** Whether a tab event now marks a new tab for Auto-group, which attaches it locally. */
async function autoGroupForTabEvents() {
  await sessionChecked;
  autoGroupSetting ??= chrome.storage.sync.get('autoGroupNewTabs')
    .then(data => Boolean(data.autoGroupNewTabs))
    .catch(() => false);
  return (await autoGroupSetting) && Date.now() >= startupQuietUntil;
}

// Badge and title feedback, set per tab for the window that did the work (see
// src/toolbar.js). It needs no global badge, so another window never shows it.
// Only the active tab is read, whatever the number of tabs.
const toolbar = createToolbar({
  action: chrome.action,
  queryTabs: windowId => chrome.tabs.query({ windowId, active: true }),
  idleTitle: chrome.runtime.getManifest?.()?.action?.default_title || DEFAULT_IDLE_TITLE
});
// Late requests that settled, so a result that arrives after them cannot show "waiting".
const lateSettledCount = new Map();

function tellPopup(message) {
  try {
    Promise.resolve(chrome.runtime.sendMessage?.(message)).catch(() => {});
  } catch {
    // No popup is listening.
  }
}

/** Tell an open popup that a late plan is waiting for a window (it re-reads it through GET_PLAN_OFFER). */
function announcePlanOffer(windowId) {
  lateSettledCount.set(windowId, (lateSettledCount.get(windowId) || 0) + 1);
  toolbar.setPending(windowId, false);
  operations.lateSettled(windowId);
  checkToolbar(windowId);
  tellPopup({ type: 'PLAN_OFFER_READY', windowId });
}

/**
 * Tell an open popup that a late plan will not be offered after all, and why
 * (a fixed fallback code and an HTTP status, null when unknown). The reason is
 * kept with the operation for a popup that opens later.
 */
function announcePlanFailed(windowId, failure) {
  const code = typeof failure?.code === 'string' ? failure.code : null;
  const httpStatus = Number.isInteger(failure?.httpStatus) ? failure.httpStatus : null;
  lateSettledCount.set(windowId, (lateSettledCount.get(windowId) || 0) + 1);
  toolbar.setPending(windowId, false);
  operations.lateSettled(windowId, { code, httpStatus });
  checkToolbar(windowId);
  tellPopup({ type: 'PLAN_OFFER_FAILED', windowId, code, httpStatus });
}

// A chrome.tabs.group call an Auto-group attach already issued cannot be
// cancelled. Cleanup, Apply and Ungroup wait this long for it to settle before
// changing membership, then proceed (D34): they set membership themselves.
const ATTACH_SETTLE_MS = 2000;

/** Pause Auto-group and let any attach already in flight settle (bounded). */
async function pauseAndSettleAttaches() {
  backgroundClassifier.pause();
  let timer = null;
  try {
    await Promise.race([
      backgroundClassifier.whenIdle(),
      new Promise(resolve => { timer = setTimeout(resolve, ATTACH_SETTLE_MS); })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Show how an operation ended. A run that promises no late reply supersedes an
 * earlier one that did, so its waiting cue goes. Badge code that throws must
 * never keep the operation lock or leave Auto-group paused.
 */
function showOutcome(windowId, kind, result, options) {
  try {
    if (!result?.planPending) toolbar.setPending(windowId, false);
    toolbar.finish(windowId, kind, result, options);
  } catch (err) {
    console.warn('[Foldnex] Could not show the outcome on the toolbar:', err?.message);
  }
}

/**
 * Run a cleanup, Apply or Ungroup under the shared lock, with Auto-group paused
 * so that an attach cannot move a tab meanwhile. `work` gets the operation to
 * report its phases. Resolves to the answer for the popup and never throws:
 * { success: true, operationId, dispatched, result }, or { success: false,
 * code } with a code of FAILURE_CODES, the operationId when it ran, and the
 * duplicate tabs that were closed before it failed.
 */
async function runOperation(kind, windowId, work) {
  if (!Number.isInteger(windowId) || windowId < 0) return { success: false, code: 'window-closed' };
  const operation = operations.begin(kind, windowId);
  if (!operation) return { success: false, code: 'busy' };

  const { operationId } = operation;
  const settledBefore = lateSettledCount.get(windowId) || 0;
  let result = null;
  let code = null;
  let threw = false;
  let closedBeforeFailure = 0;
  try {
    await learnWaitingNames();
    await pauseAndSettleAttaches();
    toolbar.loading(windowId, kind);
    result = await work(operation);
    // A cleanup that finds no tab at all: the window has closed.
    if (kind === 'cleanup' && result?.success === false) {
      code = 'window-closed';
      return { success: false, code, operationId };
    }
    return { success: true, operationId, dispatched: operation.dispatched(), result };
  } catch (err) {
    threw = true;
    code = classifyFailure(err);
    closedBeforeFailure = Number(err?.duplicateTabsClosed) || 0;
    console.error(`[Foldnex] ${kind} failed:`, err);
    return {
      success: false, code, operationId,
      ...(closedBeforeFailure > 0 ? { duplicateTabsClosed: closedBeforeFailure } : {})
    };
  } finally {
    await dropNamesOfRemovedGroups(windowId);
    // A late reply that already settled is not "still waiting".
    const settled = (lateSettledCount.get(windowId) || 0) !== settledBefore;
    showOutcome(windowId, kind, settled && result?.planPending ? { ...result, planPending: false } : result,
      { error: threw, duplicatesClosed: closedBeforeFailure });
    // The badge now says an offer waits: the check after this run confirms or clears it.
    if (result?.planOffer) offerWindows.add(windowId);
    operation.finish(result ?? { duplicateTabsClosed: closedBeforeFailure }, { error: threw, code, lateReply: Boolean(result?.planPending) });
    backgroundClassifier.resume();
  }
}

/** `fresh` asks for a new plan although an earlier result still fits. */
function cleanUpWindow(windowId, { fresh = false } = {}) {
  return runOperation('cleanup', windowId, operation => executeTabGrouping(windowId, null, {
    fresh,
    onPlanOffer: announcePlanOffer,
    onPlanFailed: announcePlanFailed,
    onPhase: update => operation.phase(update)
  }));
}

/** Ungroup a window and stop treating its tabs as new, so that Auto-group does not regroup them. */
function ungroupWindow(windowId) {
  return runOperation('ungroup', windowId, async operation => {
    operation.phase({ phase: 'ungrouping' });
    const result = await ungroupAllTabs(windowId);
    await backgroundClassifier.noteWindowUngrouped(windowId);
    return result;
  });
}

function applyOffer(windowId) {
  return runOperation('apply', windowId, operation => {
    operation.phase({ phase: 'applying' });
    return applyPlanOffer(windowId);
  });
}

// Set once Settings was opened for an engine that cannot be used.
const ENGINE_SETTINGS_OPENED_KEY = 'foldnex_engine_settings_opened_v1';

/**
 * What only the icon and the shortcuts need after an operation, because no
 * popup explains it: a sign that it was refused because another window is
 * being worked on, and Settings, once per browser session, when the chosen
 * engine cannot be used until its key or its access is put right.
 */
async function followDirectRun(windowId, answer) {
  if (answer.code === 'busy' && operations.activeWindow() !== windowId) toolbar.busy(windowId);
  if (!['auth', 'permission'].includes(answer.result?.fallbackCode)) return;
  if ((await chrome.storage.session.get(ENGINE_SETTINGS_OPENED_KEY))[ENGINE_SETTINGS_OPENED_KEY]) return;
  await chrome.storage.session.set({ [ENGINE_SETTINGS_OPENED_KEY]: true });
  await chrome.runtime.openOptionsPage();
}

/**
 * Auto-group, the engine or a credential changed. No engine works in the
 * background, so an attach in flight under the old settings is dropped.
 */
async function backgroundOptInChanged(revision) {
  if (revision !== backgroundSettingsRevision) return;
  await backgroundClassifier.clear();
}

/** Candidate keys of the stored plan group covering at least half of these tabs. */
async function planKeysForTabs(windowId, tabIds) {
  const plan = await WindowPlanStore.get(windowId);
  const ids = new Set(tabIds);
  let best = null;
  for (const group of plan?.groups || []) {
    const overlap = (group.tabIds || []).filter(id => ids.has(id)).length;
    if (overlap > 0 && overlap >= 0.5 * ids.size && (!best || overlap > best.overlap)) {
      best = { keys: group.keys || [], overlap };
    }
  }
  return best?.keys || [];
}

/**
 * Handle Toolbar Icon Click
 * Fires when user clicks extension icon (when 1-click mode is enabled)
 */
chrome.action.onClicked.addListener(async (tab) => {
  if (!await directModeOn()) {
    // A tab still carrying the direct click after the mode was switched off:
    // clean up nothing, and let the next click open the popup.
    await chrome.action.setPopup({ tabId: tab.id, popup: 'popup.html' });
    return;
  }
  await followDirectRun(tab.windowId, await cleanUpWindow(tab.windowId));
});

/**
 * Handle Keyboard Shortcut (e.g. Alt+G, or Control+Shift+G on a Mac)
 */
chrome.commands.onCommand.addListener(async (command, tab) => {
  if (!tab) return;
  if (command === 'group-tabs') await followDirectRun(tab.windowId, await cleanUpWindow(tab.windowId));
  else if (command === 'ungroup-tabs') await followDirectRun(tab.windowId, await ungroupWindow(tab.windowId));
});

/** The remembered rename that gave these tabs this name (at least half of the smaller side shared), or null. */
async function rememberedRename(tabs, title) {
  const name = normalizeUserGroupName(title);
  const records = (await PlanMemory.read()).names.filter(record => record.s === 'user' && record.n === name);
  if (records.length === 0) return null;
  const fingerprints = new Set(await Promise.all(tabs.map(fingerprintTab)));
  return records.find(record => {
    const shared = record.f.filter(fingerprint => fingerprints.has(fingerprint)).length;
    return shared > 0 && shared * 2 >= Math.min(record.f.length, fingerprints.size);
  }) || null;
}

/** The tabs of a group in a regular window, or null: nothing is noted or learned about a private one. */
async function ordinaryGroupTabs(group) {
  // TabGroup does not reliably identify private windows, so the member tabs decide.
  if (group.incognito) return null;
  try {
    const tabs = await chrome.tabs.query({ groupId: group.id });
    return tabs.length === 0 || tabs.some(tab => tab.incognito) ? null : tabs;
  } catch {
    return null;
  }
}

// Chrome's group editor sets the title on every keystroke. A new title is
// learned once it has stood this long, so that no part of a name is learned.
const NAME_SETTLE_MS = 2000;
// Chrome titles a group it reopens at once; a person needs longer to name one.
const FIRST_NAME_MS = 500;
// The titles that wait, by group, with the group's tabs when it was last seen.
// A worker that stops meanwhile loses at most these.
const waitingNames = new Map();
// Names that wait or are being saved.
const namesInWork = new Set();
// One event at a time, in Chrome's order: the state before Foldnex's own
// update must not be read after that update has been ticked off, and an older
// title must not replace a newer one.
let groupEvents = Promise.resolve();

/** Keep a group's new title until it stands; resolves once it is learned or dropped. */
function waitForName(group, tabs, epoch) {
  let waiting = waitingNames.get(group.id);
  if (!waiting) {
    waiting = {};
    waiting.done = new Promise(resolve => { waiting.settle = resolve; });
    waitingNames.set(group.id, waiting);
    namesInWork.add(waiting.done);
    waiting.done.then(() => namesInWork.delete(waiting.done));
  }
  clearTimeout(waiting.timer);
  Object.assign(waiting, { group, tabs, epoch, timer: setTimeout(() => {
    groupEvents = groupEvents.then(() => learnWaitingName(group.id));
  }, NAME_SETTLE_MS) });
  return waiting.done;
}

/** Take a group's waiting title out of the queue, or null. */
function takeWaitingName(groupId) {
  const waiting = waitingNames.get(groupId);
  if (!waiting) return null;
  waitingNames.delete(groupId);
  clearTimeout(waiting.timer);
  return waiting;
}

/** The title was cleared, put back or replaced by Foldnex: nothing is learned. */
function dropWaitingName(groupId) {
  takeWaitingName(groupId)?.settle();
}

async function learnWaitingName(groupId) {
  const waiting = takeWaitingName(groupId);
  if (!waiting) return;
  const { group, tabs, epoch } = waiting;
  try {
    if (await getGroupTitleBaseline(groupId) === group.title) return;
    await setGroupTitleBaseline(groupId, group.title);
    await learnGroupLook(group, tabs, epoch);
  } catch (err) {
    console.warn('[Foldnex] Could not learn a group name:', err?.message);
  } finally {
    waiting.settle();
  }
}

/** A cleanup, Apply or Ungroup starts: a name typed just before the click counts. */
async function learnWaitingNames() {
  await groupEvents;
  for (const groupId of [...waitingNames.keys()]) learnWaitingName(groupId);
  await Promise.all(namesInWork);
}

/** An operation ends: Chrome can report only later that it removed a group under a half-typed name. */
async function dropNamesOfRemovedGroups(windowId) {
  const waiting = [...waitingNames.values()].map(({ group }) => group).filter(group => group.windowId === windowId);
  if (!waiting.length) return;
  try {
    const open = new Set((await chrome.tabGroups.query({})).map(group => group.id));
    for (const { id } of waiting) if (!open.has(id)) dropWaitingName(id);
  } catch { /* The groups are unknown, so the names keep waiting. */ }
}

/** Save the name and colour that the person gave these tabs. */
async function learnGroupLook(group, tabs, epoch) {
  const named = tabs.filter(tab => tab.url);
  if (named.length === 0) return;
  await LearningCache.learnGroupRename(named, group.title, group.color, { epoch });
  // Also remember it by tab fingerprints, so the name follows the group
  // when tabs are added or removed.
  const keys = await planKeysForTabs(group.windowId, named.map(tab => tab.id));
  await PlanMemory.recordUserRename({ tabs: named, name: group.title, color: group.color, keys }, { epoch });
}

/** Note a group without a title, so that its first title is known for a person's. Restored groups are not noted. */
async function noteUntitled(groupId, seenAt) {
  await sessionChecked;
  if (seenAt >= startupQuietUntil) await noteUntitledGroup(groupId, seenAt);
}

// Foldnex's own new groups are left out: they get their title at once.
chrome.tabGroups.onCreated?.addListener(async (group) => {
  const seenAt = Date.now();
  if (group.title || operations.activeWindow() === group.windowId) return;
  if (await ordinaryGroupTabs(group)) await noteUntitled(group.id, seenAt);
});

/**
 * Learn when the person names or renames a tab group, or recolours a group
 * they named. A new colour on a name Foldnex chose teaches nothing: learning
 * it would turn that name into the person's. Foldnex's own updates are told
 * apart by the record it leaves before each one.
 */
async function readGroupChange(group, seenAt) {
  const epoch = await readResetEpoch();
  const tabs = await ordinaryGroupTabs(group);
  if (!tabs) return;

  if (!group.title) {
    // A cleared title teaches nothing, and neither does what was left of it on the way.
    dropWaitingName(group.id);
    await noteUntitled(group.id, seenAt);
    return;
  }

  if (await consumeProgrammaticGroupUpdate(group)) {
    dropWaitingName(group.id);
    return;
  }
  const recolored = await noteGroupColor(group.id, group.color);
  const knownTitle = await getGroupTitleBaseline(group.id);

  if (knownTitle === undefined) {
    const untitledSince = await untitledGroupSince(group.id);
    if (untitledSince === undefined || seenAt - untitledSince < FIRST_NAME_MS) {
      // This title may have been there before the worker first saw the group:
      // take it as the starting point and wait for a later change.
      await setGroupTitleBaseline(group.id, group.title);
      return;
    }
  }
  if (knownTitle !== group.title) return { learned: waitForName(group, tabs, epoch) };

  // The title is the known one, so whatever was typed in between is gone.
  dropWaitingName(group.id);
  if (!recolored) return;
  try {
    const known = await rememberedRename(tabs, group.title);
    if (known && known.c !== group.color) await learnGroupLook(group, tabs, epoch);
  } catch (err) {
    console.warn('[Foldnex] Could not learn a group colour:', err?.message);
  }
}

chrome.tabGroups.onUpdated.addListener(group => {
  const seenAt = Date.now();
  const read = groupEvents.then(() => readGroupChange(group, seenAt)).catch(err => {
    console.warn('[Foldnex] Could not read a group change:', err?.message);
  });
  // The next event does not wait for a name to stand.
  groupEvents = read;
  return read.then(change => change?.learned);
});

// Clean up memory registry when a tab group is closed
chrome.tabGroups.onRemoved.addListener((group) => {
  // A name given just before is still learned, before its starting point goes.
  // While Foldnex works on the window, its own change can have removed the group
  // under a half-typed name; names from before the click were learned at the start.
  const working = operations.activeWindow() === group.windowId;
  groupEvents = groupEvents
    .then(() => (working ? dropWaitingName(group.id) : learnWaitingName(group.id)))
    .then(() => removeGroupState(group.id))
    .catch(err => {
      console.warn('[Foldnex] Failed to clear removed group state:', err);
    });
});

chrome.windows.onRemoved.addListener((windowId) => {
  // A late plan for a closed window is dropped, never stored or announced.
  cancelPlanWork(windowId);
  operations.forgetWindow(windowId);
  WindowPlanStore.remove(windowId).catch(err => {
    console.warn('[Foldnex] Failed to clear a closed window plan:', err);
  });
  forgetStrip(windowId);
  PlanOfferStore.remove(windowId).catch(err => {
    console.warn('[Foldnex] Failed to clear a closed window plan offer:', err);
  });
  offerWindows.delete(windowId);
  offerChecks.delete(windowId);
  lateSettledCount.delete(windowId);
  toolbar.forget(windowId);
});

/**
 * Manage dynamic popup behavior:
 * If user turns ON "Direct 1-Click Mode", clicking the icon triggers grouping directly.
 * If user turns OFF "Direct 1-Click Mode", clicking the icon opens popup.html.
 * While a verified late grouping waits in a window, direct mode lets that
 * window's tabs open the popup instead (see checkToolbar).
 */
async function directModeOn(explicitMode) {
  const data = await chrome.storage.sync.get(['oneClickIconMode', 'setupChoice']);
  const isOneClick = typeof explicitMode === 'boolean' ? explicitMode : Boolean(data.oneClickIconMode);
  // Run from toolbar skips the popup, so it waits until the setup card is answered.
  return Boolean(isOneClick && data.setupChoice);
}

async function syncPopupBehavior(explicitMode) {
  const direct = await directModeOn(explicitMode);
  toolbar.setDirect(direct);
  await chrome.action.setPopup({ popup: direct ? '' : 'popup.html' }); // '' enables chrome.action.onClicked
  await checkToolbar();
}

// The toolbar mode every open tab follows: 'direct', 'popup', or 'changing'
// while a pass over the tabs is not finished. Session storage lasts exactly as
// long as the values Chrome keeps for a tab, over any number of worker starts.
const TOOLBAR_MODE_KEY = 'foldnex_toolbar_mode_v1';

/**
 * A value set for a tab outlasts the global one, so when the mode changes every
 * tab gets the value of the new mode. This is the only pass over all tabs; one
 * that was cut short is repeated by the next check.
 */
async function followToolbarMode(direct) {
  toolbar.setDirect(direct);
  const mode = direct ? 'direct' : 'popup';
  const followed = (await chrome.storage.session.get(TOOLBAR_MODE_KEY))[TOOLBAR_MODE_KEY];
  if (followed === mode) return;
  // Nothing recorded: the first worker of this browser session, and no tab has a value of its own.
  if (followed) {
    await chrome.storage.session.set({ [TOOLBAR_MODE_KEY]: 'changing' });
    const popup = direct ? '' : 'popup.html';
    const windows = await chrome.windows.getAll?.({ windowTypes: ['normal'] }) || [];
    for (const { id: windowId } of windows.filter(window => !window.incognito)) {
      const tabs = await chrome.tabs.query({ windowId });
      await Promise.all(tabs.filter(tab => Number.isInteger(tab.id) && !tab.incognito)
        .map(tab => Promise.resolve(chrome.action.setPopup({ tabId: tab.id, popup })).catch(() => {})));
      // The tabs of a window with a waiting grouping keep the way to it.
      await toolbar.refresh(windowId);
    }
  }
  await chrome.storage.session.set({ [TOOLBAR_MODE_KEY]: mode });
}

// Windows with a waiting late grouping, in either mode: the tab they show has
// its badge, and in direct toolbar mode the popup to reach it.
// chrome.action.openPopup is not reliable on Chrome 120, and setPopup takes a
// tab, not a window, so the tab a window shows is set, also when it changes.
const offerWindows = new Set();
// Windows to look up in the next check, and whether their offer must be
// verified although the mode does not ask for it.
const offerChecks = new Map();
let toolbarChecks = Promise.resolve();
const OFFER_TAB_EVENT_DELAY_MS = 150;
const offerTabTimers = new Map();

/** A new worker looks again at the windows an earlier one painted or stored an offer for, and at no other. */
async function recallToolbar() {
  for (const windowId of await toolbar.remembered()) offerChecks.set(windowId, true);
  const windows = await chrome.windows.getAll?.({ windowTypes: ['normal'] }) || [];
  const offerKeys = new Map(windows.filter(window => !window.incognito).map(window => [PlanOfferStore.keyFor(window.id), window.id]));
  const stored = await chrome.storage.session.get([...offerKeys.keys()]);
  for (const [key, windowId] of offerKeys) if (key in stored) offerChecks.set(windowId, true);
}

/**
 * Make the toolbar follow the mode and each window's offer: in direct mode a
 * window with a verified late grouping opens the popup (where Apply and Keep
 * are), and one whose offer is gone, stale or private goes back to the direct
 * click. The waiting badge follows the offer in both modes; popup mode leaves
 * checking (and dropping) a stale offer to the popup, except after a worker
 * start, which must not bring its badge back. With `windowId` only that window
 * is looked up, beside any whose check is still due; without it, every window
 * known to have an offer. Serialised, and left alone while an operation runs.
 * An offer lookup that fails changes nothing and is tried again.
 */
function checkToolbar(windowId) {
  if (Number.isInteger(windowId) && !offerChecks.has(windowId)) offerChecks.set(windowId, false);
  toolbarChecks = toolbarChecks.then(async () => {
    if (operations.isBusy()) return;
    const direct = await directModeOn();
    await followToolbarMode(direct).catch(err => {
      console.warn('[Foldnex] Could not set the toolbar mode on every tab:', err?.message);
    });
    const known = Number.isInteger(windowId) ? [] : [...offerWindows];
    const checks = new Map([...known.map(id => [id, false]), ...offerChecks]);
    offerChecks.clear();
    for (const [id, verify] of checks) {
      let offered = false;
      try {
        offered = Boolean(await getPlanOffer(id, { verify: direct || verify }));
      } catch {
        offerChecks.set(id, verify);
        continue;
      }
      if (offered) offerWindows.add(id);
      else offerWindows.delete(id);
      await toolbar.setOffered(id, offered);
    }
  }).catch(err => {
    console.warn('[Foldnex] Could not update the toolbar for a waiting grouping:', err?.message);
  });
  return toolbarChecks;
}

/** The tabs of a window with a waiting offer changed: check whether the offer still fits. */
function offerWindowChanged(windowId) {
  if (!Number.isInteger(windowId) || !offerWindows.has(windowId)) return;
  clearTimeout(offerTabTimers.get(windowId));
  offerTabTimers.set(windowId, setTimeout(() => {
    offerTabTimers.delete(windowId);
    checkToolbar(windowId);
  }, OFFER_TAB_EVENT_DELAY_MS));
}
chrome.tabs.onActivated?.addListener(info => { toolbar.showTab(info?.windowId, info?.tabId); });
chrome.tabs.onAttached?.addListener((tabId, info) => {
  if (!Number.isInteger(info?.newWindowId)) return;
  // A moved tab keeps the popup and badge its old window gave it.
  toolbar.moveTab(tabId, info.newWindowId);
  offerWindowChanged(info.newWindowId);
});
chrome.tabs.onDetached?.addListener((tabId, info) => offerWindowChanged(info?.oldWindowId));

// Top-level listener for storage changes (handles options page toggles, popup toggles, and cross-device sync)
chrome.storage.onChanged.addListener((changes, areaName) => {
  // Changed settings or a reset can make a waiting offer stale: re-check them.
  if ((areaName === 'sync' && !('oneClickIconMode' in changes)) || (areaName === 'local' && ('foldnex_reset_epoch' in changes || ENGINE_HERE_KEY in changes))) {
    checkToolbar();
  }
  if (areaName === 'sync' && 'oneClickIconMode' in changes) {
    syncPopupBehavior(Boolean(changes.oneClickIconMode.newValue));
  } else if (areaName === 'sync' && 'setupChoice' in changes) {
    syncPopupBehavior();
  }
  if (areaName === 'sync' && 'autoGroupNewTabs' in changes) {
    const enabled = Boolean(changes.autoGroupNewTabs.newValue);
    autoGroupSetting = Promise.resolve(enabled);
    backgroundClassifier.setAutoGroup(enabled).catch(err => {
      console.warn('[Foldnex] Could not reset new-tab tracking:', err?.message);
    });
  }
  const backgroundChanged = (areaName === 'sync' && Object.keys(changes).some(key => BACKGROUND_SETTING_KEYS.has(key) || BACKGROUND_SECRET_KEYS.has(key)))
    || (areaName === 'local' && Object.keys(changes).some(key => BACKGROUND_SECRET_KEYS.has(key) || key === 'foldnex_reset_epoch'));
  if (backgroundChanged) {
    // Abort before any asynchronous settings read. Allowed-to-allowed engine
    // and endpoint changes must not carry an older tab admission into a request.
    backgroundClassifier.invalidate();
    const revision = ++backgroundSettingsRevision;
    backgroundOptInChanged(revision).catch(err => {
      console.warn('[Foldnex] Could not apply the background setting:', err?.message);
    });
  }
});

// Earlier versions kept group names in run diagnostics; remove them.
async function scrubRunNames() {
  try {
    await scrubRunRecordNames();
  } catch (err) {
    console.warn('[Foldnex] Could not clean old diagnostics:', err?.message);
  }
}

// Initialize on install or startup
chrome.runtime.onInstalled.addListener(async (details) => {
  // Under the settings lock: a choice saved meanwhile is never overwritten.
  // The steps after it do not depend on it, so a failure must not skip them.
  await saveEngineChoice({
    provider: 'offline',
    groupingStrategy: 'task',
    oneClickIconMode: false,
    collapseGroupsOnCreation: false
  }, { ifUnset: true }).catch(err => {
    console.warn('[Foldnex] Could not save the first settings:', err?.message);
  });
  // An update moves a saved Gemini Nano engine to Offline smart mode and
  // removes the retired label cache now, before any surface opens (both
  // live in loadSettings).
  await loadSettings().catch(err => {
    console.warn('[Foldnex] Could not migrate saved settings:', err?.message);
  });
  // After those moves, so that the engine they leave is the one noted.
  // Without a record a synced engine would count as chosen here: try twice.
  const noteEngine = () => startEngineRecord({ fresh: details?.reason === 'install' });
  await noteEngine().catch(noteEngine).catch(err => {
    console.warn('[Foldnex] Could not note the engine used on this computer:', err?.message);
  });
  await LearningCache.ensureSchema();
  // The per-tab assignment cache of development builds never shipped.
  await chrome.storage.local.remove('foldnex_tab_assignments_v1');
  await scrubRunNames();
  await syncPopupBehavior();
});

/** Take the present title of each group not seen before as its starting point. */
async function seedGroupNames() {
  const groups = await chrome.tabGroups.query({});
  await sessionChecked;
  await seedGroupTitleBaselines(groups, { noteUntitled: Date.now() >= startupQuietUntil });
}

chrome.runtime.onStartup.addListener(async () => {
  startupQuietUntil = Date.now() + STARTUP_QUIET_MS;
  await LearningCache.ensureSchema();
  await scrubRunNames();
  await seedGroupNames();
  await syncPopupBehavior();
});

chrome.tabs.onCreated?.addListener(async (tab) => {
  offerWindowChanged(tab?.windowId);
  if (tab?.incognito) return;
  const revision = backgroundSettingsRevision;
  try {
    const autoGroup = await autoGroupForTabEvents();
    if (revision !== backgroundSettingsRevision) return;
    await backgroundClassifier.noteTabCreated(tab, { autoGroup });
  } catch (err) {
    console.warn('[Foldnex] Could not track a new tab:', err?.message);
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  // Chrome drops a tab's badge and popup when it opens another page.
  if (tab?.active && (changeInfo?.status || changeInfo?.url)) toolbar.showTab(tab.windowId, tabId);
  offerWindowChanged(tab?.windowId);
  if (tab?.incognito) return;
  const revision = backgroundSettingsRevision;
  try {
    const autoGroup = await autoGroupForTabEvents();
    if (revision !== backgroundSettingsRevision) return;
    await backgroundClassifier.noteTabUpdated(tabId, changeInfo, tab, { autoGroup });
  } catch (err) {
    console.warn('[Foldnex] Could not track a tab update:', err?.message);
  }
});

chrome.tabs.onRemoved?.addListener((tabId, removeInfo) => {
  toolbar.forgetTab(tabId);
  offerWindowChanged(removeInfo?.windowId);
  backgroundClassifier.noteTabRemoved(tabId).catch(err => {
    console.warn('[Foldnex] Could not forget a closed tab:', err?.message);
  });
});

// Clear any stale badges on service worker evaluation
chrome.action.setBadgeText({ text: '' });
toolbarChecks = toolbarChecks.then(recallToolbar).catch(err => {
  console.warn('[Foldnex] Could not read the toolbar state of an earlier worker:', err?.message);
});
syncPopupBehavior().catch(() => {});
LearningCache.ensureSchema().catch(err => {
  console.warn('[Foldnex] Could not migrate learning storage:', err);
});
seedGroupNames().catch(err => {
  console.warn('[Foldnex] Could not seed group title baselines:', err);
});

/**
 * Messaging API for Popup & Options Pages
 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'TRIGGER_GROUPING') {
    cleanUpWindow(message.windowId, { fresh: message.fresh === true }).then(sendResponse);
    return true; // Keep message channel open for async response
  }

  if (message.type === 'OPERATION_SHOWN') {
    operations.markShown(message.operationId).then(() => sendResponse({ ok: true }));
    return true;
  }

  // Settings cleared the last run: how the last operation in each window ended goes too.
  if (message.type === 'CLEAR_FINISHED_OPERATIONS') {
    operations.clearFinished().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'getOperationState') {
    (async () => {
      try {
        const windowId = Number.isInteger(message.windowId) ? message.windowId : null;
        const state = await operations.snapshot(windowId, { incognito: typeof message.incognito === 'boolean' ? message.incognito : null });
        sendResponse({ ok: true, state });
      } catch (err) {
        sendResponse({ ok: false, state: null });
      }
    })();
    return true;
  }

  if (message.type === 'GET_PLAN_OFFER') {
    (async () => {
      try {
        const offer = Number.isInteger(message.windowId) ? await getPlanOffer(message.windowId, { verify: true }) : null;
        // The popup follows what the lookup found: set for a waiting offer, taken back once it is gone or stale.
        checkToolbar(message.windowId);
        sendResponse({ ok: true, offer });
      } catch (err) {
        console.warn('[Foldnex] Could not look up a waiting grouping:', err?.message);
        sendResponse({ ok: false, offer: null });
      }
    })();
    return true;
  }

  if (message.type === 'APPLY_PLAN_OFFER') {
    applyOffer(message.windowId).then(sendResponse);
    return true;
  }

  if (message.type === 'DISMISS_PLAN_OFFER') {
    // "Keep the current grouping": the offer is dropped and nothing on the strip moves.
    (async () => {
      if (!Number.isInteger(message.windowId)) {
        sendResponse({ success: false, code: 'window-closed' });
        return;
      }
      if (operations.isBusy()) {
        sendResponse({ success: false, code: 'busy' });
        return;
      }
      try {
        await PlanOfferStore.remove(message.windowId);
        await checkToolbar(message.windowId);
        sendResponse({ success: true });
      } catch (err) {
        console.warn('[Foldnex] Could not drop a waiting grouping:', err?.message);
        sendResponse({ success: false, code: classifyFailure(err) });
      }
    })();
    return true;
  }

  if (message.type === 'UNGROUP_ALL') {
    ungroupWindow(message.windowId).then(sendResponse);
    return true;
  }
});
