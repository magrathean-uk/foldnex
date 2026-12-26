<p align="center">
  <img src=".github/icon.png" width="96" height="96" alt="">
</p>

<h1 align="center">Foldnex</h1>

<p align="center">A free browser extension that removes duplicate tabs and sorts the rest of a window into named tab groups.</p>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/foldnex-tab-organizer/iidmcfmbpmklepkklmjiaknjjjjajfjf?hl=en-GB">Chrome Web Store</a> ·
  <a href="https://magrathean.uk/solutions/foldnex/">Website</a> ·
  <a href="https://github.com/magrathean-uk/foldnex/tree/main/docs">Documentation</a> ·
  <a href="https://magrathean.uk/solutions/foldnex/privacy/">Privacy</a>
</p>

- A **Manifest V3** extension in plain JavaScript, for Chrome 120 or later. There is no build step and no runtime dependency.
- Works on one Chrome window at a time. It closes only exact duplicate tabs, with the same whole address and the same title, and leaves pinned and audible tabs alone.
- Grouping is local by default: Offline smart mode runs on your device and sends nothing. Cloud providers and an Ollama server on your computer are optional; Chrome asks before Foldnex may contact one.
- Without content scripts, it never reads page bodies, cookies, keystrokes or form entries. With a cloud engine or Ollama, a cleanup you run sends at most one request for the current window (Anthropic only: a second, identical request without the thinking or effort setting after an HTTP 400 that rejects it): tab titles and a host and path hint. Private windows send nothing.

## Documentation

- [User guide](docs/user-guide.md): setup, engine choices, rules, memory controls and troubleshooting
- [Reference](docs/reference.md): engines and provider rules, settings, privacy boundaries, packaging and a map of the source
- [Documentation index](docs/index.md), [changelog](CHANGELOG.md) and [product contract](docs/architecture/product.md)
- [Privacy](docs/legal/privacy.md), [terms](docs/legal/terms.md) and [licensing](docs/legal/licensing.md)
- [Contributing and validation](.github/CONTRIBUTING.md) and [support](.github/SUPPORT.md)

### Getting started

Install from the Chrome Web Store, or load the source:

1. Clone or download this repository.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Choose **Load unpacked** and select the directory that contains `manifest.json`.

Open the popup and choose **Clean up and group**, or press `Alt+G` (Windows, Linux) or `Control+Shift+G` (macOS). `Alt+U` or `Command+Shift+U` ungroups the window. To run the tests, use `npm test`.

## Features

- Removes exact duplicate web pages in the current window, checking that a matching copy is still open before each closure.
- **By task** groups tabs by purpose with a local engine on your device or, if you choose, with at most one request per cleanup to a cloud model or Ollama (Anthropic: a second, identical request without the thinking or effort setting if Anthropic rejects it with HTTP 400).
- **By site category** groups by address only, with a deterministic local taxonomy and no model request.
- Explicit URL rules and Socials take precedence and are never sent to a model.
- Says before the click how many tabs will close, lists them, and says where tab data may go.
- Remembers your group renames and reuses the result for an unchanged window.
- Optionally files new tabs into matching groups, entirely on the device.
- Engines: Offline smart mode; the cloud engines Anthropic · Claude, Cerebras, DeepSeek, Google Gemini, Groq, OpenAI, OpenRouter and xAI · Grok, each with your own API key; and Ollama.
- Popup, toolbar and keyboard-shortcut workflows.

## Screenshots

<p align="center">
  <img src="store-assets/screenshots/01-popup.png" width="32%" alt="The popup with the cleanup button and tab count">
  <img src="store-assets/screenshots/02-grouping-engines.png" width="32%" alt="Settings: the grouping engine chooser">
  <img src="store-assets/screenshots/04-rules-and-memory.png" width="32%" alt="Settings: rules and memory">
</p>

More are in [store-assets/screenshots/](store-assets/screenshots/).

## Security

Do not open a public issue, discussion or pull request for a suspected vulnerability. [SECURITY.md](.github/SECURITY.md) explains how to report one privately.

## Licence

The source is open source under the [MIT licence](LICENSE). Using the published extension is covered by the [terms of service](docs/legal/terms.md); [licensing](docs/legal/licensing.md) explains how the two fit together. The bundled Material Symbols font keeps its Apache-2.0 notice and the bundled potion-base-4M word table its MIT notice: see [third-party notices](docs/legal/third-party-notices.md).

## Credits

Published by MAGRATHEAN UK LTD. The local engine uses the potion-base-4M word table from minishlab.
