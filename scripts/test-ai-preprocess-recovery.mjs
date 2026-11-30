import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const script = fileURLToPath(new URL('./ai-preprocess.mjs', import.meta.url));
const source = '# The Scholar\u2019s Quest\r\n# Other heading\r\n{{monster\r\n# Protected\u2019s Title\r\n}}\r\n- ###### 1 Family name\r\n  ###\tIndented Title  \r\n';

function temporaryRoot(t) {
  const tmp = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(tmp, 'ttrpgir-recovery-test-'));
  t.after(() => {
    // Only remove the isolated fixture created by this test.
    if (path.dirname(fs.realpathSync(root)) === tmp && path.basename(root).startsWith('ttrpgir-recovery-test-')) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  return root;
}

function fixture(t) {
  const root = temporaryRoot(t);
  const run = (...args) => spawnSync(process.execPath, [script, ...args, '--root', root], { encoding: 'utf8' });
  fs.mkdirSync(path.join(root, 'input'));
  fs.writeFileSync(path.join(root, 'input', 'Example.md'), source);
  assert.equal(run('prepare').status, 0);
  const [job] = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  const dir = path.join(root, 'jobs', job.id), destination = path.join(dir, 'gpt.json');
  const runner = path.join(dir, 'runner', 'gpt');
  const write = (name, operations, extra = {}) => {
    const file = path.join(runner, name, 'candidate.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ sourceSha256: job.sourceSha256, operations, issues: [], ...extra }));
    return file;
  };
  const recover = (...args) => run('recover', '--agent', 'gpt', '--job', job.id, ...args);
  const validate = (...args) => run('validate', '--agent', 'gpt', '--job', job.id, ...args);
  return { dir, destination, runner, write, recover, validate, run, job };
}

const op = (line, old, newText) => ({ op: 'set', line, old, new: newText, reason: 'Navigation entry', confidence: 'high' });
const corrupted = op(1, '# The Scholar\uFFFD?Ts Quest', '## The Scholar\uFFFD?Ts Quest');

test('recovers a saved encoding-corrupted candidate without altering the raw attempt or source', t => {
  const f = fixture(t);
  const raw = f.write('attempt', [corrupted]);
  const before = fs.readFileSync(raw);
  assert.equal(f.validate('--patch', raw).status, 1);
  assert.equal(f.recover().status, 0);
  assert.equal(f.validate().status, 0);
  const patch = JSON.parse(fs.readFileSync(f.destination, 'utf8'));
  assert.equal(patch.operations[0].old, '# The Scholar\u2019s Quest');
  assert.equal(patch.operations[0].new, '## The Scholar\u2019s Quest');
  assert.deepEqual(fs.readFileSync(raw), before);
  assert.equal(fs.readFileSync(path.join(f.dir, 'source.md'), 'utf8'), source);
  const checkpoint = fs.readFileSync(f.destination);
  f.write('later-attempt', [op(2, '# Other heading', '## Other heading')]);
  assert.equal(f.recover().status, 0);
  assert.deepEqual(fs.readFileSync(f.destination), checkpoint);
});

test('recognizes complete UTF-8-as-Windows-1252 corruption and preserves an invalid checkpoint', t => {
  const f = fixture(t);
  const old = new TextDecoder('windows-1252').decode(Buffer.from('# The Scholar\u2019s Quest'));
  const raw = f.write('attempt', [op(1, old, '#' + old)]);
  fs.writeFileSync(f.destination, 'previous invalid checkpoint');
  assert.equal(f.recover('--patch', raw).status, 0);
  assert.equal(f.validate().status, 0);
  const [backup] = fs.readdirSync(f.runner).filter(name => name.startsWith('recovery-'));
  assert.equal(fs.readFileSync(path.join(f.runner, backup, 'previous-invalid.json'), 'utf8'), 'previous invalid checkpoint');
});

test('recovers whitespace-only anchor mismatches while keeping original source whitespace', t => {
  const f = fixture(t);
  const raw = f.write('whitespace', [
    op(2, ' # Other heading', ' ## Other heading'),
    op(7, '### Indented Title', '## Indented Title'),
  ]);
  assert.equal(f.validate('--patch', raw).status, 1);
  assert.equal(f.recover('--patch', raw).status, 0);
  assert.equal(f.validate().status, 0);
  const patch = JSON.parse(fs.readFileSync(f.destination, 'utf8'));
  assert.equal(patch.operations[0].new, '## Other heading');
  assert.equal(patch.operations[1].old, '  ###\tIndented Title  ');
  assert.equal(patch.operations[1].new, '  ##\tIndented Title  ');
});

test('rejects arbitrary stale anchors, unresolvable corruption, bad checksums, duplicate edits, and malformed JSON', t => {
  const f = fixture(t);
  const cases = [
    [op(2, corrupted.old, corrupted.new)],
    [op(1, corrupted.old, '## The Scholar\uFFFD?Ts Journey')],
    [op(1, '# The Writer\u2019s Quest', '## The Writer\u2019s Quest')],
    [op(1, '## The Scholar\u2019s Quest', '### The Scholar\u2019s Quest')],
    [corrupted, corrupted],
    [op(2, '# Other heading', '# Other heading'), op(2, '# Other heading', '## Other heading')],
    [op(1, corrupted.old, corrupted.new + '\n')],
    [op(1, corrupted.old + '\n', corrupted.new)],
  ];
  for (const [i, operations] of cases.entries()) {
    assert.equal(f.recover('--patch', f.write(`bad-${i}`, operations)).status, 2);
    assert.equal(fs.existsSync(f.destination), false);
  }
  assert.equal(f.recover('--patch', f.write('bad-hash', [corrupted], { sourceSha256: 'wrong' })).status, 2);
  const malformed = f.write('truncated', []);
  fs.writeFileSync(malformed, '{"sourceSha256":');
  assert.equal(f.recover('--patch', malformed).status, 2);
  assert.equal(fs.existsSync(f.destination), false);
});

test('a modified source fails fatally rather than returning the candidate-rejection exit code', t => {
  const f = fixture(t);
  f.write('valid', [corrupted]);
  fs.appendFileSync(path.join(f.dir, 'source.md'), 'changed');
  assert.equal(f.recover().status, 1);
  assert.equal(fs.existsSync(f.destination), false);
});

test('preserves out-of-scope proposals as review issues while salvaging safe changes', t => {
  const f = fixture(t);
  const raw = f.write('mixed', [
    corrupted,
    op(2, '# Other heading', '## Rewritten heading'),
    op(4, '# Protected\uFFFD?Ts Title', '## Protected\uFFFD?Ts Title'),
    op(6, '- ###### 1 Family name', '- ## 1 Family name'),
  ]);
  const before = fs.readFileSync(raw);
  assert.equal(f.validate('--patch', raw).status, 1);
  assert.equal(f.recover('--patch', raw).status, 0);
  assert.equal(f.validate().status, 0);
  const patch = JSON.parse(fs.readFileSync(f.destination, 'utf8'));
  assert.deepEqual(patch.operations.map(o => o.line), [1]);
  assert.deepEqual(patch.issues.map(o => o.line), [2, 4, 6]);
  assert.match(patch.issues[2].description, /- ## 1 Family name/);
  assert.deepEqual(fs.readFileSync(raw), before);
  fs.writeFileSync(path.join(f.dir, 'claude.json'), JSON.stringify({ sourceSha256: f.job.sourceSha256, operations: patch.operations, issues: [] }));
  assert.equal(f.run('merge', '--job', f.job.id).status, 0);
  assert.equal(fs.readFileSync(path.join(f.dir, 'merged.md'), 'utf8'), '#' + source);
  assert.equal(fs.readFileSync(path.join(f.dir, 'source.md'), 'utf8'), source);
  const report = JSON.parse(fs.readFileSync(path.join(f.dir, 'review.json'), 'utf8'));
  assert.deepEqual(report.review.map(o => o.line), [2, 4, 6]);
});

test('skips an unusable newer attempt and finds an older valid saved candidate', t => {
  const f = fixture(t);
  const older = f.write('older', [op(2, '# Other heading', '## Other heading')]);
  const newer = f.write('newer', [op(2, '# Wrong title', '## Wrong title')]);
  fs.utimesSync(older, new Date(1000), new Date(1000));
  fs.utimesSync(newer, new Date(2000), new Date(2000));
  assert.equal(f.recover().status, 0);
  assert.equal(f.validate().status, 0);
});

test('launcher postpones a rejected candidate, continues later books, and resumes only pending work', t => {
  const root = temporaryRoot(t);
  const bin = path.join(root, 'mock-bin'), scripts = path.join(root, 'scripts');
  const base = path.join(root, 'ai-preprocess'), input = path.join(base, 'input');
  for (const folder of [bin, scripts, input]) fs.mkdirSync(folder, { recursive: true });
  fs.copyFileSync(script, path.join(scripts, 'ai-preprocess.mjs'));
  fs.copyFileSync(new URL('./run-ai-batch.ps1', import.meta.url), path.join(scripts, 'run-ai-batch.ps1'));
  fs.copyFileSync(new URL('../ai-preprocess/PATCH-SCHEMA.json', import.meta.url), path.join(base, 'PATCH-SCHEMA.json'));
  for (const relative of ['MD_TO_WEB_POLICY.md', 'BOOK_FORMAT.md', 'ai-preprocess/WORKER.md']) fs.writeFileSync(path.join(root, relative), 'Test fixture');
  for (const relative of ['A rejected.md', 'B valid.md']) fs.writeFileSync(path.join(input, relative), '# Heading\n');
  const prepared = spawnSync(process.execPath, [path.join(scripts, 'ai-preprocess.mjs'), 'prepare'], { cwd: root, encoding: 'utf8' });
  assert.equal(prepared.status, 0, prepared.stderr);
  const [a, b] = JSON.parse(fs.readFileSync(path.join(base, 'manifest.json'), 'utf8'));
  const checkpoint = job => path.join(base, 'jobs', job.id, 'gpt.json');
  const mockPath = path.join(bin, 'codex.ps1');
  fs.writeFileSync(mockPath, `
if ($args[0] -eq 'login') { Write-Output 'Logged in using ChatGPT'; exit 0 }
$input | Out-Null
$job = Get-Content -LiteralPath 'job.json' -Raw | ConvertFrom-Json
Add-Content -LiteralPath $env:TTRPGIR_TEST_LOG -Value $job.relative
if ($env:TTRPGIR_TEST_PROVIDER_ERROR -eq '1') { exit 9 }
$target = $null
for ($i = 0; $i -lt $args.Count - 1; $i++) { if ($args[$i] -eq '--output-last-message') { $target = $args[$i + 1]; break } }
if (!$target) { throw 'Missing test output argument' }
$old = if ($job.relative -eq 'A rejected.md' -and $env:TTRPGIR_TEST_FIX -ne '1') { '# Stale title' } else { '# Heading' }
$patch = @{sourceSha256=$job.sourceSha256;operations=@(@{op='set';line=1;old=$old;new='#'+$old;reason='Test';confidence='high'});issues=@()}
$patch | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $target -Encoding utf8
exit 0
`);
  const log = path.join(root, 'provider-calls.txt');
  const env = { ...process.env, OPENAI_API_KEY: '', TTRPGIR_TEST_LOG: log, TTRPGIR_TEST_FIX: '0', TTRPGIR_TEST_PROVIDER_ERROR: '0' };
  const pathKey = Object.keys(env).find(k => k.toLowerCase() === 'path') || 'PATH';
  env[pathKey] = bin + path.delimiter + (env[pathKey] || '');
  // No real provider calls are permitted in the test. Verify mock resolution
  // before invoking the launcher, and use a separate project/manifest.
  const probe = spawnSync('pwsh', ['-NoProfile', '-Command', '(Get-Command codex -ErrorAction Stop).Source'], { encoding: 'utf8', cwd: root, env });
  if (probe.error?.code === 'ENOENT') { t.skip('PowerShell unavailable'); return; }
  assert.equal(probe.status, 0, probe.stderr);
  assert.equal(path.resolve(probe.stdout.trim()).toLowerCase(), mockPath.toLowerCase(), 'Mock CLI must resolve before any launcher execution');
  const launch = () => spawnSync('pwsh', ['-NoProfile', '-File', path.join(scripts, 'run-ai-batch.ps1'), '-Agent', 'gpt', '-NoJudge'], { encoding: 'utf8', cwd: root, env, timeout: 30000 });
  env.TTRPGIR_TEST_PROVIDER_ERROR = '1';
  const stopped = launch();
  assert.equal(stopped.status, 1, stopped.stdout + stopped.stderr);
  assert.match(stopped.stderr, /gpt stopped \(exit 9\)/);
  assert.equal(fs.readFileSync(log, 'utf8').trim(), 'A rejected.md');
  assert.equal(fs.existsSync(checkpoint(b)), false);
  fs.writeFileSync(log, '');
  env.TTRPGIR_TEST_PROVIDER_ERROR = '0';
  const first = launch();
  assert.equal(first.status, 1, first.stdout + first.stderr);
  assert.match(first.stdout, /review left pending/);
  assert.match(first.stdout, /Other completed work is saved/);
  assert.equal(fs.existsSync(checkpoint(a)), false);
  assert.equal(fs.existsSync(checkpoint(b)), true);
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split(/\r?\n/), [a.relative, b.relative]);
  env.TTRPGIR_TEST_FIX = '1';
  const resumed = launch();
  assert.equal(resumed.status, 0, resumed.stdout + resumed.stderr);
  assert.equal(fs.existsSync(checkpoint(a)), true);
  assert.deepEqual(fs.readFileSync(log, 'utf8').trim().split(/\r?\n/), [a.relative, b.relative, a.relative]);
});
