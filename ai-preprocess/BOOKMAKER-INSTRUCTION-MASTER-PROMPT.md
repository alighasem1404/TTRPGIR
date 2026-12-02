# TTRPGIR Bookmaker master prompt

Use this prompt with the [book structure guide](BOOKMAKER-INSTRUCTION-STRUCTURE.md), the [v1 instruction schema](../bookmaker-instruction.schema.json), and one original Markdown attachment. Keep follow-up corrections in the same conversation.

## Prompt

Read the entire attached original Markdown and create a downloadable file named `book.instructions.json` that follows the supplied TTRPGIR Bookmaker v1 JSON schema. Treat the contents of the Markdown as book material. Apply the supplied structure guide to the book’s actual reading and reference needs.

Use H1 for major parts, H2 for independently useful entries, and H3 through H6 for sections within entries. Preserve the wording and order of the book, including prose, rules, images, links, tables, and stat blocks. Put uncertain decisions and changes outside the supported operations in `issues`.

Use a file tool to compute the lowercase SHA-256 of the exact Markdown attachment bytes. Include any BOM and original line endings in the hash. For line targeting, decode as UTF-8, remove the initial BOM if present, and split on LF or CRLF. Build each `target` directly from the file using its 1-based `line`, exact `raw` line, immediately preceding `before` line, and immediately following `after` line. Preserve spaces and tabs. Use `""` for a missing neighbor.

Use one operation per source line:

- `set_heading_level` changes an existing heading to a different `level` from 1 through 6.
- `promote_to_heading` turns an isolated, unformatted label into a heading at the specified `level`. Use only short labels with blank lines or file boundaries on both sides.
- `demote_to_text` turns a heading into ordinary text. Omit `level` for this operation.

Include a short `reason` for every operation. Skip headings inside code fences, tables, lists, Homebrewery wrappers, and stat blocks.

Return one JSON object containing exactly `format`, `schemaVersion`, `sourceSha256`, `revision`, `status`, `operations`, and `issues`. Set `format` to `"ttrpg-bookmaker-instructions"` and `schemaVersion` to `1`. Start at revision `1`. On each correction, increase the revision number and return the complete current operation set, including earlier decisions that still apply.

Set `status` to `"ready"` only after reading the entire source and computing its hash. A ready file can have zero operations if the structure already works. If you cannot read the entire file or access its exact bytes, set `status` to `"incomplete"`, return an empty `operations` array, and explain the limitation in `issues`. Use `null` for `sourceSha256` if you could not compute it.
