/* ==========================================================
   文档翻页阅读器  ·  app.js
   PDF  →  PDF.js 逐页渲染
   DOCX →  docx-preview 解析并按页切分
   书页 →  St.PageFlip 实现卷曲翻页（单页 / 左右对开）
   ========================================================== */
(function () {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const el = (tag, cls) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const DPR = Math.min(window.devicePixelRatio || 1, 2);
  const ZOOMS = [0.7, 0.85, 1, 1.2, 1.45, 1.75, 2.1];

  /* ---------------- 状态 ---------------- */
  const S = {
    type: null,            // 'pdf' | 'docx'
    name: '', size: 0,
    numPages: 0,
    aspect: Math.SQRT1_2,  // 宽/高
    pdf: null,
    pdfPages: [],          // [{wrap, ph, canvas}]
    docx: null,            // {pages:[{wrap,content,w,h}]}
    mode: 'spread',
    pair: false,
    zoom: 1,
    pageW: 600, pageH: 849, fitH: 849,
    flip: null,
    localStart: 0,
    curDoc: 0,
    sound: false,
    ready: false
  };

  /* ---------------- DOM ---------------- */
  const dom = {};
  function cacheDom() {
    dom.stage = $('#stage'); dom.viewport = $('#viewport'); dom.desk = $('#desk');
    dom.bookHolder = $('#bookHolder'); dom.welcome = $('#welcome'); dom.dropCard = $('#dropCard');
    dom.dropHint = $('#dropHint'); dom.loader = $('#loader'); dom.loaderText = $('#loaderText');
    dom.loaderBar = $('#loaderBar'); dom.docTitle = $('#docTitle'); dom.docSub = $('#docSub');
    dom.pageInfo = $('#pageInfo'); dom.slider = $('#slider'); dom.jump = $('#jump');
    dom.prev = $('#prev'); dom.next = $('#next'); dom.zoomLabel = $('#zoomLabel');
    dom.toast = $('#toast'); dom.fileInput = $('#fileInput');
    dom.btnPair = $('#btnPair'); dom.btnSound = $('#btnSound');
    dom.pdfMeta = $('#pdfMeta');
  }

  /* ---------------- 提示 ---------------- */
  let toastTimer = null;
  function toast(msg, ms = 2600) {
    dom.toast.textContent = msg;
    dom.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => dom.toast.classList.remove('show'), ms);
  }

  /* ---------------- 加载遮罩 ---------------- */
  function setLoader(on, text, pct) {
    if (text) dom.loaderText.textContent = text;
    if (typeof pct === 'number') dom.loaderBar.style.width = clamp(pct, 0, 100) + '%';
    dom.loader.hidden = !on;
  }

  /* ---------------- 初始化 ---------------- */
  function init() {
    cacheDom();

    if (window.pdfjsLib) {
      pdfjsLib.GlobalWorkerOptions.workerSrc = 'libs/pdf.worker.min.js';
    }

    // 偏好记忆
    try {
      const m = localStorage.getItem('flipreader:mode');
      if (m === 'single' || m === 'spread') S.mode = m;
      S.pair = localStorage.getItem('flipreader:pair') === '1';
      S.sound = localStorage.getItem('flipreader:sound') === '1';
    } catch (e) { }

    bindUI();
    syncToolbarState();
    updateZoomLabel();

    // 示例文档（仅本地服务/网页方式打开时可用）
    const demoBtn = document.getElementById('btnDemo');
    if (demoBtn) {
      if (/^https?:/.test(location.protocol)) {
        demoBtn.addEventListener('click', () => loadDemo('pdf'));
      } else {
        demoBtn.style.display = 'none';
      }
    }
    const qDemo = new URLSearchParams(location.search).get('demo');
    if (qDemo && /^https?:/.test(location.protocol)) {
      setTimeout(() => loadDemo(qDemo === 'docx' ? 'docx' : 'pdf'), 150);
    }
    // 便于用链接直接打开服务器上的文档（如 ?open=samples/xx.pdf）
    const qOpen = new URLSearchParams(location.search).get('open');
    if (qOpen && /^https?:/.test(location.protocol)) {
      setTimeout(() => loadUrl(qOpen), 150);
    }
  }

  function bindUI() {
    $('#btnOpen').addEventListener('click', () => dom.fileInput.click());
    $('#btnOpen2').addEventListener('click', () => dom.fileInput.click());
    dom.fileInput.addEventListener('change', e => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f) openFile(f);
    });

    // 显示方式
    $('#segMode').addEventListener('click', e => {
      const btn = e.target.closest('button[data-mode]');
      if (!btn) return;
      const mode = btn.dataset.mode;
      if (mode === S.mode) return;
      S.mode = mode;
      try { localStorage.setItem('flipreader:mode', mode); } catch (err) { }
      syncToolbarState();
      if (S.ready) rebuild();
    });

    // 缩放
    $('#zoomIn').addEventListener('click', () => stepZoom(1));
    $('#zoomOut').addEventListener('click', () => stepZoom(-1));
    dom.zoomLabel.addEventListener('click', () => {
      if (!S.ready) return;
      if (S.zoom !== 1) { S.zoom = 1; updateZoomLabel(); rebuild(); }
    });

    // 书籍式配对
    dom.btnPair.addEventListener('click', () => {
      S.pair = !S.pair;
      try { localStorage.setItem('flipreader:pair', S.pair ? '1' : '0'); } catch (e) { }
      syncToolbarState();
      if (S.ready) rebuild();
    });

    // 音效
    dom.btnSound.addEventListener('click', () => {
      S.sound = !S.sound;
      try { localStorage.setItem('flipreader:sound', S.sound ? '1' : '0'); } catch (e) { }
      syncToolbarState();
    });

    // 全屏
    $('#btnFull').addEventListener('click', toggleFullscreen);

    // 翻页按钮
    dom.prev.addEventListener('click', () => flipPrev());
    dom.next.addEventListener('click', () => flipNext());

    // 进度条
    dom.slider.addEventListener('input', () => {
      paintSlider(Number(dom.slider.value));
      const p = Number(dom.slider.value);
      dom.pageInfo.textContent = `第 ${p} 页 / 共 ${S.numPages} 页`;
      dom.jump.value = p;
    });
    dom.slider.addEventListener('change', () => goToDoc(Number(dom.slider.value) - 1));

    // 跳转
    dom.jump.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); jumpToInput(); dom.jump.blur(); }
    });
    dom.jump.addEventListener('blur', jumpToInput);

    // 键盘
    window.addEventListener('keydown', onKey);

    // 拖拽
    let dragDepth = 0;
    let dragTimer = null;
    const armDragTimer = () => {
      clearTimeout(dragTimer);
      dragTimer = setTimeout(() => { dragDepth = 0; hideDropHint(); }, 5000);
    };
    window.addEventListener('dragenter', e => {
      if (!hasFiles(e)) return;
      e.preventDefault(); dragDepth++; dom.dropHint.style.display = 'grid';
      dom.dropCard.classList.add('hot');
      armDragTimer();
    });
    window.addEventListener('dragleave', e => {
      if (!hasFiles(e)) return;
      dragDepth--; if (dragDepth <= 0) { dragDepth = 0; hideDropHint(); }
    });
    window.addEventListener('dragover', e => { if (hasFiles(e)) { e.preventDefault(); armDragTimer(); } });
    window.addEventListener('drop', e => {
      if (!hasFiles(e)) return;
      e.preventDefault(); dragDepth = 0; hideDropHint();
      const f = e.dataTransfer.files[0];
      if (f) openFile(f);
    });

    // 尺寸变化
    let rzTimer = null;
    window.addEventListener('resize', () => {
      if (!S.ready) return;
      clearTimeout(rzTimer);
      rzTimer = setTimeout(() => { rebuild(); }, 220);
    });
    document.addEventListener('fullscreenchange', () => { if (S.ready) setTimeout(rebuild, 80); });

    // 打开后清理内存
    window.addEventListener('pagehide', () => { if (S.pdf) { try { S.pdf.destroy(); } catch (e) { } } });
  }

  function hasFiles(e) {
    return e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf('Files') >= 0;
  }
  function hideDropHint() { dom.dropHint.style.display = 'none'; dom.dropCard.classList.remove('hot'); }

  function syncToolbarState() {
    Array.from($('#segMode').children).forEach(b => b.classList.toggle('on', b.dataset.mode === S.mode));
    dom.btnPair.classList.toggle('on', S.pair);
    dom.btnPair.textContent = S.pair ? '书籍式配对 ✓' : '书籍式配对';
    dom.btnSound.classList.toggle('on', S.sound);
  }

  function updateZoomLabel() {
    dom.zoomLabel.textContent = Math.round(S.zoom * 100) + '%';
    dom.zoomLabel.title = S.zoom === 1 ? '当前为适合页面' : '点击恢复适合页面';
  }

  function toggleFullscreen() {
    try {
      if (!document.fullscreenElement) {
        const req = document.documentElement.requestFullscreen;
        if (req) { const p = req.call(document.documentElement); if (p && p.catch) p.catch(() => { }); }
      } else {
        document.exitFullscreen();
      }
    } catch (e) { }
  }

  function onKey(e) {
    if (e.ctrlKey && (e.key === 'o' || e.key === 'O')) { e.preventDefault(); dom.fileInput.click(); return; }
    if (e.ctrlKey && (e.key === '+' || e.key === '=')) { e.preventDefault(); stepZoom(1); return; }
    if (e.ctrlKey && e.key === '-') { e.preventDefault(); stepZoom(-1); return; }
    if (e.target && /input|textarea/i.test(e.target.tagName)) return;
    if (!S.ready) return;
    switch (e.key) {
      case 'ArrowRight': case 'ArrowDown': case 'PageDown': case ' ': e.preventDefault(); flipNext(); break;
      case 'ArrowLeft': case 'ArrowUp': case 'PageUp': e.preventDefault(); flipPrev(); break;
      case 'Home': e.preventDefault(); goToDoc(0); break;
      case 'End': e.preventDefault(); goToDoc(S.numPages - 1); break;
      case 'f': case 'F': toggleFullscreen(); break;
    }
  }

  function stepZoom(dir) {
    if (!S.ready) return;
    const i = ZOOMS.indexOf(S.zoom);
    let idx = i;
    if (i < 0) {
      // 找到最接近的档位
      let best = 0, d = 9;
      ZOOMS.forEach((z, k) => { const dd = Math.abs(z - S.zoom); if (dd < d) { d = dd; best = k; } });
      idx = best;
    }
    idx = clamp(idx + dir, 0, ZOOMS.length - 1);
    if (ZOOMS[idx] === S.zoom) return;
    S.zoom = ZOOMS[idx];
    updateZoomLabel();
    rebuild();
  }

  /* ---------------- 示例文档 ---------------- */
  function blobToFile(blob, name) {
    return new File([blob], name, { type: blob.type || 'application/octet-stream' });
  }

  async function loadUrl(path) {
    const name = decodeURIComponent((path.split('/').pop() || '文档').split('?')[0]);
    try {
      const res = await fetch(path);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const blob = await res.blob();
      openFile(blobToFile(blob, name));
    } catch (e) {
      toast('打开链接文档失败：' + (e.message || e), 3200);
    }
  }

  async function loadDemo(kind) {
    const name = kind === 'docx' ? '示例文档.docx' : '示例文档.pdf';
    return loadUrl('samples/' + encodeURIComponent(name));
  }

  /* ---------------- 打开文件 ---------------- */
  async function openFile(file) {
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (ext === 'doc') { toast('旧版 .doc 暂不支持，请用 Word 另存为 .docx 后再打开'); return; }
    if (ext !== 'pdf' && ext !== 'docx') { toast('仅支持 PDF 或 Word（.docx）文件'); return; }

    resetDocument();
    S.name = file.name;
    S.size = file.size;
    S.type = ext;
    S.zoom = 1;
    updateZoomLabel();
    hideDropHint();

    setLoader(true, ext === 'pdf' ? '正在读取 PDF…' : '正在解析 Word 文档…', 0);

    try {
      const buf = await file.arrayBuffer();
      if (ext === 'pdf') await parsePdf(buf, file);
      else await parseDocx(buf);

      if (!S.numPages) throw new Error('文档没有可显示的页面');

      S.ready = true;
      dom.welcome.style.display = 'none';
      updateMeta();
      computeLayout();
      buildBook();
      restorePos();
    } catch (err) {
      console.error(err);
      S.ready = false;
      dom.welcome.style.display = 'grid';
      const msg = err && err.name === 'PasswordException'
        ? '该 PDF 已加密，需要密码才能打开'
        : (err && err.message ? '打开失败：' + err.message : '打开失败，请换一个文件试试');
      toast(msg, 3600);
    } finally {
      setLoader(false);
      dom.loaderBar.style.width = '0%';
    }
  }

  function resetDocument() {
    if (S.flip) { try { S.flip.destroy(); } catch (e) { } S.flip = null; }
    if (S.pdf) { try { S.pdf.destroy(); } catch (e) { } S.pdf = null; }
    (S.docxStyles || []).forEach(node => { if (node.parentNode) node.parentNode.removeChild(node); });
    S.docxStyles = [];
    S.docx = null;
    S.pdfPages = [];
    S.numPages = 0;
    S.ready = false;
    S.localStart = 0; S.curDoc = 0;
    renderDone.clear(); renderPending.clear(); jobQueue.length = 0; queuedKeys.clear();
    const b = document.getElementById('book');
    if (b) b.innerHTML = '';
    dom.pageInfo.textContent = '— / —';
    dom.slider.max = 1; dom.slider.value = 1; paintSlider(1);
  }

  function updateMeta() {
    const kind = S.type === 'pdf' ? 'PDF' : 'Word 文档';
    const mb = S.size / 1024 / 1024;
    dom.docTitle.textContent = S.name;
    dom.docTitle.title = S.name;
    dom.docSub.textContent = `${kind} · 共 ${S.numPages} 页 · ${mb < 0.1 ? (S.size / 1024).toFixed(0) + ' KB' : mb.toFixed(1) + ' MB'}`;
  }

  /* ---------------- PDF ---------------- */
  async function parsePdf(buf) {
    const task = pdfjsLib.getDocument({ data: new Uint8Array(buf) });
    task.onProgress = p => {
      if (p && p.total) setLoader(true, '正在读取 PDF…', (p.loaded / p.total) * 96);
      else setLoader(true, '正在读取 PDF…');
    };
    const pdf = await task.promise;
    const p1 = await pdf.getPage(1);
    const vp = p1.getViewport({ scale: 1 });
    S.pdf = pdf;
    S.numPages = pdf.numPages;
    S.aspect = vp.width / vp.height;
    S.pdfPages = new Array(S.numPages);
  }

  function pdfItem(i) {
    if (S.pdfPages[i]) return S.pdfPages[i];
    const wrap = el('div', 'sheet');
    const ph = el('div', 'pg-ph');
    const sp = el('span'); sp.textContent = '第 ' + (i + 1) + ' 页';
    ph.appendChild(sp);
    wrap.appendChild(ph);
    const item = { wrap, ph, canvas: null, task: null };
    S.pdfPages[i] = item;
    return item;
  }

  const renderDone = new Map();      // key -> true
  const renderPending = new Map();   // key -> true
  const queuedKeys = new Set();
  const jobQueue = [];
  let activeJobs = 0;

  function pdfKey(i) { return i + '@' + S.pageW + 'x' + S.pageH + '@' + DPR; }

  function ensurePdf(i) {
    if (!S.pdf || i < 0 || i >= S.numPages) return;
    const key = pdfKey(i);
    if (renderDone.has(key) || renderPending.has(key) || queuedKeys.has(key)) return;
    queuedKeys.add(key);
    jobQueue.push({ i, key });
    pump();
  }

  function pump() {
    while (activeJobs < 2 && jobQueue.length) {
      const job = jobQueue.shift();
      activeJobs++;
      renderPending.set(job.key, true);
      drawPdf(job.i, job.key)
        .catch(() => { })
        .finally(() => {
          activeJobs--;
          renderPending.delete(job.key);
          queuedKeys.delete(job.key);
          if (jobQueue.length) pump();
        });
    }
  }

  async function drawPdf(i, key) {
    const item = S.pdfPages[i];
    if (!item) return;
    const cw = Math.round(S.pageW * DPR);
    const ch = Math.round(S.pageH * DPR);
    if (cw < 2 || ch < 2) return;

    const page = await S.pdf.getPage(i + 1);

    // 该页已有进行中的渲染，先取消，避免同一 canvas 并发
    if (item.task) { try { item.task.cancel(); } catch (e) { } item.task = null; }

    let canvas = item.canvas;
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.className = 'page-canvas';
      item.canvas = canvas;
    }
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cw, ch);

    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(cw / base.width, ch / base.height);
    const vp = page.getViewport({ scale });
    const tx = (cw - vp.width) / 2;
    const ty = (ch - vp.height) / 2;

    const task = page.render({ canvasContext: ctx, viewport: vp, transform: [1, 0, 0, 1, tx, ty] });
    item.task = task;
    await task.promise;
    item.task = null;

    if (!canvas.isConnected) item.wrap.appendChild(canvas);
    if (item.ph && item.ph.style.display !== 'none') item.ph.style.display = 'none';
    renderDone.set(key, true);
  }

  /* ---------------- DOCX ---------------- */
  // CSS 长度（pt/px/in/cm/mm）统一换算成 px
  function lengthToPx(v) {
    if (typeof v === 'number') return v;
    const m = /([0-9]*\.?[0-9]+)\s*(pt|px|in|cm|mm)?/.exec(String(v || ''));
    if (!m) return 0;
    const n = parseFloat(m[1]);
    switch (m[2]) {
      case 'pt': return n * 96 / 72;
      case 'in': return n * 96;
      case 'cm': return n * 96 / 2.54;
      case 'mm': return n * 96 / 25.4;
      default: return n;
    }
  }

  // 把超高的表格按行拆成若干子表格，返回可直接参与分页的条目
  function splitTableRows(it, usable) {
    const tbl = it.node;
    const rows = Array.from(tbl.querySelectorAll(':scope > tr, :scope > tbody > tr, :scope > thead > tr'));
    if (rows.length < 2) return [it];
    const rowH = rows.map(r => r.getBoundingClientRect().height);

    const parts = [];
    let curRows = [];
    let accH = 0;
    rows.forEach((row, i) => {
      if (curRows.length && accH + rowH[i] > usable - 2) {
        parts.push({ rows: curRows, h: accH });
        curRows = []; accH = 0;
      }
      curRows.push(row);
      accH += rowH[i];
    });
    if (curRows.length) parts.push({ rows: curRows, h: accH });
    if (parts.length <= 1) return [it];

    return parts.map((part, i) => {
      const shell = tbl.cloneNode(false);   // 沿用原表的宽度、边框等样式
      Array.from(shell.children).forEach(c => shell.removeChild(c));
      part.rows.forEach(tr => shell.appendChild(tr));
      return { node: shell, h: part.h + 2, gap: i === 0 ? it.gap : 0 };
    });
  }

  // 把一块超出页面高度的 section 按块级元素边界拆成多页
  function splitDocxPages(secs) {
    const out = [];
    for (const sec of secs) {
      const art = sec.querySelector('article');
      if (!art || !art.children.length) { out.push(sec); continue; }

      const cs = getComputedStyle(sec);
      const padT = parseFloat(cs.paddingTop) || 0;
      const padB = parseFloat(cs.paddingBottom) || 0;
      const nominal = lengthToPx(sec.style.minHeight) || lengthToPx(cs.minHeight) || sec.offsetHeight;
      const usable = nominal - padT - padB;

      // 内容没超过一页（或没有可用高度信息）就原样保留
      if (usable < 120 || sec.offsetHeight <= nominal + 4) { out.push(sec); continue; }

      const blocks = Array.from(art.children);

      // 1) 量每块的实际高度，以及它和上一块之间的间距。
      //    块的外边距不在 getBoundingClientRect 的高度里，必须按相邻块的 top/bottom 差值算进来，
      //    否则整页内容会攒够 930px 的“块高”却实际占掉 1200px 以上，被页面裁掉。
      const items = blocks.map((b, i) => {
        const r = b.getBoundingClientRect();
        const prev = i > 0 ? blocks[i - 1].getBoundingClientRect() : null;
        return { node: b, h: r.height, gap: prev ? Math.max(0, r.top - prev.bottom) : 0 };
      });

      // 2) 比一整页还高的表格，按行切成几个子表格再参与分页，避免表格被裁断
      const flat = [];
      for (const it of items) {
        if (it.node.tagName === 'TABLE' && it.h > usable - 2) flat.push(...splitTableRows(it, usable));
        else flat.push(it);
      }

      // 3) 按可用高度累计分组（首块不计顶部间距，末尾留 2px 余量防贴边溢出）
      const groups = [];
      let cur = [];
      let acc = 0;
      for (const it of flat) {
        if (cur.length && acc + it.gap + it.h > usable - 2) {
          groups.push(cur);
          cur = [];
          acc = 0;
        }
        acc += (cur.length ? it.gap : 0) + it.h;
        cur.push(it.node);
      }
      if (cur.length) groups.push(cur);
      if (groups.length <= 1) { out.push(sec); continue; }

      const styleAttr = sec.getAttribute('style') || '';
      const artStyle = art.getAttribute('style');
      for (const group of groups) {
        const s = document.createElement('section');
        s.className = sec.className;
        if (styleAttr) s.setAttribute('style', styleAttr);
        const a = document.createElement('article');
        if (artStyle) a.setAttribute('style', artStyle);
        group.forEach(b => a.appendChild(b));
        s.appendChild(a);
        out.push(s);
      }
      if (sec.parentNode) sec.parentNode.removeChild(sec);
    }
    return out;
  }

  async function parseDocx(buf) {
    const holder = document.createElement('div');
    holder.style.cssText = 'position:absolute;left:-99999px;top:0;width:1000px;';
    document.body.appendChild(holder);

    let secs = [];
    try {
      await docx.renderAsync(buf, holder, null, {
        className: 'docx',
        inWrapper: true,
        breakPages: true,
        experimental: true,
        ignoreLastRenderedPageBreak: true,
        renderHeaders: true,
        renderFooters: true,
        useBase64URL: false
      });
      secs = Array.from(holder.querySelectorAll('section.docx'));
      if (!secs.length) secs = Array.from(holder.querySelectorAll('.docx-wrapper > section'));
    } catch (e) {
      holder.remove();
      throw new Error('Word 文档解析失败，请确认是标准 .docx 文件');
    }

    if (!secs.length) { holder.remove(); throw new Error('文档内容为空'); }

    // docx-preview 把排版样式表 <style> 插在渲染容器内部，容器一移除样式就全丢了：
    // 段落会退回浏览器默认的 16px 外边距，内容被撑高约三分之一，直接溢出页面。
    // 所以先把样式表搬到 <head> 并登记，换文档时统一清理。
    S.docxStyles = (S.docxStyles || []).concat(
      Array.from(holder.querySelectorAll('style')).map(node => document.head.appendChild(node))
    );

    // docx-preview 只按显式分页符断页，长文档会变成一整页超高页面，
    // 这里按块（段落/表格）边界补做自动分页
    secs = splitDocxPages(secs);

    const pages = secs.map(sec => {
      // docx-preview 用 pt 为单位写 style，这里直接量取实际像素尺寸
      const w = Math.round(sec.offsetWidth || 794);
      const h = Math.round(sec.offsetHeight || 1123);
      if (sec.parentNode) sec.parentNode.removeChild(sec);
      const wrap = el('div', 'sheet docx-wrap');
      const content = el('div', 'docx-content');
      content.style.width = w + 'px';
      content.style.height = h + 'px';
      content.appendChild(sec);
      wrap.appendChild(content);
      return { wrap, content, w, h };
    });
    holder.remove();

    S.docx = { pages };
    S.numPages = pages.length;
    S.aspect = pages[0].w / pages[0].h;
  }

  function applyDocxScale() {
    if (!S.docx) return;
    for (const p of S.docx.pages) {
      const k = Math.min(S.pageW / p.w, S.pageH / p.h);
      p.content.style.transform = 'scale(' + k + ')';
      p.content.style.left = Math.round((S.pageW - p.w * k) / 2) + 'px';
      p.content.style.top = Math.round((S.pageH - p.h * k) / 2) + 'px';
    }
  }

  /* ---------------- 布局 ---------------- */
  function computeLayout() {
    const padW = 62, padH = 56;
    const availW = Math.max(240, (dom.viewport.clientWidth || 800) - padW);
    const availH = Math.max(240, (dom.viewport.clientHeight || 600) - padH);
    const asp = S.aspect || Math.SQRT1_2;
    let h;
    if (asp < 0.45) {
      // 超长页面（长图 / 超长单页）：按宽度铺满、允许竖向滚动，
      // 否则按高度适配会把页面缩成又长又窄的一条
      const w = S.mode === 'spread' ? availW / 2 : availW;
      h = Math.min(8000, w / asp);
    } else {
      h = S.mode === 'spread'
        ? Math.min(availH, (availW / 2) / asp)
        : Math.min(availH, availW / asp);
    }
    h = Math.max(260, Math.floor(h));
    S.fitH = h;
    S.pageH = Math.round(h * S.zoom);
    S.pageW = Math.round(S.pageH * asp);
  }

  function pageOffset() {
    return (S.mode === 'spread' && S.pair) ? 1 : 0;
  }

  function blankItem() {
    const d = el('div', 'sheet blank-sheet');
    return d;
  }

  function itemFor(i) {
    if (S.type === 'pdf') return pdfItem(i).wrap;
    return S.docx.pages[i].wrap;
  }

  /* ---------------- 装订 ---------------- */
  function buildBook() {
    if (!S.numPages) return;
    computeLayout();

    if (S.flip) { try { S.flip.destroy(); } catch (e) { } S.flip = null; }
    const old = document.getElementById('book');
    const bookEl = el('div');
    bookEl.id = 'book';
    const bw = S.mode === 'spread' ? S.pageW * 2 : S.pageW;
    bookEl.style.width = bw + 'px';
    bookEl.style.height = S.pageH + 'px';
    if (old) old.replaceWith(bookEl); else dom.bookHolder.appendChild(bookEl);

    const offset = pageOffset();
    let total = S.numPages + offset;
    // 对开模式必须成对，奇数页时尾部补一张空白页，否则最后一页无法翻到
    if (S.mode === 'spread' && total % 2 === 1) total += 1;

    const items = [];
    for (let i = 0; i < total; i++) {
      const doc = i - offset;
      items.push((doc < 0 || doc >= S.numPages) ? blankItem() : itemFor(doc));
    }
    applyDocxScale();

    let startLocal = S.curDoc + offset;
    if (S.mode === 'spread') startLocal = Math.floor(startLocal / 2) * 2;
    startLocal = clamp(startLocal, 0, Math.max(0, total - 1));

    const flip = new St.PageFlip(bookEl, {
      width: S.pageW,          // 注意：该参数为「单页」宽度，对开时库会自动翻倍
      height: S.pageH,
      size: 'fixed',
      usePortrait: S.mode === 'single',
      showCover: false,
      drawShadow: true,
      flippingTime: 760,
      maxShadowOpacity: 0.55,
      showPageCorners: true,
      mobileScrollSupport: false,
      swipeDistance: 24,
      clickEventForward: false,
      // 库自带的“点击翻页”是从贴边位置补完动画，观感像直接跳页；
      // 关掉它，点击改走下面的 flipNext/flipPrev，才有完整的卷页过程
      disableFlipByClick: true,
      useMouseEvents: true,
      startPage: startLocal
    });
    S.flip = flip;

    try { flip.loadFromHTML(items); } catch (e) {
      console.error(e);
      toast('页面加载异常：' + e.message, 3600);
    }

    flip.on('flip', () => { playFlipSound(); prefetch(); });
    flip.on('changeState', e => { if (e.data === 'read') syncFromFlip(); });

    // 点页面左右两侧即翻页（走 flipNext/flipPrev，和按钮一样有卷页动画）；
    // 中间区域留给选字、拖拽等操作不动。拖动页角后浏览器仍会补一个 click，
    // 这里用按下与松开的位移判断，避免拖完又立刻多翻一页。
    let downX = 0, downY = 0;
    bookEl.addEventListener('mousedown', e => { downX = e.clientX; downY = e.clientY; });
    bookEl.addEventListener('mousemove', e => {
      if (!S.flip || S.flip.getState() !== 'read') return;
      const r = bookEl.getBoundingClientRect();
      const x = (e.clientX - r.left) / Math.max(1, r.width);
      bookEl.style.cursor = (x >= 0.70 || x <= 0.30) ? 'pointer' : '';
    });
    bookEl.addEventListener('click', e => {
      if (!S.flip || S.flip.getState() !== 'read') return;
      if (Math.abs(e.clientX - downX) > 8 || Math.abs(e.clientY - downY) > 8) return;
      const r = bookEl.getBoundingClientRect();
      const x = (e.clientX - r.left) / Math.max(1, r.width);
      const lastLocal = S.flip.getPageCount() - (S.mode === 'spread' ? 2 : 1);
      if (x >= 0.70) { if (S.flip.getCurrentPageIndex() < lastLocal) flipNext(); }
      else if (x <= 0.30) { if (S.flip.getCurrentPageIndex() > 0) flipPrev(); }
    });

    // startPage 由库在 loadFromHTML 时应用；这里只等它稳定后同步一次界面，
    // 不要再用 turnToPage 补跳，否则会出现多余的翻页动画和页码漂移
    setTimeout(() => syncFromFlip(true), 160);
  }

  function rebuild() {
    if (!S.ready) return;
    buildBook();
  }

  /* ---------------- 翻页 ---------------- */
  function flipNext() {
    if (!S.flip) return;
    try { S.flip.flipNext(); } catch (e) { }
  }
  function flipPrev() {
    if (!S.flip) return;
    try { S.flip.flipPrev(); } catch (e) { }
  }

  function goToDoc(i) {
    if (!S.flip) return;
    i = clamp(i, 0, S.numPages - 1);
    let local = i + pageOffset();
    if (S.mode === 'spread') local = Math.floor(local / 2) * 2;
    local = clamp(local, 0, Math.max(0, S.flip.getPageCount() - 1));
    try { S.flip.turnToPage(local); } catch (e) { }
    S.localStart = local;
    S.curDoc = Math.max(0, local - pageOffset());
    updateUI();
    prefetch();
    savePos();
  }

  function jumpToInput() {
    if (!S.ready) return;
    const v = parseInt(dom.jump.value, 10);
    if (!isNaN(v) && v >= 1 && v <= S.numPages) goToDoc(v - 1);
    else dom.jump.value = Math.min(S.numPages, Math.max(1, S.curDoc + 1));
  }

  /* ---------------- 同步界面 ---------------- */
  function syncFromFlip(silent) {
    if (!S.flip || !S.ready) return;
    let local = 0;
    try { local = S.flip.getCurrentPageIndex(); } catch (e) { }
    if (S.mode === 'spread') local -= local % 2;
    S.localStart = local;
    S.curDoc = Math.max(0, local - pageOffset());
    updateUI();
    prefetch();
    evictFarPages(S.curDoc);
    if (!silent) savePos();
  }

  // 长时间阅读大文档时，释放远离当前位置的页面画布，控制内存占用
  function evictFarPages(cur) {
    if (!S.pdf) return;
    const keep = 10;
    for (let i = 0; i < S.pdfPages.length; i++) {
      const it = S.pdfPages[i];
      if (!it || !it.canvas || it.canvas.width < 2) continue;
      if (Math.abs(i - cur) <= keep) continue;
      try {
        it.canvas.width = 1;
        it.canvas.height = 1;
        it.canvas.remove();
      } catch (e) { }
      if (it.ph) it.ph.style.display = '';
      renderDone.delete(pdfKey(i));
    }
  }

  function updateUI() {
    if (!S.numPages) return;
    const total = S.numPages;
    const start = clamp(S.curDoc, 0, total - 1);
    const shown = S.mode === 'spread' ? Math.min(2, total - start) : 1;
    dom.pageInfo.textContent = shown === 2
      ? `第 ${start + 1}–${start + 2} 页 / 共 ${total} 页`
      : `第 ${start + 1} 页 / 共 ${total} 页`;

    dom.slider.min = 1;
    dom.slider.max = total;
    dom.slider.value = start + 1;
    paintSlider(start + 1);

    dom.jump.min = 1;
    dom.jump.max = total;
    if (document.activeElement !== dom.jump) dom.jump.value = start + 1;

    dom.prev.disabled = S.localStart <= 0;
    dom.next.disabled = S.localStart >= (S.flip ? S.flip.getPageCount() : total) - (S.mode === 'spread' ? 2 : 1);
  }

  function paintSlider(v) {
    const max = Number(dom.slider.max) || 1;
    const min = Number(dom.slider.min) || 1;
    const pct = max > min ? ((v - min) / (max - min)) * 100 : 0;
    dom.slider.style.setProperty('--fill', pct + '%');
  }

  /* ---------------- 预渲染 ---------------- */
  function prefetch() {
    if (!S.pdf) return;
    const cur = Math.max(0, S.curDoc);
    const n = S.mode === 'spread' ? 2 : 1;
    const list = [];
    for (let d = 0; d < n; d++) list.push(cur + d);
    [n, -n, n * 2, n * 3, -n * 2, n * 4].forEach(step => {
      for (let k = 0; k < n; k++) list.push(cur + step + k);
    });
    const seen = new Set();
    list.forEach(i => {
      if (i < 0 || i >= S.numPages || seen.has(i)) return;
      seen.add(i);
      ensurePdf(i);
    });
  }

  /* ---------------- 位置记忆 ---------------- */
  function posKey() { return 'flipreader:pos:' + S.name + ':' + S.size; }

  function savePos() {
    try { localStorage.setItem(posKey(), String(S.curDoc)); } catch (e) { }
  }

  function restorePos() {
    let p = 0;
    try { p = parseInt(localStorage.getItem(posKey()) || '0', 10) || 0; } catch (e) { }
    if (p > 0 && p < S.numPages) {
      goToDoc(p);
      toast('已回到上次阅读的第 ' + (p + 1) + ' 页', 1800);
    } else {
      S.curDoc = 0;
      goToDoc(0);
    }
  }

  /* ---------------- 翻页音效 ---------------- */
  let audioCtx = null;
  function playFlipSound() {
    if (!S.sound) return;
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const dur = 0.2, sr = audioCtx.sampleRate;
      const buf = audioCtx.createBuffer(1, Math.floor(sr * dur), sr);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i++) {
        const t = i / data.length;
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, 2.4);
      }
      const src = audioCtx.createBufferSource(); src.buffer = buf;
      const bp = audioCtx.createBiquadFilter(); bp.type = 'bandpass';
      bp.frequency.value = 1500; bp.Q.value = 0.7;
      const g = audioCtx.createGain(); g.gain.value = 0.14;
      src.connect(bp); bp.connect(g); g.connect(audioCtx.destination);
      src.start();
    } catch (e) { }
  }

  /* ---------------- 启动 ---------------- */
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  // 便于调试
  window.__reader = S;
  window.__readerOpen = openFile;
})();
