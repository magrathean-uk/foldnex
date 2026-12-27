// Every engine's request, answer, errors, usage and time limit, held against the
// providers' documentation of 26 December 2026. The answers are written after the
// documented examples; no network, invented titles and no real key. The tables are
// checked against PROVIDER_CATALOG, so a new engine fails until it is listed.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildPlanSystem,
  buildPlanUser,
  classifyProviderFailure,
  engineSettings,
  PLAN_REQUEST_TIMEOUT_MS,
  planGeminiSchema,
  planJsonSchema,
  planModelUnknown,
  planWindowWithCloud,
  PROVIDER_CATALOG,
  providerSettingKey,
  sendsPlanRequest
} from '../src/ai-engine.js';
import { executeTabGrouping } from '../src/grouper.js';
import { installBrowser, makeTabs } from './plan-harness.js';

const ENGINES = Object.keys(PROVIDER_CATALOG).filter(sendsPlanRequest);
const keyOf = provider => `synthetic-${provider}-key-0123456789`;

/** A key for every engine is saved at once, as after someone has tried them all. */
function savedKeys() {
  return Object.fromEntries(ENGINES.map(provider => [providerSettingKey(provider, 'apiKey'), keyOf(provider)]));
}

function settingsFor(provider, extra = {}) {
  return { provider, ...savedKeys(), openaiOAuthToken: 'synthetic-openai-token', groupingStrategy: 'task', ...extra };
}

const TABS = [
  { id: 500001, title: 'Lantern festival tickets', url: 'https://tickets.lantern.example/spring' },
  { id: 500002, title: 'Cabin booking', url: 'https://stay.lantern.example/cabins' }
];
const FOLDERS = { folders: [{ name: 'Lantern Festival', ids: [0, 1] }] };
const ANSWER = JSON.stringify(FOLDERS);
const DECOY = '{"folders":[{"name":"Draft Thought","ids":[0]}]}';

function reply(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: 'Synthetic',
    async json() { return structuredClone(body); }
  };
}

const realFetch = globalThis.fetch;

function mockFetch(t, respond) {
  const requests = [];
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options, headers: options.headers, body: JSON.parse(options.body) });
    return respond();
  };
  return requests;
}

const plan = settings => planWindowWithCloud(TABS, 2, settings, { recordUsage: false });

function assertEveryEngine(table) {
  assert.deepEqual(Object.keys(table).sort(), [...ENGINES].sort(), 'every engine that sends a request is listed');
}

/* ---- 1. the request ---------------------------------------------------- */

const SYSTEM = buildPlanSystem(2);
const USER = buildPlanUser(TABS);
const CHAT = [{ role: 'system', content: SYSTEM }, { role: 'user', content: USER }];
const bearer = provider => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${keyOf(provider)}` });
const JSON_MODE = { type: 'json_object' };

const REQUESTS = {
  anthropic: {
    url: 'https://api.anthropic.com/v1/messages',
    headers: {
      'content-type': 'application/json',
      'x-api-key': keyOf('anthropic'),
      'anthropic-version': '2026-10-21',
      'anthropic-dangerous-direct-browser-access': 'true',
      'anthropic-beta': 'server-side-fallback-2026-07-01'
    },
    body: {
      model: 'claude-sonnet-5-6',
      max_tokens: 3072,
      system: SYSTEM,
      messages: [{ role: 'user', content: USER }],
      output_config: { format: { type: 'json_schema', schema: planJsonSchema() }, effort: 'low' },
      fallbacks: 'default'
    }
  },
  cerebras: {
    url: 'https://api.cerebras.ai/v1/chat/completions',
    headers: bearer('cerebras'),
    body: { model: 'qwen-3.8-27b', temperature: 0, reasoning_effort: 'low', max_tokens: 3072, response_format: JSON_MODE, messages: CHAT }
  },
  deepseek: {
    url: 'https://api.deepseek.com/chat/completions',
    headers: bearer('deepseek'),
    body: { model: 'deepseek-flash', reasoning_effort: 'low', thinking: { type: 'enabled' }, max_tokens: 3072, response_format: JSON_MODE, messages: CHAT }
  },
  gemini_api: {
    url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': keyOf('gemini_api') },
    body: {
      system_instruction: { parts: [{ text: SYSTEM }] },
      contents: [{ role: 'user', parts: [{ text: USER }] }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: planGeminiSchema(),
        maxOutputTokens: 3072,
        thinkingConfig: { thinkingLevel: 'LOW' }
      }
    }
  },
  groq: {
    url: 'https://api.groq.com/openai/v1/chat/completions',
    headers: bearer('groq'),
    body: {
      model: 'openai/gpt-oss-120b',
      temperature: 0,
      reasoning_effort: 'low',
      include_reasoning: false,
      max_completion_tokens: 3072,
      response_format: JSON_MODE,
      messages: [{ role: 'user', content: `${SYSTEM}\n\n${USER}` }]
    }
  },
  openai: {
    url: 'https://api.openai.com/v1/chat/completions',
    headers: bearer('openai'),
    body: {
      model: 'gpt-6-luna',
      reasoning_effort: 'none',
      service_tier: 'priority',
      max_completion_tokens: 1024,
      response_format: { type: 'json_schema', json_schema: { name: 'tab_folders', strict: true, schema: planJsonSchema() } },
      messages: [{ role: 'developer', content: SYSTEM }, { role: 'user', content: USER }]
    }
  },
  openrouter: {
    url: 'https://openrouter.ai/api/v1/chat/completions',
    headers: { ...bearer('openrouter'), 'HTTP-Referer': 'https://github.com/magrathean-uk/foldnex', 'X-OpenRouter-Title': 'Foldnex' },
    body: {
      model: 'google/gemini-3.5-flash-lite',
      reasoning: { effort: 'low', exclude: true },
      max_tokens: 3072,
      response_format: JSON_MODE,
      messages: CHAT
    }
  },
  xai: {
    url: 'https://api.x.ai/v1/chat/completions',
    headers: bearer('xai'),
    body: { model: 'grok-4.7', reasoning_effort: 'low', max_tokens: 3072, response_format: JSON_MODE, messages: CHAT }
  },
  ollama: {
    url: 'http://localhost:11434/v1/chat/completions',
    headers: bearer('ollama'),
    body: { model: 'qwen2.5-coder:32b', temperature: 0, max_tokens: 1024, keep_alive: '5m', response_format: JSON_MODE, messages: CHAT }
  }
};

test('the request table lists every engine', () => assertEveryEngine(REQUESTS));

for (const provider of ENGINES) {
  test(`${provider}: the plan request has the documented address, headers, model and controls, with its own key only`, async t => {
    const expected = REQUESTS[provider];
    assert.ok(expected, `${provider} is not in the request table`);
    const requests = mockFetch(t, () => reply(ANSWERS[provider].body));
    await plan(settingsFor(provider));
    assert.equal(requests.length, 1);
    const [{ url, options, headers, body }] = requests;
    assert.equal(url, expected.url);
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(headers, expected.headers);
    // Exact, so a field the provider refuses (a penalty, stop, a second token limit) cannot slip in.
    assert.deepEqual(body, expected.body);
    if (body.response_format?.type === 'json_object') assert.match(JSON.stringify(body.messages), /JSON/);
    const sent = JSON.stringify([url, headers, body]);
    for (const other of ENGINES.filter(engine => engine !== provider)) assert.equal(sent.includes(keyOf(other)), false, `${other}'s key`);
    assert.equal(sent.includes('synthetic-openai-token'), false);
    assert.equal(url.includes(keyOf(provider)) || JSON.stringify(body).includes(keyOf(provider)), false, 'the key is only in its header');
  });
}

/* ---- 2. the answer and its usage --------------------------------------- */

const chat = (provider, message, usage, extra = {}) => ({
  id: `synthetic-${provider}-1`,
  object: 'chat.completion',
  created: 1798243200,
  model: PROVIDER_CATALOG[provider].defaultModel,
  choices: [{ index: 0, message: { role: 'assistant', content: ANSWER, ...message }, finish_reason: 'stop' }],
  usage,
  ...extra
});
const numbers = (promptTokens, completionTokens, totalTokens, cachedTokens, reasoningTokens) =>
  ({ promptTokens, completionTokens, totalTokens, cachedTokens, reasoningTokens });

const ANSWERS = {
  anthropic: {
    body: {
      id: 'msg_synthetic', type: 'message', role: 'assistant', model: 'claude-sonnet-5-6', stop_reason: 'end_turn',
      content: [{ type: 'thinking', thinking: DECOY }, { type: 'text', text: ANSWER }],
      usage: {
        input_tokens: 200, cache_read_input_tokens: 100, cache_creation_input_tokens: 40,
        output_tokens: 55, output_tokens_details: { thinking_tokens: 0 }
      }
    },
    usage: numbers(340, 55, 395, 100, 0)
  },
  cerebras: {
    body: chat('cerebras', { reasoning: DECOY }, { prompt_tokens: 312, completion_tokens: 96, total_tokens: 408 },
      { time_info: { queue_time: 0.001, prompt_time: 0.002, completion_time: 0.05, total_time: 0.06 } }),
    usage: numbers(312, 96, 408, 0, null)
  },
  deepseek: {
    body: chat('deepseek', { reasoning_content: DECOY }, {
      prompt_tokens: 520, completion_tokens: 140, total_tokens: 660,
      prompt_tokens_details: { cached_tokens: 384 }, prompt_cache_hit_tokens: 384, prompt_cache_miss_tokens: 136,
      completion_tokens_details: { reasoning_tokens: 90 }
    }),
    usage: numbers(520, 140, 660, 384, 90)
  },
  gemini_api: {
    body: {
      candidates: [{ content: { role: 'model', parts: [{ thought: true, text: DECOY }, { text: ANSWER }] }, finishReason: 'STOP', index: 0 }],
      usageMetadata: { promptTokenCount: 410, candidatesTokenCount: 60, thoughtsTokenCount: 75, totalTokenCount: 545 },
      modelVersion: 'gemini-3.5-flash-lite'
    },
    usage: numbers(410, 135, 545, 0, 75)
  },
  groq: {
    body: chat('groq', {}, {
      queue_time: 0.02, prompt_tokens: 300, prompt_time: 0.01, completion_tokens: 80,
      completion_time: 0.1, total_tokens: 380, total_time: 0.11
    }, { system_fingerprint: 'fp_synthetic', x_groq: { id: 'req_synthetic' } }),
    usage: numbers(300, 80, 380, 0, null)
  },
  openai: {
    body: chat('openai', { refusal: null }, {
      prompt_tokens: 600, completion_tokens: 50, total_tokens: 650,
      prompt_tokens_details: { cached_tokens: 128 }, completion_tokens_details: { reasoning_tokens: 0 }
    }, { service_tier: 'priority' }),
    usage: numbers(600, 50, 650, 128, 0)
  },
  openrouter: {
    body: chat('openrouter', { refusal: null }, {
      prompt_tokens: 350, completion_tokens: 120, total_tokens: 470,
      prompt_tokens_details: { cached_tokens: 32 }, completion_tokens_details: { reasoning_tokens: 64 }
    }, { provider: 'Google' }),
    usage: numbers(350, 120, 470, 32, 64)
  },
  xai: {
    body: chat('xai', { refusal: null }, {
      prompt_tokens: 450, completion_tokens: 130, total_tokens: 580,
      prompt_tokens_details: { cached_tokens: 256 }, completion_tokens_details: { reasoning_tokens: 70 }
    }),
    usage: numbers(450, 130, 580, 256, 70)
  },
  ollama: {
    body: chat('ollama', {}, { prompt_tokens: 280, completion_tokens: 45, total_tokens: 325 }),
    usage: numbers(280, 45, 325, 0, null)
  }
};

test('the answer table lists every engine', () => assertEveryEngine(ANSWERS));

for (const provider of ENGINES) {
  test(`${provider}: the documented answer is read into the folders and its usage into the numbers`, async t => {
    const expected = ANSWERS[provider];
    assert.ok(expected, `${provider} is not in the answer table`);
    mockFetch(t, () => reply(expected.body));
    const result = await plan(settingsFor(provider));
    assert.deepEqual(result.json, FOLDERS);
    const { promptTokens, completionTokens, totalTokens, cachedTokens, reasoningTokens } = result.meta.usage;
    assert.deepEqual({ promptTokens, completionTokens, totalTokens, cachedTokens, reasoningTokens }, expected.usage);
    assert.equal(result.meta.provider, provider);
    assert.equal(result.meta.model, PROVIDER_CATALOG[provider].defaultModel);
  });
}

test('Gemini: an answer cut off or withheld is named as such', async t => {
  for (const [body, code] of [
    [{ candidates: [{ content: { parts: [{ text: '{"folders":[' }] }, finishReason: 'MAX_TOKENS' }] }, 'max_tokens'],
    [{ candidates: [{ finishReason: 'SAFETY' }] }, 'refusal'],
    [{ promptFeedback: { blockReason: 'OTHER' } }, 'refusal']
  ]) {
    mockFetch(t, () => reply(body));
    await assert.rejects(plan(settingsFor('gemini_api')), error => classifyProviderFailure(error).code === code);
  }
});

/* ---- 3. errors ---------------------------------------------------------- */

const openAIError = (message, type) => ({ error: { message, type, param: null, code: null } });

// [status, body after the documented shape, code]. `text` of each body must reach
// the error's own message, except for Anthropic, whose message is fixed text.
const ERRORS = {
  anthropic: [
    [401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 'auth'],
    [429, { type: 'error', error: { type: 'rate_limit_error', message: 'Rate limit reached' } }, 'quota']
  ],
  cerebras: [
    [401, { message: 'Wrong API Key', type: 'invalid_request_error', param: 'api_key', code: 'wrong_api_key' }, 'auth'],
    [429, { message: 'Requests per minute limit exceeded', type: 'too_many_requests_error', param: 'quota', code: 'request_quota_exceeded' }, 'quota'],
    [400, { message: 'Model does not exist', type: 'invalid_request_error', param: 'model', code: 'model_not_found' }, 'rejected']
  ],
  deepseek: [
    [401, openAIError('Authentication Fails', 'authentication_error'), 'auth'],
    [402, openAIError('Insufficient Balance', 'unknown_error'), 'quota'],
    [429, openAIError('Rate Limit Reached', 'rate_limit_error'), 'quota']
  ],
  gemini_api: [
    [400, { error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }, 'auth'],
    [400, { error: { code: 400, message: 'Invalid JSON payload received.', status: 'INVALID_ARGUMENT' } }, 'rejected'],
    [429, { error: { code: 429, message: 'Resource has been exhausted.', status: 'RESOURCE_EXHAUSTED' } }, 'quota']
  ],
  groq: [
    [401, { error: { message: 'Invalid API Key', type: 'invalid_request_error' } }, 'auth'],
    [429, { error: { message: 'Rate limit reached for model', type: 'tokens' } }, 'quota']
  ],
  openai: [
    [401, openAIError('Incorrect API key provided.', 'invalid_request_error'), 'auth'],
    [429, openAIError('You exceeded your current quota.', 'insufficient_quota'), 'quota']
  ],
  openrouter: [
    [401, { error: { code: 401, message: 'No auth credentials found' } }, 'auth'],
    [402, { error: { code: 402, message: 'Insufficient credits' } }, 'quota']
  ],
  xai: [
    [400, { code: 'Client specified an invalid argument', error: 'Incorrect API key provided: sy***89. You can obtain an API key from the console.' }, 'auth'],
    [400, { code: 'Client specified an invalid argument', error: 'Argument not supported on this model: presencePenalty' }, 'rejected'],
    [429, { code: 'Some resource has been exhausted', error: 'Too many requests' }, 'quota']
  ],
  ollama: [
    [403, {}, 'origin'],
    [404, openAIError('model "qwen2.5-coder:32b" not found, try pulling it first', 'api_error'), 'rejected']
  ]
};

const textOf = body => body.error?.message || body.message || (typeof body.error === 'string' ? body.error : '');
const failureOf = work => work.then(() => assert.fail('the request succeeded'), error => error);

test('the error table lists every engine', () => assertEveryEngine(ERRORS));

for (const provider of ENGINES) {
  test(`${provider}: the documented errors are classified, and their text holds no key`, async t => {
    assert.ok(ERRORS[provider], `${provider} is not in the error table`);
    for (const [status, body, code] of ERRORS[provider]) {
      const requests = mockFetch(t, () => reply(body, status));
      const error = await failureOf(plan(settingsFor(provider)));
      const label = `${status} ${textOf(body)}`;
      assert.equal(requests.length, 1, label);
      assert.deepEqual(classifyProviderFailure(error), { code, detail: `Provider returned HTTP ${status}` }, label);
      if (provider !== 'anthropic') assert.ok(error.message.includes(textOf(body).slice(0, 60)), `the body's text is read: ${label}`);
      assert.equal(error.message.includes(keyOf(provider)), false, label);
    }
  });
}

// No documented example quotes a whole key. This is the worst case of the same
// bodies: a server that does quote it must not put it into Foldnex's error.
for (const provider of ENGINES) {
  test(`${provider}: an error body that quotes the sent key does not put it into the error message`, async t => {
    assert.ok(ERRORS[provider], `${provider} is not in the error table`);
    const [status, documented] = ERRORS[provider].find(([, body]) => textOf(body));
    const quoting = `Incorrect API key provided: ${keyOf(provider)}`;
    const body = typeof documented.error === 'string' ? { ...documented, error: quoting }
      : documented.error ? { ...documented, error: { ...documented.error, message: quoting } }
        : { ...documented, message: quoting };
    mockFetch(t, () => reply(body, status));
    const error = await failureOf(plan(settingsFor(provider)));
    assert.equal(JSON.stringify(classifyProviderFailure(error)).includes(keyOf(provider)), false);
    assert.equal(error.message.includes(keyOf(provider)), false, 'the key is in error.message');
  });
}

// OpenRouter answers HTTP 200 once a provider has accepted the request; a later
// failure stands in the body (openrouter.ai/docs/api/reference/errors-and-debugging).
const brokenOff = error => ({
  ...chat('openrouter', {}, { prompt_tokens: 350, completion_tokens: 4, total_tokens: 354 }),
  choices: [{ index: 0, message: { role: 'assistant', content: '' }, finish_reason: 'error', error }]
});
const typed = (code, message, type) => ({ code, message, metadata: { error_type: type } });
const HTTP = status => `Provider returned HTTP ${status}`;

for (const [what, body, code, detail] of [
  ['a rate limit without choices', { id: 'gen-synthetic', error: typed(429, 'Rate limit exceeded', 'rate_limit_exceeded') }, 'quota', HTTP(429)],
  ['a rate limit beside an empty choice', { ...brokenOff(undefined), error: typed(429, 'Rate limit exceeded', 'rate_limit_exceeded') }, 'quota', HTTP(429)],
  ['a lost provider in the choice', brokenOff(typed(502, 'Provider disconnected mid-stream', 'provider_unavailable')), 'provider_error', HTTP(502)],
  ['used-up credit', { error: typed(402, 'Insufficient credits', 'payment_required') }, 'quota', HTTP(402)],
  ['a rejected key', { error: typed(401, 'Invalid credentials', 'authentication') }, 'auth', HTTP(401)],
  ['a code written as text', { error: { code: '429', message: 'Rate limit exceeded' } }, 'quota', HTTP(429)],
  ['a code that is no failed status', { error: { code: 200, message: 'Synthetic' } }, 'provider_error', 'Provider request failed'],
  ['no code and no text', { error: {} }, 'provider_error', 'Provider request failed'],
  ['a window the model declined', { error: typed(403, 'The model refused to respond', 'refusal') }, 'refusal', 'The provider declined this window'],
  ['a window a filter declined', brokenOff(typed(403, 'Blocked', 'content_policy_violation')), 'refusal', 'The provider declined this window'],
  ['the output limit', brokenOff(typed(400, 'Output limit reached', 'max_tokens_exceeded')), 'max_tokens', 'The answer was cut off at its output limit']
]) {
  test(`openrouter: ${what} in an HTTP 200 answer is reported as that failure`, async t => {
    const requests = mockFetch(t, () => reply(body));
    const error = await failureOf(plan(settingsFor('openrouter')));
    assert.deepEqual(classifyProviderFailure(error), { code, detail });
    assert.equal(requests.length, 1, 'not sent again');
  });
}

test('openrouter: an error in an HTTP 200 answer does not carry the key, and a null error is none', async t => {
  mockFetch(t, () => reply({ error: { code: 401, message: `Incorrect API key provided:\n${keyOf('openrouter')}` } }));
  const error = await failureOf(plan(settingsFor('openrouter')));
  assert.equal(error.message, 'OpenRouter API HTTP 401: Incorrect API key provided: [key]');

  mockFetch(t, () => reply({ ...ANSWERS.openrouter.body, error: null }));
  assert.deepEqual((await plan(settingsFor('openrouter'))).json, FOLDERS);
});

test('a scrap typed as the key is still reported as a wrong key', async t => {
  mockFetch(t, () => reply({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.' } }, 400));
  const error = await failureOf(plan({ ...settingsFor('gemini_api'), geminiApiKey: 'key' }));
  assert.equal(classifyProviderFailure(error).code, 'auth');
});

/* ---- 4. DeepSeek answers that cannot be used ---------------------------- */

const CUT_OFF = '{"folders":[{"name":"Lantern Festival","ids":[0,1]},{"name":"Cab';

for (const [index, [what, content, finishReason]] of [
  ['only spaces, finished with stop', '          \n   ', 'stop'],
  ['a cut-off text, insufficient_system_resource', CUT_OFF, 'insufficient_system_resource'],
  ['a cut-off text, aborted', CUT_OFF, 'aborted']
].entries()) {
  test(`deepseek: ${what} is unusable and the tabs get the local result`, async t => {
    const windowId = 610 + index;
    const tabs = makeTabs(windowId, windowId * 100);
    const { local } = installBrowser(tabs);
    t.mock.method(console, 'error', () => {});
    t.mock.method(console, 'warn', () => {});
    const body = chat('deepseek', {}, { prompt_tokens: 90, completion_tokens: 30, total_tokens: 120 });
    body.choices[0] = { index: 0, message: { role: 'assistant', content, reasoning_content: DECOY }, finish_reason: finishReason };
    const requests = mockFetch(t, () => reply(body));

    assert.equal((await plan(settingsFor('deepseek'))).json, null);
    const result = await executeTabGrouping(windowId, settingsFor('deepseek'));

    assert.equal(requests.length, 2, 'one for each call, no repeat');
    assert.equal(result.success, true);
    assert.equal(result.fallbackUsed, true);
    assert.equal(result.fallbackCode, 'provider_error');
    assert.equal(result.fallbackReason, 'Provider answer could not be used');
    assert.equal(local.foldnex_last_run.fallbackCode, 'provider_error');
    assert.ok(result.groupsCreated > 0, 'the cleanup ran locally');
    assert.ok(!result.groups.some(group => group.name === 'Draft Thought' || group.name === 'Lantern Festival'));
  });
}

/* ---- 5. saved models and defaults --------------------------------------- */

const DEFAULTS = {
  anthropic: 'claude-sonnet-5-6',
  cerebras: 'qwen-3.8-27b',
  deepseek: 'deepseek-flash',
  gemini_api: 'gemini-3.5-flash-lite',
  groq: 'openai/gpt-oss-120b',
  openai: 'gpt-6-luna',
  openrouter: 'google/gemini-3.5-flash-lite',
  xai: 'grok-4.7',
  ollama: 'qwen2.5-coder:32b'
};

test('a saved model is kept, only an unsaved one gets the default, and every default is known', () => {
  assertEveryEngine(DEFAULTS);
  for (const provider of ENGINES) {
    const name = providerSettingKey(provider, 'model');
    assert.equal(engineSettings({}, provider).model, DEFAULTS[provider], provider);
    assert.equal(engineSettings({ [name]: '' }, provider).model, DEFAULTS[provider], provider);
    assert.equal(engineSettings({ [name]: 'synthetic-saved-model' }, provider).model, 'synthetic-saved-model', provider);
    assert.equal(planModelUnknown(provider, DEFAULTS[provider]), false, provider);
  }
});

test('Gemini: a saved 2.5 Flash or Pro is asked by its own name, with the level that its Gemini 3 replacement takes', async t => {
  for (const [model, thinkingConfig, temperature] of [
    ['gemini-2.5-flash', { thinkingLevel: 'LOW' }, undefined],
    ['gemini-2.5-pro', { thinkingLevel: 'LOW' }, undefined],
    ['gemini-2.5-flash-lite', { thinkingBudget: 512 }, 0]
  ]) {
    const requests = mockFetch(t, () => reply(ANSWERS.gemini_api.body));
    const result = await plan({ ...settingsFor('gemini_api'), geminiModel: model });
    assert.ok(requests[0].url.endsWith(`/models/${model}:generateContent`), model);
    assert.deepEqual(requests[0].body.generationConfig.thinkingConfig, thinkingConfig, model);
    assert.equal(requests[0].body.generationConfig.temperature, temperature, model);
    assert.equal(result.meta.model, model);
  }
});

/* ---- 6. the time limit -------------------------------------------------- */

for (const provider of ENGINES) {
  test(`${provider}: the plan request ends after PLAN_REQUEST_TIMEOUT_MS with a timeout`, async t => {
    const turn = () => new Promise(resolve => setImmediate(resolve));
    const requests = mockFetch(t, () => new Promise(() => {}));
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let ended = null;
    plan(settingsFor(provider)).then(value => { ended = { value }; }, error => { ended = { error }; });
    for (let count = 0; count < 500 && requests.length === 0; count++) await turn();
    assert.equal(requests.length, 1);
    t.mock.timers.tick(PLAN_REQUEST_TIMEOUT_MS - 1);
    await turn();
    assert.equal(ended, null, 'it may still answer until the limit');
    assert.equal(requests[0].options.signal.aborted, false);
    t.mock.timers.tick(1);
    for (let count = 0; count < 500 && ended === null; count++) await turn();
    assert.equal(requests[0].options.signal.aborted, true);
    assert.deepEqual(classifyProviderFailure(ended?.error), { code: 'timeout', detail: 'Provider timed out' });
    assert.equal(requests.length, 1, 'not sent again');
  });
}
