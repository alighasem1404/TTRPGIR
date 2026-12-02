import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareBook } from "./prepare-bookmaker.mjs";

export async function instructionFixture() {
  const folder = await mkdtemp(join(tmpdir(), "bookmaker-instructions-"));
  const lines = [
    "```metadata", "title: Instruction Trial", "```", "", "# Adventures", "", "## Start",
    "", "### Echo", "First branch.", "", "### Echo ###", "Second branch.", "",
    "Ruins", "", "![Map](https://example.invalid/map.png)", "",
    "{{monster", "### Protected", "Rules stay intact.", "}}", "", "## End", "The end.",
    "", "```example", "### Fenced", "```", "", "## فارسی", "متن."
  ];
  const bytes = Buffer.from("\uFEFF" + lines.join("\r\n"));
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/vOQAAAAASUVORK5CYII=", "base64");
  const hash = (data) => createHash("sha256").update(data).digest("hex");
  const sourceSha256 = hash(bytes);
  const sourcePath = join(folder, "book.md");
  const image = "candidates/p0001-001.png";
  const review = JSON.stringify({ version: 1, sourceSha256, pages: [{ page: 1,
    references: [{ line: 17, url: "https://example.invalid/map.png" }],
    candidates: [{ path: image, sha256: hash(png) }] }] });
  await mkdir(join(folder, "candidates"));
  await Promise.all([
    writeFile(sourcePath, bytes), writeFile(join(folder, image), png),
    writeFile(join(folder, "image-review.json"), review),
    writeFile(join(folder, "image-approvals.json"), JSON.stringify({ version: 1, reviewSha256: hash(review),
      selections: [{ line: 17, path: image }] }))
  ]);
  const instruction = (revision, operations) => ({
    format: "ttrpg-bookmaker-instructions", schemaVersion: 1, sourceSha256, revision, operations, status: "ready", issues: []
  });
  const operation = (line, action, level) => ({
    action, target: { line, raw: lines[line - 1], before: lines[line - 2] ?? "", after: lines[line] ?? "" },
    ...(level && { level }), reason: "Use this level for the fixture’s navigation."
  });
  return {
    prepare: () => prepareBook(sourcePath, folder),
    cleanup: () => rm(folder, { recursive: true, force: true }),
    first: instruction(1, [operation(12, "set_heading_level", 2), operation(15, "promote_to_heading", 2)]),
    second: instruction(2, [operation(9, "set_heading_level", 4), operation(24, "demote_to_text")]),
    conflict: instruction(3, [operation(9, "set_heading_level", 2), operation(20, "set_heading_level", 2)]),
    png, folder
  };
}
