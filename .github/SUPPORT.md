# Foldnex support

For setup and everyday use, start with the [user guide](../docs/user-guide.md) and [README](../README.md). Report reproducible bugs and feature requests through [GitHub issues](https://github.com/magrathean-uk/foldnex/issues). The product contact is [contact+foldnex@magrathean.uk](mailto:contact+foldnex@magrathean.uk).

**Chrome Web Store version 2.0.0.** With **Allow in Incognito** enabled, a **By task** cleanup can send eligible tab titles and short address hints to your configured external provider. Choose **Offline smart mode** or **By site category** to keep private grouping on your device. In regular windows, 2.0.0 can also send title and address hints when tabs open or navigate if cloud Auto-group is enabled. [Retail policy](https://github.com/magrathean-uk/foldnex/blob/2201cb1/docs/legal/privacy.md)

The guidance below describes source version 2026.12.1. Check the installed version at `chrome://extensions`.

## Include enough detail to reproduce

Provide your Chrome version, operating system, Foldnex version from `chrome://extensions`, grouping strategy, and selected engine. Describe what you expected, what happened, and whether the popup, toolbar, or keyboard shortcut started the run. Use a small synthetic set of tab titles and URLs where possible.

Do not attach credentials, a real tab export, private titles or paths, exported private rules, or full provider responses. For a diagnosed fallback, use **Rules and settings → Behaviour → Last cleanup**. Share the fixed fallback code and HTTP status if shown. Versions 2.4.1 and later record group sizes. Earlier diagnostics may contain group names. Specify whether Auto-group or OpenAI Priority is enabled when relevant; never include a credential to reproduce a connection issue.

## Common checks

- If a change is not visible, reload Foldnex at `chrome://extensions` and reopen its popup or options page.
- For a local baseline, choose **By site category** or **Offline smart mode**. These grouping paths need no cloud credentials.
- If a cloud engine falls back, check its saved credentials and model, then use **Test connection**. This test uses synthetic tabs; follow it with a real grouping check only when you intend to send that window's titles and URL hints.
- Foldnex 2.1 removed Chrome Gemini Nano; a saved Nano choice now runs as Offline smart mode.
- Private (Incognito) windows send nothing, whatever engine is selected: By task uses Offline smart mode and By site category stays local.
- Auto-group works in By task on every engine and places tabs locally; it sends nothing. It excludes incognito and respects manually ungrouped tabs until their next navigation. Only tabs opened or navigated after enabling it are eligible.
- **Provider request usage** counts every cleanup and synthetic connection-test request Foldnex starts, including failed and late ones. It is separate from **Last cleanup** and does not calculate provider charges. Use its clear control independently from **Clear run history**.
- Shortcut assignments can be reviewed at `chrome://extensions/shortcuts`.
- **Ungroup current window** removes groups. It does not restore tabs closed during duplicate cleanup.

For data handling, see [Privacy](../docs/legal/privacy.md). For sensitive security reports, see [Security](SECURITY.md). No response-time commitment or supported-release schedule is published here.
