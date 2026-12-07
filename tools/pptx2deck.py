"""המרת קובץ PowerPoint (.pptx) למצגת של האתר (שקפי קנבס 1920x1080).

שימוש:  python -I tools/pptx2deck.py <קובץ.pptx> <מזהה-מצגת> "<כותרת>" [--meeting N] [--no-render]
  --meeting N: משייך את המצגת לכרטיס מפגש ממוספר ב-manifest (בלי זה היא נרשמת ב"לא ממויינות")

מה נעשה:
  * קורא את ה-XML של הקובץ: טקסטים, תמונות, צורות, טבלאות, קישורים והערות מרצה
  * שומר תמונות מוקטנות ב-assets/img/<מזהה>/ (gif מונפש נשמר כמו שהוא)
  * כותב decks/<מזהה>.js ומוסיף ל-manifest בקטגוריה 'unsorted' (אם אינו קיים שם)
  * אם PowerPoint מותקן: מייצא כל שקף כ-PNG ל-tools/_render/<מזהה>/ להשוואה עין (לא נכנס לאתר)
"""
import colorsys
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from xml.etree import ElementTree as ET

from PIL import Image

NS = {'a': 'http://schemas.openxmlformats.org/drawingml/2006/main', 'p': 'http://schemas.openxmlformats.org/presentationml/2006/main',
      'r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'}
q = lambda t: '{%s}%s' % (NS[t.split(':')[0]], t.split(':')[1])
HE = re.compile('[֐-׿]')
SITE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class Converter:
    def __init__(self, pptx, deck_id, title, render=True):
        self.z = zipfile.ZipFile(pptx)
        self.pptx, self.id, self.title = pptx, deck_id, title
        pres = ET.fromstring(self.z.read('ppt/presentation.xml'))
        sz = pres.find(q('p:sldSz'))
        self.cx, self.cy = int(sz.get('cx')), int(sz.get('cy'))
        self.k = min(1920 / self.cx, 1080 / self.cy)          # פיקסלים לכל EMU
        self.ox, self.oy = (1920 - self.cx * self.k) / 2, (1080 - self.cy * self.k) / 2
        self.pt = self.k * 12700                              # פיקסלים לנקודה
        self.theme = self.load_theme()
        self.imgdir = os.path.join(SITE, 'assets', 'img', deck_id)
        os.makedirs(self.imgdir, exist_ok=True)
        self.copied = {}
        self.renders = {}
        if render:
            self.render_pngs()

    # ---------- עזרים ----------
    def rels(self, path):
        d, f = os.path.split(path)
        rp = d + '/_rels/' + f + '.rels'
        out = {}
        if rp in self.z.namelist():
            for e in ET.fromstring(self.z.read(rp)):
                out[e.get('Id')] = (e.get('Type').split('/')[-1], e.get('Target'), e.get('TargetMode'))
        return out

    @staticmethod
    def norm(bp, t):
        return os.path.normpath(os.path.join(os.path.dirname(bp), t)).replace('\\', '/')

    def load_theme(self):
        th = {}
        try:
            names = [n for n in self.z.namelist() if re.match(r'ppt/theme/theme\d+\.xml$', n)]
            x = ET.fromstring(self.z.read(sorted(names)[0]))
            cs = x.find('.//' + q('a:clrScheme'))
            for c in cs:
                nm = c.tag.split('}')[1]
                v = c[0].get('val') if c[0].tag.endswith('srgbClr') else c[0].get('lastClr')
                th[nm] = (v or '000000').upper()
        except Exception:
            pass
        m = {'tx1': 'dk1', 'bg1': 'lt1', 'tx2': 'dk2', 'bg2': 'lt2'}
        for a, b in m.items():
            if b in th:
                th[a] = th[b]
        return th

    def color_of(self, fill):
        """צבע מ-solidFill: srgbClr או schemeClr עם lumMod/lumOff"""
        if fill is None:
            return None
        c = fill.find(q('a:srgbClr'))
        if c is None:
            c = fill.find(q('a:schemeClr'))
            if c is None:
                return None
            hexv = self.theme.get(c.get('val'), '0A0A0A')
        else:
            hexv = c.get('val')
        r, g, b = (int(hexv[i:i + 2], 16) / 255 for i in (0, 2, 4))
        mod, off = c.find(q('a:lumMod')), c.find(q('a:lumOff'))
        if mod is not None or off is not None:
            hh, ll, ss = colorsys.rgb_to_hls(r, g, b)
            if mod is not None:
                ll *= int(mod.get('val')) / 100000
            if off is not None:
                ll += int(off.get('val')) / 100000
            r, g, b = colorsys.hls_to_rgb(hh, max(0, min(1, ll)), ss)
        return '#%02X%02X%02X' % (round(r * 255), round(g * 255), round(b * 255))

    def xfrm_of(self, el):
        x = el.find('.//' + q('a:xfrm'))
        if x is None:
            return None
        off, ext = x.find(q('a:off')), x.find(q('a:ext'))
        if off is None or ext is None:
            return None
        ch, che = x.find(q('a:chOff')), x.find(q('a:chExt'))
        return dict(x=int(off.get('x')), y=int(off.get('y')), w=int(ext.get('cx')), h=int(ext.get('cy')), rot=int(x.get('rot', 0)) / 60000.0,
                    flipH=x.get('flipH') == '1', flipV=x.get('flipV') == '1',
                    chx=int(ch.get('x')) if ch is not None else None, chy=int(ch.get('y')) if ch is not None else None,
                    chw=int(che.get('cx')) if che is not None else None, chh=int(che.get('cy')) if che is not None else None)

    def walk(self, node, chain, out):
        for ch in node:
            tag = ch.tag.split('}')[1]
            if tag == 'grpSp':
                self.walk(ch, chain + [self.xfrm_of(ch.find(q('p:grpSpPr')))], out)
            elif tag in ('sp', 'pic', 'graphicFrame', 'cxnSp'):
                out.append((tag, ch, chain))

    def rect_px(self, xf, chain):
        x, y, w, h = float(xf['x']), float(xf['y']), float(xf['w']), float(xf['h'])
        for par in reversed(chain):
            if par and par.get('chw') and par.get('chh'):
                sx, sy = par['w'] / par['chw'], par['h'] / par['chh']
                x, y = par['x'] + (x - par['chx']) * sx, par['y'] + (y - par['chy']) * sy
                w, h = w * sx, h * sy
        return [int(round(x * self.k + self.ox)), int(round(y * self.k + self.oy)), int(round(w * self.k)), int(round(h * self.k))]

    # ---------- רינדור PowerPoint להשוואה ----------
    def render_pngs(self):
        out = os.path.join(SITE, 'tools', '_render', self.id)
        os.makedirs(out, exist_ok=True)
        have = {int(re.findall(r'\d+', f)[0]): os.path.join(out, f) for f in os.listdir(out) if f.lower().endswith('.png')}
        if have:
            self.renders = have
            return
        tmp = tempfile.mkdtemp(prefix='p2d-')
        src = os.path.join(tmp, 'in.pptx')
        shutil.copy(self.pptx, src)
        ps = os.path.join(tmp, 'r.ps1')
        open(ps, 'w', encoding='utf-8-sig').write(
            '$pp=New-Object -ComObject PowerPoint.Application\n'
            '$pres=$pp.Presentations.Open("%s",$true,$false,$false)\n'
            'foreach($s in $pres.Slides){ $s.Export("%s\\"+$s.SlideIndex+".png","PNG",1920,1080) }\n'
            '$pres.Close(); $pp.Quit()\n' % (src, out))
        try:
            subprocess.run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps], timeout=900, capture_output=True)
        except Exception as e:  # noqa: BLE001
            print('render failed:', e)
        shutil.rmtree(tmp, ignore_errors=True)
        self.renders = {int(re.findall(r'\d+', f)[0]): os.path.join(out, f) for f in os.listdir(out) if f.lower().endswith('.png')}

    def crop_render(self, n, rect, name):
        """גיבוי לתמונות שאי אפשר לפתוח (EMF/WDP...): חיתוך האזור מהרינדור של PowerPoint"""
        p = self.renders.get(n)
        if not p:
            return None
        im = Image.open(p).convert('RGB')
        sx, sy = im.size[0] / 1920, im.size[1] / 1080
        box = (max(0, int(rect[0] * sx)), max(0, int(rect[1] * sy)), min(im.size[0], int((rect[0] + rect[2]) * sx)), min(im.size[1], int((rect[1] + rect[3]) * sy)))
        if box[2] - box[0] < 4 or box[3] - box[1] < 4:
            return None
        dest = name + '-r.jpg'
        im.crop(box).save(os.path.join(self.imgdir, dest), quality=84)
        return 'assets/img/%s/%s' % (self.id, dest)

    # ---------- תמונות ----------
    def image_src(self, target, slide_path, crop, n, rect):
        mp = self.norm(slide_path, target)
        name = re.sub(r'[^A-Za-z0-9_-]+', '-', os.path.splitext(os.path.basename(mp))[0].lower()) or 'img'
        ext = os.path.splitext(mp)[1].lower()
        key = (mp, tuple(sorted(crop.items())))
        if key in self.copied:
            return self.copied[key]
        data = self.z.read(mp)
        tmp = os.path.join(tempfile.gettempdir(), 'p2d_tmp' + ext)
        open(tmp, 'wb').write(data)
        res = None
        try:
            im = Image.open(tmp)
            animated = getattr(im, 'is_animated', False)
            cr = {k: int(v) / 100000.0 for k, v in crop.items()}
            suffix = ''
            if cr:
                w, h = im.size
                box = (int(w * cr.get('l', 0)), int(h * cr.get('t', 0)), int(w * (1 - cr.get('r', 0))), int(h * (1 - cr.get('b', 0))))
                suffix = '-c%d' % len(self.copied)
                if animated:
                    im.seek(0)
                neg = any(v < 0 for v in cr.values())
                im = im.convert('RGBA' if (neg or im.mode in ('RGBA', 'LA', 'P')) else 'RGB').crop(box)
                animated = False
            if animated and len(data) < 4_000_000 and ext == '.gif':
                dest = name + suffix + '.gif'
                shutil.copy(tmp, os.path.join(self.imgdir, dest))
            else:
                if animated:
                    im.seek(0)
                alpha = im.mode in ('RGBA', 'LA') or (im.mode == 'P' and 'transparency' in im.info)
                im = im.convert('RGBA' if alpha else 'RGB')
                s = min(1.0, 1600 / max(im.size))
                if s < 1:
                    im = im.resize((int(im.size[0] * s), int(im.size[1] * s)), Image.LANCZOS)
                if alpha:
                    dest = name + suffix + '.png'
                    im.save(os.path.join(self.imgdir, dest), optimize=True)
                else:
                    dest = name + suffix + '.jpg'
                    im.save(os.path.join(self.imgdir, dest), quality=82)
            res = 'assets/img/%s/%s' % (self.id, dest)
        except Exception:
            res = self.crop_render(n, rect, name)
        self.copied[key] = res
        return res

    def rotate_img(self, src, rot):
        p = os.path.join(SITE, src)
        base, ext = os.path.splitext(p)
        dest = '%s-rot%d%s' % (base, rot, ext)
        if not os.path.exists(dest) and ext.lower() != '.gif':
            Image.open(p).rotate(-rot, expand=True).save(dest)
        elif ext.lower() == '.gif':
            return src
        return src.rsplit('.', 1)[0] + '-rot%d%s' % (rot, ext)

    # ---------- ירושה מפריסה ומתבנית ----------
    def layout_of(self, slide_path):
        for t, tgt, _m in self.rels(slide_path).values():
            if t == 'slideLayout':
                return self.norm(slide_path, tgt)
        return None

    def ph_lookup(self, slide_path, ph):
        """מחזיר (xfrm, lstStyle lvl1 defRPr, bodyPr) של מציין המקום המתאים בפריסה ובתבנית"""
        res = {'xf': None, 'rpr': None, 'body': None, 'rprs': []}
        lay = self.layout_of(slide_path)
        chain = []
        if lay:
            chain.append(lay)
            for t, tgt, _m in self.rels(lay).values():
                if t == 'slideMaster':
                    chain.append(self.norm(lay, tgt))
        for path in chain:
            try:
                x = ET.fromstring(self.z.read(path))
            except KeyError:
                continue
            for sp in x.iter(q('p:sp')):
                p2 = sp.find('.//' + q('p:ph'))
                if p2 is None:
                    continue
                same = (ph.get('idx') is not None and p2.get('idx') == ph.get('idx')) or \
                       (ph.get('idx') is None and (p2.get('type') or 'body') == (ph.get('type') or 'body'))
                if not same and ph.get('type') in ('title', 'ctrTitle') and p2.get('type') in ('title', 'ctrTitle'):
                    same = True
                if not same:
                    continue
                if res['xf'] is None:
                    res['xf'] = self.xfrm_of(sp)
                lst = sp.find('.//' + q('a:lstStyle'))
                l1 = lst.find(q('a:lvl1pPr')) if lst is not None else None
                if l1 is not None and l1.find(q('a:defRPr')) is not None:
                    res['rprs'].append((l1, l1.find(q('a:defRPr'))))
                    if res['rpr'] is None:
                        res['rpr'] = res['rprs'][0]
                bp = sp.find('.//' + q('a:bodyPr'))
                if res['body'] is None and bp is not None:
                    res['body'] = bp
        if True:
            # ברירת מחדל מ-txStyles של התבנית: כותרת / גוף
            for path in chain[1:]:
                try:
                    x = ET.fromstring(self.z.read(path))
                except KeyError:
                    continue
                kind = 'titleStyle' if ph.get('type') in ('title', 'ctrTitle') else 'bodyStyle'
                st = x.find('.//' + q('p:txStyles') + '/' + q('p:' + kind))
                if st is not None and st.find(q('a:lvl1pPr')) is not None:
                    l1 = st.find(q('a:lvl1pPr'))
                    if l1.find(q('a:defRPr')) is not None:
                        res['rprs'].append((l1, l1.find(q('a:defRPr'))))
                        if res['rpr'] is None:
                            res['rpr'] = res['rprs'][-1]
        return res

    # ---------- פריטים ----------
    def text_item(self, el, rect, slide_path, ph, is_title, inh):
        body = el.find(q('p:txBody'))
        if body is None:
            return None
        lst = body.find(q('a:lstStyle'))
        l1 = lst.find(q('a:lvl1pPr')) if lst is not None else None
        ld = l1.find(q('a:defRPr')) if l1 is not None else None
        rprs = inh['rprs'] if inh and inh.get('rprs') else []

        def inh_def(attr):
            return next((d.get(attr) for _l, d in rprs if d.get(attr) is not None), None)

        def inh_color():
            return next((self.color_of(d.find(q('a:solidFill'))) for _l, d in rprs if d.find(q('a:solidFill')) is not None), None)
        bpr = body.find(q('a:bodyPr'))
        fscale = 1.0
        if bpr is not None:
            fa = bpr.find(q('a:normAutofit'))
            if fa is not None and fa.get('fontScale'):
                fscale = int(fa.get('fontScale')) / 100000
        anchor = (bpr.get('anchor') if bpr is not None else None) or ((inh['body'].get('anchor') if inh and inh['body'] is not None else None))
        paras, sizes, colors, bolds, aligns, fonts, links = [], [], [], [], [], [], []
        bu = ''
        for p in body.findall(q('a:p')):
            txt = ''.join(('\n' if x.tag == q('a:br') else (x.text or '')) for x in p.iter() if x.tag in (q('a:t'), q('a:br')))
            paras.append(txt)
            if not txt.strip():
                continue
            rpr = p.find('.//' + q('a:rPr'))
            sz = (rpr.get('sz') if rpr is not None else None) or (ld.get('sz') if ld is not None else None) or inh_def('sz')
            if sz:
                sizes.append(int(sz))
            bb = rpr.get('b') if rpr is not None and rpr.get('b') is not None else None
            if bb is None and ld is not None:
                bb = ld.get('b')
            if bb is None:
                bb = inh_def('b')
            bolds.append(bb == '1')
            c = self.color_of(rpr.find(q('a:solidFill')) if rpr is not None else None)
            if c is None and ld is not None:
                c = self.color_of(ld.find(q('a:solidFill')))
            if c is None:
                c = inh_color()
            if c:
                colors.append(c)
            lat = rpr.find(q('a:latin')) if rpr is not None else None
            if lat is None and ld is not None:
                lat = ld.find(q('a:latin'))
            if lat is not None:
                fonts.append(lat.get('typeface'))
            ppr = p.find(q('a:pPr'))
            al = ppr.get('algn') if ppr is not None else None
            if al is None and l1 is not None:
                al = l1.get('algn')
            if al is None:
                al = next((l.get('algn') for l, _d in rprs if l.get('algn')), None)
            aligns.append(al)
            hl = p.find('.//' + q('a:hlinkClick'))
            if hl is not None:
                tgt = self.rels(slide_path).get(hl.get('{%s}id' % NS['r']))
                if tgt and (tgt[2] == 'External' or tgt[1].startswith('http')):
                    links.append(tgt[1])
            if ppr is not None and ppr.find(q('a:buChar')) is not None:
                bu = 'bullet'
            if ppr is not None and ppr.find(q('a:buAutoNum')) is not None:
                bu = 'number'
        text = '\n'.join(paras).strip('\n')
        if not text.strip():
            return None
        he = bool(HE.search(text))
        al = aligns[0] if aligns else None
        align = {'ctr': 'center', 'l': 'left', 'r': 'right', 'just': 'right'}.get(al) or ('center' if is_title else ('right' if he else 'left'))
        pdir = 'ltr' if (al == 'l' or (al is None and not he)) else ('rtl' if he else '')
        size_px = (sizes[0] / 100.0 * self.pt * fscale) if sizes else (60 if is_title else 36)
        x, y, w, h = rect
        ins = round(91440 * self.k)
        item = dict(kind='text', text=text, x=x + ins, y=y + 7, w=max(40, w - 2 * ins), h=max(30, h - 14),
                    size=max(10, round(size_px)), bold='1' if (bolds and bolds[0]) else '', color=(colors[0] if colors else '#0A0A0A'),
                    align=align, font=self.font_of(fonts[0] if fonts else None, he), lh=1.2, list=bu, link=links[0] if links else '')
        if pdir:
            item['dir'] = pdir
        if anchor == 'b':
            item['valign'] = 'bottom'
        elif anchor == 'ctr' or (is_title and anchor is None):
            item['valign'] = 'middle'
        if len(text) < 45 and text.count(chr(10)) == 0:
            extra = round(item['w'] * 0.08)  # דפדפן מודד גופנים מעט רחבים מ-PowerPoint: מרווח נשימה לשורה בודדת
            item['w'] += extra
            if align == 'center':
                item['x'] -= extra // 2
            elif align == 'right':
                item['x'] -= extra
        if not he and '\n' not in text and align != 'center' and item['font'] == 'arial':
            upper = sum(1 for ch in text if ch.isupper()) / max(1, sum(1 for ch in text if ch.isalpha()))
            need = int(len(text) * size_px * (0.74 if upper > 0.5 else 0.58))
            if need > item['w'] and need < 1920:
                extra = need - item['w']
                item['w'] += extra
                if align == 'right':
                    item['x'] -= extra
        return item

    @staticmethod
    def font_of(face, he):
        if not face or face.startswith('+'):
            return 'he' if he else 'arial'
        f = face.lower()
        if f.startswith('arial') or f.startswith('calibri') or f.startswith('helvetica'):
            return 'arial'
        if 'libertine' in f or 'georgia' in f or 'times' in f or 'serif' in f:
            return 'serif'
        return 'he'

    def shape_items(self, el, rect, xf):
        out = []
        sp = el.find(q('p:spPr'))
        prst = el.find('.//' + q('a:prstGeom'))
        p = prst.get('prst') if prst is not None else ''
        fill = sp.find(q('a:solidFill')) if sp is not None else None
        ln = sp.find(q('a:ln')) if sp is not None else None
        stroke = self.color_of(ln.find(q('a:solidFill'))) if ln is not None and ln.find(q('a:solidFill')) is not None else ''
        sw = round(int(ln.get('w', 12700)) * self.pt / 12700) if ln is not None else 0
        col = self.color_of(fill)
        ARR = ('rightArrow', 'leftArrow', 'downArrow', 'upArrow')
        if p in ARR and not col:
            col = '#FFFFFF'
            stroke = stroke or '#0A0A0A'
            sw = sw or 3
        if p in ARR and col:
            left = (p == 'leftArrow') ^ bool(xf and xf['flipH'])
            arot = (xf['rot'] if xf else 0) + {'downArrow': 90, 'upArrow': 270}.get(p, 0)
            out.append(dict(kind='shape', shape='arrow', fill=col, stroke=stroke, sw=sw, flip='h' if left else '', rot=arot, x=rect[0], y=rect[1], w=rect[2], h=rect[3]))
        elif el.find('.//' + q('a:custGeom')) is not None:
            pl = el.find('.//' + q('a:pathLst') + '/' + q('a:path'))
            if pl is not None and pl.get('w') and pl.get('h'):
                vw, vh = float(pl.get('w')), float(pl.get('h'))
                d = []
                for c in pl:
                    pts = [(float(pt.get('x')), float(pt.get('y'))) for pt in c.findall(q('a:pt'))]
                    tg = c.tag.split('}')[1]
                    if tg == 'moveTo' and pts:
                        d.append('M%g %g' % pts[0])
                    elif tg == 'lnTo' and pts:
                        d.append('L%g %g' % pts[0])
                    elif tg == 'cubicBezTo' and len(pts) == 3:
                        d.append('C' + ' '.join('%g %g' % q_ for q_ in pts))
                    elif tg == 'close':
                        d.append('Z')
                if d and (col or stroke):
                    out.append(dict(kind='shape', shape='path', path=' '.join(d), vw=vw, vh=vh, fill=col or '', stroke=stroke, sw=sw or (4 if stroke else 0), flip='', rot=0, x=rect[0], y=rect[1], w=rect[2], h=rect[3]))
        elif p in ('rect', 'roundRect', 'ellipse') and (col or stroke):
            path = {'rect': 'M0 0 H100 V100 H0 Z', 'roundRect': 'M10 0 H90 Q100 0 100 10 V90 Q100 100 90 100 H10 Q0 100 0 90 V10 Q0 0 10 0 Z',
                    'ellipse': 'M50 0 A50 50 0 1 1 49.99 0 Z'}[p]
            out.append(dict(kind='shape', shape='path', path=path, vw=100, vh=100, fill=col or '', stroke=stroke, sw=sw if stroke else 0, flip='', rot=0, x=rect[0], y=rect[1], w=rect[2], h=rect[3]))
        return out

    def line_item(self, el, rect):
        ln = el.find(q('p:spPr')).find(q('a:ln'))
        stroke = self.color_of(ln.find(q('a:solidFill'))) if ln is not None and ln.find(q('a:solidFill')) is not None else '#0A0A0A'
        sw = round(int(ln.get('w', 12700)) * self.pt / 12700) if ln is not None else 4
        return dict(kind='shape', shape='line', stroke=stroke, sw=max(2, sw), fill='', flip='', rot=0, x=rect[0], y=rect[1], w=max(rect[2], 1), h=max(rect[3], 1))

    def table_item(self, el, rect):
        tbl = el.find('.//' + q('a:tbl'))
        if tbl is None:
            return None
        grid = [int(g.get('w')) for g in tbl.find(q('a:tblGrid'))]
        tot = sum(grid) or 1
        rows = []
        size = None
        for tr in tbl.findall(q('a:tr')):
            cells = []
            for tc in tr.findall(q('a:tc')):
                t = ' '.join(''.join((x.text or '') for x in p.iter(q('a:t'))) for p in tc.iter(q('a:p'))).strip().replace('|', '/')
                cells.append(t)
                r = tc.find('.//' + q('a:rPr'))
                if size is None and r is not None and r.get('sz'):
                    size = int(r.get('sz')) / 100.0 * self.pt
            rows.append(' | '.join(cells))
        pr = tbl.find(q('a:tblPr'))
        return dict(kind='table', rows='\n'.join(rows), colw=','.join(str(round(g * 100 / tot)) for g in grid), header='yes' if pr is not None and pr.get('firstRow') == '1' else '',
                    size=round(size or 30), color='#0A0A0A', align='center', x=rect[0], y=rect[1], w=rect[2], h=rect[3])

    def notes_of(self, slide_path):
        for t, tgt, _m in self.rels(slide_path).values():
            if t == 'notesSlide':
                try:
                    x = ET.fromstring(self.z.read(self.norm(slide_path, tgt)))
                except KeyError:
                    return ''
                paras = []
                for sp in x.iter(q('p:sp')):
                    ph = sp.find('.//' + q('p:ph'))
                    if ph is None or ph.get('type') != 'body':
                        continue
                    for p in sp.iter(q('a:p')):
                        paras.append(''.join((r.text or '') for r in p.iter(q('a:t'))))
                return '\n'.join(paras).strip()
        return ''

    def bg_color(self, sp_path):
        """רקע השקף: מהשקף, ואם אין אז מהפריסה ומהתבנית. אחרת לבן"""
        paths = [sp_path]
        lay = self.layout_of(sp_path)
        if lay:
            paths.append(lay)
            for t, tgt, _m in self.rels(lay).values():
                if t == 'slideMaster':
                    paths.append(self.norm(lay, tgt))
        for path in paths:
            try:
                x = ET.fromstring(self.z.read(path))
            except KeyError:
                continue
            bg = x.find('.//' + q('p:cSld') + '/' + q('p:bg'))
            if bg is None:
                continue
            pr = bg.find(q('p:bgPr'))
            fill = pr.find(q('a:solidFill')) if pr is not None else None
            if fill is None and bg.find(q('p:bgRef')) is not None:
                fill = bg.find(q('p:bgRef'))
            c = self.color_of(fill) if fill is not None else None
            if c:
                return c
            if pr is not None:   # רקע של תמונה/מילוי אחר: לבן
                return '#FFFFFF'
        return '#FFFFFF'

    def blended(self, fill):
        """צבע מילוי עם שקיפות (alpha) מעורבב מול לבן"""
        c = self.color_of(fill)
        a = fill.find('.//' + q('a:alpha'))
        if c and a is not None:
            al = int(a.get('val')) / 100000
            r, g, b = (int(c[i:i + 2], 16) for i in (1, 3, 5))
            r, g, b = (round(v * al + 255 * (1 - al)) for v in (r, g, b))
            return '#%02X%02X%02X' % (r, g, b)
        return c

    # ---------- שקף ----------
    def convert_slide(self, sp_path, n):
        t = ET.fromstring(self.z.read(sp_path))
        rl = self.rels(sp_path)
        raw = []
        self.walk(t.find('.//' + q('p:spTree')), [], raw)
        items, video, vtext = [], None, ''
        for tag, el, chain in raw:
            xf = self.xfrm_of(el)
            nvpr = el.find('.//' + q('p:cNvPr'))
            name = nvpr.get('name') if nvpr is not None else ''
            ph = el.find('.//' + q('p:ph')) if tag == 'sp' else None
            inh = self.ph_lookup(sp_path, ph) if ph is not None else None
            if xf is None and inh and inh['xf']:
                xf = inh['xf']
            if xf is None:
                continue
            rect = self.rect_px(xf, chain)
            if tag == 'pic':
                vf = el.find('.//' + q('a:videoFile'))
                if vf is not None:
                    tgt = rl.get(vf.get('{%s}link' % NS['r']))
                    if tgt and tgt[1].startswith('http'):
                        video = tgt[1]
                        continue
                emb = el.find('.//' + q('a:blip'))
                rid = emb.get('{%s}embed' % NS['r']) if emb is not None else None
                if not rid or rid not in rl:
                    continue
                sr = el.find('.//' + q('a:srcRect'))
                crop = {k: v for k, v in (sr.attrib.items() if sr is not None else []) if int(v)}
                # חיתוך חיובי נשמר כערכים (cl/cr/ct/cb באחוזים) והקובץ נשאר שלם, כדי שאפשר יהיה לשנות את החיתוך בעורך.
                # ריפוד (ערכים שליליים) עדיין נשמר בקובץ
                keep = {}
                if crop and all(int(v) >= 0 for v in crop.values()):
                    keep = {k: round(int(v) / 1000, 2) for k, v in crop.items()}
                    crop = {}
                src = self.image_src(rl[rid][1], sp_path, crop, n, rect)
                if src:
                    rot = round(xf['rot']) % 360
                    if rot in (90, 270, 180):
                        src = self.rotate_img(src, rot)
                        if rot in (90, 270):
                            cxm, cym = rect[0] + rect[2] / 2, rect[1] + rect[3] / 2
                            rect = [round(cxm - rect[3] / 2), round(cym - rect[2] / 2), rect[3], rect[2]]
                    img_item = dict(kind='image', src=src, alt=name, fit='cover', bg='', x=rect[0], y=rect[1], w=rect[2], h=rect[3])
                    for srck, dst in (('l', 'cl'), ('r', 'cr'), ('t', 'ct'), ('b', 'cb')):
                        if keep.get(srck):
                            img_item[dst] = keep[srck]
                    items.append(img_item)
            elif tag == 'cxnSp':
                items.append(self.line_item(el, rect))
            elif tag == 'graphicFrame':
                it = self.table_item(el, rect)
                if it:
                    items.append(it)
            elif tag == 'sp':
                is_title = ph is not None and ph.get('type') in ('title', 'ctrTitle')
                has_text = any((x.text or '').strip() for x in el.iter(q('a:t')))
                if el.find('.//' + q('a:custGeom')) is not None or (el.find('.//' + q('a:prstGeom')) is not None and not has_text):
                    items.extend(self.shape_items(el, rect, xf))
                spp = el.find(q('p:spPr'))
                tfill = spp.find(q('a:solidFill')) if spp is not None else None
                if has_text and tfill is not None and el.find('.//' + q('a:custGeom')) is None:
                    cf = self.blended(tfill)
                    if cf:
                        items.append(dict(kind='shape', shape='path', path='M0 0 H100 V100 H0 Z', vw=100, vh=100, fill=cf, stroke='', sw=0, flip='', rot=0, x=rect[0], y=rect[1], w=rect[2], h=rect[3]))
                if has_text:
                    it = self.text_item(el, rect, sp_path, ph, is_title, inh)
                    if it:
                        items.append(it)
        title = ''
        for it in items:
            if it['kind'] == 'text':
                title = it['text'].split('\n')[0][:60]
                break
            vtext = vtext or ''
        notes = self.notes_of(sp_path)
        if video:
            full = next((it['text'].splitlines()[0] for it in items if it['kind'] == 'text'), '')
            return n, {'type': 'video', 'title': full[:140], 'embed': video, 'caption': '', 'notes': notes}
        return n, {'type': 'canvas', 'title': title or ('שקף %d' % n), 'bg': self.bg_color(sp_path), 'items': items, 'notes': notes}

    def run(self):
        files = sorted([nm for nm in self.z.namelist() if re.match(r'ppt/slides/slide\d+\.xml$', nm)], key=lambda s: int(re.findall(r'\d+', s)[0]))
        # סדר השקפים האמיתי נקבע ב-presentation.xml.rels / sldIdLst
        pres = ET.fromstring(self.z.read('ppt/presentation.xml'))
        rl = self.rels('ppt/presentation.xml')
        order = []
        for sid in pres.iter(q('p:sldId')):
            r = rl.get(sid.get('{%s}id' % NS['r']))
            if r:
                order.append('ppt/' + r[1].lstrip('/').replace('ppt/', ''))
        files = order or files
        slides = []
        for i, f in enumerate(files, 1):
            _n, s = self.convert_slide(f, i)
            slides.append(s)
        return {'title': self.title, 'slides': slides}


def register(deck_id, title, nslides, meeting=None):
    """רושם את המצגת ב-manifest: בכרטיס של מפגש ממוספר (meeting=N) או בקבוצת 'לא ממויינות'"""
    mp = os.path.join(SITE, 'decks', 'manifest.js')
    txt = open(mp, encoding='utf-8').read()
    arr = json.loads(txt[txt.index('= ') + 2:txt.rindex(';')])
    if meeting is not None:
        ent = next((e for e in arr if e.get('n') == meeting), None)
        if ent is None:
            raise SystemExit('אין מפגש מספר %d ב-manifest' % meeting)
        ent['id'] = deck_id
        ent.setdefault('desc', '%d שקפים' % nslides)
        ent.pop('group', None)
    else:
        ent = next((e for e in arr if e.get('id') == deck_id), None)
        if ent is None:
            ent = {'id': deck_id}
            arr.append(ent)
        ent.update({'title': title, 'group': 'unsorted', 'desc': '%d שקפים' % nslides})
        ent.pop('n', None)
        ent.pop('date', None)
    head = txt[:txt.index('window.MANIFEST')]
    open(mp, 'w', encoding='utf-8', newline='\n').write(head + 'window.MANIFEST = ' + json.dumps(arr, ensure_ascii=False, indent=2) + ';\n')


if __name__ == '__main__':
    argv = sys.argv[1:]
    meeting = None
    if '--meeting' in argv:
        k = argv.index('--meeting')
        meeting = int(argv[k + 1])
        del argv[k:k + 2]
    a = [x for x in argv if not x.startswith('--')]
    if len(a) < 3:
        raise SystemExit('שימוש: python -I tools/pptx2deck.py <קובץ.pptx> <מזהה> "<כותרת>" [--meeting N] [--no-render]')
    pptx, deck_id, title = a[0], a[1], a[2]
    c = Converter(pptx, deck_id, title, render='--no-render' not in argv)
    deck = c.run()
    open(os.path.join(SITE, 'decks', deck_id + '.js'), 'w', encoding='utf-8', newline='\n').write(
        'window.DECKS = window.DECKS || {};\nwindow.DECKS["%s"] = %s;\n' % (deck_id, json.dumps(deck, ensure_ascii=False, indent=2)))
    register(deck_id, title, len(deck['slides']), meeting)
    print(deck_id, len(deck['slides']), 'slides;', sum(len(s.get('items', [])) for s in deck['slides']), 'items;', len(c.copied), 'images')
