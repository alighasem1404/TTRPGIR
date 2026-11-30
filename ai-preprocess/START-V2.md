# Start Cat Court — v2 full-book conversion

Cat Court has been approved. To test the new pre-Introduction-material-at-the-end rule on the next title, run just **CT 6**:

```powershell
cd C:\Projects\TTRPGIR
pwsh -File scripts/run-ai-structure.ps1 -JobId CT-6-d449f7749993
```

Repeat this exact command to resume CT 6; the result will be `ai-preprocess/v2/output/CT 6.web.md` with `CT 6.review.md`. The existing Cat Court output is untouched.

Run these commands from PowerShell 7. There is no need to start Ollama, run the old preprocessing batch, prepare all 149 books again, or delete old outputs.

```powershell
cd C:\Projects\TTRPGIR
# Optional: verify both existing subscription logins and prepare the input bundle.
pwsh -File scripts/run-ai-structure.ps1 -CheckOnly
# Run ONLY the original Cat Court pilot, with Claude and GPT.
pwsh -File scripts/run-ai-structure.ps1
```

If you need to sign in again, use `claude auth login` or `codex login` as appropriate and select your subscription account; the launcher does not use API-key billing. Run only one v2 launcher for a given book at a time. The models are sent the book through your authorized coding-agent subscriptions, so the usual plan limits apply.

## Progress and resume

The launcher first validates the original Cat Court source checksum and prepares 33 numbered chunks of the 13,144-line source. It runs three stages, using only two models:

1. Claude: original source, full-book plan and mechanically generated draft.
2. Independent GPT: original source only, full-book plan and draft.
3. Final GPT: original and both plans/drafts/reviews; complete reconciled structural plan.

During each review, the terminal points to the saved provider log. A review can take substantial time; use the indicated log if you need to see progress. On an interrupted connection or subscription limit, rerun exactly the same launcher command after the issue is resolved. The launcher reuses validated plans and any valid saved candidates. It retries a locally rejected candidate once by default (`-Attempts 2`), providing the validator's actual diagnostic; provider failures stop safely instead of repeatedly making provider calls. If a plan cannot be validated, no final output is accepted. `-PrepareOnly` builds the local source bundle with no provider call.

If GPT explicitly returns `status: incomplete`, the launcher switches that GPT stage to a checkpointed source-coverage recovery: groups of four consecutive numbered chunks are reviewed separately, then the same model synthesizes the complete structural plan from all completed group findings. This avoids requiring a second oversized raw-book read in a single context. Incomplete provisional plans are not accepted. Each ready group is saved and reused after an interruption. The independent GPT group reviews still receive no Claude plan/draft; the final GPT stage retains both independent reviewers' validated results. This fallback makes additional GPT calls only when an incomplete GPT plan has been encountered.

## Result and inspection

The successful pilot creates:

- `ai-preprocess/v2/output/Cat Court Sample.web.md`
- `ai-preprocess/v2/output/Cat Court Sample.review.md`

Import the `.web.md` into Bookmaker. Use the review to inspect the proposed architecture, actual H1/H2/H3 tree, structural changes, full source-range placement, and remaining issues. Verify world lore, player character sections, NPCs and adventures, and ensure stat blocks remain intact. The candidate must be approved by you in the preview; the local checker verifies preservation and supported structure, not editorial quality.

No original books, v1 outputs, or application files are overwritten. Named v2 results are also preserved if you edit them. Actual immutable stage plans/drafts/reviews and raw attempts live in the isolated run directory printed at startup. The run ID is tied to the source, prompt, schema and materializer, so a changed workflow produces a separate run rather than reusing an incompatible plan.

Only the Cat Court pilot is selected by default. Do not start a full-collection run until the pilot is approved. Other individual jobs can later be selected with `-JobId <manifest-job-id>`.
