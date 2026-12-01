# Foldnex project context

<!-- clean-development-policy:v6 -->

Foldnex is a dependency-free Manifest V3 Chrome extension. The runtime source is plain JavaScript with no transpilation step.

## Code and product map

- `manifest.json` declares permissions and entry points, including `tabs`, `tabGroups`, `storage`, host access, commands and the service worker.
- `popup.*` is the primary cleanup surface. `options/` configures engines, rules, diagnostics and behaviour. The product contract is described in `docs/architecture/product.md`.
- `src/grouper.js` changes tabs and groups, including one-window and incognito handling, duplicate handling and assignment validation.
- `src/ai-engine.js` implements optional provider requests using tab titles and sanitised URL hints as input data.
- API keys and bearer tokens are stored in `chrome.storage.local`.
- Site-category grouping, offline smart mode and on-device inference are local paths. Cloud grouping is a user-selected path.
- `docs/architecture/design.md`, `tokens.css` (shared light and dark tokens) and the popup and options CSS describe the current visuals. `.impeccable/design.json` is an older generated snapshot. Radii come from the 10px family (10px controls, 14px groups, 6px chips).

## Command references

```sh
npm test
for file in background.js popup.js options/options.js src/*.js; do
  node --check "$file"
done
git diff --check
npm run package:store
```

`package:store` creates the Chrome Web Store archive. Loading the unpacked extension in Chrome exercises popup, settings, shortcut, duplicate-removal and grouping behaviour beyond syntax and provider-connection checks.

## Documentation map

`README.md`, `CHANGELOG.md`, `docs/user-guide.md`, `docs/architecture/product.md`, `docs/legal/privacy.md`, `docs/legal/terms.md` and `docs/development/chromewebstore.md` describe permissions and provider behaviour. `store-assets/manifest.json` records screenshot provenance. Original captures and promotional assets are separate from the runtime archive.

Product links use `https://magrathean.uk/solutions/foldnex/` (and `/privacy/`, `/terms/`); support is `contact+foldnex@magrathean.uk`.

## Continuity

The repository is public, so the passover, decisions log and run ledger live in `~/dev/records/foldnex/` (PASSOVER.md, DECISIONS.md, runs.tsv). Release tags are annotated `vX.Y.Z`; push only those to origin. No GitHub Releases.

## Production autopilot

Authority is limited to the verified Foldnex 2.4.1 archive for the existing Chrome Web Store item `iidmcfmbpmklepkklmjiaknjjjjajfjf`. The release decision and exact archive are in `~/dev/records/foldnex/release/2.4.1/`.

- Deploy. Check the archived digest with `shasum -a 256 -c foldnex-2.4.1.zip.sha256` and use the existing item only. Read the signed-in dashboard, including its Package and Status pages, before any write. Preserve unrelated drafts or submissions. With a linked service account, use `GET :fetchStatus`, `POST :upload`, then `POST :publish` with `DEFAULT_PUBLISH`, `skipReview: false` and `blockOnWarnings: true`. The signed-in dashboard is the fallback. Select publication on Google approval. See [commands and dashboard steps](docs/development/chromewebstore.md).
- Readback. Record upload and review state separately. After publication, verify the signed-in status, anonymous UK listing and Google-served CRX version. Record the exact CRX digest and verify the linked policy. An asynchronous review gets one resume action in the passover.
- Recovery. Confirm the item's revision and preserve unrelated drafts. Cancel this candidate's active bad submission with `POST :cancelSubmission` or **Cancel review** in the dashboard. After publication use the documented Store rollback only after checking the previous published runtime, storage compatibility and pending revisions. Retail 2.0.0 has known private-window behaviour, so a higher-version correction is preferred if rollback would reintroduce it.
