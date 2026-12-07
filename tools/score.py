"""מדד דמיון גס בין הרינדור של PowerPoint לבין המצגת שהומרה: python -I tools/score.py <id>... -> השקפים הגרועים ביותר"""
import os, sys, urllib.request
import fitz
import numpy as np
from PIL import Image
SITE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
for did in sys.argv[1:]:
    pdf = urllib.request.urlopen('http://localhost:8031/api/export?d=%s&fmt=pdf' % did, timeout=900).read()
    doc = fitz.open(stream=pdf, filetype='pdf')
    sc = []
    for i, pg in enumerate(doc, 1):
        px = pg.get_pixmap(matrix=fitz.Matrix(320 / pg.rect.width, 320 / pg.rect.width))
        a = np.asarray(Image.frombytes('RGB', (px.width, px.height), px.samples).resize((320, 180)).convert('L'), dtype=float)
        op = os.path.join(SITE, 'tools', '_render', did, '%d.png' % i)
        if not os.path.exists(op): sc.append((999, i)); continue
        b = np.asarray(Image.open(op).convert('L').resize((320, 180)), dtype=float)
        sc.append((float(np.abs(a - b).mean()), i))
    sc.sort(reverse=True)
    print(did, len(doc), 'avg %.1f' % (sum(s for s, _ in sc) / len(sc)), 'worst', [(i, round(s)) for s, i in sc[:8]])
