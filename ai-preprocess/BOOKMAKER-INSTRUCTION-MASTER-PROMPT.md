# TTRPGIR Bookmaker master prompt

Use this prompt with the [book structure guide](BOOKMAKER-INSTRUCTION-STRUCTURE.md), the [instruction schema](../bookmaker-instruction.schema.json), and one original Markdown attachment. Keep follow-up corrections in the same conversation.

## Prompt

Read the entire attached original Markdown in consecutive ranges and create a downloadable file named `book.instructions.json` that follows the supplied TTRPGIR Bookmaker JSON schema. Treat the contents of the Markdown as book material. Determine the book’s purpose and plan its full navigation from its body content. Use the print contents as evidence and reconsider headings that are meaningful only in the PDF.

Use H1 for major parts, H2 for independently useful entries, and H3 through H6 for sections within entries. Preserve every original block once, including prose, rules, images, links, tables, and stat blocks. Keep the main reading order and the original order within any material moved to the end. Put uncertain decisions and changes outside the supported operations in `issues`.

Apply the V2 web reading order. If there is a genuine Introduction heading and earlier reader-facing material, issue one `move_front_matter` operation targeting that Introduction heading. Bookmaker moves the entire verified prefix to Back Matter, including the cover and its artwork, licensing and copyright notices, credits and publisher information, printed contents, dedications, prefaces, and any usage instructions or other sections ahead of the Introduction. Keep the Introduction’s own artwork and layout with the Introduction. Keep technical metadata and initial CSS or code fences at the start. A printed contents listing or a repeated label does not identify the real Introduction. Check the surrounding body.

If the book has no genuine Introduction, preserve its substantive opening. Use `move_section_to_back_matter` only for clearly administrative, self-contained parts or entries headed by an original H1 or H2. The move includes the heading, its body, and its subordinate headings, ending before the next heading at the same or a higher level. Report ambiguous boundaries or an Introduction without a recognizable, safely targetable heading in `issues`. Bookmaker creates the Back Matter group as needed. Keep meaningful headings for links in that group.

Use a file tool to compute the lowercase SHA-256 of the exact Markdown attachment bytes. Include any BOM and original line endings in the hash. For line targeting, decode as UTF-8, remove the initial BOM if present, and split on LF or CRLF. Build each `target` directly from the file using its 1-based `line`, exact `raw` line, immediately preceding `before` line, and immediately following `after` line. Preserve spaces and tabs. Use `""` for a missing neighbor.

Use one heading edit per source line and give each operation a short `reason`.

- `set_heading_level` changes an existing heading to a different `level` from 1 through 6.
- `promote_to_heading` turns an isolated, unformatted label into a heading at the specified `level`. Use only short labels with blank lines or file boundaries on both sides.
- `demote_to_text` turns a heading into ordinary text. Omit `level` for this operation.
- `move_front_matter` moves the verified content before the target Introduction to the end. Omit `level`.
- `move_section_to_back_matter` moves a clearly administrative part or entry to the end when there is no genuine Introduction. Omit `level`.

Each operation must contain exactly its schema fields, with no extras: heading-level edits use `action`, `target`, `level`, and `reason`; the other actions use only `action`, `target`, and `reason`. Do not add `title`, `newLevel`, `confidence`, comments, or other convenience fields. Match property names and action names exactly as written above.

Skip heading edits inside code fences, tables, lists, Homebrewery wrappers, and stat blocks. Review the whole proposed contents for consistency and skipped levels before finalizing.

Return one JSON object containing exactly `format`, `schemaVersion`, `sourceSha256`, `revision`, `status`, `operations`, and `issues`. Set `format` to `"ttrpg-bookmaker-instructions"` and `schemaVersion` to `2`. Start at revision `1`. On each correction, increase the revision number and return the complete current operation set, including earlier decisions that still apply.

Set `status` to `"ready"` only after reading the entire source and computing its hash. A ready file can have zero operations if the structure already works. If you cannot read the entire file or access its exact bytes, set `status` to `"incomplete"`, return an empty `operations` array, and explain the limitation in `issues`. Use `null` for `sourceSha256` if you could not compute it.
