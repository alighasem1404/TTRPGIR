(() => {
  const MAX_INSTRUCTIONS = 2 * 1024 ** 2;
  const HASH = /^[a-f0-9]{64}$/;
  const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
  const string = (value, max) => typeof value === "string" && value.length <= max;
  const fields = (object, keys) => object && typeof object === "object" && !Array.isArray(object) &&
    Object.keys(object).length === keys.length && keys.every((key) => Object.hasOwn(object, key));
  const copy = (value) => JSON.parse(JSON.stringify(value));
  const boundary = (block) => !block.statBlock && block.type === "heading" && block.level <= 2 ? block.level : 0;
  const locator = (value, max) => fields(value, ["line", "raw", "before", "after"]) && integer(value.line, 1, max) &&
    [value.raw, value.before, value.after].every((part) => string(part, 4096));
  const matchesLocator = (left, right) => ["line", "raw", "before", "after"].every((key) => left[key] === right[key]);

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
    const keys = ["format", "version", "sourceSha256", "bookSha256", "lineCount", "anchors", "images", "unresolvedImages"];
    if (!fields(manifest, manifest?.version === 2 ? [...keys, "frontMatter"] : keys) ||
      manifest.format !== "ttrpg-bookmaker-prepared" || ![1, 2].includes(manifest.version) ||
      !HASH.test(manifest.sourceSha256) || book.source?.sourceHash !== manifest.sourceSha256 ||
      !HASH.test(manifest.bookSha256) || await bookDigest(book) !== manifest.bookSha256 ||
      book.conversion?.entryHeadingLevel !== 2 || !integer(manifest.lineCount, 1, 1000000) ||
      !Array.isArray(manifest.anchors) || !Array.isArray(manifest.images) ||
      !integer(manifest.unresolvedImages, 0, book.assets.length)) {
      throw new Error("The prepared ZIP and its source map do not match.");
    }
    if (manifest.version === 2 && manifest.frontMatter !== null) {
      const part = manifest.frontMatter;
      const flat = book.entries.flatMap(({ blocks }) => blocks);
      if (!fields(part, ["startLine", "endLine", "target", "blockCount"]) || !locator(part.target, manifest.lineCount) ||
        !integer(part.startLine, 1, part.target.line - 1) || !integer(part.endLine, part.startLine, part.target.line - 1) ||
        !integer(part.blockCount, 1, flat.length - 1) ||
        (flat[part.blockCount - 1].statBlock && flat[part.blockCount - 1].statBlock === flat[part.blockCount].statBlock)) {
        throw new Error("Invalid Back Matter boundary in the prepared ZIP.");
      }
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
      input.format !== "ttrpg-bookmaker-instructions" || ![1, 2].includes(input.schemaVersion) ||
      !integer(input.revision, 1, 1000000) || !["ready", "incomplete"].includes(input.status) ||
      !Array.isArray(input.operations) || input.operations.length > 4096 ||
      !Array.isArray(input.issues) || input.issues.length > 1000 ||
      !input.issues.every((issue) => string(issue, 1000) && issue.trim())) throw new Error("Invalid instruction file or unsupported schema version.");
    if (input.status !== "ready") throw new Error("This instruction file is marked incomplete.");
    if (input.sourceSha256 !== manifest.sourceSha256) throw new Error("This instruction file is for different Markdown bytes.");
    const changes = new Map();
    const moves = [];
    const report = [];
    const conflicts = [];
    const flat = book.entries.flatMap(({ blocks }) => blocks);
    let offset = 0;
    const offsets = book.entries.map(({ blocks }) => { const start = offset; offset += blocks.length; return start; });
    for (const [index, operation] of input.operations.entries()) {
      try {
        const action = operation?.action;
        const isMove = input.schemaVersion === 2 && ["move_front_matter", "move_section_to_back_matter"].includes(action);
        const usesLevel = ["set_heading_level", "promote_to_heading"].includes(action);
        const supported = ["set_heading_level", "promote_to_heading", "demote_to_text", ...(input.schemaVersion === 2 ? ["move_front_matter", "move_section_to_back_matter"] : [])];
        if (!supported.includes(action)) throw new Error(`Unsupported action ${JSON.stringify(action)}.`);
        const expectedFields = usesLevel ? ["action", "target", "level", "reason"] : ["action", "target", "reason"];
        if (!fields(operation, expectedFields)) {
          const actual = Object.keys(operation ?? {}).sort();
          throw new Error(`Invalid fields for ${action}. Expected exactly ${expectedFields.sort().join(", ")}; received ${actual.join(", ") || "none"}.`);
        }
        if (usesLevel && !integer(operation.level, 1, 6)) throw new Error(`${action} requires a level from 1 to 6.`);
        if (!string(operation.reason, 500) || !operation.reason.trim()) throw new Error(`${action} requires a nonempty reason of at most 500 characters.`);
        const target = operation.target;
        if (!locator(target, manifest.lineCount)) throw new Error("Invalid source locator.");
        if (isMove) {
          const move = resolveMove(book, manifest, anchors, operation, offsets, flat);
          if (moves.some(({ start, end }) => start < move.end && move.start < end)) throw new Error("Back Matter moves overlap.");
          if (moves.some((existing) => existing.action !== move.action)) throw new Error("Use the Introduction move or individual administrative moves.");
          moves.push(move);
          continue;
        }
        const anchor = anchors.get(target.line);
        if (!anchor || !matchesLocator(target, anchor)) {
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
    if (moves.length) candidate.entries = relocate(candidate.entries, moves, locate);
    const entryForLine = new Map();
    for (const [entryIndex, entry] of candidate.entries.entries()) {
      for (const [blockIndex, block] of entry.blocks.entries()) {
        if (locate.has(block)) entryForLine.set(locate.get(block), { entryIndex, blockIndex });
      }
    }
    for (const row of report) Object.assign(row, entryForLine.get(row.line));
    validateBookPackage(candidate);
    return { conflicts, report, moves, candidate, revision: input.revision, issues: input.issues, outline: candidate.entries.map(({ title }) => title) };
  }

  function resolveMove(book, manifest, anchors, { action, target, reason }, offsets, flat) {
    if (manifest.version !== 2) throw new Error("Prepare this ZIP again with the current preparation script to apply Back Matter moves.");
    if (action === "move_front_matter") {
      const part = manifest.frontMatter;
      if (!part || !matchesLocator(target, part.target)) {
        throw new Error("This ZIP has no verified front matter boundary for the requested Introduction.");
      }
      return { action, start: 0, end: part.blockCount, line: target.line, title: "Front matter before the Introduction", reason,
        introTitle: normalizeBreaks(stripMarkup(parseHeadingLine(target.raw)?.title || "")),
        startLine: part.startLine, endLine: part.endLine };
    }
    if (manifest.frontMatter) throw new Error("Use the verified Introduction move for a book with front matter.");
    const anchor = anchors.get(target.line);
    const block = anchor && book.entries[anchor.entryIndex].blocks[anchor.blockIndex];
    const level = block && boundary(block);
    if (!level || anchor.blockIndex !== 0 || !matchesLocator(anchor, target)) {
      throw new Error("Choose the heading at the start of a complete administrative part or entry.");
    }
    const start = offsets[anchor.entryIndex];
    const next = flat.findIndex((item, index) => index > start && boundary(item) && boundary(item) <= level);
    return { action, start, end: next === -1 ? flat.length : next, line: target.line, title: block.text, reason };
  }

  function relocate(entries, moves, locate) {
    const ordered = [...moves].sort((a, b) => a.start - b.start);
    const original = entries.flatMap(({ blocks }) => blocks);
    const retained = [];
    const moved = [];
    let prev = 0;
    for (const move of ordered) {
      retained.push(...sliceEntries(entries, prev, move.start));
      moved.push(...sliceEntries(entries, move.start, move.end));
      prev = move.end;
    }
    retained.push(...sliceEntries(entries, prev, original.length));
    if (!retained.length) throw new Error("A Back Matter move must leave a main book to read.");
    if (ordered[0].introTitle) {
      const isIntro = (block) => block.type === "heading" && !block.statBlock && block.text === ordered[0].introTitle;
      const intro = retained.findIndex(({ blocks }) => blocks.some(isIntro));
      if (intro >= 0) {
        const blocks = retained.slice(0, intro + 1).flatMap((entry) => entry.blocks);
        const headingIndex = blocks.findIndex(isIntro);
        const heading = blocks[headingIndex];
        // An H1 after an artwork prelude would separate it into another page on import.
        if (headingIndex > 0 && boundary(heading) === 1) {
          const entryHeading = { ...heading, level: 2 };
          if (locate.has(heading)) locate.set(entryHeading, locate.get(heading));
          blocks[headingIndex] = entryHeading;
          ordered[0].introLevelAdjusted = true;
        }
        retained.splice(0, intro + 1, { ...retained[intro], blocks });
      }
    }

    const adjusted = new Map();
    const publicationEntries = moved.map((entry) => ({ ...entry, blocks: entry.blocks.map((block) => {
      if (boundary(block) !== 1) return block;
      const heading = { ...block, level: 2 };
      adjusted.set(block, heading);
      if (locate.has(block)) locate.set(heading, locate.get(block));
      return heading;
    }) }));
    const section = [];
    const finalPart = retained.flatMap(({ blocks }) => blocks).findLast((block) => boundary(block) === 1);
    if (!/^(back matter|publishing and credits|publishing & credits)$/i.test(finalPart?.text || "")) {
      section.push({ type: "heading", level: 1, text: "Back Matter" });
    }
    if (boundary(publicationEntries[0].blocks[0]) !== 2) section.push({ type: "heading", level: 2, text: "Publication material" });

    const pages = regroupEntries(publicationEntries, moved, boundary);
    if (section.length) {
      pages[0] = { ...pages[0], title: section.at(-1).level === 2 ? section.at(-1).text : pages[0].title,
        blocks: [...section, ...pages[0].blocks] };
    }
    const ids = new Set();
    const combined = [...retained, ...pages].map((entry, order) => {
      let id = entry.id;
      while (ids.has(id)) id += "-back-matter";
      ids.add(id);
      return { ...entry, id, order };
    });
    const expected = retained.flatMap(({ blocks }) => blocks).concat(section, moved.flatMap(({ blocks }) => blocks.map((block) => adjusted.get(block) || block)));
    const actual = combined.flatMap(({ blocks }) => blocks);
    if (actual.length !== expected.length || actual.some((block, index) => block !== expected[index])) {
      throw new Error("The Back Matter move would change or duplicate book content.");
    }
    for (const move of moves) {
      const first = original[move.start];
      const target = adjusted.get(first) || first;
      move.entryIndex = combined.findIndex(({ blocks }) => blocks.includes(target));
      move.blockCount = move.end - move.start;
      move.partHeadings = original.slice(move.start, move.end).filter((block) => adjusted.has(block)).map(({ text }) => text);
    }
    return combined;
  }

  function sliceEntries(entries, start, end) {
    const slices = [];
    let offset = 0;
    for (const entry of entries) {
      const from = Math.max(0, start - offset);
      const to = Math.min(entry.blocks.length, end - offset);
      if (to > from) {
        const blocks = entry.blocks.slice(from, to);
        const heading = from ? blocks.find((block) => block.type === "heading" && !block.statBlock) : null;
        slices.push({ ...entry, title: heading?.text || entry.title, blocks });
      }
      offset += entry.blocks.length;
      if (offset >= end) break;
    }
    return slices;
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
