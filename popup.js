/**
 * Foldnex - Popup Interface Controller
 */

import { LearningCache } from './src/cache-engine.js';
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
import { getDuplicateTabKey, getGroupableTabs } from './src/grouper.js';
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
const decisionWindow = document.getElementById('decisionWindow');
const decisionDestination = document.getElementById('decisionDestination');
const btnRetryScan = document.getElementById('btnRetryScan');
const planOffer = document.getElementById('planOffer');
const btnApplyPlan = document.getElementById('btnApplyPlan');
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
let statusHideTimer = null;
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

// The status word that leads the facts line for each kind of status.
const STATUS_WORDS = { loading: 'Working', success: 'Done', warning: 'Notice', error: 'Failed' };
const BUTTON_LABEL = 'Clean up and group';

/**
 * Show a status in the facts line: a status word, then the message. While
 * something runs the activity meter shows and the button waits.
 */
function showStatus(msg, type = 'loading', word = STATUS_WORDS[type]) {
  clearTimeout(statusHideTimer);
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
  btnGroupTabs.disabled = statusBusy || Object.values(readiness).some(state => state !== 'ok');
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

function showPlanOffer(visible) {
  planOffer.classList.toggle('hidden', !visible);
  btnApplyPlan.disabled = false;
}

/** Ask the background whether a verified late plan is waiting for this window; true when shown. */
async function refreshPlanOffer(windowId) {
  if (!Number.isInteger(windowId) || popupIncognito) return false;
  const response = await chrome.runtime.sendMessage({ type: 'GET_PLAN_OFFER', windowId }).catch(() => null);
  if (windowId !== popupWindowId || popupIncognito) return false;
  showPlanOffer(Boolean(response?.offer));
  return Boolean(response?.offer);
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
  hideStatusAfter(4500);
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
  statusBox.classList.add('hidden');
  idleFacts.classList.remove('hidden');
  activityMeter.classList.add('hidden');
  statusBusy = false;
  syncActionEnabled();
  setButtonRunning(false);
}

// A later status cancels the pending hide, so it cannot clear a running cleanup.
function hideStatusAfter(ms) {
  clearTimeout(statusHideTimer);
  statusHideTimer = setTimeout(hideStatus, ms);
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
      statDuplicates.textContent = facts.closing > 0 ? `${facts.closing} ${facts.closing === 1 ? 'duplicate' : 'duplicates'}` : 'No duplicates';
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
 * left to group once the closable copies are gone. An estimate only: the
 * cleanup checks every copy again immediately before closing it.
 */
function summariseWindow(tabs) {
  const groupable = getGroupableTabs(tabs);
  const { closing, kept } = closableDuplicates(tabs);
  const closingIds = new Set(closing.map(tab => tab.id));
  return {
    groupable: groupable.length,
    closing: closing.length,
    kept,
    groupableAfter: groupable.filter(tab => !closingIds.has(tab.id)).length
  };
}

/**
 * Duplicate pages a cleanup would close: the same page identity as the
 * cleanup uses, less the copy kept and any pinned, playing or active copy.
 * `kept` counts those extra protected copies that stay open.
 */
function closableDuplicates(tabs) {
  const byKey = new Map();
  for (const tab of tabs) {
    if (!tab?.url) continue;
    const key = getDuplicateTabKey(tab);
    if (!key || (tab.pendingUrl && getDuplicateTabKey({ url: tab.pendingUrl }) !== key)) continue;
    const copies = byKey.get(key);
    if (copies) copies.push(tab);
    else byKey.set(key, [tab]);
  }
  const closing = [];
  let kept = 0;
  for (const copies of byKey.values()) {
    if (copies.length < 2) continue;
    const [survivor, ...rest] = [...copies].sort((a, b) => {
      const protectedA = Boolean(a.pinned || a.audible);
      const protectedB = Boolean(b.pinned || b.audible);
      if (protectedA !== protectedB) return protectedA ? -1 : 1;
      if (Boolean(a.active) !== Boolean(b.active)) return a.active ? -1 : 1;
      return (a.index ?? Infinity) - (b.index ?? Infinity);
    });
    for (const tab of rest) {
      if (tab.id === survivor.id) continue;
      if (tab.pinned || tab.audible || tab.active) kept++;
      else closing.push(tab);
    }
  }
  return { closing, kept };
}

const tabsPhrase = n => `${n} ${n === 1 ? 'tab' : 'tabs'}`;

/** The window line: what a click would close and group. */
function windowLine(facts) {
  const scope = popupIncognito ? 'Private window' : 'This window';
  const { closing, kept, groupableAfter } = facts;
  let doing;
  if (closing > 0) {
    doing = `will close ${closing} duplicate ${closing === 1 ? 'tab' : 'tabs'}, `
      + (groupableAfter >= 2
        ? `then group ${groupableAfter}.`
        : `leaving ${groupableAfter === 0 ? 'no groupable tab' : '1 groupable tab'}, so nothing is grouped.`);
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

/** The window's groups after a cleanup, with Chrome's own colours and tab counts. */
async function renderGroupRegister(windowId) {
  if (!Number.isInteger(windowId) || !chrome.tabGroups?.query) return;
  try {
    const [groups, tabs] = await Promise.all([
      chrome.tabGroups.query({ windowId }),
      chrome.tabs.query({ windowId })
    ]);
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
      .map(group => {
        const row = document.createElement('li');
        row.className = 'register-row';
        const mark = document.createElement('span');
        mark.className = `gmark g-${group.color || 'grey'}`;
        mark.setAttribute('aria-hidden', 'true');
        const name = document.createElement('span');
        name.className = 'register-name';
        name.textContent = group.title || 'Untitled group';
        const count = document.createElement('span');
        count.className = 'register-count';
        const n = counts.get(group.id);
        count.textContent = String(n);
        const noun = document.createElement('small');
        noun.textContent = n === 1 ? 'tab' : 'tabs';
        count.append(noun);
        row.append(mark, name, count);
        return row;
      });
    groupList.textContent = '';
    groupList.append(...rows);
    groupRegister.classList.toggle('hidden', rows.length === 0);
  } catch {
    groupRegister.classList.add('hidden');
  }
}

function hideGroupRegister() {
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
async function refreshEngineStatus() {
  const mine = ++engineViewRevision;
  armSlowTimer();
  // The old destination must not stay beside an enabled action while this reads.
  setReady('engine', 'pending');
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
  const provider = resolveProvider(loadedSettings?.provider);
  const strategy = loadedSettings?.groupingStrategy === 'site' ? 'site' : 'task';
  if (strategy === 'task' && provider !== 'offline' && !popupIncognito && !LOCAL_BADGES.has(engineBadge.textContent)) {
    return `asking ${provider === 'gemini_api' ? 'Gemini' : PROVIDER_CATALOG[provider].name}`;
  }
  return 'sorting on this device';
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
    hideStatusAfter(3500);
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

/** Confirmed closures, set beside the estimate when the two differ. */
function confirmedClosures(confirmed, expected) {
  const closed = confirmed === 1 ? ' Removed 1 duplicate tab' : confirmed > 1 ? ` Removed ${confirmed} duplicate tabs` : '';
  if (expected > confirmed) {
    return `${closed || ' Removed no duplicate tabs'} (${expected} expected; the rest changed or were protected, so they stay open).`;
  }
  return closed ? `${closed}.` : '';
}

const REVIEW_CODES = new Set(['generic', 'regional', 'too_many']);

/**
 * The upkeep line: the last model plan kept and its new tabs placed on this
 * device. Only what happened, then that no request was sent.
 */
function upkeepLine(res) {
  const attached = Number(res.upkeepAttached) || 0;
  const review = Number(res.upkeepReview) || 0;
  const loose = Number(res.unplacedTabs) || 0;
  const added = [
    attached > 0 ? `${attached === 1 ? '1 new tab' : `${attached} new tabs`} to existing groups` : '',
    review > 0 ? `${review === 1 ? '1 tab' : `${review} tabs`} to Review Later` : ''
  ].filter(Boolean);
  const clauses = [
    added.length > 0 ? `Added ${added.join(', ')}` : '',
    loose > 0 ? `${loose === 1 ? '1 tab' : `${loose} tabs`} left ungrouped` : ''
  ].filter(Boolean);
  return `${clauses.length > 0 ? clauses.join('; ') : 'Kept the groups'}; no request sent.`;
}

// Event: Group tabs with actionable fallback diagnostics
btnGroupTabs.addEventListener('click', async () => {
  showStatus(runningDetail(), 'loading', 'Cleaning up');
  setButtonRunning(true);
  hideGroupRegister();
  cleanupRunning = true;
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
    // A refused run (busy) leaves any offer strip as it was.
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
      renderGroupRegister(res.windowId ?? popupWindowId);
    };
    const duplicates = res.duplicateTabsClosed || 0;
    const duplicateSummary = confirmedClosures(duplicates, expectedClosures);
    // Duplicates are closed before the offer or pending request is checked.
    const unchangedLead = duplicates > 0 ? duplicateSummary.trim() : 'Nothing changed.';
    if (res.planOffer) {
      // The window is unchanged and its late plan is still waiting.
      showPlanOffer(true);
      settleCounts();
      showStatus(`${unchangedLead} The late grouping for this window is waiting below.`, 'warning');
      hideStatusAfter(4500);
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

    if (res.source === 'plan-upkeep') {
      showStatus(`${upkeepLine(res)}${duplicateSummary}`, 'success');
      refreshTabCount();
      refreshStats();
      renderGroupRegister(res.windowId ?? popupWindowId);
      hideStatusAfter(3500);
      return;
    }

    if (res.outcome === 'partial' || res.outcome === 'failed') {
      // Chrome took only part of the grouping: say what exists and what to do.
      const total = res.groupsAttempted || res.groupsCreated;
      const lead = res.groupsCreated > 0
        ? `${res.groupsCreated} of ${total} ${total === 1 ? 'group' : 'groups'} created.`
        : 'Chrome refused the grouping, so no groups were created.';
      settleCounts();
      showStatus(`${lead}${duplicateSummary} Try again.`, res.outcome === 'failed' ? 'error' : 'warning');
      hideStatusAfter(6000);
      return;
    }

    if (res.groupsCreated === 0) {
      refreshTabCount();
      renderGroupRegister(res.windowId ?? popupWindowId);
      if (duplicates > 0) {
        showStatus(`Cleanup complete.${duplicateSummary}`, 'success');
      } else {
        showStatus(`${res.message || 'Need at least 2 unpinned tabs to create groups.'}${duplicateSummary}`, 'warning');
      }
      hideStatusAfter(3500);
      return;
    }

    const unplaced = Number(res.unplacedTabs) || 0;
    const unplacedNote = unplaced > 0
      ? ` ${unplaced === 1 ? '1 tab' : `${unplaced} tabs`} left ungrouped.`
      : '';
    const groupCount = `${res.groupsCreated} ${res.groupsCreated === 1 ? 'group' : 'groups'}`;
    if (res.planReviewOnly) {
      // A valid answer, not a provider failure: the model filed everything under Review Later.
      showStatus(`No usable task group survived validation, only Review Later. Created ${groupCount} locally.${duplicateSummary}`, 'warning');
    } else if (res.fallbackUsed) {
      // The fixed detail carries at most an HTTP status (never provider wording).
      const httpStatus = fallbackHttpStatus(res.fallbackReason);
      let reasonSnippet = 'AI unavailable';
      if (res.fallbackCode === 'quota') {
        reasonSnippet = 'AI quota exceeded';
      } else if (res.fallbackCode === 'auth') {
        reasonSnippet = 'API key missing or rejected';
      } else if (res.fallbackCode === 'timeout') {
        reasonSnippet = 'AI timed out';
      } else if (res.fallbackCode === 'permission') {
        reasonSnippet = 'access not allowed; allow it in Settings';
      } else if (res.fallbackCode === 'refusal') {
        reasonSnippet = 'the provider declined this window';
      } else if (res.fallbackCode === 'max_tokens') {
        reasonSnippet = 'the answer was cut off';
      } else if (res.fallbackCode === 'rejected') {
        reasonSnippet = 'the provider rejected the request';
      } else if (res.fallbackCode === 'network') {
        reasonSnippet = 'could not reach the provider';
      }
      const statusDetail = httpStatus ? `, HTTP ${httpStatus}` : '';
      showStatus(`Created ${groupCount} offline (${reasonSnippet}${statusDetail}).${duplicateSummary}`, 'warning');
    } else {
      const notes = unplacedNote
        + (res.planPending ? ' The model is still answering; its grouping will be offered here.' : '');
      if (res.planPending) planPendingWindowId = res.windowId ?? popupWindowId;
      // 'oversized' alone is a diagnostic, not something to review.
      const review = (res.qualityCodes || []).some(code => REVIEW_CODES.has(code));
      showStatus(
        `Created ${groupCount}${review ? '; review recommended' : ''}.${duplicateSummary}${notes}`,
        review ? 'warning' : 'success'
      );
    }

    refreshTabCount();
    refreshStats();
    renderGroupRegister(res.windowId ?? popupWindowId);
    if (!res.planPending) hideStatusAfter(3500);
  } catch (error) {
    const closed = Number(error?.duplicateTabsClosed) || 0;
    if (closed > 0) refreshTabCount();
    const closedNote = closed > 0 ? ` ${closed === 1 ? '1 duplicate tab was' : `${closed} duplicate tabs were`} already closed.` : '';
    showStatus(`${error.message || 'Grouping failed. Check options.'}${closedNote}`, 'error');
  } finally {
    cleanupRunning = false;
    // A late plan announced or failed before the response: settle from the verified lookup.
    if (planEventDuringCleanup) {
      planEventDuringCleanup = false;
      await settlePlan(popupWindowId).catch(() => {});
    }
  }
});

// Event: Apply a late plan. The background checks the window is unchanged.
btnApplyPlan.addEventListener('click', async () => {
  btnApplyPlan.disabled = true;
  showStatus('the late grouping', 'loading', 'Applying');
  try {
    const response = await chrome.runtime.sendMessage({ type: 'APPLY_PLAN_OFFER', windowId: popupWindowId });
    if (!response?.success) throw new Error(response?.error || 'Could not apply the late grouping');
    const res = response.result;
    showPlanOffer(false);
    if (res?.success) {
      showStatus(`Applied the late grouping: ${res.groupsCreated} groups.`, 'success');
      refreshTabCount();
      refreshStats();
      renderGroupRegister(popupWindowId);
    } else if (res?.reason === 'changed') {
      showStatus('The window changed, so the late grouping was dropped. Run a cleanup again.', 'warning');
    } else if (res?.reason === 'failed') {
      if (!res.groupsCreated) showPlanOffer(true);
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
    hideStatusAfter(4500);
  } catch (error) {
    btnApplyPlan.disabled = false;
    showStatus(error.message || 'Could not apply the late grouping.', 'error');
  }
});

// A late plan that lands or fails while the popup is open: re-read it through
// the verified lookup, which drops it if the window changed meanwhile, and end
// the status's promise. During a cleanup the event waits for its response.
chrome.runtime.onMessage?.addListener(message => {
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
  showStatus('this window', 'loading', 'Ungrouping');
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!Number.isInteger(activeTab?.windowId)) throw new Error('No target window');
    const response = await chrome.runtime.sendMessage({ type: 'UNGROUP_ALL', windowId: activeTab.windowId });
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
      showStatus(`${remaining === 1 ? '1 group remains' : `${remaining} groups remain`}${count > 0 ? ` (${count === 1 ? '1 tab' : `${count} tabs`} ungrouped)` : ''}. Try Ungroup again.`, result.outcome === 'failed' ? 'error' : 'warning');
      hideStatusAfter(6000);
      return;
    }
    hideGroupRegister();
    showStatus(Number.isFinite(count) ? `Ungrouped ${count === 1 ? '1 tab' : `${count} tabs`}` : 'Groups removed', 'success');
    hideStatusAfter(2000);
  } catch (error) {
    showStatus(error.message || 'Failed to ungroup tabs', 'error');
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
      refreshEngineStatus();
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
      refreshEngineStatus();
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
  if (version && versionLabel) versionLabel.textContent = `Foldnex ${version.split('.').slice(0, 2).join('.')}`;
  renderProviderSelect();
  chrome.commands.getAll().then(commands => {
    const shortcut = commands.find(command => command.name === 'group-tabs')?.shortcut;
    if (!shortcut) return;
    tabShortcut.textContent = shortcut.replace('Command+Shift+', '⌘⇧');
    tabShortcut.title = shortcut;
    tabShortcut.classList.remove('hidden');
  }).catch(() => {});
  await Promise.all([
    refreshTabCount(),
    refreshEngineStatus(),
    refreshStats(),
    refreshSetupCard().catch(err => console.warn('[Foldnex] Setup choice unavailable:', err))
  ]);
});
