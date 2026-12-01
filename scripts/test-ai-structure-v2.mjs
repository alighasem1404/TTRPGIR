import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { makeContext, materialize } from './ai-structure-v2.mjs';

const project = fileURLToPath(new URL('../', import.meta.url));
const source = [ '```metadata', 'title: Example', '```', '', '# Places', '## B', 'Body B.', '', '## A', 'Body A.', '', '**A description**', '', '{{monster', '## A creature', 'Stat data stays.', '}}', '', '## C [Link](https://example.com)', '| Key | Value |', '| --- | --- |', '| x | y |', '' ].join('\n');
const make = (text = source) => {
  const bytes = Buffer.from(text);
  return makeContext({ id: 'Example', relative: 'Example.md', sourceSha256: createHash('sha256').update(bytes).digest('hex'), lineCount: text.split(/\r\n|\n|\r/).length }, bytes);
};
const planFor = ctx => ({ sourceSha256: ctx.job.sourceSha256, status: 'ready', bookPurpose: 'Test fixture', architecture: 'Places and sections', coverage: ctx.chunks.map(c => ({ chunk: c.id, summary: 'Test only' })), headingEdits: [], insertions: [], moves: [], issues: [], reviewSummary: 'Test only, not genuine editorial work.' });
const id = (ctx, line) => ctx.anchors.find(a => a.line === line).id;
const edit = (ctx, line, level, title = '') => ({ anchors: [id(ctx, line)], level, title, reason: 'Fixture change' });

test('structural edits, new titles, label promotion and intact section movement preserve body and protected blocks', () => {
  const ctx = make(), p = planFor(ctx);
  p.headingEdits = [edit(ctx, 6, 2, 'Location B'), edit(ctx, 12, 3)];
  p.insertions = [{ beforeLine: 14, level: 3, title: 'Creature encounter', reason: 'Existing stat block' }];
  p.moves = [{ startLine: 9, endLine: 18, beforeLine: 6, reason: 'Place A first' }];
  const result = materialize(ctx, p);
  assert.equal(result.text, [ '```metadata', 'title: Example', '```', '', '# Places', '## A', 'Body A.', '', '### A description', '', '### Creature encounter', '{{monster', '## A creature', 'Stat data stays.', '}}', '', '## Location B', 'Body B.', '', '## C [Link](https://example.com)', '| Key | Value |', '| --- | --- |', '| x | y |', '' ].join('\n'));
  assert.equal(result.entryCount, 3);
  assert.equal(result.originalLines, ctx.lines.length);
  assert.equal(result.addedLines, 1);
  assert.equal(result.nav.some(h => h.title === 'A creature'), false);
  assert.equal(result.placement.reduce((n, x) => n + x.sourceEnd - x.sourceStart + 1, 0), ctx.lines.length);
});

test('rejects incomplete coverage, duplicate/unrecognized anchors, protected edits, split blocks, altered URLs and incomplete plans', () => {
  const ctx = make();
  const cases = [
    p => { p.coverage = []; },
    p => { p.status = 'incomplete'; },
    p => { p.headingEdits = [edit(ctx, 15, 3)]; },
    p => { p.headingEdits = [edit(ctx, 6, 3), edit(ctx, 6, 2)]; },
    p => { p.headingEdits = [{ anchors: ['L6-incorrect'], level: 3, title: '', reason: 'Test' }]; },
    p => { p.headingEdits = [edit(ctx, 19, 2, 'Changed [Link](https://different.example)')]; },
    p => { p.insertions = [{ beforeLine: 15, level: 3, title: 'Not allowed', reason: 'Test' }]; },
    p => { p.insertions = [{ beforeLine: 21, level: 3, title: 'Not allowed', reason: 'Test' }]; },
    p => { p.moves = [{ startLine: 9, endLine: 15, beforeLine: 6, reason: 'Split stat block' }]; },
    p => { p.moves = [{ startLine: 9, endLine: 18, beforeLine: 9, reason: 'Move into itself' }]; },
  ];
  for (const change of cases) { const p = planFor(ctx); change(p); assert.throws(() => materialize(ctx, p)); }
});

test('Cat Court front matter relocates by exact source range; protected heading count matches Bookmaker outline', () => {
  const dir = path.join(project, 'ai-preprocess', 'jobs', 'Cat-Court-Sample-c587e4f4ad7c');
  const jobFile = path.join(dir, 'job.json');
  if (!fs.existsSync(jobFile)) return;
  const job = JSON.parse(fs.readFileSync(jobFile)), bytes = fs.readFileSync(path.join(dir, 'source.md'));
  const outline = JSON.parse(fs.readFileSync(path.join(dir, 'outline.json'))), ctx = makeContext(job, bytes, outline);
  assert.equal(ctx.anchors.filter(a => a.kind === 'heading' && a.protected).length, outline.filter(a => a.protected).length);
  const result = materialize(ctx, planFor(ctx));
  assert.deepEqual(result.frontMatter, { startLine: 206, endLine: 404, introductionLine: 406 });
  assert.equal(result.text, [...ctx.lines.slice(0, 205), ...ctx.lines.slice(404, -1), ...ctx.lines.slice(205, 404), ctx.lines.at(-1)].join(ctx.eol));
  assert.ok(fs.readFileSync(path.join(dir, 'source.md')).equals(bytes));
});

test('publication material and usage notes move after the main book, not metadata or introductory page layout', () => {
  const text = ['```metadata','title: Test','```','','```css','p { color: black; }','```','','\\page','{{frontCover}}','![Cover](cover.png)','## Licensing','License text.','## Credit','Credits.','## Contents','Printed contents.','## How to Use This Book','Read these instructions.','','\\page','','{{pageNumber,auto}}','','## Introduction','Welcome.','','# Main Book','## Place','Body.',''].join('\n');
  const ctx = make(text), result = materialize(ctx, planFor(ctx));
  assert.deepEqual(result.frontMatter, { startLine: 8, endLine: 20, introductionLine: 25 });
  assert.equal(result.text, [...ctx.lines.slice(0,7), ...ctx.lines.slice(20,-1), '# Back Matter', ...ctx.lines.slice(7,20), ''].join('\n'));
  assert.equal(result.nav.find(h=>h.level===2).title, 'Introduction');
  assert.equal(result.nav.findLast(h=>h.level===1).title, 'Back Matter');
  assert.ok(result.text.endsWith('Read these instructions.\n\n'));
  assert.equal(result.placement.reduce((n,x)=>n+x.sourceEnd-x.sourceStart+1,0),ctx.lines.length);
});

test('CT 6 actual source moves every pre-introduction line but retains metadata and introduction layout', () => {
  const dir = path.join(project, 'ai-preprocess', 'jobs', 'CT-6-d449f7749993');
  if (!fs.existsSync(path.join(dir, 'job.json'))) return;
  const job = JSON.parse(fs.readFileSync(path.join(dir, 'job.json'))), bytes = fs.readFileSync(path.join(dir, 'source.md'));
  const ctx = makeContext(job, bytes, JSON.parse(fs.readFileSync(path.join(dir, 'outline.json'))));
  const result = materialize(ctx, planFor(ctx));
  assert.equal(result.frontMatter.introductionLine, 547);
  assert.equal(result.frontMatter.endLine, 542);
  assert.equal(ctx.lines[result.frontMatter.endLine], '\\page');
  assert.equal(result.placement.reduce((n,x)=>n+x.sourceEnd-x.sourceStart+1,0),ctx.lines.length);
  const output = result.text.split(/\r?\n/);
  assert.ok(output.indexOf('# How to Use This Book') > output.indexOf('# Introduction'));
  assert.ok(output.indexOf('# Contents') > output.indexOf('# Complete Town 6'));
  assert.ok(fs.readFileSync(path.join(dir, 'source.md')).equals(bytes));
});

test('launcher resumes saved stages and checkpointed source groups, and retries only rejected plans', t => {
  const tmp = fs.realpathSync(os.tmpdir()), root = fs.mkdtempSync(path.join(tmp, 'ttrpgir-v2-test-'));
  t.after(() => { if (path.dirname(fs.realpathSync(root)) === tmp && path.basename(root).startsWith('ttrpgir-v2-test-')) fs.rmSync(root, { recursive: true, force: true }); });
  const base = path.join(root, 'ai-preprocess'), scripts = path.join(root, 'scripts'), bin = path.join(root, 'mock-bin');
  const bigSource = source + 'Additional fixture body line.\n'.repeat(1700);
  const ctx = make(bigSource), original = path.join(base, 'jobs', ctx.job.id);
  for (const dir of [original, scripts, bin]) fs.mkdirSync(dir, { recursive: true });
  for (const file of ['scripts/ai-structure-v2.mjs','scripts/run-ai-structure.ps1','ai-preprocess/STRUCTURE-REVIEW-V2.md','ai-preprocess/STRUCTURE-PLAN-SCHEMA.json','MD_TO_WEB_POLICY.md','BOOK_FORMAT.md']) fs.copyFileSync(path.join(project, file), path.join(root, file));
  fs.writeFileSync(path.join(base, 'manifest.json'), JSON.stringify([ctx.job]));
  fs.writeFileSync(path.join(original, 'source.md'), ctx.bytes);
  fs.writeFileSync(path.join(original, 'outline.json'), '[]');
  const common = `
$job = Get-Content -LiteralPath 'job.json' -Raw | ConvertFrom-Json
$chunks = @(Get-Content -LiteralPath 'chunks.json' -Raw | ConvertFrom-Json)
$plan = @{sourceSha256=$job.sourceSha256;status='ready';bookPurpose='Mock';architecture='Mock';coverage=@($chunks | ForEach-Object { @{chunk=$_.id;summary='Mock chunk'} });headingEdits=@();insertions=@();moves=@();issues=@();reviewSummary='Mock test only'}
`;
  const mockClaude = path.join(bin, 'claude.ps1'), mockGPT = path.join(bin, 'codex.ps1');
  fs.writeFileSync(mockClaude, `
if ($args[0] -eq 'auth') { Write-Output '{"authMethod":"claude.ai"}'; exit 0 }
if ($env:TTRPGIR_TEST_MODELS -eq '1' -and ($args -join ' ') -notmatch '(?:^| )--model sonnet(?: |$)') { throw 'Claude model flag missing' }
if ((Test-Path 'gpt-independent-plan.json') -or (Test-Path 'claude-plan.json')) { throw 'Independent Claude was not isolated' }
Add-Content -LiteralPath $env:TTRPGIR_V2_LOG -Value 'claude'
${common}
@{is_error=$false;structured_output=$plan}|ConvertTo-Json -Depth 20 -Compress
exit 0
`);
  fs.writeFileSync(mockGPT, `
if ($args[0] -eq 'login') { Write-Output 'Logged in using ChatGPT'; exit 0 }
if ($env:TTRPGIR_TEST_MODELS -eq '1' -and ($args -join ' ') -notmatch '(?:^| )--model gpt-6-luna(?: |$)') { throw 'GPT model flag missing' }
$input | Out-Null
$final = Test-Path 'claude-plan.json'
$group = !(Test-Path 'source.md')
$synthesis = Test-Path 'coverage-evidence'
if ($final -and !$group -and (!(Test-Path 'gpt-independent-plan.json') -or !(Test-Path 'claude-draft.md'))) { throw 'Final pass missing independent drafts' }
if (!$final -and (Test-Path 'gpt-independent-plan.json')) { throw 'Independent GPT was not isolated' }
$stage = if ($group) { 'coverage-' + (@(Get-Content 'chunks.json' -Raw | ConvertFrom-Json)[0].start) } elseif ($final) { 'final' } elseif ($synthesis) { 'independent-synthesis' } else { 'independent' }
Add-Content -LiteralPath $env:TTRPGIR_V2_LOG -Value $stage
if ($synthesis -and @(Get-ChildItem 'coverage-evidence' -File).Count -ne 2) { throw 'Synthesis missing verified coverage evidence' }
$target=$null
for ($i=0;$i -lt $args.Count-1;$i++) { if ($args[$i] -eq '--output-last-message') { $target=$args[$i+1];break } }
if (!$target) { throw 'No output argument' }
if (!$final -and $env:TTRPGIR_V2_INTERRUPT -eq '1') { Set-Content -LiteralPath $target -Value '' -NoNewline; Write-Error 'Mock provider connection failed' -ErrorAction Continue; exit 9 }
if ($group -and $stage -eq 'coverage-1601' -and $env:TTRPGIR_V2_COVERAGE_INTERRUPT -eq '1') { Write-Error 'Mock coverage provider connection failed' -ErrorAction Continue; exit 9 }
${common}
if (!$group -and !$final -and !$synthesis -and $env:TTRPGIR_SINGLE -ne '1') { $plan.status='incomplete' }
if ($final -and !(Test-Path 'validation-feedback.txt')) { $plan.coverage=@() }
$plan|ConvertTo-Json -Depth 20 -Compress|Set-Content -LiteralPath $target -Encoding utf8
exit 0
`);
  const log = path.join(root, 'mock.log'), env = { ...process.env, OPENAI_API_KEY:'', ANTHROPIC_API_KEY:'', TTRPGIR_V2_LOG:log, TTRPGIR_V2_INTERRUPT:'1', TTRPGIR_V2_COVERAGE_INTERRUPT:'1', TTRPGIR_TEST_MODELS:'1' };
  const pathKey = Object.keys(env).find(k => k.toLowerCase() === 'path') || 'PATH';
  env[pathKey] = bin + path.delimiter + (env[pathKey] || '');
  const probe = spawnSync('pwsh', ['-NoProfile','-Command','(Get-Command claude).Source; (Get-Command codex).Source'], { cwd:root, encoding:'utf8', env });
  if (probe.error?.code === 'ENOENT') { t.skip('PowerShell unavailable'); return; }
  assert.equal(probe.status, 0, probe.stderr);
  assert.deepEqual(probe.stdout.trim().split(/\r?\n/).map(s=>path.resolve(s).toLowerCase()), [mockClaude,mockGPT].map(s=>s.toLowerCase()), 'Only mocked CLIs may execute.');
  let resumeId;
  const launch = () => spawnSync('pwsh', ['-NoProfile','-File',path.join(scripts,'run-ai-structure.ps1'),'-JobId',ctx.job.id,'-ClaudeModel','sonnet','-GptModel','gpt-6-luna',...(resumeId ? ['-ResumeWorkflow',resumeId] : [])], { cwd:root, encoding:'utf8', env, timeout:30000 });
  const first = launch();
  assert.equal(first.status, 1, first.stdout+first.stderr);
  assert.match(first.stderr, /provider stopped \(exit 9\)/);
  assert.match(first.stdout, /Mock provider connection failed/);
  assert.deepEqual(fs.readFileSync(log,'utf8').trim().split(/\r?\n/), ['claude','independent']);
  // Live policy and engine changes cannot invalidate the completed stages
  // of an explicitly resumed run; its original bytes still match the ID.
  const runs = path.join(base, 'v2', 'jobs', ctx.job.id, 'runs');
  [resumeId] = fs.readdirSync(runs);
  fs.appendFileSync(path.join(root, 'BOOK_FORMAT.md'), '\nNew live format policy.\n');
  fs.appendFileSync(path.join(scripts, 'ai-structure-v2.mjs'), '\n// New live engine revision.\n');
  env.TTRPGIR_V2_INTERRUPT = '0';
  const partial = launch();
  assert.equal(partial.status, 1, partial.stdout+partial.stderr);
  assert.match(partial.stdout, /reviewing 2 smaller source groups/);
  assert.match(partial.stdout, /Previous attempt contains no complete JSON plan/);
  assert.match(partial.stderr, /coverage lines-1601-.*provider stopped \(exit 9\)/);
  assert.deepEqual(fs.readFileSync(log,'utf8').trim().split(/\r?\n/), ['claude','independent','independent','coverage-1','coverage-1601']);
  env.TTRPGIR_V2_COVERAGE_INTERRUPT = '0';
  const resumed = launch();
  assert.equal(resumed.status, 0, resumed.stdout+resumed.stderr);
  assert.match(resumed.stdout, /Valid checkpoint reused/);
  assert.match(resumed.stdout, /Coverage 1\/2 .*checkpoint reused/);
  assert.match(resumed.stdout, /Missing full-source coverage/);
  const finishedCalls = ['claude','independent','independent','coverage-1','coverage-1601','coverage-1601','independent-synthesis','final','final'];
  assert.deepEqual(fs.readFileSync(log,'utf8').trim().split(/\r?\n/), finishedCalls);
  const result = path.join(base,'v2','output','Example.web.md');
  assert.equal(fs.readFileSync(result,'utf8'), bigSource);
  const again = launch();
  assert.equal(again.status, 0, again.stdout+again.stderr);
  assert.deepEqual(fs.readFileSync(log,'utf8').trim().split(/\r?\n/), finishedCalls);
  fs.appendFileSync(result,'User edit.');
  const edited = launch();
  assert.equal(edited.status, 1, edited.stdout+edited.stderr);
  assert.match(edited.stderr, /Named output exists and differs/);
  assert.equal(fs.readFileSync(result,'utf8'), bigSource + 'User edit.');
  assert.equal(fs.readdirSync(runs).length, 1);
  assert.ok(!fs.readFileSync(path.join(runs,resumeId,'inputs','BOOK_FORMAT.md'),'utf8').includes('New live format policy.'));
  env.TTRPGIR_SINGLE='1';
  for (const mode of ['gpt','claude']) {
    const workspace=path.join(root,'single-'+mode,'ai-preprocess');
    fs.mkdirSync(path.join(workspace,'jobs',ctx.job.id),{recursive:true});
    for(const file of ['manifest.json','STRUCTURE-REVIEW-V2.md','STRUCTURE-PLAN-SCHEMA.json'])fs.copyFileSync(path.join(base,file),path.join(workspace,file));
    for(const file of ['source.md','outline.json'])fs.copyFileSync(path.join(original,file),path.join(workspace,'jobs',ctx.job.id,file));
    for(const file of ['MD_TO_WEB_POLICY.md','BOOK_FORMAT.md'])fs.copyFileSync(path.join(root,file),path.join(workspace,'..',file));
    const single=spawnSync('pwsh',['-NoProfile','-File',path.join(scripts,'run-ai-structure.ps1'),'-JobId',ctx.job.id,'-WorkspaceRoot',workspace,'-Mode',mode,'-ClaudeModel','sonnet','-GptModel','gpt-6-luna'],{cwd:root,encoding:'utf8',env,timeout:30000});
    assert.equal(single.status,0,single.stdout+single.stderr);
    assert.equal(fs.readFileSync(path.join(workspace,'v2','output','Example.web.md'),'utf8'),bigSource);
  }
  assert.deepEqual(fs.readFileSync(log,'utf8').trim().split(/\r?\n/),[...finishedCalls,'independent','claude']);
});
