// What a failed plan request records and shows: a fixed code and a fixed detail
// built from the error's code and numeric HTTP status only (no provider wording).
import assert from 'node:assert/strict';
import test from 'node:test';

import './plan-harness.js';
import { classifyProviderFailure } from '../src/ai-engine.js';

const httpError = (status, message = `Provider API HTTP ${status}: words from the provider`) => Object.assign(new Error(message), { status });

test('HTTP statuses map to their codes and carry the status in the detail', () => {
  const cases = [
    [httpError(400), 'rejected', 'Provider returned HTTP 400'],
    [httpError(404), 'rejected', 'Provider returned HTTP 404'],
    [httpError(422), 'rejected', 'Provider returned HTTP 422'],
    [httpError(401), 'auth', 'Provider returned HTTP 401'],
    // A 403 is not always a key problem (access, region, a proxy): named by status only.
    [httpError(403), 'provider_error', 'Provider returned HTTP 403'],
    [httpError(429), 'quota', 'Provider returned HTTP 429'],
    // The credit of the account is used up: no outage.
    [httpError(402), 'quota', 'Provider returned HTTP 402'],
    // Ollama's 403 is marked where it arrives: it has no accounts.
    [Object.assign(httpError(403), { code: 'origin' }), 'origin', 'Provider returned HTTP 403'],
    [httpError(500), 'provider_error', 'Provider returned HTTP 500'],
    [httpError(529), 'provider_error', 'Provider returned HTTP 529'],
    // Gemini answers a bad key with 400 and says so: still an authentication failure.
    [httpError(400, 'Gemini API HTTP 400: API key not valid'), 'auth', 'Provider returned HTTP 400'],
    // With a status known, wording in the message does not change the class.
    [httpError(400, 'maximum context length is 4290 tokens, 429 over'), 'rejected', 'Provider returned HTTP 400'],
    [httpError(500, 'upstream timed out, abort, 401'), 'provider_error', 'Provider returned HTTP 500']
  ];
  for (const [error, code, detail] of cases) {
    assert.deepEqual(classifyProviderFailure(error), { code, detail }, error.message);
  }
});

test('failures without a status: network, timeout, unusable answer, fixed classes, anything else', () => {
  const network = Object.assign(new Error('Anthropic · Claude request failed'), { code: 'network' });
  assert.deepEqual(classifyProviderFailure(network), { code: 'network', detail: 'Provider request could not be sent' });
  assert.deepEqual(classifyProviderFailure(new TypeError('Failed to fetch')), { code: 'network', detail: 'Provider request could not be sent' });
  assert.equal(classifyProviderFailure(new Error('Provider request timed out after 30s')).code, 'timeout');
  const aborted = Object.assign(new Error('The operation was cancelled'), { name: 'AbortError' });
  assert.equal(classifyProviderFailure(aborted).code, 'timeout');
  assert.deepEqual(classifyProviderFailure(Object.assign(new Error('x'), { code: 'unreadable' })), { code: 'provider_error', detail: 'Provider answer could not be used' });
  assert.deepEqual(classifyProviderFailure(Object.assign(new Error('x'), { code: 'unusable' })), { code: 'provider_error', detail: 'Provider answer could not be used' });
  for (const code of ['permission', 'refusal', 'max_tokens']) {
    assert.equal(classifyProviderFailure(Object.assign(new Error('x'), { code, status: 400 })).code, code);
  }
  assert.deepEqual(classifyProviderFailure(new RangeError('something else')), { code: 'provider_error', detail: 'Provider request failed' });
  assert.deepEqual(classifyProviderFailure(null), { code: 'provider_error', detail: 'Provider request failed' });
});

test('the detail never holds provider words, whatever the message says', () => {
  const error = httpError(400, 'Rejected Confidential project at https://example.com/private synthetic-secret');
  const { detail } = classifyProviderFailure(error);
  assert.equal(detail, 'Provider returned HTTP 400');
  assert.equal(classifyProviderFailure(Object.assign(new Error('x'), { status: 'four hundred' })).detail, 'Provider request failed');
});
