"""STEP 3 - Build the Bookmaker ZIP with Bookmaker's OWN code, then re-open it in the Reader.

usage: python3 tools/build_bookmaker_zip.py "work/v2/<name>.web.md" work/pdf "out/<name>.zip"
needs: pip install playwright ; a Chrome/Chromium (set CHROME=/path if not auto-found)

What it does:
  1. serves ./bookmaker on 127.0.0.1 and opens bookmaker.html headless
  2. loadDocument(<web.md>) -> the exact book package Bookmaker would build
  3. every image block whose original URL is in work/pdf/mapping.csv gets the PDF image,
     encoded to WebP by bookArchive.encodeWebp (same as Bookmaker's image recovery)
  4. bookArchive.create(...) -> book.json + images/*.webp  (the real export format)
  5. opens the ZIP in index.html (Reader) and screenshots the first entries -> out/reader-check-*.png
"""
import asyncio, base64, csv, functools, http.server, os, shutil, sys, threading, glob
from playwright.async_api import async_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
web_md, pdf_dir, out_zip = sys.argv[1:4]
out_dir = os.path.dirname(os.path.abspath(out_zip)); os.makedirs(out_dir, exist_ok=True)
site = os.path.join(ROOT, 'bookmaker'); stage = os.path.join(site, '_job')
shutil.rmtree(stage, ignore_errors=True); os.makedirs(stage)
shutil.copy(web_md, os.path.join(stage, 'book.web.md'))
url2file = {}
for r in csv.DictReader(open(os.path.join(pdf_dir, 'mapping.csv'), encoding='utf-8')):
    fn = os.path.basename(r['local_file']); shutil.copy(os.path.join(pdf_dir, r['local_file']), os.path.join(stage, fn))
    url2file[r['original_url']] = fn

class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
handler = functools.partial(Quiet, directory=site)
httpd = http.server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
threading.Thread(target=httpd.serve_forever, daemon=True).start()
BASE = f'http://127.0.0.1:{httpd.server_address[1]}'

def chrome():
    if os.environ.get('CHROME'): return os.environ['CHROME']
    pf = [os.environ.get(k, '') for k in ('PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA')]
    win = [os.path.join(b, 'Google', 'Chrome', 'Application', 'chrome.exe') for b in pf if b] + \
          [os.path.join(b, 'Microsoft', 'Edge', 'Application', 'msedge.exe') for b in pf if b]
    for c in win + ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
                    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']:
        if os.path.exists(c): return c
    hits = glob.glob(os.path.expanduser('~/.cache/ms-playwright/chromium-*/chrome-linux*/chrome'))
    return hits[0] if hits else None

BUILD = '''async ({url2file, fileName}) => {
  const src = await (await fetch('_job/book.web.md')).text();
  loadDocument(src, fileName, {});
  const book = window.bookEditing?.exportPackage() || state.bookPackage;
  const assets = new Map(book.assets.map(a => [a.id, a]));
  const rec = new Map(), taken = new Set(), report = [];
  for (const e of book.entries) for (const bl of e.blocks) {
    if (bl.type !== 'image') continue;
    const a = assets.get(bl.assetId), f = url2file[a.src];
    report.push({ entry: e.title, url: a.src, file: f || null });
    if (!f) continue;
    const img = await createImageBitmap(await (await fetch('_job/' + encodeURIComponent(f))).blob());
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    c.getContext('2d').drawImage(img, 0, 0);
    const blob = await window.bookArchive.encodeWebp(c);
    const name = window.bookArchive.uniqueWebpName(f, taken); taken.add(name);
    rec.set(bl, { fileName: name, blob, caption: bl.caption ?? a.alt ?? '' });
  }
  const { blob, imageCount } = await window.bookArchive.create(book, bl => rec.get(bl), new Map());
  const buf = new Uint8Array(await blob.arrayBuffer()); let s = '';
  for (let i = 0; i < buf.length; i += 32768) s += String.fromCharCode(...buf.subarray(i, i + 32768));
  return { zip: btoa(s), imageCount, report, entries: book.entries.length, schema: book.schemaVersion,
           titles: book.entries.map(e => e.title) };
}'''

async def main():
    async with async_playwright() as p:
        exe = chrome()
        browser = await p.chromium.launch(**({'executable_path': exe} if exe else {}), args=['--no-sandbox'])
        page = await browser.new_page(); errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        await page.goto(f'{BASE}/bookmaker.html'); await page.wait_for_timeout(1500)
        name = os.path.basename(web_md)
        res = await page.evaluate(BUILD, {'url2file': url2file, 'fileName': name})
        open(out_zip, 'wb').write(base64.b64decode(res['zip']))
        miss = [r for r in res['report'] if not r['file']]
        unused = set(url2file) - {r['url'] for r in res['report']}
        print(f"ZIP: {out_zip} | entries {res['entries']} | schema {res['schema']} | bundled images {res['imageCount']}")
        print(f"image blocks {len(res['report'])} | still web links {len(miss)} | PDF images not used by the import {len(unused)}")
        for m in miss: print('  STILL WEB LINK:', m['entry'], m['url'])
        for u in unused: print('  NOT AN IMAGE BLOCK IN BOOKMAKER (e.g. image inside a link, or ignored background):', u)
        print('bookmaker page errors:', errors[:5] or 'none')
        # Reader check
        rpage = await browser.new_page(viewport={'width': 1300, 'height': 900}); rerr = []
        rpage.on('pageerror', lambda e: rerr.append(str(e)))
        await rpage.goto(f'{BASE}/index.html'); await rpage.wait_for_timeout(800)
        await rpage.set_input_files('#jsonInput', out_zip); await rpage.wait_for_timeout(2500)
        await rpage.screenshot(path=os.path.join(out_dir, 'reader-check-1.png'))
        broken = await rpage.evaluate('() => [...document.images].filter(i => i.src.startsWith("blob:") && i.complete && !i.naturalWidth).length')
        print('reader errors:', rerr[:5] or 'none', '| broken bundled images on first page:', broken)
        await browser.close()
    shutil.rmtree(stage, ignore_errors=True); httpd.shutdown()

asyncio.run(main())
