import assert from 'node:assert/strict';
import test from 'node:test';

import { clusterTabsBySite, describeSite, isSocialSite, siteKeyForUrl } from '../src/site-clusterer.js';

test('the site key is the label before the ending, and an ending counts only as whole labels in the last place', () => {
  for (const [host, key, shows] of [
    ['www.diario-prueba.com.ar', 'diario-prueba', 'com.ar is an ending'],
    ['shop.example-store.co.il', 'example-store', 'co.il is an ending'],
    ['www.example-museum.or.jp', 'example-museum', 'or.jp is an ending'],
    ['www.example-college.ac.jp', 'example-college', 'ac.jp is an ending'],
    ['www.example-agency.gov.au', 'example-agency', 'gov.au is an ending'],
    ['www.example-shop.co.uk', 'example-shop', 'co.uk is an ending'],
    ['news.example.de', 'example', 'a plain country ending'],
    ['docs.ada-example.github.io', 'ada-example', 'github.io is an ending'],
    ['ada.example-github.io', 'example-github', 'part of a label is not an ending'],
    ['github.io.example.com', 'example', 'an ending that is not last does not count'],
    ['shop.co.example', 'co', 'co alone is not an ending'],
    ['github.io', 'github', 'a hosting ending as the whole host keeps a label'],
    ['www.gov.pl', 'gov', 'a registry ending as the whole host keeps a label']
  ]) {
    assert.equal(siteKeyForUrl(`https://${host}/page`), key, `${shows}: ${host}`);
  }
});

test('unrelated sites below one registry or hosting ending do not share a group', () => {
  const hosts = ['banco-prueba.com.ar', 'diario-prueba.com.ar', 'ada-example.github.io', 'bob-example.github.io'];
  const tabs = hosts.flatMap((host, index) => [1, 2].map(page => ({
    id: index * 2 + page, url: `https://${host}/${page}`
  })));
  assert.deepEqual(clusterTabsBySite(tabs).map(group => [group.name, group.tabIds]), [
    ['Banco Prueba', [1, 2]],
    ['Diario Prueba', [3, 4]],
    ['Ada Example', [5, 6]],
    ['Bob Example', [7, 8]]
  ]);
});

test('a site name in another alphabet is shown in its own letters, not as host code', () => {
  const tabs = ['bücher.example', 'пример.example', 'neue-bücher.example'].flatMap((host, index) => [1, 2].map(page => ({
    id: index * 2 + page, url: new URL(`https://${host}/${page}`).href
  })));
  assert.match(tabs[0].url, /^https:\/\/xn--bcher-kva\.example/);
  assert.deepEqual(clusterTabsBySite(tabs).map(group => [group.name, group.tabIds]), [
    ['Bücher', [1, 2]],
    ['Пример', [3, 4]],
    ['Neue Bücher', [5, 6]]
  ]);
});

test('a crowded category keeps its small services together under its own name', () => {
  const hosts = ['sportsdirect.com', 'next.co.uk', 'zalando.co.uk', 'asos.com', 'nike.com', 'hm.com', 'tkmaxx.com',
    'decathlon.co.uk', 'houseoffraser.co.uk', 'matalan.co.uk'];
  // Sixteen tabs: four on the first site, three on the second, two on the third, one on each other.
  const counts = [4, 3, 2, 1, 1, 1, 1, 1, 1, 1];
  let id = 0;
  const tabs = hosts.flatMap((host, index) => Array.from({ length: counts[index] }, () => ({ id: ++id, url: `https://www.${host}/item/${id}` })));
  const shape = list => clusterTabsBySite(list).map(group => [group.name, group.tabIds]);
  assert.deepEqual(shape(tabs), [
    ['Fashion · Sports Direct', [1, 2, 3, 4]],
    ['Fashion · Next', [5, 6, 7]],
    ['Fashion Shopping', [8, 9, 10, 11, 12, 13, 14, 15, 16]]
  ]);
  assert.deepEqual(shape(tabs.slice(1)).map(([name]) => name), ['Fashion Shopping'], 'fifteen tabs are one group');
  // No service is large enough for a group of its own.
  const thin = hosts.flatMap((host, index) => [1, 2].map(page => ({ id: index * 2 + page, url: `https://www.${host}/item/${page}` })));
  assert.deepEqual(shape(thin).map(([name, ids]) => [name, ids.length]), [['Fashion Shopping', 20]]);
  // One small service left over has nothing to share a group with.
  const code = [...Array.from({ length: 15 }, (_, index) => ({ id: index + 1, url: `https://github.com/example/${index}` })),
    { id: 16, url: 'https://www.npmjs.com/package/example' }];
  assert.deepEqual(shape(code).map(([name, ids]) => [name, ids.length]), [['Code · GitHub', 15], ['Code · npm', 1]]);
});

test('services are recognised at their newer addresses as well', () => {
  for (const [url, category, serviceName] of [
    ['https://www.threads.com/@example', 'Socials', 'Threads'],
    ['https://www.threads.net/@example', 'Socials', 'Threads'],
    ['https://outlook.office365.com/mail/', 'Email', 'Outlook'],
    ['https://outlook.cloud.microsoft/mail/', 'Email', 'Outlook'],
    ['https://www.bbc.com/news', 'Reading & News', 'BBC'],
    ['https://www.notion.com/example', 'Work Projects', 'Notion'],
    ['https://teams.cloud.microsoft/', 'Work Projects', 'Microsoft 365'],
    ['https://m365.cloud.microsoft/', 'Work Projects', 'Microsoft 365']
  ]) {
    const site = describeSite(url);
    assert.deepEqual([site.name, site.serviceName], [category, serviceName], url);
  }
  // Socials are kept out of a model request by this check.
  assert.equal(isSocialSite('https://www.threads.com/@example'), true);
  assert.equal(isSocialSite('https://www.threads.com./@example'), true, 'a final dot names the same host');
  assert.equal(describeSite('https://outlook.cloud.microsoft/mail/').siteName, 'Outlook');
});

test('overlapping domains keep their first service and path rules stay on their own hosts', () => {
  for (const [address, service] of [
    ['team.stock.adobe.com', 'Adobe Stock'],
    ['outlook.office.com', 'Outlook'],
    ['console.aws.amazon.com', 'AWS'],
    ['maps.google.com/anything', 'Maps'],
    ['www.google.com/maps', 'Maps'],
    ['google.com/search', 'Google Search'],
    ['unlisted.google.com/maps', 'Google'],
    ['team.linkedin.com/jobs/search', 'LinkedIn Jobs'],
    ['team.linkedin.com/feed', 'LinkedIn']
  ]) {
    assert.equal(describeSite(`https://${address}`).serviceName, service, address);
  }
  assert.equal(isSocialSite('view-source:https://team.linkedin.com./feed'), true);
  assert.equal(isSocialSite('https://team.linkedin.com/jobs'), false);
  assert.equal(isSocialSite('https://notlinkedin.com/feed'), false);
});
