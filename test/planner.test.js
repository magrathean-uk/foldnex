import assert from 'node:assert/strict';
import test from 'node:test';

import { assessGroupingQuality, groupCeiling, MAX_GROUPS } from '../src/group-policy.js';
import { planLocally } from '../src/local-engine.js';
import {
  categoryFromSite,
  categoryFromTitle,
  enforcePlan,
  ensureUniqueNames,
  keepLargest,
  mergedName,
  titleTokens,
  transferNames,
  validateGroupName
} from '../src/planner.js';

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
  ], { tabsById });
  assert.deepEqual(unique.map(group => [group.name, group.tabIds]), [
    ['Socials', [9]],
    ['Travel', [3, 4, 5]],
    ['travel · Booking', [1, 2]],
    ['socials · Example', [10]]
  ], 'no tab joins a locked group because of a name');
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
  const fingerprintById = new Map([1, 2, 3, 4, 5, 6].map(id => [id, `f${id}`]));
  const user = n => ({ names: [{ k: [], w: [], f: ['f1', 'f2', 'f3', 'f4', 'f5'], n, c: 'red', s: 'user', t: 10 }] });
  const nameFor = n => transferNames([group, other], user(n), { fingerprintById })[0];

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
});

test('planner, transferNames: user renames stick, and no other record names a group', () => {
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

  const model = { names: [{ ...userMemory.names[0], s: 'cloud' }] };
  assert.equal(transferNames([group], model, { fingerprintById })[0].name, 'Travel', 'a name a model chose in an earlier version');

  const [lockedGroup] = transferNames([{ ...group, kind: 'social', locked: true, name: 'Socials' }], userMemory, { fingerprintById });
  assert.equal(lockedGroup.name, 'Socials', 'locked names never change');
});

// ---------------------------------------------------------------------------
// The finished plan
// ---------------------------------------------------------------------------

test('planner, keepLargest: Review Later takes a place when a tab is left over, and equal groups go by the tie rule, then by order', () => {
  const groups = [['a', 2], ['b', 3], ['c', 2], ['d', 2]].map(([name, size]) => ({ name, tabIds: Array.from({ length: size }, (_, index) => `${name}${index}`) }));
  const kept = (...args) => keepLargest(groups, ...args).map(group => group.name).join('');
  assert.equal(kept(4, 9), 'abcd', 'every tab has a group and every group fits');
  assert.equal(kept(4, 10), 'abc', 'a loose tab needs Review Later');
  assert.equal(kept(3, 9), 'ab', 'so do the tabs of a group that does not fit');
  assert.equal(kept(3, 9, (x, y) => (x.name < y.name ? 1 : -1)), 'bd');
  assert.equal(kept(1, 9), '');
});

test('planner: a model plan and a local plan end in the same groups around a rule, a saved name and loose tabs', () => {
  const titles = ['Lisbon apartment viewing', 'Lisbon apartment rental', 'Revenue forecast sheet', 'Revenue forecast figures', 'Telescope eyepiece'];
  const tabs = titles.map((title, index) => ({ id: index + 1, title, url: `https://site-${index + 1}.example/` }));
  const options = {
    locked: [{ name: 'Client', color: 'red', kind: 'rule', tabIds: [9] }],
    memory: { names: [{ f: ['f1', 'f2'], n: 'Moving', c: 'pink', s: 'user', t: 1 }] },
    fingerprintById: new Map(tabs.map(tab => [tab.id, `f${tab.id}`]))
  };
  const shape = plan => plan.groups.map(group => [group.name, group.color, group.kind, Boolean(group.locked), group.tabIds]);
  const local = shape(planLocally(tabs, options));
  assert.deepEqual(local, [
    ['Client', 'red', 'rule', true, [9]],
    ['Moving', 'pink', 'folder', false, [1, 2]],
    ['Revenue Forecast', 'green', 'folder', false, [3, 4]],
    ['Review Later', 'grey', 'review', false, [5]]
  ]);
  const answer = { folders: [{ name: 'Lisbon', ids: [0, 1] }, { name: 'Revenue Forecast', ids: [2, 3] }] };
  assert.deepEqual(shape(enforcePlan(answer, tabs, options)), local);
});

test('planner: a model plan and a local plan keep the same groups at the limit', () => {
  const subjects = ['Rowan', 'Maple', 'Larch', 'Juniper', 'Hazel', 'Gorse', 'Elder', 'Damson', 'Cedar', 'Birch', 'Alder', 'Willow'];
  // Three subjects of two tabs among nine of three, so size alone decides.
  const tabs = subjects.flatMap((subject, index) => ['mark', 'field', 'brook'].slice(0, index % 4 === 1 ? 2 : 3)
    .map(second => ({ title: `${subject} ${subject}${second}`, subject })))
    .map((tab, index) => ({ ...tab, id: index + 1, url: `https://site-${index + 1}.example/` }));
  const idsOf = plan => plan.groups.filter(group => group.kind === 'folder').map(group => group.tabIds);
  const large = subjects.filter((_, index) => index % 4 !== 1).map(subject => tabs.filter(tab => tab.subject === subject).map(tab => tab.id));
  const answer = { folders: subjects.map(subject => ({ name: subject, ids: tabs.flatMap((tab, index) => (tab.subject === subject ? [index] : [])) })) };
  for (const plan of [planLocally(tabs), enforcePlan(answer, tabs)]) {
    assert.deepEqual(idsOf(plan), large);
    assert.equal(plan.groups.length, MAX_GROUPS);
    assert.equal(plan.dropped, 3);
  }
});

test('planner, names: a model\'s fixed-category name cannot hide mixed subjects', () => {
  const mixed = { name: 'Code & AI', kind: 'folder', keys: ['cat:dev', 'cat:ai'], dominant: 'dev', tabIds: [1, 2] };
  assert.equal(validateGroupName('Coding', mixed), null);
  assert.equal(validateGroupName('AI Tools', mixed), null);
  assert.equal(validateGroupName('Project Atlas', mixed), 'Project Atlas');
  assert.equal(validateGroupName('Coding', { ...mixed, kind: 'task' }), 'Coding', 'shared-task evidence permits its task name');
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

test('a tie uses the pending sites and vocabulary order but only a majority overrules a model', () => {
  const tabs = [
    { id: 1, title: 'Flights', pendingUrl: 'https://booking.com/one' },
    { id: 2, title: 'Recipes', pendingUrl: 'https://github.com/example/repo' },
    { id: 3, title: 'Cedar' },
    { id: 4, title: 'Linen' }
  ];
  const vectors = new Map([[1, Float32Array.of(1)], [2, Float32Array.of(1)]]);
  const [offline] = planLocally(tabs, { vectors }).groups;
  const [repaired] = enforcePlan({ folders: [{ name: 'Misc', ids: [0, 1] }] }, tabs).groups;
  assert.equal(offline.name, 'Coding');
  assert.equal(offline.dominant, 'dev');
  assert.equal(repaired.name, 'Coding');
  assert.equal(repaired.dominant, null);
});
