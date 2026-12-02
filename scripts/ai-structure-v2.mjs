// Whole-book structural plans. Models never regenerate source prose: the
// materializer copies every original line once, with audited structural edits.
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const defaultRoot = fileURLToPath(new URL('../ai-preprocess/', import.meta.url));
const pilot = 'Cat-Court-Sample-c587e4f4ad7c';
const stages = ['claude', 'gpt-independent', 'gpt-final'];
const sha = value => createHash('sha256').update(value).digest('hex');
const json = value => JSON.stringify(value, null, 2) + '\n';
const fail = message => { throw new Error(message); };
class PlanRejected extends Error {}
const exists = async file => { try { await fs.access(file); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
const readJson = async file => JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
const integer = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
const nonempty = s => typeof s === 'string' && !!s.trim();
const enc = s => Buffer.isBuffer(s) ? s : Buffer.from(s, 'utf8');
async function writeSame(file, value) {
  const bytes = enc(value);
  if (await exists(file)) {
    if (!(await fs.readFile(file)).equals(bytes)) fail(`Refusing to overwrite different saved data: ${file}`);
    return;
  }
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${randomUUID()}`;
  try {
    await fs.writeFile(temporary, bytes, { flag: 'wx' });
    // Expose only a complete file, without ever replacing an existing one.
    try { await fs.link(temporary, file); }
    catch (e) {
      if (e.code === 'EEXIST' && (await fs.readFile(file)).equals(bytes)) return;
      // Some Windows workspaces prohibit hard links. Keep the no-overwrite
      // guarantee on those volumes with an exclusive copy instead.
      if (!['EPERM', 'EACCES', 'ENOTSUP', 'EXDEV', 'ENOSYS'].includes(e.code)) throw e;
      try { await fs.copyFile(temporary, file, constants.COPYFILE_EXCL); }
      catch (copyError) { if (copyError.code !== 'EEXIST' || !(await fs.readFile(file)).equals(bytes)) throw copyError; }
    }
  } finally { if (await exists(temporary)) await fs.unlink(temporary); }
}

function heading(line) {
  const m = line.match(/^( {0,3})(#{1,6})([ \t]+)(\S.*)$/);
  if (!m) return null;
  const title = m[4].replace(/[ \t]+#+[ \t]*$/, '').trimEnd();
  return { level: m[2].length, indent: m[1], separator: m[3], title, suffix: m[4].slice(title.length) };
}
const isList = s => /^\s*(?:[-+*]|\d+[.)])[ \t]+\S/.test(s);
const isTable = s => /^\s*\|/.test(s);
const isPage = s => /^\s*\\page(?:\s|$)/.test(s);

// Atomic ranges prevent a relocation from splitting wrappers, stat groups,
// fenced metadata, HTML comments, tables, or consecutive list items.
export function scanStructure(lines) {
  const protectedLines = new Set(), atomic = [], protectedSpans = [], warnings = [];
  const wrappers = [];
  let fence = null, comment = null, raw = null, headerEnd = 0;
  const protect = (start, end, kind) => {
    const span = { start, end, kind }; atomic.push(span); protectedSpans.push(span);
    for (let n = start; n <= end; n++) protectedLines.add(n);
  };
  for (let i = 0; i < lines.length; i++) {
    const n = i + 1, text = lines[i];
    const marker = text.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (marker && marker[1][0] === fence.marker[0] && marker[1].length >= fence.marker.length && !marker[2].trim()) {
        protect(fence.start, n, 'fence');
        if (fence.header && (fence.start === 1 || lines.slice(headerEnd, fence.start - 1).every(s => !s.trim()))) headerEnd = n;
        fence = null;
      }
      continue;
    }
    if (comment !== null) { if (text.includes('-->')) { protect(comment, n, 'comment'); comment = null; } continue; }
    if (raw) { if (text.toLowerCase().includes(`</${raw.name}>`)) { protect(raw.start, n, raw.name); raw = null; } continue; }
    if (marker) { fence = { start: n, marker: marker[1], header: /^\s*(metadata|css)\b/i.test(marker[2]) }; continue; }
    if (text.includes('<!--')) {
      if (text.lastIndexOf('<!--') > text.lastIndexOf('-->')) comment = n;
      else protect(n, n, 'comment');
      // Ignore tokens in comments, not in ordinary source before/after a comment.
      continue;
    }
    const rawMatch = text.match(/<(style|script)\b/i);
    if (rawMatch) {
      const name = rawMatch[1].toLowerCase();
      if (text.toLowerCase().includes(`</${name}>`)) protect(n, n, name);
      else raw = { start: n, name };
      continue;
    }
    for (const token of text.matchAll(/\{\{|\}\}/g)) {
      if (token[0] === '{{') wrappers.push({ start: n, kind: /^monster(?=[\s,:}]|$)/i.test(text.slice(token.index + 2)) ? 'monster' : 'wrapper' });
      else if (wrappers.length) {
        const open = wrappers.pop();
        if (open.kind === 'monster') protect(open.start, n, open.kind);
        else atomic.push({ ...open, end: n });
      } else warnings.push(`Unmatched closing wrapper at source line ${n}.`);
    }
  }
  if (fence) { protect(fence.start, lines.length, 'fence'); warnings.push(`Unclosed fence at line ${fence.start}.`); }
  if (comment !== null) { protect(comment, lines.length, 'comment'); warnings.push(`Unclosed comment at line ${comment}.`); }
  if (raw) { protect(raw.start, lines.length, raw.name); warnings.push(`Unclosed ${raw.name} at line ${raw.start}.`); }
  for (const open of wrappers) {
    if (open.kind === 'monster') protect(open.start, lines.length, open.kind);
    else atomic.push({ ...open, end: lines.length });
    warnings.push(`Unclosed ${open.kind} at line ${open.start}.`);
  }
  for (let i = 0; i < lines.length; i++) {
    const kind = isTable(lines[i]) ? 'table' : isList(lines[i]) ? 'list' : '';
    if (!kind) continue;
    const start = i + 1;
    const same = kind === 'table' ? isTable : isList;
    while (i + 1 < lines.length && same(lines[i + 1])) i++;
    atomic.push({ start, end: i + 1, kind });
  }
  return { protectedLines, protectedSpans, atomic, warnings, headerEnd };
}

function anchorsFor(lines, structure, outline = []) {
  const legacyProtected = new Set(outline.filter(h => h.protected).map(h => h.line));
  const anchors = [];
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i], n = i + 1, h = heading(text);
    let title = '', kind = '', level = 0;
    if (h) { title = h.title; kind = 'heading'; level = h.level; }
    else {
      const list = text.match(/^\s*(?:[-+*]|\d+[.)])\s+#{1,6}\s+(\S.*)$/);
      const bold = text.match(/^ {0,3}\*\*(\S[^*]*?)\*\*(:?)[ \t]*$/);
      const plain = /^[\p{Lu}][\p{L}\p{N} '\u2019&–—-]{0,79}$/u.test(text) && text.trim().split(/\s+/).length <= 7 && !lines[i-1]?.trim() && !lines[i+1]?.trim();
      if (list) { kind = 'list-heading'; title = list[1].trimEnd(); }
      else if (bold) { kind = 'bold-label'; title = bold[1] + bold[2]; }
      else if (plain) { kind = 'possible-plain-label'; title = text; }
    }
    if (kind) anchors.push({ id: `L${n}-${sha(text).slice(0, 8)}`, line: n, kind, level, title, text, protected: structure.protectedLines.has(n) || legacyProtected.has(n) });
  }
  return anchors;
}

const crosses = (spans, n) => spans.some(s => s.start < n && n <= s.end);
function moveBoundary(lines, structure, n) {
  if (!integer(n, structure.headerEnd + 1, lines.length) || crosses(structure.atomic, n)) return false;
  const line = lines[n - 1];
  if (n === lines.length && !line.trim()) return true;
  // A blank run before a real heading/page is a safe section boundary too.
  let i = n - 1;
  while (i < lines.length - 1 && !lines[i].trim()) i++;
  return !structure.protectedLines.has(i + 1) && (!!heading(lines[i]) || isPage(lines[i]));
}
function insertBoundary(lines, structure, n) {
  if (!integer(n, structure.headerEnd + 1, lines.length)) return false;
  if (crosses(structure.protectedSpans, n) || crosses(structure.atomic.filter(s => s.kind === 'table' || s.kind === 'list'), n)) return false;
  const current = lines[n - 1], prev = lines[n - 2] ?? '';
  return !current.trim() || !prev.trim() || !!heading(current) || isPage(current) || /^\s*\{\{/.test(current);
}
const validTitle = s => nonempty(s) && s === s.trim() && !/[\r\n\x00-\x1f\ufffd]/.test(s) && !/^(#|```|~~~)|\{\{|\}\}|\\page\b/.test(s);
const links = s => s.match(/https?:\/\/[^\s)]+|\]\([^)]*\)/g) || [];

// A print book's opening publication pages belong at the end of the web book.
// Keep the technical metadata/CSS header, and attach the introductory page's
// own page marker/cover directives to the introduction rather than its preface.
const isIntroduction = title => /^(?:\d+(?:\.\d+)*[.)]?\s+)?introduction(?:\s*[:\u2013\u2014-].*|\s+to\b.*)?$/i.test(title.trim());
function frontMatterRange(ctx, plan) {
  const { lines, anchors, structure } = ctx;
  const original = anchors.find(a => !a.protected && a.line > structure.headerEnd && a.kind === 'heading' && isIntroduction(a.title));
  const supplied = [
    ...plan.insertions.filter(i => isIntroduction(i.title)).map(i => i.beforeLine),
    ...plan.headingEdits.filter(g => g.title && isIntroduction(g.title)).flatMap(g => g.anchors.map(id => anchors.find(a => a.id === id)?.line)),
  ].filter(n => integer(n, structure.headerEnd + 1, lines.length)).sort((a,b) => a-b)[0];
  const intro = original?.line || supplied;
  if (!intro) return null; // Books without a clear intro must not lose their opening chapter.
  const start = structure.headerEnd + 1;
  let boundary = intro;
  // Do not split a layout wrapper containing the introduction heading.
  for (;;) {
    const enclosing = structure.atomic.filter(s => s.start < boundary && boundary <= s.end);
    if (!enclosing.length) break;
    boundary = Math.min(...enclosing.map(s => s.start));
  }
  // Include the introduction's own page break and immediately preceding
  // layout-only lines. Stop at that page break, not at the previous page's art.
  while (boundary > start) {
    const prev = lines[boundary - 2];
    if (isPage(prev)) { boundary--; break; }
    if (!prev.trim() || /^\s*(?::+|\{\{(?:pageNumber|insideCover)(?:[,\s][^}]*|)\}\})\s*$/i.test(prev)) { boundary--; continue; }
    break;
  }
  if (boundary <= start || crosses(structure.atomic, boundary) || !lines.slice(start - 1, boundary - 1).some(s => s.trim())) return null;
  return { startLine: start, endLine: boundary - 1, introductionLine: intro };
}

export function publicationRange(lines) {
  const structure = scanStructure(lines);
  const range = frontMatterRange({ lines, structure, anchors: anchorsFor(lines, structure) }, { insertions: [], headingEdits: [] });
  if (!range) return null;
  const page = lines.slice(0, range.introductionLine - 1).findLastIndex(isPage) + 1;
  const prelude = lines.slice(page, range.introductionLine - 1);
  // Artwork before the heading on the Introduction's own printed page belongs with it.
  if (page > range.startLine && page <= range.endLine && !crosses(structure.atomic, page) &&
    prelude.every((line) => !line.trim() || /^\s*(?:!\[|:+\s*$|\{\{(?:pageNumber|insideCover)\b)/i.test(line))) {
    return { ...range, endLine: page - 1 };
  }
  return range;
}

function chunkIndex(lines) {
  const out = [];
  for (let start = 1; start <= lines.length; start += 400) {
    const end = Math.min(start + 399, lines.length);
    out.push({ id: `lines-${start}-${end}`, start, end, file: `chunks/lines-${start}-${end}.txt` });
  }
  return out;
}

export function makeContext(job, bytes, outline = []) {
  if (sha(bytes) !== job.sourceSha256) fail('Original source checksum changed. Re-prepare a new original job, never overwrite its snapshot.');
  const text = bytes.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(bytes)) fail('Original source is not valid UTF-8.');
  const lines = text.split(/\r\n|\r|\n/);
  if (lines.length !== job.lineCount) fail('Original line count differs from job metadata.');
  const endings = text.match(/\r\n|\r|\n/g) || [];
  const eol = endings[0] || '\n';
  const structure = scanStructure(lines), anchors = anchorsFor(lines, structure, outline), chunks = chunkIndex(lines);
  return { job, lines, bytes, eol, mixedEndings: endings.some(x => x !== eol), structure, anchors, chunks };
}

export function materialize(ctx, plan) {
  const { job, lines, eol, structure, anchors, chunks } = ctx;
  if (!plan || plan.sourceSha256 !== job.sourceSha256) fail('Plan sourceSha256 does not match the original.');
  if (plan.status !== 'ready') fail('Model declared its plan incomplete. Review the saved candidate before retrying.');
  for (const key of ['bookPurpose','architecture','reviewSummary']) if (!nonempty(plan[key])) fail(`Missing ${key}.`);
  for (const key of ['coverage','headingEdits','insertions','moves','issues']) if (!Array.isArray(plan[key])) fail(`Missing array ${key}.`);
  const expectedCoverage = new Set(chunks.map(c => c.id)), covered = new Set();
  for (const c of plan.coverage) {
    if (!c || !expectedCoverage.has(c.chunk) || covered.has(c.chunk) || !nonempty(c.summary)) fail(`Invalid/duplicate coverage chunk ${c?.chunk}.`);
    covered.add(c.chunk);
  }
  if (covered.size !== expectedCoverage.size) fail(`Missing full-source coverage: ${[...expectedCoverage].filter(x => !covered.has(x)).join(', ')}.`);
  const byId = new Map(anchors.map(a => [a.id, a])), edits = new Map(), inserted = new Map(), audit = [];
  for (const group of plan.headingEdits) {
    if (!group || !Array.isArray(group.anchors) || !group.anchors.length || !integer(group.level, 0, 6) || typeof group.title !== 'string' || !nonempty(group.reason)) fail('Malformed heading edit group.');
    if (group.title && (group.anchors.length !== 1 || !validTitle(group.title))) fail('A custom title must be valid and target exactly one anchor.');
    for (const id of group.anchors) {
      const a = byId.get(id);
      if (!a || a.protected || edits.has(a.line)) fail(`Unknown, duplicate, or protected heading anchor: ${id}.`);
      const original = heading(a.text), level = group.level;
      if (!original && group.title) fail(`Promotion ${id} must preserve the original label; use a new heading insertion for a different title.`);
      if (level === 0 && (!original || group.title)) fail(`Demotion ${id} is only for an existing heading with its original title.`);
      if (a.kind === 'list-heading') {
        for (let i = a.line; i < lines.length && /^\s+[-+*]\s+/.test(lines[i]); i++) if (/^ {4,}|^\t/.test(lines[i])) fail(`List label ${id} has deeply indented child items; add a heading before the intact list instead.`);
      }
      const title = group.title || a.title;
      if (JSON.stringify(links(a.title)) !== JSON.stringify(links(title))) fail(`Heading ${id} would change its link or URL.`);
      const replacement = level === 0 ? title : original ? `${original.indent}${'#'.repeat(level)}${original.separator}${title}${original.suffix}` : `${'#'.repeat(level)} ${title}`;
      edits.set(a.line, replacement);
      if (replacement !== a.text) audit.push({ line: a.line, old: a.text, new: replacement, reason: group.reason, kind: a.kind });
    }
  }
  for (const op of plan.insertions) {
    if (!op || !integer(op.level, 1, 6) || !validTitle(op.title) || links(op.title).length || !nonempty(op.reason) || !insertBoundary(lines, structure, op.beforeLine)) fail(`Invalid/unsafe heading insertion before original line ${op?.beforeLine}. Use a plain title and see boundaries.json.`);
    const list = inserted.get(op.beforeLine) || [];
    list.push({ text: `${'#'.repeat(op.level)} ${op.title}`, insertion: op }); inserted.set(op.beforeLine, list);
  }
  const moved = new Set(), movesByTarget = new Map();
  for (const op of plan.moves) {
    if (!op || !integer(op.startLine, structure.headerEnd + 1, lines.length - 1) || !integer(op.endLine, op.startLine, lines.length - 1) || !nonempty(op.reason) || !moveBoundary(lines, structure, op.startLine) || !moveBoundary(lines, structure, op.endLine + 1) || !moveBoundary(lines, structure, op.beforeLine)) fail(`Unsafe move ${op?.startLine}-${op?.endLine} before ${op?.beforeLine}; use listed move boundaries and keep complete blocks together.`);
    if (!anchors.some(a => a.kind === 'heading' && !a.protected && a.line >= op.startLine && a.line <= op.endLine)) fail(`Move ${op.startLine}-${op.endLine} has no standalone section heading.`);
    for (let n = op.startLine; n <= op.endLine; n++) {
      if (moved.has(n)) fail(`Overlapping move at source line ${n}.`);
      moved.add(n);
    }
    const list = movesByTarget.get(op.beforeLine) || [];
    list.push(op); movesByTarget.set(op.beforeLine, list);
  }
  for (const target of movesByTarget.keys()) if (moved.has(target)) fail(`Move destination ${target} is inside a moved range.`);
  for (const issue of plan.issues) if (!issue || !integer(issue.line, 1, lines.length) || !nonempty(issue.description)) fail('Invalid review issue.');

  let records = [];
  const seen = new Set();
  const append = n => {
    if (seen.has(n)) fail(`Internal duplicate source line ${n}.`);
    seen.add(n);
    for (const x of inserted.get(n) || []) records.push(x);
    records.push({ source: n, text: edits.get(n) ?? lines[n - 1] });
  };
  for (let n = 1; n <= lines.length; n++) {
    for (const move of movesByTarget.get(n) || []) for (let x = move.startLine; x <= move.endLine; x++) append(x);
    if (!moved.has(n)) append(n);
  }
  const frontMatter = frontMatterRange(ctx, plan);
  const policyInsertions = [];
  if (frontMatter) {
    const belongs = r => {
      const n = r.source || r.insertion.beforeLine;
      return n >= frontMatter.startLine && n <= frontMatter.endLine;
    };
    const movedRecords = records.filter(belongs).sort((a,b) => (a.source || a.insertion.beforeLine) - (b.source || b.insertion.beforeLine)), retained = records.filter(r => !belongs(r));
    // Put the old front matter before the final empty-line sentinel, keeping
    // the ending newline and every original line exactly once.
    const finalSentinel = retained.at(-1)?.source === lines.length && !lines.at(-1).trim() ? retained.pop() : null;
    const firstHeading = movedRecords.find(r => heading(r.text)?.level <= 2 && (!r.source || !structure.protectedLines.has(r.source)));
    const lastGroup = retained.findLast(r => heading(r.text)?.level === 1 && (!r.source || !structure.protectedLines.has(r.source)));
    if (firstHeading && heading(firstHeading.text).level === 2 && !/^(?:back matter|publishing and credits|publishing & credits)$/i.test(heading(lastGroup?.text || '')?.title || '')) {
      const insertion = { beforeLine: frontMatter.startLine, level: 1, title: 'Back Matter', reason: 'Group relocated publication and pre-introduction material separately from the main book.' };
      movedRecords.unshift({ text: '# Back Matter', insertion });
      policyInsertions.push(insertion);
    }
    records = retained.concat(movedRecords, finalSentinel ? [finalSentinel] : []);
  }
  if (seen.size !== lines.length) fail('Internal source coverage mismatch.');
  for (const rec of records) if (rec.source && !edits.has(rec.source) && rec.text !== lines[rec.source - 1]) fail(`Unapproved body edit at ${rec.source}.`);
  // Each protected span must remain verbatim and contiguous in the output.
  const outputPosition = new Map(records.flatMap((r, i) => r.source ? [[r.source, i]] : []));
  for (const s of structure.protectedSpans) {
    const start = outputPosition.get(s.start);
    for (let n = s.start; n <= s.end; n++) {
      const record = records[start + n - s.start];
      if (record?.source !== n || record.text !== lines[n - 1]) fail(`Protected ${s.kind} span ${s.start}-${s.end} changed or split.`);
    }
  }
  const outputLines = records.map(r => r.text), outputStructure = scanStructure(outputLines);
  if (outputStructure.warnings.length > structure.warnings.length) fail('Plan introduced unmatched wrappers or fenced regions.');
  const nav = [], warnings = [...structure.warnings];
  let group = null, entry = null, prior = 2, entryCount = 0;
  for (let i = 0; i < outputLines.length; i++) {
    const h = heading(outputLines[i]);
    if (!h || outputStructure.protectedLines.has(i + 1)) continue;
    nav.push({ level: h.level, title: h.title, outputLine: i + 1, sourceLine: records[i].source || records[i].insertion.beforeLine, inserted: !records[i].source });
    if (h.level === 1) {
      if (group && !entry) warnings.push(`H1 group without H2: ${group.title} (output line ${group.line}).`);
      group = { title: h.title, line: i + 1 }; entry = null;
    } else if (h.level === 2) { entry = h.title; entryCount++; }
    else {
      if (!entry) warnings.push(`Subheading outside an H2 entry: ${h.title} (output line ${i + 1}).`);
      else if (h.level > prior + 1) warnings.push(`Skipped subordinate heading level at output line ${i + 1}: ${h.title}.`);
    }
    prior = h.level;
  }
  if (group && !entry) warnings.push(`H1 group without H2: ${group.title} (output line ${group.line}).`);
  if (!entryCount) fail('No clickable H2 entries were produced.');
  const placement = [];
  for (let i = 0; i < records.length; i++) {
    const r = records[i]; if (!r.source) continue;
    const last = placement.at(-1);
    if (last && last.sourceEnd + 1 === r.source && last.outputEnd + 1 === i + 1) { last.sourceEnd = r.source; last.outputEnd = i + 1; }
    else placement.push({ sourceStart: r.source, sourceEnd: r.source, outputStart: i + 1, outputEnd: i + 1 });
  }
  return { text: outputLines.join(eol), audit, nav, placement, warnings, entryCount, protectedCount: structure.protectedSpans.length, originalLines: lines.length, addedLines: records.length - lines.length, mixedEndings: ctx.mixedEndings, frontMatter, policyInsertions };
}

function report(ctx, plan, result, stage, workflow) {
  const { job } = ctx;
  return [`# ${job.relative} — ${stage === 'gpt-final' ? 'final structural review (pilot candidate)' : stage + ' structural plan'}`, '',
    `- Source SHA-256: ${job.sourceSha256}`, `- Workflow: v2 ${workflow}`, `- Status: mechanically validated; ${stage === 'gpt-final' ? 'awaiting human Bookmaker inspection' : 'internal draft'}`, '',
    '## Book purpose', plan.bookPurpose, '', '## Architecture', plan.architecture, '', '## Model review', plan.reviewSummary, '',
    '## Verified by the local materializer', `- ${result.originalLines} original lines accounted for exactly once.`, `- ${result.audit.length} audited heading/label edits, ${result.addedLines} inserted headings, ${plan.moves.length} model-proposed intact-range moves.`, ...(result.frontMatter ? [`- Pre-introduction material (source lines ${result.frontMatter.startLine}–${result.frontMatter.endLine}) moved to the end; original Introduction at line ${result.frontMatter.introductionLine}. Technical header retained at the front.`] : []), `- ${result.protectedCount} protected blocks unchanged and contiguous.`, `- ${result.entryCount} clickable H2 entries detected outside protected regions.`, ...(result.mixedEndings ? ['- Mixed source line endings normalized to the first original newline style.'] : []), '- Semantic quality and actual Bookmaker rendering are not certified by mechanical validation.', '',
    '## Actual generated navigation (H1–H3)', ...result.nav.filter(h => h.level <= 3).map(h => `${'  '.repeat(h.level - 1)}- H${h.level} ${h.title} (source ${h.sourceLine}${h.inserted ? ', new title' : ''}; output ${h.outputLine})`), '',
    '## Structural diagnostics', ...(result.warnings.length ? result.warnings.map(w => `- ${w}`) : ['- No mechanical navigation warnings.']), '', '## Heading/label changes', ...result.audit.map(a => `- L${a.line}: ${JSON.stringify(a.old)} → ${JSON.stringify(a.new)} — ${a.reason}`), ...[...plan.insertions, ...result.policyInsertions].map(a => `- Before L${a.beforeLine}: H${a.level} ${a.title} — ${a.reason}`), '',
    '## Relocated ranges', ...(result.frontMatter ? [`- Automatic front-matter policy: L${result.frontMatter.startLine}–${result.frontMatter.endLine} → end of book.`] : []), ...(plan.moves.length ? plan.moves.map(m => `- L${m.startLine}–${m.endLine} before L${m.beforeLine}: ${m.reason}`) : result.frontMatter ? [] : ['- No moves.']), '', '## Complete source coverage reported by model', ...plan.coverage.map(c => `- ${c.chunk}: ${c.summary}`), '',
    '## Source-to-output placement', ...result.placement.map(p => `- L${p.sourceStart}–${p.sourceEnd} → L${p.outputStart}–${p.outputEnd}`), '', '## Model issues / manual review', ...(plan.issues.length ? plan.issues.map(i => `- L${i.line}: ${i.description}`) : ['- None reported.']), ''].join('\n');
}

async function loadRun(root, jobId, requestedWorkflow) {
  const manifest = await readJson(path.join(root, 'manifest.json'));
  const job = manifest.find(j => j.id === jobId);
  if (!job) fail(`Unknown job: ${jobId}. Run the legacy prepare command only if you need to register a new original input.`);
  const sourceDir = path.join(root, 'jobs', job.id), project = path.dirname(root);
  const bytes = await fs.readFile(path.join(sourceDir, 'source.md'));
  const outline = await readJson(path.join(sourceDir, 'outline.json'));
  const engineBytes = await fs.readFile(fileURLToPath(import.meta.url));
  const fingerprint = (shared, engine) => sha(Buffer.concat([bytes, enc(json(job)), enc(json(outline)), ...Object.values(shared), engine])).slice(0, 16);
  const names = ['STRUCTURE-REVIEW-V2.md', 'STRUCTURE-PLAN-SCHEMA.json', 'MD_TO_WEB_POLICY.md', 'BOOK_FORMAT.md'];
  // An active/explicitly resumed run uses its own verified immutable inputs.
  // This allows Bookmaker documentation to evolve without invalidating work
  // already submitted to a reviewer under the previous rules.
  if (requestedWorkflow) {
    if (!/^[a-f0-9]{16}$/.test(requestedWorkflow)) fail('Invalid workflow ID.');
    const runDir = path.join(root, 'v2', 'jobs', job.id, 'runs', requestedWorkflow), inputDir = path.join(runDir, 'inputs');
    const snapshot = path.join(runDir, 'engine.snapshot.mjs');
    if (!await exists(snapshot)) fail(`Run ${requestedWorkflow} has no verified materializer snapshot. Cannot safely resume it with a different workflow.`);
    const shared = Object.fromEntries(await Promise.all(names.map(async name => [name, await fs.readFile(path.join(inputDir, name))])));
    const frozenEngine = await fs.readFile(snapshot);
    if (fingerprint(shared, frozenEngine) !== requestedWorkflow) fail('Saved workflow fingerprint differs from the original source, job, policies or materializer. Cannot safely resume.');
    const frozen = frozenEngine.equals(engineBytes) ? { makeContext, materialize } : await import(pathToFileURL(snapshot).href);
    const ctx = frozen.makeContext(job, bytes, outline);
    // Verify the complete input bundle, not just the source checksum. These
    // files are never replaced during recovery.
    await writeSame(path.join(inputDir, 'source.md'), bytes);
    for (const [name, value] of Object.entries({ 'job.json': job, 'outline.json': outline, 'anchors.json': ctx.anchors, 'chunks.json': ctx.chunks })) await writeSame(path.join(inputDir, name), json(value));
    for (const chunk of ctx.chunks) await writeSame(path.join(inputDir, chunk.file), ctx.lines.slice(chunk.start - 1, chunk.end).map((s, i) => `${chunk.start + i}\t${s}`).join('\n') + '\n');
    if (!await exists(path.join(inputDir, 'boundaries.json'))) fail('Saved boundary index is missing; cannot safely resume.');
    return { root, ctx, outline, shared, workflow: requestedWorkflow, runDir, inputDir, engineBytes: frozenEngine, materialize: frozen.materialize, pinned: true };
  }
  const ctx = makeContext(job, bytes, outline);
  const shared = {
    'STRUCTURE-REVIEW-V2.md': await fs.readFile(path.join(root, 'STRUCTURE-REVIEW-V2.md')),
    'STRUCTURE-PLAN-SCHEMA.json': await fs.readFile(path.join(root, 'STRUCTURE-PLAN-SCHEMA.json')),
    'MD_TO_WEB_POLICY.md': await fs.readFile(path.join(project, 'MD_TO_WEB_POLICY.md')),
    'BOOK_FORMAT.md': await fs.readFile(path.join(project, 'BOOK_FORMAT.md')),
  };
  const workflow = fingerprint(shared, engineBytes);
  const runDir = path.join(root, 'v2', 'jobs', job.id, 'runs', workflow), inputDir = path.join(runDir, 'inputs');
  return { root, ctx, outline, shared, workflow, runDir, inputDir, engineBytes, materialize, pinned: false };
}
async function prepare(run) {
  const { ctx, inputDir, shared, outline } = run;
  const summary = { job: ctx.job, runDir: run.runDir, inputDir, workflow: run.workflow, chunks: ctx.chunks.length, anchors: ctx.anchors.length, pinned: run.pinned };
  if (run.pinned) return summary;
  await writeSame(path.join(run.runDir, 'engine.snapshot.mjs'), run.engineBytes);
  for (const [name, bytes] of Object.entries(shared)) await writeSame(path.join(inputDir, name), bytes);
  await writeSame(path.join(inputDir, 'source.md'), ctx.bytes);
  for (const [name, value] of Object.entries({ 'job.json': ctx.job, 'outline.json': outline, 'anchors.json': ctx.anchors, 'chunks.json': ctx.chunks, 'boundaries.json': {
    allowedInsertBeforeLines: ctx.lines.flatMap((_, i) => insertBoundary(ctx.lines, ctx.structure, i + 1) ? [i + 1] : []),
    allowedMoveBoundaries: ctx.lines.flatMap((_, i) => moveBoundary(ctx.lines, ctx.structure, i + 1) ? [i + 1] : []),
    sourceWarnings: ctx.structure.warnings,
  } })) await writeSame(path.join(inputDir, name), json(value));
  for (const chunk of ctx.chunks) await writeSame(path.join(inputDir, chunk.file), ctx.lines.slice(chunk.start - 1, chunk.end).map((s, i) => `${chunk.start + i}\t${s}`).join('\n') + '\n');
  return summary;
}

const stageDir = (run, stage) => path.join(run.runDir, 'stages', stage);
async function checkStage(run, stage) {
  const dir = stageDir(run, stage), receiptFile = path.join(dir, 'accepted.json');
  if (!await exists(receiptFile)) return null;
  const receipt = await readJson(receiptFile);
  if (!/^[a-f0-9]{64}$/.test(receipt.planHash || '') || receipt.workflow !== run.workflow) fail(`Invalid checkpoint for ${stage}.`);
  const artifact = path.join(dir, receipt.planHash), planFile = path.join(artifact, 'plan.json'), draftFile = path.join(artifact, 'draft.md'), reportFile = path.join(artifact, 'review.md');
  const planBytes = await fs.readFile(planFile), draft = await fs.readFile(draftFile), audit = await fs.readFile(reportFile);
  if (sha(planBytes) !== receipt.planHash || sha(draft) !== receipt.draftHash || sha(audit) !== receipt.reviewHash) fail(`Checkpoint files changed for ${stage}; refusing to use them.`);
  const plan = JSON.parse(planBytes.toString('utf8'));
  if (run.materialize(run.ctx, plan).text !== draft.toString('utf8')) fail(`Checkpoint no longer materializes for ${stage}.`);
  return { planFile, draftFile, reportFile };
}
async function accept(run, stage, candidate) {
  const existing = await checkStage(run, stage); if (existing) return existing;
  let plan, result;
  try { plan = await readJson(candidate); result = run.materialize(run.ctx, plan); }
  catch (e) { if (e.code) throw e; throw new PlanRejected(e.message); }
  const planBytes = enc(json(plan));
  const planHash = sha(planBytes), draft = enc(result.text), audit = enc(report(run.ctx, plan, result, stage, run.workflow));
  const dir = stageDir(run, stage), artifact = path.join(dir, planHash);
  await writeSame(path.join(artifact, 'plan.json'), planBytes);
  await writeSame(path.join(artifact, 'draft.md'), draft);
  await writeSame(path.join(artifact, 'review.md'), audit);
  await writeSame(path.join(dir, 'accepted.json'), json({ workflow: run.workflow, planHash, draftHash: sha(draft), reviewHash: sha(audit) }));
  return await checkStage(run, stage);
}
async function publish(run, mode = 'both') {
  const required = mode === 'both' ? stages : mode === 'gpt' ? ['gpt-independent'] : mode === 'claude' ? ['claude'] : fail('Invalid review mode.');
  for (const stage of required) if (!await checkStage(run, stage)) fail(`Missing validated ${stage} stage.`);
  const final = await checkStage(run, required.at(-1)), output = path.join(run.root, 'v2', 'output');
  const relative = run.ctx.job.relative.replace(/\.(md|markdown|txt)$/i, '');
  const draftFile = path.resolve(output, relative + '.web.md'), reportFile = path.resolve(output, relative + '.review.md');
  const contained = p => !path.relative(output, p).startsWith('..') && !path.isAbsolute(path.relative(output, p));
  if (![draftFile, reportFile].every(contained)) fail('Unsafe output path.');
  const files = [[draftFile, await fs.readFile(final.draftFile)], [reportFile, await fs.readFile(final.reportFile)]];
  for (const [file, bytes] of files) if (await exists(file) && !(await fs.readFile(file)).equals(bytes)) fail(`Named output exists and differs; it was preserved. Final validated candidate is at ${final.draftFile}.`);
  for (const [file, bytes] of files) await writeSame(file, bytes);
  return { draftFile, reportFile, note: 'Pilot candidate only. Import and inspect in Bookmaker before approving the workflow.' };
}

async function main() {
  const args = process.argv.slice(2), opt = name => args[args.indexOf(name) + 1];
  const root = args.includes('--root') ? path.resolve(opt('--root')) : defaultRoot;
  const run = await loadRun(root, args.includes('--job') ? opt('--job') : pilot, args.includes('--workflow') ? opt('--workflow') : undefined);
  const cmd = args[0], stage = args.includes('--stage') ? opt('--stage') : '';
  if (['check','accept'].includes(cmd) && !stages.includes(stage)) fail('Invalid --stage.');
  let result;
  if (cmd === 'prepare') result = await prepare(run);
  else if (cmd === 'check') { result = await checkStage(run, stage); if (!result) { process.exitCode = 2; return; } }
  else if (cmd === 'accept') { if (!args.includes('--plan')) fail('Missing --plan.'); result = await accept(run, stage, path.resolve(opt('--plan'))); }
  else if (cmd === 'publish') result = await publish(run, args.includes('--mode') ? opt('--mode') : 'both');
  else fail('Usage: ai-structure-v2.mjs prepare|check|accept|publish --job <id> [--stage <stage>] [--plan <file>]');
  console.log(JSON.stringify(result));
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(e => { console.error(e.message); process.exitCode = e instanceof PlanRejected ? 2 : 1; });
}
