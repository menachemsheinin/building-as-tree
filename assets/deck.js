/* מנוע מצגות + ערכת רכיבים אינטראקטיביים. ללא תלויות, עובד גם מקובץ מקומי (file://). */
(function () {
  'use strict';

  window.DECKS = window.DECKS || {};

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const k in attrs || {}) {
      const v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'html') el.innerHTML = v;
      else if (k === 'style' && typeof v === 'object') {
        for (const sk in v) (sk.startsWith('--') ? el.style.setProperty(sk, v[sk]) : (el.style[sk] = v[sk]));
      }
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  /* ---------- רכיבים ---------- */
  const UI = {};

  // שלב: מופיע רק מהלחיצה ה-n על המצגת
  UI.step = (n, node) => { node.classList.add('step'); node.dataset.step = n; return node; };

  // השוואה בגרירה בין שתי תמונות (a משמאל, b מימין)
  UI.compare = ({ a, b, labelA, labelB, start = 50 }) => {
    const box = h('div', { class: 'cmp' },
      h('div', { class: 'layer' }, a),
      h('div', { class: 'layer top' }, b),
      h('div', { class: 'handle' }),
      h('span', { class: 'lab l', onclick: (e) => { e.stopPropagation(); set(100); } }, labelA),
      h('span', { class: 'lab r', onclick: (e) => { e.stopPropagation(); set(0); } }, labelB)
    );
    const set = (p) => box.style.setProperty('--pos', Math.max(0, Math.min(100, p)) + '%');
    set(start);
    let drag = false;
    const move = (e) => { const r = box.getBoundingClientRect(); set(((e.clientX - r.left) / r.width) * 100); };
    box.addEventListener('pointerdown', (e) => { drag = true; box.setPointerCapture(e.pointerId); move(e); });
    box.addEventListener('pointermove', (e) => drag && move(e));
    box.addEventListener('pointerup', () => (drag = false));
    return box;
  };

  // עוגה אחוזית. הצבע מגיע מ---cx של ההורה
  UI.donut = (pct, { live = false } = {}) =>
    h('div', { class: 'donut' + (live ? ' live' : ''), style: { '--p': pct } },
      h('div', { html: '<svg viewBox="0 0 40 40"><circle class="bgc" cx="20" cy="20" r="15.915" pathLength="100"/><circle class="fg" cx="20" cy="20" r="15.915" pathLength="100"/></svg>' }),
      h('div', { class: 'pc' }, pct + '%')
    );

  // ציר זמן אינטראקטיבי. items: {n, date, title, text, phase, off}
  UI.timeline = (items, phases) => {
    const detail = h('div', { class: 'detail' });
    const track = h('div', { class: 'track' });
    const phaseOf = (it) => phases[it.phase] || { name: '', color: 'var(--ink)' };
    function show(i) {
      const it = items[i];
      const p = phaseOf(it);
      detail.style.setProperty('--cx', p.color);
      detail.replaceChildren(
        h('div', { class: 'ph' }, p.name + (it.date ? ' · ' + it.date : '')),
        h('h3', {}, it.title),
        it.text ? h('p', {}, it.text) : null
      );
      [...track.children].forEach((s, j) => s.classList.toggle('on', j === i));
    }
    items.forEach((it, i) =>
      track.append(
        h('button', { class: 'st' + (it.off ? ' off' : ''), style: { '--cx': phaseOf(it).color }, onclick: () => show(i) },
          h('div', { class: 'dot' }, it.n), h('div', { class: 'dd' }, it.date || ''))
      )
    );
    const legend = h('div', { class: 'legend2' },
      Object.values(phases).map((p) => h('span', { style: { '--cx': p.color } }, p.name)));
    const first = Math.max(0, items.findIndex((x) => !x.off));
    show(first);
    return h('div', { class: 'tl' }, track, detail, legend);
  };

  // כרטיס שמתהפך בלחיצה
  UI.flip = ({ front, sub, back, color }) =>
    h('div', { class: 'flip', style: { '--cx': color }, onclick: (e) => e.currentTarget.classList.toggle('on') },
      h('div', { class: 'in' },
        h('div', { class: 'f' }, h('b', {}, front), sub ? h('span', {}, sub) : null),
        h('div', { class: 'b' }, back)));

  // מונה לספירת ידיים
  UI.counter = (name, color) => {
    const val = h('div', { class: 'val' }, '0');
    let n = 0;
    const upd = (d) => { n = Math.max(0, n + d); val.textContent = n; };
    return h('div', { class: 'counter', style: { '--cx': color } },
      h('div', { class: 'nm' }, name), val,
      h('div', { class: 'btns' },
        h('button', { class: 'btn', onclick: () => upd(-1) }, '−'),
        h('button', { class: 'btn', onclick: () => upd(1) }, '+'),
        h('button', { class: 'btn', onclick: () => upd(5) }, '+5')));
  };

  // טיימר לאחור
  UI.timer = (seconds) => {
    let left = seconds, iv = null;
    const val = h('div', { class: 'val' });
    const draw = () => {
      val.textContent = String(Math.floor(left / 60)).padStart(2, '0') + ':' + String(left % 60).padStart(2, '0');
      val.classList.toggle('done', left === 0);
    };
    const stop = () => { clearInterval(iv); iv = null; };
    const toggle = () => {
      if (iv) return stop();
      if (left === 0) left = seconds;
      iv = setInterval(() => { left = Math.max(0, left - 1); draw(); if (left === 0) stop(); }, 1000);
    };
    draw();
    return h('div', { class: 'timer' }, val,
      h('div', { class: 'btns' },
        h('button', { class: 'btn', onclick: toggle }, 'התחל / עצור'),
        h('button', { class: 'btn', onclick: () => { stop(); left = seconds; draw(); } }, 'אפס')));
  };

  window.DeckKit = { h, UI };

  /* ---------- נגן ---------- */
  function play(deck, id) {
    document.body.classList.add('player');
    document.title = deck.title + ' · מצגות';
    const stage = h('div', { class: 'stage' });
    const view = h('div', { class: 'viewport' }, stage);
    const bar = h('i');
    const progress = h('div', { class: 'progress' }, bar);
    const cnt = h('span', { class: 'cnt' });
    const notesBody = h('div');
    const notes = h('div', { class: 'notes' },
      h('h4', {}, 'תוכן השקופית', h('button', { class: 'x', onclick: () => notes.classList.remove('on') }, 'סגור ✕')),
      notesBody);
    const ovGrid = h('div', { class: 'g' });
    const ov = h('div', { class: 'ov', onclick: (e) => e.target === ov && toggleOv(false) }, h('h3', {}, deck.title), ovGrid);
    const ctrl = h('div', { class: 'ctrl' },
      h('button', { onclick: () => prev(), title: 'הקודם' }, '→'),
      cnt,
      h('button', { onclick: () => next(), title: 'הבא' }, '←'),
      h('button', { onclick: () => toggleOv(), title: 'כל השקפים (O)' }, 'כל השקפים'),
      h('button', { onclick: () => notes.classList.toggle('on'), title: 'תוכן השקופית (N)' }, 'תוכן השקופית'),
      h('button', { onclick: () => fullscreen(), title: 'מסך מלא (F)' }, 'מסך מלא'));
    document.body.append(view, progress, ctrl, notes, ov);

    const ovThumbs = [];
    const slides = deck.slides.map((s, i) => {
      const el = h('section', { class: 'slide ' + window.Slides.cls(s) });
      window.Slides.render(s).forEach((n) => el.append(n));
      stage.append(el);
      const th = h('div', { class: 'th2' });
      ovGrid.append(h('button', { onclick: () => { go(i); toggleOv(false); } }, th,
        h('div', { class: 'cap' }, h('b', {}, i + 1), h('span', {}, window.Slides.titleOf(s)))));
      ovThumbs.push({ th, def: s, built: false });
      const steps = [...el.querySelectorAll('[data-step]')].reduce((m, e) => Math.max(m, Number(e.dataset.step)), 0);
      return { def: s, el, steps, auto: !!s.auto };
    });

    // מצב ייצוא (?export=1): כל השקפים ברצף, כל הרכיבים גלויים, בלי כפתורים. משמש להדפסה ל-PDF בשרת העריכה
    if (new URLSearchParams(location.search).has('export')) {
      document.body.classList.add('exporting');
      // סרטון: תיבה כהה עם משולש play שהוא קישור לסרטון (ב-PDF הקישור לחיץ), ותמונה ממוזערת של יוטיוב אם יש
      const waits = [];
      const watchUrl = (src) => {
        let m = src.match(/youtube(?:-nocookie)?\.com\/embed\/([\w-]+)(?:\?.*?start=(\d+))?/);
        if (m) return { url: 'https://www.youtube.com/watch?v=' + m[1] + (m[2] ? '&t=' + m[2] + 's' : ''), thumb: 'https://img.youtube.com/vi/' + m[1] + '/hqdefault.jpg' };
        return { url: src, thumb: '' };
      };
      slides.forEach((s) => {
        s.el.classList.add('on');
        s.el.querySelectorAll('[data-step]').forEach((n) => n.classList.toggle('on', n.dataset.stepoff === undefined));
          el.querySelectorAll('[data-at]').forEach((n) => n.classList.toggle('on', n.dataset.off === undefined));
        s.el.querySelectorAll('a[href*="/embed/"]').forEach((a) => { a.href = watchUrl(a.href).url; });
        s.el.querySelectorAll('iframe, video').forEach((n) => {
          const src = n.getAttribute('src') || n.dataset.autosrc || '';
          const w = /^https?:\/\//.test(src) ? watchUrl(src) : null;
          const play = h('span', { class: 'vl-play' });
          const box = w ? h('a', { class: 'vid-link', href: w.url }, play) : h('div', { class: 'vid-link' }, play);
          if (w && w.thumb) {
            waits.push(new Promise((ok) => {
              const im = new Image();
              im.onload = () => { box.style.backgroundImage = 'url(' + w.thumb + ')'; ok(); };
              im.onerror = ok;
              im.src = w.thumb;
              setTimeout(ok, 8000);
            }));
          }
          n.replaceWith(box);
        });
      });
      const done = () => { document.body.dataset.ready = '1'; };
      Promise.all([document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve(), ...waits]).then(() => setTimeout(done, 600));
      return;
    }

    // כפתור עריכה: מופיע רק כשהאתר רץ דרך שרת העריכה (edit.bat)
    if (location.protocol.startsWith('http')) {
      fetch('/api/ping', { cache: 'no-store' }).then((r) => r.ok && r.json()).then((j) => {
        if (!j || !j.ok) return;
        ctrl.insertBefore(h('button', { onclick: () => { location.href = 'edit.html?d=' + encodeURIComponent(id) + '#' + (cur + 1); } }, 'עריכה'), ctrl.firstChild);
      }).catch(() => {});
    }

    let cur = 0, step = 0;
    let asTimer = null;

    // הפעלה אוטומטית של שלבי השקף (כפתור ▶ או מקש P): מתקדם לבד לפי stepTimes (שניות אחרי כל שלב). כל פעולה ידנית עוצרת אותה
    let apOn = false, apTimer = null;
    const apBtn = h('button', { onclick: () => apToggle(), title: 'הפעלה אוטומטית (P)' }, '▶ אוטומטי');
    ctrl.insertBefore(apBtn, ctrl.lastElementChild);
    const apStop = () => { apOn = false; clearTimeout(apTimer); apTimer = null; apBtn.textContent = '▶ אוטומטי'; };
    const apSchedule = () => {
      clearTimeout(apTimer);
      if (!apOn) return;
      const sl = slides[cur];
      if (step >= sl.steps) { apStop(); return; }
      const t = (sl.def.stepTimes || [])[step];
      apTimer = setTimeout(() => { if (!apOn) return; step++; render(); apSchedule(); }, (t === undefined ? 4 : t) * 1000);
    };
    const apToggle = () => {
      if (apOn) { apStop(); return; }
      if (step >= slides[cur].steps) { step = 0; render(); }
      apOn = true; apBtn.textContent = '⏸ עצור'; apSchedule();
    };

    // ציר זמן אוטומטי לשקף (auto): רכיבים עם at/off (בשניות) מופיעים ונעלמים לבד. לחיצה מדלגת למצב הסופי של השקף
    let autoTimers = [], autoCur = -1, autoRunning = false, instantNext = false;
    const autoStop = () => { autoTimers.forEach(clearTimeout); autoTimers = []; autoRunning = false; };
    const autoFinal = (sl) => sl.el.querySelectorAll('[data-at]').forEach((e) => e.classList.toggle('on', e.dataset.off === undefined));
    const autoStart = (sl) => {
      autoStop();
      sl.el.querySelectorAll('[data-at]').forEach((e) => e.classList.remove('on'));
      autoRunning = true; let maxT = 0;
      sl.el.querySelectorAll('[data-at]').forEach((e) => {
        const at = Number(e.dataset.at) * 1000; maxT = Math.max(maxT, at);
        autoTimers.push(setTimeout(() => e.classList.add('on'), at));
        if (e.dataset.off !== undefined) { const off = Number(e.dataset.off) * 1000; maxT = Math.max(maxT, off); autoTimers.push(setTimeout(() => e.classList.remove('on'), off)); }
      });
      autoTimers.push(setTimeout(() => { autoRunning = false; }, maxT + 3500));
    };

    let smilCur = -1;
    /* YouTube עם התחלה אוטומטית: הנגן נטען מראש (מושהה) כשהשקף הבא הוא הסרטון, ומופעל מיד בהגעה. כיסוי שחור מסתיר את מסך הטעינה עד שהסרטון מנגן */
    const ytSend = (f, msg) => { try { f.contentWindow.postMessage(JSON.stringify(msg), '*'); } catch (e) {} };
    const ytCover = (f, show, instant) => { const c = f.parentElement && f.parentElement.querySelector('.vid-cover'); if (!c) return; c.style.transition = instant ? 'none' : ''; c.style.opacity = show ? '1' : '0'; };
    function ytPlayIfReady(f) {
      if (f.dataset.arrived !== '1' || f.dataset.ready !== '1' || f.dataset.playing === '1') return;
      f.dataset.playing = '1';
      ytSend(f, { event: 'command', func: 'playVideo', args: [] });
      clearTimeout(f._cv); f._cv = setTimeout(() => ytCover(f, false), 3500);
    }
    function ytSync(f, i) {
      const near = i === cur || i === cur + 1;
      if (near && !f.getAttribute('src')) {
        f.dataset.ready = ''; f.dataset.playing = '';
        f.addEventListener('load', () => {
          let n = 0; clearInterval(f._hs);
          f._hs = setInterval(() => { if (f.dataset.ready === '1' || ++n > 40 || !f.getAttribute('src')) { clearInterval(f._hs); return; } ytSend(f, { event: 'listening', id: 1, channel: 'widget' }); }, 250);
        }, { once: true });
        f.setAttribute('src', f.dataset.autosrc);
      } else if (!near && f.getAttribute('src')) {
        f.removeAttribute('src'); f.dataset.arrived = ''; f.dataset.ready = ''; f.dataset.playing = ''; ytCover(f, true, true);
      }
      if (i === cur) { if (f.dataset.arrived !== '1') { f.dataset.arrived = '1'; ytCover(f, true, true); } ytPlayIfReady(f); }
      else if (f.dataset.arrived === '1') { f.dataset.arrived = ''; f.dataset.playing = ''; ytSend(f, { event: 'command', func: 'stopVideo', args: [] }); ytCover(f, true, true); }
    }
    addEventListener('message', (e) => {
      if (!/youtube(-nocookie)?\.com$/.test(String(e.origin).replace(/^https?:\/\//, ''))) return;
      let d; try { d = JSON.parse(e.data); } catch (x) { return; }
      const f = [...document.querySelectorAll('iframe[data-yt]')].find((x) => x.contentWindow === e.source);
      if (!f || !d) return;
      if (d.event === 'onReady' || d.event === 'initialDelivery' || d.event === 'infoDelivery') {
        if (f.dataset.ready !== '1') { f.dataset.ready = '1'; ytPlayIfReady(f); }
        const st = d.info && d.info.playerState;
        if (st === 1 && f.dataset.arrived === '1') { clearTimeout(f._cv); setTimeout(() => ytCover(f, false), 250); }
      }
    });
    function render() {
      const sl = slides[cur];
      slides.forEach((s, i) => s.el.classList.toggle('on', i === cur));
      // הנפשות SVG (SMIL) מתחילות מההתחלה ברגע ההגעה לשקף, ולא מרגע טעינת הדף
      if (smilCur !== cur) { smilCur = cur; sl.el.querySelectorAll('svg').forEach((v) => { try { v.setCurrentTime(0); } catch (e) {} }); }
      // סרטון עם התחלה אוטומטית: נטען ומתחיל ברגע ההגעה לשקף, ונעצר (מתפרק) בעזיבה
      slides.forEach((s, i) => s.el.querySelectorAll('iframe[data-autosrc]').forEach((f) => {
        if (f.dataset.yt) { ytSync(f, i); return; }
        if (i === cur) { if (!f.getAttribute('src')) f.setAttribute('src', f.dataset.autosrc); } else if (f.getAttribute('src')) f.removeAttribute('src');
      }));
      sl.el.querySelectorAll('[data-step]').forEach((e) => e.classList.toggle('on', Number(e.dataset.step) <= step && (e.dataset.stepoff === undefined || step < Number(e.dataset.stepoff))));
      if (sl.auto) {
        if (autoCur !== cur) { autoCur = cur; if (instantNext) { autoStop(); autoFinal(sl); } else autoStart(sl); }
      } else if (autoCur !== -1) { autoStop(); autoCur = -1; }
      instantNext = false;
      // התחלה אוטומטית של שלב ראשון ברגע ההגעה לשקף (השדה autostep = השהיה בשניות)
      clearTimeout(asTimer);
      // אפשר גם רשימה מופרדת בפסיקים (למשל "0.3,4"): השהיה לפני כל שלב אוטומטי, לפי הסדר
      if (sl.def.autostep !== undefined && sl.def.autostep !== '') {
        const list = String(sl.def.autostep).split(',').map(Number).filter((v) => !isNaN(v));
        if (step < list.length && step < sl.steps) {
          const mine = cur, at = step;
          asTimer = setTimeout(() => { if (cur === mine && step === at) { step = at + 1; render(); } }, list[step] * 1000);
        }
      }
      cnt.textContent = cur + 1 + ' / ' + slides.length;
      bar.style.width = ((cur + 1) / slides.length) * 100 + '%';
      if (sl.def.notesHtml) notesBody.innerHTML = window.Slides.sanitizeRich(sl.def.notesHtml);
      else notesBody.textContent = sl.def.notes || '';
      [...ovGrid.children].forEach((b, i) => b.classList.toggle('cur', i === cur));
      history.replaceState(null, '', '#' + (cur + 1));
    }
    function go(i, st = 0) { apStop(); cur = Math.max(0, Math.min(slides.length - 1, i)); step = st; render(); }
    function next() { apStop(); if (slides[cur].auto && autoRunning) { autoStop(); autoFinal(slides[cur]); return; } if (step < slides[cur].steps) { step++; render(); } else if (cur < slides.length - 1) go(cur + 1); }
    function prev() { apStop(); if (step > 0) { step--; render(); } else if (cur > 0) { instantNext = true; go(cur - 1, slides[cur - 1].steps); } }
    // תמונות ממוזערות של השקפים: נבנות בפתיחה הראשונה של הסקירה ומשתנות בקנה מידה לפי רוחב האריח
    function buildOvThumbs() {
      ovThumbs.forEach((t) => {
        if (!t.built) {
          t.built = true;
          const st = h('div', { class: 'stage' });
          const el = h('section', { class: 'slide on ' + window.Slides.cls(t.def) });
          try { window.Slides.render(t.def).forEach((n) => el.append(n)); } catch (e) { /* שקף שבור: ממוזער ריק */ }
          el.querySelectorAll('iframe, video').forEach((n) => n.replaceWith(h('div', { class: 'vid-empty' }, '▶')));
          el.querySelectorAll('[data-step]').forEach((n) => n.classList.add('on'));
          st.append(el);
          t.th.append(st);
        }
        t.th.firstChild.style.transform = 'scale(' + (t.th.clientWidth / 1280) + ')';
      });
    }
    function toggleOv(on) {
      const open = on === undefined ? !ov.classList.contains('on') : on;
      ov.classList.toggle('on', open);
      if (open) buildOvThumbs();
    }
    function fullscreen() {
      if (document.fullscreenElement) document.exitFullscreen();
      else document.documentElement.requestFullscreen && document.documentElement.requestFullscreen();
    }
    function fit() {
      const s = Math.min(innerWidth / 1280, innerHeight / 720);
      stage.style.transform = 'translate(-50%,-50%) scale(' + s + ')';
    }

    // בעברית כיוון ההתקדמות הוא שמאלה
    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key;
      if (k === 'ArrowLeft' || k === 'PageDown' || k === ' ' || k === 'Enter') { e.preventDefault(); next(); }
      else if (k === 'ArrowRight' || k === 'PageUp' || k === 'Backspace') { e.preventDefault(); prev(); }
      else if (k === 'Home') go(0);
      else if (k === 'End') go(slides.length - 1);
      else if (k === 'f' || k === 'F' || k === 'כ') fullscreen();
      else if (k === 'o' || k === 'O' || k === 'ם') toggleOv();
      else if (k === 'n' || k === 'N' || k === 'מ') notes.classList.toggle('on');
      else if (k === 'p' || k === 'P' || k === 'פ') apToggle();
      else if (k === 'Escape') { toggleOv(false); notes.classList.remove('on'); }
    });
    // גלגלת: למטה = הבא, למעלה = הקודם (עם השהיה כדי לא לדלג על כמה שקופיות בגלילה אחת)
    let wheelLock = 0;
    document.addEventListener('wheel', (e) => {
      if (e.ctrlKey || e.metaKey) return; // זום
      if (ov.classList.contains('on') || notes.contains(e.target)) return; // גלילה רגילה בסקירה ובהערות
      e.preventDefault();
      const now = Date.now();
      if (now < wheelLock || Math.abs(e.deltaY) < 4) return;
      wheelLock = now + 450;
      (e.deltaY > 0 ? next : prev)();
    }, { passive: false });
    // לחיצה על אזור פנוי בשקופית (למשל מצביע/קליקר) מקדמת; רכיבים אינטראקטיביים לא מקדמים
    view.addEventListener('click', (e) => {
      if (!e.target.isConnected) return; // הרכיב צויר מחדש בלחיצה (למשל מתג): אינטראקטיבי, לא מקדם
      if (e.target.closest('button, a, input, select, textarea, video, iframe, .flip, .cmp, .tl, .counter, .timer, .cir-svg, .sw-row, .cs-grid, .cs-ctrl, .nw, .gt-row, .gr-row, .cv-gate')) return;
      if (String(getSelection())) return; // סימון טקסט
      next();
    });
    let sx = null;
    view.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; }, { passive: true });
    view.addEventListener('touchend', (e) => {
      if (sx == null) return;
      const dx = e.changedTouches[0].clientX - sx;
      if (Math.abs(dx) > 60) (dx < 0 ? next : prev)();
      sx = null;
    });
    // הסרגל התחתון מופיע רק כשהעכבר קרוב לקצה התחתון של המסך
    const NEAR_BOTTOM = 90;
    const showIfNear = (e) => ctrl.classList.toggle('hide', e.clientY < innerHeight - NEAR_BOTTOM);
    document.addEventListener('pointermove', showIfNear);
    document.addEventListener('mouseleave', () => ctrl.classList.add('hide'));
    addEventListener('resize', fit);
    fit(); ctrl.classList.add('hide');
    // תיבת התוכן סגורה כברירת מחדל (נפתחת בלחיצה על "תוכן השקופית" או במקש N)

    const start = parseInt(location.hash.slice(1), 10);
    go(Number.isFinite(start) ? start - 1 : 0);
  }

  // טעינת מצגת לפי ?d=<id>
  window.DeckKit.boot = function () {
    const id = new URLSearchParams(location.search).get('d') || '';
    if (!/^[\w-]+$/.test(id)) { document.body.textContent = 'מצגת לא נמצאה'; return; }
    const sc = document.createElement('script');
    sc.src = 'decks/' + id + '.js';
    sc.onload = () => (window.DECKS[id] ? play(window.DECKS[id], id) : (document.body.textContent = 'מצגת לא נמצאה'));
    sc.onerror = () => (document.body.textContent = 'מצגת לא נמצאה: ' + id);
    document.head.append(sc);
  };
})();
