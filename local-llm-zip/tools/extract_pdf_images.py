"""STEP 1 - Extract artwork from a Homebrewery PDF export and map each image to its link in the ORIGINAL .md.
usage: python3 tools/extract_pdf_images.py book.md book.pdf work/pdf
needs: pip install pymupdf pillow numpy
writes: images/ (one PNG per md link, named after the original URL), extras/ (art with no md link:
CSS backgrounds or theme decoration), mapping.csv, mapping.json, review.png (contact sheet to eyeball)."""
import pymupdf as f, re, json, os, sys, collections, itertools, numpy as np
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
        w=re.search(r"width:\s*([\d.]+)(px|%)",css)
        imgs.append({"alt":m.group(1),"url":m.group(2),"line":body.count('\n',0,m.start())+1,
                     "css_width":(float(w.group(1)),w.group(2)) if w else None,
                     "css_pos":{k:float(v) for k,v in re.findall(r"(?<![-\w])(top|left):\s*(-?[\d.]+)%",css)}})
    md_pages.append(imgs)

d=f.open(pdf_path)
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
    im.thumbnail((200,200)); a=np.asarray(im).astype(int); vis=a[...,3]>40
    if not vis.any(): return False
    colors=len({tuple(c) for c in (a[...,:3][vis]//16)})
    g=a[...,:3].mean(2); gx=np.abs(np.diff(g,axis=1))[vis[:,1:]]
    return colors>=40 or (gx.size and gx.mean()>=15)    # photos/art, or crisp logos & QR codes
pdf_pages=[]
for i,p in enumerate(d):
    seen=set(); c=[]
    for im in p.get_image_info(xrefs=True):
        x=im['xref']; b=f.Rect(im['bbox'])
        if x<=0 or x in seen or use[x]>1: continue          # theme images repeat on many pages
        if b.width<40 or b.height<40: continue
        seen.add(x); pm=pix(x)
        if not is_artwork(pm): continue                     # box shadows, rings, watercolor masks
        fn=f"page{i+1:03d}_{len(c)+1}.png"; pm.save(f"{raw}/images/{fn}")
        c.append({"file":fn,"px":[pm.width,pm.height],"bbox":[round(v) for v in b]})
    pdf_pages.append(c)

PW,PH=d[0].rect.width,d[0].rect.height
def cost(mi,pi_,a,b):
    c=0.05*abs(mi-pi_)                                        # weak prior: same order
    w=a["css_width"]; bw=b["bbox"][2]-b["bbox"][0]
    if w and w[1]=='px': c+=abs(w[0]*0.75-bw)/max(bw,1)       # CSS px -> pt
    pos=a["css_pos"]                                          # absolute position: top/left %
    if "left" in pos: c+=abs(pos["left"]/100*PW-b["bbox"][0])/PW
    if "top" in pos:  c+=abs(pos["top"]/100*PH-b["bbox"][1])/PH
    return c
rows=[]; summary=collections.Counter()
for i in range(max(len(md_pages),len(pdf_pages))):
    M=md_pages[i] if i<len(md_pages) else []; P=pdf_pages[i] if i<len(pdf_pages) else []
    best=None
    if len(M)<=len(P):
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
    conf="high" if len(M)==len(P) else "review"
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
        name=re.sub(r"[^\w.\-]","_",name); base=os.path.splitext(name)[0]; name=base+".png"
        if name in used and used[name]!=r["image"]: name=f"{base}_p{r['page']}.png"
        used[name]=r["image"]; shutil.copy(f"{raw}/images/{r['image']}",f"{out}/images/{name}")
        table.append([r["page"],r["md"]["line"],r["md"]["alt"],u,f"images/{name}",r["confidence"]])
    elif r["image"]:
        shutil.copy(f"{raw}/images/{r['image']}",f"{out}/extras/{r['image']}")
with open(f"{out}/mapping.csv","w",newline="",encoding="utf-8") as fh:
    w=csv.writer(fh); w.writerow(["md_page","md_line","alt","original_url","local_file","confidence"]); w.writerows(table)
from PIL import ImageDraw
T=150; cols=8; n=max(len(table),1); sheet=Image.new("RGB",(cols*T,((n+cols-1)//cols)*(T+30)),"white"); dr=ImageDraw.Draw(sheet)
for k,t in enumerate(table):
    X,Y=(k%cols)*T,(k//cols)*(T+30); im=Image.open(f"{out}/{t[4]}").convert("RGBA"); im.thumbnail((T-6,T-6))
    bg=Image.new("RGB",im.size,(200,190,170)); bg.paste(im,mask=im.split()[3]); sheet.paste(bg,(X+3,Y+3))
    dr.text((X+2,Y+T-2),f"p{t[0]} {t[5]}",fill="red"); dr.text((X+2,Y+T+12),t[3].split("/")[-1][:24],fill="blue")
sheet.save(f"{out}/review.png")
print(dict(summary)); print(len(table),"linked images ->",f"{out}/images")
for r in rows:
    if r["confidence"] in ("review","missing"): print("CHECK:",r["page"],r["confidence"],(r["md"] or {}).get("url"),r.get("image"))
