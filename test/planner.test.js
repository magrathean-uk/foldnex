import assert from 'node:assert/strict';
import test from 'node:test';

import { assessGroupingQuality, groupCeiling } from '../src/ai-engine.js';
import {
  categoryFromSite,
  categoryFromTitle,
  enforceGroupCeiling,
  enforcePlan,
  ensureUniqueNames,
  groupTokenHashes,
  mergedName,
  shortOf,
  titleTokens,
  transferNames,
  validateGroupName
} from '../src/planner.js';

// ---------------------------------------------------------------------------
// Fixture helpers
// ---------------------------------------------------------------------------

function assertCoverage(groups, ids) {
  const placed = groups.flatMap(group => group.tabIds);
  assert.equal(placed.length, ids.length, 'every tab is placed once');
  assert.deepEqual([...placed].sort((a, b) => a - b), [...ids].sort((a, b) => a - b));
}

// ---------------------------------------------------------------------------
// Ceiling
// ---------------------------------------------------------------------------

test('planner: groupCeiling follows the preferred-count table', () => {
  const table = [
    [0, 0], [1, 0], [2, 1], [3, 1], [4, 2], [5, 2], [6, 3], [8, 4], [12, 4], [13, 5],
    [18, 6], [24, 6], [25, 7], [31, 7], [32, 8], [40, 8], [41, 9], [49, 9], [50, 10], [300, 10]
  ];
  for (const [n, expected] of table) assert.equal(groupCeiling(n), expected, `groupCeiling(${n})`);

  let previous = 0;
  for (let n = 2; n <= 1000; n++) {
    const value = groupCeiling(n);
    assert.ok(value >= previous, `monotone at ${n}`);
    assert.ok(value <= 10, `at most 10 at ${n}`);
    assert.ok(value <= Math.floor(n / 2), `at most n/2 at ${n}`);
    previous = value;
  }
});

// ---------------------------------------------------------------------------
// Naming
// ---------------------------------------------------------------------------

test('planner, naming: merged names, regional fallback, uniqueness and validation', () => {
  assert.equal(mergedName({ name: 'Docs & Planning', size: 7 }, { name: 'Accounts & Admin', size: 5 }), 'Docs & Admin');
  assert.equal(mergedName({ name: 'Coding', size: 8 }, { name: 'AI Tools', size: 2 }), 'Code & AI');
  assert.equal(mergedName({ name: 'AI Tools', tabIds: [1, 2] }, { name: 'Coding', tabIds: [3, 4, 5, 6, 7] }), 'Code & AI');
  assert.equal(mergedName({ name: 'Code & AI', size: 10 }, { name: 'Cloud & Servers', size: 1 }), 'Code & AI & Cloud');
  assert.equal(mergedName({ name: 'Travel', size: 3 }, { name: 'Travel', size: 3 }), 'Travel');
  assert.equal(shortOf('Watch & Listen'), 'Media');
  assert.equal(shortOf('Japan & Food'), 'Japan');
  assert.equal(shortOf('Japan Trip'), 'Japan Trip');

  const tabsById = new Map([
    [1, { id: 1, url: 'https://www.booking.com/a' }],
    [2, { id: 2, url: 'https://www.booking.com/b' }],
    [3, { id: 3, url: 'https://www.airbnb.com/c' }],
    [4, { id: 4, url: 'https://www.airbnb.com/d' }],
    [5, { id: 5, url: 'https://www.airbnb.com/e' }],
    [9, { id: 9, url: 'https://x.com/a' }],
    [10, { id: 10, url: 'https://example.org/' }]
  ]);
  const unique = ensureUniqueNames([
    { name: 'Socials', kind: 'social', locked: true, tabIds: [9] },
    { name: 'Travel', key: 'cat:travel', tabIds: [3, 4, 5] },
    { name: 'travel', key: 'task:1', tabIds: [1, 2] },
    { name: 'socials', key: 'task:2', tabIds: [10] }
  ], [], { tabsById });
  assert.deepEqual(unique.map(group => [group.name, group.tabIds]), [
    ['Socials', [9, 10]],
    ['Travel', [3, 4, 5]],
    ['travel · Booking', [1, 2]]
  ]);
  const numbered = ensureUniqueNames([
    { name: 'Travel', key: 'a', tabIds: [1, 2, 3] },
    { name: 'Travel', key: 'b', tabIds: [4] }
  ]);
  assert.deepEqual(numbered.map(group => group.name), ['Travel', 'Travel 2']);

  const polishGroup = { tabIds: [1, 2] };
  const polishTabs = new Map([
    [1, { id: 1, url: 'https://www.gov.pl/web/gov' }],
    [2, { id: 2, url: 'https://www.gov.it/' }]
  ]);
  assert.equal(validateGroupName('Other'), null);
  assert.equal(validateGroupName('Misc'), null);
  assert.equal(validateGroupName('example.com'), null);
  assert.equal(validateGroupName('A very long folder name that keeps going on and on'), null);
  assert.equal(validateGroupName('Review Later'), null);
  assert.equal(validateGroupName('One Two Three Four Five'), null);
  assert.equal(validateGroupName('Southern Europe', polishGroup, polishTabs), null);
  assert.equal(validateGroupName('Travel', null, null, ['Coding', 'travel']), null);
  assert.equal(validateGroupName('Japan Trip'), 'Japan Trip');
  assert.equal(validateGroupName('Küche'), 'Küche');
  assert.equal(validateGroupName('  Japan   Trip ✈️ '), 'Japan Trip');
  assert.equal(validateGroupName('Ｋüche'), 'Küche', 'NFKC folds full-width letters');
});

test('planner, validateGroupName: a country name falls only when most tabs belong to one other country', () => {
  const nameWith = (name, ...hosts) => {
    const tabs = new Map(hosts.map((host, id) => [id, { id, url: `https://${host}/page` }]));
    return validateGroupName(name, { tabIds: [...tabs.keys()] }, tabs);
  };
  assert.equal(nameWith('Spain Trip', 'www.renfe.es', 'www.museodelprado.es', 'www.gov.uk'), 'Spain Trip');
  assert.equal(nameWith('Spain Trip', 'www.renfe.es', 'www.gov.uk', 'www.nhs.uk', 'www.bbc.co.uk'), 'Spain Trip', 'one Spanish page is enough');
  assert.equal(nameWith('Spain Trip', 'www.booking.com', 'www.airbnb.com', 'www.gov.uk'), 'Spain Trip');
  assert.equal(nameWith('Spain Trip', 'www.gov.uk', 'www.nhs.uk', 'www.booking.com', 'www.airbnb.com'), 'Spain Trip', 'half is not most');
  assert.equal(nameWith('Spain Trip', 'www.sncf.fr', 'www.louvre.fr', 'www.booking.com'), null);
  assert.equal(nameWith('Ireland Trip', 'www.gov.uk', 'www.nhs.uk'), null);
  assert.equal(nameWith('Northern Ireland', 'www.gov.uk', 'www.nidirect.gov.uk'), 'Northern Ireland');
  // A region name still allows no member from outside it.
  assert.equal(nameWith('Southern Europe', 'www.governo.it', 'www.ulisboa.pt', 'www.gov.pl'), null);
});

test('quality checks judge automatic names, never a name the person chose', () => {
  const tabs = Array.from({ length: 9 }, (_, id) => ({ id, url: `https://www.site-${id}.pl/` }));
  const chosen = [
    { name: 'Work', kind: 'rule', locked: true, tabIds: [0, 1, 2] },
    { name: 'Research', nameSource: 'memory-user', tabIds: [3, 4, 5] },
    { name: 'Southern Europe', nameSource: 'user', tabIds: [6, 7, 8] }
  ];
  assert.deepEqual(assessGroupingQuality(chosen, tabs).codes, []);
  const automatic = chosen.map(({ name, tabIds }) => ({ name, tabIds, nameSource: 'model' }));
  assert.deepEqual(assessGroupingQuality(automatic, tabs).codes.sort(), ['generic', 'regional']);
  const eleven = Array.from({ length: 11 }, (_, id) => ({ name: `Rule ${id}`, locked: true, tabIds: [id] }));
  assert.deepEqual(assessGroupingQuality(eleven, 40).codes, ['too_many'], 'the group count covers every group');
});

test('planner, validateGroupName: vague and decorative model names keep the category name', () => {
  for (const vague of ['Technology', 'Tech', 'Online Stores', 'Online Services', 'Web Tools', 'Sites & Links', 'Culinary Delights', 'Travel Adventures']) {
    assert.equal(validateGroupName(vague), null, vague);
  }
  for (const plain of ['Productivity Tools', 'AI Tools', 'World News', 'Sports Highlights', 'Space Exploration', 'Food & Recipes']) {
    assert.equal(validateGroupName(plain), plain, plain);
  }
});

test('planner, validateGroupName: punctuation that names need is kept, the rest is removed', () => {
  for (const name of ['C++ Project', 'C# Notes', 'Python 3.13', 'React/Vue', '.NET Migration', 'Node.js', '2026/27 Budget',
    'Booking.com Stays', 'Mum’s Birthday', 're:Invent']) {
    assert.equal(validateGroupName(name), name, name);
  }
  for (const address of ['example.com', '(example.com)', '<example.com>', 'www.example.co.uk', 'example.de', 'example.com/trips', 'https://example']) {
    assert.equal(validateGroupName(address), null, address);
  }
  for (const refused of ['Other!', '(Misc)', 'Review Later.', 'Online Stores!']) {
    assert.equal(validateGroupName(refused), null, refused);
  }
  assert.equal(validateGroupName('Shopping:'), 'Shopping');
  // Control, direction and zero-width characters and markup never reach the tab strip.
  assert.equal(validateGroupName('Bad\u0000\u0007\u001bName'), 'BadName');
  assert.equal(validateGroupName('Trip\u202e \u2066Plans\u2069\u200b'), 'Trip Plans');
  for (const hidden of ['\u0000', '\u001b', '\u0085', '\u00ad', '\u200b', '\u200f', '\u202e', '\u2066', '\u2069', '\ufeff']) {
    const label = `U+${hidden.codePointAt(0).toString(16)}`;
    assert.equal(validateGroupName(`${hidden}Trip${hidden} Plans${hidden}`), 'Trip Plans', label);
    const [group] = enforcePlan({ folders: [{ name: `Trip${hidden} Plans`, ids: [0, 1] }] },
      [1, 2].map(id => ({ id, title: `Tab ${id}`, url: `https://site-${id}.example/` }))).groups;
    assert.equal(group.nameSource, 'model', label);
    assert.doesNotMatch(group.name, /[\p{Cc}\p{Cf}]/u, label);
  }
  assert.equal(validateGroupName('<b>Trip</b>'), 'bTrip/b');
});

test('planner, validateGroupName: a source-file ending that is no country is not an address', () => {
  for (const name of ['Deno.ts', 'Main.go', 'App.kt', 'Program.cs', 'Tasks.rb']) {
    assert.equal(validateGroupName(name), name, name);
  }
  // Real endings still make an address, also when such a word appears elsewhere in it.
  for (const address of ['example.rs', 'ts.example.de', 'example.ts.com', 'example.de/main.ts']) {
    assert.equal(validateGroupName(address), null, address);
  }

  const tabs = [1, 2].map(id => ({ id, title: `Zephyrbook ${id}`, url: `https://site-${id}.example/` }));
  const [group] = enforcePlan({ folders: [{ name: 'Deno.ts', ids: [0, 1] }] }, tabs).groups;
  assert.equal(group.name, 'Deno.ts');
  assert.equal(group.nameSource, 'model');
});

test('planner, enforcePlan: one tab in a folder neither names it nor overrules the model', () => {
  const laptops = Array.from({ length: 6 }, (_, index) => ({
    id: index + 1, title: `Zephyrbook laptop ${index}`, url: `https://shop-${index}.example/item`
  }));
  const video = { id: 7, title: 'Zephyrbook hands-on', url: 'https://www.youtube.com/watch?v=abc' };
  const folder = (name, tabs) => enforcePlan({ folders: [{ name, ids: tabs.map((_, index) => index) }] }, tabs).groups[0];

  const shopping = folder('Shopping', [...laptops, video]);
  assert.equal(shopping.name, 'Shopping');
  assert.equal(shopping.nameSource, 'model');
  assert.equal(shopping.dominant, null);
  assert.equal(folder('Misc', [...laptops, video]).name, 'Zephyrbook', 'a shared title word, not the category of one tab');
  assert.equal(folder('Shopping', [laptops[0], video]).name, 'Shopping', 'one of two tabs does not overrule the model');
  assert.equal(folder('Misc', [laptops[0], video]).name, 'Watch & Listen', 'half of the tabs may still name the folder');
});

test('planner, transferNames: a user name outranks the generic-name rules', () => {
  const group = {
    name: 'Docs & Planning', key: 'cat:office', keys: ['cat:office'], kind: 'category', color: 'blue',
    tabIds: [1, 2, 3, 4, 5, 6], nameSource: 'deterministic'
  };
  const other = { name: 'Travel', key: 'cat:travel', keys: ['cat:travel'], kind: 'category', tabIds: [7, 8] };
  const tabsById = new Map([1, 2, 3, 4, 5, 6].map(id => [id, { id, url: `https://docs${id}.example.fr/`, title: 'Plan' }]));
  const fingerprintById = new Map([1, 2, 3, 4, 5, 6].map(id => [id, `f${id}`]));
  const user = n => ({ names: [{ k: [], w: [], f: ['f1', 'f2', 'f3', 'f4', 'f5'], n, c: 'red', s: 'user', t: 10 }] });
  const nameFor = n => transferNames([group, other], user(n), { tabsById, fingerprintById })[0];

  for (const [raw, expected] of [
    ['Work', 'Work'],
    ['Research', 'Research'],
    ['My Big Client Project Folder', 'My Big Client Project Folder'],
    ['Q3 🚀 Launch', 'Q3 🚀 Launch'],
    ['Japan Trip', 'Japan Trip'],
    ['Client Phoenix – Q3 planning docs', 'Client Phoenix – Q3 planning']
  ]) {
    const named = nameFor(raw);
    assert.equal(named.name, expected, raw);
    assert.equal(named.nameSource, 'memory-user', raw);
    assert.equal(named.color, 'red', raw);
  }
  for (const raw of ['   ', 'Review Later', 'travel']) {
    const kept = nameFor(raw);
    assert.equal(kept.name, 'Docs & Planning', `${raw} is not applied`);
    assert.equal(kept.nameSource, 'deterministic');
  }

  // Model names still go through validateGroupName.
  const model = { names: [{ k: ['cat:office'], w: [], n: 'Work', s: 'cloud', t: 10 }] };
  assert.equal(transferNames([group], model, { tabsById, tokensById: new Map() })[0].name, 'Docs & Planning');
});

test('planner, transferNames: user renames stick, drifted model names do not', () => {
  const group = {
    name: 'Travel', key: 'cat:travel', keys: ['cat:travel'], kind: 'category', color: 'blue',
    tabIds: [1, 2, 3, 4, 5, 6], nameSource: 'deterministic'
  };
  const fingerprintById = new Map([1, 2, 3, 4, 5, 6].map(id => [id, `f${id}`]));
  const userMemory = {
    names: [{ k: ['cat:travel'], w: [], f: ['f1', 'f2', 'f3', 'f4', 'f-closed'], n: 'Japan Trip', c: 'red', s: 'user', t: 10 }]
  };
  const [renamed] = transferNames([group], userMemory, { fingerprintById });
  assert.equal(renamed.name, 'Japan Trip');
  assert.equal(renamed.nameSource, 'memory-user');
  assert.equal(renamed.color, 'red');
  assert.equal(group.name, 'Travel', 'input is not mutated');

  const japanTabs = new Map([
    [11, { id: 11, url: 'https://a.example/', title: 'Kyoto temples in autumn' }],
    [12, { id: 12, url: 'https://b.example/', title: 'Kyoto ryokan booking' }],
    [13, { id: 13, url: 'https://c.example/', title: 'Japanese rail pass Kyoto' }]
  ]);
  const japanTokens = new Map([...japanTabs].map(([id, tab]) => [id, titleTokens(tab)]));
  const modelRecord = {
    k: ['cat:travel'], w: groupTokenHashes({ tabIds: [11, 12, 13] }, japanTokens), n: 'Japan Trip', s: 'cloud', t: 20
  };
  assert.ok(modelRecord.w.length > 0 && modelRecord.w.every(hash => /^[0-9a-f]{8}$/.test(hash)));

  const parisTabs = new Map([
    [21, { id: 21, url: 'https://d.example/', title: 'Paris museum pass' }],
    [22, { id: 22, url: 'https://e.example/', title: 'Louvre opening hours Paris' }],
    [23, { id: 23, url: 'https://f.example/', title: 'Montmartre walking tour' }]
  ]);
  const parisGroup = { ...group, tabIds: [21, 22, 23] };
  const [paris] = transferNames([parisGroup], { names: [modelRecord] }, { tabsById: parisTabs });
  assert.equal(paris.name, 'Travel');
  assert.equal(paris.nameSource, 'deterministic');

  const japanGroup = { ...group, tabIds: [11, 12, 13] };
  const [japan] = transferNames([japanGroup], { names: [modelRecord] }, { tabsById: japanTabs, tokensById: japanTokens });
  assert.equal(japan.name, 'Japan Trip');
  assert.equal(japan.nameSource, 'memory-model');

  const [lockedGroup] = transferNames([{ ...group, kind: 'social', locked: true, name: 'Socials' }], userMemory, { fingerprintById });
  assert.equal(lockedGroup.name, 'Socials', 'locked names never change');
});

// ---------------------------------------------------------------------------
// The safety net
// ---------------------------------------------------------------------------

test('planner, final safety: a dominant category cannot bridge unrelated members or overwrite a user name', () => {
  const groups = [
    { name: 'Design & Business', key: 'cat:design', keys: ['cat:design', 'cat:biz'], dominant: 'design', tabIds: [1, 2] },
    { name: 'Coding', key: 'cat:dev', keys: ['cat:dev'], dominant: 'dev', tabIds: [3, 4] },
    { name: 'My workspace', key: 'user', dominant: 'dev', tabIds: [5], nameSource: 'memory-user' }
  ];
  const result = enforceGroupCeiling(groups, { ceiling: 1 });
  assert.equal(result.length, 3);
  assert.deepEqual(result.find(group => group.nameSource === 'memory-user').tabIds, [5]);
  assert.equal(result.find(group => group.nameSource === 'memory-user').name, 'My workspace');
  const overflow = enforceGroupCeiling(Array.from({ length: 12 }, (_, i) => ({
    name: `Site ${i}`, key: `site:${i}`, tabIds: [i + 1]
  })), { ceiling: 4 });
  assert.equal(overflow.length, 10);
  assert.equal(overflow.find(group => group.kind === 'review').tabIds.length, 3);
  assertCoverage(overflow, Array.from({ length: 12 }, (_, i) => i + 1));
});

test('planner, names: model and remembered fixed-category names cannot hide mixed subjects', () => {
  const mixed = { name: 'Code & AI', kind: 'folder', keys: ['cat:dev', 'cat:ai'], dominant: 'dev', tabIds: [1, 2] };
  assert.equal(validateGroupName('Coding', mixed), null);
  assert.equal(validateGroupName('AI Tools', mixed), null);
  assert.equal(validateGroupName('Project Atlas', mixed), 'Project Atlas');
  assert.equal(validateGroupName('Coding', { ...mixed, kind: 'task' }), 'Coding', 'shared-task evidence permits its task name');
  const [remembered] = transferNames([mixed], { names: [{ n: 'Coding', k: mixed.keys, w: [], s: 'cloud' }] });
  assert.equal(remembered.name, 'Code & AI');
});

test('planner, enforceGroupCeiling: 25 groups over 120 tabs become at most 10', () => {
  let nextId = 1;
  const make = (name, count, extra = {}) => ({ name, color: 'blue', tabIds: Array.from({ length: count }, () => nextId++), ...extra });
  const categories = [
    ['dev', 'Coding', 10], ['ai', 'AI Tools', 1], ['design', 'Design', 4], ['office', 'Docs & Planning', 5],
    ['biz', 'Business', 4], ['jobs', 'Jobs', 3], ['learn', 'Learning', 6], ['news', 'News', 7],
    ['video', 'Watch & Listen', 6], ['shop', 'Shopping', 6], ['travel', 'Travel', 8], ['food', 'Food & Recipes', 7],
    ['home', 'Home', 4], ['health', 'Health', 3], ['cars', 'Cars', 3], ['admin', 'Accounts & Admin', 5]
  ];
  const groups = [
    make('Socials', 5, { kind: 'social', locked: true }),
    make('Home Lab', 3),
    ...categories.map(([key, name, count]) => make(name, count, { dominant: key, key: `cat:${key}` })),
    ...[['Japan Trip', 5], ['Project Atlas', 5], ['Garden Plans', 4], ['Wedding', 4], ['Tax Year', 4], ['Moving House', 4], ['Book Club', 4]]
      .map(([name, count]) => make(name, count))
  ];
  assert.equal(groups.length, 25);
  const allIds = groups.flatMap(group => group.tabIds);
  assert.equal(allIds.length, 120);

  const run = () => enforceGroupCeiling(groups, { ceiling: 10, protectedNames: ['Home Lab'] });
  const result = run();
  assert.deepEqual(run(), result, 'identical across runs');
  assert.ok(result.length <= 10);
  assertCoverage(result, allIds);
  assert.deepEqual(result.find(group => group.name === 'Socials').tabIds, groups[0].tabIds);
  assert.deepEqual(result.find(group => group.name === 'Home Lab').tabIds, groups[1].tabIds);
  const aiTab = groups.find(group => group.name === 'AI Tools').tabIds[0];
  const devTab = groups.find(group => group.name === 'Coding').tabIds[0];
  assert.ok(result.find(group => group.tabIds.includes(aiTab)).tabIds.includes(devTab), 'the smallest group joins its affinity partner');
  assert.ok(result.every(group => group.name && group.name.length <= 30 && group.name !== 'Other'));

  // No-op when the plan already fits.
  const fitting = groups.slice(0, 5);
  assert.deepEqual(enforceGroupCeiling(fitting, { ceiling: 10 }), fitting);

  // dominantOf supplies categories for groups that carry none.
  const custom = enforceGroupCeiling([
    { name: 'A', tabIds: [1, 2, 3] },
    { name: 'B', tabIds: [4] },
    { name: 'C', tabIds: [5, 6] }
  ], { ceiling: 2, dominantOf: group => ({ A: 'dev', B: 'ai', C: 'food' })[group.name] });
  assert.deepEqual(custom.map(group => [group.name, group.tabIds]), [['Code & AI', [1, 2, 3, 4]], ['C', [5, 6]]]);
});

// ---------------------------------------------------------------------------
// Category and tokens
// ---------------------------------------------------------------------------

test('planner, category from site and title, and title tokens', () => {
  const expected = [
    ['https://en.wikipedia.org/wiki/Photosynthesis', 'learn'],
    ['https://github.com/org/repo', 'dev'],
    ['https://mail.google.com/mail/u/0/', 'mail'],
    ['https://www.booking.com/', 'travel'],
    ['https://www.bbc.co.uk/news', 'news'],
    ['https://medium.com/@someone/post', 'read'],
    ['https://www.google.com/search?q=x', null],
    ['https://www.google.com/maps/place/x', 'travel'],
    ['https://www.gov.pl/', 'admin'],
    ['https://www.tesla.com/', 'cars'],
    ['https://unknown-site.example/', null],
    ['not a url', null]
  ];
  for (const [url, key] of expected) assert.equal(categoryFromSite(url), key, url);

  assert.equal(categoryFromTitle('Beste Rezept für Kuchen'), 'food');
  assert.equal(categoryFromTitle('Cheap flights to Rome'), 'travel');
  assert.equal(categoryFromTitle('簡単レシピ'), 'food', 'CJK words are segmented without spaces');
  assert.equal(categoryFromTitle('Quarterly planning notes'), 'office');
  assert.equal(categoryFromTitle(''), null);

  const tokens = tab => [...titleTokens(tab)].sort();
  assert.deepEqual(tokens({ url: 'https://en.wikipedia.org/wiki/P', title: 'Photosynthesis in plants - Wikipedia' }), ['photosynthesi', 'plant']);
  assert.deepEqual(tokens({ url: 'https://de.wikipedia.org/wiki/Q', title: 'Quantenmechanik und Relativität – Wikipedia' }), ['quantenmechanik', 'relativität']);
  assert.deepEqual(tokens({ url: 'https://blog.example/', title: 'The best guide to Japanese temples for 2026' }), ['japan', 'temple']);
  assert.deepEqual(tokens({ url: 'https://github.com/rust-lang/rust', title: 'GitHub Actions for Rust' }), ['action', 'rust']);
  assert.deepEqual(tokens({ url: 'https://cookpad.com/jp', title: '寿司の作り方' }), ['作り方', '寿司']);
  assert.deepEqual(tokens({ url: 'https://ko.wikipedia.org/', title: '한글 - 위키백과' }), ['위키백과', '한글']);
});

test('planner, tokens: a site below a registry or hosting ending leaves its own name out', () => {
  const hasName = host => titleTokens({ url: `https://${host}/item`, title: 'Zephyrbook laptop 1' }).has('zephyrbook');
  for (const host of ['zephyrbook.com.ar', 'www.zephyrbook.co.il', 'zephyrbook.github.io', 'zephyrbook.pages.dev']) {
    assert.equal(hasName(host), false, host);
  }
  for (const host of ['shop-1.com.ar', 'shop-1.github.io']) assert.equal(hasName(host), true, host);
});

test('planner, tokens: numbers and version strings are never title tokens', () => {
  const tokens = title => [...titleTokens({ url: 'https://blog.example/', title })].sort();
  assert.deepEqual(tokens('iOS 18.1 hands-on'), ['hand', 'ios']);
  assert.deepEqual(tokens('Python 3.13 changelog'), ['changelog', 'python']);
  assert.deepEqual(tokens('Laptop £1,299 or 19.99 monthly'), ['laptop', 'monthly']);
  assert.deepEqual(tokens('Release v2.0.1 and v10 changelog'), ['changelog', 'release']);
  assert.deepEqual(tokens('ES2015 x86 mp3 player'), ['es2015', 'mp3', 'player', 'x86']);

});

test('planner, transferNames set match: a rename tied between two cached groups names neither', () => {
  const groups = [
    { name: 'Alpha', key: 'a', tabIds: [1, 2], nameSource: 'model' },
    { name: 'Beta', key: 'b', tabIds: [3, 4], nameSource: 'model' }
  ];
  const fingerprintById = new Map([1, 2, 3, 4].map(id => [id, `f${id}`]));
  const memory = { names: [{ k: [], w: [], f: ['f1', 'f2', 'f3', 'f4'], n: 'Both Halves', c: 'red', s: 'user', t: 1 }] };
  const out = transferNames(groups, memory, { fingerprintById, userMatch: 'set' });
  assert.deepEqual(out.map(group => group.name), ['Alpha', 'Beta']);
});

test('planner, transferNames set match: a record that loses its best group does not fall through to a weaker one', () => {
  const groups = [
    { name: 'Coding', key: 'c', tabIds: [1, 2, 3, 4], nameSource: 'model' },
    { name: 'Travel', key: 't', tabIds: [5, 6, 7], nameSource: 'model' }
  ];
  const fingerprintById = new Map([1, 2, 3, 4, 5, 6, 7].map(id => [id, `f${id}`]));
  const memory = { names: [
    // Exact coding cohort: takes Coding.
    { k: [], w: [], f: ['f1', 'f2', 'f3', 'f4'], n: 'Side Project', c: 'blue', s: 'user', t: 2 },
    // Best on Coding too (3 of 4); it also covers Travel by 2 of 3, which must not be used.
    { k: [], w: [], f: ['f1', 'f2', 'f3', 'f5', 'f6'], n: 'Tokyo Itinerary', c: 'pink', s: 'user', t: 1 }
  ] };
  const out = transferNames(groups, memory, { fingerprintById, userMatch: 'set' });
  assert.deepEqual(out.map(group => group.name), ['Side Project', 'Travel']);
});

test('planner, transferNames: the name of a small group does not move to a much larger one that took its tabs in', () => {
  const ids = count => Array.from({ length: count }, (_, index) => index + 1);
  const fingerprintById = new Map(ids(20).map(id => [id, `f${id}`]));
  const nameOf = (named, planned, userMatch) => {
    const groups = [{ name: 'Shopping', key: 's', tabIds: ids(planned), nameSource: 'deterministic' }];
    const memory = { names: [{ k: [], w: [], f: ids(named).map(id => `f${id}`), n: 'Taxes', c: 'red', s: 'user', t: 1 }] };
    return transferNames(groups, memory, { fingerprintById, userMatch })[0].name;
  };
  for (const userMatch of ['order', 'set']) {
    assert.equal(nameOf(1, 15, userMatch), 'Shopping', `one tab of 15 (${userMatch})`);
    assert.equal(nameOf(2, 15, userMatch), 'Shopping', `two tabs of 15 (${userMatch})`);
    assert.equal(nameOf(2, 2, userMatch), 'Taxes', `the same tabs (${userMatch})`);
    assert.equal(nameOf(6, 12, userMatch), 'Taxes', `a group that doubled (${userMatch})`);
    assert.equal(nameOf(5, 15, userMatch), 'Taxes', `a group three times its size (${userMatch})`);
    assert.equal(nameOf(5, 16, userMatch), 'Shopping', `more than three times (${userMatch})`);
  }
});

test('planner, transferNames set match: exactly half of the smaller side is not enough', () => {
  const groups = [{ name: 'Coding', key: 'c', tabIds: [1, 2, 3, 4, 5, 6], nameSource: 'model' }];
  const fingerprintById = new Map([1, 2, 3, 4, 5, 6].map(id => [id, `f${id}`]));
  const memory = { names: [{ k: [], w: [], f: ['f1', 'f2', 'f3', 'f9', 'f10', 'f11', 'f12', 'f13'], n: 'Tokyo Itinerary', c: 'pink', s: 'user', t: 1 }] };
  const out = transferNames(groups, memory, { fingerprintById, userMatch: 'set' });
  assert.deepEqual(out.map(group => group.name), ['Coding']);
});
