import assert from 'node:assert/strict';
import test from 'node:test';

import { LearningCache } from '../src/cache-engine.js';

const KEY = LearningCache.STORAGE_KEY;

function installStorage(rules) {
  const local = { foldnex_learning_schema_version: 2, [KEY]: rules };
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

const rule = (pattern, category, extra = {}) => ({
  pattern, category, color: 'blue', confidence: 1, matchCount: 1, userOverride: true,
  source: 'manual_rule', schemaVersion: 2, createdAt: 1, updatedAt: 1, ...extra
});

// Synthetic tabs only.
const tabs = [
  { id: 1, url: 'https://exact.example/' },
  { id: 2, url: 'https://exact.example/anything' },
  { id: 3, url: 'https://docs.example/guide/intro' },
  { id: 4, url: 'https://docs.example/blog/post' },
  { id: 5, url: 'https://sub.wild.example/page' },
  { id: 6, url: 'https://low.example/page' },
  { id: 7, url: 'https://port.example:8080/page' },
  { id: 8, url: 'https://www.www-prefixed.example/page' }
];

const groupOf = async (records, tabId) => {
  installStorage(records);
  const { matchedGroups } = await LearningCache.classifyExplicit(tabs);
  return matchedGroups.find(group => group.tabs.some(tab => tab.id === tabId))?.name ?? null;
};

test('describeRules agrees with classifyExplicit for exact hosts, path wildcards and unsupported records', async () => {
  const records = [
    rule('exact.example', 'Exact'),
    rule('docs.example/*', 'Docs'),
    rule('docs.example/guide/*', 'Guide'),
    rule('*.wild.example/*', 'Wild'),
    rule('low.example/*', 'Low', { confidence: 0.59 }),
    rule('port.example:8080/*', 'Port'),
    rule('www.www-prefixed.example/*', 'Www')
  ];
  const states = LearningCache.describeRules(records);
  assert.deepEqual(states.map(state => state.active), [true, true, true, false, false, false, false]);
  assert.deepEqual(states.map(state => state.code), ['active', 'active', 'active', 'host-wildcard', 'threshold', 'host-form', 'host-form']);

  // Every record the register calls inactive matches no tab; every active one does.
  assert.equal(await groupOf(records, 1), 'Exact');
  assert.equal(await groupOf(records, 2), 'Exact');
  assert.equal(await groupOf(records, 4), 'Docs');
  assert.equal(await groupOf(records, 5), null);
  assert.equal(await groupOf(records, 6), null);
  assert.equal(await groupOf(records, 7), null);
  assert.equal(await groupOf(records, 8), null);
});

test('overlap notes follow the matcher: the longer pattern wins', async () => {
  const records = [rule('docs.example/*', 'Docs'), rule('docs.example/guide/*', 'Guide'), rule('other.example/*', 'Other')];
  const [broad, narrow, other] = LearningCache.describeRules(records);
  assert.deepEqual(broad.overlaps, ['docs.example/guide/*']);
  assert.equal(broad.shadowedBy, null);
  assert.equal(narrow.shadowedBy, null);
  assert.deepEqual(narrow.overlaps, ['docs.example/*']);
  assert.deepEqual(other.overlaps, []);
  assert.equal(await groupOf(records, 3), 'Guide');
  assert.equal(await groupOf(records, 4), 'Docs');

  // guide and guide/* mean the same page tree, so the rule for the tree wins over the wider guide*.
  const records2 = [rule('docs.example/guide*', 'Wide'), rule('docs.example/guide/*', 'Deep')];
  const [wide, deep] = LearningCache.describeRules(records2);
  assert.equal(wide.shadowedBy, null);
  assert.equal(deep.shadowedBy, null);
  assert.equal(await groupOf(records2, 3), 'Deep');
});

test('of two patterns for the same pages the register names the one saved last, as the matcher does', async () => {
  const tab = { id: 1, url: 'https://site.example/page?ref=4' };
  for (const [siteSaved, treeSaved, winner] of [[1, 2, 'Tree'], [2, 1, 'Site'], [1, 1, 'Tree']]) {
    const label = `site saved ${siteSaved}, tree saved ${treeSaved}`;
    const records = [
      rule('site.example', 'Site', { updatedAt: siteSaved }),
      rule('site.example/*', 'Tree', { updatedAt: treeSaved })
    ];
    const [site, tree] = LearningCache.describeRules(records);
    assert.equal(site.shadowedBy, winner === 'Tree' ? 'site.example/*' : null, label);
    assert.equal(tree.shadowedBy, winner === 'Site' ? 'site.example' : null, label);

    installStorage(records);
    const { matchedGroups } = await LearningCache.classifyExplicit([tab]);
    assert.deepEqual(matchedGroups.map(group => group.name), [winner], label);
  }
});

test('active rules group tabs with any query, a long path or a wildcard before the ending', async () => {
  const longFolder = 'section/'.repeat(12);
  const records = [
    rule('docs.example/*', 'Docs'),
    rule(`docs.example/${longFolder}*`, 'Deep'),
    rule('git.example/*/website/*', 'Website'),
    rule('search.example/find', 'Find')
  ];
  const states = LearningCache.describeRules(records);
  assert.ok(states.every(state => state.active && state.shadowedBy === null));

  installStorage(records);
  const { matchedGroups, matchedTabIds } = await LearningCache.classifyExplicit([
    { id: 1, url: 'https://docs.example/?q=clinic' },
    { id: 2, url: `https://docs.example/${longFolder}page?id=4` },
    { id: 3, url: 'https://git.example/team/website?tab=files' },
    { id: 4, url: 'https://search.example/find?q=clinic' },
    { id: 5, url: 'https://search.example/finder?q=clinic' }
  ]);
  assert.deepEqual(
    matchedGroups.map(group => [group.name, group.tabs.map(item => item.id)]),
    [['Docs', [1]], ['Deep', [2]], ['Website', [3]], ['Find', [4]]]
  );
  assert.deepEqual([...matchedTabIds], [1, 2, 3, 4]);
});

test('observed and invalid records are inactive, and unreachable paths are named', () => {
  const states = LearningCache.describeRules([
    rule('seen.example/*', 'Seen', { source: 'ai_observation' }),
    { pattern: 'has space', category: 'Odd' },
    rule('docs.example/guide/', 'Trailing'),
    rule('docs.example/page#section', 'Fragment')
  ]);
  assert.deepEqual(states.map(state => state.code), ['observed', 'invalid', 'path', 'path']);
  assert.ok(states.every(state => !state.active));
});

test('assessPattern probes the real matcher', () => {
  for (const good of ['exact.example', 'docs.example/*', 'docs.example/a/*/c', 'docs.example/file*.pdf']) {
    assert.equal(LearningCache.assessPattern(good).ok, true, good);
  }
  assert.equal(LearningCache.assessPattern('*.example.com/*').code, 'host-wildcard');
  assert.equal(LearningCache.assessPattern('ex*.com').code, 'host-wildcard');
  assert.equal(LearningCache.assessPattern('example.com:8080/*').code, 'host-form');
  assert.match(LearningCache.assessPattern('bücher.example/*').message, /xn--bcher-kva\.example/);
  assert.equal(LearningCache.assessPattern('/docs/*').code, 'host');
});

test('a pattern accepted by assessPattern matches its own sample through classifyExplicit', async () => {
  for (const pattern of ['a.example', 'a.example/*', 'a.example/x/*', 'a.example/x*y']) {
    installStorage([rule(pattern, 'G')]);
    const url = LearningCache.sampleUrl(pattern);
    const { matchedGroups } = await LearningCache.classifyExplicit([{ id: 1, url }]);
    assert.equal(matchedGroups.length, 1, pattern);
  }
});

test('replacePattern swaps a record in place and keeps the rest, even at capacity', async () => {
  const records = Array.from({ length: LearningCache.MAX_RULES }, (_, i) => rule(`s${i}.example/*`, `G${i}`));
  const local = installStorage(structuredClone(records));
  const result = await LearningCache.applyRules([{ pattern: 'moved.example/*', category: 'Moved' }], { replacePattern: 's3.example/*' });
  assert.deepEqual([result.added, result.unprocessed, result.total], [1, 0, LearningCache.MAX_RULES]);
  assert.ok(!local[KEY].some(r => r.pattern === 's3.example/*'));
  assert.deepEqual(local[KEY].filter(r => r.pattern !== 'moved.example/*'), records.filter(r => r.pattern !== 's3.example/*'));
  // Renaming to the same pattern only updates it.
  await LearningCache.applyRules([{ pattern: 'S5.example/*', category: 'Same' }], { replacePattern: 's5.example/*' });
  assert.equal(local[KEY].filter(r => r.pattern === 's5.example/*').length, 1);
});
