# Using Foldnex

Foldnex removes conservative duplicate pages and organises the remaining tabs in the current Chrome window into tab groups. Cleanup closes redundant tabs. **Ungroup this window** removes groups where Chrome allows, but does not restore closed tabs or the original tab order.

## Start

1. Open Foldnex from Chrome's toolbar.
2. In the setup card choose **Offline smart mode** to group on this computer, or **Cloud AI** to use a provider with your own API key.
3. Select **Clean up and group**.
4. Use **Rules and settings** to change engines, add rules or inspect the cleanup report.

A new install starts on Offline smart mode with **By task**. The setup card stays until you answer it, but never blocks a cleanup.

![The popup before and after a cleanup](../store-assets/screenshots/01-popup.png)

Duplicate cleanup closes a tab only when another tab in the window has the same address and the same title. The whole address counts, including the part after `#`; in the title, an unread count at the start such as `(3)` is ignored. Pinned and audible tabs, the tab you are looking at and both tabs of a split view stay open. When no copy is one of these, Foldnex keeps a loaded one, and of several the one you used last. It checks for a matching live copy before each removal. **Which tabs will close** in the popup lists the pages by title and site before you click. Foldnex cannot see what you typed into a page. If a page asks whether to leave, or Chrome does not close a tab, the tab stays open and the popup says so. A small allowlist of stateless Chrome pages can also be deduplicated. Pinned and browser-internal tabs stay outside grouping.

## Gemini Nano has moved to Offline smart mode

Foldnex 2.1 no longer uses Chrome's built-in Gemini Nano. If you had chosen it, Foldnex now uses Offline smart mode, which groups on this computer with a word table packaged in Foldnex and needs no model download. Nothing is sent, as before. Your rules and renamed groups are kept.

If you had pointed the OpenAI engine of version 1.0.0 at another server, Foldnex now uses Offline smart mode too, because that address is no longer used. For a server of your own, choose Ollama.

## Choose a strategy and engine

| Choice | How tabs are grouped | What is sent |
| --- | --- | --- |
| By site category | Local address-based categories and service names | Nothing |
| By task: Offline smart mode | The local engine groups by tab titles and address words, with a word table built into Foldnex | Nothing |
| By task: Ollama | At most one request per cleanup to the Ollama server on this computer | Titles and short site hints, to that server, which can itself run cloud models |
| By task: cloud engine | At most one request per cleanup; the model returns groups and names | Titles and short site hints, to the provider you chose, when you clean up |

Offline smart mode is the no-key task engine. It works best with English titles, because its word table is English; tabs with titles in another alphabet are grouped when their titles share words. Anthropic · Claude, Cerebras, DeepSeek, Google Gemini, Groq, OpenAI, OpenRouter and xAI · Grok are the cloud engines, each with its own API key; they are under **Advanced cloud providers** in Settings. Ollama is an advanced option if you run it on this computer.

Cloud providers use their own address, and provider requests do not follow redirects.

Private (Incognito) windows send nothing, whatever engine is selected: By task uses Offline smart mode and By site category stays local.

**Chrome asks before the first use of an engine.** Foldnex can reach a provider only after you allow it. Chrome asks when you choose, save or test the engine in Settings, or choose it in the popup's engine list or the setup card. If you decline, or a shortcut starts the cleanup before you were asked, the popup shows **Access needed**, and a cleanup groups on this computer and sends nothing. Access that an earlier version had stays. Choosing another engine does not withdraw it; remove it at `chrome://extensions` → Foldnex → Details if you want to.

**An engine chosen on another computer.** If Chrome Sync brings a cloud engine that you chose elsewhere, cleanups on this computer use Offline smart mode and send nothing until you select **Use … here too** in the popup or in Settings.

**How a cloud cleanup works.** Foldnex sends at most one request for the window (Anthropic only: if it rejects the thinking or effort setting with HTTP 400, the same request is repeated once without that setting): each eligible tab's title (up to 160 characters) and a short host/path hint. For web addresses the hint has no query string, fragment or credentials, and identifiers that Foldnex recognises in the path, such as share-link tokens and e-mail addresses, are replaced with `:id`. Not every identifier is recognised, so titles and paths can still contain private text. Pinned and browser-internal tabs are not sent; some other tabs, such as local files, can be. Tabs matched by your URL rules and social sites stay in their own groups and are not sent. The model returns named groups; Foldnex checks and repairs the answer (each tab placed at most once, names validated) and applies it. Tabs the model leaves out go to **Review Later**. If no usable task group remains, Foldnex groups locally instead.

- No request is sent when the window has fewer than two eligible tabs or fewer than two free group slots.
- After a plan has been applied, a second click on a window that has not changed sends nothing and gives the same groups. Tabs you moved from one of these groups to another stay where you put them. Select **Ask for a new plan** beside the result to get a new one; when nothing would be sent, the button reads **Group again from scratch**. A failed or discarded request can be sent again on the next click.
- If at most 10% of the window's eligible tabs are new or changed since the model's last plan, Foldnex keeps the groups and adds the new tabs on this computer, with no request. Tabs it cannot match wait in Review Later, and some may stay ungrouped. If you added, changed or deleted a rule since then, only the tabs of that rule move. A tab that opened another page in a group Foldnex put it in is sorted again; one you placed yourself, or took out of its group, stays as it is. Past 10%, the next cleanup asks for a new plan.
- Foldnex waits about 5.4 seconds for the answer. If it is later, the local grouping is applied straight away, and an answer that arrives within 30 seconds and still matches the window is offered in the popup. It is applied only when you select **Apply**; **Keep current** drops it. Neither retracts what the provider already received.
- If the request fails, the local grouping is applied and the popup, or the title of the toolbar icon, says why. The request has still been sent.

On twelve synthetic evaluation windows (906 tabs, pairwise F1 over all tabs against hand-made task groups), measured in November and December 2026: Claude Sonnet 5.6, the default Anthropic model, at low effort scored 0.90 through Foldnex's Anthropic engine (26 December), and Claude Sonnet 5.5 with thinking off 0.82 in the same run; Claude Opus 5.5 at low effort 0.88 through Foldnex's Anthropic engine (25 November); OpenAI's `gpt-6-luna` 0.74 to 0.77 (22 November); and 2.0-style Claude Haiku 5.5 per-tab labels 0.42. Offline smart mode scored 0.39, against 0.19 for 2.0's local rules. The two 2.0 figures were recorded in November 2026 and cannot be measured again, because 2.1 removed that code. Claude Opus 5.6 and the other engines' default models were not measured, and results on your windows will differ.

In By task mode Foldnex's own result uses at most ten groups, counting rule, Socials and Review Later groups. Rule and Socials groups are always kept, so many matching rules can exceed ten, and groups already in the window can remain. When the slots run out, some tabs stay ungrouped. By site category has no ten-group ceiling.

Renaming a tab group in a regular window, including one you created yourself, teaches Foldnex your name for those tabs: it saves the name, colour and fingerprints of the tabs on this computer. If you pick another colour for a group you named, Foldnex learns that too; a new colour on a name that Foldnex chose lasts until the next cleanup. Foldnex learns a name about two seconds after you stop typing, or when you start a cleanup; clearing a name teaches nothing. A name stays with its tabs: it does not move to a much larger group that takes them in. Your own names are kept as typed (up to 30 characters in name memory); model names are checked locally.

## Configure a cloud provider

1. Open **Rules and settings → Engines**, open **Change engine** and select a provider.
2. Enter its API key or supported bearer token. Allow access to the provider when Chrome asks.
3. Choose from the live model catalogue, or use **Custom model** to enter an ID.
4. Select **Save provider**. Until then a cloud engine without a saved key is a draft, and Foldnex keeps using the engine you had. Unsaved text stays in the form, marked **Not saved**, while you look at another engine; closing Settings discards it.
5. Use **Test connection** beside the key: it sends one grouping request for two made-up tabs, never your window.

Settings loads the provider's model list when it opens on that provider, when you finish editing the key, token or Ollama address, after Save and after a successful test; **Refresh models** asks again. These requests, and the test, use the key currently typed, even before you save, and send no tab data. Without a key no list is requested, except from OpenRouter and Ollama. Settings opens in a regular window, even from a private window's popup, so its model lists and Test connection are regular-window requests. A listed model or a passed test does not prove every cleanup will succeed. Tests and cleanups can incur provider charges.

Cleanups and tests request the lowest reasoning effort Foldnex offers for the model, or send no reasoning setting where Foldnex has none; Settings shows it under **Details**. Anthropic's default model is `claude-sonnet-5-6` at low effort. It always thinks before it answers, so about one plan in five arrived after the click in our measurement; Foldnex then groups on your device first and offers the plan with **Apply**. A model you have saved stays as it is. OpenAI's default model is `gpt-6-luna`. A new OpenAI setup starts with **Priority processing** off. Saving the provider confirms Standard unless you turn Priority on. Existing OpenAI configurations keep their saved choice. An older configuration without a saved preference continues to use Priority, which can cost more. Availability, the tier returned and billing are under the provider's control.

API credentials are stored locally in trusted extension storage until you replace or remove them. **Remove saved key** under **Saved keys** in Engines removes one without choosing that engine; for OpenAI it removes the API key and the bearer token. Other settings, including model IDs and an Ollama address, may sync through Chrome. Rule export does not include credentials.

![Grouping engine choices](../store-assets/screenshots/02-grouping-engines.png)

![The form of a cloud engine before a key is entered](../store-assets/screenshots/03-provider-settings.png)

## Ollama on this device

Foldnex reaches Ollama at `http://localhost:11434/v1`. If yours listens on another port, enter its address in Settings, or go back with **Use the default address**. The server must run on this computer: an address on another computer is not used, and the cleanup then runs in Offline smart mode. A saved token is sent only to the server it was saved for: at another address or port, type it again.

Ollama accepts requests from an extension only when it is started with `OLLAMA_ORIGINS=chrome-extension://*`. Without that, Settings can list its models while the test and cleanups fail with "Ollama refused the extension".

The Ollama server on this computer can itself run cloud models. To keep tab data on this computer, use local models only or turn off Ollama's cloud features.

**Model memory → Unload the Ollama model** tells your Ollama server how long to keep its model loaded after a request: right after use, 2, 5 (default), 15 or 60 minutes, or keep loaded. Foldnex sends it with each cleanup as Ollama's `keep_alive`; whether it is honoured depends on your Ollama server.

## Auto-group new tabs

With **Auto-group new tabs** on (Behaviour, By task, any engine), a tab you open or send to a new page joins the existing group in its window that matches its title best. A tab with no good match stays ungrouped: its title counts until about ten seconds after its page has loaded, and a later change does not move it. A group split evenly between a rule or Socials and ordinary tabs receives none. Matching happens on this computer; nothing is sent, and no new group is created. A tab you take out of a group stays out until it opens another page. Tabs opened in the first 20 seconds after Chrome starts, restored tabs, also when you open them later, tabs in a split view and incognito tabs are left alone. To recognise new pages and tabs taken out of a group, Foldnex keeps the IDs and address hashes of open regular tabs in session storage, even while Auto-group is off.

## Rules and memory

In **Rules**, add a URL pattern, group name and colour. A pattern is a hostname followed by an optional path, such as `example.org/projects/*`. Choose whether it covers **This site only** or **This site and everything below it**: the second is written `*.example.org/projects/*` and covers `example.org` and every host below it, such as `docs.example.org`. Endings that unrelated sites share, such as `co.uk` or `github.io`, are refused there. In the path `*` stands for any text; it is the only wildcard, and other punctuation is literal. Paths can be typed as the address bar shows them, including letters such as ö. Patterns ignore capitals and allow up to 200 characters.

Rules come first and their tabs are not sent to a model. Where two rules match a tab, the one for the exact site wins, then the one for the nearer site, then the longer pattern, then the one saved last. For a page of `api.docs.example.org`, `*.docs.example.org/*` therefore wins over `*.example.org/projects/*`, although its pattern is shorter. The list says when a rule overlaps others. Rules with the same group name share one colour and one group, also when the names differ only in case. A rule's name and colour win over a rename on the tab strip, so change them in the rule. **Review Later** cannot be a rule's group.

**Edit** changes a rule and **Remove** deletes it; **Undo** in the notice brings it back. The list marks a rule **Inactive**, with the reason, when it can never match.

Use **Import** and **Export** to transfer rules as a JSON file of up to 1 MB. An import adds new rules, skips identical ones and lists those that differ from yours, for you to choose **Keep mine** or **Use the file**. **Undo** takes the import back until you dismiss the notice or change the rules. Invalid entries are skipped, and an import stops at 300 rules. The rules an import adds or replaces count as saved in the order of the file. An export is written in that order, so a file you restore after clearing the rules keeps which rule wins. An export is a browser download whose patterns and names can contain private information; delete it separately.

Foldnex remembers your group renames for 90 days (up to 120 names) and keeps separate rename preferences for exact sets of tabs (up to 100, no age limit). An unchanged window's result is reused for up to six hours, also after Chrome restarts; a model's plan is reused for as long as the window stays unchanged and Chrome stays open. These records match tabs by hashes, not raw titles or addresses, but saved group names can reveal their subject.

| Control | What it resets |
| --- | --- |
| **Clear all rules and memory** | Rules, exact results, name memory and rename preferences; stored window plans and offers stop being reused |
| **Clear last run** | The record of the last cleanup, and the results the popup still shows for each window |
| **Clear provider usage** | Request and reported-token totals |

Clearing rules does not clear credentials, engine preferences, the last cleanup or usage totals.

![Rules and memory controls](../store-assets/screenshots/04-rules-and-memory.png)

## Behaviour, shortcuts and reports

In **Behaviour**, **Run from toolbar** runs cleanup directly when you click Foldnex: it closes duplicate tabs at once, without showing them first. Until the setup card is answered, the toolbar still opens the popup. **Auto-collapse new groups** asks Chrome to collapse each group Foldnex creates, except the one with the tab you are looking at. A group that a cleanup keeps stays collapsed or open as you left it.

| Action | Windows/Linux | macOS |
| --- | --- | --- |
| Clean up and group | Alt+G | Control+Shift+G |
| Ungroup this window | Alt+U | Command+Shift+U |

These are suggested shortcuts and work while Chrome is focused. Check or change the current assignments at `chrome://extensions/shortcuts`. On a Mac, versions up to 2026.12.1 suggested Command+Shift+G, a key that Chrome uses itself; Chrome does not pass on the new suggestion if you already have Foldnex, so set it there.

After a click or a shortcut the toolbar icon shows a badge for a few seconds. Point at the icon to read it in words.

| Badge | Meaning |
| --- | --- |
| `...` | Foldnex is working in this window |
| `6G` | Six groups placed, new or kept |
| `6L` | Six groups placed on this computer, because the chosen engine could not be used |
| `2D` | Two duplicate tabs closed, no groups changed |
| `5U` | Five tabs ungrouped |
| `=` | Nothing changed |
| `2!` or `!` | Done in part, with the number of groups placed or tabs ungrouped. Run it again |
| `ERR` | Failed |
| `BUSY` | Another window is being tidied. Try again in a moment |
| `WAIT` | A late grouping is still being prepared |
| `PLAN` | A late grouping is waiting. Open Foldnex to apply it or keep the current one |

If the key or Chrome's access is what stopped the engine, a click on the icon or a shortcut also opens Settings, once until Chrome restarts.

**Last cleanup** says in plain words what the cleanup did, what Chrome applied, the tokens, the time taken and why an engine was not used. **Provider request usage since last cleared** counts every cleanup and test request Foldnex starts, including failed and late ones, unless Chrome's storage fails or does not answer in time. Model lists and incognito cleanups do not count. It stores counts and reported tokens, not tab content, prompts, responses or credentials, and is not a bill.

![Behaviour controls](../store-assets/screenshots/05-behaviour.png)

The screenshots are automated captures of version 2026.12.2 in the light theme, with made-up tabs. The groups in the popup come from Offline smart mode alone; the rules on the Rules page are examples. Foldnex follows Chrome's light or dark appearance. Provenance is recorded in [the store asset manifest](../store-assets/manifest.json).

## Incognito

Chrome leaves Foldnex off in private windows. To use it there, open `chrome://extensions`, choose **Details** for Foldnex and switch on **Allow in Incognito**. Settings → Behaviour shows whether it is on.

Private (Incognito) windows send nothing, whatever engine is selected: By task uses Offline smart mode and By site category stays local. A cleanup in an incognito window stays inside that window and saves no results, names, plans, diagnostics or usage from it, and it does not read your saved rules. The popup there does not show earlier cleanups of regular windows. Auto-group never touches incognito tabs.

## Troubleshooting

- **Cloud fallback** appears under **Rules and settings → Behaviour → Last cleanup**. Check the engine, fallback reason and HTTP status if one is shown. For a support report, share the Foldnex version, engine, fixed status and whether grouping fell back to Offline. Use synthetic tabs for an example.
- **Refresh models** fetches the provider's catalogue. **Test connection** sends two made-up tabs to check the selected model and credential. **Clean up and group** can send eligible tabs from the current regular window when a configured provider is selected in By task. If Anthropic rejects the thinking or effort setting with HTTP 400, Foldnex repeats that request once with the setting omitted.
- **The popup offers a late grouping:** the model answered after the cleanup. Select **Apply** to use it or **Keep current** to drop it. If you selected another engine, model or strategy meanwhile, it waits until you switch back. If Chrome placed only part of it, select **Apply** again. If you changed the window meanwhile, run a cleanup again.
- **Nothing was sent after new tabs:** at most 10% of the tabs were new or changed since the last model plan, so Foldnex added them locally. Select **Ask for a new plan** beside the result to get a new one.
- **"Ollama refused the extension":** start Ollama with `OLLAMA_ORIGINS=chrome-extension://*`.
- **No icon or shortcut in a private window:** see [Incognito](#incognito).
- **Tab remains outside a group:** pinned and internal tabs are excluded; when the group slots are used up or Chrome refuses a placement, some tabs stay ungrouped; Auto-group leaves a tab alone when no group matches.
- **Change not visible in an unpacked install:** reload Foldnex at `chrome://extensions`, then reopen its popup or Settings.

For a reproducible bug, follow [Support](../.github/SUPPORT.md) and use synthetic tab examples. See [Privacy](legal/privacy.md) for full data handling, [Terms](legal/terms.md) for product terms and the [product contract](architecture/product.md) for implementation details.
