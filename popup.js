/**
 * Foldnex - Popup Interface Controller
 */

import { PlanOfferStore } from './src/cache-engine.js';
import { describeEngineElsewhere } from './src/effective-behaviour.js';
import { describeCommand } from './src/shortcuts.js';
import {
  PROVIDER_CATALOG,
  engineSettings,
  hasProviderHostAccess,
  isOpenAIResponsesOnlyModel,
  providerHost,
  requestProviderHostAccess,
  planReasoningEffort,
  providerSettingKey,
  resolveProvider,
  resolveProviderEndpoint,
  sendsPlanRequest,
  sendsTabData,
  setupAnswerFor
} from './src/ai-engine.js';
import { findDuplicateTabs } from './src/duplicates.js';
import { usesPlanRequest } from './src/run-scope.js';
import { getGroupableTabs } from './src/strip.js';
import { describeLateFailure, describeOfferOrigin, describeResult, isReusedResult, OLLAMA_ORIGINS_SETTING, plural } from './src/result-text.js';
import {
  choiceMovedOn,
  confirmEngineHere,
  ENGINE_HERE_KEY,
  engineToConfirm,
  hasOpenaiProfile,
  loadSettings,
  OPENAI_ADDRESS_NOTICE_KEY,
  saveEngineChoice,
  saveGroupingStrategy,
  settingsHere
} from './src/settings.js';

// DOM elements
const tabCountLabel = document.getElementById('tabCountLabel');
const btnGroupTabs = document.getElementById('btnGroupTabs');
const btnUngroup = document.getElementById('btnUngroup');
const btnOptions = document.getElementById('btnOptions');
const linkManageRules = document.getElementById('linkManageRules');
const statusBox = document.getElementById('statusBox');
const statusWord = document.getElementById('statusWord');
const statusMessage = document.getElementById('statusMessage');
const btnFreshPlan = document.getElementById('btnFreshPlan');
const activityMeter = document.getElementById('activityMeter');
const btnGroupText = btnGroupTabs.querySelector('.btn-text');
const windowKicker = document.getElementById('windowKicker');
const groupRegister = document.getElementById('groupRegister');
const groupList = document.getElementById('groupList');
const btnGroupRegister = document.getElementById('btnGroupRegister');
const groupSummary = document.getElementById('groupSummary');
const engineNote = document.getElementById('engineNote');
const engineNoteWord = document.getElementById('engineNoteWord');
const engineNoteAction = document.getElementById('engineNoteAction');
const engineNoteActions = document.getElementById('engineNoteActions');
const btnNoteSettings = document.getElementById('btnNoteSettings');
const btnUseOffline = document.getElementById('btnUseOffline');
const engineNotice = document.getElementById('engineNotice');
const engineNoticeText = document.getElementById('engineNoticeText');
const btnEngineNotice = document.getElementById('btnEngineNotice');
const btnEngineRow = document.getElementById('btnEngineRow');
const enginePanel = document.getElementById('enginePanel');
const engineStrategyLabel = document.getElementById('engineStrategyLabel');
const engineSummary = document.getElementById('engineSummary');
const btnEngineSettings = document.getElementById('btnEngineSettings');
const engineBadge = document.getElementById('engineBadge');
const strategyInputs = document.querySelectorAll('input[name="groupingStrategy"]');
const providerSelect = document.getElementById('providerSelect');
const modelReasoningSummary = document.getElementById('modelReasoningSummary');
const tabShortcut = document.getElementById('tabShortcut');
const engineHint = document.getElementById('engineHint');
const statLastGrouped = document.getElementById('statLastGrouped');
const toggleOneClickMode = document.getElementById('toggleOneClickMode');
const setupCard = document.getElementById('setupCard');
const setupChoices = setupCard.querySelectorAll('.setup-choice');
const setupKeepChoice = document.getElementById('setupKeepChoice');
const setupKeepCopy = document.getElementById('setupKeepCopy');
const setupCloudCopy = document.getElementById('setupCloudCopy');
const decision = document.getElementById('decision');
const decisionWindow = document.getElementById('decisionWindow');
const decisionDestination = document.getElementById('decisionDestination');
const btnRetryScan = document.getElementById('btnRetryScan');
const closingBlock = document.getElementById('closing');
const btnClosing = document.getElementById('btnClosing');
const closingList = document.getElementById('closingList');
const actionNote = document.getElementById('actionNote');
const planOffer = document.getElementById('planOffer');
const btnApplyPlan = document.getElementById('btnApplyPlan');
const btnKeepPlan = document.getElementById('btnKeepPlan');
const btnRetryOffer = document.getElementById('btnRetryOffer');
const planOfferTitle = document.getElementById('planOfferTitle');
const planOfferDetail = document.getElementById('planOfferDetail');
const planOfferGroups = document.getElementById('planOfferGroups');
const OLLAMA_BASE_URL_KEY = providerSettingKey('ollama', 'baseUrl');
const providerPreferenceKeys = [
  ...Object.keys(PROVIDER_CATALOG).filter(sendsPlanRequest).map(id => providerSettingKey(id, 'model')),
  OLLAMA_BASE_URL_KEY
];
// Engines that need a key and send tab data to a provider; Ollama runs on this device.
const CLOUD_PROVIDERS = Object.keys(PROVIDER_CATALOG).filter(id => sendsTabData({ provider: id }));
let setupBusy = false;
let latestPopupRun = null;
let engineStatusRevision = 0;
// The window this popup acts on, once known; late plans are offered for it.
// A private window's popup never looks for one.
let popupWindowId = null;
let popupIncognito = false;
// Run history is read only once this popup knows its window is ordinary.
let windowKnown = false;
let windowResolution = Promise.resolve();
const RUN_CLEARED_KEY = 'foldnex_run_history_cleared_at';
async function historyAllowed() {
  await windowResolution;
  return windowKnown && !popupIncognito;
}
// Set while the status promises a late plan, until it is offered or fails.
let planPendingWindowId = null;
// While a cleanup runs, a late-plan event for its window waits for the
// cleanup's response, which then settles from the verified offer lookup.
let cleanupRunning = false;
let planEventDuringCleanup = null;
// The last lookup of a late plan, for a stored result that points to one.
let offerLookup = Promise.resolve();

// What the action needs before it is offered: the window (and whether it is
// private), the tab scan and the engine settings. Each is 'pending', 'ok' or 'failed'.
const readiness = { window: 'pending', scan: 'pending', engine: 'pending' };
// A scan or engine read that takes this long offers Retry beside the waiting text.
const SCAN_SLOW_MS = 4000;
// A refresh shorter than this leaves the last text up: only the button waits.
const REFRESH_QUIET_MS = 300;
let windowRevision = 0;
let scanRevision = 0;
let scanSlowTimer = null;
let refreshSlowTimer = null;
let scanSlow = false;
let refreshSlow = false;
// Whether the decision block shows facts, as opposed to waiting or an error.
let decisionDrawn = false;
// What the last scan found: the window's tabs, as the cleanup would read them.
let windowFacts = null;
// The pages listed as closing, and whether the line about where data goes has something to say.
let closingPages = [];
let destinationShown = false;
let statusBusy = false;

// What the worker says is running or just finished (getOperationState): the
// source of truth for progress, whatever this popup was open for.
let operationView = { active: null, other: null, recent: null, lateReply: false, lateFailure: null };
let operationRevision = 0;
// Set while the status box shows the "busy in another window" notice.
let operationNotice = false;
// Results this popup has shown, by operation (a failed late reply under a name of its own).
const shownOutcomes = new Set();
const lateFailureName = failure => `late ${failure.operationId}`;
// Set while this popup waits for the answer to its own action: that answer says how it ended.
let ownActionRunning = false;

// The status word that leads the line for each kind of status.
const STATUS_WORDS = { loading: 'Working', success: 'Done', warning: 'Notice', error: 'Failed' };
const BUTTON_LABEL = 'Clean up and group';

/** Write a text only when it changed, so that a live region does not read it out again. */
function setText(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

/**
 * Show a status under the tab count: a status word, then the message. While
 * something runs the activity meter shows and the button waits. `fresh` offers
 * a new grouping next to a reused one.
 */
function showStatus(msg, type = 'loading', word = STATUS_WORDS[type], { fromOperation = false, fresh = false } = {}) {
  // Active work in this window keeps the status: an incidental message (a
  // setup change, a late-plan event) must not replace it.
  if (!fromOperation && type !== 'loading' && operationView.active) return;
  operationNotice = fromOperation && operationNotice;
  statusBox.className = `status-box ${type}`;
  statusBox.classList.remove('hidden');
  btnFreshPlan.classList.toggle('hidden', !fresh);
  setText(statusWord, word || '');
  setText(statusMessage, msg);

  statusBusy = type === 'loading';
  if (statusBusy) activityMeter.classList.remove('hidden');
  else {
    activityMeter.classList.add('hidden');
    setButtonRunning(false);
  }
  syncActionEnabled();
}

/** True when the last scan found no tab to close and too few to group. */
const nothingToDo = () => Boolean(windowFacts) && windowFacts.closing === 0 && windowFacts.groupableAfter < 2;

/** The action waits for a running status and for every fact the decision block states, and needs something to do. */
function syncActionEnabled() {
  // The worker runs one operation at a time, whatever the window: while it
  // does, none of the three actions is offered, however this popup got here.
  const working = statusBusy || Boolean(operationView.active || operationView.other);
  btnGroupTabs.disabled = working || Object.values(readiness).some(state => state !== 'ok') || nothingToDo();
  btnFreshPlan.disabled = btnGroupTabs.disabled;
  btnUngroup.disabled = working;
  // A plan made with another engine waits until that engine is chosen again.
  btnApplyPlan.disabled = working || Boolean(lastOffer?.settingsChanged);
  btnKeepPlan.disabled = working;
  btnRetryOffer.disabled = working;
  // While a cleanup runs the status says what is happening; what a click would
  // do was read before it started.
  const cleaning = cleanupRunning || operationView.active?.kind === 'cleanup';
  decision.classList.toggle('hidden', cleaning);
  closingBlock.classList.toggle('hidden', cleaning || closingPages.length === 0);
  actionNote.classList.toggle('hidden', cleaning || closingPages.length === 0);
  decisionDestination.classList.toggle('hidden', cleaning || !destinationShown);
}

function setReady(part, state) {
  readiness[part] = state;
  if (state === 'pending') armSlowTimer();
  syncActionEnabled();
  renderDecision();
}

function setButtonRunning(running) {
  btnGroupTabs.classList.toggle('running', running);
  if (btnGroupText) btnGroupText.textContent = running ? 'Cleaning up' : BUTTON_LABEL;
}

// What the offer strip last knew: the verified offer, or a failed lookup.
let lastOffer = null;
// A late grouping was announced, but could not be looked up yet.
let offerUnchecked = false;

/** "just now", "2 minutes ago": how long ago a late grouping was found or an operation ended. */
function ageOf(createdAt, now = Date.now()) {
  const minutes = Math.floor((now - Number(createdAt)) / 60000);
  if (!Number.isFinite(minutes) || minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
}

/**
 * The offer strip: nothing, a verified offer (count, age, its groups, Apply or
 * Keep) or a failed lookup, which says so and offers another check instead of "none".
 */
function showPlanOffer(visible, { offer = undefined, failed = false } = {}) {
  if (offer !== undefined) lastOffer = offer;
  if (!visible) lastOffer = null;
  if (!failed) offerUnchecked = false;
  const known = Number(lastOffer?.groups);
  planOffer.classList.toggle('hidden', !visible);
  btnApplyPlan.classList.toggle('hidden', failed);
  btnKeepPlan.classList.toggle('hidden', failed);
  btnRetryOffer.classList.toggle('hidden', !failed);
  if (failed) {
    planOfferTitle.textContent = 'Could not check for a late grouping.';
    planOfferDetail.textContent = 'Nothing has changed in this window.';
  } else {
    planOfferTitle.textContent = 'Late grouping ready.';
    const settings = runSettings();
    const madeWith = lastOffer?.madeWith || {};
    const proposed = Number.isInteger(known) && known > 0
      ? `${plural(known, 'group is', 'groups are')} proposed${lastOffer?.createdAt ? `, found ${ageOf(lastOffer.createdAt)}` : ''}. `
      : 'A grouping is proposed. ';
    planOfferDetail.textContent = lastOffer?.settingsChanged
      ? `${describeOfferOrigin({
        madeWith,
        engineName: engineName(madeWith.provider),
        sameEngine: madeWith.provider === settings.provider,
        sameStrategy: (madeWith.strategy === 'site') === (settings.groupingStrategy === 'site')
      })} Keep current drops it.`
      : `${proposed}Your current grouping stays in place until you apply it. Keep current drops the late one.`;
  }
  const rows = (failed ? [] : lastOffer?.proposedGroups || [])
    .map(group => groupRow(group.name, group.color, group.tabIds.length));
  planOfferGroups.textContent = '';
  planOfferGroups.append(...rows);
  planOfferGroups.classList.toggle('hidden', rows.length === 0);
  syncActionEnabled();
}

/**
 * A verified offer with the groups it proposes, read from the session record
 * the worker keeps. If that record cannot be read, or is no longer the offer
 * that was verified, no groups are listed.
 */
async function withProposedGroups(windowId, offer) {
  const stored = await PlanOfferStore.get(windowId).catch(() => null);
  return { ...offer, proposedGroups: stored && stored.createdAt === offer.createdAt ? stored.groups : [] };
}

/**
 * Ask the background whether a verified late plan is waiting for this window;
 * true when shown. A lookup that failed is shown as a failure, not as no offer,
 * and returns null.
 */
async function refreshPlanOffer(windowId) {
  if (!Number.isInteger(windowId) || popupIncognito) return false;
  const response = await chrome.runtime.sendMessage({ type: 'GET_PLAN_OFFER', windowId }).catch(() => null);
  if (windowId !== popupWindowId || popupIncognito) return false;
  if (response === null || response?.ok === false) {
    showPlanOffer(true, { offer: null, failed: true });
    return null;
  }
  const offer = response?.offer ? await withProposedGroups(windowId, response.offer) : null;
  if (windowId !== popupWindowId || popupIncognito) return false;
  showPlanOffer(Boolean(offer), { offer });
  return Boolean(offer);
}

/** Add the count, age and groups to a strip already shown on the worker's word; never hides it. */
async function fillOfferDetails(windowId) {
  if (!Number.isInteger(windowId) || popupIncognito) return;
  const response = await chrome.runtime.sendMessage({ type: 'GET_PLAN_OFFER', windowId }).catch(() => null);
  if (windowId !== popupWindowId || popupIncognito || !response?.offer) return;
  const offer = await withProposedGroups(windowId, response.offer);
  if (windowId !== popupWindowId || popupIncognito) return;
  if (!planOffer.classList.contains('hidden')) showPlanOffer(true, { offer });
}

/**
 * A late plan for this window was announced or failed: the verified lookup
 * decides what shows. A status promising the plan is replaced either way; a
 * failure says why when the worker knows (`code`, `httpStatus`). An announced
 * plan that cannot be looked up has not failed: Check again settles it.
 */
async function settlePlan(windowId, { type = '', code = null, httpStatus = null } = {}) {
  const offered = await refreshPlanOffer(windowId);
  if (planPendingWindowId !== windowId) return;
  planPendingWindowId = null;
  if (offered === null && type === 'PLAN_OFFER_READY') {
    offerUnchecked = true;
    showStatus('The model has answered, but its grouping could not be checked. Use Check again below.', 'warning');
  } else showSettledPlan(offered, { code, httpStatus });
}

function showSettledPlan(offered, failure = {}) {
  if (offered) showStatus('The late grouping is ready below.', 'success');
  else showLateFailure(failure);
}

function showLateFailure(failure, options) {
  const engine = engineName(resolveProvider(loadedSettings?.provider));
  const { type, text } = describeLateFailure({ ...failure, engineName: engine });
  showStatus(text, type, undefined, options);
}

function noteActiveTab(activeTab) {
  if (!Number.isInteger(activeTab?.windowId)) return;
  const wasIncognito = popupIncognito;
  popupWindowId = activeTab.windowId;
  popupIncognito = Boolean(activeTab.incognito);
  windowKnown = true;
  windowKicker.textContent = popupIncognito ? 'Private window' : 'This window';
  if (popupIncognito) showPlanOffer(false);
  // The engine row and note say what a private window does.
  if (popupIncognito !== wasIncognito) {
    refreshEngineStatus().catch(() => {});
    refreshStats().catch(() => {});
  }
}

function hideStatus() {
  // Progress that is still running is never cleared.
  if (operationView.active) return;
  statusBox.classList.add('hidden');
  btnFreshPlan.classList.add('hidden');
  activityMeter.classList.add('hidden');
  statusBusy = false;
  syncActionEnabled();
  setButtonRunning(false);
}

/** A read still pending after REFRESH_QUIET_MS shows the waiting text, and after SCAN_SLOW_MS offers Retry beside it. */
function armSlowTimer() {
  clearTimeout(refreshSlowTimer);
  clearTimeout(scanSlowTimer);
  refreshSlow = false;
  scanSlow = false;
  refreshSlowTimer = setTimeout(() => {
    if (!Object.values(readiness).includes('pending')) return;
    refreshSlow = true;
    renderDecision();
  }, REFRESH_QUIET_MS);
  scanSlowTimer = setTimeout(() => {
    if (!Object.values(readiness).includes('pending')) return;
    scanSlow = true;
    renderDecision();
  }, SCAN_SLOW_MS);
}

/**
 * Run `task`, but never two at once: while one runs, any number of further
 * requests share ONE trailing run that starts after it, so a burst of changes
 * costs at most two reads and the last answer always comes from a read made
 * after the last request. `queued` marks the view pending at once.
 */
const coalescing = new Map();
function coalesced(name, task, queued) {
  const state = coalescing.get(name) || {};
  coalescing.set(name, state);
  queued?.();
  if (state.running) {
    state.next ||= state.running.then(() => {
      state.next = null;
      return coalesced(name, task);
    });
    return state.next;
  }
  const run = task().catch(() => {}).finally(() => { if (state.running === run) state.running = null; });
  state.running = run;
  return run;
}

/**
 * Refresh current tab count. The action waits for this read; a slow read
 * offers Retry and a failed one says so, never "ready". A `quiet` read follows
 * a tab event: the action stays as it is until the new facts are in. Returns the
 * tabs it read, or null when it failed or a later read has taken over.
 */
async function refreshTabCount({ quiet = false } = {}) {
  const revision = ++scanRevision;
  // This read covers every tab event before it, unless it fails.
  const due = rescanTimer !== null;
  clearTimeout(rescanTimer);
  rescanTimer = null;
  if (!quiet) setReady('scan', 'pending');
  try {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    if (revision !== scanRevision) return null;
    const facts = summariseWindow(tabs);
    tabCountLabel.textContent = '';
    if (facts.closing === 0 && facts.groupableAfter < 2) {
      tabCountLabel.textContent = 'Nothing to clean up here';
      tabCountLabel.title = '';
    } else {
      // The number is its own span so the popup can set it large; the label reads as one phrase.
      const number = document.createElement('span');
      number.className = 'tab-count-number';
      number.textContent = String(facts.groupable);
      const noun = document.createElement('span');
      noun.textContent = facts.groupable === 1 ? ' tab can be grouped' : ' tabs can be grouped';
      tabCountLabel.append(number, noun);
      tabCountLabel.title = 'Unpinned web pages in this window that Foldnex can group';
    }
    windowFacts = facts;
    setReady('scan', 'ok');
    return tabs;
  } catch (err) {
    if (due) windowTabsChanged(popupWindowId);
    if (revision !== scanRevision) return null;
    windowFacts = null;
    tabCountLabel.textContent = 'Tabs unavailable';
    setReady('scan', 'failed');
    return null;
  }
}

/** The tab count and the list of groups, from one read of the tabs. */
async function refreshWindowView(options) {
  await renderGroupRegister(popupWindowId, await refreshTabCount(options));
}

// Tab events come in bursts while a window loads: one scan follows each this long after its first.
const RESCAN_DELAY_MS = 200;
let rescanTimer = null;

/** The tabs of a window changed: read them again, so that the line says what a click would close now and the list shows the groups as they are. */
function windowTabsChanged(windowId) {
  if (!Number.isInteger(windowId) || windowId !== popupWindowId || rescanTimer !== null) return;
  rescanTimer = setTimeout(() => {
    rescanTimer = null;
    // An operation in this window is followed by a scan of its own.
    if (ownActionRunning || operationView.active) return;
    coalesced('tabs', () => refreshWindowView({ quiet: true }));
  }, RESCAN_DELAY_MS);
}

const COUNTED_CHANGES = ['url', 'title', 'status', 'pinned', 'audible', 'discarded', 'groupId'];
chrome.tabs.onCreated?.addListener(tab => windowTabsChanged(tab?.windowId));
chrome.tabs.onUpdated?.addListener((tabId, change, tab) => {
  if (COUNTED_CHANGES.some(key => key in (change || {}))) windowTabsChanged(tab?.windowId);
});
chrome.tabs.onRemoved?.addListener((tabId, info) => windowTabsChanged(info?.windowId));
chrome.tabs.onAttached?.addListener((tabId, info) => windowTabsChanged(info?.newWindowId));
chrome.tabs.onDetached?.addListener((tabId, info) => windowTabsChanged(info?.oldWindowId));

/**
 * What a cleanup would do to these tabs: groupable tabs, the duplicates it
 * would close and their pages, the matching copies it keeps for protection, and the tabs
 * left to group once the closable copies are gone, with how many of those are
 * in no group and how many groups hold the rest. `loading` counts tabs whose
 * address or title is not final, so that they may still turn out to be copies.
 * An estimate only: the cleanup checks every copy again immediately before closing it.
 */
function summariseWindow(tabs) {
  const groupable = getGroupableTabs(tabs);
  const sets = findDuplicateTabs(tabs);
  const closing = sets.flatMap(set => set.closing);
  const closingIds = new Set(closing.map(tab => tab.id));
  const after = groupable.filter(tab => !closingIds.has(tab.id));
  const loading = after.filter(tab => tab.status === 'loading' || tab.pendingUrl).length;
  const grouped = after.filter(tab => Number.isInteger(tab.groupId) && tab.groupId >= 0);
  return {
    groupable: groupable.length,
    closing: closing.length,
    // One entry a page: every closing copy in a set has the same address and title.
    pages: sets.filter(set => set.closing.length > 0)
      .map(({ closing: [tab, ...more] }) => ({ title: tab.title || 'Untitled page', site: siteOf(tab.url), copies: more.length + 1 })),
    // Extra pinned, playing, active or split-view copies stay open.
    kept: sets.reduce((sum, set) => sum + set.kept.length, 0),
    loading,
    groupableAfter: after.length,
    loose: after.length - grouped.length,
    groups: new Set(grouped.map(tab => tab.groupId)).size
  };
}

/** The site a tab is on, without the path or anything after it. */
function siteOf(address) {
  const { protocol, host } = new URL(address);
  return /^https?:$/.test(protocol) ? host : `${protocol}//${host}`;
}

/**
 * The window line: what a click would close and sort, and the groups it may
 * rename or take apart. The tab count stands above it and is not repeated.
 * A group that already fits stays. Foldnex cannot tell its own groups from ones
 * made by hand, so it says so. An engine that asks for a plan may instead keep
 * the groups (upkeep, or a late grouping still waiting).
 */
function windowLine(facts) {
  const { closing, kept, loading, groupableAfter, loose, groups } = facts;
  // Groups are there already: a full cleanup sorts their tabs again too.
  const again = groups > 0 && groupableAfter >= 2;
  const mayKeep = !popupIncognito && usesPlanRequest(runSettings());
  const present = groups === 1 ? 'the group here, even if you made it' : 'the groups here, including any you made';
  const sortsAgain = which => (mayKeep
    ? `may sort ${which} again and rename or replace ${present}.`
    : `sorts ${which} again and may rename or replace ${present}.`);
  const none = ` There are no duplicates to close${loading > 0 ? ' yet' : ''}.`;
  let doing;
  if (closing > 0) {
    const closes = `Closes ${plural(closing, 'duplicate', 'duplicates')}`;
    if (again) doing = `${closes}, then ${sortsAgain(`the other ${groupableAfter} tabs`)}`;
    else if (groupableAfter >= 2) doing = `${closes} and sorts the other ${groupableAfter} tabs into groups.`;
    else doing = `${closes}. That leaves too few tabs to group.`;
  } else if (again) {
    doing = (loose === 0
      ? `These tabs are in groups already. A cleanup ${sortsAgain('them')}`
      : `${plural(loose, 'tab is', 'tabs are')} not in a group yet. A cleanup ${sortsAgain('all the tabs')}`) + none;
  } else if (groupableAfter >= 2) {
    doing = `Sorts these tabs into groups.${none}`;
  } else {
    doing = 'Open a few web pages, or go to a window that has some.';
  }
  const protectedNote = kept > 0
    ? ` ${plural(kept, 'extra protected copy stays', 'extra protected copies stay')} open (pinned, playing, active or in a split view).`
    : '';
  const loadingNote = loading > 0
    ? ` ${plural(loading, 'tab is', 'tabs are')} still loading and may turn out to be ${loading === 1 ? 'a duplicate' : 'duplicates'}.`
    : '';
  return `${doing}${protectedNote}${loadingNote}`;
}

/** The pages a click would close, by title and site, behind a disclosure that keeps its state. */
function renderClosing(pages) {
  // An unchanged list stays as it is, with its scroll position.
  if (JSON.stringify(pages) !== JSON.stringify(closingPages)) {
    closingList.textContent = '';
    closingList.append(...pages.map(({ title, site, copies }) => {
      const row = document.createElement('li');
      row.className = 'register-row';
      const name = document.createElement('span');
      name.className = 'register-name';
      name.textContent = title;
      const place = document.createElement('small');
      place.textContent = site;
      name.append(place);
      row.append(name);
      if (copies > 1) {
        const count = document.createElement('span');
        count.className = 'register-count';
        count.textContent = plural(copies, 'copy', 'copies');
        row.append(count);
      }
      return row;
    }));
  }
  closingPages = pages;
}

btnClosing.addEventListener('click', () => {
  const open = btnClosing.getAttribute('aria-expanded') !== 'true';
  btnClosing.setAttribute('aria-expanded', String(open));
  closingList.classList.toggle('hidden', !open);
});

/** The name of an engine in a sentence. */
function engineName(provider) {
  return provider === 'gemini_api' ? 'Gemini' : PROVIDER_CATALOG[provider]?.name;
}

/**
 * Where tab data may go when this cleanup runs, from the engine the popup
 * has just read. Local cases say so; a configured cloud engine names its
 * recipient, what is sent and that it may charge.
 */
function destinationLine() {
  const settings = runSettings();
  const { provider } = settings;
  const strategy = settings.groupingStrategy === 'site' ? 'site' : 'task';
  if (strategy === 'site') return 'Grouping stays on this device: By site category sends nothing.';
  if (popupIncognito) return 'Grouping stays on this device: private windows send nothing.';
  if (provider === 'offline') return 'Grouping stays on this device: Offline smart mode sends nothing.';
  const name = engineName(provider);
  if (engineHint.textContent === OLLAMA_REFUSED_HINT) {
    return 'Grouping stays on this device: your saved Ollama address is refused, so nothing is sent.';
  }
  if (LOCAL_BADGES.has(engineBadge.textContent)) {
    return `Grouping stays on this device for now: ${name} is not ready (${engineBadge.textContent.toLowerCase()}), so nothing is sent.`;
  }
  const sent = 'page titles and shortened addresses';
  const kept = ' Tabs covered by your rules and tabs of social sites are not sent.';
  if (provider === 'ollama') {
    return `May send ${sent} to the Ollama server on this device, which can itself run cloud models.${kept}`;
  }
  return `May send ${sent} to ${name}, which may charge for it.${kept}`;
}

/** The decision block: waiting, retry, or the facts beside the action. */
function renderDecision() {
  const states = Object.values(readiness);
  const failed = states.includes('failed');
  const waiting = !failed && states.includes('pending');
  btnRetryScan.classList.toggle('hidden', !(failed || (waiting && scanSlow)));
  // The last facts stay up during a short refresh: the button beside them waits.
  if (waiting && decisionDrawn && !refreshSlow && !scanSlow) return;
  decisionDrawn = !failed && !waiting;
  renderClosing(decisionDrawn ? windowFacts.pages : []);
  destinationShown = decisionDrawn && !nothingToDo();
  if (failed) {
    decisionWindow.textContent = readiness.engine === 'failed' && readiness.scan !== 'failed' && readiness.window !== 'failed'
      ? 'Could not read the engine settings, so cleanup is unavailable.'
      : 'Could not read this window\'s tabs, so cleanup is unavailable.';
  } else if (waiting) {
    decisionWindow.textContent = scanSlow ? 'Still reading this window. Cleanup waits for it.' : 'Reading this window';
  } else {
    setText(decisionWindow, windowLine(windowFacts));
    decisionWindow.title = 'An estimate: each copy is checked again just before it closes.';
    setText(decisionDestination, destinationLine());
  }
  syncActionEnabled();
}

/** Read the window this popup acts on, then say whether it is private. */
async function resolveWindow() {
  const revision = ++windowRevision;
  setReady('window', 'pending');
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (revision !== windowRevision) return;
    noteActiveTab(activeTab);
    setReady('window', Number.isInteger(activeTab?.windowId) ? 'ok' : 'failed');
    // What Ungroup would remove is on show before it is clicked.
    renderGroupRegister(popupWindowId);
    // Nothing waits for this answer: the worker may have to start first, and no action needs it.
    offerLookup = refreshPlanOffer(popupWindowId).catch(() => {});
  } catch {
    if (revision === windowRevision) setReady('window', 'failed');
  }
}

/** Everything the popup reads when it opens, and again on Retry. */
function startReading() {
  // A read that never answered must not hold back the new one.
  coalescing.clear();
  windowResolution = resolveWindow().catch(() => {});
  return Promise.all([
    refreshTabCount(),
    refreshEngineStatus(),
    refreshStats(),
    refreshSetupCard().catch(err => console.warn('[Foldnex] Setup choice unavailable:', err)),
    refreshOperation().catch(() => {})
  ]);
}

btnRetryScan.addEventListener('click', () => { startReading(); });

/** One row of a group list: Chrome's own colour, the name and the tab count. */
function groupRow(title, color, tabCount) {
  const row = document.createElement('li');
  row.className = 'register-row';
  const mark = document.createElement('span');
  mark.className = `gmark g-${color || 'grey'}`;
  mark.setAttribute('aria-hidden', 'true');
  const name = document.createElement('span');
  name.className = 'register-name';
  name.textContent = title || 'Untitled group';
  const count = document.createElement('span');
  count.className = 'register-count';
  count.textContent = String(tabCount);
  const noun = document.createElement('small');
  noun.textContent = tabCount === 1 ? 'tab' : 'tabs';
  count.append(noun);
  row.append(mark, name, count);
  return row;
}

/** The window's groups, when the popup opens, after each action and when its tabs change. */
const REGISTER_OPEN_MAX = 3;
let registerChoice = null; // the user's own open/closed choice, kept across refreshes
let registerRevision = 0; // only the latest read may draw the register

function setRegisterOpen(open) {
  btnGroupRegister.setAttribute('aria-expanded', String(open));
  groupList.classList.toggle('hidden', !open);
}

/** `readTabs` are tabs the caller has just read, used if they are this window's: the popup page can be moved to another one. */
async function renderGroupRegister(windowId, readTabs = null) {
  if (!Number.isInteger(windowId) || !chrome.tabGroups?.query) return;
  const revision = ++registerRevision;
  try {
    const [groups, tabs] = await Promise.all([
      chrome.tabGroups.query({ windowId }),
      readTabs?.every(tab => tab.windowId === windowId) ? readTabs : chrome.tabs.query({ windowId })
    ]);
    if (revision !== registerRevision) return;
    const counts = new Map();
    const firstIndex = new Map();
    for (const tab of tabs) {
      if (!Number.isInteger(tab.groupId) || tab.groupId < 0) continue;
      counts.set(tab.groupId, (counts.get(tab.groupId) || 0) + 1);
      if (!firstIndex.has(tab.groupId)) firstIndex.set(tab.groupId, tab.index ?? Infinity);
    }
    const rows = groups
      .filter(group => counts.get(group.id) > 0)
      .sort((a, b) => (firstIndex.get(a.id) ?? Infinity) - (firstIndex.get(b.id) ?? Infinity))
      .map(group => groupRow(group.title, group.color, counts.get(group.id)));
    groupList.textContent = '';
    groupList.append(...rows);
    let grouped = 0;
    for (const n of counts.values()) grouped += n;
    groupSummary.textContent = rows.length === 0
      ? 'No groups now'
      : `${plural(rows.length, 'group', 'groups')} now · ${plural(grouped, 'tab', 'tabs')}`;
    groupSummary.title = 'Groups in this window at the moment';
    btnGroupRegister.disabled = rows.length === 0;
    setRegisterOpen(rows.length > 0 && (registerChoice ?? rows.length <= REGISTER_OPEN_MAX));
    groupRegister.classList.toggle('hidden', rows.length === 0);
  } catch {
    if (revision === registerRevision) groupRegister.classList.add('hidden');
  }
}

btnGroupRegister.addEventListener('click', () => {
  registerChoice = btnGroupRegister.getAttribute('aria-expanded') !== 'true';
  setRegisterOpen(registerChoice);
});

function hideGroupRegister() {
  registerRevision++;
  groupRegister.classList.add('hidden');
  groupList.textContent = '';
}

/**
 * The endpoint a request from this engine would really use (the resolver's
 * answer), or null when the resolver refuses the saved address.
 */
function requestEndpoint(syncSettings, provider) {
  try {
    return resolveProviderEndpoint(provider, syncSettings[providerSettingKey(provider, 'baseUrl')]);
  } catch {
    return null;
  }
}

const OLLAMA_REFUSED_HINT = 'Your saved Ollama address is not used, so cleanup runs locally with Offline smart mode and nothing is sent.';

const PRIVATE_WINDOW_HINT = 'Private windows always use Offline smart mode: nothing is sent and nothing is recorded.';

function renderProviderSelect() {
  providerSelect.textContent = '';
  const advanced = document.createElement('optgroup');
  advanced.label = 'Advanced';
  Object.entries(PROVIDER_CATALOG).forEach(([id, provider]) => {
    const option = document.createElement('option');
    option.value = id;
    option.textContent = provider.mode === 'local' ? `${provider.name} · local` : provider.name;
    if (id === 'offline') providerSelect.append(option);
    else advanced.append(option);
  });
  providerSelect.append(advanced);
}

function fallbackHttpStatus(detail) {
  if (typeof detail === 'string') return /^Provider returned HTTP ([1-5]\d{2})$/.exec(detail)?.[1];
}

// What is wrong with the engine, for the note: the reason, and whether the way
// out is a setting (`fix`), which the note then offers beside another engine.
let engineProblem = null;

/** What went wrong with the last request, what happened to the tabs, then what to do. */
const LAST_RUN_FAILURES = {
  auth: ['danger', 'Last run: key rejected', name => `${name} did not accept your API key`, 'Check the key in Settings.', true],
  origin: ['warning', 'Last run: refused', () => 'Ollama refused the extension', `Start it with ${OLLAMA_ORIGINS_SETTING} and try again.`],
  quota: ['warning', 'Last run: limit reached', name => `${name} reported that a usage limit was reached or that your credit is used up`, 'Check your account there before you try again.'],
  timeout: ['warning', 'Last run: timed out', name => `${name} did not answer in time`, 'Try again or choose another engine.'],
  permission: ['warning', 'Last run: access needed', name => `Chrome did not allow access to ${name}`, 'Allow it in Settings.', true],
  refusal: ['warning', 'Last run: declined', name => `${name} declined the last request`, 'Try again or choose another model.'],
  max_tokens: ['warning', 'Last run: cut off', name => `The answer from ${name} was cut off at its output limit`, 'Try again or choose another model.'],
  rejected: ['danger', 'Last run: rejected', name => `${name} rejected the last request`, '', true],
  network: ['warning', 'Last run: unreachable', name => `${name} could not be reached`, 'Check the network connection and try again.'],
  provider_error: ['danger', 'Last run: failed', name => `The last request to ${name} failed`, 'Try again, or test the connection in Settings.']
};

/** What became of the tabs when the engine gave no plan, as far as Chrome confirmed it. */
const LOCAL_INSTEAD = {
  failed: 'Chrome also refused the grouping made on this device.',
  partial: 'Chrome took only part of the grouping made on this device.'
};

// A saved credential means configured, not authenticated. Only show a past
// failure for the selected provider/model; never echo provider error bodies.
function renderConfiguredProvider(lastRun, provider, model) {
  engineBadge.className = 'badge';
  engineBadge.textContent = `${engineName(provider)} configured`;
  engineHint.textContent += ' Connection not verified.';
  if (lastRun?.provider !== provider || lastRun.strategy !== 'task' || lastRun.model !== model) return;
  if (!Object.hasOwn(LAST_RUN_FAILURES, lastRun.fallbackCode ?? '')) return;
  const [level, word, reason, usualAdvice, fix = false] = LAST_RUN_FAILURES[lastRun.fallbackCode];
  // Nothing of the network lies between Chrome and a server on this device.
  const advice = provider === 'ollama' && lastRun.fallbackCode === 'network'
    ? `Check that it is running and was started with ${OLLAMA_ORIGINS_SETTING}.` : usualAdvice;
  engineBadge.className = `badge ${level}`;
  engineBadge.textContent = word;
  const httpStatus = fallbackHttpStatus(lastRun.fallbackDetail ?? lastRun.fallbackReason);
  engineProblem = {
    text: `${reason(engineName(provider))}${httpStatus ? ` (HTTP ${httpStatus})` : ''}. ${LOCAL_INSTEAD[lastRun.outcome] || 'The tabs were grouped on this device instead.'}${advice ? ` ${advice}` : ''}`,
    fix
  };
}

function showKeyMissing(provider) {
  engineBadge.className = 'badge danger';
  engineBadge.textContent = 'Key missing';
  engineProblem = { text: `Add your ${engineName(provider)} key in Settings, or choose Offline smart mode.`, fix: true };
}

// The settings the status last showed: the setup click asks Chrome for host
// access from it, synchronously, before any storage read can spend the gesture.
let loadedSettings = null;
/** The same settings as a cleanup here runs with them: an engine chosen only on another computer is not used. */
const runSettings = () => settingsHere(loadedSettings);

// The setup card takes clicks only once the status has loaded the settings its
// host-access request is made from; before that a click would find the saved
// key after a storage read, when the user gesture may have expired.
function setSetupChoicesActive() {
  const active = loadedSettings !== null;
  setupChoices.forEach(choice => { choice.disabled = !active; });
}

let engineViewRevision = 0;
// Storage events arrive one per write, often several for one user change
// (a provider, its model, a key). They wait this long for the burst to finish,
// then share one read; direct callers are not delayed.
const STORAGE_BURST_MS = 8;
let burstTimer = null;
function refreshEngineStatusSoon() {
  setReady('engine', 'pending');
  clearTimeout(burstTimer);
  burstTimer = setTimeout(() => { burstTimer = null; refreshEngineStatus().catch(() => {}); }, STORAGE_BURST_MS);
}

function refreshEngineStatus() {
  // The old destination may stay for a moment, but never beside an enabled action.
  return coalesced('engine', runEngineRefresh, () => setReady('engine', 'pending'));
}

async function runEngineRefresh() {
  const mine = ++engineViewRevision;
  try {
    await updateEngineStatus();
    if (mine !== engineViewRevision) return;
    renderEngineView();
    setReady('engine', 'ok');
  } catch (error) {
    if (mine === engineViewRevision) setReady('engine', 'failed');
  }
}

// Statuses that mean a cleanup sends nothing to the engine's provider.
const LOCAL_BADGES = new Set(['Local', 'Local · no AI', 'Key missing', 'Access needed', 'Model unavailable']);

/** Name the action beside a reused result: a new request to the engine, or a new local grouping. */
function renderFreshAction() {
  const sends = !popupIncognito && usesPlanRequest(runSettings()) && !LOCAL_BADGES.has(engineBadge.textContent);
  btnFreshPlan.textContent = sends ? 'Ask for a new plan' : 'Group again from scratch';
}

// An engine chosen in this popup that Chrome saved without the record of this computer.
let unnotedEngine = null;

const OPENAI_MOVED = 'Foldnex now groups on this device. Your OpenAI engine was set to another server, and that address is no longer used, so nothing is sent to OpenAI.';

/** The notice under the engine row that waits for an answer: use an engine chosen elsewhere, or dismiss why OpenAI was left. */
function renderEngineNotice() {
  const elsewhere = popupIncognito ? null : engineToConfirm(loadedSettings);
  const moved = !popupIncognito && loadedSettings?.[OPENAI_ADDRESS_NOTICE_KEY] === true && resolveProvider(loadedSettings.provider) === 'offline';
  engineNotice.classList.toggle('hidden', !elsewhere && !moved);
  setText(engineNoticeText, elsewhere ? describeEngineElsewhere(engineName(elsewhere), { unnoted: elsewhere === unnotedEngine }) : moved ? OPENAI_MOVED : '');
  setText(btnEngineNotice, elsewhere ? `Use ${engineName(elsewhere)} here too` : 'Dismiss');
}

/**
 * The engine row (strategy, engine and model, status word) and the one
 * washed note: shown when something is wrong, in a private window, or while
 * the row is open. A problem's reason stands alone; what is sent joins it only
 * while the row is open.
 */
function renderEngineView() {
  const settings = runSettings();
  const { provider } = settings;
  const config = PROVIDER_CATALOG[provider];
  const strategy = settings.groupingStrategy === 'site' ? 'site' : 'task';
  engineStrategyLabel.textContent = strategy === 'site' ? 'By site category' : 'By task';
  let summary;
  if (strategy === 'site') summary = 'Local, no AI';
  else if (popupIncognito || provider === 'offline' || engineHint.textContent === OLLAMA_REFUSED_HINT) summary = 'Offline smart mode';
  else {
    const { model } = engineSettings(settings, provider);
    summary = model ? `${config.name} · ${model}` : config.name;
  }
  engineSummary.textContent = summary;
  engineSummary.title = summary;

  const open = btnEngineRow.getAttribute('aria-expanded') === 'true';
  const badgeText = engineBadge.textContent;
  let wash = '';
  if (engineBadge.classList.contains('danger')) wash = 'wash-bad';
  else if (engineBadge.classList.contains('warning')) wash = 'wash-warn';
  else if (engineHint.textContent === OLLAMA_REFUSED_HINT) wash = 'wash-warn';
  else if (popupIncognito && strategy === 'task') wash = 'wash-ok';
  const hasHint = engineHint.textContent.trim() !== '';
  engineNote.className = `note ${wash}`.trim();
  // The reason needs no status word before it: the row above has it.
  setText(engineNoteWord, engineProblem ? '' : `${badgeText}.`);
  setText(engineNoteAction, engineProblem?.text || '');
  engineNoteAction.classList.toggle('hidden', !engineProblem);
  engineHint.classList.toggle('hidden', !hasHint || Boolean(engineProblem && !open));
  engineNoteActions.classList.toggle('hidden', !engineProblem?.fix && engineHint.textContent !== OLLAMA_REFUSED_HINT);
  engineNote.classList.toggle('hidden', !(wash || (open && hasHint)));
  renderFreshAction();
  renderEngineNotice();
  // The offer names the engine to switch back to.
  if (lastOffer?.settingsChanged) showPlanOffer(true);
}

/** Read the settings and the last run, and say in the badge and the note what state the engine is in. */
async function updateEngineStatus() {
  const revision = ++engineStatusRevision;
  // A private popup never requests the device's earlier ordinary run.
  const readHistory = await historyAllowed();
  const [syncSettings, runData] = await Promise.all([
    loadSettings(),
    readHistory ? chrome.storage.local.get('foldnex_last_run').catch(() => ({})) : {}
  ]);
  if (revision !== engineStatusRevision) return;
  loadedSettings = syncSettings;
  setSetupChoicesActive();
  const lastRun = readHistory ? latestPopupRun || runData.foldnex_last_run : null;

  const { provider } = runSettings();
  const groupingStrategy = syncSettings.groupingStrategy === 'site' ? 'site' : 'task';
  const config = PROVIDER_CATALOG[provider];
  strategyInputs.forEach(input => { input.checked = input.value === groupingStrategy; });
  providerSelect.value = provider;
  providerSelect.disabled = groupingStrategy === 'site';
  modelReasoningSummary.classList.add('hidden');
  engineProblem = null;

  if (groupingStrategy === 'site') {
    engineHint.textContent = 'Groups locally by address. X, Reddit and Slack start in Socials; ChatGPT and Grok in AI · Assistants.';
    engineBadge.className = 'badge ready';
    engineBadge.textContent = 'Local · no AI';
    return;
  }

  // A private window never sends anything, whatever engine is saved (D40).
  if (popupIncognito) {
    engineHint.textContent = PRIVATE_WINDOW_HINT;
    engineBadge.className = 'badge ready';
    engineBadge.textContent = 'Local';
    return;
  }

  const { model, apiKey } = engineSettings(syncSettings, provider);
  if (sendsPlanRequest(provider)) {
    // A cleanup sends one plan request at the model's lowest effort.
    const effort = planReasoningEffort(provider, model);
    const effortLabel = provider === 'openai' && isOpenAIResponsesOnlyModel(model)
      ? 'Unavailable in Foldnex'
      : effort
        ? `${effort[0].toUpperCase()}${effort.slice(1)} (fixed)`
        : 'Provider default';
    modelReasoningSummary.textContent = `${model} · Reasoning: ${effortLabel}`;
    modelReasoningSummary.title = modelReasoningSummary.textContent;
    modelReasoningSummary.classList.remove('hidden');
  }

  if (provider === 'offline') {
    engineHint.textContent = '';
    engineBadge.className = 'badge ready';
    engineBadge.textContent = 'Local';
    return;
  }
  if (!requestEndpoint(syncSettings, provider)) {
    modelReasoningSummary.classList.add('hidden');
    engineHint.textContent = OLLAMA_REFUSED_HINT;
    engineBadge.className = 'badge ready';
    engineBadge.textContent = 'Local';
    return;
  }
  // Without access to its host a cleanup sends nothing.
  const access = await hasProviderHostAccess(provider, syncSettings[OLLAMA_BASE_URL_KEY]);
  if (revision !== engineStatusRevision) return;
  engineHint.textContent = provider === 'ollama'
    ? 'Sends tab titles and host/path hints to the Ollama server on this device when you group. That server can itself run cloud models.'
    : `Cloud mode sends tab titles (up to 160 characters) and host/path hints to ${config.name} when you group.`;
  if (provider === 'openai' && isOpenAIResponsesOnlyModel(model)) {
    engineBadge.className = 'badge danger';
    engineBadge.textContent = 'Model unavailable';
    engineProblem = { text: 'Foldnex cannot use this OpenAI model. Choose a Chat Completions model in Settings.', fix: true };
  } else if (!apiKey && !config.keyOptional) {
    showKeyMissing(provider);
  } else if (!access) {
    engineBadge.className = 'badge warning';
    engineBadge.textContent = 'Access needed';
    engineProblem = { text: `Allow access to ${providerHost(provider)} in Settings. Until then tabs are grouped on this device and nothing is sent.`, fix: true };
  } else {
    renderConfiguredProvider(lastRun, provider, model);
  }
}

/**
 * Load statistics & learning cache metrics
 */
async function refreshStats() {
  try {
    if (!await historyAllowed()) {
      // Nothing is read: a private window shows no earlier ordinary run.
      statLastGrouped.textContent = windowKnown ? 'Private cleanups are not recorded' : 'Cleanup history unavailable';
      statLastGrouped.title = '';
    } else {
      let localData = null;
      try {
        localData = await chrome.storage.local.get(['foldnex_last_run', RUN_CLEARED_KEY]);
      } catch {
        localData = null;
      }
      // A window or private switch while reading must not show this answer.
      if (!await historyAllowed()) return;
      if (localData === null) {
        statLastGrouped.textContent = 'Cleanup history unavailable';
        statLastGrouped.title = '';
      } else if (localData.foldnex_last_run) {
        const { timestamp, groupsCreated, source, model } = localData.foldnex_last_run;
        const lastRunText = `Last cleanup on this device: ${lastCleanupWhen(timestamp)}`;
        statLastGrouped.textContent = lastRunText;
        const groups = Number(groupsCreated) || 0;
        statLastGrouped.title = `${lastRunText} (any window) · ${groups} ${groups === 1 ? 'group' : 'groups'} · ${source || 'unknown'}${model ? ` · ${model}` : ''}`;
      } else if (localData[RUN_CLEARED_KEY] !== undefined) {
        statLastGrouped.textContent = 'Cleanup history cleared';
        statLastGrouped.title = '';
      } else {
        statLastGrouped.textContent = 'No cleanup recorded on this device';
        statLastGrouped.title = '';
      }
    }

    const { oneClickIconMode } = await chrome.storage.sync.get('oneClickIconMode');
    showOneClickMode(oneClickIconMode);
  } catch (err) {
    console.warn('[Foldnex] Error loading stats:', err);
  }
}

/** Run from toolbar as it is saved; the switch opens again if an earlier value could not be read. */
function showOneClickMode(saved) {
  toggleOneClickMode.checked = Boolean(saved);
  toggleOneClickMode.disabled = false;
}

/** When the last cleanup ran: relative today, then a date such as 14 Nov 2026. */
function lastCleanupWhen(timestamp) {
  const minutes = Math.round((Date.now() - Number(timestamp)) / 60000);
  if (!Number.isFinite(minutes)) return 'unknown';
  if (minutes <= 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)} h ago`;
  return new Date(Number(timestamp)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * Show the first-run card until a choice is saved. An engine already saved
 * by an earlier version is marked Current.
 */
async function refreshSetupCard() {
  const settings = await chrome.storage.sync.get(['setupChoice', 'provider', OLLAMA_BASE_URL_KEY]);
  if (settings.setupChoice) {
    setupCard.classList.add('hidden');
    return;
  }
  // A saved engine that no longer exists (Gemini Nano) shows as Offline smart mode.
  const engine = resolveProvider(settings.provider);
  const current = !settings.provider ? null : engine === 'ollama' ? 'keep' : setupAnswerFor({ provider: engine });
  setupChoices.forEach(choice => {
    if (choice === setupKeepChoice) return;
    const isCurrent = choice.dataset.choice === current;
    if (isCurrent) choice.setAttribute('aria-current', 'true');
    else choice.removeAttribute('aria-current');
    choice.querySelector('.setup-pill.current')?.classList.toggle('hidden', !isCurrent);
  });
  setupKeepChoice.classList.toggle('hidden', current !== 'keep');
  // Name the provider a Cloud click would reuse, so it is not a surprise.
  const keyed = keyedCloudProvider(await loadSettings().catch(() => ({})));
  setupCloudCopy.textContent = keyed
    ? `Reuses your saved ${PROVIDER_CATALOG[keyed].name} key.`
    : 'Use your own API key to connect to a cloud provider.';
  setSetupChoicesActive();
  setupKeepCopy.textContent = current !== 'keep' || requestEndpoint(settings, 'ollama')
    ? 'Runs through the Ollama server on this device, which can itself run cloud models.'
    : OLLAMA_REFUSED_HINT;
  setupCard.classList.remove('hidden');
}

/** Open a Settings section, reusing an open Settings tab. */
async function openSettingsSection(section) {
  const url = chrome.runtime.getURL(`options/options.html#${section}`);
  try {
    const [existing] = await chrome.tabs.query({ url: chrome.runtime.getURL('options/options.html') });
    if (existing?.id !== undefined) {
      await chrome.tabs.update(existing.id, { url, active: true });
      await chrome.windows.update(existing.windowId, { focused: true }).catch(() => {});
      return;
    }
  } catch {
    // Fall through to a new tab.
  }
  await chrome.tabs.create({ url });
}

function finishSetup(message) {
  setupCard.classList.add('hidden');
  // Never replace the progress of a cleanup that is still running.
  if (!statusBusy) {
    showStatus(message, 'success');
  }
  btnGroupTabs.focus({ preventScroll: true });
}

/** The cloud engine a setup click would use: the current one, OpenAI, then any other with a saved key. */
function keyedCloudProvider(settings) {
  const hasKey = id => Boolean(engineSettings(settings, id).apiKey);
  return [settings.provider, 'openai', ...CLOUD_PROVIDERS]
    .find(id => CLOUD_PROVIDERS.includes(id) && hasKey(id));
}

/**
 * Cloud: reuse a key already saved for the current or another cloud engine
 * (presence only; the value is never shown). Without one, keep the engine
 * unchanged and open Settings so the user can add a key.
 */
async function chooseCloudSetup() {
  // Ask for the provider's host on this click, first and synchronously, from
  // the settings the status already loaded (the user's gesture ends at the
  // first slow await). A saved key the popup had not seen is asked for below.
  const guess = loadedSettings ? keyedCloudProvider(loadedSettings) : null;
  const access = guess ? requestProviderHostAccess(guess) : null;
  const secrets = await loadSettings();
  const keyed = keyedCloudProvider(secrets);
  if (keyed) {
    unnotedEngine = null;
    await saveEngineChoice({ provider: keyed, setupChoice: setupAnswerFor({ provider: keyed }) }, { onUnrecorded: () => { unnotedEngine = keyed; } });
    if (keyed !== guess && !(await hasProviderHostAccess(keyed))) {
      // The fresh read picked an engine needing access the click did not ask for, Chrome has
      // not granted it and the gesture is spent: Settings asks from a new click.
      loadedSettings = secrets;
      finishSetup(`${PROVIDER_CATALOG[keyed].name} selected with your saved key. Allow its access in Settings; until then tabs are grouped on this device.`);
      await openSettingsSection('engine');
      return;
    }
    finishSetup(keyed !== guess || await access
      ? `${PROVIDER_CATALOG[keyed].name} selected with your saved key.`
      : `${PROVIDER_CATALOG[keyed].name} selected. Allow its access in Settings; until then tabs are grouped on this device.`);
    return;
  }
  await saveEngineChoice({ setupChoice: 'cloud' });
  finishSetup('Add an API key in Settings to finish.');
  // An active cloud engine without its key shows its own form; otherwise a draft of OpenAI opens.
  await openSettingsSection(sendsTabData(secrets) ? 'engine' : 'openai');
}

async function chooseSetup(choice) {
  if (choice === 'cloud') {
    await chooseCloudSetup();
  } else if (choice === 'offline') {
    await saveEngineChoice({ provider: 'offline', setupChoice: 'offline' });
    finishSetup('Offline smart mode chosen. Your tabs will be sorted on this device when you clean up.');
  } else if (choice === 'keep') {
    // First, while the click is still the user's gesture.
    const access = requestProviderHostAccess('ollama', loadedSettings?.[OLLAMA_BASE_URL_KEY]);
    const settings = await chrome.storage.sync.get(['provider', OLLAMA_BASE_URL_KEY]);
    await saveEngineChoice({ setupChoice: setupAnswerFor(settings) });
    finishSetup(await access ? 'Keeping Ollama.' : 'Keeping Ollama. Allow its access in Settings; until then tabs are grouped on this device.');
  }
}

setupChoices.forEach(choice => choice.addEventListener('click', async () => {
  if (setupBusy) return;
  setupBusy = true;
  try {
    await chooseSetup(choice.dataset.choice);
  } catch (error) {
    showStatus(CHOICE_NOT_SAVED, 'error');
  } finally {
    setupBusy = false;
  }
}));

/** One line for work the worker reports as running. A provider is named only once a request was dispatched. */
function describeActive(active) {
  if (active.kind === 'apply') return { word: 'Applying', text: 'the late grouping' };
  if (active.kind === 'ungroup') return { word: 'Ungrouping', text: 'this window' };
  const word = 'Cleaning up';
  switch (active.phase) {
    case 'duplicates': return { word, text: 'closing duplicate tabs' };
    case 'planning': return { word, text: 'planning groups on this device' };
    case 'requesting': {
      const name = engineName(active.provider);
      return { word, text: name ? `waiting for ${name} to answer` : 'waiting for the provider to answer' };
    }
    case 'placing': return {
      word,
      text: active.reuse === 'plan-upkeep' ? 'keeping the earlier groups and placing new tabs on this device'
        : active.reuse ? 'reusing the earlier grouping for unchanged tabs; nothing is sent'
          : 'placing groups'
    };
    default: return { word, text: 'checking this window' };
  }
}

/** The facts of an answer from the worker, as describeResult reads them. */
function answerFacts(answer) {
  if (!answer.success) return { outcome: 'failed', code: answer.code || 'unexpected', duplicateTabsClosed: answer.duplicateTabsClosed };
  return { ...answer.result, dispatched: answer.dispatched };
}

/** Show how an operation ended, with a way to plan anew when an earlier grouping was reused. */
function showResult(kind, facts, { age = '', ...options } = {}) {
  const { type, text } = describeResult(kind, { ...facts, engineName: engineName(facts.provider) });
  renderFreshAction();
  showStatus(age ? `${age}. ${text}` : text, type, age ? LAST_WORDS[kind] : undefined,
    { ...options, fresh: kind === 'cleanup' && !facts.code && isReusedResult(facts) });
}

const LAST_WORDS = { cleanup: 'Last cleanup', apply: 'Late grouping', ungroup: 'Last ungroup' };

/** This operation's result is on screen: later popups are not given it as news. */
function noteShown(operationId) {
  shownOutcomes.add(operationId);
  chrome.runtime.sendMessage({ type: 'OPERATION_SHOWN', operationId }).catch(() => {});
}

/** Show a result this popup did not wait for, once, with its age when it is not new. */
function showRecent({ recent, lateReply, lateFailure, now }) {
  noteShown(recent.operationId);
  if (lateFailure) shownOutcomes.add(lateFailureName(lateFailure));
  if (lateReply && !popupIncognito) planPendingWindowId = popupWindowId;
  const age = ageOf(recent.finishedAt, now);
  showResult(recent.kind, {
    ...recent.summary,
    provider: recent.provider || recent.summary?.provider,
    outcome: recent.outcome,
    code: recent.code,
    dispatched: recent.dispatched,
    planPending: lateReply,
    lateFailure,
    // The record says that an offer waited then; only the lookup knows whether one waits now.
    planOffer: Boolean(recent.summary?.planOffer && lastOffer)
  }, { fromOperation: true, age: age === 'just now' || recent.outcome === 'interrupted' ? '' : age });
}

/** Draw the worker's view: active work first, then work in another window, then a result not yet seen. */
function renderOperation({ ended = false } = {}) {
  const { active, other, recent, lateReply, lateFailure } = operationView;
  syncActionEnabled();
  if (active) {
    const { word, text } = describeActive(active);
    showStatus(text, 'loading', word, { fromOperation: true });
    setButtonRunning(active.kind === 'cleanup');
    activityMeter.classList.remove('hidden');
    operationNotice = false;
    return;
  }
  if (other) {
    showStatus('Foldnex is working in another window. Wait for it to finish.', 'warning', 'Busy', { fromOperation: true });
    operationNotice = true;
    syncActionEnabled();
    return;
  }
  if (operationNotice) {
    operationNotice = false;
    hideStatus();
  }
  // The answer to this popup's own action says how it ended.
  if (ownActionRunning) return;
  // Progress the worker reported ends with it: no action of this popup would take it down.
  if (statusBusy) hideStatus();
  const isNew = Boolean(recent) && !shownOutcomes.has(recent.operationId);
  if (isNew) showRecent(operationView);
  else if (lateFailure && !shownOutcomes.has(lateFailureName(lateFailure))) {
    shownOutcomes.add(lateFailureName(lateFailure));
    noteShown(lateFailure.operationId);
    planPendingWindowId = null;
    showLateFailure(lateFailure, { fromOperation: true });
  } else if (lateReply && planPendingWindowId === null && !popupIncognito) {
    // An earlier popup showed the local result; this one can still say what is coming.
    planPendingWindowId = popupWindowId;
    showStatus('The model is still answering; its grouping will be offered here.', 'success', 'Waiting', { fromOperation: true });
  }
  // Whatever its result, an operation can have closed or moved tabs.
  if (isNew || ended) {
    refreshStats();
    // Read even after an ungroup: groups may have been made since, and none hides the register.
    refreshWindowView();
  }
}

/** Ask the worker what is running for this window and draw it. */
async function refreshOperation() {
  const revision = ++operationRevision;
  await windowResolution;
  if (!windowKnown || revision !== operationRevision) return;
  const response = await chrome.runtime.sendMessage({ type: 'getOperationState', windowId: popupWindowId, incognito: popupIncognito }).catch(() => null);
  if (revision !== operationRevision || !response?.state) return;
  const { active, other, recent, lateReply, lateFailure, now } = response.state;
  if (recent?.summary?.planOffer) {
    await offerLookup;
    if (revision !== operationRevision) return;
  }
  const ended = Boolean(operationView.active) && !active;
  operationView = { active: active || null, other: other || null, recent: recent || null, lateReply: Boolean(lateReply), lateFailure: lateFailure || null, now };
  renderOperation({ ended });
}

/** This popup's own action has its answer: nothing earlier may still claim the window. */
function settleOwnAction(operationId) {
  ownActionRunning = false;
  operationRevision++;
  operationView = { ...operationView, active: null, other: null };
  if (operationId) noteShown(operationId);
  syncActionEnabled();
}

/** A refusal because the worker is busy: show what is running instead of an error. True when it was. */
async function showBusyOperation() {
  ownActionRunning = false;
  await refreshOperation();
  return Boolean(operationView.active || operationView.other);
}

/**
 * Send one of the three actions for this popup's window. A window that is gone,
 * or a worker that stops on the way, is an answer like any other failure; the
 * raw error goes to the console only.
 */
async function askWorker(type, options = {}) {
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!Number.isInteger(activeTab?.windowId)) return { success: false, code: 'window-closed' };
    noteActiveTab(activeTab);
    return await chrome.runtime.sendMessage({ type, windowId: activeTab.windowId, ...options }) || { success: false };
  } catch (error) {
    console.error('[Foldnex] No answer from the worker:', error);
    return { success: false };
  }
}

/** Clean up this window. `fresh` plans anew although an earlier grouping still fits. */
async function runCleanup({ fresh = false } = {}) {
  // A second command never replaces the first one's progress.
  if (operationView.active || operationView.other) return;
  ownActionRunning = true;
  cleanupRunning = true;
  planEventDuringCleanup = null;
  // Nothing is said about a provider until the worker reports a dispatched request.
  showStatus('checking this window', 'loading', 'Cleaning up');
  setButtonRunning(true);
  hideGroupRegister();
  // What the decision block said would close; the result says what Chrome confirmed.
  const expectedClosures = windowFacts?.closing ?? 0;

  // Every engine runs in the background worker. It owns the grouping lock
  // and pauses Auto-group while the cleanup runs.
  const answer = await askWorker('TRIGGER_GROUPING', fresh ? { fresh: true } : {});
  // A refused run (busy) leaves any offer strip as it was and shows what is running.
  if (answer.code !== 'busy' || !await showBusyOperation()) {
    settleOwnAction(answer.operationId);
    const facts = answerFacts(answer);
    if (answer.success) {
      if (facts.provider) latestPopupRun = facts;
      planPendingWindowId = facts.planPending ? popupWindowId : null;
      // The window is unchanged and its late plan is still waiting, or there is none any more.
      showPlanOffer(Boolean(facts.planOffer));
      if (facts.planOffer) fillOfferDetails(popupWindowId).catch(() => {});
    }
    showResult('cleanup', { ...facts, expectedClosures });
  }
  cleanupRunning = false;
  syncActionEnabled();

  // One refresh after the run, whatever its result: the record it wrote waited for this.
  const event = planEventDuringCleanup;
  planEventDuringCleanup = null;
  await Promise.all([
    refreshWindowView(),
    refreshEngineStatus(),
    refreshStats(),
    // A late plan announced or failed before the answer: settle from the verified lookup.
    event && settlePlan(popupWindowId, event).catch(() => {})
  ]);
}

btnGroupTabs.addEventListener('click', () => runCleanup());
btnFreshPlan.addEventListener('click', () => runCleanup({ fresh: true }));

// Event: Apply a late plan. The background checks the window is unchanged.
btnApplyPlan.addEventListener('click', async () => {
  if (operationView.active || operationView.other || lastOffer?.settingsChanged) return;
  ownActionRunning = true;
  showStatus('the late grouping', 'loading', 'Applying');
  const answer = await askWorker('APPLY_PLAN_OFFER');
  if (answer.code === 'busy' && await showBusyOperation()) return;
  settleOwnAction(answer.operationId);
  const facts = answerFacts(answer);
  // The offer still waits when Chrome refused a part, when it belongs to another engine, or when nothing is known.
  const mayWait = !answer.success || facts.reason === 'settings-changed'
    || (facts.reason === 'failed' && (facts.offerKept || !facts.groupsCreated));
  if (!mayWait) showPlanOffer(false);
  showResult('apply', facts);
  await Promise.all([
    refreshWindowView(),
    refreshStats(),
    mayWait && refreshPlanOffer(popupWindowId).catch(() => {})
  ]);
});

// Event: keep the current grouping. The offer is dropped; nothing moves.
btnKeepPlan.addEventListener('click', async () => {
  if (operationView.active || operationView.other) return;
  const response = await chrome.runtime.sendMessage({ type: 'DISMISS_PLAN_OFFER', windowId: popupWindowId }).catch(() => null);
  if (response?.success) {
    showPlanOffer(false);
    showStatus('Kept the current grouping. The late grouping was dropped.', 'success');
  } else {
    showStatus(`${response?.code === 'busy' ? 'Foldnex is still busy.' : 'Could not drop the late grouping.'} The offer is still waiting.`, 'error');
  }
});

btnRetryOffer.addEventListener('click', async () => {
  const announced = offerUnchecked;
  const offered = await refreshPlanOffer(popupWindowId).catch(() => null);
  if (announced && offered !== null) showSettledPlan(offered);
});

// A late plan that lands or fails while the popup is open: re-read it through
// the verified lookup, which drops it if the window changed meanwhile, and end
// the status's promise. During a cleanup the event waits for its response.
chrome.runtime.onMessage?.addListener(message => {
  if (message?.type === 'OPERATION_STATE_CHANGED') {
    refreshOperation().catch(() => {});
    return;
  }
  if (!Number.isInteger(message?.windowId) || message.windowId !== popupWindowId || popupIncognito) return;
  if (message.type !== 'PLAN_OFFER_READY' && message.type !== 'PLAN_OFFER_FAILED') return;
  if (cleanupRunning) {
    planEventDuringCleanup = message;
    return;
  }
  settlePlan(message.windowId, message).catch(() => {});
});

// Event: Ungroup
btnUngroup.addEventListener('click', async () => {
  if (operationView.active || operationView.other) return;
  ownActionRunning = true;
  showStatus('this window', 'loading', 'Ungrouping');
  const answer = await askWorker('UNGROUP_ALL');
  if (answer.code === 'busy' && await showBusyOperation()) return;
  settleOwnAction(answer.operationId);
  if (answer.success) {
    planPendingWindowId = null;
    showPlanOffer(false);
  }
  const facts = answerFacts(answer);
  showResult('ungroup', facts);
  // Groups that remain are listed; a complete ungroup leaves none.
  if (facts.outcome === 'partial' || facts.outcome === 'failed') refreshWindowView();
  else {
    refreshTabCount();
    hideGroupRegister();
  }
});

const CHOICE_NOT_SAVED = 'Could not save this choice. Try again or open Settings.';

/** Put the strategy and engine of the last read back, for a choice that Chrome refused. */
function showLoadedChoice() {
  const { provider, groupingStrategy } = runSettings();
  strategyInputs.forEach(input => { input.checked = input.value === (groupingStrategy === 'site' ? 'site' : 'task'); });
  providerSelect.value = provider;
}

/**
 * Store a strategy or an engine, then show what is saved. When Chrome refuses, the
 * controls go back, and the read that follows either confirms them or says that the
 * settings cannot be read, with Retry. `engine` is the one the choice leads to: the
 * notice about it says so when only its record of this computer is missing.
 */
async function storeChoice(engine, write, access = null) {
  unnotedEngine = null;
  try {
    await write({ onUnrecorded: () => { unnotedEngine = engine; } });
  } catch {
    showLoadedChoice();
    showStatus(CHOICE_NOT_SAVED, 'error');
  }
  await access;
  await refreshEngineStatus();
}

// Event: Strategy or engine changed
strategyInputs.forEach(input => input.addEventListener('change', async () => {
  if (!input.checked) return;
  setReady('engine', 'pending');
  await storeChoice(resolveProvider(loadedSettings?.provider), options => saveGroupingStrategy(input.value, options));
}));

providerSelect.addEventListener('change', async (e) => {
  const newProvider = e.target.value;
  setReady('engine', 'pending');
  // First, while the change is still the user's gesture.
  const access = requestProviderHostAccess(newProvider, newProvider === 'ollama' ? loadedSettings?.[OLLAMA_BASE_URL_KEY] : '');
  if (newProvider === 'openai') {
    const settings = await loadSettings().catch(() => null);
    if (!settings) {
      providerSelect.value = runSettings().provider;
      refreshEngineStatus();
      showStatus('Could not check saved OpenAI settings. Try again.', 'error');
      return;
    }
    if (settings.provider !== 'openai' && !hasOpenaiProfile(settings)) {
      await refreshEngineStatus();
      await openSettingsSection('openai');
      return;
    }
  }
  await storeChoice(newProvider, options => saveEngineChoice({
    provider: newProvider,
    setupChoice: setupAnswerFor({ provider: newProvider, [OLLAMA_BASE_URL_KEY]: loadedSettings?.[OLLAMA_BASE_URL_KEY] })
  }, options), access);
});

// A grant or removal made elsewhere (Settings, chrome://extensions) shows at once.
chrome.permissions?.onAdded?.addListener(() => refreshEngineStatus());
chrome.permissions?.onRemoved?.addListener(() => refreshEngineStatus());

// Event: Toggle Direct 1-Click Toolbar Mode
toggleOneClickMode.addEventListener('change', async (e) => {
  const enabled = e.target.checked;
  try {
    await chrome.storage.sync.set({ oneClickIconMode: enabled });
  } catch {
    const stored = await chrome.storage.sync.get('oneClickIconMode').catch(() => null);
    showOneClickMode(stored ? stored.oneClickIconMode : !enabled);
    // What is saved is unknown: the switch stays closed until a read or a change says it.
    toggleOneClickMode.disabled = !stored;
    showStatus(stored ? CHOICE_NOT_SAVED
      : 'Could not save this choice or read what is saved. Close and reopen this popup.', 'error');
  }
});

// Event: the engine row opens the strategy and engine choice in place.
btnEngineRow.addEventListener('click', () => {
  const open = btnEngineRow.getAttribute('aria-expanded') !== 'true';
  btnEngineRow.setAttribute('aria-expanded', String(open));
  enginePanel.classList.toggle('hidden', !open);
  renderEngineView();
});
[btnEngineSettings, btnNoteSettings].forEach(button => button.addEventListener('click', () => {
  openSettingsSection('engine').catch(() => chrome.runtime.openOptionsPage());
}));
btnUseOffline.addEventListener('click', async () => {
  setReady('engine', 'pending');
  try {
    await saveEngineChoice({ provider: 'offline', setupChoice: 'offline' });
    // The note and this button go with the problem.
    btnEngineRow.focus({ preventScroll: true });
  } catch {
    showStatus(CHOICE_NOT_SAVED, 'error');
  }
  await refreshEngineStatus();
});

btnEngineNotice.addEventListener('click', async () => {
  const provider = engineToConfirm(loadedSettings);
  // First, while the click is still the user's gesture.
  const access = provider && requestProviderHostAccess(provider, loadedSettings[OLLAMA_BASE_URL_KEY]);
  setReady('engine', 'pending');
  try {
    if (provider) await confirmEngineHere(provider);
    else await chrome.storage.sync.remove(OPENAI_ADDRESS_NOTICE_KEY);
    // The notice and this button go with the answer.
    btnEngineRow.focus({ preventScroll: true });
  } catch {
    showStatus(CHOICE_NOT_SAVED, 'error');
  }
  await access;
  await refreshEngineStatus();
});

// Event: Settings & Rules links
btnOptions.addEventListener('click', () => chrome.runtime.openOptionsPage());
linkManageRules.addEventListener('click', (e) => {
  e.preventDefault();
  openSettingsSection('rules').catch(() => chrome.runtime.openOptionsPage());
});

function engineChanged() {
  refreshEngineStatusSoon();
  // A waiting plan belongs to the engine, model and strategy it was made with.
  if (lastOffer) coalesced('offer', () => refreshPlanOffer(popupWindowId));
}

// Reactive Storage Synchronization across windows/popups
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'sync') {
    if (choiceMovedOn(changes, unnotedEngine)) unnotedEngine = null;
    if (changes.provider || changes.groupingStrategy || providerPreferenceKeys.some(key => changes[key])) engineChanged();
    else if (changes[OPENAI_ADDRESS_NOTICE_KEY]) refreshEngineStatusSoon();
    if (changes.setupChoice || changes.provider || changes[OLLAMA_BASE_URL_KEY]) {
      refreshSetupCard().catch(() => {});
    }
    if (changes.oneClickIconMode !== undefined) {
      showOneClickMode(changes.oneClickIconMode.newValue);
    }
  }
  if (areaName === 'local') {
    if (changes[ENGINE_HERE_KEY]) {
      unnotedEngine = null;
      engineChanged();
    }
    if (changes.foldnex_last_run) latestPopupRun = null;
    // The popup's own cleanup reads its record once, when it has ended.
    const runChanged = changes.foldnex_last_run && !cleanupRunning;
    // Run history changes matter only to an ordinary window; both refreshes skip reads in a private one.
    if (runChanged || Object.keys(changes).some(key => key === 'geminiApiKey' || key === 'openaiOAuthToken' || key.endsWith('ApiKey'))) {
      refreshEngineStatusSoon();
    }
    if (runChanged || changes[RUN_CLEARED_KEY]) {
      refreshStats();
    }
  }
});

// Initial boot
document.addEventListener('DOMContentLoaded', async () => {
  // The footer shows the installed version; the HTML holds the same text as a fallback.
  const version = chrome.runtime.getManifest?.()?.version;
  const versionLabel = document.getElementById('appVersion');
  if (version && versionLabel) versionLabel.textContent = `Foldnex ${version}`;
  renderProviderSelect();
  chrome.commands.getAll().then(commands => {
    const { assigned } = describeCommand(commands, 'group-tabs');
    tabShortcut.classList.toggle('hidden', !assigned);
    if (!assigned) return;
    tabShortcut.textContent = assigned;
    tabShortcut.title = 'Current Chrome shortcut';
  }).catch(() => {});
  // Opening the popup prepares nothing: it only reads.
  await startReading();
});
