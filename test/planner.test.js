import assert from 'node:assert/strict';
import test from 'node:test';

import { sanitizeTitle } from '../src/cache-engine.js';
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

test('planner, validateGroupName: a proposed name is kept, cleaned or refused', () => {
  const planned = (name, title) => enforcePlan({ folders: [{ name, ids: [0, 1] }] },
    [1, 2].map(id => ({ id, title: `${title} ${id}`, url: `https://site-${id}.example/` }))).groups[0];
  const kept = (what, name) => ({ what: `${what}: ${name}`, input: name, expected: name });
  const refused = (what, name) => ({ what: `${what}: ${name}`, input: name, expected: null });
  const mixed = { name: 'Code & AI', kind: 'folder', keys: ['cat:dev', 'cat:ai'], dominant: 'dev', tabIds: [1, 2] };

  const rows = [
    ...['Technology', 'Tech', 'Online Stores', 'Online Services', 'Web Tools', 'Sites & Links', 'Culinary Delights', 'Travel Adventures']
      .map(name => refused('a vague or decorative name', name)),
    ...['Productivity Tools', 'AI Tools', 'World News', 'Sports Highlights', 'Space Exploration', 'Food & Recipes']
      .map(name => kept('a plain name', name)),

    ...['C++ Project', 'C# Notes', 'Python 3.13', 'React/Vue', '.NET Migration', 'Node.js', '2026/27 Budget',
      'Booking.com Stays', 'Mum’s Birthday', 're:Invent'].map(name => kept('punctuation that a name needs', name)),
    ...['example.com', '(example.com)', '<example.com>', 'www.example.co.uk', 'example.de', 'example.com/trips', 'https://example']
      .map(name => refused('an address', name)),
    ...['Other!', '(Misc)', 'Review Later.', 'Online Stores!'].map(name => refused('punctuation does not save a refused name', name)),
    { what: 'a trailing colon is removed', input: 'Shopping:', expected: 'Shopping' },
    // Control, direction and zero-width characters and markup never reach the tab strip.
    { what: 'control characters are removed', input: 'Bad\u0000\u0007\u001bName', expected: 'BadName' },
    { what: 'direction and zero-width characters are removed', input: 'Trip\u202e \u2066Plans\u2069\u200b', expected: 'Trip Plans' },
    ...['\u0000', '\u001b', '\u0085', '\u00ad', '\u200b', '\u200f', '\u202e', '\u2066', '\u2069', '\ufeff'].map(hidden => {
      const what = `a hidden character is removed: U+${hidden.codePointAt(0).toString(16)}`;
      return {
        what,
        input: `${hidden}Trip${hidden} Plans${hidden}`,
        expected: 'Trip Plans',
        also: () => {
          const group = planned(`Trip${hidden} Plans`, 'Tab');
          assert.equal(group.nameSource, 'model', what);
          assert.doesNotMatch(group.name, /[\p{Cc}\p{Cf}]/u, what);
        }
      };
    }),
    { what: 'markup brackets are removed', input: '<b>Trip</b>', expected: 'bTrip/b' },

    {
      ...kept('a source-file ending that is no country', 'Deno.ts'),
      also: () => {
        const group = planned('Deno.ts', 'Zephyrbook');
        assert.equal(group.name, 'Deno.ts', 'a source-file name survives a plan');
        assert.equal(group.nameSource, 'model', 'a source-file name survives a plan');
      }
    },
    ...['Main.go', 'App.kt', 'Program.cs', 'Tasks.rb'].map(name => kept('a source-file ending that is no country', name)),
    // Real endings still make an address, also when such a word appears elsewhere in it.
    ...['example.rs', 'ts.example.de', 'example.ts.com', 'example.de/main.ts'].map(name => refused('a real ending', name)),

    { what: 'a fixed category cannot hide mixed subjects: Coding', input: 'Coding', group: mixed, expected: null },
    { what: 'a fixed category cannot hide mixed subjects: AI Tools', input: 'AI Tools', group: mixed, expected: null },
    { what: 'a name of its own fits mixed subjects', input: 'Project Atlas', group: mixed, expected: 'Project Atlas' },
    { what: 'shared-task evidence permits its task name', input: 'Coding', group: { ...mixed, kind: 'task' }, expected: 'Coding' }
  ];
  for (const { what, input, group, expected, also } of rows) {
    assert.equal(validateGroupName(input, group), expected, what);
    also?.();
  }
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

test('planner, transferNames: a remembered name goes only to a group whose tabs match it closely enough', () => {
  const ids = count => Array.from({ length: count }, (_, index) => index + 1);
  const group = (name, key, tabIds, nameSource = 'model') => ({ name, key, tabIds, nameSource });
  const record = (tabIds, n, c, t = 1) => ({ k: [], w: [], f: tabIds.map(id => `f${id}`), n, c, s: 'user', t });
  // A small group's name must not move to a much larger one that took its tabs in.
  const grown = (what, named, planned, expected) => ['order', 'set'].map(userMatch => ({
    what: `${what} (${userMatch})`,
    tabCount: 20,
    groups: [group('Shopping', 's', ids(planned), 'deterministic')],
    names: [record(ids(named), 'Taxes', 'red')],
    userMatch,
    expected: [expected]
  }));

  const rows = [
    {
      what: 'a rename tied between two cached groups names neither',
      tabCount: 4,
      groups: [group('Alpha', 'a', [1, 2]), group('Beta', 'b', [3, 4])],
      names: [record([1, 2, 3, 4], 'Both Halves', 'red')],
      userMatch: 'set',
      expected: ['Alpha', 'Beta']
    },
    {
      what: 'a record that loses its best group does not fall through to a weaker one',
      tabCount: 7,
      groups: [group('Coding', 'c', [1, 2, 3, 4]), group('Travel', 't', [5, 6, 7])],
      names: [
        // Exact coding cohort: takes Coding.
        record([1, 2, 3, 4], 'Side Project', 'blue', 2),
        // Best on Coding too (3 of 4); it also covers Travel by 2 of 3, which must not be used.
        record([1, 2, 3, 5, 6], 'Tokyo Itinerary', 'pink')
      ],
      userMatch: 'set',
      expected: ['Side Project', 'Travel']
    },
    ...grown('one tab of 15', 1, 15, 'Shopping'),
    ...grown('two tabs of 15', 2, 15, 'Shopping'),
    ...grown('the same tabs', 2, 2, 'Taxes'),
    ...grown('a group that doubled', 6, 12, 'Taxes'),
    ...grown('a group three times its size', 5, 15, 'Taxes'),
    ...grown('more than three times', 5, 16, 'Shopping'),
    {
      what: 'exactly half of the smaller side is not enough',
      tabCount: 6,
      groups: [group('Coding', 'c', [1, 2, 3, 4, 5, 6])],
      names: [record([1, 2, 3, 9, 10, 11, 12, 13], 'Tokyo Itinerary', 'pink')],
      userMatch: 'set',
      expected: ['Coding']
    }
  ];
  for (const { what, tabCount, groups, names, userMatch, expected } of rows) {
    const fingerprintById = new Map(ids(tabCount).map(id => [id, `f${id}`]));
    const out = transferNames(groups, { names }, { fingerprintById, userMatch });
    assert.deepEqual(out.map(item => item.name), expected, what);
  }
});

test('planner: titles and addresses give the expected clean title, category and title tokens', () => {
  const tokens = tab => [...titleTokens(tab)].sort();
  const blogTokens = title => tokens({ url: 'https://blog.example/', title });
  const hasOwnName = host => titleTokens({ url: `https://${host}/item`, title: 'Zephyrbook laptop 1' }).has('zephyrbook');
  const rows = [
    // [function, input, expected, what the row shows]
    [sanitizeTitle, 'Bundesrepublik Deutschland – Wikipedia', 'Bundesrepublik Deutschland', 'the en-dash suffix of German Wikipedia is stripped'],
    [sanitizeTitle, 'Rust programming language - Wikipedia', 'Rust programming language', 'the hyphen suffix is stripped'],

    [categoryFromSite, 'https://en.wikipedia.org/wiki/Photosynthesis', 'learn', 'site category'],
    [categoryFromSite, 'https://github.com/org/repo', 'dev', 'site category'],
    [categoryFromSite, 'https://mail.google.com/mail/u/0/', 'mail', 'site category'],
    [categoryFromSite, 'https://www.booking.com/', 'travel', 'site category'],
    [categoryFromSite, 'https://www.bbc.co.uk/news', 'news', 'site category'],
    [categoryFromSite, 'https://medium.com/@someone/post', 'read', 'site category'],
    [categoryFromSite, 'https://www.google.com/search?q=x', null, 'a search has no category'],
    [categoryFromSite, 'https://www.google.com/maps/place/x', 'travel', 'site category'],
    [categoryFromSite, 'https://www.gov.pl/', 'admin', 'site category'],
    [categoryFromSite, 'https://www.tesla.com/', 'cars', 'site category'],
    [categoryFromSite, 'https://unknown-site.example/', null, 'an unknown site has no category'],
    [categoryFromSite, 'not a url', null, 'no address, no category'],

    [categoryFromTitle, 'Beste Rezept für Kuchen', 'food', 'category from a German title'],
    [categoryFromTitle, 'Cheap flights to Rome', 'travel', 'category from an English title'],
    [categoryFromTitle, '簡単レシピ', 'food', 'CJK words are segmented without spaces'],
    [categoryFromTitle, 'Quarterly planning notes', 'office', 'category from office words'],
    [categoryFromTitle, '', null, 'an empty title has no category'],

    [tokens, { url: 'https://en.wikipedia.org/wiki/P', title: 'Photosynthesis in plants - Wikipedia' }, ['photosynthesi', 'plant'], 'tokens without the site suffix'],
    [tokens, { url: 'https://de.wikipedia.org/wiki/Q', title: 'Quantenmechanik und Relativität – Wikipedia' }, ['quantenmechanik', 'relativität'], 'German tokens'],
    [tokens, { url: 'https://blog.example/', title: 'The best guide to Japanese temples for 2026' }, ['japan', 'temple'], 'filler words and years are left out'],
    [tokens, { url: 'https://github.com/rust-lang/rust', title: 'GitHub Actions for Rust' }, ['action', 'rust'], 'the name of the site is left out'],
    [tokens, { url: 'https://cookpad.com/jp', title: '寿司の作り方' }, ['作り方', '寿司'], 'Japanese tokens'],
    [tokens, { url: 'https://ko.wikipedia.org/', title: '한글 - 위키백과' }, ['위키백과', '한글'], 'Korean tokens'],

    ...['zephyrbook.com.ar', 'www.zephyrbook.co.il', 'zephyrbook.github.io', 'zephyrbook.pages.dev']
      .map(host => [hasOwnName, host, false, 'a site below a registry or hosting ending leaves its own name out']),
    ...['shop-1.com.ar', 'shop-1.github.io']
      .map(host => [hasOwnName, host, true, 'another site below such an ending keeps the title word']),

    [blogTokens, 'iOS 18.1 hands-on', ['hand', 'ios'], 'a version number is no token'],
    [blogTokens, 'Python 3.13 changelog', ['changelog', 'python'], 'a dotted version is no token'],
    [blogTokens, 'Laptop £1,299 or 19.99 monthly', ['laptop', 'monthly'], 'a price is no token'],
    [blogTokens, 'Release v2.0.1 and v10 changelog', ['changelog', 'release'], 'a version string with v is no token'],
    [blogTokens, 'ES2015 x86 mp3 player', ['es2015', 'mp3', 'player', 'x86'], 'a word with digits is a token']
  ];
  for (const [read, input, expected, what] of rows) {
    assert.deepEqual(read(input), expected, `${what}: ${input.url ?? input}`);
  }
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
