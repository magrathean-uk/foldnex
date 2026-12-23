# Design system: Foldnex

Foldnex uses the Magra v1 product interface with a ruled worksheet, square structural surfaces, concise status words and a 10px hover wash. The Chrome popup lays out its cleanup, setup and results in a single 400px column. Settings uses a service header and framed navigation. It stacks the rules register at narrow widths so rule values and actions remain readable.

## Tokens and platform choices

`tokens.css` holds the values shared by both surfaces. It maps the Magra worksheet, frame, text, rule, hairline, accent, status and neutral focus roles. The Magra token source is kept outside this repository, so this document and `tokens.css` are the only description of the look here. The stylesheets consume those roles directly: a role has one name, and a name without a user is removed. Both use the system font and bundled Material Symbols font. Both headers show the toolbar icon itself (`icons/icon48.png` at 20px), so the page and the button that opened it carry one mark. The filled action's hover and disabled states come from `tokens.css`; the accent is the green worksheet accent (`#038008` light, `#5bd88a` dark). Rules display Chrome's named tab-group colours.

Chrome's OS colour preference selects the light or dark palette on both surfaces. This is the extension-specific exception to Magra's stored light-default theme. Native selects, inputs and permission prompts retain browser behaviour. Forced-colours rules preserve switch and choice visibility; the existing page sheets reduce motion when requested.

Type roles are 12/16 captions, 14/20 body and 28/34 titles, using 400 and 600 weights; the popup's tab count is 34px. Counts use en-GB grouping and singular units (`1 tab`, `2 tabs`); the version shows in full (`Foldnex 2026.12.2`); and wording is UK English: catalogue, group name, Run from toolbar. Spacing follows the 4px scale. Controls generally use 44px targets, with 36px Settings navigation rows on desktop for fine pointers. Structural corners are square and the 10px radius marks hover and focus washes. Shared motion is 200ms feedback. The engine list has no entrance animation; choosing an engine only moves focus and scrolls the detail panel into view, smoothly unless reduced motion is requested. The popup loading indicator becomes static in reduced motion.

The extension uses `#59677a` in light and `#8996a7` in dark for control borders and the off switch track. These reach at least 3:1 against the frame, worksheet and floating surface. Rules retain the canonical Magra values. Status rows use the worksheet ground and keep the short status label together as the message wraps. The quiet writing role uses the secondary text colour. During cleanup, the inactive primary action uses the secondary text colour on a quiet wash.

## Interaction and copy

Use one contextual filled action per screen, 44px hit areas, neutral visible focus, text that wraps without truncation and status expressed in words. Describe actual empty, error and busy states plainly. Preserve existing privacy and recipient disclosures, native keyboard and permission interactions, and Chrome tab-group colour names. Avoid decorative cards, badges and invented figures.

The popup says each thing once, in order of weight: the number of tabs that can be grouped as the headline, one sentence in body size on what a click closes and sorts, then the button. Captions below it say where tab data goes and, when a tab would close, what the check cannot see. The pages that would close stand behind a disclosure under the sentence, by title and site and never by full address. Titles are written as text and are not kept. With nothing to close or group the button is off and the popup says so once. The last cleanup stands in the heading of the group list.

An engine problem gives its reason first and alone, then what happened to the tabs. Where a setting mends it, the note offers **Open engine settings** and **Use Offline smart mode**. What an engine sends stands in the opened engine row.

Each engine and strategy has one name in every place: Offline smart mode, By task, By site category. Duplicates are closed, before the click and after it.

## Verification

Check text against its actual background at 4.5:1 and meaningful control boundaries at 3:1 in both themes. Check focus, selected and disabled states, forced colours and reduced motion in Chrome. `.impeccable/design.json` and [design-qa.md](../development/archive/design-qa.md) record earlier interfaces.
