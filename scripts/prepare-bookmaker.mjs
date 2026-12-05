import { spawnSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { publicationRange, scanStructure } from "./ai-structure-v2.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

export async function loadMaker() {
  const require = createRequire(import.meta.url);
  const engine = vm.createContext({
    AbortController, Blob, Uint8Array, TextEncoder, URL, crypto: globalThis.crypto,
    JSZip: require("../vendor/jszip-3.10.1/jszip.min.js"),
    document: { addEventListener() {} }
  });
  engine.window = engine;
  for (const name of ["book-contents.js", "app.js", "book-archive.js", "book-instructions.js"]) {
    vm.runInContext(await readFile(join(root, name), "utf8"), engine, { filename: name });
  }
  return engine;
}

function sourceTargets(engine, source, book, fileName) {
  const lines = source.split(/\r?\n/);
  const { protectedLines, atomic, warnings } = scanStructure(lines);
  for (const { kind, start, end } of atomic) {
    if (["list", "table", "wrapper"].includes(kind)) {
      for (let n = start; n <= end; n++) protectedLines.add(n);
    }
  }
  // Trace a second parse with unique text markers. The exported book comes
  // from the unmarked parse. Trust a marker only after the two block streams
  // agree after marker removal and comparison of stat group membership.
  let token = "TTRPGIRWorkflowAnchor";
  while (source.includes(token)) token += "X";
  const marker = new RegExp(` ${token}(\\d+)End`, "g");
  const eligible = new Set();
  const traced = lines.map((raw, index) => {
    const line = index + 1;
    if (protectedLines.has(line) || [raw, lines[index - 1], lines[index + 1]].some((value) => value?.length > 4096)) return raw;
    const heading = engine.parseHeadingLine(raw);
    const label = !lines[index - 1]?.trim() && !lines[index + 1]?.trim() &&
      /^[\p{L}\p{N}][\p{L}\p{M}\p{N} &'’–—:,-]{0,119}$/u.test(raw);
    if (!heading && !label || /[<>]|\{\{|\}\}|\\page\b/.test(raw)) return raw;
    eligible.add(line);
    const end = heading ? raw.length - heading.suffix.length : raw.length;
    return raw.slice(0, end) + ` ${token}${line}End` + raw.slice(end);
  }).join("\n");
  const config = engine.standardConversionConfig();
  const trace = engine.buildBookPackage(traced, fileName, engine.parseDocument(traced, config), config);
  const blocks = book.entries.flatMap((entry) => entry.blocks.map((block, blockIndex) => ({ block, entryId: entry.id, blockIndex })));
  const tracedBlocks = trace.entries.flatMap((entry) => entry.blocks);
  const anchors = [];
  const seen = new Set();
  const oldGroups = new Map();
  const traceGroups = new Map();
  const shapeMatches = blocks.length === tracedBlocks.length && blocks.every(({ block, entryId, blockIndex }, index) => {
    const original = JSON.parse(JSON.stringify(block));
    const marked = JSON.parse(JSON.stringify(tracedBlocks[index]));
    if (original.statBlock && marked.statBlock) {
      if (!oldGroups.has(original.statBlock)) oldGroups.set(original.statBlock, oldGroups.size);
      if (!traceGroups.has(marked.statBlock)) traceGroups.set(marked.statBlock, traceGroups.size);
      original.statBlock = oldGroups.get(original.statBlock);
      marked.statBlock = traceGroups.get(marked.statBlock);
    }
    const sourceLines = typeof marked.text === "string" ? [...marked.text.matchAll(marker)].map((match) => Number(match[1])) : [];
    if (sourceLines.length) marked.text = marked.text.replace(marker, "");
    if (JSON.stringify(original) !== JSON.stringify(marked)) return false;
    if (sourceLines.length === 1 && !block.statBlock && ["heading", "paragraph"].includes(block.type)) {
      const [line] = sourceLines;
      if (!eligible.has(line) || seen.has(line)) return false;
      const heading = engine.parseHeadingLine(lines[line - 1]);
      if (heading ? block.type !== "heading" || block.level !== heading.level :
        block.type !== "paragraph" || block.text !== lines[line - 1]) return true;
      seen.add(line);
      anchors.push({ line, raw: lines[line - 1], before: lines[line - 2] ?? "", after: lines[line] ?? "", entryId, blockIndex,
        expected: JSON.parse(JSON.stringify(block)) });
    }
    return true;
  });
  if (!shapeMatches) throw new Error("The source map could not be verified against the unmodified parse. No package was written.");
  return { anchors: anchors.sort((a, b) => a.line - b.line), lineCount: lines.length, warnings,
    unmappedLines: [...eligible].filter((line) => !seen.has(line)) };
}

function frontMatterBoundary(engine, source, book, fileName, config, warnings) {
  const lines = source.split(/\r?\n/);
  const range = publicationRange(lines);
  if (!range) return null;
  const { startLine, endLine, introductionLine } = range;
  const parse = (text) => engine.buildBookPackage(text, fileName, engine.parseDocument(text, config), config);
  const prefix = parse(lines.slice(0, endLine).join("\n"));
  const rest = parse([...lines.slice(0, startLine - 1), ...lines.slice(endLine)].join("\n"));
  const blockCount = prefix.entries.reduce((count, entry) => count + entry.blocks.length, 0);
  const original = book.entries.flatMap(({ blocks }) => blocks);
  if (!blockCount) return null;
  // Compare the two independent parses with both sides of the original split.
  // A change in IDs from parsing separately does not change the source content.
  const signature = (blocks, assets) => {
    const sourceById = new Map(assets.map(({ id, src }) => [id, src]));
    const statGroups = new Map();
    return JSON.stringify(blocks.map((block) => {
      const item = { ...block };
      if (item.type === "image") item.assetId = sourceById.get(item.assetId);
      if (item.statBlock) {
        if (!statGroups.has(item.statBlock)) statGroups.set(item.statBlock, statGroups.size);
        item.statBlock = statGroups.get(item.statBlock);
      }
      return item;
    }));
  };
  const matches = (part, blocks) => signature(part.entries.flatMap((entry) => entry.blocks), part.assets) === signature(blocks, book.assets);
  const splitGroup = original[blockCount - 1]?.statBlock && original[blockCount - 1].statBlock === original[blockCount]?.statBlock;
  if (!original[blockCount] || splitGroup || !matches(prefix, original.slice(0, blockCount)) || !matches(rest, original.slice(blockCount))) {
    warnings.push(`Could not verify the boundary before the Introduction at source line ${introductionLine}. Review this move manually.`);
    return null;
  }
  const target = { line: introductionLine, raw: lines[introductionLine - 1], before: lines[introductionLine - 2] ?? "", after: lines[introductionLine] ?? "" };
  if ([target.raw, target.before, target.after].some((value) => value.length > 4096)) {
    warnings.push(`The Introduction at source line ${introductionLine} exceeds the locator limits.`);
    return null;
  }
  return { startLine, endLine, target, blockCount };
}

async function optimizeCandidates(folder, candidatePaths) {
  const temp = await mkdtemp(join(tmpdir(), "ttrpgir-bookmaker-webp-"));
  const output = join(temp, "images");
  await mkdir(output);
  const request = join(temp, "candidates.json");
  await writeFile(request, JSON.stringify([...new Set(candidatePaths)]));
  const result = spawnSync(process.env.BOOKMAKER_PYTHON || "python", [join(root, "scripts", "optimize-bookmaker-images.py"), folder, request, output],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    await rm(temp, { recursive: true, force: true });
    throw new Error(`WebP optimization failed: ${(result.stderr || result.stdout || result.error?.message || "unknown error").trim().slice(-500)}`);
  }
  return { temp, output, optimized: JSON.parse(result.stdout) };
}

async function bundleImages(book, mappingDir, sourceSha256, engine, { webp = false } = {}) {
  const folder = await realpath(mappingDir);
  const reviewBytes = await readFile(join(folder, "image-review.json"));
  const review = JSON.parse(reviewBytes.toString("utf8"));
  if (review.version !== 1 || review.sourceSha256 !== sourceSha256 || !Array.isArray(review.pages)) {
    throw new Error("The image review belongs to a different Markdown file or version.");
  }
  const files = new Map();
  const choices = new Map();
  const validatedCandidates = new Map();
  const observed = new Set();
  const approvalText = await readFile(join(folder, "image-approvals.json"), "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  const selections = new Map();
  if (approvalText !== null) {
    const approvals = JSON.parse(approvalText);
    if (approvals.version !== 1 || approvals.reviewSha256 !== await engine.bookInstructions.digest(reviewBytes) ||
      !Array.isArray(approvals.selections)) throw new Error("The approvals belong to a different PDF image review.");
    for (const { line, path } of approvals.selections) {
      if (selections.has(line) || !Number.isSafeInteger(line) || typeof path !== "string") throw new Error("Invalid or duplicate image approval.");
      selections.set(line, path);
    }
  }
  for (const page of review.pages) {
    for (const occurrence of page.references) {
      observed.add(occurrence.url);
      const approved = selections.get(occurrence.line);
      if (approved === undefined) continue;
      selections.delete(occurrence.line);
      if (!page.candidates.some(({ path }) => path === approved) || !/^candidates\/p\d+-\d+\.png$/.test(approved)) {
        throw new Error(`Invalid image approval on page ${page.page}.`);
      }
      const path = await realpath(join(folder, approved));
      const local = relative(folder, path);
      if (isAbsolute(local) || local === ".." || local.startsWith(`..${sep}`)) throw new Error("An approved image points outside the review folder.");
      let candidate = validatedCandidates.get(approved);
      if (!candidate) {
        const bytes = await readFile(path);
        const sha = await engine.bookInstructions.digest(bytes);
        candidate = { sha, path: approved };
        validatedCandidates.set(approved, candidate);
      }
      const { sha } = candidate;
      if (page.candidates.find(({ path }) => path === approved).sha256 !== sha) throw new Error(`An approved candidate changed on page ${page.page}.`);
      const choicesForUrl = choices.get(occurrence.url) ?? new Map();
      choicesForUrl.set(sha, approved);
      choices.set(occurrence.url, choicesForUrl);
    }
  }
  if (selections.size) throw new Error("An image approval points to a source line outside the review.");
  const unresolved = [];
  const bundled = [];
  const toBundle = [];
  for (const asset of book.assets) {
    const original = asset.src;
    const matches = choices.get(original);
    if (matches?.size !== 1) {
      unresolved.push({ assetId: asset.id, url: original, reason: matches?.size > 1 ? "Conflicting approvals for a repeated URL" :
        observed.has(original) ? "No approved PDF candidate" : "URL absent from the PDF image review" });
      continue;
    }
    const [candidateSha, candidatePath] = matches.entries().next().value;
    toBundle.push({ asset, original, candidateSha, candidatePath });
  }
  let conversion;
  try {
    if (webp) conversion = await optimizeCandidates(folder, toBundle.map(({ candidatePath }) => candidatePath));
    for (const { asset, original, candidateSha, candidatePath } of toBundle) {
      const imageSha = webp ? conversion.optimized[candidatePath].sha256 : candidateSha;
      const path = `images/${imageSha}.${webp ? "webp" : "png"}`;
      if (!files.has(path)) {
        const bytes = webp ? await readFile(join(conversion.output, conversion.optimized[candidatePath].file)) :
          await readFile(join(folder, candidatePath));
        files.set(path, new Blob([bytes], { type: webp ? "image/webp" : "image/png" }));
      }
      asset.src = path;
      bundled.push({ assetId: asset.id, url: original, path, sha256: imageSha, ...(webp && { sourceCandidateSha256: candidateSha }) });
    }
  } finally {
    if (conversion) await rm(conversion.temp, { recursive: true, force: true });
  }
  return { files, bundled, unresolved };
}

export async function prepareBook(sourcePath, mappingDir, options = {}) {
  const sourceBytes = await readFile(sourcePath);
  const source = new TextDecoder("utf-8", { fatal: true }).decode(sourceBytes);
  if (/\r(?!\n)/.test(source)) throw new Error("Use a UTF-8 Markdown file with LF or CRLF line endings.");
  const fileName = basename(sourcePath);
  const engine = await loadMaker();
  const config = engine.standardConversionConfig();
  const parsed = engine.parseDocument(source, config);
  const book = JSON.parse(JSON.stringify(engine.buildBookPackage(source, fileName, parsed, config)));
  const { anchors, lineCount, warnings, unmappedLines } = sourceTargets(engine, source, book, fileName);
  const frontMatter = frontMatterBoundary(engine, source, book, fileName, config, warnings);
  const sourceSha256 = await engine.bookInstructions.digest(sourceBytes);
  const { files, bundled, unresolved } = await bundleImages(book, mappingDir, sourceSha256, engine, options);
  book.source.sourceHash = sourceSha256;
  engine.validateBookPackage(book);
  const bookSha256 = await engine.bookInstructions.bookDigest(book);
  const images = [...new Map(bundled.map(({ path, sha256 }) => [path, { path, sha256 }])).values()].sort((a, b) => a.path.localeCompare(b.path));
  const manifest = { format: "ttrpg-bookmaker-prepared", version: 2, sourceSha256, bookSha256, lineCount, anchors, images,
    unresolvedImages: unresolved.length, frontMatter };
  const blob = await engine.bookArchive.pack(book, files, manifest);
  const reopened = await engine.bookArchive.open(blob, engine.validateBookPackage, new AbortController().signal, { prepared: true });
  await engine.bookInstructions.verifyPrepared(reopened);
  return { blob, report: { sourceSha256, bookSha256, lineCount, mappedTargets: anchors.length, unmappedLines, imageFormat: options.webp ? "webp" : "png", bundled, unresolved, warnings, frontMatter } };
}

export async function validatePrepared(zipPath, sourcePath) {
  const engine = await loadMaker();
  const blob = new Blob([await readFile(zipPath)]);
  const prepared = await engine.bookArchive.open(blob, engine.validateBookPackage, new AbortController().signal, { prepared: true });
  const anchors = await engine.bookInstructions.verifyPrepared(prepared);
  if (sourcePath) {
    const sourceHash = await engine.bookInstructions.digest(await readFile(sourcePath));
    if (sourceHash !== prepared.manifest.sourceSha256) throw new Error("The prepared ZIP belongs to different Markdown bytes.");
  }
  return { sourceSha256: prepared.manifest.sourceSha256, mappedTargets: anchors.size,
    bundledImages: prepared.images.size, unresolvedImages: prepared.manifest.unresolvedImages };
}

async function main(args) {
  const [mode, ...rest] = args;
  const webp = rest.includes("--webp");
  const [source, input, output] = rest.filter((value) => value !== "--webp");
  if (mode === "extract" && source && input && output) {
    const run = spawnSync(process.env.BOOKMAKER_PYTHON || "python", [join(root, "scripts", "extract-bookmaker-images.py"), source, input, output],
      { stdio: "inherit" });
    if (run.error) throw run.error;
    if (run.status !== 0) throw new Error("PDF extraction failed.");
  } else if (mode === "pack" && source && input && output && /\.zip$/i.test(output)) {
    const reportPath = output.replace(/\.zip$/i, ".report.json");
    for (const name of [output, reportPath]) {
      if (await lstat(name).then(() => true, (error) => { if (error.code !== "ENOENT") throw error; return false; })) {
        throw new Error(`Choose a new output filename. ${name} already exists.`);
      }
    }
    const { blob, report } = await prepareBook(resolve(source), resolve(input), { webp });
    await mkdir(dirname(resolve(output)), { recursive: true });
    await writeFile(output, Buffer.from(await blob.arrayBuffer()), { flag: "wx" });
    await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
    console.log(`Prepared ${output}. ${report.mappedTargets} targets, ${report.bundled.length} bundled assets, ${report.unresolved.length} unresolved. See ${reportPath}.`);
  } else if (mode === "validate" && source) {
    const result = await validatePrepared(resolve(source), input ? resolve(input) : undefined);
    console.log(`Valid prepared ZIP: ${result.mappedTargets} mapped targets, ${result.bundledImages} bundled images, ${result.unresolvedImages} unresolved. Source ${result.sourceSha256}.`);
  } else {
    throw new Error("Usage: node scripts/prepare-bookmaker.mjs extract book.md book.pdf review-dir\n       node scripts/prepare-bookmaker.mjs pack book.md review-dir prepared.zip [--webp]\n       node scripts/prepare-bookmaker.mjs validate prepared.zip [book.md]");
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).catch((error) => { console.error(error.message); process.exitCode = 1; });
}
