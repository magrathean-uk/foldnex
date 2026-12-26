---
version: 1
slug: "popup-html"
primary_target: "popup.html"
related_targets: ["options/options.html"]
---

# Foldnex browser surfaces

## Purpose

The popup helps a Chrome user clean a crowded current window with one decisive action. The options page supports occasional provider, rule, and behaviour management without competing with that action.

## Visual authority

Use [DESIGN.md](../../docs/architecture/design.md), `tokens.css` and the current `popup.css` and `options/options.css` as the source of truth. The generated `.impeccable/design.json` records an older dark-palette snapshot and is not visual authority for new work.

## Constraints

- Preserve current controls and provider behaviour.
- Keep the popup compact and make duplicate removal visible in result copy.
- Take colours, corners, spacing and type from the design document and `tokens.css`, in light and dark. Chrome tab-group colours appear only on rule badges.
- Avoid generic AI gradients, glow, emoji decoration, promotional provider cards, and stacked dashboard cards.
- Keep keyboard focus visible, respect reduced motion, and keep local-versus-cloud status understandable.

## Layout and outcomes

Place the current-window task first. A concise header leads to the cleanup action, followed by the strategy, engine or local state, memory summary, and quiet settings link. Use titled groups and thin rules to organise information. Engine choices are one list in Settings, with all cloud engines together in name order, and a shared configuration panel.

State results directly: groups created, duplicates removed, fallback used, or setup required. List the pages that will close by title and site only, as text. Do not expose full addresses, prompts, credentials, or provider response bodies in the surface.

## Verification

Inspect the changed surfaces in Chrome, including narrow options layouts, keyboard access, and reduced motion. A static preview cannot establish tab-cleanup behaviour. **Ungroup this window** does not restore closed duplicate tabs. Treat `design-qa.md` as a historical report and record fresh evidence for changed behaviour. Keep raster-asset provenance with the assets.
