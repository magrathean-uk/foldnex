import assert from 'node:assert/strict';
import test from 'node:test';

import { describeLateFailure, describeOfferOrigin, describeResult, isReusedResult } from '../src/result-text.js';

const text = (kind, result) => describeResult(kind, result).text;

test('a click and the stored summary of the same cleanup give the same sentence', () => {
  const click = { success: true, outcome: 'complete', groupsCreated: 3, source: 'offline-fallback', fallbackUsed: true, fallbackCode: 'provider_error', fallbackReason: 'Provider returned HTTP 529', duplicateTabsClosed: 2, expectedClosures: 2 };
  const stored = { outcome: 'complete', groupsCreated: 3, source: 'offline-fallback', fallbackUsed: true, fallbackCode: 'provider_error', fallbackHttpStatus: 529, duplicateTabsClosed: 2 };
  assert.deepEqual(describeResult('cleanup', click), describeResult('cleanup', stored));
  assert.equal(text('cleanup', stored), 'Sorted into 3 groups on this device (the engine failed, HTTP 529). Closed 2 duplicate tabs.');
  // Provider wording never reaches the line.
  assert.doesNotMatch(text('cleanup', { ...click, fallbackReason: 'Synthetic provider body' }), /Synthetic/);
});

test('access withdrawn during the request is told apart from access that was never given', () => {
  const result = { outcome: 'complete', groupsCreated: 3, fallbackUsed: true, fallbackCode: 'permission', engineName: 'OpenAI' };
  assert.match(text('cleanup', { ...result, dispatched: true }), /access to OpenAI was withdrawn while the request was running, so tab data may already have been sent; allow it in Settings/);
  const never = text('cleanup', { ...result, dispatched: false });
  assert.match(never, /not allowed in Chrome, so nothing was sent; allow it in Settings/);
  assert.doesNotMatch(never, /may already/);
});

test('reused results say so, and only they do', () => {
  for (const source of ['exact-cache', 'stored-plan', 'plan-upkeep', 'kept-changes']) {
    assert.equal(isReusedResult({ source }), true, source);
    assert.match(text('cleanup', { outcome: 'complete', groupsCreated: 0, source }), /nothing was sent|no request sent/, source);
  }
  for (const source of ['cloud-plan', 'local', 'offline', 'plan-pending', undefined]) assert.equal(isReusedResult({ source }), false, String(source));
});

test('a grouping that Chrome took in part names what is missing instead of repeating the count', () => {
  const placed = { outcome: 'partial', groupsCreated: 8, groupsAttempted: 8, source: 'local' };
  assert.equal(text('cleanup', { ...placed, titlesFailed: 1 }), '8 groups placed. 1 group has no name yet. Try again.');
  assert.equal(text('cleanup', { ...placed, titlesFailed: 1, titlesKept: 1 }), '8 groups placed. 1 group could not be updated. Try again.');
  assert.equal(text('cleanup', { ...placed, titlesFailed: 3, titlesKept: 2 }), '8 groups placed. 1 group has no name yet. 2 groups could not be updated. Try again.');
  assert.equal(text('cleanup', { outcome: 'partial', source: 'plan-upkeep', groupsCreated: 0, titlesFailed: 1, titlesKept: 1 }),
    'Kept the groups; no request sent. 1 group could not be updated. Try again.');
  assert.equal(text('cleanup', { ...placed, ungroupFailed: 2, unplacedTabs: 3 }), '8 groups placed. 2 tabs could not be ungrouped. 1 tab left ungrouped. Try again.');
  assert.equal(text('cleanup', { ...placed, groupsAttempted: 9, titlesFailed: 2 }), '8 of 9 groups placed. 2 groups have no name yet. Try again.');
  assert.equal(text('cleanup', { outcome: 'failed', source: 'plan-upkeep', groupsCreated: 0, groupsAttempted: 1, upkeepFailed: 3, unplacedTabs: 3 }),
    'The groups already here were kept. 3 new tabs could not be added. Try again.');
  assert.equal(text('cleanup', { outcome: 'partial', source: 'plan-upkeep', groupsCreated: 0, upkeepAttached: 1, upkeepFailed: 2, unplacedTabs: 2 }),
    'Added 1 new tab to existing groups; no request sent. 2 new tabs could not be added. Try again.');
  assert.deepEqual(describeResult('cleanup', { outcome: 'failed', groupsCreated: 0, groupsAttempted: 3, duplicateTabsClosed: 1 }),
    { type: 'error', text: 'Chrome refused the grouping, so no groups were created. Closed 1 duplicate tab. Try again.' });
  assert.equal(text('apply', { success: false, reason: 'failed', outcome: 'partial', groupsCreated: 2, groupsAttempted: 2, titlesFailed: 1, offerKept: true }),
    '2 groups placed. 1 group has no name yet. Apply again to finish.');
});

test('Apply is promised again only while the late grouping still waits', () => {
  const refused = { success: false, reason: 'failed', outcome: 'failed', groupsCreated: 0, groupsAttempted: 3, groupsFailed: 3 };
  assert.deepEqual(describeResult('apply', { ...refused, offerKept: true }),
    { type: 'error', text: 'Chrome refused the late grouping, so it was not applied. You can apply it again.' });
  assert.deepEqual(describeResult('apply', { ...refused, offerKept: false }),
    { type: 'error', text: 'Chrome refused the late grouping, so it was not applied. It no longer waits. Run a cleanup again.' });
});

test('closures are set beside the number announced before the click', () => {
  const closed = (duplicateTabsClosed, expectedClosures, duplicateTabsRefused = 0) => describeResult('cleanup',
    { outcome: 'complete', groupsCreated: 1, source: 'local', duplicateTabsClosed, duplicateTabsRefused, expectedClosures });
  assert.equal(closed(2, 2).text, 'Sorted into 1 group on this device. Closed 2 duplicate tabs.');
  assert.deepEqual(closed(2, 0), { type: 'warning', text: 'Sorted into 1 group on this device. Closed 2 duplicate tabs (2 more than announced).' });
  assert.match(closed(1, 3).text, /Closed 1 duplicate tab \(3 expected; the rest changed or were protected, so they stay open\)\./);
  assert.match(closed(0, 1, 1).text, /Closed no duplicate tabs \(1 expected; 1 tab did not close when asked and stays open\)\./);
});

test('a failure says what stopped, what was done and what to do, by its code', () => {
  for (const kind of ['cleanup', 'apply', 'ungroup']) {
    for (const code of ['window-closed', 'storage', 'chrome-refused', 'setup', 'unexpected']) {
      const { type, text: line } = describeResult(kind, { outcome: 'failed', code });
      assert.equal(type, 'error');
      assert.match(line, /stopped/);
      assert.equal(/again/.test(line), code !== 'window-closed', `${kind} ${code}`);
    }
    assert.equal(describeResult(kind, { code: 'busy' }).type, 'warning');
  }
  assert.match(text('cleanup', { outcome: 'failed', code: 'unexpected', duplicateTabsClosed: 3 }), /stopped before it finished\. Closed 3 duplicate tabs\./);
});

test('a late grouping that failed or belongs to another engine says why', () => {
  assert.equal(describeLateFailure().text, 'The late grouping did not come through; the local grouping stays.');
  assert.match(describeLateFailure({ code: 'quota', httpStatus: 429 }).text, /\(the engine's quota is used up, HTTP 429\)/);
  const madeWith = { provider: 'openai', strategy: 'task' };
  assert.match(describeOfferOrigin({ madeWith, engineName: 'OpenAI', sameEngine: false, sameStrategy: true }), /made with OpenAI\. Switch back/);
  assert.match(describeOfferOrigin({ madeWith, engineName: 'OpenAI', sameEngine: true, sameStrategy: true }), /made with another OpenAI model\./);
  assert.match(describeOfferOrigin({ madeWith, engineName: 'OpenAI', sameEngine: true, sameStrategy: false }), /made with By task and OpenAI\./);
  assert.equal(describeResult('apply', { success: false, reason: 'settings-changed' }).type, 'warning');
});

test('a result that could not be saved is not shown as a plain success', () => {
  const shown = describeResult('cleanup', { outcome: 'complete', groupsCreated: 2, source: 'local', notRemembered: true });
  assert.equal(shown.type, 'warning');
  assert.match(shown.text, /could not be saved/);
});

test('a grouping worth a look says what to look at', () => {
  const sorted = (...qualityCodes) => describeResult('cleanup', { outcome: 'complete', groupsCreated: 8, source: 'local', duplicateTabsClosed: 1, qualityCodes });
  assert.deepEqual(sorted('generic'),
    { type: 'warning', text: 'Sorted into 8 groups on this device. At least one has a very general name, so you may want to rename it. Closed 1 duplicate tab.' });
  assert.match(sorted('regional', 'too_many').text, /named after a region.*That is a lot of groups/);
  assert.equal(sorted('oversized').type, 'success');
});
