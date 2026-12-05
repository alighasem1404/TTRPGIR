# TTRPGIR Bookmaker

Open Bookmaker to import Markdown, edit headings, and attach a matching PDF to recover missing artwork. The Reader opens both Bookmaker ZIPs and standalone Book JSON files. See [Book JSON and ZIP format](BOOK_FORMAT.md) for the package layout.

## Prepare a book with ChatGPT instructions

1. With Node.js 24 and Python 3.10 or newer, install the extraction dependencies with `python -m pip install PyMuPDF Pillow`. Pillow is used only when packing with `--webp` to reduce image size. Set `BOOKMAKER_PYTHON` to the full Python executable path if needed.
2. Run `node scripts/prepare-bookmaker.mjs extract "book.md" "book.pdf" "book-review"` with matching source and PDF revisions. Open `book-review/review.html`, choose the PDF artwork that matches each source reference, and save the downloaded `image-approvals.json` in that same folder. Unselected references keep their original links. Extraction reports images without supported PDF raster objects.
3. Run `node scripts/prepare-bookmaker.mjs pack "book.md" "book-review" "book-prepared.zip"`. Add `--webp` to compress approved PDF images as WebP while preserving the original candidate files and source mapping. Read the adjacent report for unresolved images or unmapped source lines. Conflicting approvals for a reused URL keep its original link.
4. Choose **Copy Master Prompt** in Bookmaker and paste it into the book’s ChatGPT conversation. Attach the original Markdown, [structure guide](ai-preprocess/BOOKMAKER-INSTRUCTION-STRUCTURE.md), and [instruction schema](bookmaker-instruction.schema.json). Save the returned instruction JSON. The exact original bytes identify the book source. The prepared ZIP carries its source-to-block map for Bookmaker.
5. In Bookmaker, choose **Apply book instructions**, select the prepared ZIP and instruction JSON, and choose **Apply instructions**. Bookmaker checks both files and opens the applied preview. Inspect the pages and artwork, or choose **Review changes** to see the edited headings. For corrections, ask the same chat for a complete replacement instruction file, then choose **Apply revised instructions**.
6. After review, choose **Validate and export ZIP**. The resulting ZIP opens in the existing Reader. Keep the prepared ZIP and the instruction set to reproduce any revision. If you make manual edits, use the regular export under **Other book tools** to keep them.

This workflow applies heading edits and the V2 reading order. It moves the verified material before the Introduction to Back Matter, retaining any artwork that belongs to the Introduction. For books without an Introduction, it can move self-contained administrative parts or entries. Run the current preparation command again on older prepared ZIPs to enable Back Matter moves. Existing heading instruction files still work. The hosted application processes the ZIP and instructions in the browser.

## Live Chat Sync (GPT prototype)

Use the same Custom GPT chat to analyze and edit a complete Markdown book, publish revisions directly to Bookmaker, and read user feedback for the next revision. Bookmaker is the live preview and manual editing tool. No provider CLI, local installation, or model API key is required once the owner deploys the shared HTTPS sync service. The existing local AI workflow remains optional. See the [setup and Demo test](ai-preprocess/CHATGPT-SYNC-SETUP.md) and [Bookmaker GPT instructions](ai-preprocess/CHATGPT-BOOKMAKER-GPT.md).

## Local AI Assistant (optional)

### Hosted Bookmaker — no Git checkout required

After the GitHub Pages build is published, open [Bookmaker](https://alighasem1404.github.io/TTRPGIR/bookmaker.html), choose **AI Assistant**, select the provider mode, and copy the displayed one-time PowerShell setup command. It downloads the installer and the 11 explicitly listed AI runtime files from the site's `ai-runtime/manifest.json` (with SHA-256 verification). It does not download another copy of Bookmaker, any user book, or a Git repository. Approve missing dependency installations and optional subscription login when prompted. An optional, separately approved Windows sign-in startup command can restart the service after reboot; otherwise its launcher is saved at `%LOCALAPPDATA%\TTRPGIR\BookmakerAI\Start-Bookmaker-AI.cmd`.

Keep the original website tab open. If your browser requests local network access, allow it. The local runtime prints a one-time pairing code; enter it in the website's **Pair securely** panel. A separate origin-scoped token permits only the official hosted origin, persists across service restarts, and can be revoked with **Disconnect this browser**. The browser never receives the local development token. Once paired, the hosted interface checks and runs the selected local subscription CLI through the restricted companion API. Jobs are saved under `%LOCALAPPDATA%\TTRPGIR\BookmakerAI\data`, not on GitHub. You still approve each AI request; ordinary chat/API billing is not changed. If the service is stopped, the browser cannot start it by itself.

### Development from Git

On Windows, clone or pull the Git checkout and double-click `Start-Bookmaker-AI.cmd`. It checks prerequisites and offers to install missing Node.js 24+, PowerShell 7, and the selected Claude/Codex CLI, then starts the local AI service. Keep its terminal open. The existing Live Server Bookmaker at `http://127.0.0.1:5501/bookmaker.html` (or port 5500) connects automatically, without switching origins or losing the current draft. Alternatively run `Start-Bookmaker-AI.cmd -OpenLocal` to open `http://127.0.0.1:5510/bookmaker.html` immediately after setup. The CLI flags `-Mode gpt`, `-Mode claude`, `-Mode both`, or `-Mode none` control optional provider setup; the Bookmaker settings independently control which providers run jobs.

1. Open **Settings** and select **GPT only**, **Claude only**, or **Both**. Model fields are optional; omitted models use CLI defaults. Only your selected provider(s) are needed.
2. Expand **Setup & diagnostics** and check requirements. The startup CMD offers to install missing prerequisites using WinGet or npm, and can guide you through subscription sign-in. Its terminal shows each setup step. Windows installation buttons in the app also use fixed, approved installation commands. If WinGet is unavailable, use the official installation guide. If software was installed during the session, restart the companion to refresh its PATH.
3. With Markdown loaded, select **Analyze & prepare book** and approve sending it to the selected AI. The companion runs the existing validated V2 materializer in a private isolated workspace, retaining progress, model calls, and the original source. GPT-only and Claude-only use a single independent plan; Both uses the existing cross-review workflow. Review the audit, then download the Markdown or apply it to an unedited preview. If you already edited the package or recovered images, the candidate must be downloaded/imported separately to protect your work.
4. For book-specific fixes, select the current entry, neighboring entries, or entire book, describe the issue, and select **Propose corrections**. Review the proposed intact block moves and subordinate-heading edits before applying. Source issues remain visible and can be turned into focused instructions. Existing content, assets and stat blocks are protected; unsupported or ambiguous repairs are reported, not guessed. One-level undo protects later edits by refusing to undo over a changed preview.
5. Interrupted jobs can be resumed from the UI. Logged token usage is shown separately from subscription limits. The local service binds only to loopback, accepts its own page and the explicit ports 5500/5501 on localhost/127.0.0.1, and uses a session token. It does not expose source folders or permit arbitrary shell commands. The AI panel checks the connection with a visible status dot and last-checked time, automatically every five seconds while open.

The published GitHub Pages version remains a manual Bookmaker until the local runtime is installed and paired. Development checkout AI jobs are stored under ignored `ai-preprocess/local-ai/`, separate from the previous V2 batch output. Live AI requests have the normal subscription limits and require user consent. No Ollama or API keys are required. No duplicate ZIP is needed.

Build just the hosted runtime locally with `node scripts/build-hosted-ai-runtime.mjs`; check its manifest with `powershell -File scripts/install-hosted-ai.ps1 -VerifyOnly -SourceDirectory dist/ai-runtime`. This verification does not install or contact providers. The Pages build includes the runtime automatically.

Test the local AI engine without contacting providers with `node --test scripts/test-bookmaker-ai.mjs scripts/test-ai-structure-v2.mjs`. Test the AI controls in the offline browser with `node scripts/smoke-pages.mjs --source-file --ai-only`.

## Book parts and image blending

H1 headings form collapsible part groups in the Maker and Reader contents. A part with introductory content (or no child entries) has its own clickable page; a part with no body and following H2 entries is a navigation label only. H2 pages never display the parent H1 or its introduction. Use the chevron beside a part (or **Collapse all parts**) to manage long books. Search temporarily opens matching parts, and page navigation opens the active part. H1 headings remain editable through **Edit headings**. Older packages are normalized on opening; export in the Maker to save the updated structure.

In **Edit preview**, click an image, choose **Blending → Multiply**, and save. The image blends with the page background without modifying the source image file; choose **Normal** to revert. The option is preserved in JSON and ZIP exports. The Maker workflow is in the right inspector (below the preview on narrow screens), and **Book theme** is collapsed initially.

## Update an older book

1. Open its JSON or ZIP in Bookmaker.
2. Select **Reprocess book** in the workflow panel and review the available updates.
3. Select **Apply updates**, then export a new JSON or ZIP. If the book is already current, no changes are needed.

Reprocessing works on the loaded package, so existing text edits, chapter order, image assets, and the chosen palette are retained. The original file is not overwritten.

## Restore missing images and stat blocks from the original Markdown

1. Open your existing JSON or ZIP in Bookmaker.
2. Choose **Restore from Markdown** and select its original Markdown file (or use the current loaded Markdown).
3. Choose **Missing images** and review image previews, the source page, and suggested entry and insertion position. Nothing is selected automatically. **Select suggested** selects only confidently placed images without possible duplicate or replacement matches.
4. Select any other images you want and choose their destinations. Apply **Restore selected images**, then export the updated package.

This adds selected image blocks and any required assets without reimporting the book or changing existing text, headings, entry order, captions, palette, or bundled and recovered images. An image's original URL may still need repair through the existing image recovery workflow if its host is unavailable.

For an older book whose monster wrappers were lost, choose **Stat blocks** instead. Review the suggested first and last included blocks, then select the groups to recover. The tool can merge redundant legacy monster entries into the preceding entry (and merge internal entry boundaries when one stat block spans several entries); all existing blocks remain in their original order and retain their edited content. You can leave a legacy entry separate by clearing its optional merge checkbox. Apply **Recover selected stat blocks** and export the result. Image and stat-block updates are applied separately.

## Link blocks

In **Edit preview**, choose **Add below** and set **Format** to **Link** to enter display text and an HTTP or HTTPS destination. Existing paragraph blocks can be converted to links, and existing link blocks can be edited directly. Standalone Markdown links import automatically; **Reprocess book** upgrades standalone links in older packages.

## GitHub Pages

In the repository’s **Settings → Pages**, select **GitHub Actions** as the publishing source. The [Pages workflow](.github/workflows/pages.yml) builds and tests the site, publishes it on pushes to `main`, and verifies it at the resulting Pages URL. The Reader is the home page and links to `bookmaker.html`.

The workflow publishes the app, its bundled dependencies, and the Euphoria demo files listed in the build script. Bookmaker processes files selected by a visitor in the browser. Existing web image URLs are still loaded from their original hosts.

The main English Euphoria demo includes a **Stat block example** entry showing Abelard's complete monster stat block in Bookmaker and the Reader.

The version beside **CONTENT LAB** identifies the running app, independently of the book schema version. The base version is defined in `app-version.js`. Local development shows `v0.2.0-local`; GitHub Pages builds append the workflow run number (and retry attempt, when applicable), such as `v0.2.0+123`. Hover over the badge on a published build to see its commit identifier.

## Build and test locally

Use Node.js 24 and Chrome. If Chrome is installed in a nonstandard location, set `CHROME_BIN` to its executable path.

```sh
npm install --ignore-scripts --omit=optional --no-save --no-package-lock pdfjs-dist@6.5.438
node scripts/build-pages.mjs
node scripts/smoke-pages.mjs
```

The build writes `dist/`. The smoke test serves it under `/TTRPGIR/` and exercises Markdown import, heading edits, PDF recovery, ZIP export, and Reader import. To run the same check against a deployed site, pass its base URL to `scripts/smoke-pages.mjs`.
