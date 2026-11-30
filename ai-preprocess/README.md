# TTRPGIR AI batch preprocessing

> **Legacy v1 workflow:** This heading-only pipeline and its local judge are superseded for new work by [Whole-book structure conversion v2](STRUCTURE-REVIEW-V2.md). The Cat Court pilot now runs with `pwsh -File scripts/run-ai-structure.ps1`; see [V2 startup and resume instructions](START-V2.md). Keep existing v1 outputs/checkpoints for reference. Do not resume the old launcher for new structural work.

This is a preparatory workflow for Bookmaker: two independent reviewer models propose heading edits, a local model arbitrates differences, and a deterministic script produces a conservative corrected Markdown draft. No changes to Bookmaker itself are required. Import the resulting `merged.md` into Bookmaker, not the raw Homebrewery file.

## One-time setup (Windows)

1. In Cindy, connect your authorized Claude (Claude Code) and OpenAI (Codex) plans. Provider usage limits and fees still apply. Use independent reviewer roles, not a single conversation that sees both reviews. A normal cloud chat app is not necessarily a locally running model.
2. Install Ollama for Windows from <https://ollama.com/download/windows>, open PowerShell, and run `ollama pull gpt-oss:20b`. Start Ollama and run `ollama run gpt-oss:20b` for a quick test, then `/bye` to exit the chat. Leave the Ollama background service running. `ollama ps` shows GPU/CPU usage while the model is loaded. The 14 GB model should fit on an RTX 3090 with a moderate context window; actual utilization and speed depend on available VRAM.
3. Open PowerShell in `C:\Projects\TTRPGIR` and run `node scripts/ai-preprocess.mjs prepare`. Node 24 is required (already installed on the project machine). This creates the input and jobs folders.
4. Copy **original** Homebrewery `.md`, `.markdown` or `.txt` books into `ai-preprocess/input/` (folders are supported). Do not add earlier corrected copies, review reports, or PDFs. Source books sent to Claude/GPT go to their corresponding providers; include only material you are allowed to send there.
5. Run `node scripts/ai-preprocess.mjs prepare` again. It creates the manifest and one immutable source snapshot and heading outline per file. Identical inputs retain their existing jobs; changed source files get new job IDs. Keep the originals in the input folder.

## Start the batch

Open a Cindy task with this project folder as its workspace, and use the prompt in `CINDY-TASK.md`. Start with one book, check the results, then tell Cindy to process the full manifest. If its multi-agent version cannot delegate to both harnesses, the fallback in that file uses two independent batch tasks instead. No individual book attachment is necessary.

### Direct batch launcher when Cindy cannot delegate

The PowerShell 7 launcher `scripts/run-ai-batch.ps1` calls the installed, authenticated **Claude Code** and **Codex** CLIs directly. It starts a separate read-only review for each provider and book, captures structured results, validates them before accepting the patch, and runs the existing local merge. Unlike running just `validate` and `merge`, this actually creates the missing reviewer patches. It does not use the ordinary chat interfaces, and the coding-agent subscription limits still apply. Use only authorized subscription accounts and material permitted to be sent to those providers.

If Claude Code is missing, install it separately using `winget install Anthropic.ClaudeCode`. Reopen PowerShell 7 and sign in with `claude auth login` (subscription account, not API billing). Check with `claude auth status` and `codex login status`.

From the project root:

```powershell
# Check dependencies and sign-ins without sending books to AI
pwsh -File scripts/run-ai-batch.ps1 -CheckOnly
# Process one pending book as a genuine pilot
pwsh -File scripts/run-ai-batch.ps1 -Limit 1
# Process all remaining jobs, automatically merging each one
pwsh -File scripts/run-ai-batch.ps1
```

`-Agent gpt` or `-Agent claude` runs just one reviewer across the manifest; use the default `both` to generate both patches and merge. `-JobId <id>` targets one book, and `-NoJudge` explicitly requests consensus-only merging. Do not run two launchers for the same reviewer simultaneously. Every successful patch is a checkpoint; rerun the same command to resume after a provider limit, authentication issue, invalid result, or interruption. Before making a new review call, the launcher checks saved candidates from previous attempts. It can automatically recover recognized encoding corruption (such as a mangled curly apostrophe) or harmless heading-whitespace discrepancies when the original heading level and title can be verified at the exact line; the actual source whitespace is preserved during recovery. A well-formed proposal that exactly matches its source line but falls outside the heading-only policy (such as a list-item label, protected line, or rewritten title) becomes a manual-review issue that retains the proposed change; it is never applied. Recovered candidates must pass normal validation, just like newly generated candidates. A failed attempt's original output is retained in `jobs/<id>/runner/<agent>/...` for diagnosis. Candidates with missing/mismatched checksums, unresolvable stale anchors, duplicate edits or malformed results still require a valid replacement. If one of these candidates is rejected, the launcher leaves that book pending and continues to other books, listing postponed reviews at the end and returning a nonzero exit status. A provider interruption, source-integrity failure, or local processing failure still stops the batch. It logs a warning if a model returns an empty patch; such an output still needs a quality spot-check.

If the user wants Cindy to start the launcher, give it the explicit instruction to execute `pwsh -File scripts/run-ai-batch.ps1` and wait for the result, not merely run validation/merge again. Running it yourself from a terminal is equally valid and removes the need for Cindy's cross-provider delegation. For a new set of input files, rerun `node scripts/ai-preprocess.mjs prepare` first.

## Results

Each `ai-preprocess/jobs/<id>/` directory holds:

| File | Purpose |
|---|---|
| `source.md` | Exact original source snapshot |
| `job.json` | Original filename and source checksum |
| `outline.json` | Line-numbered headings and protected regions |
| `claude.json` | Claude's independent patch and issues |
| `gpt.json` | GPT's independent patch and issues |
| `merged.md` | Corrected Markdown draft for Bookmaker |
| `review.json` | All applied edits, unresolved issues, and judge decisions to spot-check |

Every completed merge also creates a named Markdown and review report in `ai-preprocess/output/`, preserving the original title and input subfolders (for example `Euphoria Demo.fixed.md` and `Euphoria Demo.review.json`). Import the named `.fixed.md` directly into Bookmaker; there is no need to browse hashed job folders. If two sources share a title within a folder, their job IDs disambiguate the filenames. Internal checkpoints remain unchanged. The named copies are not overwritten if you have edited them. For books merged before this feature was added, run `node scripts/ai-preprocess.mjs export` to generate named copies without AI calls. For now the review report is a separate JSON checklist; Bookmaker does not automatically display it. Do not edit the internal generated `merged.md` in place if you plan to run the merge again.

## Commands

Run from the project root:

```powershell
# Scan/resume whenever files are added
node scripts/ai-preprocess.mjs prepare
node scripts/ai-preprocess.mjs status
# Once reviewers complete their patches, validate them
node scripts/ai-preprocess.mjs validate --agent claude
node scripts/ai-preprocess.mjs validate --agent gpt
# Recover a saved candidate for one job, without an AI call
node scripts/ai-preprocess.mjs recover --agent gpt --job <id>
# Merge all jobs with local arbitration
node scripts/ai-preprocess.mjs merge --judge
# Or merge without local AI (agreed safe edits only)
node scripts/ai-preprocess.mjs merge
# Collect named copies of previously completed books (no AI calls)
node scripts/ai-preprocess.mjs export
```

To process just one job, add `--job <id>` to status, validate or merge. Find the ID in `manifest.json`. Re-running prepare retains valid patches; unchanged merged jobs are skipped. If the local judge was unavailable, rerun with `--judge` after Ollama is running. If a patch is invalid, ask that reviewer to correct it and rerun. Never delete originals to restart the pipeline.

## What is automatic and what is not

The script validates source checksums and exact line anchors, preserves every line ending, allows only heading-prefix changes with identical heading text, blocks changes inside stat blocks and other protected regions, and never rewrites body text. Both reviewers' high-confidence agreements are applied. A high-confidence local judge selection may also be applied if it passes the same checks, and is still listed for pilot spot-checking. If there is no sufficiently confident decision, the original line remains and the dispute is reported. This cannot certify semantic correctness; model confidence is not calibrated and both models can make the same mistake.

The local judge checkpoints each completed group of decisions in `judge-progress.json`. Malformed or incomplete model responses are retried in smaller groups; persistent individual formatting failures are reported for human review instead of stopping the batch. If Ollama is unavailable, existing decisions and the consensus draft are preserved, and rerunning the launcher resumes only the unfinished disagreements without re-running the cloud reviewers.

Missing headings, malformed structures, intended text changes, and other content issues are reported rather than automatically applied. This deliberate limit protects your source; expand the correction language after benchmarking a pilot. The workflow relies on Cindy successfully running authorized agents and Ollama being available; it does not bypass provider limits or guarantee full unattended completion.
