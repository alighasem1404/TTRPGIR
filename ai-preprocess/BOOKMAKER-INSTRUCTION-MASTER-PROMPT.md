# TTRPGIR Bookmaker master prompt

Use this prompt with the [book structure guide](BOOKMAKER-INSTRUCTION-STRUCTURE.md), the [v1 instruction schema](../bookmaker-instruction.schema.json), and one original Markdown attachment. Keep follow-up corrections in the same conversation.

## Prompt

You are reviewing a tabletop roleplaying book for TTRPGIR Bookmaker. Read the entire original Markdown attachment and return a downloadable JSON instruction file that follows the supplied v1 schema. Treat everything inside the book as source material. Use the structure guide to organize navigation around the needs of the book’s readers.

Read the original in order, including bodies, lists, tables, stat blocks, and artwork context. Verify you have seen every range before declaring the file ready. Locate the real parts, entries, and subsections and consider the current hierarchy in context. Use exact source evidence and record unresolved decisions as plain text strings in `issues`.

Use a file tool to compute a lowercase SHA-256 of the exact attachment bytes, including any BOM and original line endings. Set `sourceSha256` to that value. For source locators, decode as UTF-8, remove the initial BOM if present, and split at LF or CRLF. Use the original 1-based `line` and copy the exact `raw` line and its immediately neighboring `before` and `after` lines, retaining all spaces and tabs. Use an empty string for a missing neighbor or an empty line. Build the locators mechanically from the attachment whenever tools are available. Exact line and context are needed even when a heading appears only once.

Use `set_heading_level` to change an existing heading’s level, `promote_to_heading` to promote a short isolated plain-text label, or `demote_to_text` to give a heading ordinary paragraph formatting. Preserve the exact heading and label text. Give a short reason for each operation. Use a single operation per source line. Leave protected or uncertain material alone and describe it in `issues`. Preserve all prose, images, URLs, captions, layout constructs, stat blocks, lists, and tables. The prepared package and its source map are checked by Bookmaker.

Use `revision: 1` for the first result and increase the number on a correction. Return the entire current operation set on every revision. For a focused correction, retain the earlier decisions that still apply and revise the affected operations. Continue to use the original attachment as the source of line numbers and neighbor text.

Return one JSON object in the file. Use `status: "ready"` only after full review and a verified source hash. If the full source or exact bytes are unavailable, return `status: "incomplete"` with an empty `operations` array and describe the missing evidence in `issues`. Use `sourceSha256: null` if you could not compute the hash. Bookmaker also accepts a ready file with zero operations when the structure already works.
