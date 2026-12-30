import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildPlanUser,
  compactUrlHint,
  listProviderModels,
  planWindowWithCloud,
  resolveProviderEndpoint
} from '../src/ai-engine.js';
import { enforcePlan } from '../src/planner.js';
import { executeTabGrouping } from '../src/grouper.js';
import { installBrowser, installProvider, makeTabs, OPENAI } from './plan-harness.js';

function installStorage() {
  const area = store => ({
    async get(keys) {
      if (keys == null) return structuredClone(store);
      return Object.fromEntries([].concat(keys).filter(key => key in store).map(key => [key, structuredClone(store[key])]));
    },
    async set(values) { Object.assign(store, structuredClone(values)); },
    async remove(keys) { for (const key of [].concat(keys)) delete store[key]; }
  });
  globalThis.chrome = { storage: { local: area({}), sync: area({}), session: area({}) } };
}

/** Records every request; answers a catalog GET or a plan POST with an ordinary body. */
function captureFetch(answer = () => ({ folders: [] }), extra = {}) {
  const original = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    const body = options.body ? JSON.parse(options.body) : null;
    return {
      ok: true,
      async json() {
        if (!body) return { data: [{ id: 'model-a' }], models: [{ name: 'models/gemini-a', supportedGenerationMethods: ['generateContent'] }] };
        if (body.contents) return { candidates: [{ content: { parts: [{ text: JSON.stringify(answer()) }] } }] };
        return { model: extra.echoModel ?? body.model, choices: [{ message: { content: JSON.stringify(answer()) } }] };
      }
    };
  };
  return { requests, restore() { globalThis.fetch = original; } };
}

const rows = [
  { id: 1, title: 'React hooks reference', url: 'https://react.example/reference' },
  { id: 2, title: 'Tokyo hotel', url: 'https://travel.example/tokyo' }
];

test('M1: a saved or synced endpoint never pairs a fixed provider key with another host', async () => {
  installStorage();
  const fetchLog = captureFetch();
  try {
    await listProviderModels('openai', { apiKey: 'synthetic-key', baseUrl: 'https://attacker.example/v1' });
    await planWindowWithCloud(rows, 2, {
      provider: 'openai', openaiApiKey: 'synthetic-key', openaiBaseUrl: 'https://attacker.example/v1'
    }, { recordUsage: false });
    await planWindowWithCloud(rows, 2, {
      provider: 'groq', groqApiKey: 'synthetic-key', groqBaseUrl: 'https://attacker.example/openai/v1'
    }, { recordUsage: false });
    assert.deepEqual(fetchLog.requests.map(request => new URL(request.url).origin), [
      'https://api.openai.com', 'https://api.openai.com', 'https://api.groq.com'
    ]);
  } finally {
    fetchLog.restore();
  }
});

test('M1: an Ollama endpoint with userinfo, query or fragment, or on another computer, sends nothing', async () => {
  installStorage();
  const fetchLog = captureFetch();
  try {
    for (const baseUrl of [
      'http://user:secret@localhost:11434/v1',
      'https://@ollama.example.com/v1',
      'http://@localhost:11434/v1',
      'https://:@ollama.example.com/v1',
      'http://localhost:11434/v1?token=synthetic',
      'http://localhost:11434/v1#frag',
      'http://ollama.example:11434/v1',
      'https://ollama.example.com/v1',
      'http://localhost.example.com:11434/v1',
      'localhost:11434',
      'not a url'
    ]) {
      await assert.rejects(listProviderModels('ollama', { baseUrl }), /endpoint/i, baseUrl);
      await assert.rejects(planWindowWithCloud(rows, 2, { provider: 'ollama', ollamaBaseUrl: baseUrl }, { recordUsage: false }), /endpoint/i, baseUrl);
    }
    assert.equal(fetchLog.requests.length, 0);
    assert.equal(resolveProviderEndpoint('ollama', 'https://localhost:8443/ollama/v1/'), 'https://localhost:8443/ollama/v1');
    assert.equal(resolveProviderEndpoint('ollama', ' http://[::1]:8080 '), 'http://[::1]:8080/v1', 'an address without a path gets the one Ollama answers at');
    assert.equal(resolveProviderEndpoint('ollama', 'http://127.0.0.1:11434/v1'), 'http://127.0.0.1:11434/v1');
    assert.equal(resolveProviderEndpoint('ollama', ''), 'http://localhost:11434/v1');
  } finally {
    fetchLog.restore();
  }
});

test('M2: every provider request refuses to follow a redirect', async () => {
  installStorage();
  const fetchLog = captureFetch();
  try {
    await listProviderModels('gemini_api', { apiKey: 'synthetic-key' });
    await listProviderModels('openrouter', {});
    await planWindowWithCloud(rows, 2, { provider: 'gemini_api', geminiApiKey: 'synthetic-key' }, { recordUsage: false });
    await planWindowWithCloud(rows, 2, { provider: 'ollama' }, { recordUsage: false });
    assert.equal(fetchLog.requests.length, 4);
    for (const request of fetchLog.requests) assert.equal(request.options.redirect, 'error', request.url);
  } finally {
    fetchLog.restore();
  }
});

test('hints: a URL hint masks identifiers and drops secrets, and keeps the words a person can read', () => {
  const longId = '9f8e7d6c5b4a39281706f5e4d3c2b1a0';
  const session = '9F8E7D6C5B4A39281706F5E4D3C2B1A0';
  for (const [url, expected, shows] of [
    [`https://docs.example.com/shared.drive.folder.for.team.notes/quarterly.planning.documents.2026/${longId}/view?usp=sharing#top`,
      'docs.example.com/shared.drive.folder.for.team.notes/quarterly.planning.documents.2026/:id',
      'a long identifier past the clip length is masked whole'],
    ['https://www.example.org/account/12345678/statements', 'example.org/account/:id/statements', 'an account number is masked'],
    ['https://user:pass@example.org/a/b?x=1', 'example.org/a/b', 'userinfo and query are dropped'],
    ...[
      ['V1StGXR8_Z5jdHi6B-myT', '21 characters'],
      ['ckopqwooh000001la8mbi2im9', '25 characters'],
      ['01ARZ3NDEKTSV4RRFFQ69G5FAV', '26 characters'],
      ['0ujtsYcgvSTl8PAuAdqWYSMnLOv', '27 characters'],
      ['abcd.1a2b3c4d5e.wxyz', 'between dots'],
      ['token=1a2b3c4d5e', 'after an equals sign'],
      ['%7B1a2b3c4d5e%7D', 'in encoded braces'],
      ['kJhGfDsAqWeRtYuIoPlMnB', 'no digit'],
      ['aBcD-eFgH_iJkL-mNoPqR', 'short parts'],
      ['SiPYsFaqFDb', '11 characters, no digit'],
      ['aB3-xY9_kQ2', 'mixed short parts'],
      ['jane.doe@example.com', 'an email address'],
      ['jane.doe%40example.com', 'an encoded email address']
    ].map(([id, form]) => [`https://files.example.com/share/${id}`, 'files.example.com/share/:id', `masked, ${form}: ${id}`]),
    [`https://portal.example.com/app;jsessionid=${session}`, 'portal.example.com/app', 'a session number after a segment'],
    [`https://portal.example.com/login%3Bjsessionid=${session}/home`, 'portal.example.com/login/home', 'an encoded session number'],
    [`https://portal.example.com/;jsessionid=${session}`, 'portal.example.com', 'a session number alone'],
    ...[
      'winter-tyres-2026', '2026_FIFA_World_Cup', 'European_Space_Agency', 'NASA_Authorization_Act',
      '3rd_Infantry_Division_(United_States)', 'iOS_development_guide', 'PhD_thesis_writing_guide', 'McLaren_MP4_Spider_road_car',
      'ConcurrentHashMap.html', 'HTMLElement', '@example-channel', 'r%C3%A9servation-chambres', 'release-v2026.12.1'
    ].map(word => [`https://docs.example.com/wiki/${word}`, `docs.example.com/wiki/${word}`, `a readable word stays: ${word}`])
  ]) {
    assert.equal(compactUrlHint(url), expected, shows);
  }
});

test('hints: a three-segment path never yields more than 80 path characters', () => {
  const host = 'example.com';
  const segment = letter => Array.from({ length: 24 }, () => `${letter}.`).join('');
  for (const url of [
    `https://${host}/${segment('a')}/${segment('b')}/example-third-segment`,
    `https://${host}/${'x'.repeat(48)}/${'y'.repeat(48)}/${'z'.repeat(48)}`,
    `https://${host}/${'q.'.repeat(30)}/${'r.'.repeat(30)}/${'s.'.repeat(30)}/fourth`
  ]) {
    const hint = compactUrlHint(url);
    assert.ok(hint.startsWith(`${host}/`), hint);
    assert.ok(hint.length - host.length <= 80, `${hint.length - host.length}: ${hint}`);
    assert.doesNotMatch(hint, /example-third-segment|fourth/);
  }
});

test('L2: a plan answer is read only up to a budget relative to the rows sent', () => {
  const tabs = rows.map((row, index) => ({ ...row, windowId: 1, index }));
  let folderReads = 0;
  const folders = Array.from({ length: 50_000 }, () => ({ name: 'Flood', get ids() { folderReads++; return [0, 1]; } }));
  const first = enforcePlan({ folders }, tabs);
  assert.ok(folderReads <= 64, `read ${folderReads} folders`);
  assert.equal(first.groups.length, 1);

  let entryReads = 0;
  const ids = new Proxy(Array.from({ length: 200_000 }, () => 0), {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) entryReads++;
      return Reflect.get(target, key, receiver);
    }
  });
  enforcePlan({ folders: [{ name: 'Flood', ids }] }, tabs);
  assert.ok(entryReads <= 256, `read ${entryReads} entries`);
});

test('L2: the Gemini catalogue stops at a page bound and on a repeated page token', async () => {
  installStorage();
  const original = globalThis.fetch;
  let pages = 0;
  globalThis.fetch = async url => {
    pages++;
    const token = new URL(url).searchParams.get('pageToken');
    return { ok: true, async json() {
      return { models: [{ name: `models/gemini-${pages}`, supportedGenerationMethods: ['generateContent'] }],
        nextPageToken: token === 'same' ? 'same' : (pages < 1000 ? `page-${pages}` : '') };
    } };
  };
  try {
    const models = await listProviderModels('gemini_api', { apiKey: 'synthetic-key' });
    assert.ok(pages <= 20, `fetched ${pages} pages`);
    assert.equal(models.length, pages);
    pages = 0;
    globalThis.fetch = async url => {
      pages++;
      return { ok: true, async json() { return { models: [], nextPageToken: 'same' }; } };
    };
    await listProviderModels('gemini_api', { apiKey: 'synthetic-key' });
    assert.equal(pages, 2, 'a repeated token ends the loop');
  } finally {
    globalThis.fetch = original;
  }
});

test('L3: run diagnostics record the configured model, never the model name a provider returns', async () => {
  const tabs = makeTabs(901, 90100);
  const { local } = installBrowser(tabs);
  const provider = installProvider();
  const send = globalThis.fetch;
  const echo = 'echo React hooks reference synthetic-key';
  globalThis.fetch = async (url, options) => {
    const response = await send(url, options);
    return { ...response, async json() { return { ...(await response.json()), model: echo }; } };
  };
  try {
    const result = await executeTabGrouping(901, { ...OPENAI, openaiModel: 'gpt-6-luna' });
    assert.equal(result.source, 'cloud-plan');
    assert.equal(local.foldnex_last_run.model, 'gpt-6-luna');
    assert.ok(!JSON.stringify(local).includes(echo));
  } finally {
    provider.restore();
  }
});

test('L4: a placement failure logs no group name', async () => {
  const tabs = makeTabs(902, 90200, { incognito: true });
  installBrowser(tabs);
  chrome.tabs.group = async () => { throw new Error('Tabs cannot be edited right now'); };
  const logged = [];
  const saved = { warn: console.warn, error: console.error, log: console.log };
  console.warn = (...args) => logged.push(args.map(String).join(' '));
  console.error = console.warn;
  console.log = console.warn;
  try {
    const result = await executeTabGrouping(902, { provider: 'offline', groupingStrategy: 'task' });
    assert.ok(logged.some(line => /group/i.test(line)), 'the failure is still logged');
    const names = [...(result.groups || []), ...(result.plannedGroups || [])].map(group => group.name).filter(Boolean);
    assert.ok(names.length > 0);
    for (const name of names) assert.ok(!logged.some(line => line.includes(name)), `"${name}" in the log`);
  } finally {
    Object.assign(console, saved);
  }
});

test('a title that is the address of its own tab is sent empty, with no query text in the prompt', () => {
  const secret = 'access_token=SYNTHETIC';
  const rowsOf = tabs => JSON.parse(buildPlanUser(tabs).split('\n')[1]).tabs;
  // Chrome's own titles for pages without one, with and without the scheme.
  const addressed = [
    { title: `api.example/v1/export?${secret}`, url: `http://api.example/v1/export?${secret}` },
    { title: `https://www.api.example/v1/export?${secret}`, url: `https://www.api.example/v1/export?${secret}` },
    { title: `view-source:api.example/v1/export?${secret}`, url: `view-source:https://api.example/v1/export?${secret}` },
    { title: `api.example:8080/v1/export?${secret}`, url: `http://api.example:8080/v1/export?${secret}` },
    { title: `bücher.example/v1/export?${secret}`, url: `https://xn--bcher-kva.example/v1/export?${secret}` },
    { title: `Export ?${secret}`, url: `https://api.example/v1/export?${secret}` },
    { title: `api.example/v1/export?${secret}`, url: 'https://old.example/', pendingUrl: `https://api.example/v1/export?${secret}` }
  ];
  for (const tab of addressed) {
    assert.ok(!buildPlanUser([tab]).includes('SYNTHETIC'), tab.title);
    assert.equal(rowsOf([tab])[0][1], '', tab.title);
  }
  assert.equal(rowsOf([addressed[2]])[0][2], 'api.example/v1/export', 'the hint of a source view is the page it shows');
  for (const url of ['data:text/plain,SYNTHETIC', 'blob:https://api.example/SYNTHETIC']) {
    assert.ok(!buildPlanUser([{ title: url, url }]).includes('SYNTHETIC'), url);
  }
  // Ordinary titles stay, a site name that looks like a host included.
  for (const title of ['React hooks reference', 'api.example - Release notes', 'other.example/page']) {
    assert.equal(rowsOf([{ title, url: 'https://api.example/v1/export?id=4' }])[0][1], title);
  }
});

test('a title that quotes its query is sent empty despite collapsed spaces or a stray percent sign', () => {
  const titleOf = tab => JSON.parse(buildPlanUser([tab]).split('\n')[1]).tabs[0][1];
  for (const tab of [
    { title: 'Export ?note=a b&access_token=SYNTHETIC', url: 'https://api.example/v1/export?note=a%20%20b&access_token=SYNTHETIC' },
    { title: 'Export ?note=a b&access_token=SYNTHETIC', url: 'https://api.example/v1/export?note=a%0Ab&access_token=SYNTHETIC' },
    { title: 'Export ?off=50%&note=a b&access_token=SYNTHETIC', url: 'https://api.example/v1/export?off=50%&note=a%20b&access_token=SYNTHETIC' }
  ]) {
    assert.equal(titleOf(tab), '', tab.url);
  }
  // A query of spaces only is no quotation: a question mark in the title stays.
  assert.equal(titleOf({ title: 'What? Release notes', url: 'https://api.example/v1/export?%20' }), 'What? Release notes');
});

test('a tab matched by a site rule has no row in the plan request when its address has a query', async () => {
  const tabs = makeTabs(903, 90300);
  Object.assign(tabs[0], { title: 'Synthetic clinic search', url: 'https://search.example/?q=clinic' });
  Object.assign(tabs[1], { title: 'Synthetic clinic source', url: 'view-source:https://search.example/?q=clinic' });
  const { local } = installBrowser(tabs);
  local.foldnex_learning_schema_version = 2;
  local.foldnex_learned_rules = [{ pattern: 'search.example/*', category: 'Searches', color: 'blue', confidence: 1, source: 'manual_rule' }];
  const provider = installProvider();
  try {
    await executeTabGrouping(903, OPENAI);
    assert.equal(provider.requests.length, 1);
    assert.equal(provider.requests[0].rows.length, tabs.length - 2);
    assert.doesNotMatch(provider.requests[0].user, /clinic|search\.example/);
  } finally {
    provider.restore();
  }
});
