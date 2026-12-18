import assert from 'node:assert/strict';
import test from 'node:test';

import { LearningCache } from '../src/cache-engine.js';

const KEY = LearningCache.STORAGE_KEY;
const MAX = LearningCache.MAX_RULES;

function installStorage(rules) {
  const local = { foldnex_learning_schema_version: 2 };
  if (rules) local[KEY] = rules;
  const area = {
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      return structuredClone(Object.fromEntries(list.filter(k => k in local).map(k => [k, local[k]])));
    },
    async set(values) { Object.assign(local, structuredClone(values)); },
    async remove(keys) { for (const k of Array.isArray(keys) ? keys : [keys]) delete local[k]; }
  };
  globalThis.chrome = { storage: { local: area, session: area } };
  return local;
}

const stored = (n, extra = {}) => Array.from({ length: n }, (_, i) => ({
  pattern: `site${i}.example/*`, category: `Group ${i}`, color: 'blue', confidence: 1,
  matchCount: 1, userOverride: true, source: 'manual_rule', schemaVersion: 2, createdAt: 1, updatedAt: 1, ...extra
}));
const entry = (name, category = 'New') => ({ pattern: `https://www.${name}.example/*`, category, color: 'red' });

test('adding at 299 fills to exactly 300, and the next new rule is refused and counted', async () => {
  const local = installStorage(stored(MAX - 1));
  const first = await LearningCache.applyRules([entry('fill')]);
  assert.deepEqual([first.added, first.unprocessed, first.total], [1, 0, MAX]);
  const second = await LearningCache.applyRules([entry('extra')]);
  assert.deepEqual([second.added, second.unprocessed, second.total], [0, 1, MAX]);
  assert.equal(local[KEY].length, MAX);
  assert.deepEqual(local[KEY].slice(0, MAX - 1), stored(MAX - 1), 'existing records are untouched');
});

test('replacing an existing pattern at capacity still works', async () => {
  const local = installStorage(stored(MAX));
  const result = await LearningCache.applyRules([{ pattern: 'SITE5.example/*', category: 'Renamed', color: 'green' }]);
  assert.deepEqual([result.updated, result.added, result.unprocessed], [1, 0, 0]);
  assert.equal(local[KEY].length, MAX);
  assert.equal(local[KEY][5].category, 'Renamed');
  assert.equal(local[KEY][5].createdAt, 1, 'creation time is kept on replacement');
});

test('storage already over the limit is never grown or truncated by an import', async () => {
  const local = installStorage(stored(MAX + 20));
  const result = await LearningCache.applyRules([entry('new1'), entry('new2'), { pattern: 'site0.example/*', category: 'Changed' }]);
  assert.deepEqual([result.added, result.updated, result.unprocessed, result.total], [0, 1, 2, MAX + 20]);
  assert.equal(local[KEY].length, MAX + 20);
  assert.equal(local[KEY][0].category, 'Changed');
});

test('invalid stored records survive an add', async () => {
  const odd = { pattern: 'x', note: 'hand edited' };
  const local = installStorage([odd, ...stored(2)]);
  await LearningCache.applyRules([entry('fresh')]);
  assert.deepEqual(local[KEY][0], odd);
  assert.equal(local[KEY].length, 4);
});

test('a mixed batch reports added, updated, invalid, repeated and unprocessed accurately', async () => {
  const local = installStorage(stored(MAX - 2));
  const result = await LearningCache.applyRules([
    entry('a'), entry('b'),                              // fills to 300
    { pattern: 'site1.example/*', category: 'Swap' },    // update
    entry('a', 'Again'),                                 // repeated in file
    { pattern: '*', category: 'Bad' },                   // invalid
    null,                                                // invalid
    { pattern: 'no spaces allowed', category: 'Bad' },   // invalid
    entry('c'), entry('d')                               // over capacity
  ]);
  assert.deepEqual(
    { added: result.added, updated: result.updated, invalid: result.invalid, repeated: result.repeated, unprocessed: result.unprocessed, total: result.total },
    { added: 2, updated: 1, invalid: 3, repeated: 1, unprocessed: 2, total: MAX }
  );
  assert.equal(local[KEY].find(r => r.pattern === 'a.example/*').category, 'New', 'first copy wins');
});

test('an exactly full final batch reports no unprocessed entries', async () => {
  installStorage(stored(MAX - 3));
  const result = await LearningCache.applyRules([entry('a'), entry('b'), entry('c')]);
  assert.deepEqual([result.added, result.unprocessed, result.total], [3, 0, MAX]);
});

test('manual, import and correction paths share one normalisation', () => {
  const messy = { pattern: ' HTTPS://WWW.Example.COM/**path ', category: ` ${'x'.repeat(60)} `, color: 'PURPLE' };
  const { rule } = LearningCache.normaliseRule(messy);
  assert.deepEqual(rule, { pattern: 'example.com/*path', category: 'x'.repeat(40), color: 'purple' });
  assert.equal(LearningCache.normaliseRule({ pattern: 'a'.repeat(201), category: 'T' }).rule, undefined);
  assert.equal(LearningCache.normaliseRule({ pattern: 'ab', category: 'T' }).rule, undefined);
  assert.equal(LearningCache.normaliseRule({ pattern: 'x.example/*', category: 'T', color: 'nope' }).rule.color, 'blue');
});

test('learnUserCorrections at capacity keeps every record and refuses only the new pattern', async () => {
  const local = installStorage(stored(MAX));
  const refused = await LearningCache.learnUserCorrections(['https://brand-new.example/page'], 'Fresh', 'red');
  assert.equal(refused.unprocessed, 1);
  assert.deepEqual(local[KEY], stored(MAX));

  const updated = await LearningCache.learnUserCorrections(['https://site7.example/'], 'Moved', 'red');
  assert.equal(updated.updated, 1);
  assert.equal(local[KEY].length, MAX);
  assert.equal(local[KEY][7].category, 'Moved');
  assert.equal(local[KEY][7].matchCount, 2);
});

test('learnUserCorrections never shrinks storage that is already over the limit', async () => {
  const local = installStorage(stored(MAX + 5));
  await LearningCache.learnUserCorrections(['https://site1.example/'], 'Moved', 'red');
  assert.equal(local[KEY].length, MAX + 5);
});

test('corrections at 299 fill the last slot as the newest rule, not drop it', async () => {
  const local = installStorage(stored(MAX - 1));
  await LearningCache.learnUserCorrections(['https://last.example/'], 'Last', 'red');
  assert.equal(local[KEY].length, MAX);
  assert.equal(local[KEY].at(-1).category, 'Last');
});

test('learning from groups prunes observed rules but never a user rule', async () => {
  const observed = stored(5, { userOverride: undefined, source: 'ai_observation', confidence: 0.5 })
    .map((r, i) => ({ ...r, pattern: `seen${i}.example/*` }));
  const local = installStorage([...stored(MAX), ...observed]);
  const before = local[KEY].length;
  assert.equal(typeof LearningCache.learnFromGroupings, 'function');
  await LearningCache.learnFromGroupings([{ name: 'Fresh', color: 'red', tabs: [{ url: 'https://another.example/x' }] }]);
  const after = local[KEY];
  assert.ok(before > MAX);
  assert.equal(after.filter(r => r.userOverride).length, MAX, 'all user rules kept');
  assert.equal(after.length, MAX, 'observed rules pruned to the cap');
});

test('user rules beyond the cap are not dropped by learning', async () => {
  const local = installStorage(stored(MAX + 10));
  await LearningCache.learnFromGroupings([{ name: 'Fresh', color: 'red', tabs: [{ url: 'https://another.example/x' }] }]);
  assert.equal(local[KEY].filter(r => r.userOverride).length, MAX + 10);
});
