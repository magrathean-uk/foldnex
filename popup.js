/**
 * Foldnex - Popup Interface Controller
 */

import { LearningCache, PlanOfferStore } from './src/cache-engine.js';
import { describeCommand } from './src/shortcuts.js';
import {
  ANTHROPIC_HOST,
  CLOUD_PROVIDER_MODES,
  PROVIDER_CATALOG,
  LEGACY_PROVIDERS,
  getEffectiveReasoningEffort,
  getReasoningEffortOptions,
  hasProviderHostAccess,
  isOpenAIResponsesOnlyModel,
  providerHostPermission,
  requestProviderHostAccess,
  planReasoningEffort,
  isLoopbackUrl,
  providerSettingKey,
  resolveProvider,
  resolveProviderEndpoint
} from './src/ai-engine.js';
import { isLocalOllama } from './src/background-classifier.js';
import { findDuplicateTabs, getGroupableTabs, usesPlanRequest } from './src/grouper.js';
import { hasOpenaiProfile, loadSettings, saveEngineChoice } from './src/settings.js';

// DOM elements
const tabCountLabel = document.getElementById('tabCountLabel');
const btnGroupTabs = document.getElementById('btnGroupTabs');
const btnUngroup = document.getElementById('btnUngroup');
const btnOptions = document.getElementById('btnOptions');
const linkManageRules = document.getElementById('linkManageRules');
const statusBox = document.getElementById('statusBox');
const statusWord = document.getElementById('statusWord');
const statusMessage = document.getElementById('statusMessage');
const activityMeter = document.getElementById('activityMeter');
const btnGroupText = btnGroupTabs.querySelector('.btn-text');
const windowKicker = document.getElementById('windowKicker');
const idleFacts = document.getElementById('idleFacts');
const statDuplicates = document.getElementById('statDuplicates');
const factsDot = document.getElementById('factsDot');
const groupRegister = document.getElementById('groupRegister');
const groupList = document.getElementById('groupList');
const btnGroupRegister = document.getElementById('btnGroupRegister');
const groupSummary = document.getElementById('groupSummary');
const groupCreated = document.getElementById('groupCreated');
const engineNote = document.getElementById('engineNote');
const engineNoteWord = document.getElementById('engineNoteWord');
const engineNoteAction = document.getElementById('engineNoteAction');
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
const planOffer = document.getElementById('planOffer');
const btnApplyPlan = document.getElementById('btnApplyPlan');
const btnKeepPlan = document.getElementById('btnKeepPlan');
const btnRetryOffer = document.getElementById('btnRetryOffer');
const planOfferTitle = document.getElementById('planOfferTitle');
const planOfferDetail = document.getElementById('planOfferDetail');
const planOfferGroups = document.getElementById('planOfferGroups');
const providerPreferenceKeys = Object.entries(PROVIDER_CATALOG).flatMap(([id, config]) => {
  if (id === 'gemini_api') return ['geminiModel', 'geminiReasoningEffort'];
  if (config.mode === 'compatible') return [providerSettingKey(id, 'model'), providerSettingKey(id, 'reasoningEffort'), providerSettingKey(id, 'baseUrl')];
  if (config.mode === 'anthropic') return [providerSettingKey(id, 'model'), providerSettingKey(id, 'reasoningEffort')];
  return [];
});
const OLLAMA_BASE_URL_KEY = providerSettingKey('ollama', 'baseUrl');
// Engines that send tab data to a provider: Gemini, Anthropic and compatible APIs except Ollama.
const CLOUD_PROVIDERS = Object.keys(PROVIDER_CATALOG).filter(id => {
  const config = PROVIDER_CATALOG[id];
  return CLOUD_PROVIDER_MODES.includes(config.mode) && !config.local;
});

const HOST_ACCESS_HINT = `Allow access to ${ANTHROPIC_HOST} in Settings. Until then cleanups run locally and nothing is sent.`;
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
let planEventDuringCleanup = false;

// What the action needs before it is offered: the window (and whether it is
// private), the tab scan and the engine settings. Each is 'pending', 'ok' or 'failed'.
const readiness = { window: 'pending', scan: 'pending', engine: 'pending' };
// A scan or engine read that takes this long offers Retry beside the waiting text.
const SCAN_SLOW_MS = 4000;
let scanRevision = 0;
let scanSlowTimer = null;
let scanSlow = false;
// What the last scan found: the window's tabs, as the cleanup would read them.
let windowFacts = null;
let statusBusy = false;

// What the worker says is running or just finished (getOperationState): the
// source of truth for progress, whatever this popup was open for.
let operationView = { active: null, other: null, recent: null, lateReply: false };
let operationRevision = 0;
// Set while the status box shows the "busy in another window" notice.
let operationNotice = false;
// Outcomes already shown, and when this popup last started an action itself.
const shownOutcomes = new Set();
let ownActionStartedAt = 0;
let ownActionRunning = false;

// The status word that leads the facts line for each kind of status.
const STATUS_WORDS = { loading: 'Working', success: 'Done', warning: 'Notice', error: 'Failed' };
const BUTTON_LABEL = 'Clean up and group';

/**
 * Show a status in the facts line: a status word, then the message. While
 * something runs the activity meter shows and the button waits.
 */
function showStatus(msg, type = 'loading', word = STATUS_WORDS[type], { fromOperation = false } = {}) {
  // Active work in this window keeps the status: an incidental message (a
  // setup change, a late-plan event) must not replace it.
  if (!fromOperation && type !== 'loading' && operationView.active) return;
  operationNotice = fromOperation && operationNotice;
  statusBox.className = `status-box ${type}`;
  statusBox.classList.remove('hidden');
  idleFacts.classList.add('hidden');
  statusWord.textContent = word || '';
  statusMessage.textContent = msg;

  statusBusy = type === 'loading';
  if (statusBusy) activityMeter.classList.remove('hidden');
  else {
    activityMeter.classList.add('hidden');
    setButtonRunning(false);
  }
  syncActionEnabled();
}

/** The action waits for a running status and for every fact the decision block states. */
function syncActionEnabled() {
  // The worker runs one operation at a time, whatever the window: while it
  // does, none of the three actions is offered, however this popup got here.
  const working = statusBusy || Boolean(operationView.active || operationView.other);
  btnGroupTabs.disabled = working || Object.values(readiness).some(state => state !== 'ok');
  btnUngroup.disabled = working;
  btnApplyPlan.disabled = working;
  btnKeepPlan.disabled = working;
  btnRetryOffer.disabled = working;
  // While a cleanup runs the status says what is happening; what a click would
  // do was read before it started.
  decision.classList.toggle('hidden', cleanupRunning || operationView.active?.kind === 'cleanup');
}

function setReady(part, state) {
  readiness[part] = state;
  syncActionEnabled();
  renderDecision();
}

function setButtonRunning(running) {
  btnGroupTabs.classList.toggle('running', running);
  if (btnGroupText) btnGroupText.textContent = running ? 'Cleaning up' : BUTTON_LABEL;
}

// What the offer strip last knew: the verified offer, or a failed lookup.
let lastOffer = null;

/** "just now", "2 minutes ago": how long the late grouping has been waiting. */
function offerAge(createdAt, now = Date.now()) {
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
    const proposed = Number.isInteger(known) && known > 0
      ? `${plural(known, 'group is', 'groups are')} proposed${lastOffer?.createdAt ? `, found ${offerAge(lastOffer.createdAt)}` : ''}. `
      : 'A grouping is proposed. ';
    planOfferDetail.textContent = `${proposed}Your current grouping stays in place until you apply it. Keep current drops the late one.`;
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
 * true when shown. A lookup that failed is shown as a failure, not as no offer.
 */
async function refreshPlanOffer(windowId) {
  if (!Number.isInteger(windowId) || popupIncognito) return false;
  const response = await chrome.runtime.sendMessage({ type: 'GET_PLAN_OFFER', windowId }).catch(() => null);
  if (windowId !== popupWindowId || popupIncognito) return false;
  if (response === null || response?.ok === false) {
    showPlanOffer(true, { offer: null, failed: true });
    return false;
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
 * decides what shows. A status promising the plan is replaced either way.
 */
async function settlePlan(windowId) {
  const offered = await refreshPlanOffer(windowId);
  if (planPendingWindowId !== windowId) return;
  planPendingWindowId = null;
  if (offered) showStatus('The late grouping is ready below.', 'success');
  else showStatus('The late grouping did not come through; the local grouping stays.', 'warning');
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
  idleFacts.classList.remove('hidden');
  activityMeter.classList.add('hidden');
  statusBusy = false;
  syncActionEnabled();
  setButtonRunning(false);
}

/** A read still pending after SCAN_SLOW_MS offers Retry beside the waiting text. */
function armSlowTimer() {
  clearTimeout(scanSlowTimer);
  scanSlow = false;
  scanSlowTimer = setTimeout(() => {
    if (!Object.values(readiness).includes('pending')) return;
    scanSlow = true;
    renderDecision();
  }, SCAN_SLOW_MS);
}

/**
 * Refresh current tab count. The action waits for this read; a slow read
 * offers Retry and a failed one says so, never "ready".
 */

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

async function refreshTabCount() {
  const revision = ++scanRevision;
  armSlowTimer();
  setReady('scan', 'pending');
  try {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    if (revision !== scanRevision) return;
    const facts = summariseWindow(tabs);
    // The number is its own span so the popup can set it large; the label reads as one phrase.
    const number = document.createElement('span');
    number.className = 'tab-count-number';
    number.textContent = String(facts.groupable);
    const noun = document.createElement('span');
    noun.textContent = ` ${facts.groupable === 1 ? 'groupable tab' : 'groupable tabs'}`;
    tabCountLabel.textContent = '';
    tabCountLabel.append(number, noun);
    tabCountLabel.title = 'Unpinned web pages in this window that Foldnex can group';
    statDuplicates.classList.remove('facts-word');
    if (facts.groupable < 2 && facts.closing === 0) {
      statDuplicates.textContent = 'Nothing to group';
      statDuplicates.classList.add('facts-word');
    } else {
      statDuplicates.textContent = facts.closing > 0 ? plural(facts.closing, 'duplicate', 'duplicates') : 'No duplicates';
    }
    statDuplicates.classList.remove('hidden');
    factsDot.classList.remove('hidden');
    windowFacts = facts;
    setReady('scan', 'ok');
  } catch (err) {
    if (revision !== scanRevision) return;
    windowFacts = null;
    tabCountLabel.textContent = 'Tabs unavailable';
    statDuplicates.classList.add('hidden');
    factsDot.classList.add('hidden');
    setReady('scan', 'failed');
  }
}

/**
 * What a cleanup would do to these tabs: groupable tabs, the duplicates it
 * would close, the matching copies it keeps for protection, and the tabs
 * left to group once the closable copies are gone, with how many of those are
 * in no group and how many groups hold the rest. An estimate only: the
 * cleanup checks every copy again immediately before closing it.
 */
function summariseWindow(tabs) {
  const groupable = getGroupableTabs(tabs);
  const { closing, kept } = closableDuplicates(tabs);
  const closingIds = new Set(closing.map(tab => tab.id));
  const after = groupable.filter(tab => !closingIds.has(tab.id));
  const grouped = after.filter(tab => Number.isInteger(tab.groupId) && tab.groupId >= 0);
  return {
    groupable: groupable.length,
    closing: closing.length,
    kept,
    groupableAfter: after.length,
    loose: after.length - grouped.length,
    groups: new Set(grouped.map(tab => tab.groupId)).size
  };
}

/**
 * Duplicate pages a cleanup would close, chosen by the cleanup's own rule.
 * `kept` counts the extra pinned, playing or active copies that stay open.
 */
function closableDuplicates(tabs) {
  const sets = findDuplicateTabs(tabs);
  return {
    closing: sets.flatMap(set => set.closing),
    kept: sets.reduce((sum, set) => sum + set.kept.length, 0)
  };
}

const tabsPhrase = n => plural(n, 'tab', 'tabs');

/**
 * The window line: what a click would close and group, and the groups it may
 * rename or take apart. A group that already fits stays. Foldnex cannot tell
 * its own groups from ones made by hand, so it says so. An engine that asks for a plan may instead keep the groups (upkeep,
 * or a late grouping still waiting).
 */
function windowLine(facts) {
  const scope = popupIncognito ? 'Private window' : 'This window';
  const { closing, kept, groupableAfter, loose, groups } = facts;
  // Groups are there already: a full cleanup sorts their tabs again too.
  const again = groups > 0 && groupableAfter >= 2;
  const mayKeep = !popupIncognito && usesPlanRequest(loadedSettings || {});
  const made = `${plural(groups, 'group', 'groups')}, ${groups === 1 ? 'even if you made it' : 'including any you made'}.`;
  const sortsAgain = which => (mayKeep
    ? `A cleanup may sort ${which} again and rename or replace ${made}`
    : `A cleanup sorts ${which} again and may rename or replace ${made}`);
  let doing;
  if (closing > 0) {
    doing = `will close ${closing} duplicate ${closing === 1 ? 'tab' : 'tabs'}, `
      + (again
        ? `then ${mayKeep ? 'may sort' : 'sort'} the other ${groupableAfter} tabs again${loose > 0 ? ` (${loose} not in a group)` : ''} and ${mayKeep ? '' : 'may '}rename or replace ${made}`
        : groupableAfter >= 2
        ? `then group ${groupableAfter}.`
        : `leaving ${groupableAfter === 0 ? 'no groupable tab' : '1 groupable tab'}, so nothing is grouped.`);
  } else if (again) {
    doing = loose === 0
      ? `already grouped, ${groupableAfter} tabs in ${plural(groups, 'group', 'groups')}. ${sortsAgain('them')}`
      : `${loose} of ${groupableAfter} tabs ${loose === 1 ? 'is' : 'are'} not in a group. ${sortsAgain(`all ${groupableAfter}`)}`;
  } else if (groupableAfter >= 2) {
    doing = `no duplicates to close; will group ${groupableAfter} tabs.`;
  } else {
    doing = groupableAfter === 1
      ? 'no duplicates to close; 1 groupable tab is too few to group.'
      : 'nothing to close or group.';
  }
  const protectedNote = kept > 0
    ? ` ${kept} extra protected ${kept === 1 ? 'copy stays' : 'copies stay'} open (pinned, playing or active).`
    : '';
  return `${scope}: ${doing}${protectedNote}`;
}

/**
 * Where tab data may go when this cleanup runs, from the engine the popup
 * has just read. Local cases say so; a configured cloud engine names its
 * recipient, what is sent and that it may charge.
 */
function destinationLine() {
  const settings = loadedSettings || {};
  const provider = resolveProvider(settings.provider);
  const config = PROVIDER_CATALOG[provider];
  const strategy = settings.groupingStrategy === 'site' ? 'site' : 'task';
  if (strategy === 'site') return 'Grouping stays on this device: By site category sends nothing.';
  if (popupIncognito) return 'Grouping stays on this device: private windows send nothing.';
  if (provider === 'offline') return 'Grouping stays on this device: Offline smart mode sends nothing.';
  const name = provider === 'gemini_api' ? 'Gemini' : config.name;
  if (engineHint.textContent === OLLAMA_REFUSED_HINT) {
    return 'Grouping stays on this device: your saved Ollama address is refused, so nothing is sent.';
  }
  if (LOCAL_BADGES.has(engineBadge.textContent)) {
    return `Grouping stays on this device for now: ${name} is not ready (${engineBadge.textContent.toLowerCase()}), so nothing is sent.`;
  }
  const endpoint = provider === 'ollama' ? requestEndpoint(settings, provider) : null;
  const sent = 'eligible page titles and short site/path hints';
  if (provider === 'ollama' && endpoint && isLoopbackUrl(endpoint)) {
    return `May send ${sent} to the Ollama server on this device, which can itself run cloud models.`;
  }
  if (provider === 'ollama' && endpoint) {
    return `May send ${sent} to a remote Ollama server at ${new URL(endpoint).host}. It may charge.`;
  }
  return `May send ${sent} to ${name}, which may charge for the request. Rule and Socials tabs are not sent.`;
}

/** The decision block: waiting, retry, or the facts beside the action. */
function renderDecision() {
  const states = Object.values(readiness);
  const failed = states.includes('failed');
  const waiting = !failed && states.includes('pending');
  btnRetryScan.classList.toggle('hidden', !(failed || (waiting && scanSlow)));
  if (failed) {
    decisionWindow.textContent = readiness.engine === 'failed' && readiness.scan !== 'failed' && readiness.window !== 'failed'
      ? 'Could not read the engine settings, so cleanup is unavailable.'
      : 'Could not read this window\'s tabs, so cleanup is unavailable.';
    decisionDestination.classList.add('hidden');
    return;
  }
  if (waiting) {
    decisionWindow.textContent = scanSlow ? 'Still reading this window. Cleanup waits for it.' : 'Reading this window';
    decisionDestination.classList.add('hidden');
    return;
  }
  decisionWindow.textContent = windowLine(windowFacts);
  decisionWindow.title = 'An estimate: each copy is checked again just before it closes.';
  decisionDestination.textContent = destinationLine();
  decisionDestination.classList.remove('hidden');
}

/** Read the window this popup acts on, then say whether it is private. */
async function resolveWindow() {
  armSlowTimer();
  setReady('window', 'pending');
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    noteActiveTab(activeTab);
    setReady('window', Number.isInteger(activeTab?.windowId) ? 'ok' : 'failed');
    // What Ungroup would remove is on show before it is clicked.
    renderGroupRegister(popupWindowId);
    return refreshPlanOffer(popupWindowId);
  } catch {
    setReady('window', 'failed');
  }
}

btnRetryScan.addEventListener('click', () => {
  windowResolution = resolveWindow().catch(() => {});
  refreshTabCount();
  refreshEngineStatus();
});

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

/** The window's groups, when the popup opens and after each action. */
const REGISTER_OPEN_MAX = 3;
let registerChoice = null; // the user's own open/closed choice, kept across refreshes
let registerRevision = 0; // only the latest read may draw the register

function setRegisterOpen(open) {
  btnGroupRegister.setAttribute('aria-expanded', String(open));
  groupList.classList.toggle('hidden', !open);
}

/** `created` is the number of groups the last action made, or undefined when unknown. */
async function renderGroupRegister(windowId, created) {
  if (!Number.isInteger(windowId) || !chrome.tabGroups?.query) return;
  const revision = ++registerRevision;
  try {
    const [groups, tabs] = await Promise.all([
      chrome.tabGroups.query({ windowId }),
      chrome.tabs.query({ windowId })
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
    const known = Number.isInteger(created) && created >= 0;
    let grouped = 0;
    for (const n of counts.values()) grouped += n;
    groupSummary.textContent = rows.length === 0
      ? 'No groups now'
      : `${plural(rows.length, 'group', 'groups')} now · ${plural(grouped, 'tab', 'tabs')}`;
    groupSummary.title = 'Groups in this window at the moment';
    groupCreated.textContent = known ? `${plural(created, 'group', 'groups')} just created` : '';
    groupCreated.classList.toggle('hidden', !known);
    btnGroupRegister.disabled = rows.length === 0;
    setRegisterOpen(rows.length > 0 && (registerChoice ?? rows.length <= REGISTER_OPEN_MAX));
    groupRegister.classList.toggle('hidden', rows.length === 0 && !known);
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

/**
 * Update active engine diagnosis badge
 */
const PRIVATE_WINDOW_HINT = 'Private windows always use Offline smart mode: nothing is sent from them.';

function renderProviderSelect() {
  providerSelect.textContent = '';
  const advanced = document.createElement('optgroup');
  advanced.label = 'Advanced';
  const legacy = document.createElement('optgroup');
  legacy.label = 'Legacy';
  Object.entries(PROVIDER_CATALOG).forEach(([id, provider]) => {
    const option = document.createElement('option');
    option.value = id;
    option.textContent = provider.mode === 'local' ? `${provider.name} · local` : provider.name;
    if (id === 'offline') providerSelect.append(option);
    else if (LEGACY_PROVIDERS.includes(id)) legacy.append(option);
    else advanced.append(option);
  });
  providerSelect.append(advanced, legacy);
}

function fallbackHttpStatus(detail) {
  if (typeof detail === 'string') return /^Provider returned HTTP ([1-5]\d{2})$/.exec(detail)?.[1];
}

// A saved credential means configured, not authenticated. Only show a past
// failure for the selected provider/model; never echo provider error bodies.
function renderConfiguredProvider(config, lastRun, provider, model) {
  engineBadge.className = 'badge';
  engineBadge.textContent = `${provider === 'gemini_api' ? 'Gemini' : config.name} configured`;
  engineHint.textContent += ' Connection not verified.';
  if (lastRun?.provider !== provider || lastRun.strategy !== 'task' || lastRun.model !== model) return;
  const failures = {
    auth: ['danger', 'Last run: auth failed', 'Last cleanup ran offline because authentication failed. Check the API key in Settings and try again.'],
    quota: ['warning', 'Last run: quota', 'Last cleanup ran offline because the provider reported a quota or rate limit. Check your provider account before retrying.'],
    timeout: ['warning', 'Last run: timed out', 'Last cleanup ran offline because the provider timed out. Try again or choose another engine.'],
    permission: ['warning', 'Last run: access needed', 'Last cleanup ran locally because Chrome has not allowed access to this engine. Allow it in Settings.'],
    refusal: ['warning', 'Last run: declined', 'Last cleanup ran offline because the provider declined this window. Try again or choose another model.'],
    max_tokens: ['warning', 'Last run: cut off', 'Last cleanup ran offline because the answer was cut off at its output limit. Try again or choose another model.'],
    rejected: ['danger', 'Last run: rejected', 'Last cleanup ran offline because the provider rejected the request. Settings > Behaviour > Last cleanup shows the HTTP status.'],
    network: ['warning', 'Last run: unreachable', 'Last cleanup ran offline because the provider could not be reached. Check the network connection and try again.'],
    provider_error: ['danger', 'Last run: failed', 'Last cleanup ran offline because the provider request failed. Check the connection in Settings.']
  };
  const failure = failures[lastRun.fallbackCode];
  if (!failure) return;
  engineBadge.className = `badge ${failure[0]}`;
  engineBadge.textContent = failure[1];
  engineHint.textContent += ` ${failure[2]}`;
  const httpStatus = fallbackHttpStatus(lastRun.fallbackDetail ?? lastRun.fallbackReason);
  if (httpStatus) {
    engineHint.textContent += ` HTTP ${httpStatus}.${lastRun.fallbackCode === 'rejected' ? '' : ' See Settings > Behaviour > Last cleanup.'}`;
  }
}

// The settings the status last showed: the setup click asks Chrome for host
// access from it, synchronously, before any storage read can spend the gesture.
let loadedSettings = null;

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
  armSlowTimer();
  setReady('engine', 'pending');
  clearTimeout(burstTimer);
  burstTimer = setTimeout(() => { burstTimer = null; refreshEngineStatus().catch(() => {}); }, STORAGE_BURST_MS);
}

function refreshEngineStatus() {
  // The old destination must not stay beside an enabled action while this reads.
  return coalesced('engine', runEngineRefresh, () => { armSlowTimer(); setReady('engine', 'pending'); });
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

/** What a running cleanup is doing, for the facts line. */
function runningDetail() {
  // Nothing is said about a provider until the worker reports a dispatched request.
  return 'checking this window';
}

/**
 * The engine row (strategy, engine and model, status word) and the one
 * washed note: shown when something is wrong, in a private window, or while
 * the row is open.
 */
function renderEngineView() {
  const settings = loadedSettings || {};
  const provider = resolveProvider(settings.provider);
  const config = PROVIDER_CATALOG[provider];
  const strategy = settings.groupingStrategy === 'site' ? 'site' : 'task';
  engineStrategyLabel.textContent = strategy === 'site' ? 'By site' : 'By task';
  let summary;
  if (strategy === 'site') summary = 'Local, no AI';
  else if (popupIncognito || provider === 'offline' || engineHint.textContent === OLLAMA_REFUSED_HINT) summary = 'Offline smart mode';
  else {
    const model = provider === 'gemini_api'
      ? settings.geminiModel || config.defaultModel
      : settings[providerSettingKey(provider, 'model')] || config.defaultModel;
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
  const keyMissing = badgeText === 'Key missing';
  const hasHint = !engineHint.classList.contains('hidden') && engineHint.textContent.trim() !== '';
  engineNote.className = `note ${wash}`.trim();
  engineNote.classList.toggle('action-only', keyMissing);
  engineNoteWord.textContent = `${badgeText}.`;
  engineNoteAction.textContent = keyMissing
    ? `Add your ${provider === 'gemini_api' ? 'Gemini' : config.name} key in Settings, or choose Offline smart mode.`
    : '';
  engineNoteAction.classList.toggle('hidden', !keyMissing);
  engineNote.classList.toggle('hidden', !(wash || (open && hasHint)));
}

async function updateEngineStatus() {
  const revision = ++engineStatusRevision;
  // A private popup never requests the device's earlier ordinary run.
  const readHistory = await historyAllowed();
  const [syncSettings, runData] = await Promise.all([
    loadSettings(),
    readHistory ? chrome.storage.local.get('foldnex_last_run').catch(() => ({})) : {}
  ]);
  if (revision !== engineStatusRevision) return;
  const secrets = syncSettings;
  loadedSettings = syncSettings;
  setSetupChoicesActive();
  const lastRun = readHistory ? latestPopupRun || runData.foldnex_last_run : null;

  const provider = resolveProvider(syncSettings.provider);
  const groupingStrategy = syncSettings.groupingStrategy === 'site' ? 'site' : 'task';
  const config = PROVIDER_CATALOG[provider];
  strategyInputs.forEach(input => { input.checked = input.value === groupingStrategy; });
  providerSelect.value = provider;
  providerSelect.disabled = groupingStrategy === 'site';
  modelReasoningSummary.classList.add('hidden');

  if (groupingStrategy === 'site') {
    engineHint.classList.remove('hidden');
    engineHint.textContent = 'Groups locally by address. X, Reddit and Slack start in Socials; ChatGPT and Grok in AI · Assistants.';
    engineBadge.className = 'badge ready';
    engineBadge.textContent = 'Local · no AI';
    return;
  }

  // A private window never sends anything, whatever engine is saved (D40).
  if (popupIncognito && provider !== 'offline') {
    engineHint.classList.remove('hidden');
    engineHint.textContent = PRIVATE_WINDOW_HINT;
    engineBadge.className = 'badge ready';
    engineBadge.textContent = 'Local';
    return;
  }

  if (provider === 'gemini_api' || config.mode === 'compatible' || config.mode === 'anthropic') {
    const model = provider === 'gemini_api'
      ? syncSettings.geminiModel || config.defaultModel
      : syncSettings[providerSettingKey(provider, 'model')] || config.defaultModel;
    const savedEffort = provider === 'gemini_api'
      ? syncSettings.geminiReasoningEffort
      : syncSettings[providerSettingKey(provider, 'reasoningEffort')];
    // By task, a cleanup sends one plan request at the model's lowest effort,
    // whatever is saved; show the effort it sends.
    const effort = groupingStrategy === 'task'
      ? planReasoningEffort(provider, model)
      : getEffectiveReasoningEffort(provider, model, savedEffort);
    const adjustable = groupingStrategy !== 'task' && getReasoningEffortOptions(provider, model).length > 0;
    const effortLabel = provider === 'openai' && isOpenAIResponsesOnlyModel(model)
      ? 'Unavailable in Foldnex'
      : effort
        ? `${effort[0].toUpperCase()}${effort.slice(1)}${adjustable ? '' : ' (fixed)'}`
        : 'Provider default';
    modelReasoningSummary.textContent = `${model} · Reasoning: ${effortLabel}`;
    modelReasoningSummary.title = modelReasoningSummary.textContent;
    modelReasoningSummary.classList.remove('hidden');
  }

  const hasGeminiKey = Boolean(secrets.geminiApiKey);

  if (provider === 'gemini_api') {
    engineHint.classList.remove('hidden');
    engineHint.textContent = 'Cloud mode sends tab titles (up to 160 characters) and host/path hints to Google Gemini when you group.';
    if (hasGeminiKey) {
      renderConfiguredProvider(config, lastRun, provider, syncSettings.geminiModel || config.defaultModel);
    } else {
      engineBadge.className = 'badge danger';
      engineBadge.textContent = 'Key missing';
    }
  } else if (config.mode === 'anthropic') {
    engineHint.classList.remove('hidden');
    engineHint.textContent = `Cloud mode sends tab titles (up to 160 characters) and host/path hints to ${config.name} when you group.`;
    // Without the optional host permission a cleanup sends nothing (D48).
    const access = await hasProviderHostAccess(provider);
    if (revision !== engineStatusRevision) return;
    if (!access) {
      engineBadge.className = 'badge warning';
      engineBadge.textContent = 'Access needed';
      engineHint.textContent = HOST_ACCESS_HINT;
    } else if (secrets[providerSettingKey(provider, 'apiKey')]) {
      renderConfiguredProvider(config, lastRun, provider, syncSettings[providerSettingKey(provider, 'model')] || config.defaultModel);
    } else {
      engineBadge.className = 'badge danger';
      engineBadge.textContent = 'Key missing';
    }
  } else if (config.mode === 'compatible') {
    engineHint.classList.remove('hidden');
    const endpoint = requestEndpoint(syncSettings, provider);
    if (!endpoint) {
      modelReasoningSummary.classList.add('hidden');
      engineHint.textContent = OLLAMA_REFUSED_HINT;
      engineBadge.className = 'badge ready';
      engineBadge.textContent = 'Local';
      return;
    }
    // Only Ollama keeps a saved address; a fixed provider is named alone.
    engineHint.textContent = isLoopbackUrl(endpoint)
      ? 'Sends tab titles and host/path hints to the Ollama server on this device when you group. That server can itself run cloud models.'
      : provider === 'ollama'
        ? `Legacy remote Ollama sends eligible tab titles (up to 160 characters) and host/path hints to Ollama at ${new URL(endpoint).host} during By task cleanup in regular windows.`
        : `Cloud mode sends tab titles (up to 160 characters) and host/path hints to ${config.name} when you group.`;
    const apiKey = secrets[providerSettingKey(provider, 'apiKey')];
    const hasAuth = Boolean(apiKey || (provider === 'openai' && secrets.openaiOAuthToken));
    if (provider === 'openai' && isOpenAIResponsesOnlyModel(syncSettings.openaiModel || config.defaultModel)) {
      engineBadge.className = 'badge danger';
      engineBadge.textContent = 'Model unavailable';
      engineHint.textContent = 'Choose an OpenAI Chat Completions model in settings.';
    } else if (hasAuth || config.keyOptional) {
      renderConfiguredProvider(config, lastRun, provider, syncSettings[providerSettingKey(provider, 'model')] || config.defaultModel);
    } else {
      engineBadge.className = 'badge danger';
      engineBadge.textContent = 'Key missing';
    }
  } else if (provider === 'offline') {
    engineHint.classList.add('hidden');
    engineBadge.className = 'badge ready';
    engineBadge.textContent = 'Local';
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
    toggleOneClickMode.checked = Boolean(oneClickIconMode);
  } catch (err) {
    console.warn('[Foldnex] Error loading stats:', err);
  }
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

/** Setup choice that matches a saved engine: cloud, offline, or keep (Ollama). */
function setupChoiceFor(provider) {
  if (provider === 'offline') return 'offline';
  if (provider === 'ollama') return 'keep';
  return CLOUD_PROVIDERS.includes(provider) ? 'cloud' : null;
}

function apiKeyStorageKey(provider) {
  return provider === 'gemini_api' ? 'geminiApiKey' : providerSettingKey(provider, 'apiKey');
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
  const current = settings.provider ? setupChoiceFor(resolveProvider(settings.provider)) : null;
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
  // Ollama at another address is not on this device: say where titles go.
  const ollamaEndpoint = requestEndpoint(settings, 'ollama');
  setSetupChoicesActive();
  setupKeepCopy.textContent = current !== 'keep' || (ollamaEndpoint && isLoopbackUrl(ollamaEndpoint))
    ? 'Runs through the Ollama server on this device, which can itself run cloud models.'
    : ollamaEndpoint
      ? `Runs through your Ollama server at another address (${new URL(ollamaEndpoint).host}). Eligible page titles and a short site hint are sent during By task cleanup in regular windows.`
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
  const hasKey = id => Boolean(settings[apiKeyStorageKey(id)] || (id === 'openai' && settings.openaiOAuthToken));
  return [settings.provider, 'openai', ...CLOUD_PROVIDERS]
    .find(id => CLOUD_PROVIDERS.includes(id) && hasKey(id));
}

/**
 * Cloud: reuse a key already saved for the current or another cloud engine
 * (presence only; the value is never shown). Without one, keep the engine
 * unchanged and open Settings so the user can add a key.
 */
async function chooseCloudSetup() {
  // Anthropic's host is optional: ask on this click, first and synchronously,
  // from the settings the status already loaded (the user's gesture ends at
  // the first slow await). A saved key the popup had not seen is asked for below.
  const guess = loadedSettings ? keyedCloudProvider(loadedSettings) : null;
  let access = guess ? requestProviderHostAccess(guess) : null;
  const secrets = await loadSettings();
  const keyed = keyedCloudProvider(secrets);
  if (keyed) {
    await saveEngineChoice({ provider: keyed, setupChoice: 'cloud' });
    if (keyed !== guess && providerHostPermission(keyed) && !(await hasProviderHostAccess(keyed))) {
      // The fresh read picked an engine needing access the click did not ask for, Chrome has
      // not granted it and the gesture is spent: Settings asks from a new click.
      loadedSettings = secrets;
      finishSetup(`${PROVIDER_CATALOG[keyed].name} selected with your saved key. Allow its access in Settings; until then cleanups run locally.`);
      await openSettingsSection('engine');
      return;
    }
    finishSetup(keyed !== guess || await access
      ? `${PROVIDER_CATALOG[keyed].name} selected with your saved key.`
      : `${PROVIDER_CATALOG[keyed].name} selected. Allow its access in Settings; until then cleanups run locally.`);
    return;
  }
  await saveEngineChoice({ setupChoice: 'cloud' });
  finishSetup('Add an API key in Settings to finish.');
  await openSettingsSection('engine');
}

async function chooseSetup(choice) {
  if (choice === 'cloud') {
    await chooseCloudSetup();
  } else if (choice === 'offline') {
    await saveEngineChoice({ provider: 'offline', setupChoice: 'offline' });
    finishSetup('Offline mode selected. Tabs are grouped on this computer.');
  } else if (choice === 'keep') {
    const settings = await chrome.storage.sync.get(['provider', OLLAMA_BASE_URL_KEY]);
    await saveEngineChoice({ setupChoice: isLocalOllama(settings) ? 'offline' : 'cloud' });
    finishSetup('Keeping Ollama.');
  }
}

setupChoices.forEach(choice => choice.addEventListener('click', async () => {
  if (setupBusy) return;
  setupBusy = true;
  try {
    await chooseSetup(choice.dataset.choice);
  } catch (error) {
    showStatus('Could not save this choice. Try again or open Settings.', 'error');
  } finally {
    setupBusy = false;
  }
}));

/**
 * Confirmed closures, set beside the estimate when the two differ. `refused`
 * tabs were asked to close and did not: Chrome refused, or the page asked first.
 */
function confirmedClosures(confirmed, expected, refused = 0) {
  const closed = confirmed === 1 ? ' Removed 1 duplicate tab' : confirmed > 1 ? ` Removed ${confirmed} duplicate tabs` : '';
  if (refused > 0) {
    const rest = expected - confirmed - refused;
    return `${closed || ' Removed no duplicate tabs'} (${expected > confirmed ? `${expected} expected; ` : ''}`
      + `${plural(refused, 'tab', 'tabs')} did not close when asked and ${refused === 1 ? 'stays' : 'stay'} open${rest > 0 ? '; the rest were left open' : ''}).`;
  }
  if (expected > confirmed) {
    return `${closed || ' Removed no duplicate tabs'} (${expected} expected; the rest changed or were protected, so they stay open).`;
  }
  return closed ? `${closed}.` : '';
}

const REVIEW_CODES = new Set(['generic', 'regional', 'too_many']);

/**
 * The upkeep line: the last model plan kept or put back, and its new tabs
 * placed on this device. Only what happened, then that no request was sent.
 */
function upkeepLine(res) {
  const attached = Number(res.upkeepAttached) || 0;
  const review = Number(res.upkeepReview) || 0;
  const loose = Number(res.unplacedTabs) || 0;
  const created = Number(res.groupsCreated) || 0;
  const added = [
    attached > 0 ? `${plural(attached, 'new tab', 'new tabs')} to existing groups` : '',
    review > 0 ? `${plural(review, 'tab', 'tabs')} to Review Later` : ''
  ].filter(Boolean);
  const clauses = [
    added.length > 0 ? `Added ${added.join(', ')}` : '',
    loose > 0 ? `${plural(loose, 'tab', 'tabs')} left ungrouped` : ''
  ].filter(Boolean);
  const made = created > 0 ? `Placed ${plural(created, 'group', 'groups')}` : '';
  if (clauses.length === 0) return `${made || 'Kept the groups'}; no request sent.`;
  return `${made ? `${made}. ` : ''}${clauses.join('; ')}; no request sent.`;
}

/** Why a configured engine's request was replaced by the local result, in plain words. */
function fallbackSnippet(code) {
  const snippets = {
    quota: 'AI quota exceeded',
    auth: 'API key missing or rejected',
    timeout: 'AI timed out',
    permission: 'access not allowed; allow it in Settings',
    refusal: 'the provider declined this window',
    max_tokens: 'the answer was cut off',
    rejected: 'the provider rejected the request',
    network: 'could not reach the provider'
  };
  return snippets[code] || 'AI unavailable';
}

const BUSY_ERROR = 'Grouping already in progress';
const plural = (n, one, many) => `${Number(n).toLocaleString('en-GB')} ${n === 1 ? one : many}`;

/** One line for work the worker reports as running. A provider is named only once a request was dispatched. */
function describeActive(active) {
  if (active.kind === 'apply') return { word: 'Applying', text: 'the late grouping' };
  if (active.kind === 'ungroup') return { word: 'Ungrouping', text: 'this window' };
  const word = 'Cleaning up';
  switch (active.phase) {
    case 'duplicates': return { word, text: 'removing duplicate tabs' };
    case 'planning': return { word, text: 'planning groups on this device' };
    case 'requesting': {
      const config = PROVIDER_CATALOG[active.provider];
      const name = active.provider === 'gemini_api' ? 'Gemini' : config?.name;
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

/** A short, content-free account of a finished operation, for a popup that was closed meanwhile. */
function describeRecent(recent, lateReply) {
  const summary = recent.summary || {};
  const closed = Number(summary.duplicateTabsClosed) || 0;
  // The estimate from before the cleanup is gone; what stayed open when asked is not.
  const closedNote = confirmedClosures(closed, 0, Number(summary.duplicateTabsRefused) || 0);
  if (recent.outcome === 'interrupted') {
    return {
      type: 'warning',
      text: `The last ${recent.kind === 'apply' ? 'apply' : recent.kind === 'ungroup' ? 'ungroup' : 'cleanup'} was interrupted when the extension restarted. It was not resumed; some tabs may already have changed. Run it again if needed.`
    };
  }
  if (recent.kind === 'ungroup') {
    if (recent.outcome === 'failed') return { type: 'error', text: 'Ungroup failed.' };
    const count = Number(summary.ungroupedCount);
    if (recent.outcome === 'partial') return { type: 'warning', text: `${plural(Number(summary.remainingGroups) || 0, 'group remains', 'groups remain')}. Try Ungroup again.` };
    return { type: 'success', text: Number.isFinite(count) ? `Ungrouped ${plural(count, 'tab', 'tabs')}.` : 'Groups removed.' };
  }
  if (recent.kind === 'apply') {
    if (recent.outcome === 'failed') return { type: 'error', text: 'Chrome refused the late grouping, so it was not applied.' };
    if (recent.outcome === 'partial') return { type: 'warning', text: `Applied part of the late grouping: ${plural(Number(summary.groupsCreated) || 0, 'group', 'groups')}.` };
    if (recent.outcome === 'unchanged') return { type: 'warning', text: 'The late grouping was not applied: the window had changed or nothing was waiting.' };
    return { type: 'success', text: `Applied the late grouping: ${plural(Number(summary.groupsCreated) || 0, 'group', 'groups')}.` };
  }
  if (recent.outcome === 'failed') return { type: 'error', text: `The last cleanup failed.${closedNote}` };
  const groups = Number(summary.groupsCreated) || 0;
  if (recent.outcome === 'partial') {
    return { type: 'warning', text: `${plural(groups, 'group', 'groups')} created; Chrome took only part of the grouping.${closedNote} Try again.` };
  }
  if (summary.planOffer) return { type: 'warning', text: `A late grouping for this window is waiting below.${closedNote}` };
  if (lateReply) {
    return { type: 'warning', text: `${groups > 0 ? `Sorted into ${plural(groups, 'group', 'groups')} on this device.` : 'Nothing changed.'}${closedNote} The model is still answering; its grouping will be offered here.` };
  }
  if (summary.source === 'exact-cache' || summary.source === 'stored-plan') {
    return { type: 'success', text: `Reused the earlier grouping for unchanged tabs; nothing was sent.${closedNote}` };
  }
  if (summary.source === 'plan-upkeep') return { type: 'success', text: `${upkeepLine(summary)}${closedNote}` };
  if (groups === 0) return { type: closed > 0 ? 'success' : 'warning', text: closed > 0 ? `Cleanup complete.${closedNote}` : closedNote.trim() || 'Nothing changed.' };
  if (summary.fallbackUsed) {
    return { type: 'warning', text: `Sorted into ${plural(groups, 'group', 'groups')} offline (${fallbackSnippet(summary.fallbackCode)}).${closedNote}` };
  }
  if (summary.planReviewOnly) return { type: 'warning', text: `No usable task group survived validation. Sorted into ${plural(groups, 'group', 'groups')} locally.${closedNote}` };
  const dispatched = recent.dispatched && summary.source === 'cloud-plan';
  const name = recent.provider === 'gemini_api' ? 'Gemini' : PROVIDER_CATALOG[recent.provider]?.name;
  return { type: 'success', text: `Sorted into ${plural(groups, 'group', 'groups')}${dispatched && name ? ` from ${name}'s plan` : ' on this device'}.${closedNote}` };
}

/** Draw the worker's view: active work first, then work in another window, then a result not yet seen. */
function renderOperation() {
  const { active, other, recent, lateReply } = operationView;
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
    showStatus('Another window is being tidied. Wait for it to finish.', 'warning', 'Busy', { fromOperation: true });
    operationNotice = true;
    syncActionEnabled();
    return;
  }
  if (operationNotice) {
    operationNotice = false;
    hideStatus();
  }
  // A result this popup did not wait for: show it once, short, with the current groups.
  const mine = ownActionRunning || (recent && recent.startedAt >= ownActionStartedAt && ownActionStartedAt > 0);
  if (recent && !mine && !shownOutcomes.has(recent.operationId)) {
    shownOutcomes.add(recent.operationId);
    const shown = describeRecent(recent, lateReply);
    if (recent.kind === 'cleanup' && lateReply && !popupIncognito) planPendingWindowId = popupWindowId;
    showStatus(shown.text, shown.type, undefined, { fromOperation: true });
    if (recent.outcome !== 'interrupted' && recent.outcome !== 'failed') {
      refreshTabCount();
      refreshStats();
      // Read even after an ungroup: groups may have been made since, and none hides the register.
      renderGroupRegister(popupWindowId);
    }
  }
}

/** Ask the worker what is running for this window and draw it. */
async function refreshOperation() {
  const revision = ++operationRevision;
  await windowResolution;
  if (!windowKnown || revision !== operationRevision) return;
  const response = await chrome.runtime.sendMessage({ type: 'getOperationState', windowId: popupWindowId, incognito: popupIncognito }).catch(() => null);
  if (revision !== operationRevision || !response?.state) return;
  const { active, other, recent, lateReply } = response.state;
  operationView = { active: active || null, other: other || null, recent: recent || null, lateReply: Boolean(lateReply) };
  renderOperation();
}

/** This popup's own action has its answer: nothing earlier may still claim the window. */
function settleOwnAction() {
  operationRevision++;
  operationView = { ...operationView, active: null, other: null };
  syncActionEnabled();
}

/** A refusal because the worker is busy: show what is running instead of an error. True when it was. */
async function showBusyOperation() {
  ownActionRunning = false;
  await refreshOperation();
  return Boolean(operationView.active || operationView.other);
}

// Event: Group tabs with actionable fallback diagnostics
btnGroupTabs.addEventListener('click', async () => {
  // A second command never replaces the first one's progress.
  if (operationView.active || operationView.other) return;
  ownActionRunning = true;
  ownActionStartedAt = Date.now();
  cleanupRunning = true;
  showStatus(runningDetail(), 'loading', 'Cleaning up');
  setButtonRunning(true);
  hideGroupRegister();
  planEventDuringCleanup = false;
  // What the decision block said would close; the result says what Chrome confirmed.
  const expectedClosures = windowFacts?.closing ?? 0;
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!Number.isInteger(activeTab?.windowId)) throw new Error('No target window');
    noteActiveTab(activeTab);
    planPendingWindowId = null;

    // Every engine runs in the background worker. It owns the grouping lock
    // and pauses Auto-group while the cleanup runs.
    const response = await chrome.runtime.sendMessage({
      type: 'TRIGGER_GROUPING',
      windowId: activeTab?.windowId
    });
    // A refused run (busy) leaves any offer strip as it was and shows what is running.
    if (!response?.success && response?.error === BUSY_ERROR && await showBusyOperation()) {
      renderGroupRegister(popupWindowId);
      return;
    }
    settleOwnAction();
    if (!response?.success) {
      const refused = new Error(response?.error || 'Grouping failed');
      refused.duplicateTabsClosed = Number(response?.duplicateTabsClosed) || 0;
      throw refused;
    }
    const res = response.result;
    if (res.provider) latestPopupRun = res;
    // The action is done: a failed status read must not turn it into an error.
    await refreshEngineStatus().catch(() => {});
    const settleCounts = () => {
      refreshTabCount();
      refreshStats();
      renderGroupRegister(res.windowId ?? popupWindowId, Number.isInteger(res.groupsCreated) ? res.groupsCreated : undefined);
    };
    const duplicates = res.duplicateTabsClosed || 0;
    const refusedClosures = Number(res.duplicateTabsRefused) || 0;
    const duplicateSummary = confirmedClosures(duplicates, expectedClosures, refusedClosures);
    // Duplicates are closed before the offer or pending request is checked.
    const unchangedLead = duplicates > 0 || refusedClosures > 0 ? duplicateSummary.trim() : 'Nothing changed.';
    if (res.planOffer) {
      // The window is unchanged and its late plan is still waiting.
      showPlanOffer(true);
      fillOfferDetails(popupWindowId).catch(() => {});
      settleCounts();
      showStatus(`${unchangedLead} The late grouping for this window is waiting below.`, 'warning');
      return;
    }
    showPlanOffer(false);
    if (res.planPending && res.groupsCreated === 0) {
      // The late request for this unchanged window is still out; nothing was sent or moved.
      planPendingWindowId = res.windowId ?? popupWindowId;
      settleCounts();
      showStatus(`${unchangedLead} The model is still answering; its grouping will be offered here.`, 'warning');
      return;
    }

    const incomplete = res.outcome === 'partial' || res.outcome === 'failed';
    if (res.source === 'plan-upkeep' && !incomplete) {
      showStatus(`${upkeepLine(res)}${duplicateSummary}`, 'success');
      refreshTabCount();
      refreshStats();
      renderGroupRegister(res.windowId ?? popupWindowId, Number.isInteger(res.groupsCreated) ? res.groupsCreated : undefined);
      return;
    }

    if (incomplete) {
      // Chrome took only part of the grouping: say what exists and what to do.
      const total = res.groupsAttempted || res.groupsCreated;
      const lead = res.groupsCreated > 0
        ? `${res.groupsCreated} of ${total} ${total === 1 ? 'group' : 'groups'} placed.`
        : 'Chrome refused the grouping, so no groups were created.';
      settleCounts();
      showStatus(`${lead}${duplicateSummary} Try again.`, res.outcome === 'failed' ? 'error' : 'warning');
      return;
    }

    if (res.groupsCreated === 0) {
      refreshTabCount();
      renderGroupRegister(res.windowId ?? popupWindowId, Number.isInteger(res.groupsCreated) ? res.groupsCreated : undefined);
      if (duplicates > 0) {
        showStatus(`Cleanup complete.${duplicateSummary}`, 'success');
      } else {
        showStatus(`${res.message || 'Need at least 2 unpinned tabs to create groups.'}${duplicateSummary}`, 'warning');
      }
      return;
    }

    const unplaced = Number(res.unplacedTabs) || 0;
    const unplacedNote = unplaced > 0
      ? ` ${plural(unplaced, 'tab', 'tabs')} left ungrouped.`
      : '';
    const groupCount = plural(res.groupsCreated, 'group', 'groups');
    if (res.planReviewOnly) {
      // A valid answer, not a provider failure: the model filed everything under Review Later.
      showStatus(`No usable task group survived validation, only Review Later. Sorted into ${groupCount} locally.${duplicateSummary}`, 'warning');
    } else if (res.fallbackUsed) {
      // The fixed detail carries at most an HTTP status (never provider wording).
      const httpStatus = fallbackHttpStatus(res.fallbackReason);
      const reasonSnippet = fallbackSnippet(res.fallbackCode);
      const statusDetail = httpStatus ? `, HTTP ${httpStatus}` : '';
      showStatus(`Sorted into ${groupCount} offline (${reasonSnippet}${statusDetail}).${duplicateSummary}`, 'warning');
    } else {
      const notes = unplacedNote
        + (res.planPending ? ' The model is still answering; its grouping will be offered here.' : '');
      if (res.planPending) planPendingWindowId = res.windowId ?? popupWindowId;
      // 'oversized' alone is a diagnostic, not something to review.
      const review = (res.qualityCodes || []).some(code => REVIEW_CODES.has(code));
      showStatus(
        `Sorted into ${groupCount}${review ? '; review recommended' : ''}.${duplicateSummary}${notes}`,
        review ? 'warning' : 'success'
      );
    }

    refreshTabCount();
    refreshStats();
    renderGroupRegister(res.windowId ?? popupWindowId, Number.isInteger(res.groupsCreated) ? res.groupsCreated : undefined);
  } catch (error) {
    settleOwnAction();
    const closed = Number(error?.duplicateTabsClosed) || 0;
    if (closed > 0) refreshTabCount();
    renderGroupRegister(popupWindowId);
    const closedNote = closed > 0 ? ` ${closed === 1 ? '1 duplicate tab was' : `${closed} duplicate tabs were`} already closed.` : '';
    showStatus(`${error.message || 'Grouping failed. Check options.'}${closedNote}`, 'error');
  } finally {
    ownActionRunning = false;
    cleanupRunning = false;
    syncActionEnabled();
    // A late plan announced or failed before the response: settle from the verified lookup.
    if (planEventDuringCleanup) {
      planEventDuringCleanup = false;
      await settlePlan(popupWindowId).catch(() => {});
    }
  }
});

// Event: Apply a late plan. The background checks the window is unchanged.
btnApplyPlan.addEventListener('click', async () => {
  if (operationView.active || operationView.other) return;
  ownActionRunning = true;
  ownActionStartedAt = Date.now();
  showStatus('the late grouping', 'loading', 'Applying');
  try {
    const response = await chrome.runtime.sendMessage({ type: 'APPLY_PLAN_OFFER', windowId: popupWindowId });
    if (!response?.success && response?.error === BUSY_ERROR && await showBusyOperation()) return;
    settleOwnAction();
    if (!response?.success) throw new Error(response?.error || 'Could not apply the late grouping');
    const res = response.result;
    showPlanOffer(false);
    if (res?.success) {
      showStatus(`Applied the late grouping: ${plural(res.groupsCreated, 'group', 'groups')}.`, 'success');
      refreshTabCount();
      refreshStats();
      renderGroupRegister(popupWindowId, Number.isInteger(res.groupsCreated) ? res.groupsCreated : undefined);
    } else if (res?.reason === 'changed') {
      showStatus('The window changed, so the late grouping was dropped. Run a cleanup again.', 'warning');
    } else if (res?.reason === 'failed') {
      if (!res.groupsCreated) {
        showPlanOffer(true);
        fillOfferDetails(popupWindowId).catch(() => {});
      }
      else {
        // Chrome created some groups before refusing the rest: show them.
        refreshTabCount();
        refreshStats();
        renderGroupRegister(popupWindowId);
      }
      showStatus(res.message || 'Chrome refused the late grouping, so it was not applied.', 'error');
    } else {
      showStatus('No late grouping is waiting for this window.', 'warning');
    }
  } catch (error) {
    settleOwnAction();
    showStatus(error.message || 'Could not apply the late grouping.', 'error');
  } finally {
    ownActionRunning = false;
  }
});

// Event: keep the current grouping. The offer is dropped; nothing moves.
btnKeepPlan.addEventListener('click', async () => {
  if (operationView.active || operationView.other) return;
  try {
    const response = await chrome.runtime.sendMessage({ type: 'DISMISS_PLAN_OFFER', windowId: popupWindowId });
    if (!response?.success) throw new Error(response?.error || 'Could not drop the late grouping');
    showPlanOffer(false);
    showStatus('Kept the current grouping. The late grouping was dropped.', 'success');
  } catch (error) {
    showStatus(`${error.message || 'Could not drop the late grouping.'} The offer is still waiting.`, 'error');
  }
});

btnRetryOffer.addEventListener('click', () => {
  refreshPlanOffer(popupWindowId).catch(() => {});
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
    planEventDuringCleanup = true;
    return;
  }
  settlePlan(message.windowId).catch(() => {});
});

// Event: Ungroup
btnUngroup.addEventListener('click', async () => {
  if (operationView.active || operationView.other) return;
  ownActionRunning = true;
  ownActionStartedAt = Date.now();
  showStatus('this window', 'loading', 'Ungrouping');
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!Number.isInteger(activeTab?.windowId)) throw new Error('No target window');
    const response = await chrome.runtime.sendMessage({ type: 'UNGROUP_ALL', windowId: activeTab.windowId });
    if (!response?.success && response?.error === BUSY_ERROR && await showBusyOperation()) return;
    settleOwnAction();
    if (!response?.success) throw new Error(response?.error || 'Failed to ungroup tabs');
    planPendingWindowId = null;
    showPlanOffer(false);
    const result = response.result;
    const count = Number(result?.ungroupedCount);
    refreshTabCount();
    if (result?.outcome === 'partial' || result?.outcome === 'failed') {
      // Some groups remain: show them and offer the safe next action.
      const remaining = Number(result.remainingGroups) || 0;
      renderGroupRegister(activeTab.windowId);
      showStatus(`${plural(remaining, 'group remains', 'groups remain')}${count > 0 ? ` (${plural(count, 'tab', 'tabs')} ungrouped)` : ''}. Try Ungroup again.`, result.outcome === 'failed' ? 'error' : 'warning');
      return;
    }
    hideGroupRegister();
    showStatus(Number.isFinite(count) ? `Ungrouped ${plural(count, 'tab', 'tabs')}` : 'Groups removed', 'success');
  } catch (error) {
    settleOwnAction();
    showStatus(error.message || 'Failed to ungroup tabs', 'error');
  } finally {
    ownActionRunning = false;
  }
});

// Event: Provider changed
strategyInputs.forEach(input => input.addEventListener('change', async () => {
  if (!input.checked) return;
  setReady('engine', 'pending');
  await chrome.storage.sync.set({ groupingStrategy: input.value });
  await refreshEngineStatus();
}));

providerSelect.addEventListener('change', async (e) => {
  const newProvider = e.target.value;
  setReady('engine', 'pending');
  // First, while the change is still the user's gesture (D48).
  const access = requestProviderHostAccess(newProvider);
  if (newProvider === 'openai') {
    const settings = await loadSettings().catch(() => null);
    if (!settings) {
      providerSelect.value = resolveProvider(loadedSettings?.provider);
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
  await saveEngineChoice({ provider: newProvider });
  await access;
  await refreshEngineStatus();
});

// A grant or removal made elsewhere (Settings, chrome://extensions) shows at once.
chrome.permissions?.onAdded?.addListener(() => refreshEngineStatus());
chrome.permissions?.onRemoved?.addListener(() => refreshEngineStatus());

// Event: Toggle Direct 1-Click Toolbar Mode
toggleOneClickMode.addEventListener('change', async (e) => {
  const enabled = e.target.checked;
  await chrome.storage.sync.set({ oneClickIconMode: enabled });
  chrome.runtime.sendMessage({ type: 'SYNC_POPUP_MODE' });
});

// Event: the engine row opens the strategy and engine choice in place.
btnEngineRow.addEventListener('click', () => {
  const open = btnEngineRow.getAttribute('aria-expanded') !== 'true';
  btnEngineRow.setAttribute('aria-expanded', String(open));
  enginePanel.classList.toggle('hidden', !open);
  renderEngineView();
});
btnEngineSettings.addEventListener('click', () => {
  openSettingsSection('engine').catch(() => chrome.runtime.openOptionsPage());
});

// Event: Settings & Rules links
btnOptions.addEventListener('click', () => chrome.runtime.openOptionsPage());
linkManageRules.addEventListener('click', (e) => {
  e.preventDefault();
  openSettingsSection('rules').catch(() => chrome.runtime.openOptionsPage());
});

// Reactive Storage Synchronization across windows/popups
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'sync') {
    if (changes.provider || changes.groupingStrategy || providerPreferenceKeys.some(key => changes[key])) {
      refreshEngineStatusSoon();
    }
    if (changes.setupChoice || changes.provider || changes[OLLAMA_BASE_URL_KEY]) {
      refreshSetupCard().catch(() => {});
    }
    if (changes.oneClickIconMode !== undefined) {
      toggleOneClickMode.checked = Boolean(changes.oneClickIconMode.newValue);
    }
  }
  if (areaName === 'local') {
    if (changes.foldnex_last_run) latestPopupRun = null;
    // Run history changes matter only to an ordinary window; both refreshes skip reads in a private one.
    if (changes.foldnex_last_run || Object.keys(changes).some(key => key === 'geminiApiKey' || key === 'openaiOAuthToken' || key.endsWith('ApiKey'))) {
      refreshEngineStatusSoon();
    }
    if (changes[LearningCache.STORAGE_KEY] || changes.foldnex_last_run || changes[RUN_CLEARED_KEY]) {
      refreshStats();
    }
  }
});

// Initial boot
document.addEventListener('DOMContentLoaded', async () => {
  // Opening the popup prepares nothing: it only reads a late plan waiting for this window.
  windowResolution = resolveWindow().catch(() => {});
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
  await Promise.all([
    refreshTabCount(),
    refreshEngineStatus(),
    refreshStats(),
    refreshSetupCard().catch(err => console.warn('[Foldnex] Setup choice unavailable:', err)),
    refreshOperation().catch(() => {})
  ]);
});
