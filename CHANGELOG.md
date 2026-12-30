# Changelog

This changelog summarises source changes. A version entry does not establish Chrome Web Store approval or public availability.

## 2026.12.3

Prepared on 30 December 2026 with corrections found after 2026.12.2. No permission is added, and the installation asks for nothing new.

### Closing duplicates

- When Chrome briefly cannot say whether a duplicate tab has closed, the cleanup no longer counts it as closed, and it closes no further copy of that page.
- When a duplicate stays open after all, only the tabs that Foldnex moved into its group leave it again, and not one that you have moved since.

### Groups

- A tab or a group that you move to another window while **Ungroup** or a cleanup is at work stays as it is there. Before, the tab could be taken out of its group in the new window, and a new tab could follow a group into it.
- By site category keeps both halves of a split view in the group of a rule or Socials when one half belongs there, as By task does. Before, the active half decided.
- By site category keeps each Review Later group grey when there are several, and puts the source view of a social page in Socials.
- **Auto-group new tabs** checks a group again just before a new tab joins it. Before, a tab could join a group that it no longer fitted because its name or pages had just changed, or a group in the window that you had just moved the tab to.
- A late grouping that you apply takes the colour and spelling that your rules have at that moment.
- A new tab that Chrome cannot read for a moment is no longer forgotten: it is read again, or reported as not added and tried by the next cleanup.
- A name you give a group just after Chrome refused Foldnex the same name is remembered as yours.
- Closing a window while its cleanup is running stops the cleanup at once: a request not yet sent is not sent, one under way is stopped, and another window can be cleaned up without waiting.

### Engines

- New Anthropic setups default to Claude Sonnet 5.6 at low effort instead of Claude Opus 5.5. Measured on 26 December 2026 through Foldnex's own request code, it scored 0.90 on the twelve evaluation windows against 0.82 for Claude Sonnet 5.5 with thinking off, at about 1.5 US cents per window against 1.1. It always thinks, so it answers later: 4.8 seconds at the median against 2.4. In 5 of 24 requests, 3 of them on windows of 54 to 66 tabs, the answer came after a click stops waiting (1 of 24 with Sonnet 5.5): the tabs are then grouped on this device and the plan is offered with **Apply**. A saved model is not changed.
- Google Gemini, xAI, Groq, OpenRouter, DeepSeek and Cerebras are fully supported engines and stand with OpenAI and Anthropic, in name order, in Settings and in the popup. Saved choices and keys are kept. When several engines have a saved key and neither the current engine nor OpenAI does, **Cloud AI** now takes the first of them by name.
- New setups start with current, stable models: Google Gemini 3.5 Flash-Lite instead of a moving name, Grok 4.7 instead of 4.6, GPT-OSS 120B on Groq instead of a model that Groq calls a preview, and Gemini 3.5 Flash-Lite instead of 2.5 on OpenRouter. A saved model is not changed.
- Gemini 4 models and Gemini Helium are asked for little thinking, as the Gemini 3 models are. Before, they thought at their own high default, which could outlast the 30-second limit.
- Claude Sonnet 5.6 can fall back to another Claude model on a refusal, as Sonnet 5.5 does.
- The first DeepSeek cleanup after the update asks DeepSeek again, also for a window that has not changed, because its requests go to the address that DeepSeek documents now.
- A key that a provider repeats in an error message is removed from that message.
- When xAI rejects a wrong API key, the popup and Settings say so. xAI reports it as an invalid request, and Foldnex repeated that.
- When OpenRouter reports a rate limit, used-up credit or another failure inside an answer that looks successful, the popup and Settings name that reason. Before, they said only that the engine failed.
- When Google refuses access to Gemini (HTTP 403), Settings says to check the key, its permissions and the billing of the account. Before, it named only the model.
- OpenAI stays chosen when an old server address that could not be removed is still stored.
- A saved Gemini 2.5 Flash or 2.5 Pro is asked with a thinking level instead of a token budget, because Google answers both with a Gemini 3 model since 1 December 2026. The saved model is not changed.
- A cleanup with a cloud engine no longer holds its window when Chrome's storage does not answer while Foldnex counts the request or notes a rejected answer format. When two windows meet such a rejection at the same time, both are remembered.

### Rules

- Rules whose group names differ only in upper and lower case make one group, spelled as in the rule saved last. Before, each spelling took one of the ten places.
- **Rules** also finds overlaps between patterns that meet only on some pages, such as `docs.example/*/edit` and `docs.example/team/*`, or a site and a nearer site below it. The list, Settings and the guide say which rule wins: the exact site, then the nearer site, then the longer pattern.
- When Chrome refuses to clear or export the rules, Settings says so. Before, nothing happened.
- When a rule changed in another Settings page while Settings asked whether to replace it, the answer no longer overwrites the newer rule. Settings asks again with what is saved now, for a rule you type and for an imported file.
- An exported rules file that is restored after a clear keeps which of two overlapping rules wins. A file that names no confidence no longer turns on a rule that was inactive.
- **Remove** on a damaged rule record removes that record only. A rule change that Chrome saved is no longer reported as failed when Chrome cannot clear the cached results, and an import at the limit of 300 rules counts changed colours only for the rules it added.

### Popup, toolbar and Settings

- **Clear last run** in Settings stays cleared when a late answer ends at the same moment, and the popup keeps the results of the eight windows that were worked on last.
- The list of groups in an open popup follows tabs that join, leave or change a group, and a tab event makes Foldnex look again only at the late grouping of its own window.
- In forced colours (high contrast), the selected strategy and the selected cover of a rule are filled, in the popup and in Settings. Before, nothing showed which one was chosen.
- When Chrome refuses part of a choice, Settings shows the engine that cleanups really use, or none when that cannot be read. When it refuses a choice in the popup, the popup shows the saved one again; before, its button could stay off.
- Choosing another engine ends the loading of the model list before it, and allowing access loads a list once.
- A connection test result goes when Chrome Sync changes **Priority processing**, because it described the other setting.
- What is said about a late grouping follows what it does: **WAIT** also stands on the icon after a cleanup that Chrome refused in part, Settings no longer calls an answered request still running, a grouping that could not be looked up is not called failed, and **Apply** is only promised again while the grouping still waits.
- A repeated cleanup of an unchanged window again says how many tabs are left ungrouped because no group is free. Before, only the first cleanup said so.
- When Chrome refuses some or all groups, the popup says how many tabs are left ungrouped, and Settings no longer counts tabs that are still in their earlier group. After an engine failure, it and Settings no longer say that the tabs were grouped on this device when Chrome refused that too.
- When Chrome refuses a new name or colour for a group that already has a name, the popup says that the group could not be updated. Before, it said that the group had no name.

## 2026.12.2

Prepared on 23 December 2026 with the corrections from the December 2026 review. No permission is added. Access to the engines' addresses is no longer part of the installation: Chrome asks when you choose an engine, and access you already gave stays.

### Closing duplicates

- A duplicate closes only when address and title are the same, including the part after `#`. Tabs in a split view stay open too.
- Before a click the popup lists the title and site of the tabs that will close, and counts again while pages load.
- A page that asks before it closes stays open and no longer blocks the cleanup; the popup says so, also when it is opened again.
- When the copy that closes is in a group and the kept one is not, the kept tab takes its place in the group.

### Groups

- A cleanup keeps a group that already fits, collapsed or open as you left it, and only adds the missing tabs.
- Tabs you moved to another group stay there while the window is unchanged, and tabs you took out of a group stay out.
- "Ask for a new plan", or "Group again from scratch", beside a reused result plans the window anew.
- A tab that opened another page is sorted again, groups you made stay apart, and Review Later is recognised under another name.
- Both tabs of a split view go into one group.
- Auto-collapse leaves the group with the tab you are looking at open.
- While you drag a tab, a cleanup waits for about two seconds instead of giving up. "Try again" after a refused grouping places the rest.
- New tabs that Chrome refuses are reported as not added, and the next cleanup tries them again.
- A name you give a group is learned once you stop typing, also for groups you made yourself, and a colour you pick later is remembered with it. A name given to one or two tabs no longer jumps to a large group.
- One page from another country no longer costs a group its country name, and your own group names no longer cause "review recommended".

### Grouping on this computer

- A window about one subject keeps its group instead of ending in Review Later, and the same small groups survive a repeat cleanup.
- Everyday words of more languages no longer join unrelated tabs, nor do titles in other alphabets.
- Support tickets, build jobs and test fixtures no longer become Events, Jobs or Sports, and a pair from two sites is named after both.
- Sites under endings such as `com.ar` or `github.io` get their own names, and sites in other alphabets have readable ones.
- By site category no longer makes many groups of one tab.
- Auto-group fills a group that holds most of the window or a few tabs of another kind, waits for a page's real title, and leaves restored tabs, tabs in a split view and tabs whose title changes later alone.

### Engines

- An engine chosen on another computer is not used on this one until you confirm it here; until then nothing is sent.
- The Ollama address can be changed to another port of this computer, and a saved token goes only to the server it was saved for. A server on another computer is no longer used.
- Messages say what to do when Ollama refuses the extension, when credit is used up and when a key is wrong.
- More share-link tokens, session numbers and e-mail addresses are masked in the address hint, and a page without a title no longer sends its address as one.
- No request is sent when only one more group fits.
- A late grouping stays available when you select another engine or when Chrome placed only part of it, keeps names you gave meanwhile, and says why when it fails.
- An OpenAI engine that version 1.0.0 pointed at another server becomes Offline smart mode, with a notice.
- Claude Opus 5.6 and Sonnet 5.6 work without an extra failed request, and models Foldnex does not know get room to think.
- Usage totals include Gemini's thinking tokens and declined Anthropic attempts.

### Rules

- A rule can cover a site and everything below it. A saved rule such as `*.example.com/*`, inactive until now, starts to match.
- Rules match whatever the query and the length of the path, also with letters such as ö, and a rule added, changed or deleted takes effect at the next cleanup.
- A rule's name and colour win over an earlier rename, and all rules of one group share the colour chosen last. A rule cannot use the name Review Later.
- An import no longer replaces your rules without asking. An import or a removed rule can be undone, and Enter adds a rule.

### Popup, toolbar and Settings

- The popup has its full width again, and a cleanup no longer ends in an error when the toolbar badge is set.
- Before a click the popup says when a cleanup may rename or replace groups, including those you made. The button is off when there is nothing to close or group.
- An engine problem gives its reason first and offers its settings or Offline smart mode. After a click on the icon or a shortcut, Settings opens once if the key or the access is the reason.
- A result is shown once, with its age, and survives a restart of the extension's worker.
- New badges: `6L` for groups placed on this computer because the engine could not be used, and `BUSY` while another window is being tidied. The icon follows **Run from toolbar** at once in every tab.
- On a Mac the suggested shortcut is Control+Shift+G, because Chrome uses Command+Shift+G itself. If you already have Foldnex, set it at `chrome://extensions/shortcuts`.
- Settings lists the saved keys and removes one without choosing its engine, and never saves over a key it could not read.
- Unsaved text in an engine's form stays while you look at another engine, and arrow keys only mark an engine.
- A cloud engine without a key does not replace the working one, and choosing an engine in the popup answers the setup card.
- Last cleanup says in plain words what was done and what Chrome refused. Only the last run is stored; the earlier list of twenty is removed.
- Settings says when saved settings or rules cannot be read, and whether Chrome allows Foldnex in private windows.

## 2026.12.1

Fix release, 19 December 2026, from the 18 December 2026 issue batch (#2 to #20). Permissions are unchanged from 2.5.0. Version numbers follow the calendar scheme from 2026.12.0 onward.

- Cleanup shows, before you click, which exact duplicates will close, how many tabs will group and where tab data may go; it waits for the window and engine to be read.
- Results report what Chrome confirmed. Partial or refused grouping and Ungroup are no longer shown as success, and an incomplete plan is never recorded as applied.
- Reopening the popup during or after work shows the real phase or a short result and cannot start a second run. Private windows keep this state in memory only.
- Late grouping offers state their size and age, can be kept or applied, and are reachable in direct toolbar mode.
- Toolbar badges and titles are per window with distinct outcomes; shortcuts shown in Settings come from Chrome.
- Saved rules use one limit and validation policy for typing and import, and existing rules are never silently dropped. Rules can be edited and show whether each can match.
- Settings shows the engine actually in use, keeps provider forms stable while switching and refreshing models, shows effective behaviour beside saved preferences, and separates the latest run from provider totals. Run records keep fixed quality codes instead of descriptions that could name groups.
- Deliberate group colours are kept; only automatic colours rotate.
- The popup fits Chrome's height limit, and Settings keeps forms usable at intermediate widths.
- A valid provider plan no longer builds a local result it discards, and local clustering uses half the matrix memory.

## 2026.12.0

Version release, 16 December 2026: calendar version numbering. No change in behaviour or permissions from 2.5.0.

## 2.5.0

Interface release, 3 December 2026, for the existing Chrome Web Store item. Permissions are unchanged from 2.4.1.

- New popup and Settings design (Magra): one primary action, plain status words, larger targets, and light and dark themes that follow the system.
- The popup puts optional offline setup first, shows its keyboard shortcut on the cleanup button and counts groupable tabs.
- Settings separates current engines from legacy ones, makes recovery and rule search states actionable, and shows the HTTP status alongside a provider fallback code.
- A first OpenAI save offers the Standard tier and keeps the choice pending until confirmed; an Ollama address the extension would refuse is labelled as refused.
- Removed an unused sign-in scaffold.

## 2.4.1

Corrective source candidate, 1 December 2026, for the existing Chrome Web Store item. At that time the Store still delivered 2.0.0.

- Duplicate cleanup stays within the initiating Chrome window. It keeps pinned and audible copies and checks that a matching copy is still present immediately before each removal.
- Removed **Close all groups** from the held 2.4.0 candidate. **Ungroup current window** remains available and leaves tabs open.
- Private tab grouping stays on the device, including when a network engine is configured for regular windows. Offline and By site category grouping require no key. Auto-group of newly opened tabs is local and opt-in.
- Permissions are unchanged from 2.4.0. Compared with Store version 2.0.0, Anthropic access is optional and requested only if chosen or tested.

## 2.4.0

Held source candidate, 30 November 2026. Superseded for Chrome Web Store submission by the 2.4.1 corrective candidate. No new permissions; what is sent to providers is unchanged. Less is stored than in 2.3.0 (see Privacy).

### Popup

- Added **Close all groups**, beside **Ungroup current window**. It closes every tab that is in a tab group in the popup's window, after a confirm line that states how many groups and tabs will close (Cancel is focused; Escape cancels). Ungrouped and pinned tabs, and other windows, are never touched; a window whose tabs were all grouped keeps one new tab. The button is off, with a reason, when the window has no groups, and while a cleanup runs. Nothing is stored.

### Diagnostics

- A failed cloud request now says why. The popup and Settings, Diagnostics show the HTTP status the provider answered with ("the provider rejected the request, HTTP 404", "AI unavailable, HTTP 529") or "could not reach the provider" when nothing arrived, instead of only "AI unavailable". The detail is a fixed string and a number: never provider wording, tab titles or group names. The class `rejected` (HTTP 400, 404, 405, 409, 413, 415, 422) and `network` are new; a known status now decides the class, and a 403 is no longer called a key problem. A failed plan records its real time to failure instead of 0 ms.

### Privacy

- Run diagnostics keep the size of each group, no longer its name. Records written by earlier versions lose their group names when Foldnex starts or updates.

### Store assets

- The two promotional tiles are regenerated in the 2.3 look from committed templates (`scripts/render-promo-tiles.sh`).

## 2.3.0

Release candidate, 25 November 2026. Not yet submitted to the Chrome Web Store. Behaviour, permissions, stored data and what is sent to providers are unchanged from 2.2.0.

### Design

- Redesigned the popup and Settings. The popup leads with the tab count and one **Clean up and group** button; results, warnings and the late-plan **Apply** appear directly under it.
- Settings uses titled groups with a sentence of help and a label column, instead of boxed headers and all-caps labels. The engine chooser has three labelled sections in the 2.2.0 arrow-key order: On this device (Offline smart mode), Cloud providers and Your own server (Ollama).
- Destructive clears (**Clear all rules**, **Clear run history**, **Clear provider usage**) sit apart at the end of their group, in red, with a line on what they remove.
- Added a dark theme that follows the system setting. Text and controls meet WCAG AA contrast in both themes; focus is always visible; reduced motion is respected.
- Colours, type sizes, spacing, radii and elevation are defined once in `tokens.css` and shared by both pages.
- New store screenshots from the 2.3.0 design, including the popup.

## 2.2.0

Release candidate, 25 November 2026. Not yet submitted to the Chrome Web Store.

### Engines

- Added **Anthropic · Claude** as a cloud engine. It plans the window in one request to Anthropic's Messages API at the fixed address `https://api.anthropic.com/v1`, with the same local checks, click budget, late-plan offer, stored plans and upkeep as the other cloud engines. No SDK: plain `fetch`, as for the other engines.
- Default model `claude-opus-5-5` at low effort. Thinking and effort follow the model: Sonnet 5.5 is sent with thinking off (`between_tools`); Haiku 5.5 and the other models that support effort and can turn thinking off are sent `thinking: disabled`; models that cannot turn it off get `effort: low`; `claude-haiku-4-5`, `claude-sonnet-4-5`, any listed model without effort support and an unknown model get neither field. The chosen model's capabilities, as Settings listed them, are saved with the settings so Settings, the popup and the service worker send the same fields; an unknown model also gets reasoning headroom in its output budget. No sampling parameters or prefill; the answer format is set by structured output.
- Compatibility retry: if Anthropic rejects the thinking or effort setting with HTTP 400, a cleanup or Test connection repeats the same request once without it. This is the one case of a second request, and the privacy page says so. The per-run diagnostics count plans, the usage totals count HTTP requests.
- Models that support it ask Anthropic to fall back to another of its models on a refusal (`fallbacks: "default"`). A final refusal, or an answer cut off at its output limit, ends the request and the cleanup groups locally.
- Settings lists Claude models from Anthropic's Models API and offers an effort only where the model supports one.
- Provider usage records Anthropic's input, output, cache-read and cache-write tokens.
- Measured on the twelve evaluation windows: 0.88 F1 over all tabs, 3.28 s median and 3.58 s p90 per window over 24 requests (windows of 69 to 200 tabs had a p90 of 5.77 s), about 2.2 US cents per window (`eval/results/provider/phase1-engines/report.md`).

### Permissions and privacy

- `https://api.anthropic.com/*` is an **optional** host permission, so the update adds no install-time warning. Foldnex asks Chrome for it when you choose or save Anthropic, or run its Test connection, in Settings, in the popup's engine list or in the setup card.
- Without the permission nothing is sent to Anthropic: a cleanup groups locally and says that access must be allowed in Settings, and the popup shows **Access needed**. Choosing another engine does not remove the grant.
- Anthropic keys are stored in local extension storage like the other keys and sent only in the `x-api-key` header to the fixed address, never through a redirect. Requests carry the `anthropic-dangerous-direct-browser-access` header Anthropic requires from a browser origin. Private windows send nothing, as for every engine.
- Privacy policy and terms name Anthropic as a recipient of titles and hints when chosen.

## 2.1.0

Release candidate, 23 November 2026. Not yet submitted to the Chrome Web Store.

### Grouping

- With a cloud engine or Ollama, a cleanup sends at most one plan request for the window and the model returns named groups. Foldnex checks and repairs the answer locally (each tab placed at most once, names checked, at most ten groups of its own apart from rule and Socials groups) and applies it. Per-tab category labels, their batches and the naming and consolidation requests are removed.
- Added a local engine used by Offline smart mode and by a failed or late request: it clusters tab titles and address words with a packaged word table (potion-base-4M, MIT, see the third-party notices) and sends no request.
- Added plan upkeep: in a regular window an unchanged window reuses its applied plan, and when at most 10% of its tabs are new or changed since the last model plan, those tabs join the plan's groups on the device or wait in Review Later, with no request.
- A plan that arrives after the click's wait (about 5.4 seconds) and still matches the window is offered in the popup with **Apply**; it never regroups the strip on its own.
- Auto-group new tabs now attaches a new tab to an existing matching group on the device, in By task on every engine, and never sends a request.
- Rule and Socials tabs are not sent to a model.
- Plan requests use the lowest reasoning effort Foldnex offers for the model.

### Privacy and security

- Private (Incognito) windows send nothing, whatever engine is selected: By task uses Offline smart mode and By site category stays local.
- Cloud engines always use their provider's own address; a saved address override is ignored. An Ollama address must use HTTPS unless it is on this device, and must not contain credentials (any `@`), a query or a fragment; otherwise it is not used and cleanups run locally. Provider requests do not follow redirects.
- Loopback Ollama is the first hop: the request goes to the Ollama server on this device, and that server can itself run cloud models.
- The URL hint masks long identifiers in whole path segments, then keeps at most 80 path characters, as in 2.0.
- The popup and Settings name only the endpoint a request would use; a saved Ollama address that is refused is shown as not used.
- Run diagnostics record the configured model, not the model name a provider returns. Console messages hold no group names.
- Plan answers and the Gemini model catalogue are read within fixed bounds.

### Removed

- Chrome Gemini Nano is no longer an engine. A saved Nano choice, and its setup choice, become Offline smart mode the first time settings load after the update. Foldnex then deletes the stored per-tab labels and Nano's timing memory, retrying a failed removal on a later load.
- Removed background preparation, the Nano model-memory controls and Cloud economy mode, with their saved settings. Ollama on this device keeps its unload setting.
- The background no longer sends or prepares anything on any engine.

### Settings and store

- Setup card: Cloud AI or Offline smart mode (Keep Ollama where it applies). New installs start on Offline smart mode.
- Settings copy states that cleanups use the lowest reasoning effort, that a typed key is used to list models before Save, and that provider usage counts failed requests.
- The store archive now includes Foldnex's own `LICENSE`.
- Product links moved to `https://magrathean.uk/solutions/foldnex/`.
- Store screenshots that showed Gemini Nano or removed copy were replaced with automated captures of 2.1.0 (02 with seeded example totals, 05 with a loopback stand-in model list).

### What you need to know

- If you used Gemini Nano, Foldnex now uses Offline smart mode. Choose a cloud engine or Ollama in Settings for model-quality groups.
- No new permission.
- The 2.1.0 archive is 3.9 MB because of the word table; the release plan records the previous package at 0.2 MB.
- Measured on twelve synthetic evaluation windows (906 tabs, pairwise F1 over all tabs against hand-made task groups): a plan from Claude Sonnet 5.5, measured directly against the Claude API, scored 0.84 and OpenAI's default model 0.74 to 0.77, against 0.42 for 2.0-style per-tab labels; the local engine scored 0.39, against 0.19 for 2.0's local rules. The other engines' default models are not yet measured. See `docs/development/grouping-fix-plan.md` and `eval/results/rescore.md`.

## Documentation refresh — 6 October 2026

- Added a user guide covering setup, engines, background work, memory, rules, diagnostics and troubleshooting.
- Reconciled product, design, privacy, terms, support and contributor documentation with the 2.0 implementation.
- Simplified proposed store copy and documented optional provider charges and OpenAI Priority pricing.
- Documented Chrome Web Store API v2 service-account setup, upload, submission and status verification.
- Replaced five store screenshots with full-bleed 1280×800 crops of owner-supplied 2.0.0 captures, retained their originals and added a repeatable artwork helper.
- Qualified earlier Nano measurements and corrected retention/reset descriptions.
- Kept existing working product/legal links while the solutions URL migration remains pending.

These are documentation changes; they do not change the extension runtime or its permission contract.

## 2.0.0

Developed across the 29–30 September 2026 changes. Submitted to the Chrome Web Store on 6 October 2026; the API reported pending review at submission. Check the dashboard for current status.

### Grouping

- Replaced direct model-created groups with fixed-category tab labels and a local planner.
- Added coherent task grouping, protected explicit rules and Socials, bounded merges, deterministic fallback names and model-name validation.
- Scoped model labels, names and merge advice to engine/model/effort/endpoint; preserved labels across planner corrections and user renames across engines.
- Added bounded cleanup, provisional placement, prepared-label reuse, and late-label/name reuse on later cleanups.
- Shared matching cloud work already in flight without persisting request identities or tab inputs.

### Setup and background work

- Added the first-run Cloud AI, Gemini Nano and Offline setup choice, including preserving configured Ollama.
- Added optional local background preparation and Auto-group new tabs, with cloud new-tab consent and non-incognito boundaries.
- Moved Gemini Nano work into the service worker for popup, toolbar and shortcut flows.
- Added on-device model idle settings, a memory-state indicator and a manual release control.

### Providers and diagnostics

- Added live provider model catalogs, manual model IDs, connection testing beside credentials and stale-response protection.
- Added model-aware reasoning options, strict supported response schemas and bounded Gemini output budgets.
- Added OpenAI Priority selection, optional Cloud economy mode and separate reported provider usage totals.
- Counted late/background inference and tests, with independent clear controls and reset guards.

### Data handling

- Migrated legacy Sync credentials to trusted local storage without overwriting newer or explicitly cleared values.
- Strengthened incognito persistence/sharing boundaries, schema validation and rule import limits.
- Added reset generations for rules, label/name memory, session plans and usage totals.
- Preserved packaged executable code, direct provider requests and sanitised cloud host/path hints.

## Earlier development

The September 2026 1.x source history introduced site-category grouping, provider/reasoning controls, the current popup/settings design, privacy hardening, store artwork and maintained documentation. See Git history for the individual changes; this section does not assign release dates or claim those commits were published to users.
