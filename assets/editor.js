/* עורך המצגות: רשימת שקפים, תצוגה מקדימה חיה וטופס עריכה לפי סוג השקף. שמירה דרך serve.py */
(function () {
  'use strict';
  const { h } = window.DeckKit;
  const { TYPES, COLOR_OPTS } = window.Slides;

  const id = new URLSearchParams(location.search).get('d') || '';
  if (!/^[\w-]+$/.test(id)) { document.body.textContent = 'מצגת לא נמצאה'; return; }

  let deck, savedJSON, sel = 0, serverOk = false;
  let hist = [], hi = 0, snapT = null, prevT = null;
  let selItem = -1, lastSel = -1; // רכיב נבחר בשקף חופשי
  let selSet = new Set(); // בחירה מרובה (Shift או מסגרת). בתוקף רק כשיש בה יותר מרכיב אחד והרכיב הראשי (selItem) בתוכה
  const clone = (o) => JSON.parse(JSON.stringify(o));
  let cropI = -1; // אינדקס תמונה במצב חיתוך
  let slSel = new Set(); // בחירה מרובה של שקפים ברשימה (Ctrl / Shift)
  // הפוקוס נקבע בשלב הלכידה: גרירת רכיבים בתצוגה עוצרת את הבועה ולכן לא מספיק מאזין על המכל
  document.addEventListener('mousedown', (e) => { listActive = !!(e.target.closest && e.target.closest('.ed-list')); }, true);
  let listActive = false; // הפוקוס האחרון ברשימת השקפים: Ctrl+C / Ctrl+V פועלים על שקפים ולא על רכיבים
  const SLIDE_CLIP_KEY = 'slides-editor-slide-clip';
  const CLIP_MARK = '[slides-items]'; // נכתב ללוח המערכת בהעתקה פנימית, כדי להבדיל בינה לבין טקסט שהועתק מבחוץ
  function setSel(list, primary) { selSet = new Set(list); selItem = list.length ? (primary != null ? primary : list[list.length - 1]) : -1; }
  function multiList() {
    const s = deck && deck.slides[sel];
    if (!s || s.type !== 'canvas' || selSet.size < 2 || !selSet.has(selItem)) return null;
    const l = [...selSet].filter((i) => s.items && s.items[i]).sort((a, b) => a - b);
    return l.length > 1 ? l : null;
  }
  function toggleSel(i) {
    const cur = multiList() || (selItem >= 0 ? [selItem] : []);
    const at = cur.indexOf(i);
    if (at >= 0) cur.splice(at, 1); else cur.push(i);
    setSel(cur, at >= 0 ? cur[cur.length - 1] : i);
  }
  const api = (path, opts) => fetch(path, { cache: 'no-store', ...opts, headers: { 'X-Deck-Edit': '1', ...((opts || {}).headers || {}) } });

  /* ---------- שלד העמוד ---------- */
  const status = h('span', { class: 'ed-status' });
  const titleInput = h('input', { class: 'deck-title', type: 'text', 'aria-label': 'שם המצגת', oninput: (e) => { deck.title = e.target.value; changed(); } });
  const btnUndo = h('button', { title: 'ביטול (Ctrl+Z)', onclick: () => undo() }, '↶ בטל');
  const btnRedo = h('button', { title: 'שחזור (Ctrl+Y)', onclick: () => redo() }, '↷ שחזר');
  const btnSave = h('button', { class: 'primary', title: 'Ctrl+S', onclick: () => save() }, 'שמור');
  const btnView = h('button', { onclick: async () => { if (dirty() && serverOk) await save(); location.href = 'deck.html?d=' + id + '#' + (sel + 1); } }, 'הצג מצגת ←');
  // ייצוא ל-PDF / PPT: שומר, מבקש מהשרת להדפיס את המצגת בדפדפן ללא ממשק ומוריד את הקובץ
  const exportBtn = (fmt, label) => {
    const b = h('button', { title: 'ייצוא המצגת לקובץ ' + label + ' עם העיצוב כפי שהוא בנגן' }, 'ייצוא ' + label);
    b.onclick = async () => {
      if (!serverOk) { alert('ייצוא עובד רק דרך edit.bat'); return; }
      b.disabled = true; b.textContent = 'מייצא…';
      try {
        if (dirty()) await save();
        const r = await fetch('/api/export?d=' + encodeURIComponent(id) + '&fmt=' + fmt, { cache: 'no-store' });
        if (!r.ok) { let m = r.status; try { m = (await r.json()).error; } catch (e) { /* לא JSON */ } throw new Error(m); }
        const url = URL.createObjectURL(await r.blob());
        const a = h('a', { href: url, download: (deck.title || id).replace(/[\\/:*?"<>|]+/g, '-') + '.' + fmt });
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      } catch (e) { alert('הייצוא נכשל: ' + e.message); }
      b.disabled = false; b.textContent = 'ייצוא ' + label;
    };
    return b;
  };
  const btnPdf = exportBtn('pdf', 'PDF'), btnPpt = exportBtn('pptx', 'PPT');
  const banner = h('div', { class: 'ed-banner' }, 'העורך עובד רק כשהאתר רץ דרך edit.bat. אפשר לראות את השקפים, אבל אי אפשר לשמור.');
  banner.hidden = true;

  const listEl = h('div', { class: 'ed-items', onmousedown: () => { listActive = true; } });
  const addType = h('select', {}, Object.entries(TYPES).map(([k, t]) => h('option', { value: k }, t.label)));
  const listBox = h('aside', { class: 'ed-list' },
    h('div', { class: 'ed-head' }, 'שקפים'),
    h('div', { class: 'ed-sltools' },
      h('button', { title: 'העתק את השקפים הנבחרים (Ctrl+לחיצה או Shift+לחיצה לבחירת כמה). אפשר להדביק גם במצגת אחרת', onclick: () => copySlides() }, 'העתק'),
      h('button', { title: 'הדבק אחרי השקף הנבחר', onclick: () => pasteSlides() }, 'הדבק'),
      h('button', { title: 'מחק את השקפים הנבחרים (Ctrl+לחיצה או Shift+לחיצה לבחירת כמה)', onclick: () => deleteSlides(slidePick()) }, 'מחק'),
      h('button', { title: 'הוסף שקפים ממצגת אחרת', onclick: () => openImport() }, 'ייבא שקפים…')),
    listEl,
    h('div', { class: 'ed-add' }, addType, h('button', { class: 'primary', onclick: () => addSlide(addType.value) }, '+ הוסף')));

  const pv = h('div', { class: 'pv' });
  const stage = h('div', { class: 'stage' });
  pv.append(stage);
  const prevBox = h('div', { class: 'ed-prev', onmousedown: () => { listActive = false; } }, pv);
  const centerBox = h('section', { class: 'ed-center' }, prevBox,
    h('div', { class: 'ed-hint' }, 'תצוגה מקדימה: כל הפריטים מוצגים. במצגת עצמה הם נחשפים בלחיצה.'));

  const formBox = h('aside', { class: 'ed-form', onmousedown: () => { listActive = false; } });

  const top = h('header', { class: 'ed-top' },
    h('a', { href: 'index.html', onclick: (e) => { if (dirty() && !confirm('יש שינויים שלא נשמרו. לצאת בכל זאת?')) e.preventDefault(); } }, '→ כל המצגות'),
    titleInput, status, btnUndo, btnRedo, btnSave, btnPdf, btnPpt, btnView);

  document.body.classList.add('editor');
  document.body.append(top, banner, h('div', { class: 'ed-main' }, listBox, centerBox, formBox));

  /* ---------- מצב ---------- */
  const dirty = () => JSON.stringify(deck) !== savedJSON;
  function updateStatus(msg) {
    status.textContent = msg || (dirty() ? 'יש שינויים שלא נשמרו' : 'הכול שמור');
    status.classList.toggle('dirty', dirty());
    scheduleDraft();
    btnSave.disabled = !serverOk;
    btnUndo.disabled = hi === 0;
    btnRedo.disabled = hi >= hist.length - 1;
  }
  function snap() {
    clearTimeout(snapT);
    const j = JSON.stringify(deck);
    if (j !== hist[hi]) {
      hist = hist.slice(0, hi + 1); hist.push(j);
      if (hist.length > 80) hist.shift();
      hi = hist.length - 1;
    }
    updateStatus();
  }
  function changed() {
    updateStatus();
    clearTimeout(snapT); snapT = setTimeout(snap, 600);
    clearTimeout(prevT); prevT = setTimeout(() => { renderPreview(); renderList(); }, 120);
  }
  function structural() { slSel = new Set(); snap(); renderAll(); }
  function restore(i) { hi = i; selSet = new Set(); slSel = new Set(); deck = JSON.parse(hist[hi]); sel = Math.min(sel, deck.slides.length - 1); titleInput.value = deck.title; renderAll(); }
  function undo() { snap(); if (hi > 0) restore(hi - 1); }
  function redo() { if (hi < hist.length - 1) restore(hi + 1); }

  /* ---------- טיוטה אוטומטית: שינויים שלא נשמרו נשמרים בדפדפן, ואחרי רענון או סגירה בטעות אפשר לשחזר ---------- */
  const DRAFT_KEY = 'slides-draft-' + id;
  let draftT = null;
  function writeDraft() {
    try {
      if (deck && dirty()) localStorage.setItem(DRAFT_KEY, JSON.stringify({ t: Date.now(), json: JSON.stringify(deck) }));
      else localStorage.removeItem(DRAFT_KEY);
    } catch (_) { /* אחסון חסום או מלא: מדלגים */ }
  }
  const scheduleDraft = () => { clearTimeout(draftT); draftT = setTimeout(writeDraft, 1500); };
  function offerDraft() {
    let d = null;
    try { d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); } catch (_) { /* פגום */ }
    if (!d || !d.json || d.json === savedJSON) { try { localStorage.removeItem(DRAFT_KEY); } catch (_) { /* ריק */ } return; }
    const tm = new Date(d.t).toLocaleString('he-IL', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
    const bar = h('div', { class: 'ed-draft' }, 'נמצאו שינויים שלא נשמרו מ-' + tm + '. ',
      h('button', { type: 'button', class: 'primary', onclick: () => {
        deck = JSON.parse(d.json); deck.slides.forEach(window.Slides.normalize);
        sel = Math.min(sel, deck.slides.length - 1); titleInput.value = deck.title;
        hist = [savedJSON, JSON.stringify(deck)]; hi = 1;
        bar.remove(); renderAll();
      } }, 'שחזר'),
      h('button', { type: 'button', onclick: () => { try { localStorage.removeItem(DRAFT_KEY); } catch (_) { /* ריק */ } bar.remove(); } }, 'מחק טיוטה'));
    banner.after(bar);
  }

  /* ---------- שמירה והעלאה ---------- */
  async function save() {
    if (!serverOk) return;
    updateStatus('שומר…');
    try {
      const r = await api('/api/save-deck?id=' + id, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(deck) });
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j.error || r.status);
      savedJSON = JSON.stringify(deck);
      try { localStorage.removeItem(DRAFT_KEY); } catch (_) { /* ריק */ }
      updateStatus('נשמר ב-' + j.saved);
    } catch (e) {
      updateStatus('שגיאה בשמירה');
      alert('השמירה נכשלה: ' + e.message);
    }
  }
  async function upload(file) {
    if (!serverOk) { alert('העלאת תמונות עובדת רק דרך edit.bat'); return null; }
    try {
      const r = await api('/api/upload?name=' + encodeURIComponent(file.name), { method: 'POST', body: file });
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j.error || r.status);
      return j.path;
    } catch (e) { alert('ההעלאה נכשלה: ' + e.message); return null; }
  }
  addEventListener('beforeunload', (e) => { writeDraft(); if (dirty()) { e.preventDefault(); e.returnValue = ''; } });

  /* ---------- פעולות על שקפים ---------- */
  function addSlide(type) {
    deck.slides.splice(sel + 1, 0, TYPES[type].blank());
    sel += 1; structural();
  }
  function dupSlide(i) { deck.slides.splice(i + 1, 0, clone(deck.slides[i])); sel = i + 1; structural(); }
  function delSlide(i) {
    const pick = slidePick();
    if (pick.length > 1 && pick.includes(i)) return deleteSlides(pick);
    if (!confirm('למחוק את השקף? אפשר לשחזר עם ״בטל״.')) return;
    deck.slides.splice(i, 1); sel = Math.max(0, Math.min(sel, deck.slides.length - 1)); structural();
  }
  // מחיקת כמה שקפים נבחרים בבת אחת (אחרי אישור). תמיד נשאר לפחות שקף אחד
  function deleteSlides(list) {
    if (list.length >= deck.slides.length) { alert('אי אפשר למחוק את כל השקפים. אפשר להשאיר שקף אחד לפחות.'); return; }
    if (!confirm('למחוק ' + list.length + ' שקפים? אפשר לשחזר עם ״בטל״.')) return;
    const set = new Set(list);
    deck.slides = deck.slides.filter((_, i) => !set.has(i));
    sel = Math.max(0, Math.min(list[0], deck.slides.length - 1));
    structural();
  }
  function moveSlide(i, d) {
    const j = i + d;
    if (j < 0 || j >= deck.slides.length) return;
    [deck.slides[i], deck.slides[j]] = [deck.slides[j], deck.slides[i]];
    sel = j; structural();
  }
  function changeType(newType) {
    const old = deck.slides[sel];
    const next = TYPES[newType].blank();
    const keys = TYPES[newType].fields.map((f) => f.k);
    keys.forEach((k) => { if (old[k] !== undefined && typeof old[k] === typeof next[k]) next[k] = old[k]; });
    next.notes = old.notes || '';
    if (old.notesHtml) next.notesHtml = old.notesHtml;
    deck.slides[sel] = next; structural();
  }

  /* ---------- רשימת שקפים ---------- */
  /* תמונות ממוזערות: שקף מצויר פעם אחת ונשמר עד שהתוכן שלו משתנה */
  const thumbCache = new Map();
  function buildThumb(s) {
    const st = h('div', { class: 'stage' });
    const el = h('section', { class: 'slide on ' + window.Slides.cls(s) });
    try { window.Slides.render(s).forEach((n) => el.append(n)); } catch (e) { /* שקף שבור: ממוזער ריק */ }
    // מסגרות וידאו לא נטענות בממוזער
    el.querySelectorAll('iframe, video').forEach((n) => n.replaceWith(h('div', { class: 'vid-empty' }, '▶')));
    el.querySelectorAll('[data-step]').forEach((e) => { e.classList.add('on'); if (e.dataset.stepoff !== undefined) e.style.opacity = '.35'; });
    el.querySelectorAll('[data-at]').forEach((e) => { e.classList.add('on'); if (e.dataset.off !== undefined) e.style.opacity = '.35'; });
    st.append(el);
    return h('div', { class: 'th' }, st);
  }
  function thumbFor(s) {
    const key = JSON.stringify({ ...s, notes: undefined, notesHtml: undefined });
    let tpl = thumbCache.get(key);
    if (!tpl) {
      tpl = buildThumb(s);
      thumbCache.set(key, tpl);
      if (thumbCache.size > 250) thumbCache.delete(thumbCache.keys().next().value);
    }
    return tpl.cloneNode(true);
  }

  /* העתקה והדבקה של שקפים (גם בין מצגות: דרך localStorage), וייבוא ממצגת אחרת */
  function slidePick() { return slSel.size > 1 && slSel.has(sel) ? [...slSel].sort((a, b) => a - b) : [sel]; }
  function copySlides() {
    const list = slidePick();
    try { localStorage.setItem(SLIDE_CLIP_KEY, JSON.stringify({ from: id, slides: list.map((i) => clone(deck.slides[i])) })); }
    catch (_) { alert('ההעתקה נכשלה: אין גישה לאחסון הדפדפן'); return; }
    clip = null; try { localStorage.removeItem(CLIP_KEY); } catch (_) { /* ריק */ } // ההעתקה האחרונה (שקפים או רכיבים) היא זו שמודבקת
    try { navigator.clipboard.writeText(CLIP_MARK).catch(() => {}); } catch (_) { /* אין גישה ללוח */ }
    updateStatus('הועתקו ' + list.length + ' שקפים');
  }
  function insertSlides(arr, at) {
    const fresh = arr.map((s) => { const c = clone(s); window.Slides.normalize(c); return c; });
    deck.slides.splice(at, 0, ...fresh);
    sel = at;
    snap();
    slSel = fresh.length > 1 ? new Set(fresh.map((_, k) => at + k)) : new Set();
    renderAll();
  }
  function pasteSlides() {
    let c = null;
    try { c = JSON.parse(localStorage.getItem(SLIDE_CLIP_KEY) || 'null'); } catch (_) { /* ריק */ }
    if (!c || !c.slides || !c.slides.length) { alert('אין שקפים מועתקים. סמנו שקפים ולחצו ״העתק״.'); return; }
    insertSlides(c.slides, Math.max(...slidePick()) + 1);
  }
  function loadScript(src) {
    return new Promise((ok, fail) => {
      const s = document.createElement('script');
      s.src = src + (src.includes('?') ? '&' : '?') + 't=' + Date.now();
      s.onload = ok; s.onerror = () => fail(new Error('הטעינה נכשלה: ' + src));
      document.head.append(s);
    });
  }
  async function openImport() {
    const body = h('div', { class: 'imp-body' }, 'טוען…');
    const ov = h('div', { class: 'imp-ov', onclick: (e) => { if (e.target === ov) ov.remove(); } },
      h('div', { class: 'imp-box' }, h('div', { class: 'imp-top' }, h('b', {}, 'ייבוא שקפים ממצגת אחרת'), h('button', { onclick: () => ov.remove() }, 'סגור ✕')), body));
    document.body.append(ov);
    try {
      await loadScript('decks/manifest.js');
      const decks = (window.MANIFEST || []).filter((m) => m.id && m.id !== id).sort((a, b) => (a.group === 'unsorted') - (b.group === 'unsorted'));
      body.replaceChildren(h('div', { class: 'imp-decks' }, ...decks.map((m) =>
        h('button', { class: 'imp-deck', onclick: () => showDeck(m) }, h('b', {}, m.group === 'unsorted' ? 'לא ממוין' : 'מפגש ' + m.n), ' ' + m.title + (m.desc && m.group === 'unsorted' ? ' · ' + m.desc : '')))));
      if (!decks.length) body.textContent = 'אין מצגות אחרות.';
    } catch (e) { body.textContent = e.message; }

    async function showDeck(m) {
      body.textContent = 'טוען…';
      try { await loadScript('decks/' + m.id + '.js'); } catch (e) { body.textContent = e.message; return; }
      const src = window.DECKS && window.DECKS[m.id];
      if (!src) { body.textContent = 'המצגת לא נמצאה'; return; }
      const slides = clone(src.slides);
      slides.forEach(window.Slides.normalize);
      const picked = new Set();
      const add = h('button', { class: 'primary', onclick: () => {
        const arr = [...picked].sort((a, b) => a - b).map((i) => slides[i]);
        if (!arr.length) return;
        ov.remove();
        insertSlides(arr, sel + 1);
      } }, '');
      const upd = () => { add.textContent = 'הוסף ' + picked.size + ' שקפים אחרי שקף ' + (sel + 1); add.disabled = !picked.size; };
      const cards = slides.map((s, i) => {
        const card = h('div', { class: 'imp-card', onclick: () => { if (picked.has(i)) picked.delete(i); else picked.add(i); card.classList.toggle('on', picked.has(i)); upd(); } },
          thumbFor(s), h('div', { class: 'cap' }, h('b', {}, i + 1), ' ' + (window.Slides.titleOf(s) || (TYPES[s.type] || {}).label || '')));
        return card;
      });
      const setAll = (on) => { cards.forEach((c, i) => { c.classList.toggle('on', on); on ? picked.add(i) : picked.delete(i); }); upd(); };
      body.replaceChildren(
        h('div', { class: 'imp-bar' }, h('button', { onclick: () => openImport.again() }, '→ חזרה'), h('b', {}, src.title),
          h('button', { onclick: () => setAll(true) }, 'בחר הכול'), h('button', { onclick: () => setAll(false) }, 'נקה'), add),
        h('div', { class: 'imp-grid' }, ...cards));
      upd();
    }
    openImport.again = () => { ov.remove(); openImport(); };
  }

  /* גרירה לסידור מחדש */
  let dragFrom = null, dragMulti = null; // dragMulti: רשימת אינדקסים כשגוררים כמה שקפים ביחד
  const SLIDE_MIME = 'application/x-slide-index';
  function clearMarks() { listEl.querySelectorAll('.drop-before, .drop-after').forEach((e) => e.classList.remove('drop-before', 'drop-after')); }
  function reorder(from, insertAt) {
    if (insertAt > from) insertAt -= 1;
    if (insertAt === from) return;
    const [s] = deck.slides.splice(from, 1);
    deck.slides.splice(insertAt, 0, s);
    sel = insertAt;
    structural();
  }
  // הזזת כמה שקפים נבחרים כגוש אחד לפני המקום insertAt (אינדקס לפני ההוצאה), בלי לשנות את הסדר ביניהם
  function reorderMany(list, insertAt) {
    const set = new Set(list);
    const moved = list.map((i) => deck.slides[i]);
    const before = list.filter((i) => i < insertAt).length;
    const rest = deck.slides.filter((_, i) => !set.has(i));
    const at = insertAt - before;
    rest.splice(at, 0, ...moved);
    if (rest.every((s, i) => s === deck.slides[i])) return;
    deck.slides = rest;
    sel = at;
    snap();
    slSel = moved.length > 1 ? new Set(moved.map((_, k) => at + k)) : new Set();
    renderAll();
  }
  function autoScroll(e) {
    const r = listEl.getBoundingClientRect();
    if (e.clientY < r.top + 50) listEl.scrollTop -= 14;
    else if (e.clientY > r.bottom - 50) listEl.scrollTop += 14;
  }

  function renderList() {
    listEl.replaceChildren(...deck.slides.map((s, i) => {
      const on = i === sel;
      const multi = slSel.size > 1 && slSel.has(i) && !on;
      const row = h('div', { class: 'it' + (on ? ' on' : '') + (multi ? ' multi' : ''), draggable: 'true', title: 'גררו כדי לשנות מקום (גם כמה שקפים נבחרים ביחד). Ctrl+לחיצה או Shift+לחיצה לבחירת כמה שקפים',
        onclick: (e) => {
          if (e.ctrlKey || e.metaKey) { const cur = new Set(slSel.size ? slSel : [sel]); if (cur.has(i)) cur.delete(i); else cur.add(i); slSel = cur; sel = i; }
          else if (e.shiftKey) { const a = Math.min(sel, i), b = Math.max(sel, i); slSel = new Set(Array.from({ length: b - a + 1 }, (_, k) => a + k)); }
          else { slSel = new Set(); sel = i; }
          renderAll();
        } },
        h('b', {}, i + 1),
        h('div', { class: 'tw' }, thumbFor(s),
          h('div', { class: 'tt' }, window.Slides.titleOf(s) || (TYPES[s.type] || {}).label || '')));
      row.addEventListener('dragstart', (e) => {
        dragFrom = i; e.dataTransfer.setData(SLIDE_MIME, String(i)); e.dataTransfer.effectAllowed = 'move';
        dragMulti = slSel.size > 1 && slSel.has(i) && slSel.has(sel) ? slidePick() : null;
        setTimeout(() => { (dragMulti ? [...listEl.children].filter((_, k) => dragMulti.includes(k)) : [row]).forEach((r) => r.classList.add('dragging')); }, 0);
      });
      row.addEventListener('dragend', () => { dragFrom = null; dragMulti = null; clearMarks(); listEl.querySelectorAll('.dragging').forEach((r) => r.classList.remove('dragging')); });
      row.addEventListener('dragover', (e) => {
        if (dragFrom == null) return;
        e.preventDefault(); e.dataTransfer.dropEffect = 'move';
        const r = row.getBoundingClientRect();
        const after = e.clientY > r.top + r.height / 2;
        clearMarks(); row.classList.add(after ? 'drop-after' : 'drop-before');
        autoScroll(e);
      });
      row.addEventListener('drop', (e) => {
        if (dragFrom == null) return;
        e.preventDefault(); e.stopPropagation();
        const r = row.getBoundingClientRect();
        const from = dragFrom, multi = dragMulti; dragFrom = null; dragMulti = null; clearMarks();
        const at = i + (e.clientY > r.top + r.height / 2 ? 1 : 0);
        if (multi) reorderMany(multi, at); else reorder(from, at);
      });
      if (on) {
        const btn = (txt, tip, fn) => h('button', { title: tip, onclick: (e) => { e.stopPropagation(); fn(); } }, txt);
        row.append(h('div', { class: 'ops' }, btn('▲', 'הזז למעלה', () => moveSlide(i, -1)), btn('▼', 'הזז למטה', () => moveSlide(i, 1)), btn('⧉', 'שכפל', () => dupSlide(i)), btn('✕', slSel.size > 1 ? 'מחק את כל השקפים הנבחרים' : 'מחק', () => delSlide(i))));
      }
      return row;
    }));
    const cur = listEl.querySelector('.it.on');
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  }

  /* ---------- תצוגה מקדימה ---------- */
  function renderPreview() {
    stage.replaceChildren();
    const s = deck.slides[sel];
    if (!s) return;
    const el = h('section', { class: 'slide on ' + window.Slides.cls(s) });
    try { window.Slides.render(s).forEach((n) => el.append(n)); } catch (e) { el.append(h('p', {}, 'שגיאה בתצוגה: ' + e.message)); }
    el.querySelectorAll('[data-step]').forEach((e) => { e.classList.add('on'); if (e.dataset.stepoff !== undefined) e.style.opacity = '.35'; });
    el.querySelectorAll('[data-at]').forEach((e) => { e.classList.add('on'); if (e.dataset.off !== undefined) e.style.opacity = '.35'; });
    stage.append(el);
    if (s.type === 'canvas') wireCanvas(el, s);
  }

  /* ---------- שקף חופשי: בחירה, גרירה ושינוי גודל על התצוגה המקדימה ---------- */
  function selectItem(i) {
    if (selItem === i && !multiList()) return;
    setSel([i]); renderPreview(); renderForm();
  }
  /* ---------- חיתוך תמונה ---------- */
  const cropGeom = (it) => {
    const cl = Math.max(0, +it.cl || 0) / 100, cr = Math.max(0, +it.cr || 0) / 100, ct = Math.max(0, +it.ct || 0) / 100, cb = Math.max(0, +it.cb || 0) / 100;
    return { cl, cr, ct, cb, iw: (it.w || 1) / (1 - cl - cr), ih: (it.h || 1) / (1 - ct - cb) };
  };
  /* תמונה בלי חיתוך מוצגת במצב 'cover' (ממלאת את המסגרת וחותכת בשקט). אם מתחילים לחתוך בלי להמיר, התמונה נמתחת למסגרת.
     לכן לפני חיתוך ראשון ממירים את התצוגה לערכי חיתוך מפורשים ששומרים על אותו מראה בדיוק, ללא עיוות */
  function ensureCoverCrop(it) {
    if (it.kind !== 'image' || !it.src || +it.cl || +it.cr || +it.ct || +it.cb) return;
    if ((it.fit || 'cover') !== 'cover') return;
    const idx = deck.slides[sel].items.indexOf(it);
    const im = stage.querySelector('.cv [data-i="' + idx + '"] img');
    if (!im || !im.naturalWidth) return;
    const box = (it.w || 1) / (it.h || 1), nat = im.naturalWidth / im.naturalHeight;
    if (Math.abs(box / nat - 1) < 0.004) return;
    if (box > nat) { const e = 1 - nat / box; it.ct = Math.round(e * 5000) / 100; it.cb = Math.round(e * 5000) / 100; }
    else { const e = 1 - box / nat; it.cl = Math.round(e * 5000) / 100; it.cr = Math.round(e * 5000) / 100; }
  }
  // משנה צד אחד של החיתוך (באחוזים) ומתאים את מסגרת הרכיב כך שקנה המידה של התמונה לא משתנה
  function setCropSide(it, side, pct) {
    ensureCoverCrop(it);
    const g = cropGeom(it);
    const other = { l: g.cr, r: g.cl, t: g.cb, b: g.ct }[side] * 100;
    pct = Math.round(Math.max(0, Math.min(95 - other, pct)) * 100) / 100;
    const cur = { l: g.cl, r: g.cr, t: g.ct, b: g.cb }[side];
    const d = (pct / 100 - cur) * (side === 'l' || side === 'r' ? g.iw : g.ih);
    if (side === 'l') { it.x = Math.round((it.x || 0) + d); it.w = Math.round(it.w - d); it.cl = pct; }
    else if (side === 'r') { it.w = Math.round(it.w - d); it.cr = pct; }
    else if (side === 't') { it.y = Math.round((it.y || 0) + d); it.h = Math.round(it.h - d); it.ct = pct; }
    else { it.h = Math.round(it.h - d); it.cb = pct; }
    ['cl', 'cr', 'ct', 'cb'].forEach((k) => { if (!it[k]) delete it[k]; });
  }
  function cropOverlay(cv, s, it) {
    const g = cropGeom(it);
    const fx = (it.x || 0) - g.cl * g.iw, fy = (it.y || 0) - g.ct * g.ih;
    cv.insertBefore(h('img', { class: 'crop-ghost', src: it.src, draggable: 'false', style: { left: fx + 'px', top: fy + 'px', width: g.iw + 'px', height: g.ih + 'px' } }), cv.firstChild);
    const x0 = it.x || 0, y0 = it.y || 0, w = it.w, hh = it.h;
    const spots = { nw: [x0, y0], n: [x0 + w / 2, y0], ne: [x0 + w, y0], e: [x0 + w, y0 + hh / 2], se: [x0 + w, y0 + hh], s: [x0 + w / 2, y0 + hh], sw: [x0, y0 + hh], w: [x0, y0 + hh / 2] };
    Object.entries(spots).forEach(([dir, [px, py]]) => {
      cv.append(h('i', { class: 'crh crh-' + dir, style: { left: px + 'px', top: py + 'px' }, onpointerdown: (e) => {
        e.preventDefault(); e.stopPropagation();
        const k = cv.getBoundingClientRect().width / 1920 || 1;
        let lx = e.clientX, ly = e.clientY;
        const mv = (ev) => {
          const dx = (ev.clientX - lx) / k, dy = (ev.clientY - ly) / k;
          lx = ev.clientX; ly = ev.clientY;
          const gg = cropGeom(it);
          if (dir.includes('w')) setCropSide(it, 'l', (gg.cl + dx / gg.iw) * 100);
          if (dir.includes('e')) setCropSide(it, 'r', (gg.cr - dx / gg.iw) * 100);
          if (dir.includes('n')) setCropSide(it, 't', (gg.ct + dy / gg.ih) * 100);
          if (dir.includes('s')) setCropSide(it, 'b', (gg.cb - dy / gg.ih) * 100);
          renderPreview();
        };
        const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); snap(); renderForm(); };
        addEventListener('pointermove', mv); addEventListener('pointerup', up);
      } }));
    });
  }
  function cropUI(it) {
    const on = cropI === selItem;
    const num = (side, label) => h('label', { class: 'crf' }, label,
      h('input', { type: 'number', min: 0, max: 95, step: 0.5, value: Math.round(({ l: it.cl, r: it.cr, t: it.ct, b: it.cb }[side] || 0) * 10) / 10, onchange: (e) => {
        setCropSide(it, side, +e.target.value || 0); snap(); renderPreview(); renderForm();
      } }));
    return h('div', { class: 'crop-ui' },
      h('span', { class: 'lbl' }, 'חיתוך שוליים (באחוזים מהתמונה)'),
      h('div', { class: 'crop-btns' },
        h('button', { type: 'button', class: on ? 'primary' : '', title: 'גררו את הידיות כדי למחוק שוליים. Esc או Enter לסיום', onclick: () => { if (!on) ensureCoverCrop(it); cropI = on ? -1 : selItem; renderPreview(); renderForm(); } }, on ? 'סיום חיתוך' : '✂ חיתוך בתצוגה'),
        h('button', { type: 'button', title: 'מחזיר את התמונה המלאה', onclick: () => { ['l', 'r', 't', 'b'].forEach((sd) => setCropSide(it, sd, 0)); snap(); renderPreview(); renderForm(); } }, 'אפס חיתוך')),
      h('div', { class: 'crop-grid' }, num('l', 'שמאל'), num('r', 'ימין'), num('t', 'למעלה'), num('b', 'למטה')));
  }

  function wireCanvas(el, s) {
    const cv = el.querySelector('.cv');
    if (!cv) return;
    cv.querySelectorAll('.ci').forEach((n) => {
      const i = +n.dataset.i;
      n.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        if (n.isContentEditable) { e.stopPropagation(); return; }
        const ae = document.activeElement; if (ae && ae !== document.body && ae.blur) ae.blur(); // שהמקשים (Ctrl+Z) יפעלו על המצגת
        e.preventDefault(); e.stopPropagation();
        const ml = multiList();
        const isSel = ml ? ml.includes(i) : selItem === i;
        // Shift/Ctrl על אובייקט שאינו נבחר מוסיף לבחירה. על אובייקט נבחר: גרירה (עם Shift: אורתוגונלית)
        if ((e.shiftKey || e.ctrlKey || e.metaKey) && !isSel) { toggleSel(i); renderPreview(); renderForm(); return; }
        if (ml && ml.includes(i)) { startGroupDrag(e, s, ml, i); return; } // גרירת כל הנבחרים יחד
        selectItem(i);
        const cur = stage.querySelector('.cv [data-i="' + i + '"]');
        if (cur) startDrag(e, s, i, cur, 'move');
      });
    });
    /* חלונית בחירה: גרירה על רקע השקף. Shift מוסיף לבחירה הקיימת. לחיצה בלבד מבטלת בחירה */
    cv.addEventListener('pointerdown', (e) => {
      if (e.target !== cv || e.button !== 0) return;
      const ae = document.activeElement; if (ae && ae !== document.body && ae.blur) ae.blur();
      e.preventDefault();
      const add = e.shiftKey || e.ctrlKey || e.metaKey;
      const r = cv.getBoundingClientRect(), k = r.width / 1920 || 1;
      const x0 = (e.clientX - r.left) / k, y0 = (e.clientY - r.top) / k;
      const base = add ? (multiList() || (selItem >= 0 ? [selItem] : [])) : [];
      const box = h('div', { class: 'cvm' });
      cv.append(box);
      let moved = false;
      const rectOf = (ev) => {
        const x1 = (ev.clientX - r.left) / k, y1 = (ev.clientY - r.top) / k;
        return { l: Math.min(x0, x1), t: Math.min(y0, y1), r: Math.max(x0, x1), b: Math.max(y0, y1) };
      };
      const hit = (q) => [...cv.querySelectorAll('.ci')].filter((el) => {
        const l = el.offsetLeft, t = el.offsetTop;
        return l < q.r && l + el.offsetWidth > q.l && t < q.b && t + el.offsetHeight > q.t;
      }).map((el) => +el.dataset.i);
      const mv = (ev) => {
        const q = rectOf(ev);
        if (!moved && (q.r - q.l) * k < 4 && (q.b - q.t) * k < 4) return;
        moved = true;
        Object.assign(box.style, { left: q.l + 'px', top: q.t + 'px', width: q.r - q.l + 'px', height: q.b - q.t + 'px' });
        const hs = hit(q);
        cv.querySelectorAll('.ci').forEach((el) => el.classList.toggle('mhit', hs.includes(+el.dataset.i)));
      };
      const up = (ev) => {
        removeEventListener('pointermove', mv); removeEventListener('pointerup', up);
        if (!moved) { box.remove(); if (!add && selItem !== -1) { setSel([]); renderPreview(); renderForm(); } return; }
        const all = [...new Set([...base, ...hit(rectOf(ev))])].sort((a, b) => a - b);
        setSel(all); renderPreview(); renderForm();
      };
      addEventListener('pointermove', mv); addEventListener('pointerup', up);
    });
    cv.addEventListener('dblclick', (e) => {
      const t = e.target.closest && e.target.closest('.ci');
      if (!t) return;
      const i = +t.dataset.i, itm = s.items[i];
      if (!itm || (itm.kind || 'text') !== 'text') return;
      if (selItem !== i || multiList()) { setSel([i]); renderPreview(); renderForm(); }
      editInline(s, i);
    });
    /* קווי עזר */
    (s.guides || []).forEach((g, gi) => {
      const v = g.o === 'v';
      const gn = h('div', { class: 'cvg ' + (v ? 'cvg-v' : 'cvg-h'), title: 'גררו להזזה, גררו אל מחוץ לשקף למחיקה', style: v ? { left: g.p - 6 + 'px' } : { top: g.p - 6 + 'px' } });
      gn.addEventListener('pointerdown', (e) => {
        e.preventDefault(); e.stopPropagation();
        const k = cv.getBoundingClientRect().width / 1920 || 1, r = cv.getBoundingClientRect();
        const mv = (ev) => {
          g.p = Math.round(v ? (ev.clientX - r.left) / k : (ev.clientY - r.top) / k);
          gn.style[v ? 'left' : 'top'] = g.p - 6 + 'px';
        };
        const up = () => {
          removeEventListener('pointermove', mv); removeEventListener('pointerup', up);
          if (g.p < 0 || g.p > (v ? 1920 : 1080)) s.guides.splice(gi, 1);
          snap(); renderPreview(); renderForm();
        };
        addEventListener('pointermove', mv); addEventListener('pointerup', up);
      });
      cv.append(gn);
    });
    const ml = multiList();
    if (ml) {
      // בחירה מרובה: כל הנבחרים מסומנים, ומסגרת מקווקווה מקיפה את הקבוצה
      let L = Infinity, T = Infinity, R = -Infinity, B = -Infinity;
      ml.forEach((i) => {
        const el = cv.querySelector('[data-i="' + i + '"]');
        if (!el) return;
        el.classList.add('sel', 'msel');
        L = Math.min(L, el.offsetLeft); T = Math.min(T, el.offsetTop);
        R = Math.max(R, el.offsetLeft + el.offsetWidth); B = Math.max(B, el.offsetTop + el.offsetHeight);
      });
      if (L < Infinity) cv.append(h('div', { class: 'cvgb', style: { left: L - 8 + 'px', top: T - 8 + 'px', width: R - L + 16 + 'px', height: B - T + 16 + 'px' } }));
    }
    const it = !ml && s.items[selItem];
    const n = it && cv.querySelector('[data-i="' + selItem + '"]');
    if (cropI !== -1 && (cropI !== selItem || !it || it.kind !== 'image' || !it.src)) cropI = -1;
    if (n && cropI === selItem && it.kind === 'image') {
      n.classList.add('sel');
      cropOverlay(cv, s, it);
    } else if (n) {
      n.classList.add('sel');
      if (it.kind === 'image' || it.kind === 'shape') n.append(h('i', { class: 'hd hd-rot', title: 'גרירה: סיבוב. Shift: קפיצות של 15°. לחיצה כפולה: איפוס', onpointerdown: (e) => { e.preventDefault(); e.stopPropagation(); startRotate(e, s, selItem, n); }, ondblclick: (e) => { e.stopPropagation(); it.rot = 0; changed(); renderPreview(); renderForm(); } }));
      ['nw', 'ne', 'sw', 'se'].forEach((pos) => n.append(h('i', { class: 'hd hd-' + pos, title: 'גרירה: שינוי גודל. Shift: שמירה על הפרופורציות. Ctrl: מתיחה חופשית של התמונה (עיוות)', onpointerdown: (e) => { e.preventDefault(); e.stopPropagation(); startDrag(e, s, selItem, n, pos); } })));
      if (it.kind === 'image') ['n', 'e', 's', 'w'].forEach((pos) => n.append(h('i', { class: 'hd hd-' + pos, title: 'גרירה: מתיחת התמונה לצד אחד (עיוות פרופורציות)', onpointerdown: (e) => { e.preventDefault(); e.stopPropagation(); startDrag(e, s, selItem, n, pos); } })));
    }
  }
  /* ---------- סרגל עיצוב טקסט עשיר (משותף לתיבות בשקף ולשדה תוכן השקופית) ---------- */
  // הלחיצות על הכפתורים לא גונבות את המיקוד, כדי שהסימון בטקסט יישמר
  function richBar(n, onInput, cls) {
    const cmd = (c, v) => { n.focus(); document.execCommand('styleWithCSS', false, true); document.execCommand(c, false, v); onInput(); };
    const SW = ['#0A0A0A', '#C00000', '#E8590C', '#B8860B', '#2B8A3E', '#1C7ED6', '#7048E8', '#6A645A'];
    const btn = (label, title, fn, extra) => h('button', { type: 'button', title, class: extra || '', onmousedown: (e) => { e.preventDefault(); fn(); } }, label);
    return h('div', { class: 'rtbar' + (cls ? ' ' + cls : '') },
      btn('B', 'הדגשה (Ctrl+B)', () => cmd('bold'), 'rt-b'),
      btn('U', 'קו תחתון (Ctrl+U)', () => cmd('underline'), 'rt-u'),
      btn('I', 'נטוי (Ctrl+I)', () => cmd('italic'), 'rt-i'),
      h('span', { class: 'rt-sep' }),
      ...SW.map((c) => h('button', { type: 'button', class: 'rt-sw', title: 'צבע טקסט', style: { background: c }, onmousedown: (e) => { e.preventDefault(); cmd('foreColor', c); } })),
      h('span', { class: 'rt-sep' }),
      btn('1.', 'מספור', () => cmd('insertOrderedList')),
      btn('•', 'תבליטים', () => cmd('insertUnorderedList')),
      h('span', { class: 'rt-sep' }),
      btn('נקה', 'ניקוי עיצוב מהטקסט המסומן', () => cmd('removeFormat')));
  }
  // הדבקה כטקסט פשוט, כדי שעיצוב חיצוני לא ייכנס
  function plainPaste(n) {
    n.addEventListener('paste', (e) => {
      e.preventDefault();
      document.execCommand('insertText', false, (e.clipboardData || window.clipboardData).getData('text/plain'));
    });
  }

  /* ---------- עריכת טקסט בתוך התיבה ---------- */
  function editInline(s, i) {
    const n = stage.querySelector('.cv [data-i="' + i + '"]'), it = s.items[i];
    if (!n || n.isContentEditable) return;
    const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const plainToHtml = (t) => String(t || '').split('\n').map(esc).join('<br>');
    let start;
    if (it.html) start = window.Slides.sanitizeRich(it.html);
    else if (it.list) start = '<' + (it.list === 'number' ? 'ol' : 'ul') + '>' + String(it.text || '').split('\n').map((l) => '<li>' + esc(l) + '</li>').join('') + '</' + (it.list === 'number' ? 'ol' : 'ul') + '>';
    else start = plainToHtml(it.text);
    n.classList.add('editing');
    n.innerHTML = start;
    n.style.whiteSpace = 'pre-wrap';
    n.setAttribute('contenteditable', 'true');
    n.focus();
    const r = document.createRange(); r.selectNodeContents(n);
    const sel_ = getSelection(); sel_.removeAllRanges(); sel_.addRange(r);
    const read = () => String(n.innerText || '').replace(/\r/g, '').replace(/\n$/, '');
    const store = () => {
      it.text = read();
      const html = window.Slides.sanitizeRich(n.innerHTML);
      if (/<(b|i|u|span|ol|ul)[\s>]/.test(html)) { it.html = html; it.list = ''; } else delete it.html;
    };
    const bar = richBar(n, () => input());
    plainPaste(n);
    prevBox.append(bar);
    function input() { store(); updateStatus(); clearTimeout(snapT); snapT = setTimeout(snap, 600); }
    n.addEventListener('input', () => { input(); renderForm(); });
    n.addEventListener('keydown', (ev) => { ev.stopPropagation(); if (ev.key === 'Escape') n.blur(); });
    n.addEventListener('blur', () => { bar.remove(); store(); changed(); snap(); renderPreview(); renderForm(); }, { once: true });
  }

  /* ---------- הצמדה לקווי עזר ולאלמנטים ---------- */
  function snapTargets(s, i, cv) {
    const X = [0, 960, 1920], Y = [0, 540, 1080];
    (s.guides || []).forEach((g) => (g.o === 'v' ? X : Y).push(g.p));
    cv.querySelectorAll('.ci').forEach((el) => {
      if ([].concat(i).includes(+el.dataset.i)) return; // i: אינדקס אחד או רשימה (גרירת קבוצה)
      const x = el.offsetLeft, y = el.offsetTop, w = el.offsetWidth, hh = el.offsetHeight;
      X.push(x, x + w / 2, x + w); Y.push(y, y + hh / 2, y + hh);
    });
    return { X, Y };
  }
  const snapDelta = (vals, targets, thr) => {
    let best = null;
    vals.forEach((v) => targets.forEach((t) => { const d = t - v; if (Math.abs(d) <= thr && (best === null || Math.abs(d) < Math.abs(best.d))) best = { d, t }; }));
    return best;
  };
  function showSnap(cv, xs, ys) {
    cv.querySelectorAll('.cvs').forEach((e) => e.remove());
    xs.forEach((p) => cv.append(h('div', { class: 'cvs cvs-v', style: { left: p - 2 + 'px' } })));
    ys.forEach((p) => cv.append(h('div', { class: 'cvs cvs-h', style: { top: p - 2 + 'px' } })));
  }
  /* סיבוב רכיב בגרירת הידית העגולה: הזווית נמדדת סביב מרכז הרכיב. Shift = קפיצות של 15° */
  function startRotate(e, s, i, n) {
    const it = s.items[i];
    const r0 = n.getBoundingClientRect();
    const cx = r0.left + r0.width / 2, cy = r0.top + r0.height / 2;
    let moved = false;
    const move = (ev) => {
      let a = Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180 / Math.PI + 90;
      if (ev.shiftKey) a = Math.round(a / 15) * 15;
      a = Math.round(((a % 360) + 540) % 360 - 180);
      it.rot = a; moved = true;
      n.style.transform = 'rotate(' + a + 'deg)' + (it.flip === 'h' ? ' scaleX(-1)' : '');
      updateStatus();
    };
    const up = () => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', up);
      if (moved) { changed(); snap(); renderForm(); }
    };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  }
  function startDrag(e, s, i, n, mode) {
    const it = s.items[i];
    const cv = stage.querySelector('.cv');
    const k = cv.getBoundingClientRect().width / 1920 || 1;
    const sx = e.clientX, sy = e.clientY;
    const o = { x: it.x || 0, y: it.y || 0, w: it.w || 200, h: it.h || n.offsetHeight || 100 };
    const tg = snapOn ? snapTargets(s, i, cv) : null, thr = 8 / (k * 1.5);
    let moved = false, stretch = false;
    const move = (ev) => {
      let dx = Math.round((ev.clientX - sx) / k), dy = Math.round((ev.clientY - sy) / k);
      if (!dx && !dy && !moved) return;
      moved = true;
      if (mode === 'move' && ev.shiftKey) { if (Math.abs(dx) >= Math.abs(dy)) dy = 0; else dx = 0; }
      const free = ev.altKey || !tg;
      let hx = [], hy = [];
      if (mode === 'move') {
        it.x = o.x + dx; it.y = o.y + dy;
        if (!free) {
          const w = it.w || o.w, hh = it.h || o.h;
          const a = snapDelta([it.x, it.x + w / 2, it.x + w], tg.X, thr), b = snapDelta([it.y, it.y + hh / 2, it.y + hh], tg.Y, thr);
          if (a) { it.x += a.d; hx.push(a.t); }
          if (b) { it.y += b.d; hy.push(b.t); }
        }
      } else {
        let L = o.x, T = o.y, R = o.x + o.w, B = o.y + o.h;
        if (mode.includes('e')) R += dx;
        if (mode.includes('w')) L += dx;
        if (mode.includes('s')) B += dy;
        if (mode.includes('n')) T += dy;
        // Shift בשינוי גודל: שומר על הפרופורציות של המסגרת (הפינה הנגדית נשארת במקומה); בלי הצמדה
        const keep = ev.shiftKey && o.w > 0 && o.h > 0 && mode.length === 2;
        if (it.kind === 'image' && (ev.ctrlKey || ev.metaKey)) { stretch = true; const im = n.querySelector('img'); if (im && !(+it.cl || +it.cr || +it.ct || +it.cb)) im.style.objectFit = 'fill'; }
        if (keep) {
          const f = Math.max(Math.max(40, R - L) / o.w, Math.max(24, B - T) / o.h);
          const nw = o.w * f, nh = o.h * f;
          if (mode.includes('w')) L = R - nw; else R = L + nw;
          if (mode.includes('n')) T = B - nh; else B = T + nh;
        }
        if (!free && !keep) {
          if (mode.includes('e')) { const a = snapDelta([R], tg.X, thr); if (a) { R += a.d; hx.push(a.t); } }
          if (mode.includes('w')) { const a = snapDelta([L], tg.X, thr); if (a) { L += a.d; hx.push(a.t); } }
          if (mode.includes('s')) { const a = snapDelta([B], tg.Y, thr); if (a) { B += a.d; hy.push(a.t); } }
          if (mode.includes('n')) { const a = snapDelta([T], tg.Y, thr); if (a) { T += a.d; hy.push(a.t); } }
        }
        it.w = Math.max(40, Math.round(R - L)); it.h = Math.max(24, Math.round(B - T));
        it.x = mode.includes('w') ? Math.round(R - it.w) : Math.round(L); it.y = mode.includes('n') ? Math.round(B - it.h) : Math.round(T);
      }
      it.x = Math.round(it.x); it.y = Math.round(it.y);
      showSnap(cv, hx, hy);
      n.style.left = it.x + 'px'; n.style.top = it.y + 'px'; n.style.width = it.w + 'px'; n.style.height = it.h ? it.h + 'px' : 'auto';
      updateStatus();
    };
    const up = () => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', up);
      cv.querySelectorAll('.cvs').forEach((x) => x.remove());
      if (moved) {
        if (mode !== 'move') {
          if (stretch) { if (!(+it.cl || +it.cr || +it.ct || +it.cb)) it.fit = 'fill'; renderPreview(); }
          else fixCropAspect(it, n);
        }
        changed(); snap(); renderForm();
      }
    };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  }
  /* תמונה חתוכה (cl/cr/ct/cb) נמתחת כשמשנים את יחס המסגרת. אחרי שינוי גודל מתאימים את החיתוך כך שהאזור הנראה ישמור על יחס המסגרת (בלי עיוות) */
  function fixCropAspect(it, n) {
    if (it.kind !== 'image' || !it.src) return;
    const cl = (+it.cl || 0) / 100, cr = (+it.cr || 0) / 100, ct = (+it.ct || 0) / 100, cb = (+it.cb || 0) / 100;
    if (!(cl || cr || ct || cb) || cl + cr >= 0.95 || ct + cb >= 0.95) return;
    const im = n && n.querySelector('img');
    if (!im || !im.naturalWidth) return;
    const nw = im.naturalWidth, nh = im.naturalHeight, box = (it.w || 1) / (it.h || 1);
    const shown = nw * (1 - cl - cr) / (nh * (1 - ct - cb));
    if (Math.abs(box / shown - 1) < 0.004) return;
    let L = cl, R = cr, T = ct, B = cb;
    if (box > shown) { const extra = (1 - ct - cb) - nw * (1 - cl - cr) / (nh * box); T += extra / 2; B += extra / 2; }
    else { const extra = (1 - cl - cr) - box * nh * (1 - ct - cb) / nw; L += extra / 2; R += extra / 2; }
    [['cl', L], ['cr', R], ['ct', T], ['cb', B]].forEach(([k, v]) => { if (v > 1e-4) it[k] = Math.round(v * 10000) / 100; else delete it[k]; });
    renderPreview();
  }
  /* גרירת קבוצת רכיבים נבחרים. לחיצה בלי תנועה משאירה רק את הרכיב שנלחץ */
  function startGroupDrag(e, s, list, pi) {
    const cv = stage.querySelector('.cv');
    const k = cv.getBoundingClientRect().width / 1920 || 1;
    const sx = e.clientX, sy = e.clientY;
    const o = list.map((i) => ({ i, x: s.items[i].x || 0, y: s.items[i].y || 0 }));
    // הצמדה וקווי עזר גם לגרירת קבוצה: מסגרת הקבוצה כולה (קצוות ומרכז) מוצמדת ליעדים
    let gL = Infinity, gT = Infinity, gR = -Infinity, gB = -Infinity;
    list.forEach((i) => {
      const el = cv.querySelector('[data-i="' + i + '"]');
      if (!el) return;
      gL = Math.min(gL, el.offsetLeft); gT = Math.min(gT, el.offsetTop);
      gR = Math.max(gR, el.offsetLeft + el.offsetWidth); gB = Math.max(gB, el.offsetTop + el.offsetHeight);
    });
    const tg = snapOn && gL < Infinity ? snapTargets(s, list, cv) : null, thr = 8 / (k * 1.5);
    let moved = false;
    const mv = (ev) => {
      let dx = Math.round((ev.clientX - sx) / k), dy = Math.round((ev.clientY - sy) / k);
      if (!dx && !dy && !moved) return;
      if (ev.shiftKey) { if (Math.abs(dx) >= Math.abs(dy)) dy = 0; else dx = 0; }
      if (!moved) { moved = true; cv.querySelectorAll('.cvgb').forEach((x) => x.remove()); }
      const hx = [], hy = [];
      if (tg && !ev.altKey) {
        const a = snapDelta([gL + dx, (gL + gR) / 2 + dx, gR + dx], tg.X, thr), b = snapDelta([gT + dy, (gT + gB) / 2 + dy, gB + dy], tg.Y, thr);
        if (a) { dx += Math.round(a.d); hx.push(a.t); }
        if (b) { dy += Math.round(b.d); hy.push(b.t); }
      }
      showSnap(cv, hx, hy);
      o.forEach((p) => {
        const it = s.items[p.i];
        it.x = p.x + dx; it.y = p.y + dy;
        const el = cv.querySelector('[data-i="' + p.i + '"]');
        if (el) { el.style.left = it.x + 'px'; el.style.top = it.y + 'px'; }
      });
      updateStatus();
    };
    const up = () => {
      removeEventListener('pointermove', mv); removeEventListener('pointerup', up);
      cv.querySelectorAll('.cvs').forEach((x) => x.remove());
      if (moved) { changed(); snap(); renderPreview(); renderForm(); }
      else { setSel([pi]); renderPreview(); renderForm(); }
    };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  }
  const ITEM_POS = [{ k: 'x', t: 'num', label: 'x' }, { k: 'y', t: 'num', label: 'y' }, { k: 'w', t: 'num', label: 'רוחב' }, { k: 'h', t: 'num', label: 'גובה' }];
  const ITEM_FIELDS = {
    text: [
      { k: 'text', t: 'long', rows: 4, label: 'טקסט (כל שורה בשורה נפרדת; עריכה כאן מאפסת עיצוב מקומי. לעיצוב: לחיצה כפולה על הטקסט בשקף)' },
      { k: 'size', t: 'num', label: 'גודל' },
      { k: 'color', t: 'color', label: 'צבע' },
      { k: 'bold', t: 'select', label: 'עובי', opts: [['', 'רגיל'], ['1', 'מודגש']] },
      { k: 'align', t: 'select', label: 'יישור', opts: [['right', 'ימין'], ['center', 'מרכז'], ['left', 'שמאל']] },
      { k: 'font', t: 'select', label: 'גופן', opts: [['he', 'Heebo'], ['arial', 'Arial'], ['serif', 'Georgia']] },
      { k: 'list', t: 'select', label: 'רשימה', opts: [['', 'ללא'], ['bullet', 'תבליטים'], ['number', 'מספור']] },
      { k: 'lh', t: 'num', label: 'גובה שורה (למשל 1.25)' },
      { k: 'valign', t: 'select', label: 'יישור אנכי', opts: [['', 'למעלה'], ['middle', 'אמצע'], ['bottom', 'למטה']] },
      { k: 'dir', t: 'select', label: 'כיוון הטקסט', opts: [['', 'אוטומטי'], ['rtl', 'מימין לשמאל'], ['ltr', 'משמאל לימין']] },
      { k: 'link', t: 'text', label: 'קישור (לא חובה)' },
    ],
    image: [
      { k: 'src', t: 'image', label: 'תמונה' },
      { k: 'fit', t: 'select', label: 'התאמה', opts: [['cover', 'למלא (חיתוך)'], ['contain', 'להציג שלמה'], ['fill', 'למתוח (עיוות פרופורציות)']] },
      { k: 'bg', t: 'color', label: 'רקע (לא חובה)' },
      { k: 'alt', t: 'text', label: 'תיאור התמונה' },
      { k: 'rot', t: 'num', label: 'סיבוב (מעלות; גם בידית העגולה מעל התמונה, Shift = קפיצות של 15°)' },
      { k: 'flip', t: 'select', label: 'היפוך', opts: [['', 'ללא'], ['h', 'אופקי']] },
    ],
    shape: [
      { k: 'fill', t: 'color', label: 'צבע מילוי' },
      { k: 'stroke', t: 'color', label: 'צבע קו' },
      { k: 'sw', t: 'num', label: 'עובי קו' },
      { k: 'flip', t: 'select', label: 'היפוך', opts: [['', 'ללא'], ['h', 'אופקי']] },
      { k: 'rot', t: 'num', label: 'סיבוב (מעלות)' },
    ],
    gate: [
      { k: 'part', t: 'select', label: 'חלק', opts: [['circuit', 'סרטוט השער והמתגים'], ['table', 'טבלת אמת'], ['rule', 'שורת הכלל'], ['buttons', 'כפתורי בחירת שער']] },
      { k: 'gate', t: 'select', label: 'שער התחלתי (נקבע לפי החלק הראשון)', opts: [['and', 'AND'], ['or', 'OR'], ['xor', 'XOR'], ['not', 'NOT']] },
      { k: 'size', t: 'num', label: 'גודל טקסט (טבלה, כלל, כפתורים)' },
    ],
    table: [
      { k: 'rows', t: 'long', rows: 6, label: 'שורות (תאים מופרדים ב-|)' },
      { k: 'colw', t: 'text', label: 'רוחב עמודות באחוזים (למשל 78,22)' },
      { k: 'header', t: 'select', label: 'שורה ראשונה', opts: [['yes', 'כותרת'], ['no', 'רגילה']] },
      { k: 'size', t: 'num', label: 'גודל' },
      { k: 'color', t: 'color', label: 'צבע' },
    ],
  };
  const itemName = (it) => {
    if (it.kind === 'image') return '🖼 ' + (it.alt || (it.src || '').split('/').pop() || 'תמונה');
    if (it.kind === 'table') return '▦ טבלה';
    if (it.kind === 'gate') return '⚡ ' + ({ circuit: 'שער: סרטוט', table: 'שער: טבלת אמת', rule: 'שער: שורת הכלל', buttons: 'שער: כפתורים' }[it.part || 'circuit']);
    if (it.kind === 'shape') return '➜ ' + ({ arrow: 'חץ', line: 'קו', path: 'עקומה' }[it.shape] || 'צורה');
    return 'T ' + String(it.text || '').split('\n')[0].slice(0, 28);
  };
  function addItem(kind) {
    const s = deck.slides[sel];
    const base = { text: { kind: 'text', text: 'טקסט חדש', x: 480, y: 420, w: 960, h: 120, size: 56, bold: '', color: '#0A0A0A', align: 'right', font: 'he', lh: 1.25, list: '', link: '' },
      image: { kind: 'image', src: '', alt: '', fit: 'contain', bg: '', x: 560, y: 240, w: 800, h: 600 },
      shape: { kind: 'shape', shape: 'arrow', fill: '#C00000', stroke: '', sw: 0, flip: 'h', rot: 0, x: 800, y: 480, w: 200, h: 100 },
      table: { kind: 'table', rows: 'כותרת א | כותרת ב\nתא | תא\nתא | תא', colw: '50,50', header: 'yes', size: 36, color: '#0A0A0A', x: 240, y: 300, w: 1440, h: 300 } }[kind];
    if (kind === 'gate') { // שער שלם = ארבעה רכיבים נפרדים עם מצב משותף
      const G = (part, x, y, w, h, size) => ({ kind: 'gate', part, gate: 'and', size, x, y, w, h });
      const n0 = s.items.length;
      s.items.push(G('circuit', 340, 300, 640, 292), G('table', 1100, 280, 460, 330, 36), G('rule', 360, 650, 1200, 60, 40), G('buttons', 560, 750, 800, 80, 30));
      setSel([n0, n0 + 1, n0 + 2, n0 + 3]); structural(); return;
    }
    s.items.push(clone(base)); setSel([s.items.length - 1]); structural();
  }
  const mvItem = (d) => {
    const a = deck.slides[sel].items, j = selItem + d;
    if (j < 0 || j >= a.length) return;
    [a[selItem], a[j]] = [a[j], a[selItem]]; setSel([j]); structural();
  };
  function renderCanvasForm(s, body) {
    s.items = s.items || [];
    body.append(
      wrapField({ label: 'רקע השקף' }, h('input', { type: 'color', value: s.bg || '#FFFFFF', oninput: (e) => { s.bg = e.target.value; changed(); } })),
      h('div', { class: 'cvbar' },
        h('button', { type: 'button', title: 'קו עזר אנכי (גררו להזזה; מחוץ לשקף = מחיקה)', onclick: () => addGuide('v') }, '+ קו עזר אנכי'),
        h('button', { type: 'button', title: 'קו עזר אופקי', onclick: () => addGuide('h') }, '+ קו עזר אופקי'),
        (s.guides || []).length ? h('button', { type: 'button', onclick: () => { s.guides = []; structural(); } }, 'נקה קווים') : null,
        h('label', { class: 'cvsnap', title: 'הצמדה לקווי עזר, לקצוות ולמרכז של רכיבים אחרים (Alt בזמן גרירה מבטל זמנית)' },
          h('input', { type: 'checkbox', checked: snapOn, onchange: (e) => { snapOn = e.target.checked; try { localStorage.setItem('edSnap', snapOn ? '1' : '0'); } catch (_) {} } }), ' הצמדה')),
      h('div', { class: 'cvbar' },
        h('button', { class: 'primary', type: 'button', onclick: () => addItem('text') }, '+ טקסט'),
        h('button', { class: 'primary', type: 'button', onclick: () => addItem('image') }, '+ תמונה'),
        h('button', { class: 'primary', type: 'button', onclick: () => addItem('table') }, '+ טבלה'),
        h('button', { class: 'primary', type: 'button', onclick: () => addItem('shape') }, '+ חץ'),
        h('button', { class: 'primary', type: 'button', onclick: () => addItem('gate') }, '+ שער לוגי')),
      h('div', { class: 'cvlist' }, s.items.map((it, i) =>
        h('button', { type: 'button', class: 'cvb' + ((multiList() ? multiList().includes(i) : i === selItem) ? ' on' : ''), title: 'Shift + לחיצה: הוספה לבחירה', onclick: (e) => { if (e.shiftKey || e.ctrlKey || e.metaKey) toggleSel(i); else setSel([i]); renderPreview(); renderForm(); } }, itemName(it)))));
    const mlist = multiList();
    if (mlist) { renderGroupForm(s, body, mlist); return; }
    const it = s.items[selItem];
    if (!it) { body.append(h('p', { class: 'ed-hint' }, 'לחצו על רכיב בתצוגה המקדימה כדי לערוך אותו: גרירה מזיזה, פינות משנות גודל, חיצים מזיזים בעדינות, Delete מוחק.')); return; }
    body.append(
      h('div', { class: 'cvbar' },
        h('button', { type: 'button', title: 'קדימה', onclick: () => mvItem(1) }, '▲ קדימה'),
        h('button', { type: 'button', title: 'אחורה', onclick: () => mvItem(-1) }, '▼ אחורה'),
        h('button', { type: 'button', onclick: dupItem }, 'שכפל'),
        h('button', { type: 'button', onclick: delItem }, 'מחק')));
    const box = h('div', { class: 'ed-fields' });
    buildFields(ITEM_FIELDS[it.kind] || ITEM_FIELDS.text, it, box, it);
    if (it.kind === 'image' && it.src) box.append(cropUI(it));
    if (it.kind === 'image') {
      const turn = (dg) => { it.rot = dg === null ? 0 : (((Number(it.rot) || 0) + dg) % 360 + 360) % 360; if (it.rot > 180) it.rot -= 360; changed(); renderPreview(); renderForm(); };
      box.append(h('div', { class: 'cvbar' },
        h('button', { type: 'button', title: 'סיבוב ב-90° נגד כיוון השעון', onclick: () => turn(-90) }, '↺ 90°'),
        h('button', { type: 'button', title: 'סיבוב ב-90° עם כיוון השעון', onclick: () => turn(90) }, '↻ 90°'),
        h('button', { type: 'button', title: 'ביטול הסיבוב', onclick: () => turn(null) }, 'איפוס סיבוב')));
    }
    const pos = h('div', { class: 'cvpos' });
    buildFields(ITEM_POS, it, pos, it);
    body.append(box, h('span', { class: 'lbl' }, 'מיקום וגודל'), pos);
  }
  let snapOn = true;
  try { snapOn = localStorage.getItem('edSnap') !== '0'; } catch (_) {}
  function addGuide(o) {
    const s = deck.slides[sel];
    (s.guides = s.guides || []).push({ o, p: o === 'v' ? 960 : 540 });
    structural();
  }
  const selIdx = (s) => multiList() || (s.items[selItem] ? [selItem] : []);
  function dupItem() {
    const s = deck.slides[sel], list = selIdx(s), fresh = [];
    if (!list.length) return;
    list.forEach((i) => {
      const it = clone(s.items[i]);
      it.x = (it.x || 0) + 40; it.y = (it.y || 0) + 40;
      s.items.push(it); fresh.push(s.items.length - 1);
    });
    setSel(fresh); structural();
  }
  /* העתקה והדבקה של רכיבים בין שקפים (Ctrl+C / Ctrl+X / Ctrl+V). נשמר גם ב-localStorage, כך שעובד בין מצגות */
  const CLIP_KEY = 'slides-editor-clip';
  let clip = null;
  function copyItems(cut) {
    const s = deck.slides[sel], list = selIdx(s);
    if (!list.length) return;
    clip = { from: sel, items: list.slice().sort((a, b) => a - b).map((i) => clone(s.items[i])) };
    try { localStorage.setItem(CLIP_KEY, JSON.stringify(clip)); localStorage.removeItem(SLIDE_CLIP_KEY); } catch (_) {}
    try { navigator.clipboard.writeText(CLIP_MARK).catch(() => {}); } catch (_) {} // מחליף תמונה ישנה בלוח, כדי שההדבקה הבאה תהיה של הרכיבים
    if (cut) delItem();
  }
  // טקסט שהועתק מבחוץ (Ctrl+C) והודבק בשקף: נוצר ממנו רכיב טקסט חדש באמצע השקף
  function pasteText(text) {
    const s = deck.slides[sel];
    text = String(text).replace(/\r\n?/g, '\n').replace(/\s+$/, '').slice(0, 8000);
    const he = /[\u0590-\u05FF]/.test(text), size = 48, w = 1200;
    const per = Math.max(10, Math.floor(w / (size * 0.5)));
    const lines = text.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / per)), 0);
    const hh = Math.min(1000, Math.round(lines * size * 1.25 + 24));
    s.items = s.items || [];
    s.items.push({ kind: 'text', text, x: (1920 - w) / 2, y: Math.max(40, Math.round((1080 - hh) / 2)), w, h: hh, size, bold: '', color: '#0A0A0A',
      align: he ? 'right' : 'left', font: 'he', lh: 1.25, list: '', link: '', dir: he ? 'rtl' : 'ltr' });
    setSel([s.items.length - 1]); structural();
  }
  function pasteItems() {
    const s = deck.slides[sel];
    if (!s || s.type !== 'canvas') return;
    let c = clip;
    if (!c) { try { c = JSON.parse(localStorage.getItem(CLIP_KEY) || 'null'); } catch (_) {} if (c) clip = c; }
    if (!c || !c.items || !c.items.length) return;
    if (c.from === sel) c.n = (c.n || 0) + 1; else c.n = 0;
    const off = 40 * c.n; // באותו שקף: הזזה קלה בכל הדבקה, כדי שלא יסתיר את המקור
    const fresh = [];
    c.items.forEach((src) => {
      const it = clone(src);
      it.x = (it.x || 0) + off; it.y = (it.y || 0) + off;
      s.items.push(it); fresh.push(s.items.length - 1);
    });
    setSel(fresh); structural();
  }
  function delItem() {
    const s = deck.slides[sel], list = selIdx(s);
    if (!list.length) return;
    list.slice().sort((a, b) => b - a).forEach((i) => s.items.splice(i, 1));
    setSel([]); structural();
  }
  /* סדר שכבות לקבוצה: לחזית או לאחור, ושמירת הסדר היחסי */
  function groupOrder(front) {
    const s = deck.slides[sel], ml = multiList();
    if (!ml) return;
    const pick = new Set(ml), picked = ml.map((i) => s.items[i]), rest = s.items.filter((_, i) => !pick.has(i));
    s.items = front ? rest.concat(picked) : picked.concat(rest);
    const base = front ? rest.length : 0;
    setSel(picked.map((_, j) => base + j)); structural();
  }
  /* יישור ופיזור של הנבחרים */
  function groupGeom(s, ml) {
    return ml.map((i) => {
      const it = s.items[i], el = stage.querySelector('.cv [data-i="' + i + '"]');
      return { it, x: it.x || 0, y: it.y || 0, w: it.w || (el ? el.offsetWidth : 100), h: it.h || (el ? el.offsetHeight : 100) };
    });
  }
  function groupAlign(mode) {
    const s = deck.slides[sel], ml = multiList();
    if (!ml) return;
    const g = groupGeom(s, ml);
    const L = Math.min(...g.map((p) => p.x)), T = Math.min(...g.map((p) => p.y));
    const R = Math.max(...g.map((p) => p.x + p.w)), B = Math.max(...g.map((p) => p.y + p.h));
    g.forEach((p) => {
      if (mode === 'l') p.it.x = L;
      else if (mode === 'r') p.it.x = R - p.w;
      else if (mode === 'cx') p.it.x = Math.round((L + R) / 2 - p.w / 2);
      else if (mode === 't') p.it.y = T;
      else if (mode === 'b') p.it.y = B - p.h;
      else if (mode === 'cy') p.it.y = Math.round((T + B) / 2 - p.h / 2);
    });
    changed(); snap(); renderPreview(); renderForm();
  }
  function groupDistribute(axis) {
    const s = deck.slides[sel], ml = multiList();
    if (!ml || ml.length < 3) return;
    const g = groupGeom(s, ml).sort((a, b) => (axis === 'x' ? a.x - b.x : a.y - b.y));
    const pos = axis === 'x' ? 'x' : 'y', len = axis === 'x' ? 'w' : 'h';
    const first = g[0], last = g[g.length - 1];
    const span = last[pos] + last[len] - first[pos];
    const gap = (span - g.reduce((t, p) => t + p[len], 0)) / (g.length - 1);
    let cur = first[pos];
    g.forEach((p) => { p.it[pos] = Math.round(cur); cur += p[len] + gap; });
    changed(); snap(); renderPreview(); renderForm();
  }
  /* טופס לבחירה מרובה */
  function renderGroupForm(s, body, ml) {
    const bt = (label, title, fn) => h('button', { type: 'button', title, onclick: fn }, label);
    body.append(
      h('p', { class: 'ed-hint' }, 'נבחרו ' + ml.length + ' רכיבים. Shift + לחיצה מוסיף או מסיר רכיב, גרירה על הרקע בוחרת בחלונית, Ctrl+A בוחר הכול. גרירה מזיזה את כולם.'),
      h('div', { class: 'cvbar' },
        bt('▲ לחזית', 'כל הנבחרים לחזית', () => groupOrder(true)),
        bt('▼ לאחור', 'כל הנבחרים אחורה', () => groupOrder(false)),
        bt('שכפל', 'Ctrl+D', dupItem),
        bt('מחק', 'Delete', delItem)),
      h('span', { class: 'lbl' }, 'יישור'),
      h('div', { class: 'cvbar' },
        bt('⇤ שמאל', 'יישור לקצה השמאלי', () => groupAlign('l')),
        bt('⇔ מרכז', 'מרכז אופקי', () => groupAlign('cx')),
        bt('⇥ ימין', 'יישור לקצה הימני', () => groupAlign('r'))),
      h('div', { class: 'cvbar' },
        bt('⤒ למעלה', 'יישור לקצה העליון', () => groupAlign('t')),
        bt('⇕ אמצע', 'מרכז אנכי', () => groupAlign('cy')),
        bt('⤓ למטה', 'יישור לקצה התחתון', () => groupAlign('b'))),
      ml.length >= 3 ? h('div', { class: 'cvbar' },
        bt('פזר אופקית', 'מרווחים שווים בין הרכיבים', () => groupDistribute('x')),
        bt('פזר אנכית', 'מרווחים שווים בין הרכיבים', () => groupDistribute('y'))) : null);
    const texts = ml.map((i) => s.items[i]).filter((it) => (it.kind || 'text') === 'text');
    if (texts.length) {
      // מאפייני טקסט משותפים: כל שינוי חל על כל רכיבי הטקסט שנבחרו
      const proxy = new Proxy({}, { get: (_, k) => texts[0][k], set: (_, k, v) => { texts.forEach((t) => { t[k] = v; }); return true; } });
      const box = h('div', { class: 'ed-fields' });
      buildFields(ITEM_FIELDS.text.filter((f) => ['size', 'color', 'bold', 'align', 'font'].includes(f.k)), proxy, box, proxy);
      body.append(h('span', { class: 'lbl' }, 'עיצוב טקסט משותף (' + texts.length + ' תיבות)'), box);
    }
  }
  function fit() {
    const r = prevBox.getBoundingClientRect();
    const k = Math.max(0.1, Math.min((r.width - 32) / 1280, (r.height - 32) / 720));
    pv.style.width = 1280 * k + 'px'; pv.style.height = 720 * k + 'px';
    stage.style.transform = 'scale(' + k + ')';
  }
  addEventListener('resize', fit);

  /* ---------- טופס עריכה ---------- */
  const blankOf = (f) => (f.t === 'select' ? ((f.opts || [])[0] || [''])[0] : f.t === 'num' ? 0 : f.t === 'strings' || f.t === 'list' ? [] : '');
  const blankItem = (fields) => Object.fromEntries(fields.map((f) => [f.k, blankOf(f)]));

  function wrapField(f, control) {
    return h('label', { class: 'fld' }, h('span', { class: 'lbl' }, f.label), control, f.help ? h('span', { class: 'help' }, f.help) : null);
  }

  function imageField(f, obj) {
    const input = h('input', { type: 'text', value: obj[f.k] || '', placeholder: 'נתיב לתמונה (או Ctrl+V להדבקה)', oninput: (e) => { obj[f.k] = e.target.value; changed(); thumb(); } });
    const file = h('input', { type: 'file', accept: 'image/*', multiple: true, hidden: true, onchange: async (e) => { const fl = [...e.target.files]; e.target.value = ''; if (fl.length) place(await uploadAll(fl), slot); } });
    const prev = h('div', { class: 'thumb' });
    const set = (p) => { if (obj.kind === 'image' && f.k === 'src' && obj[f.k] !== p) { ['cl', 'cr', 'ct', 'cb', 'fit'].forEach((k) => { delete obj[k]; }); } obj[f.k] = p; input.value = p; thumb(); changed(); snap(); renderPreview(); };
    function thumb() {
      const v = obj[f.k] || '';
      prev.replaceChildren(v && !v.startsWith('builtin:') ? h('img', { src: v, alt: '' }) : h('span', {}, v ? 'איור דוגמה' : 'לחצו כאן ואז Ctrl+V, או גררו תמונה'));
    }
    thumb();
    const box = h('div', { class: 'fld img', tabindex: 0 },
      h('span', { class: 'lbl' }, f.label), prev, input,
      h('div', { class: 'btns' },
        h('button', { type: 'button', onclick: () => file.click() }, 'בחר תמונה…'),
        h('button', { type: 'button', onclick: () => set('') }, 'הסר'), file));
    const slot = { label: f.label, box, get: () => obj[f.k], set };
    imgSlots.push(slot);
    box.addEventListener('focusin', () => { activeSlot = slot; });
    box.addEventListener('click', () => { activeSlot = slot; });
    box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('drop'); });
    box.addEventListener('dragleave', () => box.classList.remove('drop'));
    box.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); box.classList.remove('drop'); dragDepth = 0; document.body.classList.remove('dragging'); dropped(e.dataTransfer, slot); });
    return box;
  }

  /* ---------- הדבקה וגרירה של תמונות ---------- */
  let imgSlots = [], activeSlot = null;
  const toastEl = h('div', { class: 'toast' });
  const dropHint = h('div', { class: 'drop-hint' }, 'שחררו כדי להוסיף את התמונה');
  document.body.append(toastEl, dropHint);
  let toastT;
  function toast(msg) { toastEl.textContent = msg; toastEl.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove('on'), 3200); }

  const extOf = (f) => ({ 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp', 'image/svg+xml': '.svg' }[f.type] || '');
  async function uploadAll(files) {
    const out = [];
    for (const f of files) {
      toast('מעלה תמונה…');
      const named = /\.(png|jpe?g|gif|webp|svg)$/i.test(f.name) ? f : new File([f], 'pasted' + extOf(f), { type: f.type });
      const p = await upload(named);
      if (p) out.push(p);
    }
    return out;
  }

  // נתונים שחייבים להיקרא מיד באירוע (אחרי await הם נמחקים)
  function grab(dt) {
    const files = [...(dt.files || [])].filter((f) => f.type.startsWith('image/'));
    [...(dt.items || [])].forEach((i) => { if (i.kind === 'file' && i.type.startsWith('image/')) { const f = i.getAsFile(); if (f && !files.includes(f) && !files.some((x) => x.size === f.size && x.type === f.type)) files.push(f); } });
    let url = '';
    if (!files.length) {
      const uri = (dt.getData('text/uri-list') || '').split(/\r?\n/).find((l) => l && !l.startsWith('#'));
      const html = dt.getData('text/html') || '';
      const m = html.match(/<img[^>]+src=["']([^"']+)["']/i);
      const txt = (dt.getData('text/plain') || '').trim();
      url = (m && m[1]) || uri || (/^https?:\/\/\S+$/.test(txt) ? txt : '');
    }
    return { files, url };
  }
  async function fromUrl(url) {
    if (url.startsWith('data:image/')) {
      const blob = await (await fetch(url)).blob();
      return uploadAll([new File([blob], 'dropped' + extOf(blob), { type: blob.type })]);
    }
    if (!/^https?:\/\//i.test(url)) return [];
    if (!serverOk) { alert('הורדת תמונה מכתובת עובדת רק דרך edit.bat'); return []; }
    toast('מוריד תמונה…');
    try {
      const r = await api('/api/fetch-image', { method: 'POST', body: JSON.stringify({ url }) });
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j.error || r.status);
      return [j.path];
    } catch (e) {
      alert('לא הצלחתי להוריד את התמונה (' + e.message + '). אפשר לשמור אותה כקובץ ולגרור את הקובץ, או להעתיק את התמונה עצמה ולהדביק.');
      return [];
    }
  }
  const hasPayload = (dt) => !!dt && (dt.types.includes('Files') || dt.types.includes('text/uri-list') || dt.types.includes('text/html'));

  // מכניס תמונות: לשדה שנבחר, אחרת לשדה ריק בשקף, ואם אין שדה תמונה פותח שקף תמונה חדש
  function place(paths, hint, xFrac) {
    if (!paths.length) return;
    const cur = deck.slides[sel];
    if (!hint && cur && cur.type === 'image') return addToImageSlide(cur, paths);
    if (!hint && cur && cur.type === 'canvas') {
      const sit = (cur.items || [])[selItem];
      if (!sit || sit.kind !== 'image') { // אין תמונה נבחרת: כל תמונה הופכת לרכיב חדש
        paths.forEach((p, j) => cur.items.push({ kind: 'image', src: p, alt: '', fit: 'contain', bg: '', x: 460 + j * 40, y: 180 + j * 40, w: 1000, h: 700 }));
        selItem = cur.items.length - 1; structural();
        return toast(paths.length > 1 ? 'נוספו ' + paths.length + ' תמונות לשקף' : 'התמונה נוספה לשקף');
      }
    }
    const rest = paths.slice();
    let slot = hint || null;
    if (!slot && xFrac != null && imgSlots.length === 2) slot = imgSlots[xFrac < 0.5 ? 0 : 1];
    if (!slot) slot = (activeSlot && imgSlots.includes(activeSlot)) ? activeSlot : (imgSlots.find((s) => !s.get()) || imgSlots[0]);
    if (slot) { slot.set(rest.shift()); toast('התמונה הוכנסה: ' + slot.label); }
    if (rest.length) newImageSlides(rest);
  }
  // שקף תמונות: ממלאים משבצות ריקות, והשאר מתווספות כתמונות חדשות באותו שקף
  function addToImageSlide(s, paths) {
    const rest = paths.slice();
    s.items = s.items || [];
    s.items.forEach((it) => { if (!it.src && rest.length) it.src = rest.shift(); });
    rest.forEach((p) => s.items.push({ src: p, caption: '', fit: '' }));
    structural();
    toast(paths.length > 1 ? 'נוספו ' + paths.length + ' תמונות לשקף' : 'התמונה נוספה לשקף');
  }
  // כמה תמונות יחד נכנסות לשקף תמונות אחד (רשת)
  function newImageSlides(paths) {
    const s = TYPES.image.blank();
    s.items = paths.map((p) => ({ src: p, caption: '', fit: '' }));
    deck.slides.splice(sel + 1, 0, s); sel += 1;
    structural();
    toast(paths.length > 1 ? 'נוצר שקף עם ' + paths.length + ' תמונות' : 'נוסף שקף תמונה חדש');
  }
  async function dropped(dt, hint, xFrac, asNewSlides) {
    const g = grab(dt);
    const paths = g.files.length ? await uploadAll(g.files) : g.url ? await fromUrl(g.url) : [];
    if (!paths.length) return;
    if (asNewSlides) newImageSlides(paths); else place(paths, hint, xFrac);
  }

  document.addEventListener('paste', async (e) => {
    const g = grab(e.clipboardData || { files: [], items: [], getData: () => '' });
    if (!g.files.length) { // אין תמונה בלוח: טקסט מבחוץ הופך לרכיב טקסט, אחרת הדבקה של מה שהועתק בעורך (שקפים או רכיבים), אחרת הדבקה רגילה
      const tg = e.target || {};
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName || '') || tg.isContentEditable) return;
      const cur = deck && deck.slides[sel];
      const txt = (e.clipboardData && e.clipboardData.getData('text/plain')) || '';
      if (txt.trim() && txt.trim() !== CLIP_MARK) {
        if (cur && cur.type === 'canvas') { e.preventDefault(); pasteText(txt); }
        return;
      }
      if (localStorage.getItem(SLIDE_CLIP_KEY)) { e.preventDefault(); pasteSlides(); return; } // ההעתקה האחרונה הייתה של שקפים
      if (cur && cur.type === 'canvas') { e.preventDefault(); pasteItems(); }
      return;
    }
    e.preventDefault();
    place(await uploadAll(g.files), null, null);
  });
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => { if (hasPayload(e.dataTransfer)) { dragDepth++; document.body.classList.add('dragging'); } });
  window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) document.body.classList.remove('dragging'); });
  window.addEventListener('dragover', (e) => { if (hasPayload(e.dataTransfer)) e.preventDefault(); });
  window.addEventListener('drop', (e) => {
    dragDepth = 0; document.body.classList.remove('dragging');
    if (!hasPayload(e.dataTransfer)) return;
    const inText = /^(INPUT|TEXTAREA)$/.test((e.target || {}).tagName || '') && !e.dataTransfer.files.length;
    if (inText) return;
    e.preventDefault();
    dropped(e.dataTransfer, null, null, false);
  });
  prevBox.addEventListener('drop', (e) => {
    e.preventDefault(); e.stopPropagation(); dragDepth = 0; document.body.classList.remove('dragging');
    const r = pv.getBoundingClientRect();
    dropped(e.dataTransfer, null, (e.clientX - r.left) / r.width, false);
  });
  listBox.addEventListener('drop', (e) => {
    e.preventDefault(); e.stopPropagation(); dragDepth = 0; document.body.classList.remove('dragging');
    if ([...e.dataTransfer.types].includes(SLIDE_MIME)) return; // גרירת שקף (לא תמונה) שנפלה מחוץ לשורה
    dropped(e.dataTransfer, null, null, true);
  });

  function stringsField(f, obj) {
    obj[f.k] = obj[f.k] || [];
    const wrap = h('div', { class: 'fld' }, h('span', { class: 'lbl' }, f.label));
    const rows = h('div', { class: 'strs' });
    function draw() {
      rows.replaceChildren(...obj[f.k].map((v, i) =>
        h('div', { class: 'srow' },
          h('input', { type: 'text', value: v, oninput: (e) => { obj[f.k][i] = e.target.value; changed(); } }),
          h('button', { type: 'button', title: 'הזז למעלה', onclick: () => { if (i) { const a = obj[f.k]; [a[i - 1], a[i]] = [a[i], a[i - 1]]; draw(); changed(); snap(); } } }, '▲'),
          h('button', { type: 'button', title: 'מחק', onclick: () => { obj[f.k].splice(i, 1); draw(); changed(); snap(); } }, '✕'))));
    }
    draw();
    wrap.append(rows, h('button', { type: 'button', class: 'add', onclick: () => { obj[f.k].push(''); draw(); changed(); snap(); rows.lastChild.querySelector('input').focus(); } }, '+ הוסף'));
    return wrap;
  }

  function listField(f, obj, root) {
    obj[f.k] = obj[f.k] || [];
    const wrap = h('div', { class: 'fld' }, h('span', { class: 'lbl' }, f.label));
    const holder = h('div', { class: 'lst' });
    const openSet = new WeakSet();
    function draw() {
      holder.replaceChildren(...obj[f.k].map((it, i) => {
        const arr = obj[f.k];
        const nm = (f.itemName || 'פריט') + ' ' + (i + 1);
        const sum = h('summary', {}, h('span', { class: 'sl' }, String(it[f.labelKey] || nm)),
          ...[['▲', 'למעלה', -1], ['▼', 'למטה', 1]].map(([t, tip, d]) => h('button', { type: 'button', title: tip, onclick: (e) => { e.preventDefault(); e.stopPropagation(); const j = i + d; if (j < 0 || j >= arr.length) return; [arr[i], arr[j]] = [arr[j], arr[i]]; draw(); changed(); snap(); } }, t)),
          h('button', { type: 'button', title: 'מחק', onclick: (e) => { e.preventDefault(); e.stopPropagation(); arr.splice(i, 1); draw(); changed(); snap(); } }, '✕'));
        const det = h('details', { class: 'li', open: openSet.has(it) || arr.length === 1 }, sum);
        det.addEventListener('toggle', () => { if (det.open) openSet.add(it); });
        const inner = h('div', { class: 'inner' });
        buildFields(f.of, it, inner, root, (txt) => { sum.querySelector('.sl').textContent = txt || nm; }, f.labelKey);
        det.append(inner);
        return det;
      }));
    }
    draw();
    wrap.append(holder, h('button', { type: 'button', class: 'add', onclick: () => { const it = blankItem(f.of); obj[f.k].push(it); openSet.add(it); draw(); changed(); snap(); } }, '+ הוסף'));
    return wrap;
  }

  function buildFields(fields, obj, into, root, onLabel, labelKey) {
    fields.forEach((f) => {
      let el;
      if (f.t === 'text') {
        el = wrapField(f, h('input', { type: 'text', value: obj[f.k] == null ? '' : obj[f.k], oninput: (e) => { obj[f.k] = e.target.value; if (onLabel && f.k === labelKey) onLabel(e.target.value); changed(); } }));
      } else if (f.t === 'long') {
        el = wrapField(f, h('textarea', { rows: f.rows || 4, oninput: (e) => { obj[f.k] = e.target.value; if (f.k === 'text' && obj.html) delete obj.html; /* עריכת טקסט פשוט מאפסת עיצוב עשיר */ changed(); } }, obj[f.k] == null ? '' : obj[f.k]));
      } else if (f.t === 'num') {
        el = wrapField(f, h('input', { type: 'number', value: obj[f.k] == null ? 0 : obj[f.k], oninput: (e) => { obj[f.k] = e.target.value === '' ? 0 : Number(e.target.value); changed(); } }));
      } else if (f.t === 'select') {
        const opts = f.optsFrom ? (root[f.optsFrom] || []).map((p) => [p.key, p.name || p.key]) : f.opts;
        const sel0 = h('select', { onchange: (e) => { obj[f.k] = e.target.value; changed(); snap(); } }, opts.map(([v, l]) => h('option', { value: v }, l)));
        sel0.value = obj[f.k] == null ? (opts[0] || [''])[0] : obj[f.k];
        el = wrapField(f, sel0);
      } else if (f.t === 'color') {
        el = wrapField(f, h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(obj[f.k] || '') ? obj[f.k] : '#000000', oninput: (e) => { obj[f.k] = e.target.value; changed(); } }));
      } else if (f.t === 'image') {
        el = imageField(f, obj);
      } else if (f.t === 'strings') {
        el = stringsField(f, obj);
      } else if (f.t === 'list') {
        el = listField(f, obj, root);
      }
      if (el) into.append(el);
    });
  }

  function renderForm() {
    formBox.replaceChildren();
    imgSlots = []; activeSlot = null;
    const s = deck.slides[sel];
    if (!s) { formBox.append(h('p', { class: 'ed-hint' }, 'אין שקפים. הוסיפו שקף ברשימה.')); return; }
    const typeSel = h('select', { onchange: (e) => { if (confirm('החלפת סוג תשמור רק שדות תואמים. להמשיך?')) changeType(e.target.value); else e.target.value = s.type; } },
      Object.entries(TYPES).map(([k, t]) => h('option', { value: k }, t.label)));
    typeSel.value = s.type;
    formBox.append(h('div', { class: 'ed-head' }, 'שקף ' + (sel + 1)), wrapField({ label: 'סוג שקף' }, typeSel));
    const body = h('div', { class: 'ed-fields' });
    if (s.type === 'canvas') renderCanvasForm(s, body);
    else buildFields((TYPES[s.type] || TYPES.text).fields, s, body, s);
    const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const ne = h('div', { class: 'notes-ed', contenteditable: 'true', dir: 'auto' });
    ne.innerHTML = s.notesHtml ? window.Slides.sanitizeRich(s.notesHtml) : String(s.notes || '').split('\n').map(esc).join('<br>');
    const notesStore = () => {
      s.notes = String(ne.innerText || '').replace(/\r/g, '').replace(/\n$/, '');
      const html = window.Slides.sanitizeRich(ne.innerHTML);
      if (/<(b|i|u|span|ol|ul)[\s>]/.test(html)) s.notesHtml = html; else delete s.notesHtml;
      changed();
    };
    // סרגל עיצוב צף: מופיע מעל הטקסט המסומן ונעלם כשאין בחירה
    let fbar;
    const place = () => {
      const sl = getSelection();
      if (!sl.rangeCount || sl.isCollapsed || !ne.contains(sl.anchorNode) || !ne.contains(sl.focusNode)) { fbar.classList.remove('on'); return; }
      const r = sl.getRangeAt(0).getBoundingClientRect();
      fbar.classList.add('on');
      const w = fbar.offsetWidth, hh = fbar.offsetHeight;
      fbar.style.left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), innerWidth - w - 8) + 'px';
      fbar.style.top = (r.top - hh - 8 < 8 ? r.bottom + 8 : r.top - hh - 8) + 'px';
    };
    const notesInput = () => { notesStore(); place(); };
    fbar = richBar(ne, notesInput, 'floating');
    ne.addEventListener('input', notesStore);
    ne.addEventListener('pointerup', () => setTimeout(place, 0));
    ne.addEventListener('keyup', place);
    ne.addEventListener('blur', () => fbar.classList.remove('on'));
    ne.addEventListener('scroll', () => fbar.classList.remove('on'));
    plainPaste(ne);
    const nf = wrapField({ label: 'תוכן השקופית (טקסט נלווה, לשיתוף עם הסטודנטים). סמנו טקסט כדי לעצב אותו' }, h('div', { class: 'notes-wrap' }, fbar, ne));
    nf.classList.add('notes-fld'); // תופס את כל הגובה הפנוי בטופס
    body.append(nf);
    formBox.append(body);
  }

  function renderAll() { if (sel !== lastSel) { setSel([]); lastSel = sel; } renderList(); renderForm(); renderPreview(); fit(); updateStatus(); history.replaceState(null, '', '#' + (sel + 1)); }

  /* ---------- מקשים ---------- */
  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target || {}).tagName || '') || !!(e.target && e.target.isContentEditable);
    const kc = (c, ch) => e.code === 'Key' + c || e.key.toLowerCase() === ch; // גם במקלדת עברית
    if ((e.ctrlKey || e.metaKey) && kc('S', 's')) { e.preventDefault(); save(); }
    else if ((e.ctrlKey || e.metaKey) && !typing && kc('Z', 'z')) { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if ((e.ctrlKey || e.metaKey) && !typing && kc('Y', 'y')) { e.preventDefault(); redo(); }
    else if (!typing && listActive && selItem < 0 && e.key === 'Delete') { e.preventDefault(); deleteSlides(slidePick()); }
    else if (!typing && cropI !== -1 && (e.key === 'Escape' || e.key === 'Enter')) { e.preventDefault(); cropI = -1; renderPreview(); renderForm(); }
    else if ((e.ctrlKey || e.metaKey) && !typing && listActive && selItem < 0 && kc('C', 'c')) { e.preventDefault(); copySlides(); }
    else if (!typing && deck && deck.slides[sel] && deck.slides[sel].type === 'canvas' && (e.ctrlKey || e.metaKey) && kc('A', 'a')) {
      e.preventDefault(); // בחירת כל הרכיבים בשקף
      const all = (deck.slides[sel].items || []).map((_, i) => i);
      setSel(all); renderPreview(); renderForm();
    }
    else if (!typing && deck && deck.slides[sel] && deck.slides[sel].type === 'canvas' && e.key === 'Escape' && selItem !== -1) {
      setSel([]); renderPreview(); renderForm();
    }
    else if (!typing && deck && deck.slides[sel] && deck.slides[sel].type === 'canvas' && (deck.slides[sel].items[selItem] || multiList())) {
      const s_ = deck.slides[sel], list = selIdx(s_), step = e.shiftKey ? 20 : 4;
      const mv = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (mv) { e.preventDefault(); list.forEach((i) => { const it = s_.items[i]; it.x = (it.x || 0) + mv[0]; it.y = (it.y || 0) + mv[1]; }); changed(); renderPreview(); renderForm(); }
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); delItem(); }
      else if ((e.ctrlKey || e.metaKey) && kc('D', 'd')) { e.preventDefault(); dupItem(); }
      else if ((e.ctrlKey || e.metaKey) && kc('C', 'c')) { e.preventDefault(); copyItems(false); }
      else if ((e.ctrlKey || e.metaKey) && kc('X', 'x')) { e.preventDefault(); copyItems(true); }
    }
  });

  /* ---------- טעינה ---------- */
  function start() {
    const src = window.DECKS[id];
    if (!src) { document.body.textContent = 'מצגת לא נמצאה: ' + id; return; }
    deck = clone(src);
    deck.slides.forEach(window.Slides.normalize);
    savedJSON = JSON.stringify(deck);
    hist = [savedJSON]; hi = 0;
    titleInput.value = deck.title;
    const n = parseInt(location.hash.slice(1), 10);
    sel = Number.isFinite(n) ? Math.max(0, Math.min(deck.slides.length - 1, n - 1)) : 0;
    document.title = 'עריכה: ' + deck.title;
    api('/api/ping').then((r) => r.ok && r.json()).then((j) => { serverOk = !!(j && j.ok); }).catch(() => { serverOk = false; })
      .finally(() => { banner.hidden = serverOk; updateStatus(); });
    renderAll();
    offerDraft();
    new ResizeObserver(fit).observe(prevBox);
  }
  const sc = document.createElement('script');
  sc.src = 'decks/' + id + '.js';
  sc.onload = start;
  sc.onerror = () => (document.body.textContent = 'מצגת לא נמצאה: ' + id);
  document.head.append(sc);
})();
