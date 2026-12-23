/**
 * Foldnex - Background Service Worker (Manifest V3)
 * Handles toolbar clicks, keyboard shortcuts, background grouping, and continuous learning.
 */

import { applyPlanOffer, cancelPlanWork, executeTabGrouping, getPlanOffer, scrubRunRecordNames, ungroupAllTabs } from './src/grouper.js';
import {
  fingerprintTab, LearningCache, normalizeUserGroupName, PlanMemory, PlanOfferStore, readResetEpoch, WindowPlanStore
} from './src/cache-engine.js';
import { PROVIDER_CATALOG, providerSettingKey } from './src/ai-engine.js';
import { createOperationTracker } from './src/operation-state.js';
import { createToolbar, DEFAULT_IDLE_TITLE } from './src/toolbar.js';
import { createBackgroundClassifier } from './src/background-classifier.js';
import { loadSettings, saveEngineChoice } from './src/settings.js';
import {
  consumeProgrammaticGroupUpdate,
  getGroupTitleBaseline,
  removeGroupState,
  seedGroupTitleBaselines,
  setGroupTitleBaseline
} from './src/group-state.js';

// API keys live in storage.local and should only be readable by trusted
// extension pages and the service worker, never by a future content script.
chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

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
    reconcileOfferPopups();
  }
});
const BUSY_ERROR = 'Grouping already in progress';

// Watches tab events for Auto-group's local attach. No engine labels or
// prepares anything in the background.
const backgroundClassifier = createBackgroundClassifier();
let backgroundSettingsRevision = 0;
const BACKGROUND_SETTING_KEYS = new Set([
  'autoGroupNewTabs', 'provider', 'groupingStrategy',
  'geminiModel', 'geminiReasoningEffort', 'openaiPriority',
  ...Object.keys(PROVIDER_CATALOG).flatMap(provider => ['baseUrl', 'model', 'reasoningEffort'].map(suffix => providerSettingKey(provider, suffix)))
]);
const BACKGROUND_SECRET_KEYS = new Set([
  'geminiApiKey', 'openaiOAuthToken',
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
const toolbar = createToolbar({
  action: chrome.action,
  queryTabs: windowId => chrome.tabs.query({ windowId }),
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
  reconcileOfferPopups(windowId);
  tellPopup({ type: 'PLAN_OFFER_READY', windowId });
}

/** Tell an open popup that a late plan will not be offered after all. */
function announcePlanFailed(windowId) {
  lateSettledCount.set(windowId, (lateSettledCount.get(windowId) || 0) + 1);
  toolbar.setPending(windowId, false);
  operations.lateSettled(windowId);
  reconcileOfferPopups(windowId);
  tellPopup({ type: 'PLAN_OFFER_FAILED', windowId });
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
 * Core execution trigger with badge animation and re-entrancy mutex
 */
async function triggerOneClickGrouping(windowId) {
  if (!Number.isInteger(windowId) || windowId < 0) throw new Error('No target window');
  const operation = operations.begin('cleanup', windowId);
  if (!operation) {
    console.warn('[Foldnex] Grouping already in progress. Ignoring duplicate trigger.');
    return { success: false, error: BUSY_ERROR };
  }

  let result = null;
  let threw = false;
  const settledBefore = lateSettledCount.get(windowId) || 0;
  try {
    // Cancel any Auto-group attach in flight so it cannot move a tab mid-cleanup.
    await pauseAndSettleAttaches();
    toolbar.loading(windowId, 'cleanup');
    result = await executeTabGrouping(windowId, null, {
      onPlanOffer: announcePlanOffer,
      onPlanFailed: announcePlanFailed,
      onPhase: update => operation.phase(update)
    });
    return result;
  } catch (err) {
    threw = true;
    console.error('[Foldnex] Grouping failed:', err);
    toolbar.finish(windowId, 'cleanup', null, { error: true, duplicatesClosed: err.duplicateTabsClosed });

    // If key/model missing, open options page for friendly user onboarding
    if (err.message.includes('not configured') || err.message.includes('API key') || err.message.includes('unsupported')) {
      chrome.runtime.openOptionsPage();
    }
    throw err;
  } finally {
    if (!threw) {
      // A late reply that already settled is not "still waiting".
      const settled = (lateSettledCount.get(windowId) || 0) !== settledBefore;
      toolbar.finish(windowId, 'cleanup', settled && result?.planPending ? { ...result, planPending: false } : result);
    }
    operation.finish(result, { error: threw, lateReply: Boolean(result?.planPending) });
    backgroundClassifier.resume();
  }
}

/**
 * Ungroup a window with the background paused, so an auto-group already
 * running cannot regroup it, and stop treating its tabs as new. It takes the
 * same lock as cleanup and Apply, so none of them interleave.
 */
async function ungroupWindow(windowId) {
  if (!Number.isInteger(windowId) || windowId < 0) throw new Error('No target window');
  const operation = operations.begin('ungroup', windowId);
  if (!operation) throw new Error(BUSY_ERROR);
  let result = null;
  let threw = false;
  try {
    operation.phase({ phase: 'ungrouping' });
    await pauseAndSettleAttaches();
    toolbar.loading(windowId, 'ungroup');
    result = await ungroupAllTabs(windowId);
    await backgroundClassifier.noteWindowUngrouped(windowId);
    return result;
  } catch (err) {
    threw = true;
    throw err;
  } finally {
    toolbar.finish(windowId, 'ungroup', result, { error: threw });
    operation.finish(result, { error: threw });
    backgroundClassifier.resume();
  }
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

// Expose helper on global scope for debugging and testing
globalThis.triggerOneClickGrouping = triggerOneClickGrouping;
globalThis.ungroupAllTabs = ungroupAllTabs;

/**
 * Handle Toolbar Icon Click
 * Fires when user clicks extension icon (when 1-click mode is enabled)
 */
chrome.action.onClicked.addListener(async (tab) => {
  console.log('[Foldnex] Toolbar icon clicked! Starting 1-click grouping...');
  await triggerOneClickGrouping(tab.windowId);
});

/**
 * Handle Keyboard Shortcut (e.g. Alt+G / Cmd+Shift+G)
 */
chrome.commands.onCommand.addListener(async (command, tab) => {
  if (!tab) return;
  console.log('[Foldnex] Shortcut received:', command);
  if (command === 'group-tabs') {
    await triggerOneClickGrouping(tab?.windowId);
  } else if (command === 'ungroup-tabs') {
    try {
      await ungroupWindow(tab?.windowId);
    } catch (err) {
      console.error('[Foldnex] Ungroup shortcut failed:', err);
    }
  }
});

// The last colour seen on each group, beside its title baseline. Regular
// windows only: the listener below returns before this for a private group.
const groupColorKey = groupId => `foldnex_group_color_baseline_${groupId}`;

/** Record a group's colour; returns whether it differs from the last one known (true when none is). */
async function noteGroupColor(group) {
  const key = groupColorKey(group.id);
  const known = (await chrome.storage.session.get(key))[key];
  if (known === group.color) return false;
  await chrome.storage.session.set({ [key]: group.color });
  return true;
}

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

/**
 * Adaptive Learning: Detect User Renaming Tab Groups, or recolouring a group
 * they named. A new colour on a name Foldnex chose teaches nothing: learning
 * it would turn that name into the user's.
 * Differentiates Foldnex programmatic updates from human user corrections,
 * batches storage writes, and strictly respects Incognito privacy.
 */
chrome.tabGroups.onUpdated.addListener(async (group) => {
  if (!group.title) return;
  const epoch = await readResetEpoch();
  // TabGroup does not reliably identify private windows. Resolve the member
  // tabs before touching shared title state or learning anything from a name.
  let tabsInGroup;
  try {
    tabsInGroup = await chrome.tabs.query({ groupId: group.id });
  } catch {
    return;
  }
  if (group.incognito || tabsInGroup.length === 0 || tabsInGroup.some(tab => tab.incognito)) return;

  const programmatic = await consumeProgrammaticGroupUpdate(group);
  const recolored = await noteGroupColor(group);
  if (programmatic) return;

  const previousTitle = await getGroupTitleBaseline(group.id);
  if (previousTitle === undefined) {
    // A service-worker restart must not reinterpret an existing title as a
    // user action. Establish the baseline and wait for a later change.
    await setGroupTitleBaseline(group.id, group.title);
    return;
  }
  const renamed = previousTitle !== group.title;
  if (!renamed && !recolored) return;
  if (renamed) await setGroupTitleBaseline(group.id, group.title);

  try {
    const validTabs = tabsInGroup.filter(tab => tab.url && !tab.incognito);
    if (!renamed) {
      const known = await rememberedRename(validTabs, group.title);
      if (!known || known.c === group.color) return;
    }
    if (validTabs.length > 0) {
      await LearningCache.learnGroupRename(validTabs, group.title, group.color, { epoch });
      // Also remember it by tab fingerprints, so the name follows the group
      // when tabs are added or removed.
      const keys = await planKeysForTabs(group.windowId, validTabs.map(tab => tab.id));
      await PlanMemory.recordUserRename({ tabs: validTabs, name: group.title, color: group.color, keys }, { epoch });
      console.log(`[Foldnex] Learned a scoped rename for ${validTabs.length} tabs.`);
    }
  } catch (err) {
    console.warn('[Foldnex] Error learning group update:', err);
  }
});

// Clean up memory registry when a tab group is closed
chrome.tabGroups.onRemoved.addListener((group) => {
  removeGroupState(group.id).catch(err => {
    console.warn('[Foldnex] Failed to clear removed group state:', err);
  });
  chrome.storage.session.remove(groupColorKey(group.id)).catch(err => {
    console.warn('[Foldnex] Failed to clear a removed group colour:', err);
  });
});

chrome.windows.onRemoved.addListener((windowId) => {
  // A late plan for a closed window is dropped, never stored or announced.
  cancelPlanWork(windowId);
  operations.forgetWindow(windowId);
  WindowPlanStore.remove(windowId).catch(err => {
    console.warn('[Foldnex] Failed to clear a closed window plan:', err);
  });
  PlanOfferStore.remove(windowId).catch(err => {
    console.warn('[Foldnex] Failed to clear a closed window plan offer:', err);
  });
  offerPopupWindows.delete(windowId);
  lateSettledCount.delete(windowId);
  toolbar.forget(windowId);
});

/**
 * Manage dynamic popup behavior:
 * If user turns ON "Direct 1-Click Mode", clicking the icon triggers grouping directly.
 * If user turns OFF "Direct 1-Click Mode", clicking the icon opens popup.html.
 * While a verified late grouping waits in a window, direct mode lets that
 * window's tabs open the popup instead (see reconcileOfferPopups).
 */
async function directModeOn(explicitMode) {
  const data = await chrome.storage.sync.get(['oneClickIconMode', 'setupChoice']);
  const isOneClick = typeof explicitMode === 'boolean' ? explicitMode : Boolean(data.oneClickIconMode);
  // Run from toolbar skips the popup, so it waits until the setup card is answered.
  return Boolean(isOneClick && data.setupChoice);
}

async function syncPopupBehavior(explicitMode) {
  const direct = await directModeOn(explicitMode);
  await chrome.action.setPopup({ popup: direct ? '' : 'popup.html' }); // '' enables chrome.action.onClicked
  // A mode change re-decides which windows keep a waiting offer's popup.
  await reconcileOfferPopups(undefined, { direct });
}

// Windows whose tabs currently carry the popup so a waiting late grouping can
// be reached in direct toolbar mode. chrome.action.openPopup is not reliable on
// Chrome 120, and setPopup takes a tab, not a window, so each tab of the window
// is set and tabs that appear or navigate are set again while the offer waits.
const offerPopupWindows = new Set();
let offerReconcile = Promise.resolve();
// Windows to check once the running operation ends.
const deferredOfferChecks = new Set();
const OFFER_TAB_EVENT_DELAY_MS = 150;
const offerTabTimers = new Map();

async function setTabPopups(windowId, popup) {
  let tabs = [];
  try { tabs = await chrome.tabs.query({ windowId }); } catch { return; }
  await Promise.all(tabs.filter(tab => Number.isInteger(tab.id) && !tab.incognito)
    .map(tab => Promise.resolve(chrome.action.setPopup({ tabId: tab.id, popup })).catch(() => {})));
}

/**
 * Make each window's toolbar popup match its offer: in direct mode a window
 * with a verified late grouping opens the popup (where Apply and Keep are);
 * every other window keeps the direct click, and a window whose offer is gone,
 * stale or private goes back to it. `windowId` limits the check to one window
 * (plus any already carrying the popup when it is omitted). Serialised, and
 * left alone while an operation runs. An offer lookup that fails changes nothing.
 */
function reconcileOfferPopups(windowId, { direct = null, force = false } = {}) {
  offerReconcile = offerReconcile.then(async () => {
    if (Number.isInteger(windowId)) deferredOfferChecks.add(windowId);
    if (operations.isBusy()) return;
    const isDirect = direct ?? await directModeOn();
    const windows = new Set([...offerPopupWindows, ...deferredOfferChecks]);
    deferredOfferChecks.clear();
    for (const id of windows) {
      let offered = false;
      if (isDirect) {
        try {
          offered = Boolean(await getPlanOffer(id, { verify: true }));
        } catch {
          continue;
        }
      }
      if (offered) {
        offerPopupWindows.add(id);
        await setTabPopups(id, 'popup.html');
        await toolbar.setOffered(id, true);
      } else if (offerPopupWindows.delete(id) || force) {
        await setTabPopups(id, isDirect ? '' : 'popup.html');
        await toolbar.setOffered(id, false);
      }
    }
  }).catch(err => {
    console.warn('[Foldnex] Could not update the toolbar for a waiting grouping:', err?.message);
  });
  return offerReconcile;
}

/** A tab of a window with a waiting offer: carry the popup, and re-check the offer (membership may have changed). */
function offerWindowTabEvent(windowId) {
  if (!Number.isInteger(windowId) || !offerPopupWindows.has(windowId)) return;
  clearTimeout(offerTabTimers.get(windowId));
  offerTabTimers.set(windowId, setTimeout(() => {
    offerTabTimers.delete(windowId);
    reconcileOfferPopups(windowId);
  }, OFFER_TAB_EVENT_DELAY_MS));
}
chrome.tabs.onActivated?.addListener(info => offerWindowTabEvent(info?.windowId));
chrome.tabs.onAttached?.addListener((tabId, info) => offerWindowTabEvent(info?.newWindowId));
chrome.tabs.onDetached?.addListener((tabId, info) => offerWindowTabEvent(info?.oldWindowId));
chrome.tabs.onMoved?.addListener((tabId, info) => offerWindowTabEvent(info?.windowId));

// Top-level listener for storage changes (handles options page toggles, popup toggles, and cross-device sync)
chrome.storage.onChanged.addListener((changes, areaName) => {
  // Changed settings or a reset can make a waiting offer stale: re-check them.
  if ((areaName === 'sync' && !('oneClickIconMode' in changes)) || (areaName === 'local' && 'foldnex_reset_epoch' in changes)) {
    reconcileOfferPopups();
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
  console.log('[Foldnex] Installed / Updated:', details.reason);
  // Under the settings lock: a choice saved meanwhile is never overwritten.
  await saveEngineChoice({
    provider: 'offline',
    groupingStrategy: 'task',
    oneClickIconMode: false,
    collapseGroupsOnCreation: false
  }, { ifUnset: true });
  // An update moves a saved Gemini Nano engine to Offline smart mode and
  // removes the retired label cache now, before any surface opens (both
  // live in loadSettings).
  await loadSettings().catch(err => {
    console.warn('[Foldnex] Could not migrate saved settings:', err?.message);
  });
  await LearningCache.ensureSchema();
  // The per-tab assignment cache of development builds never shipped.
  await chrome.storage.local.remove('foldnex_tab_assignments_v1');
  await scrubRunNames();
  await syncPopupBehavior();
});

chrome.runtime.onStartup.addListener(async () => {
  startupQuietUntil = Date.now() + STARTUP_QUIET_MS;
  await LearningCache.ensureSchema();
  await scrubRunNames();
  await seedGroupTitleBaselines(await chrome.tabGroups.query({}));
  await syncPopupBehavior();
});

chrome.tabs.onCreated?.addListener(async (tab) => {
  offerWindowTabEvent(tab?.windowId);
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
  offerWindowTabEvent(tab?.windowId);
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
  offerWindowTabEvent(removeInfo?.windowId);
  backgroundClassifier.noteTabRemoved(tabId).catch(err => {
    console.warn('[Foldnex] Could not forget a closed tab:', err?.message);
  });
});

// Clear any stale badges on service worker evaluation
chrome.action.setBadgeText({ text: '' });
syncPopupBehavior().then(async () => {
  // A restarted worker forgot which windows carry the popup: set each one again.
  if (!await directModeOn()) return;
  const windows = await chrome.windows.getAll?.({ windowTypes: ['normal'] }) || [];
  for (const window of windows) if (!window.incognito) await reconcileOfferPopups(window.id, { force: true });
}).catch(() => {});
LearningCache.ensureSchema().catch(err => {
  console.warn('[Foldnex] Could not migrate learning storage:', err);
});
chrome.tabGroups.query({}).then(seedGroupTitleBaselines).catch(err => {
  console.warn('[Foldnex] Could not seed group title baselines:', err);
});

/**
 * Messaging API for Popup & Options Pages
 */
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'TRIGGER_GROUPING') {
    (async () => {
      try {
        const result = await triggerOneClickGrouping(message.windowId);
        // A refused run (one already in progress) is an error for the popup,
        // not a result with no group count.
        if (result?.success === false) sendResponse({ success: false, error: result.error || result.message || 'Grouping failed' });
        else sendResponse({ success: true, result });
      } catch (err) {
        sendResponse(err.duplicateTabsClosed > 0
          ? { success: false, error: err.message, duplicateTabsClosed: err.duplicateTabsClosed }
          : { success: false, error: err.message });
      }
    })();
    return true; // Keep message channel open for async response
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
        reconcileOfferPopups(message.windowId);
        sendResponse({ ok: true, offer });
      } catch (err) {
        sendResponse({ ok: false, offer: null, error: err.message });
      }
    })();
    return true;
  }

  if (message.type === 'APPLY_PLAN_OFFER') {
    (async () => {
      if (!Number.isInteger(message.windowId)) {
        sendResponse({ success: true, result: { success: false, reason: 'none' } });
        return;
      }
      const operation = operations.begin('apply', message.windowId);
      if (!operation) {
        sendResponse({ success: false, error: BUSY_ERROR });
        return;
      }
      let result = null;
      let threw = false;
      try {
        operation.phase({ phase: 'applying' });
        await pauseAndSettleAttaches();
        toolbar.loading(message.windowId, 'apply');
        result = await applyPlanOffer(message.windowId);
        sendResponse({ success: true, result });
      } catch (err) {
        threw = true;
        sendResponse({ success: false, error: err.message });
      } finally {
        toolbar.finish(message.windowId, 'apply', result, { error: threw });
        operation.finish(result, { error: threw });
        backgroundClassifier.resume();
      }
    })();
    return true;
  }

  if (message.type === 'DISMISS_PLAN_OFFER') {
    // "Keep the current grouping": the offer is dropped and nothing on the strip moves.
    (async () => {
      if (!Number.isInteger(message.windowId)) {
        sendResponse({ success: false, error: 'No target window' });
        return;
      }
      if (operations.isBusy()) {
        sendResponse({ success: false, error: BUSY_ERROR });
        return;
      }
      try {
        await PlanOfferStore.remove(message.windowId);
        await reconcileOfferPopups(message.windowId);
        sendResponse({ success: true });
      } catch (err) {
        sendResponse({ success: false, error: err.message });
      }
    })();
    return true;
  }

  if (message.type === 'UNGROUP_ALL') {
    (async () => {
      try {
        const result = await ungroupWindow(message.windowId);
        sendResponse({ success: true, result });
      } catch (err) {
        sendResponse({ success: false, error: err.message });
      }
    })();
    return true;
  }

  if (message.type === 'SYNC_POPUP_MODE') {
    (async () => {
      await syncPopupBehavior();
      sendResponse({ success: true });
    })();
    return true;
  }
});
