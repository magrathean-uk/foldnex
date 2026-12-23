# Icons and marks

This records which artwork Foldnex ships, where each piece comes from and what was checked for issue #19. It is a source-level record. It does not replace looking at the toolbar in Chrome.

## Maintained artwork

| Use | Files | Source |
| --- | --- | --- |
| Toolbar, extensions page and tab-strip icon | `icons/icon16.png`, `icon32.png`, `icon48.png`, `icon128.png` | Lanczos downscales of `store-assets/icon-concepts/foldnex-icon-concept-4-tab-tray.png` (the tab tray). `icons/icon128.png` is a byte-for-byte copy of `store-assets/store-icon-128.png`; see `store-assets/manifest.json`. |
| In-product brand mark (popup and Settings header) | inline SVG in `popup.html` and `options/options.html` | A 32 × 32 rounded tile in `--accent` with three left-aligned lines, drawn at 20 px by `.brand-mark` in `tokens.css`. |
| Interface glyphs | `icons/material-symbols-rounded.ttf`, licence in `icons/material-symbols-LICENSE.txt` | A small subset of Google Material Symbols Rounded (Apache 2.0): see [The icon font](#the-icon-font). Keep both files in the package. |
| `icons/icon.svg` | not packaged, not referenced | An earlier concept (stacked cards and a sparkle on a violet gradient). It is not the source of any shipped raster. |

The raster tab tray is the maintained toolbar and store artwork. There is no vector master of it: the full-resolution concept PNG is the master, and the sizes above are derived from it. Do not regenerate them from `icon.svg`.

The tab tray is concept 4 of five. The other four designs (layered tabs, folded ribbon, converging tabs and origami nexus) were rejected and are no longer in the tree. They are unique pictures: commit `befb28b` holds them in `store-assets/icon-concepts/`, for example `git show befb28b:store-assets/icon-concepts/foldnex-icon-concept-1-layered-tabs.png > concept-1.png`.

Before deleting `icons/icon.svg`, confirm with the maintainers that no one wants it as a vector starting point. Git history (`fa68fa6`, `befb28b`) shows it predates the tab-tray artwork. It is harmless where it is, so retirement is left as a separate decision.

Store artwork (`store-assets/`) and the font licence are untouched by this issue.

## The icon font

`icons/material-symbols-rounded.ttf` is not the full font, which has thousands of icons. It is a subset of ten, without the variable axes. A name that is not in it shows clipped letters instead of a picture.

| Fact | Value |
| --- | --- |
| Source | Material Symbols Rounded, version 2.972, from [google/material-design-icons](https://github.com/google/material-design-icons) (also served by [Google Fonts](https://fonts.google.com/icons)) |
| Licence | Apache License 2.0, in `icons/material-symbols-LICENSE.txt` |
| In the repository since | commit `c1250ec`. The command that made the subset was not recorded |
| Icons in the font | `add`, `arrow_forward`, `delete`, `download`, `rule`, `settings`, `tune`, `upload_file`, `visibility`, `visibility_off` |
| SHA-256 | `003c90af8cba76d7ff836fd50ad49be6516baf964cae4d2d960ba5ca0f3e7718` |

Settings uses `rule`, `settings`, `tune`, `visibility` and `visibility_off`; the popup uses none. The version and the icon names were read from the tables of the file itself.

To add an icon, make a new subset that also holds every icon in use. Google Fonts serves one when the stylesheet address names the icons in alphabetical order, for example `https://fonts.googleapis.com/css2?family=Material+Symbols+Rounded&icon_names=edit,rule,settings,tune,visibility,visibility_off`. Take a TrueType file, then replace the font, this list and the checksum together. `test/icon-font.test.js` fails when a page uses an icon that is not in the list, or when the font and the checksum differ.

## What was compared (no Chrome available)

Rendered with ImageMagick and `rsvg-convert` at 16, 24, 32 and 48 px, enlarged with nearest-neighbour for inspection.

- The shipped 16, 32 and 48 px files stay within about 1.3 % RMSE of a fresh Lanczos downscale of the 128 px file. They are consistent and no size is visibly broken. The tray silhouette (box with a stack of cards) is still readable at 16 px, with less detail in the card edges.
- **24 px.** Chrome needs 24 device pixels at 1.5×. With no 24 px file it resamples the 32 px file. That result differs from a purpose-made 24 px Lanczos downscale by 0.7 % RMSE, which is not visible. Scaling up the 16 px file would differ by about 5 %, but Chrome prefers the larger source, so that path is not taken. **A 24 px asset is not justified**, and `manifest.json` and `scripts/package-store.sh` keep 16, 32, 48 and 128. If a Chrome check at 1.5× shows softness, generate `icon24.png` with `magick icons/icon128.png -filter Lanczos -resize 24x24 icons/icon24.png`, then add it to `icons.16/24/…` and `action.default_icon` in `manifest.json` and to `FILES` in `scripts/package-store.sh`. `test/icons.test.js` requires these three lists to stay aligned.
- **In-product mark against the toolbar icon.** They are different designs: a flat three-line tile and a glossy tray. The tile is a UI wordmark, the tray is the store identity. Both are rounded squares, but the tray is blue and the tile is filled with the green `--accent`, and the interior differs too. This is a design decision, not a rendering defect, and it is not changed here. Making the inline mark echo the tray would mean editing the HTML and CSS, which are outside this change.
- The mark's stroke is 2.6 units in a 32-unit box, so about 1.6 px at 20 px. Material glyphs and the 24-unit inline icons use the page's own weights. Check these two on a 1× display, where 1.6 px strokes may blur.

## Browser-only checks

These cannot be established from Node and need Chrome in a disposable profile:

1. Toolbar icon at 1×, 1.5× and 2× scaling, in light and dark themes, with and without a badge.
2. Whether the 16 px tray reads clearly against dark toolbar backgrounds (the artwork has its own blue tile, so low risk).
3. 20 px brand mark in the popup and Settings header: stroke sharpness, vertical alignment with the title, and that the Material Symbols font loads before first paint (no ligature text flashing).
4. Chrome's native toolbar and tab-strip treatment is kept: do not add a custom badge background or a `chrome.action.setIcon` call for theming.
