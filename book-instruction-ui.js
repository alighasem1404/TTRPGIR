(() => {
  const dialog = $("#bookInstructionsDialog");
  const zip = $("#instructionZip");
  const file = $("#instructionFile");
  const analyzeButton = $("#analyzeBookInstructions");
  const applyButton = $("#applyBookInstructions");
  const resetButton = $("#resetBookInstructions");
  const exportButton = $("#exportBookInstructions");
  const reportButton = $("#downloadInstructionReport");
  const status = $("#instructionStatus");
  let prepared, instructions, result, active, busy;
  let changedBlocks = new WeakSet();

  window.bookInstructionPreview = { isChanged: (block) => changedBlocks.has(block) };
  $("#openBookInstructions").addEventListener("click", () => {
    render();
    dialog.showModal();
  });
  for (const input of [zip, file]) {
    input.addEventListener("change", () => {
      if (input === zip) prepared = null;
      result = null;
      instructions = null;
      status.textContent = "Analyze the selected files to check that they match.";
      render();
    });
  }
  analyzeButton.addEventListener("click", () => run(async () => {
    result = null;
    instructions = null;
    status.textContent = "Checking source targets and packaged images…";
    if (file.files[0].size > window.bookInstructions.MAX_INSTRUCTIONS) throw new Error("The instructions exceed 2 MiB.");
    instructions = JSON.parse(await file.files[0].text());
    const signal = new AbortController().signal;
    prepared ||= await window.bookArchive.open(zip.files[0], validateBookPackage, signal, { prepared: true });
    const anchors = await window.bookInstructions.verifyPrepared(prepared);
    result = window.bookInstructions.analyze(prepared.bookPackage, prepared.manifest, anchors, instructions);
    if (result.conflicts.length) {
      status.textContent = `${result.conflicts.length} conflicts. ${result.conflicts.join(" ")}`;
      return;
    }
    status.textContent = `${prepared.bookPackage.book.title} · Revision ${result.revision} · ${result.report.length} changes · ${prepared.images.size} bundled images checked.`;
    if (prepared.manifest.unresolvedImages) status.textContent += ` ${prepared.manifest.unresolvedImages} image assets still use their original references.`;
    if (result.issues.length) status.textContent += ` Editorial notes: ${result.issues.join(" ")}`;
  }));
  applyButton.addEventListener("click", () => run(() => {
    if (!result?.candidate || !canReplacePreview()) return;
    installPreview(result.candidate, result.report);
    active = { prepared, instructions, result, book: state.bookPackage };
    status.textContent = `Revision ${result.revision} is in the Maker preview. Review the pages and artwork, then return here to validate and export.`;
    dialog.close();
    goToPage(result.report[0]?.entryIndex ?? 0);
  }));
  resetButton.addEventListener("click", () => run(() => {
    if (!prepared || !active || !canReplacePreview()) return;
    installPreview(prepared.bookPackage, []);
    active = null;
    status.textContent = "The prepared book is back in the Maker preview.";
    dialog.close();
  }));
  exportButton.addEventListener("click", () => run(async () => {
    if (!active || state.bookPackage !== active.book || hasManualChanges(active)) {
      throw new Error("The preview has changed. Reapply the instructions to validate this revision, or use the regular Maker export to keep your edits.");
    }
    const reviewed = active;
    status.textContent = "Validating the reviewed book and reopening its ZIP…";
    const blob = await window.bookInstructions.exportReviewed(reviewed.prepared, reviewed.instructions, state.bookPackage);
    if (state.bookPackage !== reviewed.book || hasManualChanges(reviewed)) throw new Error("The preview changed during export.");
    downloadBookFile(blob, `${reviewed.book.book.id}-r${reviewed.result.revision}.zip`);
    status.textContent = `Revision ${reviewed.result.revision} passed validation and was exported.`;
  }));
  reportButton.addEventListener("click", () => {
    if (!result || !prepared) return;
    const { sourceSha256, bookSha256, unresolvedImages } = prepared.manifest;
    const { report, conflicts, outline, issues } = result;
    const audit = { sourceSha256, bookSha256, schemaVersion: instructions.schemaVersion, revision: instructions.revision,
      analysisPassed: conflicts.length === 0, bundledImages: prepared.images.size, unresolvedImages, report, conflicts, outline, issues };
    downloadBookFile(new Blob([JSON.stringify(audit, null, 2)], { type: "application/json" }), `${prepared.bookPackage.book.id}-review.json`);
  });

  function hasManualChanges(record) {
    return JSON.stringify(state.bookPackage) !== JSON.stringify(record.result.candidate) ||
      state.bundledImages.size !== record.prepared.images.size ||
      [...state.bundledImages].some(([path, { blob }]) => blob !== record.prepared.images.get(path)) ||
      state.recoveredImages.size > 0 || state.entries.some(({ blocks }) => blocks.some((block) => state.previewImages.has(block)));
  }

  function canReplacePreview() {
    if (!state.bookPackage || active?.book === state.bookPackage && !hasManualChanges(active)) return true;
    if (state.bookPackage.book.id === "euphoria-demo" && !state.visualEdits && !state.headingHistory.length &&
      !state.recoveredImages.size && state.paletteMode === "source") return true;
    return window.confirm("Replace the current Maker preview? Cancel to export the current book first.");
  }

  function installPreview(book, report) {
    const preview = structuredClone(book);
    changedBlocks = new WeakSet(report.map(({ entryIndex, blockIndex }) => preview.entries[entryIndex].blocks[blockIndex]));
    bookImport?.abort();
    importVersion += 1;
    state.sourceTheme = preview.theme;
    state.paletteMode = "custom";
    loadPackage(preview, zip.files[0].name, "", { rules: { entryHeadingLevel: 2 } }, prepared.images);
  }

  async function run(action) {
    if (busy) return;
    busy = true;
    render();
    try { await action(); }
    catch (error) { status.textContent = error.message; }
    finally { busy = false; render(); }
  }

  function render() {
    zip.disabled = file.disabled = Boolean(busy);
    analyzeButton.disabled = Boolean(busy || !zip.files.length || !file.files.length);
    applyButton.disabled = Boolean(busy || !result?.candidate);
    resetButton.disabled = Boolean(busy || !active || !prepared || active.prepared !== prepared);
    exportButton.disabled = Boolean(busy || !active || active.book !== state.bookPackage);
    exportButton.textContent = active ? `Validate and export revision ${active.result.revision}` : "Validate and export ZIP";
    reportButton.disabled = Boolean(busy || !result);
    $("#instructionReview").hidden = !result?.candidate;
    if (!result?.candidate) return;
    const contents = bookContentsRows(result.candidate.entries);
    $("#instructionContents").replaceChildren(...contents.map(({ title, type, entry }) =>
      item(type === "part" ? `Part · ${title}` : entry.title)));
    $("#instructionChanges").replaceChildren(...result.report.map((row) => {
      const describe = (block) => block.type === "heading" ? `H${block.level}` : "Text";
      const li = item(`Line ${row.line} · ${describe(row.before)} → ${describe(row.after)} · ${row.before.text}. ${row.reason}`);
      const context = document.createElement("code");
      context.textContent = [row.previous, row.raw, row.next].join("\n");
      li.append(document.createElement("br"), context);
      if (active?.result === result && state.bookPackage === active.book) {
        const jump = document.createElement("button");
        jump.type = "button";
        jump.textContent = "Show in preview";
        jump.addEventListener("click", () => { dialog.close(); goToPage(row.entryIndex); });
        li.append(document.createElement("br"), jump);
      }
      return li;
    }));
  }

  function item(text) {
    const li = document.createElement("li");
    li.textContent = text;
    return li;
  }
})();
