"""Extract raster artwork from the matching PDF for explicit mapping review."""

import hashlib
import html
import json
from pathlib import Path
import re
import sys

import pymupdf


PAGE_BREAK = re.compile(r"^\s*\\page(?:\s*\{[^\n]*\})?[ \t]*$", re.IGNORECASE)
IMAGE = re.compile(r'^\s*!\[([^\]]*)\]\(\s*(<[^>]+>|(?:[^()]|\([^()]*\))+?)(?:\s+(?:"[^"]*"|\'[^\']*\'))?\s*\)')
FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")


def markdown_pages(source):
    pages = [[]]
    fence = ""
    for number, line in enumerate(source.splitlines(), 1):
        marker = FENCE.match(line)
        if fence:
            if marker and marker[1][0] == fence[0] and len(marker[1]) >= len(fence) and not marker[2].strip():
                fence = ""
            continue
        if marker:
            fence = marker[1]
        elif PAGE_BREAK.fullmatch(line):
            pages.append([])
        elif match := IMAGE.match(line):
            pages[-1].append({"line": number, "alt": match[1], "url": match[2].strip().removeprefix("<").removesuffix(">"),
                              "suggested": None, "approved": None})
    return pages


def image_png(pdf, xref):
    image = pymupdf.Pixmap(pdf, xref)
    mask_type, mask = pdf.xref_get_key(xref, "SMask")
    if mask_type == "xref":
        image = pymupdf.Pixmap(image, pymupdf.Pixmap(pdf, int(mask.split()[0])))
    return as_png(image)


def as_png(image):
    if image.colorspace is None:
        raise ValueError("Image is a stencil mask")
    if image.colorspace.n != 3:
        image = pymupdf.Pixmap(pymupdf.csRGB, image)
    return image.tobytes("png")


def page_review(number, source, pdf, directory):
    page = pdf[number - 1]
    info = sorted(page.get_image_info(xrefs=True), key=lambda item: (*item["bbox"], item["xref"]))
    candidates = []
    unsupported = []
    seen = set()
    inline = None
    for item in info:
        xref = item["xref"]
        if xref and xref in seen:
            continue
        try:
            if xref:
                seen.add(xref)
                data = image_png(pdf, xref)
            else:
                if inline is None:
                    inline = {tuple(block["bbox"]): block for block in
                              page.get_text("dict", flags=pymupdf.TEXT_PRESERVE_IMAGES)["blocks"] if block["type"] == 1}
                block = inline.pop(tuple(item["bbox"]), None)
                if block is None:
                    raise ValueError("No inline image data found at this position")
                image = pymupdf.Pixmap(block["image"])
                if block.get("mask") and not image.alpha:
                    image = pymupdf.Pixmap(image, pymupdf.Pixmap(block["mask"]))
                data = as_png(image)
        except (RuntimeError, ValueError) as error:
            unsupported.append(f"PDF image {xref or 'inline'}. {error}")
            continue
        path = f"candidates/p{number:04}-{len(candidates) + 1:03}.png"
        (directory / path).write_bytes(data)
        candidates.append({"path": path, "sha256": hashlib.sha256(data).hexdigest(), "bounds": list(item["bbox"])})
    if len(source) == 1 and len(candidates) == 1 and not unsupported:
        source[0]["suggested"] = candidates[0]["path"]
    return {"page": number, "references": source, "candidates": candidates, "unsupported": unsupported}


def review_sheet(pages, review_hash):
    parts = ['<!doctype html><meta charset="utf-8"><title>Bookmaker PDF image review</title>',
             '<style>body{font:1rem system-ui;margin:2rem}figure{display:inline-block;vertical-align:top;margin:1rem}'
             'img{width:200px;height:150px;object-fit:contain;background:#eee}code{overflow-wrap:anywhere}</style>',
             '<h1>PDF image review</h1><p>Compare the source references with the PDF artwork. '
             'Choose the correct candidate for each match, then save image-approvals.json in this review folder.</p>'
             '<button id="save">Download image approvals</button>']
    for page in pages:
        if not any(page[name] for name in ("references", "candidates", "unsupported")):
            continue
        parts.append(f'<section><h2>Page {page["page"]}</h2><ul>')
        for item in page["references"]:
            label = html.escape(item["alt"] or "(no alt text)")
            url = html.escape(item["url"])
            hint = f' (single candidate {html.escape(item["suggested"])})' if item["suggested"] else ""
            options = "".join(f'<option value="{candidate["path"]}">{candidate["path"]}</option>' for candidate in page["candidates"])
            parts.append(f'<li><label>Line {item["line"]} · {label} · <code>{url}</code>{hint} '
                         f'<select data-line="{item["line"]}"><option value="">Keep original reference</option>{options}</select></label></li>')
        for warning in page["unsupported"]:
            parts.append(f"<li>{html.escape(warning)}</li>")
        parts.append("</ul>")
        for candidate in page["candidates"]:
            path = candidate["path"]
            parts.append(f'<figure><img src="{path}" alt="PDF candidate {path}" loading="lazy"><figcaption>{path}</figcaption></figure>')
        parts.append("</section>")
    parts.append(f'<script>const reviewSha256 = "{review_hash}";</script>')
    parts.append("""<script>
document.getElementById("save").addEventListener("click", () => {
  const selections = [...document.querySelectorAll("select[data-line]")]
    .filter((select) => select.value).map((select) => ({line: Number(select.dataset.line), path: select.value}));
  const blob = new Blob([JSON.stringify({version: 1, reviewSha256, selections}, null, 2)], {type: "application/json"});
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "image-approvals.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
</script>""")
    return "\n".join(parts)


def main(source_path, pdf_path, output):
    source = Path(source_path).read_bytes()
    pages = markdown_pages(source.decode("utf-8-sig"))
    directory = Path(output)
    pdf_hash = hashlib.sha256()
    with open(pdf_path, "rb") as pdf_file:
        for chunk in iter(lambda: pdf_file.read(1024 * 1024), b""):
            pdf_hash.update(chunk)
    with pymupdf.open(pdf_path) as pdf:
        if len(pdf) != len(pages):
            raise ValueError(f"Markdown has {len(pages)} pages, but the PDF has {len(pdf)}. Use the matching PDF revision.")
        directory.mkdir(parents=True)
        (directory / "candidates").mkdir()
        review = [page_review(number, refs, pdf, directory) for number, refs in enumerate(pages, 1)]
    report = {"version": 1, "sourceSha256": hashlib.sha256(source).hexdigest(), "pdfSha256": pdf_hash.hexdigest(), "pages": review}
    payload = (json.dumps(report, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    (directory / "image-review.json").write_bytes(payload)
    (directory / "review.html").write_text(review_sheet(review, hashlib.sha256(payload).hexdigest()), encoding="utf-8")
    print(f"Extracted {sum(len(page['candidates']) for page in review)} raster candidates. Open {directory / 'review.html'} to review.")


if __name__ == "__main__":
    try:
        main(*sys.argv[1:])
    except (OSError, TypeError, ValueError, RuntimeError) as error:
        sys.exit(str(error))
