// Add new, repeatable package upgrades here as the Maker's conversion rules evolve.
const BOOK_REPROCESS_RULES = [
  { id: "line-breaks", label: "Line breaks", run: reprocessLineBreaks },
  { id: "part-headings", label: "H1 book parts", run: reprocessPartHeadings },
  { id: "link-blocks", label: "Link blocks", run: reprocessLinkBlocks }
];

let reprocessDraft;

// Copy the package data for a cancellable preview, while retaining Maker-only
// symbol metadata (image slot keys, source anchors, and section visibility).
function copyReprocessData(value) {
  if (Array.isArray(value)) return value.map(copyReprocessData);
  if (value && typeof value === "object") {
    const copy = { ...value };
    for (const key of Object.keys(value)) copy[key] = copyReprocessData(value[key]);
    return copy;
  }
  return value;
}

function planBookReprocessing(book, level, recoveries = new Map()) {
  const plan = {
    book: copyReprocessData(book),
    recoveries: new Map(recoveries),
    level,
    mergedEntries: new Map(),
    results: []
  };
  for (const rule of BOOK_REPROCESS_RULES) {
    plan.results.push({ id: rule.id, label: rule.label, ...rule.run(plan) });
  }
  plan.changed = plan.results.some((result) => result.changed);
  validateBookPackage(plan.book);
  return plan;
}

function reprocessLineBreaks({ book, recoveries }) {
  let fields = 0;
  normalizeBookText(book, () => { fields += 1; });
  for (const [key, recovery] of recoveries) {
    const caption = normalizeBreaks(recovery.caption ?? "");
    if (caption === recovery.caption) continue;
    recoveries.set(key, { ...recovery, caption });
    fields += 1;
  }
  return { changed: fields > 0, message: fields ? `${fields} text field${fields === 1 ? "" : "s"} converted to real line breaks.` : "Already up to date." };
}

function reprocessLinkBlocks({ book }) {
  let count = 0;
  for (const entry of book.entries) {
    entry.blocks = entry.blocks.map((block) => {
      if (block.type !== "paragraph" || block.style || block.emphasis) return block;
      const link = parseStandaloneBookLink(block.text);
      if (!link) return block;
      count += 1;
      return { ...block, ...link };
    });
  }
  if (count) book.schemaVersion = bookSchemaVersion(book.entries, book.schemaVersion);
  return { changed: count > 0, message: count ? `Converted ${count} standalone Markdown link${count === 1 ? "" : "s"} into link blocks.` : "Already up to date." };
}

function reprocessPartHeadings({ book, level, mergedEntries }) {
  if (level === 1) return { changed: false, message: "Not applicable: this book uses H1 as its entry heading level." };
  const originalCount = book.entries.length;
  const separated = separateBookParts(book.entries, level, { artifactKey: sourceArtifact, headingKey: sourceHeadingKey });
  book.entries = separated.entries;
  for (const [from, to] of separated.mergedEntries) mergedEntries.set(from, to);
  return {
    changed: separated.changed,
    message: separated.changed ? `Separated chapter introductions from child pages. Entries: ${originalCount} → ${book.entries.length}. All blocks retained.` : "Already up to date."
  };
}

function openBookReprocess() {
  if (!state.bookPackage) return;
  try {
    const plan = planBookReprocessing(state.bookPackage, entryHeadingLevel(state.config), state.recoveredImages);
    reprocessDraft = {
      plan, original: state.bookPackage, entries: state.entries,
      theme: state.bookPackage.theme, assets: state.bookPackage.assets,
      recoveries: new Map(state.recoveredImages)
    };
    const from = state.entries.length;
    const to = plan.book.entries.length;
    $("#reprocessSummary").textContent = plan.changed
      ? `Updates are available. Entries: ${from} → ${to}.`
      : state.normalizedBreakFieldsOnLoad
        ? "This book is up to date. Export it to save the normalized text."
        : "This book already follows all current reprocessing rules.";
    $("#reprocessResults").replaceChildren(...plan.results.map((result) => {
      const item = document.createElement("li");
      const title = document.createElement("strong");
      title.textContent = result.label;
      const detail = document.createElement("p");
      detail.textContent = result.message;
      if (result.id === "line-breaks" && state.normalizedBreakFieldsOnLoad) {
        detail.textContent += ` ${state.normalizedBreakFieldsOnLoad} text field(s) were already normalized when this book was opened.`;
      }
      item.append(title, detail);
      return item;
    }));
    $("#applyReprocess").disabled = !plan.changed;
    $("#bookReprocess").showModal();
  } catch (error) {
    showNotice(`Could not check this book for updates. ${error.message}`);
  }
}

function applyBookReprocess() {
  const draft = reprocessDraft;
  if (!draft?.plan.changed) return;
  const recoveriesChanged = draft.recoveries.size !== state.recoveredImages.size ||
    [...draft.recoveries].some(([key, recovery]) => state.recoveredImages.get(key) !== recovery);
  if (draft.original !== state.bookPackage || draft.entries !== state.entries ||
      draft.theme !== state.bookPackage.theme || draft.assets !== state.bookPackage.assets || recoveriesChanged) {
    $("#bookReprocess").close();
    showNotice("The book changed while the preview was open. Reprocess it again to review current updates.");
    return;
  }
  const { plan } = draft;
  const currentId = state.entries[state.currentPage]?.id;
  const currentEntryId = plan.mergedEntries.get(currentId) || currentId;
  // Do not reload the file: keep the active PDF, bundled blobs, recovered images,
  // theme, and all preview editing state. Only apply the staged package updates.
  state.bookPackage = plan.book;
  state.recoveredImages = plan.recoveries;
  applyEditedEntries(plan.book.entries, { keepHeadingHistory: false, currentEntryId });
  applyPackageMeta(state.bookPackage);
  $("#bookReprocess").close();
  showNotice("Book reprocessed with the current rules. Export the updated JSON or ZIP to save it.");
}
