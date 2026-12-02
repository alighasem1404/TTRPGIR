import assert from "node:assert/strict";
import { writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { instructionFixture } from "./book-instruction-fixture.mjs";
import { loadMaker } from "./prepare-bookmaker.mjs";

test("preparation and revisions are reproducible and preserve the original data", async (t) => {
  const fixture = await instructionFixture();
  t.after(fixture.cleanup);
  const { blob, report } = await fixture.prepare();
  assert.equal(report.bundled.length, 1);
  assert.equal(report.unresolved.length, 0);
  const secondZip = await fixture.prepare();
  assert.deepEqual(await blob.arrayBuffer(), await secondZip.blob.arrayBuffer());
  const engine = await loadMaker();
  const open = (blob, prepared = false) => engine.bookArchive.open(blob, engine.validateBookPackage, new AbortController().signal, { prepared });
  const prepared = await open(blob, true);
  const anchors = await engine.bookInstructions.verifyPrepared(prepared);
  assert.ok(anchors.has(9) && anchors.has(12) && anchors.has(15) && anchors.has(31));
  assert.ok(!anchors.has(20) && !anchors.has(28));
  assert.equal((await open(blob)).bookPackage.book.title, "Instruction Trial");
  const before = JSON.stringify(prepared.bookPackage);
  const analyze = (instruction) => engine.bookInstructions.analyze(prepared.bookPackage, prepared.manifest, anchors, instruction);
  const first = analyze(fixture.first);
  assert.equal(first.candidate.entries.some(({ title }) => title === "Ruins"), true);
  assert.deepEqual(first.candidate.assets, prepared.bookPackage.assets);
  assert.equal(JSON.stringify(first.candidate), JSON.stringify(analyze(fixture.first).candidate));
  const exported = await engine.bookInstructions.exportReviewed(prepared, fixture.first, first.candidate);
  const reopened = await open(exported);
  await assert.rejects(open(exported, true), /preparation command/);
  assert.deepEqual(Buffer.from(await [...reopened.images.values()][0].arrayBuffer()), fixture.png);
  assert.deepEqual(await exported.arrayBuffer(),
    await (await engine.bookInstructions.exportReviewed(prepared, fixture.first, first.candidate)).arrayBuffer());
  const second = analyze(fixture.second);
  assert.equal(second.candidate.entries.some(({ title }) => title === "Ruins"), false);
  assert.equal(second.candidate.entries.some(({ title }) => title === "End"), false);
  assert.equal(JSON.stringify(prepared.bookPackage), before);
  assert.equal(analyze(fixture.conflict).candidate, undefined);
  assert.equal(analyze(fixture.conflict).conflicts.length, 1);
  assert.equal(analyze({ ...fixture.first, operations: [fixture.first.operations[0], fixture.first.operations[0]] }).conflicts.length, 1);
  assert.equal(analyze({ ...fixture.first, operations: [{ ...fixture.first.operations[0], level: 7 }] }).conflicts.length, 1);
  assert.equal(analyze({ ...fixture.first, operations: [{ ...fixture.first.operations[0], target: { ...fixture.first.operations[0].target, after: "Wrong" } }] }).conflicts.length, 1);
  assert.throws(() => analyze({ ...fixture.first, sourceSha256: "00".repeat(32) }), /different Markdown/);
  assert.throws(() => analyze({ ...fixture.first, schemaVersion: 2 }), /schema/);
  assert.throws(() => analyze({ ...fixture.first, status: "incomplete" }), /incomplete/);
  await assert.rejects(engine.bookInstructions.exportReviewed(prepared, fixture.first, second.candidate), /changed/);
  await assert.rejects(engine.bookInstructions.verifyPrepared({ ...prepared, manifest: { ...prepared.manifest, bookSha256: "00".repeat(32) } }), /do not match/);
  await assert.rejects(engine.bookInstructions.verifyPrepared({ ...prepared, images: new Map([...prepared.images].map(([path]) => [path, new Blob(["changed"])])) }), /differs/);
  const unsafe = await engine.bookArchive.pack(prepared.bookPackage,
    new Map([...prepared.images].map(([path]) => [path, new Blob(["invalid"])])));
  await assert.rejects(open(unsafe), /Invalid PNG/);
});

test("unapproved images keep their original references and stale approvals fail", async (t) => {
  const fixture = await instructionFixture();
  t.after(fixture.cleanup);
  const approvals = join(fixture.folder, "image-approvals.json");
  await unlink(approvals);
  const { report } = await fixture.prepare();
  assert.equal(report.bundled.length, 0);
  assert.equal(report.unresolved[0].url, "https://example.invalid/map.png");
  await writeFile(approvals, JSON.stringify({ version: 1, reviewSha256: "00".repeat(32), selections: [] }));
  await assert.rejects(fixture.prepare(), /different PDF image review/);
});
