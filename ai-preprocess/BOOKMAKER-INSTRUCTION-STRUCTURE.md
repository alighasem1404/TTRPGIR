# Bookmaker structure guide for instruction v1

- Use H1 for meaningful parts. A part with introductory material can have a clickable page. A part with only child entries serves as a group in contents.
- Use H2 for independently useful entries. H2 headings can appear directly in a short book that needs no H1 groups. Use H3 through H6 for sections inside the entry and avoid unnecessary depth or skipped levels.
- Organize around the book’s purpose. An adventure may need browsable locations, encounters, and appendices. A reference book may need consistently scoped entries for creatures, items, or rules. Preserve the original sequence, meaningful names, and numbering.
- Keep the actual introduction and administrative material recognizable. Demote repeated print labels only when the text can remain in place as a paragraph. If moving front matter or other material would improve the book, put that recommendation in `issues`. V1 preserves block order.
- Use a short isolated plain-text line for promotion only when the source clearly uses it as a label. Preserve all following content. Leave headings inside code, HTML, Homebrewery wrappers, tables, lists, or stat blocks out of the instruction set. Report a desired change there as an issue.
- Keep illustrations, anchors, captions, and layout markup together with their existing content. Inspect nearby text before changing an entry boundary. Bookmaker validates the package and asset bytes, while the reviewer checks whether the resulting pages read well.
