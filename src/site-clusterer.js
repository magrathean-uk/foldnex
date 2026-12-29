/**
 * Deterministic address-first grouping.
 *
 * This mode never calls an AI provider. Known services use a stable taxonomy,
 * large multi-service categories give their busiest services a group of their
 * own, repeated unknown sites keep their own name, and one-off unknowns go to a
 * bounded review queue.
 */

import { CHROME_GROUP_COLORS } from './group-policy.js';

export const SITE_GROUP_SOFT_LIMIT = 15;
export const REVIEW_GROUP_LIMIT = 8;
// When a category is split, a service with fewer tabs than this stays in it.
const OWN_SERVICE_GROUP_SIZE = 3;

// Labels that registries use below a two-letter country ending (com.ar, co.il,
// or.jp, gov.au): together with the country they are the ending, not a site.
const REGISTRY_LABELS = new Set([
  'com', 'co', 'org', 'or', 'net', 'ne', 'edu', 'ac', 'sch', 'mil',
  'gov', 'govt', 'gob', 'gub', 'gouv', 'go'
]);

// Endings below which every address is a site or service of its own.
const SHARED_HOST_SUFFIXES = new Set([
  'github.io', 'gitlab.io', 'blogspot.com', 'vercel.app', 'netlify.app',
  'pages.dev', 'workers.dev', 'web.app', 'firebaseapp.com', 'herokuapp.com',
  'onrender.com', 'fly.dev', 'cloud.microsoft'
]);

const BRAND_OVERRIDES = new Map([
  ['adobe', 'Adobe'], ['airbnb', 'Airbnb'], ['amazon', 'Amazon'],
  ['apple', 'Apple'], ['asana', 'Asana'], ['atlassian', 'Atlassian'],
  ['bbc', 'BBC'], ['behance', 'Behance'], ['bitbucket', 'Bitbucket'],
  ['booking', 'Booking'], ['canva', 'Canva'], ['chatgpt', 'ChatGPT'],
  ['cloudflare', 'Cloudflare'], ['discord', 'Discord'], ['dribbble', 'Dribbble'],
  ['ebay', 'eBay'], ['envato', 'Envato'], ['facebook', 'Facebook'],
  ['figma', 'Figma'], ['freepik', 'Freepik'], ['g2g', 'G2G'],
  ['gemini', 'Gemini'], ['github', 'GitHub'], ['gitlab', 'GitLab'],
  ['google', 'Google'], ['grok', 'Grok'], ['groq', 'Groq'],
  ['huggingface', 'Hugging Face'], ['instagram', 'Instagram'],
  ['linkedin', 'LinkedIn'], ['microsoft', 'Microsoft'], ['netflix', 'Netflix'],
  ['notion', 'Notion'], ['openai', 'OpenAI'], ['openrouter', 'OpenRouter'],
  ['outlook', 'Outlook'], ['paypal', 'PayPal'], ['perplexity', 'Perplexity'],
  ['reddit', 'Reddit'], ['runpod', 'Runpod'], ['shopify', 'Shopify'],
  ['slack', 'Slack'], ['spotify', 'Spotify'], ['stackoverflow', 'Stack Overflow'],
  ['tesla', 'Tesla'], ['threads', 'Threads'], ['tiktok', 'TikTok'],
  ['trello', 'Trello'], ['twitch', 'Twitch'], ['twitter', 'X'],
  ['vimeo', 'Vimeo'], ['youtube', 'YouTube'], ['zoopla', 'Zoopla']
]);

function service(name, domains, matches) {
  return { name, domains, matches };
}

/** Public, generic service families only. Personal domains stay local. */
const CATEGORY_DEFINITIONS = [
  {
    name: 'YouTube', color: 'red', atomic: true,
    services: [service('YouTube', ['youtube.com', 'youtu.be'])]
  },
  {
    name: 'Envato', color: 'green', atomic: true,
    services: [service('Envato', [
      'envato.com', 'themeforest.net', 'codecanyon.net', 'videohive.net',
      'audiojungle.net', 'graphicriver.net', '3docean.net', 'placeit.net',
      'mixkit.co', 'tutsplus.com'
    ])]
  },
  {
    name: 'Tesla', color: 'red', atomic: true,
    services: [service('Tesla', ['tesla.com'])]
  },
  {
    name: 'AI · Assistants', color: 'purple', overflowPrefix: 'AI',
    services: [
      service('ChatGPT', ['chatgpt.com']), service('Grok', ['grok.com', 'x.ai']),
      service('Claude', ['claude.ai']), service('Gemini', ['gemini.google.com']),
      service('Perplexity', ['perplexity.ai']), service('Poe', ['poe.com']),
      service('Copilot', ['copilot.microsoft.com']), service('Arena', ['arena.ai', 'lmarena.ai'])
    ]
  },
  {
    name: 'AI · Platforms', color: 'pink', overflowPrefix: 'AI',
    services: [
      service('OpenAI', ['openai.com']), service('Groq', ['groq.com']),
      service('Hugging Face', ['huggingface.co']), service('OpenRouter', ['openrouter.ai']),
      service('Runpod', ['runpod.io']), service('Replicate', ['replicate.com']),
      service('Together', ['together.ai']), service('Cerebras', ['cerebras.ai']),
      service('DeepSeek', ['deepseek.com']), service('Cursor', ['cursor.com'])
    ]
  },
  {
    name: 'Socials', color: 'blue', overflowPrefix: 'Socials',
    services: [
      service('X', ['x.com', 'twitter.com', 't.co']), service('Reddit', ['reddit.com']),
      service('Slack', ['slack.com']),
      service('LinkedIn', ['linkedin.com'], (host, path) => !path.startsWith('/jobs')),
      service('Facebook', ['facebook.com']), service('Instagram', ['instagram.com']),
      service('Threads', ['threads.com', 'threads.net']), service('Discord', ['discord.com']),
      service('Bluesky', ['bsky.app']), service('Mastodon', ['mastodon.social']),
      service('TikTok', ['tiktok.com'])
    ]
  },
  {
    name: 'Email', color: 'cyan', overflowPrefix: 'Email',
    services: [
      service('Gmail', ['mail.google.com']),
      service('Outlook', [
        'outlook.live.com', 'outlook.office.com', 'outlook.office365.com', 'outlook.cloud.microsoft'
      ]),
      service('Proton', ['proton.me', 'protonmail.com']), service('Yahoo', ['mail.yahoo.com'])
    ]
  },
  {
    name: 'Video Production', color: 'red', overflowPrefix: 'Video',
    services: [
      service('Vimeo', ['vimeo.com']), service('Motion Array', ['motionarray.com']),
      service('Frame.io', ['frame.io']), service('Muse', ['muse.ai']),
      service('Remotion', ['remotion.dev'])
    ]
  },
  {
    name: 'Entertainment', color: 'red', overflowPrefix: 'Media',
    services: [
      service('Netflix', ['netflix.com']), service('Spotify', ['spotify.com']),
      service('Twitch', ['twitch.tv']), service('Disney+', ['disneyplus.com']),
      service('Prime Video', ['primevideo.com'])
    ]
  },
  {
    name: 'Creative Assets', color: 'yellow', overflowPrefix: 'Assets',
    services: [
      service('Adobe Stock', ['stock.adobe.com']), service('Freepik', ['freepik.com']),
      service('Shutterstock', ['shutterstock.com']), service('Poly Haven', ['polyhaven.com']),
      service('Sketchfab', ['sketchfab.com']), service('Artlist', ['artlist.io'])
    ]
  },
  {
    name: 'Design', color: 'pink', overflowPrefix: 'Design',
    services: [
      service('Figma', ['figma.com']), service('Canva', ['canva.com']),
      service('Behance', ['behance.net']), service('Dribbble', ['dribbble.com']),
      service('Adobe', ['adobe.com']), service('Awwwards', ['awwwards.com'])
    ]
  },
  {
    name: 'Code & Repositories', color: 'green', overflowPrefix: 'Code',
    services: [
      service('GitHub', ['github.com']), service('GitLab', ['gitlab.com']),
      service('Bitbucket', ['bitbucket.org']),
      service('Stack Overflow', ['stackoverflow.com', 'stackexchange.com']),
      service('npm', ['npmjs.com']), service('MDN', ['developer.mozilla.org'])
    ]
  },
  {
    name: 'Cloud & Hosting', color: 'cyan', overflowPrefix: 'Cloud',
    services: [
      service('Cloudflare', ['cloudflare.com']), service('AWS', ['aws.amazon.com']),
      service('Vercel', ['vercel.com']), service('Netlify', ['netlify.com']),
      service('Vultr', ['vultr.com']), service('DigitalOcean', ['digitalocean.com']),
      service('Azure', ['portal.azure.com']), service('Google Cloud', ['console.cloud.google.com'])
    ]
  },
  {
    name: 'Network & Devices', color: 'cyan', overflowPrefix: 'Network',
    services: [
      service('UniFi', ['unifi.ui.com']), service('Speedtest', ['speedtest.net']),
      service('Synology', ['synology.com']), service('QNAP', ['qnap.com'])
    ]
  },
  {
    name: 'Apple Developer', color: 'grey', overflowPrefix: 'Apple Dev',
    services: [
      service('App Store Connect', ['appstoreconnect.apple.com']),
      service('Apple Developer', ['developer.apple.com']),
      service('Apple Business', ['business.apple.com'])
    ]
  },
  {
    name: 'Google Business', color: 'blue', overflowPrefix: 'Google',
    services: [
      service('Google Admin', ['admin.google.com']), service('Analytics', ['analytics.google.com']),
      service('Google Ads', ['ads.google.com']), service('Search Console', ['search.google.com']),
      service('Merchant Center', ['merchants.google.com'])
    ]
  },
  {
    name: 'Work Projects', color: 'blue', overflowPrefix: 'Work',
    services: [
      service('Linear', ['linear.app']), service('Jira', ['atlassian.net']),
      service('Asana', ['asana.com']), service('Trello', ['trello.com']),
      service('Notion', ['notion.so', 'notion.com']), service('Monday', ['monday.com']),
      service('Basecamp', ['basecamp.com']),
      service('Google Workspace', [
        'docs.google.com', 'drive.google.com', 'sheets.google.com',
        'slides.google.com', 'meet.google.com', 'calendar.google.com'
      ]),
      service('Microsoft 365', [
        'office.com', 'sharepoint.com', 'teams.microsoft.com', 'teams.cloud.microsoft', 'm365.cloud.microsoft'
      ]),
      service('Published Projects', ['chatgpt.site'])
    ]
  },
  {
    name: 'Search & Maps', color: 'blue', overflowPrefix: '',
    services: [
      service('Maps', ['maps.google.com']),
      service('Maps', ['google.com'], (host, path) => host === 'google.com' && path.startsWith('/maps')),
      service('Google Search', ['google.com'], (host, path) => host === 'google.com' && (
        path === '/' || path === '/webhp' || path.startsWith('/search')
      )),
      service('Bing', ['bing.com']), service('DuckDuckGo', ['duckduckgo.com'])
    ]
  },
  {
    name: 'Reading & News', color: 'grey', overflowPrefix: 'Reading',
    services: [
      service('BBC', ['bbc.co.uk', 'bbc.com']), service('Reuters', ['reuters.com']),
      service('The Guardian', ['theguardian.com']), service('Bloomberg', ['bloomberg.com']),
      service('Wikipedia', ['wikipedia.org']), service('Medium', ['medium.com']),
      service('Internet Archive', ['archive.org'])
    ]
  },
  {
    name: 'Careers', color: 'green', overflowPrefix: 'Careers',
    services: [
      service('Indeed', ['indeed.com']),
      service('LinkedIn Jobs', ['linkedin.com'], (host, path) => path.startsWith('/jobs')),
      service('Glassdoor', ['glassdoor.com']), service('Reed', ['reed.co.uk']),
      service('Totaljobs', ['totaljobs.com']), service('CV-Library', ['cv-library.co.uk']),
      service('Lever', ['lever.co']), service('Greenhouse', ['greenhouse.io'])
    ]
  },
  {
    name: 'Fashion Shopping', color: 'yellow', overflowPrefix: 'Fashion',
    services: [
      service('Sports Direct', ['sportsdirect.com']), service('Next', ['next.co.uk']),
      service('Zalando', ['zalando.co.uk']), service('ASOS', ['asos.com']),
      service('Nike', ['nike.com']), service('H&M', ['hm.com']),
      service('TK Maxx', ['tkmaxx.com']), service('Decathlon', ['decathlon.co.uk']),
      service('House of Fraser', ['houseoffraser.co.uk']), service('BoohooMAN', ['boohooman.com']),
      service('Matalan', ['matalan.co.uk']), service('John Lewis', ['johnlewis.com'])
    ]
  },
  {
    name: 'Marketplaces', color: 'yellow', overflowPrefix: 'Market',
    services: [
      service('Amazon', ['amazon.com', 'amazon.co.uk']), service('eBay', ['ebay.com', 'ebay.co.uk']),
      service('Etsy', ['etsy.com']), service('G2G', ['g2g.com']),
      service('Gumtree', ['gumtree.com']), service('Shopify', ['shopify.com'])
    ]
  },
  {
    name: 'Travel', color: 'blue', overflowPrefix: 'Travel',
    services: [
      service('Booking', ['booking.com']), service('Airbnb', ['airbnb.com']),
      service('Skyscanner', ['skyscanner.net']), service('Expedia', ['expedia.com']),
      service('YourParkingSpace', ['yourparkingspace.co.uk']), service('JustPark', ['justpark.com'])
    ]
  },
  {
    name: 'Property', color: 'green', overflowPrefix: 'Property',
    services: [
      service('Zoopla', ['zoopla.co.uk']), service('Rightmove', ['rightmove.co.uk']),
      service('OnTheMarket', ['onthemarket.com'])
    ]
  },
  {
    name: 'Finance & Payments', color: 'green', overflowPrefix: 'Finance',
    services: [
      service('PayPal', ['paypal.com']), service('Wise', ['wise.com']),
      service('Revolut', ['revolut.com']), service('Clearpay', ['clearpay.co.uk']),
      service('Compare the Market', ['comparethemarket.com'])
    ]
  },
  {
    name: 'Events', color: 'purple', overflowPrefix: 'Events',
    services: [
      service('Luma', ['luma.com']), service('Meetup', ['meetup.com']),
      service('Eventbrite', ['eventbrite.com'])
    ]
  },
  {
    name: 'Life Admin', color: 'grey', overflowPrefix: 'Admin',
    services: [
      service('GOV.UK', ['gov.uk']), service('Royal Mail', ['royalmail.com']),
      service('Apple Support', ['support.apple.com', 'getsupport.apple.com', 'checkcoverage.apple.com']),
      service('Google Account', ['accounts.google.com', 'myaccount.google.com']),
      service('Yubico', ['yubico.com']), service('1Password', ['1password.com']),
      service('Bitwarden', ['bitwarden.com'])
    ]
  },
  {
    name: 'Communities & Forums', color: 'purple', overflowPrefix: 'Community',
    services: [
      service('Discourse', ['discourse.org']), service('Groups.io', ['groups.io']),
      service('Quora', ['quora.com'])
    ]
  }
];

// Every listed domain has at least two labels. The last two only narrow
// the search: check the whole domain below, in catalogue order (for example,
// outlook.office.com before office.com). No browsing data enters this index.
const domainEnding = host => host.split('.').slice(-2).join('.');
const servicesByEnding = new Map();
for (const category of CATEGORY_DEFINITIONS) {
  for (const { name, domains, matches } of category.services) {
    for (const domain of domains) {
      const ending = domainEnding(domain);
      if (!servicesByEnding.has(ending)) servicesByEnding.set(ending, []);
      servicesByEnding.get(ending).push({ category, name, domain, matches });
    }
  }
}

function baseSiteLabel(host) {
  if (/^(localhost|\d{1,3}(?:\.\d{1,3}){3})$/.test(host)) return host;
  const parts = host.split('.').filter(Boolean);
  if (parts.length === 0) return 'other';
  if (parts.length === 1) return parts[0];
  const [second, last] = parts.slice(-2);
  const isEnding = (last.length === 2 && REGISTRY_LABELS.has(second)) || SHARED_HOST_SUFFIXES.has(`${second}.${last}`);
  const labelIndex = isEnding ? parts.length - 3 : parts.length - 2;
  return parts[Math.max(0, labelIndex)];
}

/** The text of a Punycode label without its 'xn--' (RFC 3492), or null when it is not valid. */
function decodePunycode(input) {
  const delimiter = input.lastIndexOf('-');
  const output = delimiter > 0 ? [...input.slice(0, delimiter)] : [];
  let position = delimiter > 0 ? delimiter + 1 : 0;
  let codePoint = 128;
  let index = 0;
  let bias = 72;
  while (position < input.length) {
    const start = index;
    for (let weight = 1, k = 36; ; k += 36) {
      const digit = 'abcdefghijklmnopqrstuvwxyz0123456789'.indexOf(input.charAt(position++) || '?');
      if (digit < 0) return null;
      index += digit * weight;
      const threshold = Math.min(26, Math.max(1, k - bias));
      if (digit < threshold) break;
      weight *= 36 - threshold;
    }
    if (!(index <= Number.MAX_SAFE_INTEGER)) return null;
    const length = output.length + 1;
    let delta = start === 0 ? Math.floor((index - start) / 700) : Math.floor((index - start) / 2);
    delta += Math.floor(delta / length);
    bias = 0;
    while (delta > 455) {
      delta = Math.floor(delta / 35);
      bias += 36;
    }
    bias += Math.floor(36 * delta / (delta + 38));
    codePoint += Math.floor(index / length);
    if (codePoint > 0x10FFFF) return null;
    index %= length;
    output.splice(index++, 0, String.fromCodePoint(codePoint));
  }
  return output.join('');
}

/** A host label as people read it: browsers hand out 'xn--bcher-kva' for 'bücher'. */
function readableLabel(label) {
  if (!label.startsWith('xn--')) return label;
  // Joiners are allowed in such a host, but no invisible character belongs in a group name.
  return decodePunycode(label.slice(4))?.replace(/[\p{Cc}\p{Cf}]/gu, '') || label;
}

function titleCaseSite(label) {
  const known = BRAND_OVERRIDES.get(label);
  if (known) return known;
  return readableLabel(label)
    .split(/[-_]+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ') || 'Other';
}

export function colorForName(name) {
  let hash = 0;
  for (const char of name) hash = ((hash << 5) - hash + char.charCodeAt(0)) | 0;
  return CHROME_GROUP_COLORS[(hash >>> 0) % CHROME_GROUP_COLORS.length];
}

function isLocalDevelopmentHost(host) {
  return host === 'localhost'
    || host === '127.0.0.1'
    || host === '[::1]'
    || host.endsWith('.localhost');
}

function isPrivateNetworkHost(host) {
  return /^10\./.test(host)
    || /^192\.168\./.test(host)
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    || host.endsWith('.local');
}

function resolveSite(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    // A final dot names the same host.
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
    if (!host) throw new Error('Missing host');

    if (isLocalDevelopmentHost(host)) {
      return {
        name: 'Local Development', color: 'cyan', serviceName: titleCaseSite(host),
        siteName: titleCaseSite(host), known: true, atomic: false, overflowPrefix: 'Local'
      };
    }
    if (isPrivateNetworkHost(host)) {
      return {
        name: 'Network & Devices', color: 'cyan', serviceName: titleCaseSite(host),
        siteName: titleCaseSite(host), known: true, atomic: false, overflowPrefix: 'Network'
      };
    }

    for (const { category, name, domain, matches } of servicesByEnding.get(domainEnding(host)) || []) {
      if (host !== domain && !host.endsWith(`.${domain}`)) continue;
      if (matches && !matches(host, parsed.pathname)) continue;
      return {
        name: category.name,
        color: category.color,
        serviceName: name,
        siteName: titleCaseSite(baseSiteLabel(host)),
        known: true,
        atomic: Boolean(category.atomic),
        overflowPrefix: category.overflowPrefix ?? category.name
      };
    }

    const siteName = titleCaseSite(baseSiteLabel(host));
    return {
      name: siteName, color: colorForName(siteName), serviceName: siteName,
      siteName, known: false, atomic: true, overflowPrefix: siteName
    };
  } catch {
    return {
      name: 'Other', color: 'grey', serviceName: 'Other', siteName: 'Other',
      known: false, atomic: true, overflowPrefix: 'Other'
    };
  }
}

/** The site taxonomy entry for a URL, for local label inference and site names. */
export function describeSite(rawUrl) {
  const { name, color, serviceName, siteName, known } = resolveSite(rawUrl);
  return { name, color, serviceName, siteName, known };
}

/** Registrable site label in lower case ('bbc' for www.bbc.co.uk), or '' without a host. */
export function siteKeyForUrl(rawUrl) {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, '');
    return host ? baseSiteLabel(host).toLowerCase() : '';
  } catch {
    return '';
  }
}

/** Resolve the stable base category shown before adaptive overflow splitting. */
export function getSiteCategory(rawUrl) {
  const category = resolveSite(rawUrl);
  return { name: category.name, color: category.color };
}

/** The page that a view-source: tab shows; any other address unchanged. */
const shownPage = rawUrl => String(rawUrl || '').replace(/^view-source:/i, '');

/** True for services that must remain in the stable Socials group. A view-source: tab is the page it shows, as for rules. */
export function isSocialSite(rawUrl) {
  return resolveSite(shownPage(rawUrl)).name === 'Socials';
}

/** The category of a tab: the one of its address, but the source of a social page stays in Socials. */
function categoryOf(tab) {
  const url = tab.url || tab.pendingUrl || '';
  const page = shownPage(url);
  const shown = resolveSite(page);
  return page === url || shown.name === 'Socials' ? shown : resolveSite(url);
}

function overflowGroupName(category, serviceName) {
  if (!category.overflowPrefix) return serviceName;
  return `${category.overflowPrefix} · ${serviceName}`;
}

function makeGroup(name, color, entries) {
  return {
    name,
    color,
    // Marks its grey as chosen, in every batch, so that it is never rotated.
    ...(entries[0].category.name === 'Review Later' && { kind: 'review' }),
    tabIds: entries.map(entry => entry.tab.id),
    firstIndex: Math.min(...entries.map(entry => entry.position))
  };
}

/** Group every tab once while preserving first-seen group and tab order. */
export function clusterTabsBySite(tabs) {
  const entries = tabs.map((tab, position) => ({
    tab,
    position,
    category: categoryOf(tab)
  }));

  const unknownSiteCounts = new Map();
  for (const entry of entries) {
    if (entry.category.known) continue;
    const key = entry.category.siteName.toLocaleLowerCase();
    unknownSiteCounts.set(key, (unknownSiteCounts.get(key) || 0) + 1);
  }

  const buckets = new Map();
  for (const entry of entries) {
    const unknownCount = unknownSiteCounts.get(entry.category.siteName.toLocaleLowerCase()) || 0;
    const useReviewQueue = !entry.category.known && unknownCount < 2;
    const bucketName = useReviewQueue ? 'Review Later' : entry.category.name;
    const normalized = {
      ...entry,
      category: {
        ...entry.category,
        name: bucketName,
        color: useReviewQueue ? 'grey' : entry.category.color,
        atomic: useReviewQueue ? false : entry.category.atomic,
        overflowPrefix: useReviewQueue ? 'Review' : entry.category.overflowPrefix
      }
    };
    const key = bucketName.toLocaleLowerCase();
    const bucket = buckets.get(key) || [];
    bucket.push(normalized);
    buckets.set(key, bucket);
  }

  const groups = [];
  for (const bucket of buckets.values()) {
    const category = bucket[0].category;

    if (category.name === 'Review Later' && bucket.length > REVIEW_GROUP_LIMIT) {
      for (let start = 0, part = 1; start < bucket.length; start += REVIEW_GROUP_LIMIT, part++) {
        groups.push(makeGroup(`Review Later · ${part}`, category.color, bucket.slice(start, start + REVIEW_GROUP_LIMIT)));
      }
      continue;
    }

    const serviceBuckets = new Map();
    for (const entry of bucket) {
      const key = entry.category.serviceName.toLocaleLowerCase();
      const serviceBucket = serviceBuckets.get(key) || [];
      serviceBucket.push(entry);
      serviceBuckets.set(key, serviceBucket);
    }

    if (category.atomic || bucket.length <= SITE_GROUP_SOFT_LIMIT || serviceBuckets.size < 2) {
      groups.push(makeGroup(category.name, category.color, bucket));
      continue;
    }

    // Small services stay together: a label over one tab takes more room than
    // the tab. A single small service left over keeps its own name.
    const small = [...serviceBuckets.values()].filter(serviceBucket => serviceBucket.length < OWN_SERVICE_GROUP_SIZE);
    const together = new Set(small.length > 1 ? small.flat() : []);
    if (together.size > 0) {
      groups.push(makeGroup(category.name, category.color, bucket.filter(entry => together.has(entry))));
    }
    for (const serviceBucket of serviceBuckets.values()) {
      if (together.has(serviceBucket[0])) continue;
      groups.push(makeGroup(
        overflowGroupName(category, serviceBucket[0].category.serviceName),
        category.color,
        serviceBucket
      ));
    }
  }

  return groups
    .sort((a, b) => a.firstIndex - b.firstIndex)
    .map(({ firstIndex, ...group }) => group);
}
