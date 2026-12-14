# Foldnex

A Manifest V3 extension groups tabs in the current Chrome window. The runtime is plain JavaScript. Use Node's built-in test runner. There is no dependency installation or compilation step.

## What must stay true

- Treat closing a tab as destructive. Prove an exact duplicate before closing it. Preserve ambiguous, pinned, audible and active tabs. Test across windows and incognito boundaries with synthetic tabs.
- Keep local modes local. For an explicitly selected cloud mode, treat page titles and URL hints as untrusted data. Never send full private URLs or use real browsing data in fixtures.
- Keep permissions in `manifest.json` aligned with what the service worker actually needs. Explain any new permission and its effect on existing users before changing it.

Read `docs/architecture/product.md` for behaviour. Start with `src/grouper.js` for window and group changes, `src/ai-engine.js` for provider requests and `popup.js` for the primary action.

## Verification

From the root, run `node --test test/duplicate-safety.test.js` for duplicate handling or choose the closest test file. Run `node --test` for integration and `git diff --check` before handover. For browser-only behaviour, use a disposable profile and a known set of tabs with permission to change them.

Packaging and store submission are separate release steps. A passing Node suite does not establish what Chrome displayed or which package the store serves. Keep private operating records out of this public repository.
