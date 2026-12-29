import assert from 'node:assert/strict';
import test from 'node:test';

import { LearningCache } from '../src/cache-engine.js';
import { buildLockedGroups, ownerChanges } from '../src/locked-groups.js';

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
  assert.deepEqual(states.map(state => state.active), [true, true, true, true, false, false, false]);
  assert.deepEqual(states.map(state => state.code), ['active', 'active', 'active', 'active', 'threshold', 'host-form', 'host-form']);

  // Every record the register calls inactive matches no tab; every active one does.
  assert.equal(await groupOf(records, 1), 'Exact');
  assert.equal(await groupOf(records, 2), 'Exact');
  assert.equal(await groupOf(records, 4), 'Docs');
  assert.equal(await groupOf(records, 5), 'Wild');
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
  for (const good of ['*.example.com/*', '*.example.co.uk/*', '*.mail.example.com/inbox/*']) {
    assert.equal(LearningCache.assessPattern(good).ok, true, good);
  }
  for (const wildcard of ['ex*.com', '*.*.example.com/*', 'mail.*.example.com/*', '*example.com/*']) {
    assert.equal(LearningCache.assessPattern(wildcard).code, 'host-wildcard', wildcard);
  }
  for (const shared of ['*.com/*', '*.co.uk/*', '*.github.io/*']) {
    assert.equal(LearningCache.assessPattern(shared).code, 'public-ending', shared);
  }
  assert.match(LearningCache.assessPattern('*.www.example.com/*').message, /try "\*\.example\.com"/);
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

test('an edited record gives its place to the new one and the rest stays, even at capacity', async () => {
  const records = Array.from({ length: LearningCache.MAX_RULES }, (_, i) => rule(`s${i}.example/*`, `G${i}`));
  const local = installStorage(structuredClone(records));
  const result = await LearningCache.applyRules([{ pattern: 'moved.example/*', category: 'Moved' }], { replaces: [records[3]] });
  assert.deepEqual([result.added, result.unprocessed, result.total], [1, 0, LearningCache.MAX_RULES]);
  assert.ok(!local[KEY].some(r => r.pattern === 's3.example/*'));
  assert.deepEqual(local[KEY].filter(r => r.pattern !== 'moved.example/*'), records.filter(r => r.pattern !== 's3.example/*'));
  // Renaming to the same pattern only updates it.
  await LearningCache.applyRules([{ pattern: 'S5.example/*', category: 'Same' }], { replaces: [records[5]] });
  assert.equal(local[KEY].filter(r => r.pattern === 's5.example/*').length, 1);
});

test('a saved rule keeps a capital letter whose small form is another letter', async () => {
  for (const letter of ['İ', 'ẞ', 'Ω', 'Å', 'ᾈ', 'É', 'Σ']) {
    installStorage([]);
    const url = `https://wiki.example/${encodeURIComponent(letter)}zmir`;
    await LearningCache.applyRules([{ pattern: url, category: 'Trip' }]);
    assert.equal((await LearningCache.classifyExplicit([{ id: 1, url }])).matchedTabIds.size, 1, letter);
  }
});

test('a host written with its final dot is the same site, in the address and in the rule', async () => {
  installStorage([rule('*.bank.example/*', 'Bank'), rule('shop.example./*', 'Shop'), rule('*.example./*', 'Everything', { confidence: 0.1 })]);
  const { matchedTabIds } = await LearningCache.classifyExplicit([
    'https://bank.example./account', 'https://www.bank.example./', 'https://my.bank.example./x',
    'https://shop.example./basket', 'https://shop.example/basket', 'https://other.example./'
  ].map((url, id) => ({ id, url })));
  assert.deepEqual([...matchedTabIds].sort(), [0, 1, 2, 3, 4]);
});

test('a rule for a site and everything below it covers the site, the hosts below it and nothing else', async () => {
  installStorage([rule('*.bank.example/*', 'Bank'), rule('*.co.uk/*', 'Everything')]);
  const { matchedGroups } = await LearningCache.classifyExplicit([
    { id: 1, url: 'https://bank.example/' },
    { id: 2, url: 'https://www.bank.example/login?id=4' },
    { id: 3, url: 'https://online.bank.example/accounts' },
    { id: 4, url: 'https://eu.online.bank.example/accounts' },
    { id: 5, url: 'https://notbank.example/' },
    { id: 6, url: 'https://bank.example.org/' },
    { id: 7, url: 'https://example/' },
    { id: 8, url: 'https://shop.co.uk/' },
    { id: 9, url: 'ftp://files.bank.example/' }
  ]);
  assert.deepEqual(matchedGroups.map(group => [group.name, group.tabs.map(tab => tab.id)]), [['Bank', [1, 2, 3, 4]]]);
  assert.equal(LearningCache.normaliseRule({ pattern: 'https://*.Bank.example', category: 'Bank' }).rule.pattern, '*.bank.example/*');
});

test('the exact host wins over the site above it, and a nearer site over a farther one', async () => {
  const records = [
    rule('*.corp.example/*', 'Company', { updatedAt: 9 }),
    rule('*.dev.corp.example/*', 'Development'),
    rule('ci.dev.corp.example', 'Builds'),
    rule('wiki.corp.example/teams/*', 'Teams')
  ];
  installStorage(records);
  const { matchedGroups } = await LearningCache.classifyExplicit([
    { id: 1, url: 'https://ci.dev.corp.example/run' },
    { id: 2, url: 'https://git.dev.corp.example/run' },
    { id: 3, url: 'https://mail.corp.example/' },
    { id: 4, url: 'https://wiki.corp.example/teams/one' },
    { id: 5, url: 'https://wiki.corp.example/other' }
  ]);
  assert.deepEqual(matchedGroups.map(group => [group.name, group.tabs.map(tab => tab.id)]),
    [['Builds', [1]], ['Development', [2]], ['Company', [3, 5]], ['Teams', [4]]]);

  const states = LearningCache.describeRules(records);
  assert.ok(states.every(state => state.active && state.shadowedBy === null));
  assert.deepEqual(states.map(state => [...state.overlaps].sort()), [
    ['*.dev.corp.example/*', 'ci.dev.corp.example', 'wiki.corp.example/teams/*'],
    ['*.corp.example/*', 'ci.dev.corp.example'],
    ['*.corp.example/*', '*.dev.corp.example/*'],
    ['*.corp.example/*']
  ]);
});

test('older rules with one group name and two colours give the newest colour, whatever the tab order', async () => {
  const records = [
    rule('tracker.example/*', 'Work', { color: 'red', updatedAt: 2 }),
    rule('wiki.example/*', 'Work', { color: 'blue', updatedAt: 1 }),
    rule('low.example/*', 'Work', { color: 'green', updatedAt: 3, confidence: 0.2 })
  ];
  const open = [{ id: 1, url: 'https://wiki.example/' }, { id: 2, url: 'https://tracker.example/' }];
  for (const order of [open, [...open].reverse()]) {
    installStorage(records);
    const { matchedGroups } = await LearningCache.classifyExplicit(order);
    assert.deepEqual(matchedGroups.map(group => [group.name, group.color, group.tabs.length]), [['Work', 'red', 2]]);
  }
});

test('describing many rules of one host prepares each rule a fixed number of times', () => {
  const records = Array.from({ length: 100 }, (_, i) => rule(`git.example/team/project-${i}/*`, `Project ${i}`));
  const build = LearningCache.buildDomainIndex;
  let builds = 0;
  LearningCache.buildDomainIndex = function (rules) { builds++; return build.call(this, rules); };
  try {
    const states = LearningCache.describeRules([...records, rule('git.example/*', 'Git')]);
    assert.ok(states.every(state => state.active));
    assert.equal(states.at(-1).overlaps.length, 100);
    assert.deepEqual(states[0].overlaps, ['git.example/*']);
  } finally {
    LearningCache.buildDomainIndex = build;
  }
  assert.ok(builds <= 2 * (records.length + 1), `${builds} index builds`);
});

test('wildcards that meet only on a page typical of neither pattern are listed as overlapping', async () => {
  const cases = [
    ['docs.example/*/edit', 'docs.example/team/*', 'https://docs.example/team/a/edit'],
    ['*.corp.example/projects/*', '*.dev.corp.example/*', 'https://git.dev.corp.example/projects/one'],
    ['*.corp.example/*/wiki', 'dev.corp.example/projects/*', 'https://dev.corp.example/projects/one/wiki'],
    ['find.example/*/all', 'find.example/shop/*?q=tea*', 'https://find.example/shop/all?q=teapot'],
    ['shop.example/find?q=*', 'shop.example/*?q=tea', 'https://shop.example/find?q=tea'],
    ['shop.example/*?q=1', 'shop.example/team/*?q=*', 'https://shop.example/team/a?q=1'],
    ['shop.example/*?q=tea*', 'shop.example/find?q=*&tab=new', 'https://shop.example/find?q=teapot&tab=new'],
    ['shop.example/*tea', 'shop.example/find?q=*', 'https://shop.example/find?q=green-tea'],
    ['shop.example/*?q=tea', 'shop.example/find?q=milk*', null],
    ['docs.example/*/edit', 'docs.example/*/view', null],
    ['docs.example/a*', 'docs.example/b*', null],
    ['*.one.corp.example/*', '*.two.corp.example/*', null]
  ];
  for (const [first, second, page] of cases) {
    const label = `${first} and ${second}`;
    const states = LearningCache.describeRules([rule(first, 'First'), rule(second, 'Second')]);
    assert.ok(states.every(state => state.active && state.shadowedBy === null), label);
    assert.deepEqual(states.map(state => state.overlaps), page ? [[second], [first]] : [[], []], label);
    // The page named here is matched by each rule alone.
    for (const pattern of page ? [first, second] : []) {
      assert.ok(LearningCache.matchUrl(page, LearningCache.buildDomainIndex([rule(pattern, 'Alone')])), `${pattern} on ${page}`);
    }
  }
});

test('the nearer site wins over a farther one with a longer pattern', async () => {
  installStorage([rule('*.corp.example/projects/secret/*', 'Far', { updatedAt: 9 }), rule('*.dev.corp.example/*', 'Near')]);
  const { matchedGroups } = await LearningCache.classifyExplicit([{ id: 1, url: 'https://git.dev.corp.example/projects/secret/one' }]);
  assert.deepEqual(matchedGroups.map(group => group.name), ['Near']);
});

test('rules without a wildcard need no search for a shared page', () => {
  const records = Array.from({ length: 60 }, (_, i) => rule(`git.example/project-${i}/*`, `Project ${i}`));
  const RealURL = globalThis.URL;
  let parsed = 0;
  globalThis.URL = class extends RealURL { constructor(...args) { super(...args); parsed++; } };
  try { LearningCache.describeRules(records); } finally { globalThis.URL = RealURL; }
  assert.ok(parsed <= 20 * records.length, `${parsed} addresses read for ${records.length} rules`);
});

test('rules whose names differ only in case make one group, as the rule saved last spells and colours it', async () => {
  installStorage([
    rule('a.example/*', 'work', { color: 'red', updatedAt: 1 }), rule('b.example/*', 'Work', { color: 'cyan', updatedAt: 3 }),
    rule('c.example/*', 'WORK', { color: 'green', updatedAt: 2 }), rule('d.example/*', 'Home', { color: 'pink', updatedAt: 4 })
  ]);
  const open = ['a', 'c', 'd', 'b'].map((host, id) => ({ id, url: `https://${host}.example/page` }));
  const { matchedGroups, matchedTabIds } = await LearningCache.classifyExplicit(open);
  assert.deepEqual(matchedGroups.map(group => [group.name, group.color, group.tabs.map(tab => tab.id)]), [['Work', 'cyan', [0, 1, 3]], ['Home', 'pink', [2]]]);
  assert.equal(matchedTabIds.size, 4);
  assert.equal((await buildLockedGroups(open)).locked.length, 2, 'two slots');
});

test('a classification reads the names of the rules once, however many groups they make, with the colours of before', async () => {
  const COLOURS = ['blue', 'red', 'green', 'no colour'];
  // One rule per host, with names that repeat in other spellings and times that tie.
  const rules = Array.from({ length: 120 }, (_, i) => rule(`site-${i}.example/*`, `${i % 3 ? 'Group' : 'GROUP'} ${i % 40}`, { color: COLOURS[(i * 7) % 4], updatedAt: i % 5 }));
  for (const name of new Set(rules.map(item => item.category))) {
    // The colour of the rule saved last with a known colour, the later one on a tie.
    const colour = rules.filter(item => item.category.toLowerCase() === name.toLowerCase() && item.color !== 'no colour')
      .reduce((newest, item) => (!newest || item.updatedAt >= newest.updatedAt ? item : newest), null)?.color ?? null;
    assert.equal(LearningCache.groupColour(rules, name), colour, name);
  }
  installStorage(rules);
  const { groupLooks } = LearningCache;
  let scans = 0;
  LearningCache.groupLooks = list => { scans++; return groupLooks.call(LearningCache, list); };
  try {
    const { matchedGroups } = await LearningCache.classifyExplicit(rules.map((_, id) => ({ id, url: `https://site-${id}.example/` })));
    assert.equal(matchedGroups.length, 40);
    assert.equal(scans, 1);
    for (const group of matchedGroups) assert.equal(group.color, groupLooks(rules).get(group.name.toLowerCase()).color || 'blue');
  } finally {
    LearningCache.groupLooks = groupLooks;
  }
});

test('two earlier rule groups that are one now: the larger follows the name, the tabs of the other move', () => {
  const { moves, updates } = ownerChanges([['work', 'red', [1, 2]], ['Work', 'red', [3]]], [['Work', 'cyan', [1, 2, 3]]], new Set([1, 2, 3]), new Set([1, 2, 3]));
  assert.deepEqual([...moves], [[3, null]]);
  assert.deepEqual(updates, [{ from: ['work', 'red', [1, 2]], to: ['Work', 'cyan', [1, 2, 3]] }]);

  // The tabs of the first are closed: the group that is left takes the new spelling.
  const left = ownerChanges([['Work', 'red', [3]], ['work', 'red', [1, 2]]], [['Work', 'red', [1, 2]]], new Set([1, 2, 3]), new Set([1, 2]));
  assert.deepEqual([...left.moves], []);
  assert.deepEqual(left.updates, [{ from: ['work', 'red', [1, 2]], to: ['Work', 'red', [1, 2]] }]);
});
