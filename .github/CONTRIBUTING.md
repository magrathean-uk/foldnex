# Contributing to Foldnex

Start with a [bug report or feature request](https://github.com/magrathean-uk/foldnex/issues). Explain the tab-management problem and a small, reproducible example. Use synthetic titles and URLs instead of a real browsing session.

Read [Licensing](../docs/legal/licensing.md) and the existing [Terms](../docs/legal/terms.md) before preparing code changes. By contributing you license your contribution under this repository's MIT licence and confirm that you have the right to do so. Sign off every commit (`git commit -s`). See the [legal notice](https://github.com/magrathean-uk/.github/blob/main/LEGAL.md). Reporting a problem does not require a patch.

## Development

Foldnex is plain JavaScript, HTML, and CSS with a Manifest V3 service worker. There is no compilation step and no package dependency installation is needed for the current scripts. Use Node.js 22 or newer with npm for the commands below: on an older version some tests fail because `Promise.withResolvers` is missing. `.nvmrc` names the version the automated checks use.

Load the directory containing `manifest.json` through **Load unpacked** at `chrome://extensions`. After a source edit, reload the extension and reopen its popup or options page.

From the repository root:

```sh
npm test
npm run check
git diff --check --merge-base origin/main
```

`npm run check` is the syntax check and stops at the first file with an error. The last command finds whitespace errors and conflict markers in everything since your branch left `main`, committed or not, except new files that are not yet added to Git. A GitHub workflow runs the same three checks on every pull request and on every push to `main`.

`node scripts/browser-check.mjs` runs a cleanup, a second one and Ungroup from the real popup, with made-up pages in a throwaway profile. Run it after a change to a page, the worker or tab handling. It needs Chrome for Testing or Chromium (`--chrome <path>`); `--shots <folder>` keeps pictures.

`npm test` maps to `node --test`. Tests in `test/` cover URL identity, site grouping, the one-request plan prompt and its validation, provider request controls, click timing, the local engine and embedding table, the exact cache, group-name memory, session plans and late-plan offers, local Auto-group, fallback behaviour, and incognito persistence using fixtures and mocked browser APIs. They do not establish that a live provider or Chrome feature works on a particular device.

## Validate the changed behaviour

Use a disposable Chrome window with sample tabs when testing cleanup, since the action closes duplicate tabs. Check the actual popup, settings page, shortcut, or toolbar path affected by the change.

- For duplicate handling, cover different fragments, queries and titles, pinned copies, active-tab preference, and tabs navigating during the run.
- For grouping, check complete coverage, explicit URL overrides, tab order, and fallback when the selected engine fails.
- For providers, check the outgoing data boundary and use synthetic tabs for the connection test. A successful connection test is separate from current-window grouping.
- For storage, check secret migration, local versus sync settings, cache invalidation, and incognito behaviour.
- For UI changes, follow [design](../docs/architecture/design.md), check keyboard focus and reduced motion, and inspect both popup and options layouts. Treat [design-qa.md](../docs/development/archive/design-qa.md) as historical evidence.

Keep changes focused. Preserve unrelated work, user data, legal text, and asset attribution. Add a regression test when behaviour changes and an existing fixture can demonstrate it. Describe which checks ran and which browser or provider checks remain unverified.

## Packaging

The release script requires Git, Node.js, Bash, `unzip`, and `shasum`:

```sh
npm run package:store
```

It packages the committed files, never the working folder, and stops when there are uncommitted changes or when the present commit is not the tag named after the manifest version. It writes `dist/foldnex-<manifest-version>.zip` and its `.sha256` file, replacing outputs with the same version. The commit stands in the `.sha256` file and in the archive's comment (`unzip -z`). To try an archive before the tag exists, run `npm run package:store -- --trial`: it takes the present commit and adds `-trial-<short commit>` to the file name. The script packages an explicit runtime file list, including `LICENSE` and the bundled third-party licences, and tests ZIP integrity. Inspect the archive's contents and manifest version; a separate SHA check is not required for the release workflow. It does not submit the extension or prove browser acceptance. See [Chrome Web Store preparation](../docs/development/chromewebstore.md) for listing disclosures, browser checks and the service-account API v2 submission path. A pending review is separate from approval or publication.

## Reports and proposals

Describe the problem, the resulting behaviour, and the checks performed. Do not include API keys, bearer tokens, exported browsing data, or provider response bodies. Send sensitive findings through [Security](SECURITY.md), not public issues.
