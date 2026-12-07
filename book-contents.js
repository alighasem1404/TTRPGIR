// Chapter headings with no body and a following entry are navigation markers.
function isBookHeading(block, level) {
  return Boolean(block && !block.statBlock && block.type === "heading" && Number(block.level) === level);
}

function groupOnlyPart(blocks, level = 2) {
  return level !== 1 && blocks.some((block) => isBookHeading(block, level))
    ? blocks.find((block) => isBookHeading(block, 1)) : undefined;
}

// Normalize both newly imported and older packages without losing any blocks.
// Keep the original ID on the existing H2 page and preserve Maker metadata.
function separateBookParts(entries, level = 2, { artifactKey, headingKey } = {}) {
  if (level === 1) return { entries, mergedEntries: new Map(), changed: false };
  const used = new Set(entries.map(({ id }) => id));
  const pieces = [];
  const mergedEntries = new Map();
  for (const entry of entries) {
    const chunks = [[]];
    let inPart = false;
    for (const block of entry.blocks) {
      if (isBookHeading(block, 1) || (inPart && isBookHeading(block, level))) {
        if (chunks.at(-1).length) chunks.push([]);
        inPart = isBookHeading(block, 1);
      }
      chunks.at(-1).push(block);
    }
    const originalIndex = chunks.findIndex((blocks) => blocks.some((block) => isBookHeading(block, level)));
    const owner = originalIndex < 0 ? 0 : originalIndex;
    const segments = chunks.map((blocks, index) => {
      const part = isBookHeading(blocks[0], 1);
      const lead = part ? blocks[0] : blocks.find((block) => isBookHeading(block, level));
      let id = entry.id;
      if (index !== owner) {
        const base = `${entry.id}-${part ? "part" : "entry"}`;
        id = base;
        for (let suffix = 2; used.has(id); suffix += 1) id = `${base}-${suffix}`;
        used.add(id);
      }
      return { ...entry, id, title: part || index !== owner ? normalizeBreaks(lead?.text || entry.title) : entry.title, blocks };
    });
    if (artifactKey && entry[artifactKey]) {
      for (const segment of segments) segment[artifactKey] = [];
      for (const artifact of entry[artifactKey]) {
        const target = segments.find(({ blocks }) => blocks.some((block) =>
          block[artifactKey] === artifact || (artifact.anchor && block[headingKey] === artifact.anchor))) || segments[0];
        target[artifactKey].push(artifact);
      }
    }
    pieces.push(...segments);
  }
  const result = [];
  for (const [index, entry] of pieces.entries()) {
    const next = pieces[index + 1];
    const part = isBookHeading(entry.blocks[0], 1);
    const hasBody = entry.blocks.slice(1).some((block) => block.type !== "divider" || block.style !== "column-break" || block.statBlock);
    const hasChild = next && !isBookHeading(next.blocks[0], 1) && next.blocks.some((block) => isBookHeading(block, level));
    if (part && !hasBody && hasChild) {
      next.blocks = [...entry.blocks, ...next.blocks];
      if (artifactKey && entry[artifactKey]?.length) next[artifactKey] = [...entry[artifactKey], ...(next[artifactKey] || [])];
      mergedEntries.set(entry.id, next.id);
    } else result.push(entry);
  }
  const changed = result.length !== entries.length || result.some((entry, index) => {
    const original = entries[index];
    return entry.id !== original.id || entry.title !== original.title || entry.blocks.length !== original.blocks.length ||
      entry.blocks.some((block, at) => block !== original.blocks[at]);
  });
  return { entries: changed ? result.map((entry, order) => ({ ...entry, order })) : entries, mergedEntries, changed };
}

// A chapter page is represented by the group header, not a duplicate H2 row.
function bookContentsRows(entries, search = "", visible = () => true, level = 2) {
  const rows = [];
  let part = null;

  for (const [index, entry] of entries.entries()) {
    const marker = groupOnlyPart(entry.blocks, level);
    const heading = entry.blocks.find((block) => isBookHeading(block, 1) && visible(block));
    const searchable = entry.blocks.filter((block) => visible(block) && block !== marker);
    const match = !search || `${entry.title} ${JSON.stringify(searchable)}`.toLowerCase().includes(search);
    if (heading) {
      const title = normalizeBreaks(heading.text);
      const titleMatched = !search || title.toLowerCase().includes(search);
      const clickable = heading !== marker;
      part = { type: "part", key: String(index), title, matched: titleMatched || (clickable && match),
        titleMatched, pageMatched: clickable && (titleMatched || match), ...(clickable ? { entry, index } : {}) };
      rows.push(part);
      if (clickable) continue;
    }
    const matched = match || Boolean(part?.titleMatched);
    rows.push({ type: "entry", entry, index, part, matched });
    if (matched && part) part.matched = true;
  }

  return rows;
}

function renderBookContents(entries, current, search, entryAttribute, navigate, visible = () => true, level = 2) {
  const contents = document.getElementById("contents");
  const toggleAll = document.getElementById("toggleContentsParts");
  const rows = bookContentsRows(entries, search, visible, level);
  const filtered = rows.filter((row) => row.matched);
  // Keep disclosure state local to the currently loaded book. Searching reveals
  // matching entries without overwriting the user's collapsed groups.
  const disclosure = contents.partDisclosure?.entries === entries
    ? contents.partDisclosure : { entries, current: -1, collapsed: new Set() };
  contents.partDisclosure = disclosure;
  const activeRow = rows.find((row) => row.index === current);
  const activePart = activeRow?.type === "part" ? activeRow : activeRow?.part;
  if (disclosure.current !== current && activePart) disclosure.collapsed.delete(activePart.key);
  disclosure.current = current;

  function renderSubsections(entry, index) {
    const active = index === current;
    const subsections = active ? entry.blocks.map((block, blockIndex) => ({ block, blockIndex })).filter(({ block }) => visible(block) && !block.statBlock && block.type === "heading" && Number(block.level) === 3) : [];
    return subsections.length ? `<div class="contents-subtree" role="group" aria-label="${escapeAttribute(entry.title)} sections">${subsections.map(({ block, blockIndex }) => `<a class="contents-subitem" data-section="entry-${index}-section-${blockIndex}" href="#entry-${index}-section-${blockIndex}"><span class="page-no">H3</span><span class="page-title">${inlineMarkdown(block.text, false)}</span></a>`).join("")}</div>` : "";
  }
  function renderEntry({ entry, index, part }) {
    const active = index === current;
    return `<div class="contents-entry${part ? " contents-entry--part" : ""}"><button type="button" class="${active ? "active" : ""}"${active ? ' aria-current="page"' : ""} ${entryAttribute}="${index}"><span class="page-no">H${level}</span><span class="page-title">${escapeHtml(normalizeBreaks(entry.title)).replace(/\n/g, "<br>")}</span></button>${renderSubsections(entry, index)}</div>`;
  }
  // The disclosure button controls the list, independently of chapter navigation.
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
    const label = `<span class="part-kicker">H1 · PART</span><span class="page-title">${title}</span>`;
    const chapter = part.entry
      ? `<button type="button" class="contents-part contents-part-link${part.index === current ? " active" : ""}" id="${id}-label" ${entryAttribute}="${part.index}"${part.index === current ? ' aria-current="page"' : ""}>${label}</button>`
      : `<div class="contents-part" id="${id}-label" role="heading" aria-level="1">${label}</div>`;
    return `<section class="contents-group${isActive ? " contents-group--active" : ""}" aria-labelledby="${id}-label">
      <div class="contents-part-header">
        ${chapter}
        ${count ? `<button type="button" class="contents-part-toggle" data-part-key="${part.key}" aria-controls="${id}-entries" aria-expanded="${expanded}" aria-label="${expanded ? "Collapse" : "Expand"} ${escapeAttribute(part.title)}"${search ? " disabled" : ""}><span class="part-count">${count}</span><span class="part-chevron" aria-hidden="true"></span></button>` : ""}
      </div>
      ${part.entry ? renderSubsections(part.entry, part.index) : ""}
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
  document.getElementById("contentsCount").textContent = `${filtered.filter((row) => row.type === "entry" || row.pageMatched).length}/${rows.filter((row) => row.index !== undefined).length}`;
}

function isBookEmphasis(value) {
  return value === undefined || ["bold", "italic", "bold-italic"].includes(value);
}

function renderBookEmphasis(text, emphasis) {
  if (emphasis === "italic" || emphasis === "bold-italic") text = `<em>${text}</em>`;
  if (emphasis === "bold" || emphasis === "bold-italic") text = `<strong>${text}</strong>`;
  return text;
}

function renderBookParagraph(block) {
  const text = renderBookEmphasis(inlineMarkdown(block.statBlock ? statBlockText(block.text) : block.text), block.emphasis);
  if (block.style === "book-quote") return `<blockquote class="book-quote">${text}</blockquote>`;
  return `<p${block.style ? ` class="${escapeAttribute(block.style)}"` : ""}>${text}</p>`;
}

function renderBookList(block) {
  const tag = block.ordered ? "ol" : "ul";
  const start = block.ordered && Number.isSafeInteger(block.start) ? ` start="${block.start}"` : "";
  const items = block.items.map((item) => `<li>${renderBookEmphasis(inlineMarkdown(item), block.emphasis)}</li>`).join("");
  return `<${tag}${start}>${items}</${tag}>`;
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
