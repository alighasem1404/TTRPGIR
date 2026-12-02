"""STEP 1 - Extract artwork from a Homebrewery PDF export and map each image to its link in the ORIGINAL .md.
usage: python3 tools/extract_pdf_images.py book.md book.pdf work/pdf
needs: PyMuPDF and Pillow (no browser, no NumPy)
writes: images/ (PNG or WebP per md link, named after the original URL), extras/ (art with no md link:
CSS backgrounds or theme decoration), mapping.csv, mapping.json, review.png (contact sheet to eyeball)."""
try:
    import pymupdf as f
except ImportError:
    import fitz as f
import re, json, os, sys, collections, itertools
from PIL import Image
md_path,pdf_path,out=sys.argv[1:4]; raw=f"{out}/raw"; os.makedirs(f"{raw}/images",exist_ok=True)
md=open(md_path,encoding='utf-8').read()
hdr=re.compile(r"^```(metadata|css).*?^```",re.S|re.M)
body=hdr.sub(lambda m:'\n'*m.group(0).count('\n'),md)          # keep line numbers stable
starts=[0]+[m.end() for m in re.finditer(r"^\\page\s*$",body,flags=re.M)]
IMG=re.compile(r"!\[([^\]]*)\]\(([^)\s]+)\)\s*(\{[^}]*\})?")
md_pages=[]
for i,s in enumerate(starts):
    e=starts[i+1] if i+1<len(starts) else len(body)
    imgs=[]
    for m in IMG.finditer(body,s,e):
        css=m.group(3) or ''
        imgs.append({"alt":m.group(1),"url":m.group(2),"line":body.count('\n',0,m.start())+1,
                     "css":{k:(float(v),unit) for k,v,unit in re.findall(r"(?<![-\w])(width|height|top|left|bottom|right):\s*(-?[\d.]+)(px|%)",css)},
                     "absolute":bool(re.search(r"position:\s*absolute",css))})
    md_pages.append(imgs)

d=f.open(pdf_path)
print(f"Markdown pages: {len(md_pages)} | PDF pages: {len(d)}", flush=True)
if len(md_pages) != len(d):
    raise SystemExit("Page counts differ. Check the source/PDF revision before matching images.")
use=collections.Counter()
for p in d:
    for x in {i['xref'] for i in p.get_image_info(xrefs=True)}: use[x]+=1
def pix(x):
    pm=f.Pixmap(d,x); sm=d.xref_get_key(x,"SMask")
    if sm[0]=='xref': pm=f.Pixmap(pm,f.Pixmap(d,int(sm[1].split()[0])))
    if pm.colorspace and pm.colorspace.n!=3: pm=f.Pixmap(f.csRGB,pm)
    return pm
def is_artwork(pm):
    im=Image.frombytes("RGBA" if pm.alpha else "RGB",(pm.width,pm.height),pm.samples).convert("RGBA")
    im.thumbnail((200,200)); pixels=list(im.getdata())
    colors={(r//16,g//16,b//16) for r,g,b,a in pixels if a>40}
    if not colors: return False
    if len(colors)>=40: return True
    differences=[]
    for i,(r,g,b,a) in enumerate(pixels):
        if i%im.width and a>40:
            old=pixels[i-1]; differences.append(abs((r+g+b)-sum(old[:3]))/3)
    return bool(differences) and sum(differences)/len(differences)>=15
pdf_pages=[]
for i,p in enumerate(d):
    seen=set(); c=[]
    for im in p.get_image_info(xrefs=True):
        x=im['xref']; b=f.Rect(im['bbox'])
        # Only discard heavily repeated theme candidates. Repeated artwork on a
        # few pages can be legitimate; keep it for review.
        if x<=0 or x in seen or use[x]>max(3,len(d)//4): continue
        if b.width<40 or b.height<40: continue
        seen.add(x); pm=pix(x)
        detail=is_artwork(pm)
        # Small, visually simple logos can still be real artwork. Keep a
        # low-detail candidate when it is approximately the explicitly sized
        # image on this page. Other low-detail decoration is discarded.
        if not detail:
            def size_matches(m):
                sizes=m['css']; dimensions=[]
                for key,dim,full in [('width',b.width,p.rect.width),('height',b.height,p.rect.height)]:
                    if key in sizes:
                        v,unit=sizes[key]; expected=v*.75 if unit=='px' else v/100*full
                        dimensions.append(abs(expected-dim)/max(dim,1)<.15)
                return bool(dimensions) and all(dimensions)
            if not any(size_matches(m) for m in md_pages[i]): continue
        fn=f"page{i+1:03d}_{len(c)+1}.png"; pm.save(f"{raw}/images/{fn}")
        c.append({"file":fn,"px":[pm.width,pm.height],"bbox":[round(v) for v in b],
                  "page_size":[p.rect.width,p.rect.height],"uses":use[x],"detail":detail})
    pdf_pages.append(c)

def cost(mi,pi_,a,b):
    c=0.025*abs(mi-pi_)
    PW,PH=b['page_size']; x0,y0,x1,y1=b['bbox']; bw=x1-x0; bh=y1-y0
    # A repeated, page-sized border is more likely to be theme decoration.
    if b['uses']>1 and bw>.85*PW and bh>.85*PH: c+=.4
    if not b['detail']: c+=.1
    for key,actual,full in [('width',bw,PW),('height',bh,PH)]:
        if key in a['css']:
            v,unit=a['css'][key]; expected=v*.75 if unit=='px' else v/100*full
            weight=1 if unit=='px' or a['absolute'] else .4
            c+=weight*abs(expected-actual)/max(expected,actual,1)
    for key,actual,full in [('left',x0,PW),('right',PW-x1,PW),('top',y0,PH),('bottom',PH-y1,PH)]:
        if key in a['css']:
            v,unit=a['css'][key]; expected=v*.75 if unit=='px' else v/100*full
            c+=abs(expected-actual)/full
    return c
rows=[]; summary=collections.Counter()
for i in range(max(len(md_pages),len(pdf_pages))):
    M=md_pages[i] if i<len(md_pages) else []; P=pdf_pages[i] if i<len(pdf_pages) else []
    best=None
    # Bound the exact assignment search. Larger pages use a deterministic greedy
    # match rather than an unbounded factorial search and always require review.
    if max(len(M),len(P))>8:
        pairs=[]; free_m=set(range(len(M))); free_p=set(range(len(P)))
        for _,a,b in sorted((cost(a,b,m,p),a,b) for a,m in enumerate(M) for b,p in enumerate(P)):
            if a in free_m and b in free_p:
                pairs.append((a,b)); free_m.remove(a); free_p.remove(b)
    elif len(M)<=len(P):
        for perm in itertools.permutations(range(len(P)),len(M)):
            c=sum(cost(a,perm[a],M[a],P[perm[a]]) for a in range(len(M)))
            if best is None or c<best[0]: best=(c,perm)
        pairs=list(zip(range(len(M)),best[1])) if best else []
    else:
        for perm in itertools.permutations(range(len(M)),len(P)):
            c=sum(cost(perm[b],b,M[perm[b]],P[b]) for b in range(len(P)))
            if best is None or c<best[0]: best=(c,perm)
        pairs=[(best[1][b],b) for b in range(len(P))] if best else []
    used_m={a for a,_ in pairs}; used_p={b for _,b in pairs}
    conf="review" if len(M)!=1 or len(P)!=1 else "single-candidate"
    for a,b in pairs:
        rows.append({"page":i+1,"md":M[a],"image":P[b]["file"],"bbox":P[b]["bbox"],"confidence":conf}); summary[conf]+=1
    for a in set(range(len(M)))-used_m:
        rows.append({"page":i+1,"md":M[a],"image":None,"confidence":"missing"}); summary["missing"]+=1
    for b in set(range(len(P)))-used_p:
        rows.append({"page":i+1,"md":None,"image":P[b]["file"],"confidence":"unlinked"}); summary["unlinked"]+=1
css_urls=re.findall(r"url\((https?://[^)]+)\)",(re.search(r"^```css(.*?)^```",md,re.S|re.M) or [None,""])[1])
for r in rows:
    if r["md"] is None and r["image"]: r["note"]="theme decoration or CSS background (" + ", ".join(css_urls) + ")"
json.dump(rows,open(f"{out}/mapping.json","w",encoding="utf-8"),indent=1,ensure_ascii=False)
# ---- package: name each image after its original URL, write mapping.csv and a review sheet
import csv, shutil, urllib.parse
os.makedirs(f"{out}/images",exist_ok=True); os.makedirs(f"{out}/extras",exist_ok=True)
used={}; table=[]
for r in rows:
    if r["md"] and r["image"]:
        u=r["md"]["url"]; parts=u.rstrip("/").split("/")
        name=urllib.parse.unquote(parts[-1])
        if "midjourney" in u and len(parts)>1: name=parts[-2][:8]+"_"+parts[-1]
        name=re.sub(r"[^\w.\-]","_",name); base=(os.path.splitext(name)[0] or "image")[:80]
        # Stable, unique filename for every occurrence. A repeated URL may be
        # checked by the exporter for byte-identical matches, never overwritten.
        stem=f"{base}_p{r['page']}_{len(table)+1:04d}"
        name=stem+".webp"
        try:
            with Image.open(f"{raw}/images/{r['image']}") as image:
                image.save(f"{out}/images/{name}",format="WEBP",quality=85)
        except (OSError,ValueError,KeyError):
            name=stem+".png"; shutil.copy(f"{raw}/images/{r['image']}",f"{out}/images/{name}")
        table.append([r["page"],r["md"]["line"],r["md"]["alt"],u,f"images/{name}",r["confidence"]])
    elif r["image"]:
        shutil.copy(f"{raw}/images/{r['image']}",f"{out}/extras/{r['image']}")
with open(f"{out}/mapping.csv","w",newline="",encoding="utf-8") as fh:
    w=csv.writer(fh); w.writerow(["md_page","md_line","alt","original_url","local_file","confidence"]); w.writerows(table)
from PIL import ImageDraw
T=150; cols=8; batch=48
for offset in range(0,max(len(table),1),batch):
    batch_rows=table[offset:offset+batch]; n=max(len(batch_rows),1)
    sheet=Image.new("RGB",(cols*T,((n+cols-1)//cols)*(T+30)),"white"); dr=ImageDraw.Draw(sheet)
    for k,t in enumerate(batch_rows):
        X,Y=(k%cols)*T,(k//cols)*(T+30); im=Image.open(f"{out}/{t[4]}").convert("RGBA"); im.thumbnail((T-6,T-6))
        bg=Image.new("RGB",im.size,(200,190,170)); bg.paste(im,mask=im.split()[3]); sheet.paste(bg,(X+3,Y+3))
        dr.text((X+2,Y+T-2),f"p{t[0]} {t[5]}",fill="red"); dr.text((X+2,Y+T+12),t[3].split("/")[-1][:24],fill="blue")
    sheet.save(f"{out}/review.png" if offset==0 else f"{out}/review-{offset//batch+1:03d}.png")
print(dict(summary)); print(len(table),"linked images ->",f"{out}/images")
for r in rows:
    if r["confidence"] in ("review","missing"): print("CHECK:",r["page"],r["confidence"],(r["md"] or {}).get("url"),r.get("image"))
