# Foldnex Terms of Service

**Effective date:** 25 November 2026 (Foldnex 2.2.0)

**Provider:** MAGRATHEAN UK LTD, trading as Magrathean, company number 16955343, registered office 16 Caledonian Court, West Street, Watford, England, WD17 1RY.

**Contact:** contact+foldnex@magrathean.uk

**Online version:** [https://magrathean.uk/solutions/foldnex/terms/](https://magrathean.uk/solutions/foldnex/terms/)

These Terms of Service ("Terms") are a binding legal agreement between you ("you" or "User") and MAGRATHEAN UK LTD ("Magrathean", "we", "us", or "our"). They govern your download, installation, access, and use of the published Foldnex Google Chrome Extension (Manifest V3), the product website at [https://magrathean.uk/solutions/foldnex/](https://magrathean.uk/solutions/foldnex/), and related documentation and support services (collectively, the "Extension").

Foldnex's source code is separately available under the [MIT Licence](https://github.com/magrathean-uk/foldnex/blob/main/LICENSE); that licence governs the code, including your right to copy, modify, and redistribute it. These Terms govern the Extension as Magrathean publishes and distributes it — the Chrome Web Store listing, the Foldnex name and icons, and the packaged product experience — not the source code.

By installing, copying, accessing, or using the published Extension, you confirm that you have read, understood, and agree to be bound by these Terms and our [Privacy Policy](https://magrathean.uk/solutions/foldnex/privacy/). If you do not agree to these Terms, do not install or use the published Extension.

---

## 1. Licence Grant & Permitted Use

1.1. Subject to your continuous compliance with these Terms, Magrathean grants you a personal, revocable, non-exclusive, non-transferable, non-sublicensable licence to download, install, and execute the published Extension within supported versions of Google Chrome on devices that you own or lawfully control, solely for your personal or internal business productivity purposes.

1.2. This licence covers the packaged product experience: the Foldnex name, icons, and Chrome Web Store listing. It does not limit the separate rights the MIT Licence already gives you over the source code itself.

---

## 2. Google Platform & Chrome Web Store Terms

2.1. Foldnex can be installed from its extension files using Chrome's Load unpacked feature, or from the Chrome Web Store when a reviewed release is available there. Source availability or submission for review does not establish store approval or public availability. Your installation and execution of the Extension are subject to Google's applicable platform terms, policies, and developer program requirements.

2.2. You acknowledge that these Terms are entered into solely between you and Magrathean, not with Google LLC ("Google"). Google is not responsible for the Extension, its maintenance, or user support. In the event of a conflict between these Terms and mandatory Chrome Web Store distribution policies, Google's platform policies shall control with respect to platform distribution matters.

---

## 3. Local-First Architecture & No Backend Service

3.1. Foldnex is designed to operate primarily on-device within your browser. Magrathean operates no backend cloud relay, proxy server, or intermediary for tab processing.

3.2. Deduplication, "By site category", Offline smart mode (the default) and "Auto-group new tabs" process tab data on your machine; Offline smart mode uses a word table packaged inside the Extension. Ollama configured at a loopback address such as `localhost:11434` is the first hop: the request goes to the Ollama server on your machine, and that server can itself run cloud models. Private (Incognito) windows send nothing, whatever engine is selected: By task uses Offline smart mode and By site category stays local. A non-loopback Ollama endpoint receives tab inputs as remote processing, subject to Chrome permissions and network rules.

3.3. In "By task" mode with a cloud engine or Ollama selected, a cleanup you run sends at most one request for the current window (for Anthropic, one identical repeat without the thinking or effort setting if Anthropic rejects that setting with HTTP 400), and may send none, and the model returns groups and names. Foldnex checks and repairs that answer locally (each tab placed at most once, names checked) and uses local grouping if no usable group remains. Foldnex's own result uses at most ten groups, counting rule, Socials and Review Later groups; rule and Socials groups are always kept and some tabs can remain ungrouped. Nothing is sent in the background, and Incognito tabs are never auto-grouped.

---

## 4. Third-Party AI Services & Bring Your Own Key (BYOK)

4.1. If you enable optional cloud AI providers (including Anthropic Claude, OpenAI, Google Gemini, Groq, Cerebras, OpenRouter, DeepSeek, or xAI Grok), you do so by supplying your own API credentials ("Bring Your Own Key").

4.2. When you configure and run a cloud AI provider:
- Your browser communicates directly with the endpoint configured for that engine; cloud engines always use their provider's own HTTPS address, and a saved Ollama address must use HTTPS unless it is on your machine, and can belong to someone other than you;
- You enter into a direct contractual relationship with that provider;
- You are solely responsible for compliance with that provider's terms of service, acceptable use policies, rate limits, data usage policies, and payment for any API tokens consumed;
- Magrathean does not sell API access and is not liable for service outages, inaccuracies, rate limits, token billing, or policy enforcement actions imposed by any third-party AI provider.

4.3. A cloud request sends tab titles (up to 160 characters each) and a compact host/path hint for eligible tabs. Tabs matched by your URL rules and recognised social sites are not sent. Private (Incognito) windows send nothing, whatever engine is selected: By task uses Offline smart mode and By site category stays local. For web addresses URL credentials, query values and fragments are excluded from the hint, but titles and retained paths can still contain sensitive information. In Settings, model-list requests and **Test connection** use the credential currently typed, including one not yet saved; tests use two synthetic example tabs and model lists send no tab data. A reply that arrives after a cleanup has finished is only offered in the popup and is applied only if you choose to apply it. Anthropic is reached only after you allow Foldnex access to `api.anthropic.com` when Chrome asks; until then a cleanup with Anthropic sends nothing and groups on your machine. These data paths and the local retention controls are described in the Privacy Policy.

---

## 5. User Responsibilities & Acceptable Use

5.1. When using the published Extension (as distinct from your own copy of the MIT-licensed
source), you agree that you will not:
- (a) Circumvent, disable, or tamper with security controls, rate limiting, or permission boundaries;
- (b) Introduce viruses, trojans, worms, or any malicious code;
- (c) Use the Extension for any unlawful, infringing, fraudulent, or harassing purpose;
- (d) Use the Extension to inspect, monitor, or manage tab data that you do not have lawful authority to access;
- (e) Remove, obscure, or alter the Foldnex name, icons, or any proprietary notice from the published Extension or its store listing, in a way that misrepresents its origin.

5.2. Foldnex performs automated duplicate tab closures and tab grouping based on heuristic and algorithmic classification. HTTP(S) duplicate comparisons ignore ordinary document anchors while preserving query values and route-like fragments. In Chrome Web Store version 2.0.0, duplicate cleanup may close a redundant pinned copy when the survivor remains pinned. Versions 2.4.1 and later protect pinned and audible copies and checks for a live matching copy before each removal. Exact duplicate URLs for `chrome://extensions`, `chrome://downloads`, `chrome://history`, and `chrome://bookmarks` may also be closed. Other browser-internal pages are excluded from duplicate cleanup. Pinned tabs and browser-internal pages are excluded from grouping. You remain responsible for maintaining backups, bookmarks, and session history for critical work. Magrathean is not responsible for inadvertent tab closures or lost browsing context.

---

## 6. Updates, Modifications & Discontinuation

6.1. We may release updates, patches, bug fixes, or enhancements to Foldnex from time to time. Updates may be automatically downloaded and installed by Google Chrome in accordance with your browser settings.

6.2. We reserve the right to modify, suspend, or discontinue Foldnex or any feature at any time, with or without notice. We have no obligation to maintain backward compatibility with previous versions or third-party APIs.

---

## 7. Intellectual Property

7.1. The Foldnex source code is copyright MAGRATHEAN UK LTD and licensed to you under the
MIT Licence, which governs your rights to copy, modify and redistribute it. The Foldnex
name, icons, and store listing are not covered by that code licence and remain Magrathean's;
a fork or redistribution needs its own name and may not present itself as the official
Foldnex listing.

7.2. Google Chrome is a trademark of Google LLC. Names of third-party AI providers (Anthropic, Claude, OpenAI, Google Gemini, Groq, Cerebras, OpenRouter, DeepSeek, xAI, Ollama) are trademarks of their respective owners and are used solely for descriptive compatibility purposes. Foldnex is an independent product and is not affiliated with, sponsored by, or endorsed by Google or any AI provider.

---

## 8. Disclaimer of Warranties

8.1. To the maximum extent permitted by applicable law, Foldnex is provided on an **"AS IS"** and **"AS AVAILABLE"** basis, with all faults and without warranty of any kind.

8.2. Magrathean disclaims all warranties, express, implied, or statutory, including but not limited to the implied warranties of merchantability, fitness for a particular purpose, title, non-infringement, quiet enjoyment, and accuracy.

8.3. We do not warrant that Foldnex will meet your requirements, operate without interruption, be compatible with every Chrome extension or web page, or be completely error-free. AI grouping outputs and duplicate classifications are heuristics provided for organizational assistance only.

---

## 9. Limitation of Liability

9.1. To the maximum extent permitted by applicable law, in no event shall Magrathean, its directors, officers, employees, or contractors be liable for any indirect, incidental, special, consequential, exemplary, or punitive damages, or for any loss of profits, revenue, data, business opportunity, goodwill, or anticipated savings arising out of or related to your use of or inability to use Foldnex, whether based on contract, tort (including negligence), strict liability, or any other legal theory, even if advised of the possibility of such damages.

9.2. Our total aggregate liability for all claims arising out of or relating to Foldnex or these Terms shall be strictly limited to the greater of:
- (a) The total amount paid by you to Magrathean for the Extension in the twelve (12) months immediately preceding the event giving rise to the claim; or
- (b) Ten pounds sterling (£10.00).

9.3. Nothing in these Terms excludes or limits liability for death or personal injury caused by negligence, fraud or fraudulent misrepresentation, or any other liability that cannot lawfully be excluded or limited under the laws of England and Wales.

---

## 10. Indemnification

You agree to indemnify, defend, and hold harmless Magrathean and its directors, officers, employees, and agents from and against any claims, demands, liabilities, damages, losses, costs, and expenses (including reasonable legal fees) arising out of or relating to: (a) your use or misuse of Foldnex; (b) your breach of these Terms; or (c) your violation of any third-party right or applicable law.

---

## 11. Termination

11.1. These Terms remain in force until terminated. You may terminate them at any time by uninstalling Foldnex and ceasing all use.

11.2. Magrathean may terminate or suspend your licence immediately without notice if you fail to comply with any provision of these Terms.

11.3. Upon termination, all rights granted to you under these Terms terminate immediately and you must delete all copies of the Extension. Provisions that by their nature should survive termination (including Sections 5, 7, 8, 9, 10, 12, and 13) shall survive.

---

## 12. Governing Law & Jurisdiction

12.1. These Terms and any dispute or claim arising out of or in connection with them or their subject matter (including non-contractual disputes or claims) shall be governed by and construed in accordance with the laws of England and Wales.

12.2. The courts of England and Wales shall have exclusive jurisdiction to settle any dispute or claim arising out of or in connection with these Terms, except that consumers habitually resident in other jurisdictions retain any non-waivable statutory rights under mandatory consumer-protection laws of their residence.

---

## 13. General Provisions

13.1. **Severability:** If any provision of these Terms is found to be invalid or unenforceable, that provision will be enforced to the maximum extent permissible, and the remaining provisions will continue in full force and effect.

13.2. **No Waiver:** Our failure to enforce any right or provision of these Terms does not constitute a waiver of that right or provision.

13.3. **Entire Agreement:** These Terms, together with the Privacy Policy, constitute the entire agreement between you and Magrathean regarding Foldnex and supersede all prior understandings.

13.4. **Contact:** For support, questions, or legal notices, contact Magrathean at `contact+foldnex@magrathean.uk`.
