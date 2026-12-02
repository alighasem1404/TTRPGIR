// Browser-free Bookmaker exporter. Node 18+; no npm packages or network access.
// Usage: node tools/build_bookmaker_zip.mjs <web.md> <pdf-work-dir> <book.zip>
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../bookmaker/', import.meta.url));
const [sourceFile, imageDir, outputFile] = process.argv.slice(2);
if (!sourceFile || !imageDir || !outputFile) {
  throw new Error('Usage: build_bookmaker_zip.mjs <web.md> <pdf-work-dir> <book.zip>');
}

// Load the original project code, with only DOM event registration disabled.
// No DOM functions are called: the parser and archive implementation are pure.
const require = createRequire(import.meta.url);
const JSZip = require(path.join(root, 'vendor/jszip-3.10.1/jszip.min.js'));
const context = vm.createContext({ Blob, Uint8Array, URL, JSZip, console,
  document: { addEventListener() {} } });
context.window = context;
const run = (code, filename = 'exporter') => vm.runInContext(code, context, { filename });
for (const file of ['book-contents.js', 'app.js', 'book-archive.js']) {
  run(fs.readFileSync(path.join(root, file), 'utf8'), file);
}
context.source = fs.readFileSync(sourceFile, 'utf8');
context.fileName = path.basename(sourceFile);
const book = run(`(() => {
  const config = {};
  const book = buildBookPackage(source, fileName, parseDocument(source, config), config);
  normalizeBookText(book);
  book.entries = separateBookParts(book.entries, entryHeadingLevel(config), { artifactKey: sourceArtifact, headingKey: sourceHeadingKey }).entries;
  validateBookPackage(book);
  return book;
})()`);

function parseCsv(text) {
  const records = []; let row = [], value = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { value += '"'; i++; }
      else if (ch === '"') quoted = false;
      else value += ch;
    } else if (ch === '"' && value === '') quoted = true;
    else if (ch === ',') { row.push(value); value = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(value); records.push(row); row = []; value = '';
    } else value += ch;
  }
  if (quoted) throw new Error('Unclosed quote in mapping.csv');
  if (row.length || value) records.push([...row, value]);
  const headers = records.shift()?.map(s => s.replace(/^\uFEFF/, '')) || [];
  for (const required of ['original_url', 'local_file']) {
    if (!headers.includes(required)) throw new Error(`Missing ${required} in mapping.csv`);
  }
  return records.filter(r => r.some(Boolean)).map(r => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ''])));
}

const pdfRoot = fs.realpathSync(imageDir);
const rows = parseCsv(fs.readFileSync(path.join(pdfRoot, 'mapping.csv'), 'utf8'));
const mappings = new Map(), conflicts = new Set(), rejected = [], fileCache = new Map();
const png = Buffer.from([137,80,78,71,13,10,26,10]);
for (const row of rows) {
  if (!row.original_url || !row.local_file || row.confidence === 'missing' || row.confidence === 'unresolved' || row.confidence === 'rejected') continue;
  const file = path.resolve(pdfRoot, row.local_file);
  try {
    const real = fs.realpathSync(file);
    const rel = path.relative(pdfRoot, real);
    if (rel.startsWith('..' + path.sep) || rel === '..' || path.isAbsolute(rel)) throw new Error('Image outside extraction directory');
    if (!fileCache.has(real)) {
      const bytes = fs.readFileSync(real);
      const ext = bytes.subarray(0, 8).equals(png) ? 'png' :
        bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'webp' : '';
      if (!ext) throw new Error('Image must be PNG or WebP');
      fileCache.set(real, { blob: new Blob([bytes], { type: `image/${ext}` }), ext,
        digest: createHash('sha256').update(bytes).digest('hex') });
    }
    const mapping = fileCache.get(real);
    const previous = mappings.get(row.original_url);
    if (previous && previous.digest !== mapping.digest) conflicts.add(row.original_url);
    else mappings.set(row.original_url, mapping);
  } catch (err) {
    rejected.push({ url: row.original_url, file: row.local_file, issue: err.message });
  }
}
for (const url of conflicts) mappings.delete(url);

const assets = new Map(book.assets.map(a => [a.id, a]));
const recoveries = new Map(), unresolved = [], used = new Set();
let imageBlocks = 0;
for (const entry of book.entries) for (const block of entry.blocks) {
  if (block.type !== 'image') continue;
  imageBlocks++;
  const asset = assets.get(block.assetId);
  const match = mappings.get(asset.src);
  if (!match) {
    unresolved.push({ entry: entry.title, url: asset.src,
      reason: conflicts.has(asset.src) ? 'Conflicting PDF matches for this URL' : 'No usable PDF match' });
    continue;
  }
  used.add(asset.src);
  recoveries.set(block, { fileName: `image-${String(recoveries.size + 1).padStart(5, '0')}.${match.ext}`,
    blob: match.blob, caption: block.caption ?? asset.alt ?? '' });
}

const archive = context.bookArchive;
const { blob, imageCount } = await archive.create(book, block => recoveries.get(block), new Map());
// Re-open the actual ZIP using the same archive loader and package validation
// as Bookmaker. Inspect every bundled image's signature and all references.
const opened = await archive.open(blob, run('validateBookPackage'), new AbortController().signal);
if (opened.bookPackage.entries.length !== book.entries.length || opened.images.size !== imageCount) {
  throw new Error('Archive round-trip validation failed');
}
const output = path.resolve(outputFile);
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, Buffer.from(await blob.arrayBuffer()));
const summary = { book: book.book.title, entries: book.entries.length, schemaVersion: book.schemaVersion,
  imageBlocks, bundledImages: imageCount, unresolved, conflictingUrls: [...conflicts], rejected,
  mappedUrlsNotImported: [...mappings.keys()].filter(url => !used.has(url)),
  validation: 'Original Bookmaker package validator and ZIP reader passed; no visual browser check performed.' };
fs.writeFileSync(output.replace(/\.zip$/i, '') + '.report.json', JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
