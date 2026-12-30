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

test('near the rule limit, a batch adds only what fits and still replaces the rules that are there', async () => {
  const rows = [
    {
      name: 'one below the limit', stored: MAX - 1, length: MAX,
      batches: [
        { entries: [entry('fill')], counts: { added: 1, unprocessed: 0, total: MAX } },
        { entries: [entry('extra')], counts: { added: 0, unprocessed: 1, total: MAX } }
      ],
      check: (rules, name) => assert.deepEqual(rules.slice(0, MAX - 1), stored(MAX - 1), `${name}: existing records are untouched`)
    },
    {
      name: 'a replacement at the limit', stored: MAX, length: MAX,
      batches: [{ entries: [{ pattern: 'SITE5.example/*', category: 'Renamed', color: 'green' }], counts: { updated: 1, added: 0, unprocessed: 0 } }],
      check: (rules, name) => {
        assert.equal(rules[5].category, 'Renamed', name);
        assert.equal(rules[5].createdAt, 1, `${name}: creation time is kept on replacement`);
      }
    },
    {
      name: 'storage already over the limit', stored: MAX + 20, length: MAX + 20,
      batches: [{
        entries: [entry('new1'), entry('new2'), { pattern: 'site0.example/*', category: 'Changed' }],
        counts: { added: 0, updated: 1, unprocessed: 2, total: MAX + 20 }
      }],
      check: (rules, name) => assert.equal(rules[0].category, 'Changed', name)
    },
    {
      name: 'a batch that exactly fills the room left', stored: MAX - 3, length: MAX,
      batches: [{ entries: [entry('a'), entry('b'), entry('c')], counts: { added: 3, unprocessed: 0, total: MAX } }]
    }
  ];
  for (const row of rows) {
    const local = installStorage(stored(row.stored));
    for (const { entries, counts } of row.batches) {
      const result = await LearningCache.applyRules(entries);
      assert.deepEqual(Object.fromEntries(Object.keys(counts).map(key => [key, result[key]])), counts, row.name);
    }
    assert.equal(local[KEY].length, row.length, row.name);
    row.check?.(local[KEY], row.name);
  }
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

test('a rule saved right after a large import counts as saved last, also when the clock stands still or goes back', async () => {
  const local = installStorage(stored(1));
  const { now } = Date;
  try {
    Date.now = () => 1000;
    await LearningCache.applyRules([...Array.from({ length: 50 }, (_, i) => entry(`a${i}`)), { pattern: 'docs.example/a/*/*', category: 'Imported' }]);
    Date.now = () => 900;
    await LearningCache.applyRules([{ pattern: 'docs.example/*/b/*', category: 'Typed' }]);
    // Edited in place, the first one is the last saved again.
    const winner = () => LearningCache.matchUrl('https://docs.example/a/b/c', LearningCache.buildDomainIndex(local[KEY])).category;
    assert.equal(winner(), 'Typed');
    await LearningCache.applyRules([{ pattern: 'docs.example/a/*/*', category: 'Edited' }]);
    assert.equal(winner(), 'Edited');
  } finally { Date.now = now; }
});

test('manual additions and imports share one normalisation', () => {
  const messy = { pattern: ' HTTPS://WWW.Example.COM/**path ', category: ` ${'x'.repeat(60)} `, color: 'PURPLE' };
  const { rule } = LearningCache.normaliseRule(messy);
  assert.deepEqual(rule, { pattern: 'example.com/*path', category: 'x'.repeat(40), color: 'purple' });
  assert.equal(LearningCache.normaliseRule({ pattern: 'a'.repeat(201), category: 'T' }).rule, undefined);
  assert.equal(LearningCache.normaliseRule({ pattern: 'ab', category: 'T' }).rule, undefined);
  assert.equal(LearningCache.normaliseRule({ pattern: 'x.example/*', category: 'T', color: 'nope' }).rule.color, 'blue');
});

test('deleting a rule leaves records that cannot be read, and such a record can be deleted by itself', async () => {
  const odd = [{ pattern: 'x'.repeat(300), category: 'Long' }, { pattern: 7, note: 'hand edited' }, null];
  const local = installStorage([odd[0], ...stored(2), odd[1], odd[2]]);
  assert.ok(await LearningCache.deleteRule('SITE0.example/*'));
  assert.deepEqual(local[KEY], [odd[0], stored(2)[1], odd[1], odd[2]]);

  assert.deepEqual(await LearningCache.getStoredRules(), local[KEY], 'the list for Settings holds every record');
  assert.equal((await LearningCache.getRules()).length, 1, 'grouping reads valid rules only');
  assert.deepEqual(LearningCache.describeRules(await LearningCache.getStoredRules()).map(state => state.code),
    ['invalid', 'active', 'invalid', 'invalid']);

  assert.ok(await LearningCache.deleteRule((await LearningCache.getStoredRules())[2]));
  assert.ok(await LearningCache.deleteRule(null));
  assert.deepEqual(local[KEY], [odd[0], stored(2)[1]]);
  assert.equal(await LearningCache.deleteRule('absent.example/*'), null);
});

test('a deleted rule comes back as the record it was, unless the rules changed since', async () => {
  const observed = { ...stored(1)[0], source: 'ai_observation', confidence: 0.4 };
  const local = installStorage([...stored(3).slice(1), observed]);
  const before = await LearningCache.getStoredRules();
  const removed = await LearningCache.deleteRule(observed.pattern);
  assert.equal(removed.after.length, 2);
  assert.equal(await LearningCache.restoreRules(removed), true);
  assert.deepEqual(local[KEY], before);

  const undo = await LearningCache.deleteRule(observed.pattern);
  await LearningCache.applyRules([entry('later')]);
  const changed = structuredClone(local[KEY]);
  assert.equal(await LearningCache.restoreRules(undo), false);
  assert.deepEqual(local[KEY], changed);
});

test('rules of one group share the colour chosen last, and an entry without a colour takes it', async () => {
  const local = installStorage([...stored(1), { ...stored(2)[1], category: 'Work', color: 'red' }]);
  const colours = () => local[KEY].map(rule => [rule.category, rule.color]);
  await LearningCache.applyRules([{ pattern: 'wiki.example/*', category: 'work', color: 'green' }]);
  assert.deepEqual(colours(), [['Group 0', 'blue'], ['Work', 'green'], ['work', 'green']]);
  assert.equal(local[KEY][1].updatedAt, 1, 'a new colour is not a new rule');

  await LearningCache.applyRules([
    { pattern: 'tracker.example/*', category: 'Work' },
    { pattern: 'other.example/*', category: 'Work', color: 'teal' }
  ]);
  assert.deepEqual(colours().slice(1), [['Work', 'green'], ['work', 'green'], ['Work', 'green'], ['Work', 'green']]);
  assert.equal(LearningCache.groupColour(local[KEY], ' WORK '), 'green');
  assert.equal(LearningCache.groupColour(local[KEY], 'Unknown'), null);
  const colourOf = LearningCache.groupColours(local[KEY]);
  assert.deepEqual([' WORK ', 'Group 0', 'Unknown', undefined].map(colourOf), ['green', 'blue', null, null]);
});

test('a rule cannot send tabs to Review Later, and an import counts why', async () => {
  const local = installStorage(stored(1, { category: 'Review Later' }));
  for (const category of ['Review Later', ' review  LATER ']) {
    const refused = LearningCache.normaliseRule({ pattern: 'news.example/*', category });
    assert.equal(refused.code, 'reserved-name');
    assert.match(refused.error, /Review Later/);
  }
  const result = await LearningCache.applyRules([{ pattern: 'news.example/*', category: 'Review Later' }, { pattern: '*', category: 'Bad' }, entry('good')]);
  assert.deepEqual([result.added, result.invalid, result.reserved], [1, 2, 1]);
  assert.equal(local[KEY][0].category, 'Review Later', 'a rule saved earlier stays as it is');
});

test('a write that names the records it replaces touches no other one, and an updated record frees no slot', async () => {
  const local = installStorage(stored(MAX));
  const [first, second] = await LearningCache.getStoredRules();
  const other = await LearningCache.applyRules([entry('fresh'), { pattern: second.pattern, category: 'Other' }], { replaces: [first] });
  assert.deepEqual([other.conflict, other.added, other.updated], [true, 0, 0]);
  const gone = await LearningCache.applyRules([entry('fresh')], { replaces: [{ ...first, category: 'Before' }] });
  assert.equal(gone.conflict, true);
  assert.deepEqual(local[KEY], stored(MAX));

  const full = await LearningCache.applyRules([{ pattern: first.pattern, category: 'Changed' }, entry('fresh')], { replaces: [first] });
  assert.deepEqual([full.conflict, full.updated, full.unprocessed, local[KEY].length], [false, 1, 1, MAX]);
});
