import assert from 'node:assert/strict';
import test from 'node:test';

import { clusterTabsBySite, describeSite, isSocialSite, siteKeyForUrl } from '../src/site-clusterer.js';

test('a country registry ending is never the name of a site', () => {
  for (const [host, key] of [
    ['www.diario-prueba.com.ar', 'diario-prueba'],
    ['shop.example-store.co.il', 'example-store'],
    ['www.example-museum.or.jp', 'example-museum'],
    ['www.example-college.ac.jp', 'example-college'],
    ['www.example-agency.gov.au', 'example-agency'],
    ['www.example-shop.co.uk', 'example-shop'],
    ['news.example.de', 'example']
  ]) {
    assert.equal(siteKeyForUrl(`https://${host}/page`), key, host);
  }
});

test('an ending counts only as whole labels in the last place, and keeps a label when it is the whole host', () => {
  for (const [host, key] of [
    ['docs.ada-example.github.io', 'ada-example'],
    ['ada.example-github.io', 'example-github'],
    ['github.io.example.com', 'example'],
    ['shop.co.example', 'co'],
    ['github.io', 'github'],
    ['www.gov.pl', 'gov']
  ]) {
    assert.equal(siteKeyForUrl(`https://${host}/page`), key, host);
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
  assert.equal(describeSite('https://outlook.cloud.microsoft/mail/').siteName, 'Outlook');
});
