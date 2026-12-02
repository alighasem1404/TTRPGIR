// STEP 2 - v2 structure, using the project's own materializer (bookmaker/scripts/ai-structure-v2.mjs).
//   node tools/v2_structure.mjs prepare book.md work/v2         -> job.json, chunks/, anchors.txt, frontmatter.txt
//   node tools/v2_structure.mjs build   book.md work/v2/plan.json work/v2   -> "<name>.web.md", tree.txt, audit.json
// The plan must follow policy/STRUCTURE-PLAN-SCHEMA.json. build fails loudly if the plan is unsafe.
import fs from 'node:fs'; import path from 'node:path'; import { createHash } from 'node:crypto';
import { makeContext, materialize } from '../bookmaker/scripts/ai-structure-v2.mjs';
const [cmd, src, a3, a4] = process.argv.slice(2);
const bytes = fs.readFileSync(src), text = bytes.toString('utf8');
const job = { id: path.basename(src).replace(/\.[^.]+$/, ''), relative: path.basename(src),
  sourceSha256: createHash('sha256').update(bytes).digest('hex'), lineCount: text.split(/\r\n|\r|\n/).length };
const ctx = makeContext(job, bytes, []);
if (cmd === 'prepare') {
  const out = a3; fs.mkdirSync(path.join(out, 'chunks'), { recursive: true });
  fs.writeFileSync(path.join(out, 'job.json'), JSON.stringify(job, null, 2));
  for (const c of ctx.chunks) fs.writeFileSync(path.join(out, c.file),
    ctx.lines.slice(c.start - 1, c.end).map((l, i) => `${c.start + i}: ${l}`).join('\n'));
  fs.writeFileSync(path.join(out, 'anchors.txt'), ctx.anchors.map(a =>
    `${a.id}\tline ${a.line}\t${a.kind}${a.protected ? '\tPROTECTED' : ''}\t${a.text}`).join('\n'));
  // Show what the automatic "publication material to the end" rule will move, with no plan edits.
  let fm = null;
  try { fm = materialize(ctx, { sourceSha256: job.sourceSha256, status: 'ready', bookPurpose: 'x', architecture: 'x', reviewSummary: 'x',
    coverage: ctx.chunks.map(c => ({ chunk: c.id, summary: 'x' })), headingEdits: [], insertions: [], moves: [], issues: [] }).frontMatter; } catch {}
  fs.writeFileSync(path.join(out, 'frontmatter.txt'), fm ? `Automatic relocation to Back Matter: source lines ${fm.startLine}-${fm.endLine} (first "Introduction" heading at line ${fm.introductionLine}).\nAny insertion with beforeLine inside this range is moved too.` : 'No Introduction heading found: nothing is relocated automatically.');
  console.log(JSON.stringify({ sha256: job.sourceSha256, lines: job.lineCount, headerEnd: ctx.structure.headerEnd,
    chunks: ctx.chunks.map(c => c.id), anchors: ctx.anchors.length, frontMatter: fm }, null, 1));
} else if (cmd === 'build') {
  const plan = JSON.parse(fs.readFileSync(a3, 'utf8')), out = a4;
  const r = materialize(ctx, plan);
  const name = job.relative.replace(/\.[^.]+$/, '');
  fs.writeFileSync(path.join(out, `${name}.web.md`), r.text);
  const tree = r.nav.map(n => '  '.repeat(n.level - 1) + `H${n.level} ${n.title}${n.inserted ? '  [inserted]' : ''}`).join('\n');
  fs.writeFileSync(path.join(out, 'tree.txt'), tree);
  fs.writeFileSync(path.join(out, 'audit.json'), JSON.stringify({ audit: r.audit, placement: r.placement, frontMatter: r.frontMatter, warnings: r.warnings }, null, 1));
  console.log(`entries ${r.entryCount} | heading edits ${r.audit.length} | inserted lines ${r.addedLines} | warnings ${r.warnings.length}`);
  for (const w of r.warnings) console.log('WARNING:', w);
  console.log(tree.split('\n').filter(l => /^(H1|  H2)/.test(l)).join('\n'));
} else { console.error('usage: prepare <md> <outdir> | build <md> <plan.json> <outdir>'); process.exit(1); }
