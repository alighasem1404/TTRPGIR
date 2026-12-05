import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { instructionFixture } from "./book-instruction-fixture.mjs";
import { loadMaker, prepareBook } from "./prepare-bookmaker.mjs";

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
  assert.match(analyze({ ...fixture.first, operations: [{ ...fixture.first.operations[0], extra: "unexpected" }] }).conflicts[0],
    /Invalid fields for set_heading_level/);
  assert.match(analyze({ ...fixture.first, operations: [{ ...fixture.first.operations[0], action: "rename_heading" }] }).conflicts[0],
    /Unsupported action/);
  assert.equal(analyze({ ...fixture.first, operations: [{ ...fixture.first.operations[0], level: 7 }] }).conflicts.length, 1);
  assert.equal(analyze({ ...fixture.first, operations: [{ ...fixture.first.operations[0], target: { ...fixture.first.operations[0].target, after: "Wrong" } }] }).conflicts.length, 1);
  assert.throws(() => analyze({ ...fixture.first, sourceSha256: "00".repeat(32) }), /different Markdown/);
  assert.throws(() => analyze({ ...fixture.first, schemaVersion: 3 }), /schema/);
  assert.throws(() => analyze({ ...fixture.first, status: "incomplete" }), /incomplete/);
  await assert.rejects(engine.bookInstructions.exportReviewed(prepared, fixture.first, second.candidate), /changed/);
  await assert.rejects(engine.bookInstructions.verifyPrepared({ ...prepared, manifest: { ...prepared.manifest, bookSha256: "00".repeat(32) } }), /do not match/);
  await assert.rejects(engine.bookInstructions.verifyPrepared({ ...prepared, images: new Map([...prepared.images].map(([path]) => [path, new Blob(["changed"])])) }), /differs/);
  const unsafe = await engine.bookArchive.pack(prepared.bookPackage,
    new Map([...prepared.images].map(([path]) => [path, new Blob(["invalid"])])));
  await assert.rejects(open(unsafe), /Invalid PNG/);
});

test("V2 moves the verified publication prefix with its art and keeps the Introduction's own artwork", async (t) => {
  const fixture = await instructionFixture();
  t.after(fixture.cleanup);
  const lines = ["```metadata", "title: Publication trial", "```", "", "```css", ":root { --ink: #000; }", "```", "",
    "{{frontCover}}", "![Cover](https://example.invalid/cover.png)", "", "## Licensing", "License.", "",
    "## Printed Contents", "Printed index.", "", "## How to Use This Book", "Usage notes.", "", "\\page", "",
    "{{insideCover}}", "![Intro art](https://example.invalid/intro.png)", "", "# Introduction", "Welcome to the book.", "", "## Main", "Play."];
  const path = join(fixture.folder, "publication.md");
  const source = lines.join("\n");
  const sourceSha256 = createHash("sha256").update(source).digest("hex");
  await unlink(join(fixture.folder, "image-approvals.json"));
  await writeFile(path, source);
  await writeFile(join(fixture.folder, "image-review.json"), JSON.stringify({ version: 1, sourceSha256, pages: [] }));
  const { blob } = await prepareBook(path, fixture.folder);
  const engine = await loadMaker();
  const prepared = await engine.bookArchive.open(blob, engine.validateBookPackage, new AbortController().signal, { prepared: true });
  assert.equal(prepared.manifest.frontMatter.target.line, 26);
  const anchors = await engine.bookInstructions.verifyPrepared(prepared);
  const move = { action: "move_front_matter", target: prepared.manifest.frontMatter.target, reason: "Start with the real introduction." };
  const instructions = { ...fixture.first, sourceSha256, schemaVersion: 2, operations: [move] };
  const analyze = (input) => engine.bookInstructions.analyze(prepared.bookPackage, prepared.manifest, anchors, input);
  const result = analyze(instructions);
  assert.equal(result.moves.length, 1);
  assert.equal(result.candidate.entries[0].title, "Introduction");
  const blocks = result.candidate.entries.flatMap(({ blocks }) => blocks);
  const byText = (text) => blocks.findIndex((block) => block.text === text);
  const byAsset = (id) => blocks.findIndex((block) => block.assetId === id);
  assert.ok(byAsset("intro-art") < byText("Introduction"));
  assert.ok(byText("Main") < byText("Back Matter"));
  assert.ok(byText("Back Matter") < byAsset("cover"));
  assert.ok(byAsset("cover") < byText("Usage notes."));
  assert.equal(blocks[byText("Introduction")].level, 2);
  assert.equal(engine.separateBookParts(result.candidate.entries, 2).changed, false);
  assert.deepEqual(result.candidate.assets, prepared.bookPackage.assets);
  assert.equal(analyze({ ...instructions, schemaVersion: 1 }).conflicts.length, 1);
  assert.equal(analyze({ ...instructions, operations: [move, move] }).conflicts.length, 1);
  assert.ok((await engine.bookInstructions.exportReviewed(prepared, instructions, result.candidate)).size);
});

test("V2 moves an administrative entry when there is no Introduction and preserves the substantive opening", async (t) => {
  const fixture = await instructionFixture();
  t.after(fixture.cleanup);
  const lines = ["## First adventure", "Opening scene.", "", "## Credits", "Publisher and contributors.", "", "## Finale", "End the adventure."];
  const source = lines.join("\n");
  const path = join(fixture.folder, "adventure.md");
  const sourceSha256 = createHash("sha256").update(source).digest("hex");
  await unlink(join(fixture.folder, "image-approvals.json"));
  await writeFile(path, source);
  await writeFile(join(fixture.folder, "image-review.json"), JSON.stringify({ version: 1, sourceSha256, pages: [] }));
  const { blob } = await prepareBook(path, fixture.folder);
  const engine = await loadMaker();
  const prepared = await engine.bookArchive.open(blob, engine.validateBookPackage, new AbortController().signal, { prepared: true });
  const anchors = await engine.bookInstructions.verifyPrepared(prepared);
  assert.equal(prepared.manifest.frontMatter, null);
  const move = { action: "move_section_to_back_matter", target: { line: 4, raw: lines[3], before: lines[2], after: lines[4] },
    reason: "The credits are publication material." };
  const instructions = { ...fixture.first, sourceSha256, schemaVersion: 2, operations: [move] };
  const analyze = (manifest) => engine.bookInstructions.analyze(prepared.bookPackage, manifest, anchors, instructions);
  const result = analyze(prepared.manifest);
  assert.deepEqual(Array.from(result.candidate.entries, ({ title }) => title), ["First adventure", "Finale", "Credits"]);
  assert.equal(result.candidate.entries.at(-1).blocks.at(-1).text, "Publisher and contributors.");
  const { frontMatter, ...rest } = prepared.manifest;
  const legacy = { ...rest, version: 1 };
  assert.equal((await engine.bookInstructions.verifyPrepared({ ...prepared, manifest: legacy })).size, anchors.size);
  assert.match(analyze(legacy).conflicts[0], /Prepare this ZIP again/);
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
