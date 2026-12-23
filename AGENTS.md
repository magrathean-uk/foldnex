# Foldnex

Foldnex is a Manifest V3 Chrome extension that closes exact duplicate tabs and sorts the rest of the current window into named tab groups. Grouping runs on the device by default; a cloud model or Ollama is optional and uses the person's own key. It ships through the Chrome Web Store.

The runtime is plain JavaScript modules, HTML and CSS. There is no dependency to install, no build step and no linter. The tests use Node's built-in runner.

## Layout

| Path | What it holds |
| --- | --- |
| `manifest.json` | Permissions, provider hosts, shortcuts and the version |
| `background.js` | Service worker: messages, shortcuts, badge, one cleanup at a time |
| `popup.*`, `options/` | The popup and the Settings page; `tokens.css` holds the styles they share |
| `src/grouper.js` | A cleanup from start to end: opens the window, chooses the groups, places, stores and records them; Ungroup |
| `src/duplicates.js` | Which copies close, and closing them |
| `src/strip.js` | Reads and changes tab groups |
| `src/late-plan.js`, `src/click-budget.js` | Late requests, offers and Apply; the click's deadline |
| `src/locked-groups.js`, `src/run-scope.js` | Rule and Socials groups and their owners; engine, strategy and cache scope from the settings |
| `src/window-memory.js`, `src/run-record.js` | Names, plan and strip remembered between cleanups; the record of the last run |
| `src/planner.js`, `src/group-policy.js`, `src/label-vocabulary.js` | Validation of a plan and group names; colours, the limit of ten and the quality check |
| `src/local-engine.js`, `src/embedder.js`, `src/site-clusterer.js` | Grouping on the device |
| `src/ai-engine.js` | Provider list, model lists and the one plan request |
| `src/cache-engine.js` | URL rules, stored results, remembered names, plans and offers |
| `src/background-classifier.js`, `src/group-state.js` | Auto-group for new tabs, and telling Foldnex's own group changes from the person's |
| `src/settings.js`, `src/operation-state.js` | Settings and key storage, and the state of the running operation |
| `src/result-text.js`, `src/toolbar.js` | The text of a result in the popup, and the badges |
| `test/` | Node tests with a mocked `chrome` object |
| `eval/` | Quality measurements on synthetic windows. It is not shipped; `eval/README.md` lists what the tests need |
| `models/` | The packaged word table for the local engine |
| `store-assets/`, `scripts/` | Store artwork, and the scripts for packaging, artwork and the browser check |

`docs/architecture/product.md` is the contract for behaviour: read the section you are about to change, and change the text with the code. `docs/architecture/design.md` is the authority for how the pages look. `docs/reference.md` maps the source in more detail.

## Commands

Run these from the repository root with Node 22 or newer.

```sh
node --test test/duplicate-safety.test.js   # one file: choose the one closest to the change
node --test                                 # every test
npm run check                               # syntax of every script that ships
git diff --check --merge-base origin/main   # whitespace and conflict markers, committed work included
node scripts/browser-check.mjs              # the real popup, in Chrome for Testing (--chrome <path>)
```

To run the extension, open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and select the repository root. Reload it there after an edit. Use a disposable profile with sample tabs, because a cleanup closes tabs and nothing reopens them.

The tests replace `chrome` with a mock, so a pass says nothing about what Chrome does or shows. For a change to a page, a shortcut or tab handling, run the browser check, which covers a cleanup, a second one, Ungroup and the width of the pages, and look at the rest in Chrome, or say that nobody has. Two faults in 2026.12.1 passed every test: `setTimeout` called as a method of another object, which Chrome refuses, and a popup width in `vw`, which collapses the popup. Look at the popup from the toolbar icon, not in a tab, because only the real one shows its true width.

## What must stay true

**Closing a tab destroys work.** A page can hold a half-written form that no address shows.

- Close a tab only after proving, immediately before the close, that a different tab in the same window has the same identity, which `findDuplicateTabs` in `src/duplicates.js` defines: the whole address and the title. Check again for each tab, because the window can change between two closes.
- Never close a pinned, audible or active tab, or one in a split view. When the proof is ambiguous, keep both tabs: an extra tab is a nuisance and a lost one is not recoverable.
- The popup's count and the cleanup both choose with that function. Keep it that way, or the popup promises something else than the cleanup does.
- A change to duplicate handling needs tests for a second window, for a private window and for a tab that changes or disappears halfway.

**Local means local.** People choose the offline engine because nothing leaves the browser.

- Offline smart mode, By site category, Auto-group and private windows make no network request, and neither does opening the popup.
- A cloud cleanup sends at most one request with tab titles and a short host and path hint. Anthropic alone gets it a second time, without the thinking or effort setting, after an HTTP 400 that rejects that setting. Never send a full address: query strings and fragments carry tokens and names. Tabs that match a rule or a social site are never sent.
- Page titles and model answers are untrusted text, because any website can write a title. Pass titles as data, validate every identifier and name that comes back in `src/planner.js`, and write them to the page with `textContent`.
- Provider keys stay in `chrome.storage.local`, which is restricted to the extension's own pages and worker. Keep them out of synced settings, exports, logs and error messages.
- Private windows read no rules and store nothing.

**Results are reported as Chrome confirmed them.** Chrome can refuse a close or a grouping, for example while a tab is being dragged. Show a partial result as partial, and never store an unfinished plan as applied.

**The service worker can stop at any moment.** Keep state that must survive in `chrome.storage`, not in a module variable, and make a repeated or interrupted run safe. Private windows are the exception: their state stays in memory.

**Permissions match what the code uses.** A new permission or required host makes Chrome disable the extension for everyone who has it until they accept again. Prefer an optional permission that is requested at the click that needs it.

**Published text matches the code.** The privacy policy, the store text and the README make promises about data and about closing tabs. A change that alters one of those facts corrects the text in the same pull request, also in `docs/legal/`. `scripts/package-store.sh` lists every file that ships, so add a new runtime file there as well.

## Fixtures and measurements

- Use invented titles and addresses in tests, fixtures, screenshots and reports. This repository is public, and a real browsing session identifies a person.
- `node eval/check.mjs` validates the evaluation data without a network. `eval/run-provider.mjs`, `eval/run-engine.mjs` and `eval/run-upkeep-plans.mjs` call paid models unless they are given `--stub` or `--dry-run`: `eval/README.md` says which option each one has.

## What needs separate approval

- Changing the version in `manifest.json` and `package.json`, tagging, and making a GitHub release. Versions are `YYYY.MM.N`. The same number stands in both files, in the footers of `popup.html` and `options/options.html`, in `docs/architecture/product.md`, `docs/architecture/design.md`, `docs/development/chromewebstore.md` and `.github/SUPPORT.md`, and as a heading in `CHANGELOG.md`.
- `npm run package:store` for a release, and any upload or submission to the Chrome Web Store. `docs/development/chromewebstore.md` describes the steps.
- A new or wider permission or host, because of its effect on existing users.
- `LICENSE`, any change to `docs/legal/` that is more than a correction of a fact, and anything that spends money.

Submitted, approved and published are three different states. Say which one was checked.

## Where things are recorded

- Decisions about behaviour: `docs/architecture/product.md`. Changes that a user would notice: `CHANGELOG.md`.
- Open work: GitHub issues. Do not put credentials, account details or private operating notes in this repository.
- Historical, not instructions: `docs/development/archive/`, `docs/development/grouping-fix-plan.md` and `.impeccable/design.json`.

## Done means

- The behaviour asked for works, and a test fails without the change where a test can show it.
- The closest test file passes, then `node --test`, `npm run check` and `git diff --check --merge-base origin/main`. After a change to a page, the worker or tab handling, `node scripts/browser-check.mjs` passes too.
- The documents that state the changed fact are updated.
- The hand-over says which checks ran, and what was not checked in Chrome or against a live provider.
