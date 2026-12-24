# Chrome Web Store submission

This file contains proposed store metadata, privacy answers, permission justifications, reviewer instructions, and packaging steps. Check them against the package being submitted. The existing [Chrome Web Store item](https://chromewebstore.google.com/detail/foldnex-tab-organizer/iidmcfmbpmklepkklmjiaknjjjjajfjf?hl=en-GB) shows the published version; read it there, because no file in this repository records it. The text below describes source version 2026.12.2, which was submitted for review on 24 December 2026. The store rejected that submission the same day for keyword spam, because the description listed six engine names in a row. Do not list engines or site categories in the description; the privacy policy and the host justification name them. Versions follow the calendar scheme (`YYYY.MM.N`) from 2026.12.0 onward. Use the existing item ID.

The Foldnex owner submits the verified archive from the existing item's dashboard, or through the API procedure below when that is authorised. Listing copy and artwork stay as published unless the candidate needs a factual correction.

## Proposed listing

- **Product name:** Foldnex - Tab Organizer
- **Category:** Productivity
- **Language:** English
- **Price:** Free
- **Visibility:** Public
- **Homepage:** https://magrathean.uk/solutions/foldnex/
- **Support:** contact+foldnex@magrathean.uk / https://github.com/magrathean-uk/foldnex/issues
- **Privacy policy:** https://github.com/magrathean-uk/foldnex/blob/main/docs/legal/privacy.md
- **Terms of service:** https://magrathean.uk/solutions/foldnex/terms/

### Summary

Remove exact duplicate tabs and organise the current window into clear groups, on your device or with your own AI key.

### Detailed description

Foldnex removes duplicate tabs and organises the current Chrome window into clear, coloured Chrome tab groups.

One click closes duplicate tabs and auto-groups the rest of the window by task or by site. Foldnex works on the tabs you have open; it never moves them into a saved list, so there is no hidden tab archive to lose. The grouping engine runs on your device by default; a cloud model is optional and uses your own key.

- Closes a tab only when another tab in the window has the same whole address and the same title. Keeps pinned and audible tabs, the active tab and tabs in a split view, and checks for a matching copy before each removal.
- Says before you click how many tabs will close, lists them, and says where tab data may go.
- Groups tabs by task with Offline smart mode, which runs on your device with a small word table built into Foldnex: no account, no key, nothing sent.
- Or groups by task with a cloud model that you choose, using your own key, or your own Ollama server: at most one request per cleanup (Anthropic: one identical repeat without the thinking or effort setting if Anthropic rejects it with HTTP 400), and the model returns named groups that Foldnex checks before applying.
- Leaves groups that already fit and tabs that you moved between them, reuses an applied plan for an unchanged window, and adds a few new tabs on your device instead of asking again.
- If the model answers late, the local grouping is applied at once and an answer that still matches the window is offered in the popup; it changes your tabs only when you select Apply.
- Groups locally by kind of site when you prefer that, and keeps social sites together in one group.
- Supports your own URL rules, for one site or everything below it, remembers your group names, and has keyboard shortcuts.
- In By task, can file tabs you open into a matching existing group as they load (Auto-group new tabs), on your device, on every engine.
- Choose your engine in the first-run setup card or later in Settings. Cleanup is available before you answer the card.
- The extension is free. Cloud providers may charge for API use, including connection tests. A new OpenAI setup uses the standard tier. You can turn on Priority processing in Settings; it can cost more.
- Local provider-usage totals show request and token counts, including failed requests, and can be cleared. They are not a bill.

Offline smart mode, By site category and Auto-group send no tab data. With a cloud engine or Ollama, a By task cleanup you run sends at most one request straight to that engine's own address (for Anthropic, one identical repeat without the thinking or effort setting if Anthropic rejects it with HTTP 400), with each eligible tab's title (up to 160 characters) and a short host/path hint. Tabs matched by your URL rules or recognised as social sites are not sent. Private (Incognito) windows send nothing, whatever engine is selected: By task uses Offline smart mode and By site category stays local. For web addresses the hint drops URL credentials, query strings and fragments and masks identifiers it recognises in the path; not every identifier is recognised. Page bodies are never included. Titles and paths can still contain sensitive text. In Settings, model lists and Test connection use the key currently typed, including an unsaved one, and send no tab data. Settings opens in a regular window, even from a private window's popup, so its model lists and Test connection are regular-window requests. Nothing is sent in the background. Ollama must run on your computer, and that server can itself run cloud models. See the privacy policy for the complete data contract.

The cloud engines are Anthropic Claude and OpenAI. The engines of earlier versions stand under Legacy engines in Settings and are kept for people who already use them; the privacy policy names each of them. Chrome asks for access to an engine's address only when you choose, save or test that engine; until you allow it, cleanups run on your device and send nothing. These names are trademarks of their owners, who have no connection with Foldnex.

The popup and settings page include a user-initiated Donate link to `https://magrathean.uk/donate/`. It opens in a separate tab. The extension does not process payment information.

## Store assets

`store-assets/screenshots` is the only source for the screenshots in the store. Upload its five 1280 × 800 files in this order:

1. `01-popup.png`: the popup before and after a cleanup
2. `02-grouping-engines.png`: the engine chooser and what each engine sends
3. `03-provider-settings.png`: the OpenAI form before a key is entered
4. `04-rules-and-memory.png`: Rules with example rules
5. `05-behaviour.png`: Behaviour, private windows and the last cleanup

They show version 2026.12.2, captured on 23 December 2026 in the light theme with made-up tabs. The groups in 01 come from Offline smart mode alone, with no rule saved; the rules in 04 are examples. `store-assets/manifest.json` records the version, date and origin of every picture. Take new pictures when a page changes before the submission.

The icon is `store-assets/store-icon-128.png`. The two promotional tiles, `small-promo-440x280.png` and `marquee-promo-1400x560.png`, are optional and date from the same day; the marquee shows the popup before a cleanup. See [Google's store-image guidance](https://developer.chrome.com/docs/webstore/images) for current requirements.

To make new pictures, capture the unpacked version that will be submitted, in a fresh profile with invented tabs. Keep the captures outside the repository and run the helpers, which need Pillow:

```sh
python3 scripts/compose-popup-screenshot.py POPUP_READY.png POPUP_RESULT.png CAPTURES/01-popup.png
python3 scripts/prepare-store-screenshots.py CAPTURES/*.png
```

The five numbered captures sort into the recorded order. The first script scales a tall popup down to fit the canvas. `scripts/render-promo-tiles.sh` renders both tiles from `store-assets/promo-src/`; the popup in the marquee is `popup.png`, a source file of its own.

Commit store pictures once per store submission, after they were reviewed, and only the finished 1280 × 800 files. Keep the source captures outside Git and record in `store-assets/manifest.json` how the pictures were made. Apply screenshot and listing changes through the Developer Dashboard.

## Single purpose

Foldnex has one narrow purpose: remove exact duplicate tabs and organise the remaining tabs in the current Chrome window into Chrome tab groups. The optional cloud or Ollama engine only decides those groups, and the optional Auto-group setting only adds newly opened or navigated tabs to existing groups.

## Permission justifications

- **tabs:** Reads URLs, titles, pin, active, sound, loading and split-view state, last use and position of tabs in the current window; closes conservative exact duplicates; and supplies the remaining tab IDs for grouping. Notes the IDs and address hashes of non-incognito tabs, once for those already open when Chrome or the extension starts and then as tabs are opened or navigated, to recognise new pages, restored tabs and tabs taken out of a group, and reads the tabs of a regular-window group the user names, renames or recolours. With Auto-group new tabs on, it reads the title and URL of an opened or navigated non-incognito tab and of the grouped tabs in its window, to match it to a group on the device. Foldnex does not request the browsing-history permission or read page bodies.
- **tabGroups:** Creates, names, colours, collapses and removes Chrome tab groups in the current window, watches group renames, and with Auto-group new tabs on adds an opened or navigated tab to an existing group in its window.
- **storage:** Stores provider credentials in trusted local extension storage; preferences, which may sync through Chrome; user URL rules and any legacy rule backup; exact grouping results (fingerprints, 6-hour reuse, at most 12); group-name memory (your renames for 90 days, at most 120 names); rename preferences (up to 100, no age limit); the engine chosen on this computer; diagnostics (the last run only) and content-free provider-usage totals. Session storage holds window plans, late-plan offers, how the last cleanup left a window's groups, the recent operations and tab and group-title bookkeeping until Chrome restarts or the extension is disabled, reloaded or updated.

The top-level `commands` manifest entry declares user-visible keyboard shortcuts; it is not a requested permission.

## Host permission justifications

All nine hosts are optional host permissions (`optional_host_permissions`): none is granted at install, and the install prompt names none. Foldnex calls `chrome.permissions.request` for one host, on the user's own click or choice, when that engine is chosen, confirmed, saved or tested, or its model list is refreshed, in Settings, the popup or the setup card; Chrome shows its own prompt. Without the grant nothing is sent to that host and a cleanup runs on the device.

These hosts are contacted only when the user runs a By task cleanup with that engine selected (at most one request for the window; for Anthropic one identical repeat without the thinking or effort setting after an HTTP 400 that rejects it), runs Test connection (two synthetic tabs) or when Settings loads the engine's model list (no tab data; with the key currently typed, even before Save). Nothing is sent in the background. Cloud engines always use their provider's own address; a saved override is ignored. Only the Ollama address can differ, and it must be on this device (`localhost`, `127.0.0.1` or `[::1]`). A saved address grants no further host permission; the extension does not request unrestricted URL access.

- `https://generativelanguage.googleapis.com/*`: Google Gemini models, connection test, and grouping.
- `https://api.openai.com/*`: OpenAI models, connection test, and grouping.
- `https://api.x.ai/*`: xAI models, connection test, and grouping.
- `https://api.groq.com/*`: Groq models, connection test, and grouping.
- `https://openrouter.ai/*`: OpenRouter models, connection test, and grouping.
- `https://api.deepseek.com/*`: DeepSeek models, connection test, and grouping.
- `https://api.cerebras.ai/*`: Cerebras models, connection test, and grouping.
- `https://api.anthropic.com/*`: Anthropic Claude models list, connection test, and grouping.
- `http://localhost:11434/*`: Ollama server on the user's device, for its model list, connection test and grouping. That server is the first hop and can itself run cloud models. Cleanup requests carry the model unload setting as Ollama's `keep_alive`.

## Privacy dashboard answers

### Data usage disclosures

Declare these data types:

- **Web history:** tab URLs of the current window are processed for duplicate detection and grouping; with a cloud engine or Ollama, a host/path hint of each sent tab goes to that engine when the user runs a cleanup. Address hashes of open tabs and of tabs taken out of a group are kept in session storage. With Auto-group on, an opened or navigated tab's URL is processed on the device.
- **Website content:** tab titles are processed for grouping; with a cloud engine or Ollama they go to that engine when the user runs a cleanup. Group names, which can contain title words, are stored locally in rules and name memory, and in rule files the user exports.
- **Authentication information:** optional API keys or bearer tokens supplied by the user (Anthropic's in the `x-api-key` header) are stored locally and sent only to the selected engine's own address (or the checked Ollama address), never through a redirect, for cleanups, connection tests and model lists. Settings uses the value currently typed, including an unsaved one.

What is sent and when: at most one request per By task cleanup with a cloud engine or Ollama (Anthropic only: one identical repeat without the thinking or effort setting if Anthropic rejects that setting with HTTP 400), holding a row number, title (control characters removed, at most 160 characters) and host/path hint (for web addresses no credentials, port, query, fragment or path parameters; identifiers it recognises replaced, not every identifier is recognised) for each eligible tab. Tabs matched by a URL rule or the Socials group are not sent. Private (Incognito) windows send nothing, whatever engine is selected: By task uses Offline smart mode and By site category stays local. No request when the window has fewer than two eligible tabs or fewer than two free group slots, or while a request for the unchanged window is still pending. Unless the user asks for a new plan, no request either when its late answer is waiting, when the user has moved tabs between the groups of the last cleanup, when a saved result for the unchanged window can be reused, or when at most 10% of its tabs are new or changed since the last model plan. A failed or discarded request can be retried on a later click. A late reply that still matches the window is stored in session storage and offered; it is applied only by the user. Test connection sends two synthetic tabs. Model lists send no tab data. Offline smart mode, By site category, Auto-group, popup opening, tab events and browser start send nothing. Incognito cleanups reuse and store no results.

What is stored and how it is removed: credentials in `chrome.storage.local` (removed by **Remove saved key**, or by clearing the field and saving); preferences, including model IDs and an Ollama address, in `chrome.storage.sync`; rules, exact results, name memory and rename preferences in `chrome.storage.local` (removed by **Clear all rules and memory**; results expire after 6 hours, name memory after 90 days, rename preferences have no age limit); diagnostics (the time, engine, counts and fixed codes of the last run, **Clear last run**); provider-usage totals, including failed requests (**Clear provider usage**); window plans, offers, how the last cleanup left the groups, tab bookkeeping, and the running operation with the recent outcome of up to eight regular windows (kind, start and end time, outcome, counts and the provider contacted; **Clear last run** removes the finished ones) in `chrome.storage.session` (cleared when Chrome restarts or the extension is disabled, reloaded or updated). Fingerprints hash normalised titles and sanitised URLs; raw titles and URLs are not stored in them. Group names and rule patterns are stored as text and can contain meaningful tab context. Uninstalling removes the extension's storage in that Chrome profile; exported rule files and copies held by providers are separate.

The first-run setup choice (`setupChoice`), Priority processing (`openaiPriority`), Auto-group (`autoGroupNewTabs`), the Ollama unload setting (`modelUnloadAfter`), the yes/no marker for a retired OpenAI address (`openaiAddressNotice`) and the engine chosen on this computer (`foldnex_engine_here_v1`, local) are preferences and add no data type. An engine that Chrome Sync brings from another computer sends nothing here until the user confirms it. The setup card's Cloud choice only checks locally whether a key is saved; it never displays, syncs or sends it. 2.1.0 moves a saved Nano choice to Offline smart mode and tries to delete the stored per-tab labels and the removed Nano and Cloud economy settings when its settings load, retrying a failed removal later.

There are no content scripts or page-body reads. Do not interpret URL sanitisation as removing all personal data.

### Required certifications

Before certifying, verify that the submitted package and actual handling satisfy the current dashboard statements. The intended commitments are:

- data is used only to provide and improve the user-facing tab-organisation feature;
- data is not sold or transferred for advertising, creditworthiness, or unrelated purposes;
- data is not used for personalised advertising;
- the extension has no publisher-operated tab-data relay; optional providers apply their own processing policies; and
- the privacy policy accurately describes local and optional cloud processing.

### Remote code

Answer **No**. Foldnex packages all executable JavaScript in the extension. Network responses are model lists or grouping data parsed as data; they are not executed as code.

## Reviewer instructions

No account or API key is required for the main path.

1. Load the extension in a fresh profile (no rules or renamed groups) and open a small window of ordinary tabs: at least two unpinned tabs besides the duplicates, two copies of the same exact URL, plus X or Reddit.
2. Open Foldnex. The first open shows a setup card below the main button, **Optional: choose an engine**. Choose **Offline smart mode**, which needs no key. The card never blocks **Clean up and group**.
3. Leave **By task** selected, or select **By site category**.
4. Select **Which tabs will close** to see the duplicate listed, then **Clean up and group**. Confirm one exact duplicate is removed and the remaining tabs form named Chrome tab groups.
5. With **By site category**, confirm X and Reddit are grouped under **Socials**.
6. Select **Ungroup this window** to remove the groups. It does not reopen the closed duplicate or restore the original tab order.
7. Open **Rules and settings** to inspect engines, rules, diagnostics and behaviour settings.

Cloud providers are optional and require reviewer-supplied credentials. Choosing **Cloud AI** in the setup card without a saved key opens Settings with OpenAI shown as a draft and keeps the current engine until a key is saved. Entering a key in Settings loads that provider's model list with it. With a key and a compatible model, **Test connection** sends one grouping request for two synthetic tabs; a cleanup on a window with two or more unlocked tabs sends one request (for Anthropic, one identical repeat without the thinking or effort setting if it answers HTTP 400 to that setting), and once that plan has been applied a second cleanup on the unchanged window sends none (see **Provider request usage since last cleared** in Engines). A new OpenAI setup uses the default tier; turning on **Priority processing** requests the priority tier. For every engine, choosing it, **Save provider** or **Test connection** shows Chrome's prompt for that engine's host; declining it leaves cleanups local, with the popup showing **Access needed**.

## Package and submission checklist

Steps 1–6 prepare a candidate archive.

1. Run `npm test`, `npm run check`, `git diff --check --merge-base origin/main` and `node scripts/browser-check.mjs`, which needs Chrome for Testing.
2. When the meaning of the privacy policy or the terms changed, set the effective date and version at the top of that document. Read both dates again before each submission. The effective date is the day of the submission: the archive is fixed by its tag, and Chrome publishes it on approval, which can be a later day. The version beside the date tells people from which version the text applies. The Magrathean website publishes its own copies of the privacy policy and the terms, so give both copies the same text when the version is published.
3. Check out the tag of the version and run `npm run package:store`. It refuses uncommitted changes and any other commit. Before the tag exists, `npm run package:store -- --trial` builds a trial archive with the short commit in its name; never submit that one.
4. Confirm `dist/foldnex-<manifest-version>.zip` passes ZIP integrity checks and its runtime file list matches `scripts/package-store.sh`, including Foldnex's own `LICENSE` and the font and word-table licences. The `.sha256` file and the archive's comment (`unzip -z`) name the commit it was made from; record both with the submission. ZIP integrity does not establish browser acceptance.
5. Load the ZIP's extracted contents as an unpacked extension and exercise the reviewer path in a current Chrome release, including Chrome's prompt for an engine's host. Open the popup once from the toolbar icon in a normal Chrome window and choose an engine there once, because Chrome's question about access does not appear in the automatic check. On a Mac, also try the shortcut Control+Shift+G.
6. Compare the listing copy and the pictures in `store-assets/screenshots` with the package, and update the listing's description and screenshots in the dashboard. Paste the description and the other texts from this file and replace the pictures: on 22 December 2026 the store still showed an older description, which said that Auto-group sends the title and address hint of new tabs to the cloud provider and advertised Chrome Gemini Nano, background preparation and Cloud economy. All of that ended with 2.1.0.
7. In the existing item's Developer Dashboard, inspect Package and Status before uploading. Keep the current listing, privacy and distribution settings unless the candidate requires a factual correction. Submit for mandatory review with publication on approval when authorised.
8. Make the GitHub release for the version's tag, after the separate approval it needs. Version 2026.12.1 has a tag but no release, so the releases page still shows 2026.12.0 as the latest.

### Chrome Web Store API v2 with a service account

The dashboard remains necessary for listing, privacy, distribution and account setup. For an existing item, API v2 can upload a ZIP and submit it for review. Enable the Chrome Web Store API in the Google Cloud project and link the service account to the publisher account in the Developer Dashboard's **Account** settings. Follow Google's [service-account setup](https://developer.chrome.com/docs/webstore/service-accounts) and [API guide](https://developer.chrome.com/docs/webstore/using-api).

Prefer keyless service-account impersonation when available. An authorized identity with the Service Account Token Creator role can obtain an access token with:

```sh
gcloud auth print-access-token \
  --impersonate-service-account=SERVICE_ACCOUNT_EMAIL \
  --scopes=https://www.googleapis.com/auth/chromewebstore
```

Keep the resulting bearer token out of logs, source, screenshots and committed files. If using a service-account key instead, keep it outside the repository in protected credential storage and mint a token with the same scope using Google's authentication libraries. No publisher IDs, service-account identities or credential paths belong in this public guide.

Use `Authorization: Bearer ACCESS_TOKEN` for these requests, replacing the placeholders with the authorized publisher and item identifiers:

1. **Read state.** `GET https://chromewebstore.googleapis.com/v2/publishers/PUBLISHER_ID/items/EXTENSION_ID:fetchStatus` reports published and submitted revisions. Inspect the signed-in Package and Status pages for any unsubmitted draft before replacing an upload. Preserve unrelated work. Confirm target version and the archived ZIP digest before upload.
2. **Upload.** `POST https://chromewebstore.googleapis.com/upload/v2/publishers/PUBLISHER_ID/items/EXTENSION_ID:upload` with `Content-Type: application/zip` and the archived ZIP's bytes. Wait for `uploadState` or, for an asynchronous upload, `lastAsyncUploadState` to report `SUCCEEDED`. Reconcile status after a lost response before retrying. See the [upload reference](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/media/upload).
3. **Submit for mandatory Google review.** `POST https://chromewebstore.googleapis.com/v2/publishers/PUBLISHER_ID/items/EXTENSION_ID:publish` with `Content-Type: application/json` and `{"publishType":"DEFAULT_PUBLISH","skipReview":false,"blockOnWarnings":true}` queues publication on approval. Use `STAGED_PUBLISH` only when release authority or an item limitation requires a separate publish action. The dashboard equivalent is **Submit for review**, with publication on approval selected. See the [publish reference](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/publish).
4. **Read back.** `PENDING_REVIEW` means submitted. After approval, confirm the published version using `:fetchStatus` or the dashboard, the anonymous UK listing and the public CRX update response. Record the submitted ZIP SHA-256 separately from the Google-served CRX SHA-256.
5. **Recover.** Use `POST :cancelSubmission` with an empty body, or the dashboard's **Cancel review**, only for the confirmed candidate. After publication, inspect the draft/submitted state before any rollback because rollback discards pending submissions. Use `POST :rollback` for the confirmed previous public CRX with `targetCrxVersion`, a higher `newVersion`, a `rollbackReason` and `validateOnly: true` first. Run the resulting rollback only after checking storage compatibility and the previous version's behaviour. Read back the actual rollback version. See [Store rollback](https://developer.chrome.com/docs/webstore/rollback) and the [rollback API](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/rollback).

Keep access tokens in the authenticated process or feed the authorization header to curl through standard input. Use bounded status checks and save a redacted receipt for asynchronous review.

The published item links to the repository policy. The Magrathean site maintains separate privacy and terms pages. Until a new version is published, people read these pages with the version before it, so a page must be true of both or name the version it speaks of. Verify any replacement policy URL before changing it in the dashboard.

The existing [Terms](../legal/terms.md) contain legal and distribution statements. Keep their factual descriptions aligned with the submitted package and preserve the licence grants and other legal provisions. See [Licensing](../legal/licensing.md) and [Privacy](../legal/privacy.md).
