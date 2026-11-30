// Build the contents in document order, keeping H1 parts separate from clickable entries.
function bookContentsRows(entries, search = "", visible = () => true) {
  const rows = [];
  let part = null;

  for (const [index, entry] of entries.entries()) {
    const blocks = entry.blocks;
    const lead = blocks.findIndex((block) => !block.statBlock && block.type === "heading" && block.level === 2);
    const entryPosition = lead < 0 ? blocks.findIndex((block) => block.statBlock || block.type !== "heading" || block.level !== 1) : lead;
    const addPart = (block, blockIndex) => {
      if (block.statBlock || block.type !== "heading" || block.level !== 1 || !visible(block)) return;
      const title = normalizeBreaks(block.text);
      part = { type: "part", key: `${index}-${blockIndex}`, title, matched: !search || title.toLowerCase().includes(search) };
      rows.push(part);
    };
    const before = entryPosition < 0 ? blocks.length : entryPosition;
    blocks.slice(0, before).forEach(addPart);
    if (entryPosition >= 0 || !blocks.length) {
      const searchableBlocks = blocks.filter((block) => visible(block) && !(!block.statBlock && block.type === "heading" && block.level === 1));
      const matched = !search || `${entry.title} ${JSON.stringify(searchableBlocks)}`.toLowerCase().includes(search) || part?.title.toLowerCase().includes(search);
      rows.push({ type: "entry", entry, index, part, matched });
      if (matched && part) part.matched = true;
    }
    blocks.slice(before).forEach((block, blockIndex) => addPart(block, before + blockIndex));
  }

  return rows;
}

function renderBookContents(entries, current, search, entryAttribute, navigate, visible = () => true) {
  const contents = document.getElementById("contents");
  const toggleAll = document.getElementById("toggleContentsParts");
  const rows = bookContentsRows(entries, search, visible);
  const filtered = rows.filter((row) => row.matched);
  // Keep disclosure state local to the currently loaded book. Searching reveals
  // matching entries without overwriting the user's collapsed groups.
  const disclosure = contents.partDisclosure?.entries === entries
    ? contents.partDisclosure : { entries, current: -1, collapsed: new Set() };
  contents.partDisclosure = disclosure;
  const activePart = rows.find((row) => row.type === "entry" && row.index === current)?.part;
  if (disclosure.current !== current && activePart) disclosure.collapsed.delete(activePart.key);
  disclosure.current = current;

  function renderEntry(row) {
    const { entry, index, part } = row;
    const active = index === current;
    const subsections = active ? entry.blocks.map((block, blockIndex) => ({ block, blockIndex })).filter(({ block }) => visible(block) && !block.statBlock && block.type === "heading" && Number(block.level) === 3) : [];
    const subitems = subsections.length ? `<div class="contents-subtree" role="group" aria-label="${escapeAttribute(entry.title)} sections">${subsections.map(({ block, blockIndex }) => `<a class="contents-subitem" data-section="entry-${index}-section-${blockIndex}" href="#entry-${index}-section-${blockIndex}"><span class="page-no">H3</span><span class="page-title">${inlineMarkdown(block.text, false)}</span></a>`).join("")}</div>` : "";
    return `<div class="contents-entry${part ? " contents-entry--part" : ""}"><button type="button" class="${active ? "active" : ""}"${active ? ' aria-current="page"' : ""} ${entryAttribute}="${index}"><span class="page-no">H2</span><span class="page-title">${escapeHtml(normalizeBreaks(entry.title)).replace(/\n/g, "<br>")}</span></button>${subitems}</div>`;
  }
  // Each H1 owns the following H2 rows, with the H1 title remaining a static
  // label. A separate disclosure button controls only the list, not navigation.
  const groups = [];
  for (const row of filtered) {
    if (row.type === "part") groups.push({ part: row, children: [] });
    else if (row.part && groups.at(-1)?.part === row.part) groups.at(-1).children.push(row);
    else groups.push({ entry: row });
  }
  const collapsible = [];
  contents.innerHTML = groups.map((group) => {
    if (group.entry) return renderEntry(group.entry);
    const { part, children } = group;
    const id = `contents-part-${part.key}`;
    const isActive = activePart === part;
    const title = inlineMarkdown(part.title, false);
    const count = children.length;
    if (count) collapsible.push(part);
    const expanded = Boolean(search) || !disclosure.collapsed.has(part.key);
    return `<section class="contents-group${isActive ? " contents-group--active" : ""}" aria-labelledby="${id}-label">
      <div class="contents-part-header">
        <div class="contents-part" id="${id}-label" role="heading" aria-level="1"><span class="part-kicker">H1 · PART</span><span class="page-title">${title}</span></div>
        ${count ? `<button type="button" class="contents-part-toggle" data-part-key="${part.key}" aria-controls="${id}-entries" aria-expanded="${expanded}" aria-label="${expanded ? "Collapse" : "Expand"} ${escapeAttribute(part.title)}"${search ? " disabled" : ""}><span class="part-count">${count}</span><span class="part-chevron" aria-hidden="true"></span></button>` : ""}
      </div>
      ${count ? `<div class="contents-part-entries" id="${id}-entries"${expanded ? "" : " hidden"}>${children.map(renderEntry).join("")}</div>` : ""}
    </section>`;
  }).join("") || '<p class="empty-search">No matching entries.</p>';
  const partButtons = [...contents.querySelectorAll("button[data-part-key]")];
  function updateDisclosures() {
    for (const button of partButtons) {
      const key = button.dataset.partKey;
      const expanded = Boolean(search) || !disclosure.collapsed.has(key);
      const part = collapsible.find((item) => item.key === key);
      button.setAttribute("aria-expanded", String(expanded));
      button.setAttribute("aria-label", `${expanded ? "Collapse" : "Expand"} ${part.title}`);
      document.getElementById(button.getAttribute("aria-controls")).hidden = !expanded;
    }
    if (toggleAll) {
      toggleAll.hidden = !collapsible.length || Boolean(search);
      toggleAll.textContent = collapsible.every((part) => disclosure.collapsed.has(part.key)) ? "Expand all parts" : "Collapse all parts";
    }
  }
  for (const button of partButtons) button.addEventListener("click", () => {
    const key = button.dataset.partKey;
    if (disclosure.collapsed.has(key)) disclosure.collapsed.delete(key);
    else disclosure.collapsed.add(key);
    updateDisclosures();
  });
  if (toggleAll) toggleAll.onclick = () => {
    const expand = collapsible.every((part) => disclosure.collapsed.has(part.key));
    for (const part of collapsible) {
      if (expand) disclosure.collapsed.delete(part.key);
      else disclosure.collapsed.add(part.key);
    }
    updateDisclosures();
  };
  updateDisclosures();
  contents.querySelectorAll(`button[${entryAttribute}]`).forEach((button) => button.addEventListener("click", () => navigate(Number(button.getAttribute(entryAttribute)))));
  contents.querySelectorAll("a[data-section]").forEach((link) => link.addEventListener("click", (event) => {
    event.preventDefault();
    document.getElementById(link.dataset.section)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }));
  document.getElementById("contentsCount").textContent = `${filtered.filter((row) => row.type === "entry").length}/${rows.filter((row) => row.type === "entry").length}`;
}

// A stat block stays a group of normal, individually editable content blocks.
// The shared renderer groups consecutive members without changing their indices.
function renderStatBlocks(blocks, renderBlock) {
  const html = [];
  for (let index = 0; index < blocks.length;) {
    const group = blocks[index].statBlock;
    if (!group) { html.push(renderBlock(blocks[index], index)); index += 1; continue; }
    const start = index;
    while (index < blocks.length && blocks[index].statBlock === group) index += 1;
    const title = blocks.slice(start, index).find((block) => block.type === "heading")?.text || "Stat block";
    const content = [];
    for (let at = start; at < index;) {
      if (blocks[at].type !== "table") { content.push(renderBlock(blocks[at], at)); at += 1; continue; }
      const tables = [];
      while (at < index && blocks[at].type === "table") { tables.push(renderBlock(blocks[at], at)); at += 1; }
      const visible = tables.filter(Boolean);
      content.push(visible.length > 1 ? `<div class="stat-block-tables">${visible.join("")}</div>` : visible.join(""));
    }
    if (content.some(Boolean)) html.push(`<section class="stat-block" data-stat-block="${escapeAttribute(group)}" aria-label="${escapeAttribute(title)}">${content.join("\n")}</section>`);
  }
  return html.join("\n");
}


// Older exports collapsed Homebrewery stat rows into spaces and retained
// double-colon notation. Recover the visual rows without rewriting saved text.
function statBlockText(value) {
  return normalizeBreaks(value)
    .replace(/(^|[ \t]+)(\*\*[^*\n]+\*\*)[ \t]*::[ \t]*/gm, (_, space, label) => `${space ? "\n" : ""}${label}: `)
    .replace(/[ \t]*::[ \t]*(?=\*\*[^*\n]+\*\*)/g, "\n")
    .replace(/[ \t]*::[ \t]*$/gm, "")
    .replace(/[ \t]+(?=\*\*(?:At Will|\d+\/(?:Day|Rest)(?: Each)?):\*\*)/gi, "\n");
}

function renderBookLink(block) {
  const url = safeBookLinkUrl(block.url);
  const text = inlineMarkdown(block.text, false);
  return url ? `<p class="book-link-block"><a href="${escapeAttribute(url)}" target="_blank" rel="noopener noreferrer">${text}<span aria-hidden="true" class="book-link-arrow"> ↗</span></a></p>` : `<p class="book-link-block">${text}</p>`;
}
