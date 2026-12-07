"""משווה מצגת שהומרה לרינדור של PowerPoint: python -I tools/compare.py <id> [מס' שקף ...] -> tools/_render/<id>/cmp-*.png"""
import os, sys, urllib.request, io
import fitz
from PIL import Image
SITE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
did = sys.argv[1]
pdf = urllib.request.urlopen('http://localhost:8031/api/export?d=%s&fmt=pdf' % did, timeout=600).read()
doc = fitz.open(stream=pdf, filetype='pdf')
rd = os.path.join(SITE, 'tools', '_render', did)
want = [int(x) for x in sys.argv[2:]] or list(range(1, len(doc) + 1))
W, H = 640, 360
for k in range(0, len(want), 3):
    chunk = want[k:k + 3]
    sheet = Image.new('RGB', (W * 2 + 10, (H + 6) * len(chunk)), (120, 120, 120))
    for r, n in enumerate(chunk):
        px = doc[n - 1].get_pixmap(matrix=fitz.Matrix(W / doc[n - 1].rect.width, W / doc[n - 1].rect.width))
        mine = Image.frombytes('RGB', (px.width, px.height), px.samples).resize((W, H))
        op = os.path.join(rd, '%d.png' % n)
        orig = Image.open(op).convert('RGB').resize((W, H)) if os.path.exists(op) else Image.new('RGB', (W, H))
        sheet.paste(orig, (0, r * (H + 6)))
        sheet.paste(mine, (W + 10, r * (H + 6)))
    sheet.save(os.path.join(rd, 'cmp-%02d.png' % (k // 3 + 1)))
print('saved', (len(want) + 2) // 3, 'sheets')
