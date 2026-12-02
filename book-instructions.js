(() => {
  const MAX_INSTRUCTIONS = 2 * 1024 ** 2;
  const HASH = /^[a-f0-9]{64}$/;
  const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
  const string = (value, max) => typeof value === "string" && value.length <= max;
  const fields = (object, keys) => object && typeof object === "object" && !Array.isArray(object) &&
    Object.keys(object).length === keys.length && keys.every((key) => Object.hasOwn(object, key));
  const copy = (value) => JSON.parse(JSON.stringify(value));

  window.bookInstructions = { MAX_INSTRUCTIONS, digest, bookDigest, verifyPrepared, analyze, exportReviewed };

  function canonical(value) {
    if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
    if (value && typeof value === "object") return "{" + Object.keys(value).sort().map((key) =>
      JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
    return JSON.stringify(value);
  }

  async function digest(bytes) {
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  const digestValue = (value) => digest(new TextEncoder().encode(canonical(value)));
  function bookDigest(book) { return digestValue(book); }

  async function verifyPrepared({ bookPackage: book, images, manifest }) {
    validateBookPackage(book);
    if (!fields(manifest, ["format", "version", "sourceSha256", "bookSha256", "lineCount", "anchors", "images", "unresolvedImages"]) ||
      manifest.format !== "ttrpg-bookmaker-prepared" || manifest.version !== 1 ||
      !HASH.test(manifest.sourceSha256) || book.source?.sourceHash !== manifest.sourceSha256 ||
      !HASH.test(manifest.bookSha256) || await bookDigest(book) !== manifest.bookSha256 ||
      book.conversion?.entryHeadingLevel !== 2 || !integer(manifest.lineCount, 1, 1000000) ||
      !Array.isArray(manifest.anchors) || !Array.isArray(manifest.images) ||
      !integer(manifest.unresolvedImages, 0, book.assets.length)) {
      throw new Error("The prepared ZIP and its source map do not match.");
    }
    if (manifest.images.length !== images.size) throw new Error("The prepared image list does not match the ZIP.");
    const imagePaths = new Set();
    for (const record of manifest.images) {
      if (!fields(record, ["path", "sha256"]) || !images.has(record.path) || imagePaths.has(record.path) ||
        !HASH.test(record.sha256) || await digest(await images.get(record.path).arrayBuffer()) !== record.sha256) {
        throw new Error("A bundled image differs from the prepared source map.");
      }
      imagePaths.add(record.path);
    }
    const anchors = new Map();
    const locations = new Set();
    const entries = new Map(book.entries.map((entry, index) => [entry.id, index]));
    for (const anchor of manifest.anchors) {
      if (!fields(anchor, ["line", "raw", "before", "after", "entryId", "blockIndex", "expected"])) throw new Error("Invalid source anchor.");
      const entryIndex = entries.get(anchor.entryId);
      const block = book.entries[entryIndex]?.blocks[anchor.blockIndex];
      const location = `${entryIndex}:${anchor.blockIndex}`;
      if (!integer(anchor.line, 1, manifest.lineCount) || ![anchor.raw, anchor.before, anchor.after].every((s) => string(s, 4096)) ||
        !integer(anchor.blockIndex, 0, Number.MAX_SAFE_INTEGER) || anchors.has(anchor.line) || locations.has(location) ||
        !block || block.statBlock || !["paragraph", "heading"].includes(block.type) || canonical(block) !== canonical(anchor.expected)) {
        throw new Error(`The source map has an invalid target at line ${anchor.line}.`);
      }
      locations.add(location);
      anchors.set(anchor.line, { ...anchor, entryIndex });
    }
    return anchors;
  }

  function analyze(book, manifest, anchors, instructions) {
    const input = instructions;
    if (!fields(input, ["format", "schemaVersion", "sourceSha256", "revision", "status", "operations", "issues"]) ||
      input.format !== "ttrpg-bookmaker-instructions" || input.schemaVersion !== 1 ||
      !integer(input.revision, 1, 1000000) || !["ready", "incomplete"].includes(input.status) ||
      !Array.isArray(input.operations) || input.operations.length > 4096 ||
      !Array.isArray(input.issues) || input.issues.length > 1000 ||
      !input.issues.every((issue) => string(issue, 1000) && issue.trim())) throw new Error("Invalid instruction file or unsupported schema version.");
    if (input.status !== "ready") throw new Error("This instruction file is marked incomplete.");
    if (input.sourceSha256 !== manifest.sourceSha256) throw new Error("This instruction file is for different Markdown bytes.");
    const changes = new Map();
    const report = [];
    const conflicts = [];
    for (const [index, operation] of input.operations.entries()) {
      try {
        const action = operation?.action;
        const usesLevel = ["set_heading_level", "promote_to_heading"].includes(action);
        if ((!usesLevel && action !== "demote_to_text") ||
          !fields(operation, usesLevel ? ["action", "target", "level", "reason"] : ["action", "target", "reason"]) ||
          (usesLevel && !integer(operation.level, 1, 6)) || !string(operation.reason, 500) || !operation.reason.trim()) {
          throw new Error("Unsupported operation or invalid fields.");
        }
        const target = operation.target;
        if (!fields(target, ["line", "raw", "before", "after"]) || !integer(target.line, 1, manifest.lineCount) ||
          ![target.raw, target.before, target.after].every((s) => string(s, 4096))) throw new Error("Invalid source locator.");
        const anchor = anchors.get(target.line);
        if (!anchor || ["raw", "before", "after"].some((key) => target[key] !== anchor[key])) {
          throw new Error(`Source line ${target.line} is protected, unmapped, or does not match its exact text and neighbors.`);
        }
        if (changes.has(target.line)) throw new Error(`More than one operation targets source line ${target.line}.`);
        const original = book.entries[anchor.entryIndex].blocks[anchor.blockIndex];
        const isLabel = action === "promote_to_heading";
        const keys = isLabel ? ["type", "text"] : ["type", "level", "text"];
        if (!fields(original, keys) || original.type !== (isLabel ? "paragraph" : "heading")) {
          throw new Error(`The block at source line ${target.line} cannot be used for this operation.`);
        }
        if (usesLevel && original.level === operation.level) throw new Error(`Source line ${target.line} already has that heading level.`);
        const block = usesLevel ? { type: "heading", level: operation.level, text: original.text } : { type: "paragraph", text: original.text };
        changes.set(target.line, { anchor, block });
        report.push({ line: target.line, before: original, after: block, reason: operation.reason, raw: target.raw, previous: target.before, next: target.after });
      } catch (error) {
        conflicts.push(`Operation ${index + 1}. ${error.message}`);
      }
    }
    if (conflicts.length) return { conflicts, report };
    const candidate = copy(book);
    const locate = new Map();
    let regroup = false;
    const boundary = (block) => !block.statBlock && block.type === "heading" && block.level <= 2 ? block.level : 0;
    for (const { anchor, block } of changes.values()) {
      const original = candidate.entries[anchor.entryIndex].blocks[anchor.blockIndex];
      if (boundary(block) !== boundary(original)) regroup = true;
      candidate.entries[anchor.entryIndex].blocks[anchor.blockIndex] = block;
      locate.set(block, anchor.line);
    }
    // The flattened stream is the preservation contract. Only navigation
    // boundaries and the exact checked replacements may differ.
    const expected = canonical(candidate.entries.flatMap(({ blocks }) => blocks));
    if (regroup) candidate.entries = regroupEntries(candidate.entries, book.entries, boundary);
    if (canonical(candidate.entries.flatMap(({ blocks }) => blocks)) !== expected) throw new Error("Navigation would change the content sequence.");
    const entryForLine = new Map();
    for (const [entryIndex, entry] of candidate.entries.entries()) {
      for (const [blockIndex, block] of entry.blocks.entries()) {
        if (locate.has(block)) entryForLine.set(locate.get(block), { entryIndex, blockIndex });
      }
    }
    for (const row of report) Object.assign(row, entryForLine.get(row.line));
    validateBookPackage(candidate);
    return { conflicts, report, candidate, revision: input.revision, issues: input.issues, outline: candidate.entries.map(({ title }) => title) };
  }

  function regroupEntries(entries, originals, boundary) {
    const ids = new Set(originals.map(({ id }) => id));
    const retained = new Set();
    const groups = [];
    let current;
    for (const [index, entry] of entries.entries()) {
      const originalLead = originals[index].blocks.findIndex((block) => boundary(block) === 2);
      const originalOwner = originalLead === -1 ? originals[index].blocks.findIndex(boundary) : originalLead;
      for (const [position, block] of entry.blocks.entries()) {
        if (!current || boundary(block) || (position === 0 && originalOwner === -1)) {
          current = { blocks: [], title: boundary(block) ? stripMarkup(block.text) || entry.title : entry.title };
          groups.push(current);
        }
        if ((position === originalOwner && boundary(block)) || (position === 0 && originalOwner === -1)) {
          current.id = entry.id;
          retained.add(entry.id);
        }
        current.blocks.push(block);
      }
    }
    const labeled = groups.map((group, order) => {
      if (group.id && retained.has(group.id)) return { ...group, order };
      let id = `instruction-entry-${order + 1}`;
      while (ids.has(id)) id += "-new";
      ids.add(id);
      return { ...group, id, order };
    });
    return separateBookParts(labeled).entries;
  }

  async function exportReviewed(prepared, instructions, reviewedBook) {
    const anchors = await verifyPrepared(prepared);
    const result = analyze(prepared.bookPackage, prepared.manifest, anchors, instructions);
    if (!result.candidate || canonical(result.candidate) !== canonical(reviewedBook)) {
      throw new Error("The preview changed after review. Review the candidate again before exporting.");
    }
    const blob = await window.bookArchive.pack(result.candidate, prepared.images);
    const roundTrip = await window.bookArchive.open(blob, validateBookPackage, new AbortController().signal);
    if (await bookDigest(roundTrip.bookPackage) !== await bookDigest(result.candidate) || roundTrip.images.size !== prepared.images.size) {
      throw new Error("The exported ZIP did not reopen with the expected contents.");
    }
    for (const { path, sha256 } of prepared.manifest.images) {
      if (!roundTrip.images.has(path) || await digest(await roundTrip.images.get(path).arrayBuffer()) !== sha256) {
        throw new Error(`The exported ZIP changed ${path}.`);
      }
    }
    return blob;
  }
})();
