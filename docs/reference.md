# Reference

Operating detail moved out of the README: engines and provider rules, installing from source, everyday use, settings, the privacy boundaries, packaging and a map of the source. The [user guide](user-guide.md) covers setup and troubleshooting, and the [product contract](architecture/product.md) is the behavioural source of truth.

## What a cleanup does

- Removes duplicate ordinary web pages in the current window. It keeps pinned and audible tabs, the active tab and tabs in a split view, and checks for a matching live copy before each removal.
- Compares the whole address, including the part after `#`, and the title without a leading unread count. HTTP and HTTPS stay distinct.
- A short allowlist of stateless Chrome pages, including extensions, downloads, history, and bookmarks, may also be deduplicated by exact URL.
- Leaves pinned tabs and browser-internal, extension, and developer-tool pages outside grouping.
- Offers **By task**, which uses page titles and short site hints, and **By site category**, a deterministic local taxonomy.
- Applies explicit URL rules and Socials first and does not send their tabs to a model. Private windows do not read saved rules.
- Remembers your group renames, reuses the result for an unchanged window and leaves tabs there that you moved between its groups.
- Supports popup, toolbar, and keyboard-command workflows for the current Chrome window, and optionally files new tabs into matching groups (**Auto-group new tabs**).

Each cleanup operates on one window at a time. Private (Incognito) windows send nothing, whatever engine is selected: By task uses Offline smart mode and By site category stays local.

## Grouping choices

**By task** groups tabs by purpose. Foldnex's own result uses at most ten groups, counting rule, Socials and Review Later groups; rule and Socials groups are always kept, and when slots run out some tabs stay ungrouped. With a cloud engine or Ollama the model plans the window in one request; with Offline smart mode, or when no usable model answer is available in time, the local engine does. Tabs that fit no group go to **Review Later**. Model names are checked locally and a rejected one takes a local name; your own renames are kept as typed (up to 30 characters).

**By site category** uses the address only and makes no model request. The taxonomy covers common services such as Socials, Email, AI, Code, media, work, commerce, and personal administration. When a category becomes crowded, a service with three or more tabs gets a group of its own and the smaller ones stay together. Explicit user rules still take precedence.

## Engines

| Engine | Processing | Credentials |
| --- | --- | --- |
| Offline smart mode (default) | Local engine on this device | None |
| Anthropic · Claude | Anthropic Messages API | User API key |
| Cerebras | Cerebras API | User API key |
| DeepSeek | DeepSeek OpenAI-compatible API | User API key |
| Google Gemini | Google Gemini API | User API key |
| Groq | Groq OpenAI-compatible API | User API key |
| OpenAI | OpenAI chat completions | User API key or bearer token |
| OpenRouter | OpenRouter routing API | User API key where required |
| xAI · Grok | xAI API | User API key |
| Ollama | Server on this computer; `http://localhost:11434` by default | Optional |

Model catalogues are fetched from the provider and shown in a dropdown, with a **Custom model** option. Settings fetches the catalogue when it opens on a provider, when you finish editing a credential, after Save and after a successful connection test, using the key currently typed even before Save; it sends no tab data. Without a key it asks only OpenRouter and Ollama. A listed model can still fail a cleanup. Cleanups request the lowest reasoning effort Foldnex offers for the model.

Every provider host is an optional permission: Chrome asks for it when you choose, save or test the engine, and without it a cleanup runs locally and sends nothing. Access granted to an earlier version stays. Choosing another engine does not remove the grant; remove it at `chrome://extensions` if you want to. Anthropic requests carry the `anthropic-dangerous-direct-browser-access` header that Anthropic requires for requests from a browser origin; the key is sent only in `x-api-key` to the fixed address.

Cloud engines always use their provider's own address; a saved address override is ignored. Provider requests do not follow redirects. The Ollama address can be changed in Settings to another address or port of this computer (`localhost`, `127.0.0.1` or `[::1]`), without credentials (any `@`), a query or a fragment; any other address, a server on another computer included, is not used and cleanups run locally. Start Ollama with `OLLAMA_ORIGINS=chrome-extension://*`, or it refuses the extension. The Ollama server on this computer is the first hop: it can itself run cloud models.

## Install from source

Foldnex has no transpilation step and no runtime package dependencies.

1. Download or clone the repository.
2. Open `chrome://extensions` in Chrome.
3. Enable **Developer mode**.
4. Choose **Load unpacked** and select the directory containing `manifest.json`.
5. After source changes, use **Reload** on the Foldnex extension card.

The manifest declares Chrome 120 as the minimum Chrome version. Store listing and submission material is maintained separately in [Chrome Web Store preparation](development/chromewebstore.md). A store listing or its availability is not implied by this source installation path.

## Use Foldnex

- The first time you open the popup a setup card asks how Foldnex should sort your tabs: **Cloud AI** or **Offline smart mode**, or **Keep Ollama** when Ollama is already your engine. **Cloud AI** uses an engine you already saved a key for, or opens the OpenAI form in Settings so you can add one; your current engine stays in use until a key is saved. The card never blocks a cleanup.
- Open the popup and choose **Clean up and group**, or use the suggested shortcut `Alt+G` (Windows, Linux) or `Control+Shift+G` (macOS) while Chrome is focused. `Alt+U` or `Command+Shift+U` ungroups the current window. Check current assignments at `chrome://extensions/shortcuts`.
- Choose **By task** or **By site category**.
- A cloud engine that Chrome Sync brings from another computer is used here only after you confirm it.
- In Behaviour settings, enable direct toolbar execution, **Auto-group new tabs**, or collapsed groups.

**Ungroup this window** removes groups; it does not restore duplicate tabs that were closed.

The popup reports groups placed (new or kept), duplicates removed, tabs added by plan upkeep, a waiting late plan and any offline fallback. Settings keeps privacy-safe diagnostics of the last run (engine, source, outcome, tab and group counts, tokens, latency, quality flags) and separate provider-request totals.

## Configure providers and rules

Open **Rules and settings** from the popup or the extension Options action. Select an engine, enter a provider credential when needed, select a model or choose **Custom model**, and save. **Test connection**, beside the API-key field, sends one grouping request for two synthetic tabs with the key currently typed and does not send the current window. Settings opens in a regular window, even from a private window's popup, so its model lists and Test connection are regular-window requests. OpenAI defaults to `gpt-6-luna`; its **Priority processing** setting sends `service_tier: "priority"` when on and `service_tier: "default"` when off. A new configuration offers Standard before its first credentials are saved. An older configuration with an absent preference retains Priority. The provider determines the returned tier and billing. Ollama also has **Model memory**, sent to Ollama as `keep_alive`.

API keys and bearer tokens are stored in `chrome.storage.local`, restricted to trusted extension contexts. Legacy Sync credentials are moved to local storage on settings load without overwriting newer or explicitly cleared values. Non-secret preferences may use `chrome.storage.sync`. Explicit URL rules can be searched, added, edited, exported, imported, removed, or cleared, and a removal or import can be undone; a pattern is a hostname with an optional path, covers every host below it with `*.` in front, is case-insensitive, uses `*` as the only wildcard in its path, and is limited to 200 characters. Exports are browser downloads you delete separately. **Clear all rules and memory** also clears exact results, name memory and rename preferences. **Remove saved key** under **Saved keys** removes a stored credential. **Clear last run** and **Clear provider usage** are separate.

## Privacy boundaries

Foldnex does not use content scripts and does not read page bodies, cookies, keystrokes, or form submissions. With a cloud engine or Ollama and By task, a cleanup you run sends at most one request for the current window (Anthropic only: a second, identical request without the thinking or effort setting after an HTTP 400 that rejects it): each eligible tab's title (up to 160 characters) and a host/path hint, which for web addresses has no query string, fragment or credentials and masks the identifiers that Foldnex recognises. Rule and Socials tabs are not sent, and private (Incognito) windows send nothing, whatever engine is selected: By task uses Offline smart mode and By site category stays local. A window with a current applied plan, or with at most 10% new or changed tabs since the last model plan, sends nothing. Credentials go only to their provider's own address (or the checked Ollama address), never through a redirect, and Settings uses the key currently typed, even before Save, to list models and test. Titles and paths can still contain sensitive information. Offline smart mode, By site category, Auto-group and the background send nothing.

Foldnex stores rules, group-name memory (your renames for 90 days), rename preferences (no age limit, learned from any regular-window group you rename) and six-hour exact results in `chrome.storage.local`, matching tabs by fingerprints rather than raw titles or URLs, although group names and rule patterns can reflect what the tabs are about. Provider usage counts every request started, including failed ones, unless Chrome's storage fails or does not answer in time. Window plans, late-plan offers, the recent operations and tab bookkeeping (kept even with Auto-group off) live in session storage until Chrome restarts or the extension reloads. Private-window cleanups save no results from the private window.

Read [privacy](legal/privacy.md) for the full data contract and [terms](legal/terms.md) for the usage terms.

## Development and verification

From the repository root, follow the [development workflow](../.github/CONTRIBUTING.md#development) in the contributor guide:

```sh
npm test
npm run check
git diff --check --merge-base origin/main
node scripts/browser-check.mjs   # the real popup in Chrome for Testing
```

The last command loads the unpacked extension into a throwaway profile with made-up pages and runs a cleanup, a second one and Ungroup from the real popup. It needs Chrome for Testing or Chromium (`--chrome <path>`), because branded Chrome ignores `--load-extension`.

To create the source-defined Chrome Web Store archive and checksum:

```sh
npm run package:store
```

The package script takes the committed files of the listed runtime set, never the working folder. It stops when there are uncommitted changes or when the commit is not the tag named after the manifest version. It writes `dist/foldnex-<version>.zip`, tests the archive, and writes a `.sha256` file that also names the commit. `npm run package:store -- --trial` builds from the present commit and adds the short commit to the file name. The archive holds Foldnex's `LICENSE` and the bundled font and word-table licences, but not documentation or store artwork. What the browser check does not cover, above all settings, shortcuts, permission prompts and live providers, still needs checking by hand in Chrome.

## Repository map

```text
manifest.json                 Manifest, permissions, optional hosts, options and commands
background.js                 Service worker: messages, shortcuts, tab events, one operation at a time
popup.*                       The popup
options/*                     Settings: engines, rules and behaviour
tokens.css                    Colours, type and controls that the popup and Settings share

A cleanup
src/grouper.js                A cleanup from start to end, and Ungroup
src/duplicates.js             Which copies close, and closing them
src/strip.js                  Reads and changes the window's tab groups
src/late-plan.js              Late requests, the offers they become, and Apply
src/locked-groups.js          Rule and Socials groups and which tabs they own
src/run-scope.js              Engine, strategy and cache scope from the settings
src/click-budget.js           The click's deadline
src/window-memory.js          Names, plan and strip remembered between cleanups
src/run-record.js             The record of the last run

Groups and names
src/planner.js                Validates a model plan; names and assembles the groups of any plan
src/group-policy.js           Group colours, the limit of ten, vague and regional names, quality check
src/label-vocabulary.js       Category vocabulary used for local names
src/local-engine.js           Local clustering engine and new-tab attach
src/embedder.js               Reader for the packaged word-embedding table
src/site-clusterer.js         Deterministic site-category grouping
src/background-classifier.js  Auto-group new tabs (local attach)
src/group-state.js            Tells Foldnex's own group changes from the person's

Engines and storage
src/ai-engine.js              Provider catalogue, host access, model lists and the plan request
src/settings.js               Settings and key storage, moves from earlier versions, engine of this computer
src/cache-engine.js           Address clean-up, rules, exact results, name memory, plans and offers
src/provider-usage.js         Content-free provider request totals

What the person sees
src/operation-state.js        The running operation and each window's recent outcome
src/toolbar.js                Badges and toolbar titles
src/result-text.js            The one text for the result of a cleanup, Apply or Ungroup
src/effective-behaviour.js    What Settings says about switches and the last run
src/run-quality.js            Fixed quality codes and their descriptions
src/shortcuts.js              Shortcuts as Chrome has assigned them
src/debug-trace.js            Phase timings for unpacked development installs

models/potion-base-4M.*       Packaged word-embedding table, licence and checksums
scripts/                      Packaging, browser check and artwork
docs/architecture/product.md  Behavioural product contract
docs/architecture/design.md   Maintained visual-system reference
docs/development/chromewebstore.md  Store metadata and reviewer material
```
