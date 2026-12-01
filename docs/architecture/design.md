# Design system: Foldnex

Foldnex uses the Magra v1 product-interface language: a ruled worksheet, a frame around Settings, concise labels and status words, square structural surfaces and a 10px hover wash. The compact Chrome popup stays a single column; Settings uses a service header and ruled sections. The popup and Settings surface migrations follow the shared token port, so their existing layouts are transitional.

## Tokens and platform choices

`tokens.css` is the sole runtime value layer for both surfaces. It maps the Magra worksheet, frame, text, rule, hairline, accent, status and neutral focus roles from `design/magra/tokens.json`; both pages use the local system font and bundled Material Symbols font. `popup.css` and `options/options.css` currently use compatibility aliases, to be replaced with role names as each surface is migrated. The Foldnex icon and Chrome's named tab-group colours remain local platform identity, rather than Magra status or course colours.

Chrome's OS colour preference selects the light or dark palette on both surfaces. This is the extension-specific exception to Magra's stored light-default theme. Native selects, inputs and permission prompts retain browser behaviour. Forced-colours rules preserve switch and choice visibility; the existing page sheets reduce motion when requested.

Type roles are 12/16 captions, 14/20 body, 22/28 metrics and 28/34 titles, using 400 and 600 weights. Spacing follows the 4px scale; 44px is the target for controls. Structural corners are square; the 10px radius is reserved for a hover or focus wash. Motion uses the Magra 200/300/350/600ms ladder and 120ms reduced duration, with ease-out for ordinary response and snappy easing for value changes. The surface slices must apply these roles and provide the actual target areas, wrapping and focus treatments.

The reference rule and hairline are intentionally subtle and do not identify control boundaries. The extension's control border and off switch track use `#59677a` in light and `#8996a7` in dark, to maintain at least 3:1 against the frame, worksheet and floating surface. This is a control-specific exception; decorative rules retain canonical Magra values. The temporary status backgrounds are the worksheet colour so their text retains contrast while status treatments are rebuilt. The quiet alias uses the secondary text role rather than the reference's marks-only third text role. Disabled controls remain subject to the individual surface treatments and need native visual review.

## Interaction and copy

Use one contextual filled action per screen, 44px hit areas, neutral visible focus, text that wraps without truncation and status expressed in words. Describe actual empty, error and busy states plainly. Preserve existing privacy and recipient disclosures, native keyboard and permission interactions, and Chrome tab-group colour names. Avoid decorative cards, badges and invented figures.

## Verification

Check text against its actual background at 4.5:1 and meaningful control boundaries at 3:1 in both themes. Check focus, selected and disabled states, forced colours and reduced motion in Chrome when the popup and Settings slices are integrated. `.impeccable/design.json` and [design-qa.md](../development/archive/design-qa.md) are historical snapshots, not current authority.
