# bookmaker-zip-toolkit

Homebrewery `.md` + its exported PDF → TTRPGIR Bookmaker ZIP. Start with MASTER_PROMPT.md.

- tools/extract_pdf_images.py — step 1: PDF images → matched to .md links (mapping.csv, review.png)
- tools/v2_structure.mjs      — step 2: prepare chunks/anchors, then build .web.md from a v2 plan (project materializer)
- tools/build_bookmaker_zip.py — step 3: Bookmaker's own import + ZIP export, then Reader check
- bookmaker/                   — copy of the Bookmaker/Reader app files used headlessly (from TTRPGIR)
- policy/                      — v2 structure policy, plan schema, web policy, book format
- examples/                    — Golden Dungeons approved plan + resulting tree

When the Bookmaker app or v2 materializer changes, refresh bookmaker/ and bookmaker/scripts/ai-structure-v2.mjs
from the repo so the ZIP stays compatible.

## Local LLM (Ollama) — one command on Windows
    ollama pull gpt-oss:20b
    python -m pip install pymupdf pillow numpy playwright
    pwsh -File run-local.ps1 -Md "C:\books\Book.txt" -Pdf "C:\books\Book.pdf"
Rules do the mechanical structure; the model only answers JSON-forced questions (chunk summaries,
"which subsections deserve their own entry", purpose). -NoLlm = rules only. Output lands next to the .md
in "<name> - bookmaker\": the ZIP, reader-check-1.png, work\pdf\review.png, work\v2\tree.txt, local-llm.log.
