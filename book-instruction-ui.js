(() => {
  const applyDialog = $("#bookInstructionsDialog");
  const reviewDialog = $("#bookInstructionReview");
  const zip = $("#instructionZip");
  const file = $("#instructionFile");
  const applyButton = $("#applyBookInstructions");
  const startButton = $("#openBookInstructions");
  const reviseButton = $("#applyRevisedInstructions");
  const reviewButton = $("#reviewBookChanges");
  const exportButton = $("#exportBookInstructions");
  const closeButton = $("#closeBookInstructions");
  const status = $("#instructionStatus");
  const conflicts = $("#instructionConflicts");
  const flow = $("#instructionFlow");
  const flowStatus = $("#instructionFlowStatus");
  const tools = $("#otherBookTools");
  const initialStatus = flowStatus.textContent;
  let selection, active, busy;
  let installing = false;
  let changedBlocks = new WeakSet();

  setupMasterPromptCopy();

  window.bookInstructionPreview = {
    isChanged: (block) => changedBlocks.has(block),
    onPackageLoaded() {
      if (!installing && active) {
        active = null;
        changedBlocks = new WeakSet();
        flowStatus.textContent = initialStatus;
        render();
      }
    }
  };

  for (const button of [startButton, reviseButton]) button.addEventListener("click", () => {
    $("#bookInstructionsTitle").textContent = active ? "Apply revised instructions" : "Apply book instructions";
    clearApplyFeedback();
    applyDialog.showModal();
    if (active && zip.files.length) file.focus();
  });
  applyDialog.addEventListener("cancel", (event) => { if (busy) event.preventDefault(); });
  for (const input of [zip, file]) input.addEventListener("change", () => {
    if (input === zip) selection = null;
    clearApplyFeedback();
    render();
  });
  $("#jumpToBookTools").addEventListener("click", (event) => {
    event.preventDefault();
    tools.open = true;
    tools.querySelector("summary").focus();
  });

  applyButton.addEventListener("click", () => run(status, async () => {
    clearApplyFeedback();
    status.textContent = "Checking the files and applying instructions…";
    if (file.files[0].size > window.bookInstructions.MAX_INSTRUCTIONS) throw new Error("The instructions exceed 2 MiB.");
    let instructions;
    try { instructions = JSON.parse(await file.files[0].text()); }
    catch { throw new Error("Choose a valid instruction JSON file."); }
    selection ||= await readPrepared(zip.files[0]);
    const { prepared, anchors, zipName } = selection;
    const result = window.bookInstructions.analyze(prepared.bookPackage, prepared.manifest, anchors, instructions);
    if (result.conflicts.length) {
      status.textContent = result.conflicts.length === 1 ? "Could not apply instructions. 1 conflict." :
        `Could not apply instructions. ${result.conflicts.length} conflicts.`;
      conflicts.replaceChildren(...result.conflicts.map(item));
      conflicts.hidden = false;
      return;
    }
    if (!canReplacePreview()) {
      status.textContent = "The current preview is still open.";
      return;
    }
    installPreview(result.candidate, prepared, zipName, result.report);
    active = { prepared, instructions, zipName, result, book: state.bookPackage };
    flowStatus.textContent = `Revision ${result.revision} applied. Check the contents, pages, and artwork before exporting.`;
    applyDialog.close();
    showPage(result.moves.length ? 0 : result.report[0]?.entryIndex ?? 0);
  }));

  reviewButton.addEventListener("click", () => {
    if (!active) return;
    renderReview(active);
    reviewDialog.showModal();
  });
  $("#resetBookInstructions").addEventListener("click", () => {
    if (!active || !canReplacePreview()) return;
    installPreview(active.prepared.bookPackage, active.prepared, active.zipName, []);
    active = null;
    flowStatus.textContent = "Prepared ZIP restored. Apply instructions to review a revision.";
    reviewDialog.close();
    render();
    startButton.focus();
  });
  exportButton.addEventListener("click", () => run(flowStatus, async () => {
    if (!active || state.bookPackage !== active.book || hasManualChanges(active)) {
      throw new Error("The preview has manual edits. Use Export under Other book tools to keep them, or reapply the instructions.");
    }
    const reviewed = active;
    flowStatus.textContent = `Validating revision ${reviewed.result.revision}…`;
    const blob = await window.bookInstructions.exportReviewed(reviewed.prepared, reviewed.instructions, state.bookPackage);
    if (state.bookPackage !== reviewed.book || hasManualChanges(reviewed)) throw new Error("The preview changed during export.");
    downloadBookFile(blob, `${reviewed.book.book.id}-r${reviewed.result.revision}.zip`);
    flowStatus.textContent = `Revision ${reviewed.result.revision} passed validation and was exported.`;
  }));
  $("#downloadInstructionReport").addEventListener("click", () => {
    if (!active) return;
    const { prepared, instructions, result } = active;
    const { sourceSha256, bookSha256, unresolvedImages } = prepared.manifest;
    const { report, moves, conflicts, outline, issues } = result;
    const audit = { sourceSha256, bookSha256, schemaVersion: instructions.schemaVersion, revision: instructions.revision,
      analysisPassed: conflicts.length === 0, bundledImages: prepared.images.size, unresolvedImages, report, moves, conflicts, outline, issues };
    downloadBookFile(new Blob([JSON.stringify(audit, null, 2)], { type: "application/json" }), `${prepared.bookPackage.book.id}-review.json`);
  });

  async function readPrepared(selectedZip) {
    const signal = new AbortController().signal;
    const prepared = await window.bookArchive.open(selectedZip, validateBookPackage, signal, { prepared: true });
    return { prepared, zipName: selectedZip.name, anchors: await window.bookInstructions.verifyPrepared(prepared) };
  }

  function setupMasterPromptCopy() {
    const button = $("#copyMasterPrompt");
    const promptUrl = $("#masterPromptFile").href;
    const dialog = $("#masterPromptDialog");
    const field = $("#masterPromptText");
    $("#openMasterPromptFile").href = promptUrl;
    let prompt = "";
    // Load the text ahead of the click so the clipboard call can run during the user gesture.
    fetch(promptUrl).then(async (response) => {
      if (!response.ok) throw new Error("Could not load the master prompt.");
      const markdown = await response.text();
      prompt = markdown.match(/^## Prompt\r?\n([\s\S]+)/m)?.[1].trim() || "";
    }).catch(() => {}).finally(() => { button.disabled = false; });
    button.addEventListener("click", async () => {
      if (prompt) {
        try {
          await navigator.clipboard.writeText(prompt);
          showNotice("Master prompt copied.");
          return;
        } catch {
          // A selected plain-text prompt is available if clipboard access is blocked.
        }
      }
      $("#masterPromptTextLabel").hidden = !prompt;
      field.value = prompt;
      if (!dialog.open) dialog.showModal();
      if (prompt) {
        field.focus();
        field.select();
      }
    });
  }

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

  function installPreview(book, prepared, zipName, report) {
    const preview = structuredClone(book);
    changedBlocks = new WeakSet(report.map(({ entryIndex, blockIndex }) => preview.entries[entryIndex].blocks[blockIndex]));
    bookImport?.abort();
    importVersion += 1;
    state.sourceTheme = preview.theme;
    state.paletteMode = "custom";
    installing = true;
    try { loadPackage(preview, zipName, "", { rules: { entryHeadingLevel: 2 } }, prepared.images); }
    finally { installing = false; }
  }

  function showPage(index) {
    goToPage(index);
    $("#currentLabel").focus();
  }

  async function run(feedback, action) {
    if (busy) return;
    busy = true;
    render();
    try { await action(); }
    catch (error) { feedback.textContent = error.message; }
    finally { busy = false; render(); }
  }

  function clearApplyFeedback() {
    status.textContent = "";
    conflicts.hidden = true;
    conflicts.replaceChildren();
  }

  function render() {
    const reviewing = Boolean(active);
    flow.toggleAttribute("data-reviewing", reviewing);
    $("#instructionFlowTitle").textContent = reviewing ? "Review applied instructions" : "Prepare a book";
    startButton.hidden = reviewing;
    $("#appliedInstructionActions").hidden = !reviewing;
    $("#jumpToBookTools").hidden = reviewing;
    zip.disabled = file.disabled = closeButton.disabled = Boolean(busy);
    applyButton.disabled = Boolean(busy || !zip.files.length || !file.files.length);
    exportButton.disabled = reviseButton.disabled = reviewButton.disabled = Boolean(busy);
  }

  function renderReview({ result, prepared }) {
    const count = result.report.length + result.moves.length;
    let summary = `Revision ${result.revision} · ${count} ${count === 1 ? "change" : "changes"} · ${prepared.images.size} bundled images checked.`;
    if (prepared.manifest.unresolvedImages) summary += ` ${prepared.manifest.unresolvedImages} image assets still use their original references.`;
    if (result.issues.length) summary += ` Editorial notes: ${result.issues.join(" ")}`;
    $("#appliedInstructionSummary").textContent = summary;
    const contents = bookContentsRows(result.candidate.entries);
    $("#instructionContents").replaceChildren(...contents.map(({ title, type, entry }) =>
      item(type === "part" ? `Part · ${title}` : entry.title)));
    const relocations = result.moves.map((move) => {
      let description = `${move.title} → Back Matter · ${move.blockCount} blocks · ${move.reason}`;
      if (move.introLevelAdjusted) description += " The Introduction is H2 so its opening artwork stays on the same page.";
      if (move.partHeadings.length) description += ` Part headings moved under Back Matter as entries: ${move.partHeadings.join(", ")}.`;
      return reviewItem(description, move.entryIndex);
    });
    const headings = result.report.map((row) => {
      const describe = (block) => block.type === "heading" ? `H${block.level}` : "Text";
      return reviewItem(`Line ${row.line} · ${describe(row.before)} → ${describe(row.after)} · ${row.before.text}. ${row.reason}`, row.entryIndex);
    });
    $("#instructionChanges").replaceChildren(...relocations, ...headings);
  }

  function reviewItem(text, entryIndex) {
    const li = item(text);
    const jump = document.createElement("button");
    jump.type = "button";
    jump.textContent = "Show in preview";
    jump.addEventListener("click", () => { reviewDialog.close(); showPage(entryIndex); });
    li.append(document.createElement("br"), jump);
    return li;
  }

  function item(text) {
    const li = document.createElement("li");
    li.textContent = text;
    return li;
  }
})();
