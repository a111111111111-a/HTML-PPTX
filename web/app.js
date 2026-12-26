/* ============================================================
 * HTML 演示编辑器 · 前端逻辑（原生 JS，无第三方依赖）
 * ============================================================ */
(function () {
  'use strict';

  // ---------------------------------------------------------
  // 小工具
  // ---------------------------------------------------------
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const round2 = (n) => Math.round(n * 100) / 100;

  function debounce(fn, ms) {
    let timer = null;
    return function (...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), ms);
    };
  }

  function formatBytes(n) {
    if (!n && n !== 0) return '—';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }

  function formatDate(ms) {
    if (!ms) return '—';
    const d = new Date(ms);
    const p = (x) => String(x).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function isEditableTarget(t) {
    if (!t || !t.tagName) return false;
    const tag = t.tagName.toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable === true;
  }

  const KIND_LABEL = { multi: '多文件工程', single: '单文件离线版', page: '单页 HTML' };

  // ---------------------------------------------------------
  // 全局状态
  // ---------------------------------------------------------
  const S = {
    token: '', root: '', rootName: '', version: '',
    initialDeck: '',
    user: null, canManageUsers: false, isLocal: false,
    collab: { discussions: [], annotations: [] }, collabDeck: null,
    decks: [],
    deck: null, current: 0,
    scale: 1, fitScale: 1, zoomMode: 'fit', zoom: 1,
    selected: null, editing: null,
    frameState: null,       // { scripts, doctype, ready }
    drag: null, resize: null, pendingEdit: null,
    history: [], future: [],
    dirty: false, saving: false,
    lastClickEl: null, lastClickTime: 0,
    thumbEls: new Map(),
    thumbObserver: null,
    thumbPending: new Set(), thumbTimer: null,
    outlineData: [], crumbEls: [],
    preview: null, modalResize: null,
    ribbonTab: 'home',
    thumbDrag: null,
    pickerCards: [], pickerObserver: null,
    imageCallback: null,
  };

  const SCRIPT_RE = /<script\b[^>]*>[\s\S]*?<\/script\s*>/gi;
  const SCRIPT_COMMENT_RE = /<!--__PPT_EDITOR_SCRIPT_(\d+)__-->/g;

  const EDITOR_UI_CSS = [
    '*, *::before, *::after { animation: none !important; transition: none !important; }',
    'html { overflow: hidden !important; }',
    '[contenteditable="true"] { outline: 2px solid #e8452c !important; outline-offset: 4px !important; cursor: text !important; }',
    '[contenteditable="true"] * { cursor: text !important; }',
    '::selection { background: rgba(232,69,44,.22) !important; }',
    'img { -webkit-user-drag: none; }',
    'a, button, label, input, select, textarea { cursor: default; }',
  ].join('\n');

  const THUMB_UI_CSS = [
    '*, *::before, *::after { animation: none !important; transition: none !important; }',
    'html, body { overflow: hidden !important; }',
    'a, button, input, select, textarea, video { pointer-events: none !important; }',
  ].join('\n');

  // Liquid Glass（github.com/bilalgursen/liquid-glass 的视觉）纯 CSS 兼容层。
  // 原版是 React 19 + Tailwind v4 的 WebGL 控件；这里用 backdrop-filter 实现不依赖 React 的玻璃质感。
  const LIQUID_GLASS_CSS = `
/* ppt-editor · Liquid Glass CSS compatibility layer (visual fallback for github.com/bilalgursen/liquid-glass) */
[data-liquid-glass] {
  position: relative;
  isolation: isolate;
  border-radius: 28px !important;
  border: 1px solid rgba(255, 255, 255, .52) !important;
  background:
    linear-gradient(135deg, rgba(255, 255, 255, .40), rgba(255, 255, 255, .08) 46%, rgba(255, 255, 255, .22)),
    radial-gradient(120% 120% at 0% 0%, rgba(255, 255, 255, .42), transparent 55%),
    rgba(130, 170, 255, .12) !important;
  -webkit-backdrop-filter: blur(22px) saturate(175%) brightness(1.05) !important;
  backdrop-filter: blur(22px) saturate(175%) brightness(1.05) !important;
  box-shadow:
    0 24px 60px rgba(15, 23, 42, .28),
    inset 0 1px 0 rgba(255, 255, 255, .80),
    inset 0 -16px 26px rgba(255, 255, 255, .08) !important;
  overflow: hidden;
  transition: transform .35s cubic-bezier(.2, .8, .2, 1), box-shadow .35s ease;
}
[data-liquid-glass]::before {
  content: "";
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background:
    radial-gradient(90% 55% at 22% 0%, rgba(255, 255, 255, .66), transparent 60%),
    linear-gradient(115deg, transparent 30%, rgba(255, 255, 255, .26) 42%, transparent 54%);
  mix-blend-mode: screen;
  pointer-events: none;
  z-index: 0;
}
[data-liquid-glass] > * { position: relative; z-index: 1; }
[data-liquid-glass]:hover {
  box-shadow: 0 30px 70px rgba(15, 23, 42, .34), inset 0 1px 0 rgba(255, 255, 255, .85), inset 0 -16px 26px rgba(255, 255, 255, .10) !important;
}
@media (prefers-reduced-motion: reduce) { [data-liquid-glass] { transition: none; } }
`.trim();

  let tiltSourceCache = null;

  // ---------------------------------------------------------
  // API 封装
  // ---------------------------------------------------------
  async function api(path, opts) {
    opts = opts || {};
    const init = { method: opts.method || 'GET', headers: {} };
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.headers['X-Editor-Token'] = S.token;
      init.body = JSON.stringify(opts.body);
    }
    let res;
    try {
      res = await fetch(path, init);
    } catch (err) {
      throw new Error('无法连接编辑器服务，请确认 python html_ppt_editor.py 仍在运行');
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (err) { /* ignore */ }
    if (!res.ok) {
      if (res.status === 401 && path.indexOf('/api/auth/') !== 0) {
        // 登录过期 / 被管理员删除账号 → 回到登录页
        setTimeout(() => { location.reload(); }, 500);
      }
      throw new Error((data && data.error) || ('请求失败（HTTP ' + res.status + '）'));
    }
    return data;
  }

  // ---------------------------------------------------------
  // 提示 / 模态框
  // ---------------------------------------------------------
  function toast(msg, kind, ms) {
    const root = $('#toastRoot');
    const el = document.createElement('div');
    el.className = 'toast' + (kind ? ' ' + kind : '');
    el.textContent = msg;
    root.appendChild(el);
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 300);
    }, ms || (kind === 'error' ? 4200 : 2400));
  }

  function openModal(html, cls) {
    const box = $('#modalBox');
    box.className = 'modal' + (cls ? ' ' + cls : '');
    box.innerHTML = html;
    $('#modalBackdrop').classList.remove('hidden');
    // 把焦点从画布 iframe / 输入框收回，保证 Esc 等快捷键在父窗口生效
    try {
      if (document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
      }
    } catch (err) { /* ignore */ }
  }

  function closeModal() {
    const bd = $('#modalBackdrop');
    if (bd.classList.contains('hidden')) return;
    bd.classList.add('hidden');
    const box = $('#modalBox');
    box.className = 'modal';
    box.innerHTML = '';
    if (S.modalResize) {
      window.removeEventListener('resize', S.modalResize);
      S.modalResize = null;
    }
    S.preview = null;
  }

  // ---------------------------------------------------------
  // 选择文稿（主页）
  // ---------------------------------------------------------
  function showView(name) {
    $('#pickerView').classList.toggle('hidden', name !== 'picker');
    $('#editorView').classList.toggle('hidden', name !== 'editor');
    const lv = $('#loginView');
    if (lv) lv.classList.toggle('hidden', name !== 'login');
  }

  function updateUserChrome() {
    const chip = $('#userChip');
    if (chip) {
      const u = S.user;
      chip.textContent = u ? ((u.display_name || u.username) + (u.role === 'admin' ? ' · 管理员' : '')) : '';
      chip.title = u ? ('@' + u.username + ' · ' + (u.role === 'admin' ? '管理员' : '成员')) : '';
    }
    const adminBtn = $('#btnAdminUsers');
    if (adminBtn) adminBtn.classList.toggle('hidden', !S.canManageUsers);
  }

  async function refreshBootstrap() {
    const data = await api('/api/bootstrap');
    S.token = data.token;
    S.root = data.root;
    S.rootName = data.rootName;
    S.version = data.version;
    S.decks = data.decks || [];
    S.initialDeck = data.initialDeck || '';
    S.user = data.user || S.user || null;
    S.canManageUsers = !!data.canManageUsers;
    S.isLocal = !!data.isLocal;
    updateUserChrome();
    $('#versionChip').textContent = 'v' + S.version;
    renderPicker();
  }

  function renderPicker() {
    const rootInput = $('#rootPathInput');
    if (rootInput) rootInput.value = S.root || '';
    $('#deckCount').textContent = S.decks.length;
    const grid = $('#deckGrid');
    const empty = $('#deckEmpty');
    if (!S.decks.length) {
      grid.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');
    grid.innerHTML = S.decks.map((d) => {
      const kindLabel = KIND_LABEL[d.kind] || d.kind;
      const title = d.title || d.name;
      return `
        <article class="deck-card" data-id="${esc(d.id)}" tabindex="0" role="button" aria-label="打开 ${esc(title)}">
          <div class="deck-cover" data-w="${d.width}" data-h="${d.height}">
            <div class="deck-cover-frame"><iframe tabindex="-1" title="预览" data-src="/api/slide-preview?id=${encodeURIComponent(d.id)}&amp;index=0"></iframe></div>
            <div class="deck-cover-loader"><span class="spinner"></span></div>
            <span class="deck-badge kind-${esc(d.kind)}">${esc(kindLabel)}</span>
            <span class="deck-count">${d.slideCount} 页</span>
          </div>
          <div class="deck-body">
            <div class="deck-title">${esc(title)}</div>
            <div class="deck-meta"><span>${d.width} × ${d.height}</span><i class="dot"></i><span>${formatBytes(d.size)}</span></div>
            <div class="deck-path" title="${esc(d.id)}">${esc(d.id)}</div>
            <div class="deck-foot"><span>${formatDate(d.modified)} 修改</span><span class="deck-open">打开编辑 <svg class="ic"><use href="#i-chev-right"></use></svg></span></div>
          </div>
        </article>`;
    }).join('');

    S.pickerCards = $$('.deck-card', grid);
    S.pickerCards.forEach((card) => {
      const id = card.dataset.id;
      card.addEventListener('click', () => openDeck(id, 1));
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openDeck(id, 1); }
      });
    });

    layoutPickerCovers();
    if (S.pickerObserver) S.pickerObserver.disconnect();
    if ('IntersectionObserver' in window) {
      S.pickerObserver = new IntersectionObserver((entries) => {
        entries.forEach((en) => {
          if (en.isIntersecting) {
            loadPickerCover(en.target.closest('.deck-card'));
            S.pickerObserver.unobserve(en.target);
          }
        });
      }, { rootMargin: '320px' });
      S.pickerCards.forEach((c) => S.pickerObserver.observe(c.querySelector('.deck-cover')));
    } else {
      S.pickerCards.forEach(loadPickerCover);
    }
  }

  function loadPickerCover(card) {
    if (!card || card._coverStarted) return;
    card._coverStarted = true;
    const ifr = card.querySelector('.deck-cover-frame iframe');
    const src = ifr && ifr.dataset.src;
    if (!src) return;
    ifr.addEventListener('load', () => {
      const loader = card.querySelector('.deck-cover-loader');
      if (loader) loader.remove();
      layoutOneCover(card);
    }, { once: true });
    ifr.src = src;
    layoutOneCover(card);
  }

  function layoutOneCover(card) {
    if (!card || !card.isConnected) return;
    const cover = card.querySelector('.deck-cover');
    const ifr = card.querySelector('.deck-cover-frame iframe');
    if (!cover || !ifr) return;
    const w = Number(cover.dataset.w) || 1920;
    const h = Number(cover.dataset.h) || 1080;
    const cw = cover.clientWidth;
    const ch = cover.clientHeight;
    if (!cw) return;
    const s = Math.min(cw / w, ch / h);
    ifr.style.width = w + 'px';
    ifr.style.height = h + 'px';
    ifr.style.transform = 'scale(' + s + ')';
    ifr.style.left = Math.round((cw - w * s) / 2) + 'px';
    ifr.style.top = Math.round((ch - h * s) / 2) + 'px';
  }

  function layoutPickerCovers() {
    S.pickerCards.forEach(layoutOneCover);
  }

  // ---------------------------------------------------------
  // 打开 / 关闭文稿
  // ---------------------------------------------------------
  function parseHash() {
    const raw = (location.hash || '').replace(/^#/, '');
    const params = new URLSearchParams(raw);
    return { deck: params.get('deck') || '', slide: Number(params.get('slide')) || 1 };
  }

  function writeHash() {
    if (S.deck) {
      try {
        history.replaceState(null, '', '#deck=' + encodeURIComponent(S.deck.id) + '&slide=' + (S.current + 1));
      } catch (err) { /* ignore */ }
    } else {
      try { history.replaceState(null, '', location.pathname + location.search); } catch (err) { /* ignore */ }
    }
  }

  async function openDeck(id, slideNo) {
    if (S.deck && S.dirty) {
      if (!confirm('当前演示有未保存的修改，离开后将丢失。仍要离开吗？')) return;
    }
    let res;
    try {
      res = await api('/api/deck?id=' + encodeURIComponent(id));
    } catch (err) {
      toast('打开失败：' + err.message, 'error');
      return;
    }
    S.deck = res.deck;
    S.current = clamp((Number(slideNo) || 1) - 1, 0, S.deck.slides.length - 1);
    S.history = []; S.future = [];
    S.dirty = false; S.saving = false;
    S.selected = null; S.editing = null; S.drag = null; S.resize = null;
    S.frameState = null;
    S.thumbPending.clear();
    S.lastClickEl = null; S.lastClickTime = 0;
    S.collab = { discussions: [], annotations: [] };
    S.collabDeck = null;

    $('#docName').textContent = S.deck.title || S.deck.name;
    $('#docName').title = S.deck.title || '';
    $('#docPath').textContent = S.deck.id;
    document.title = S.deck.title + ' · HTML 演示编辑器';

    showView('editor');
    resetInspector();
    renderThumbnails();
    renderOutline();
    setRibbonTab('home');
    setRightTab('slide');
    updateSaveState();
    updateDeckChrome();
    updateHistoryButtons();
    await loadSlide(S.current, { skipCommit: true });
    writeHash();
    refreshCollab();
  }

  function closeDeckToPicker() {
    if (S.dirty && !confirm('当前演示有未保存的修改，返回列表后将丢失。仍要离开吗？')) return;
    if (S.deck) { S.dirty = false; reportActivity(true); }
    S.deck = null;
    S.dirty = false;
    S.selected = null;
    S.editing = null;
    S.frameState = null;
    S.history = []; S.future = [];
    S.collab = { discussions: [], annotations: [] }; S.collabDeck = null;
    const frame = $('#slideFrame');
    frame.removeAttribute('srcdoc');
    frame.src = 'about:blank';
    if (S.thumbObserver) { S.thumbObserver.disconnect(); S.thumbObserver = null; }
    clearTimeout(S.thumbTimer);
    S.thumbEls.clear();
    $('#thumbList').innerHTML = '';
    document.title = 'HTML 演示编辑器';
    showView('picker');
    writeHash();
    refreshBootstrap().catch((err) => toast(err.message, 'error'));
  }

  async function reloadDeckFromDisk() {
    if (!S.deck) return;
    if (S.dirty && !confirm('重新载入会丢弃所有未保存的修改，确定继续吗？')) return;
    const id = S.deck.id;
    const slide = S.current + 1;
    S.dirty = false;
    await openDeck(id, slide);
    toast('已从磁盘重新载入文稿');
  }

  function updateDeckChrome() {
    updateStatus();
  }

  // ---------------------------------------------------------
  // 文档准备 / 序列化
  // ---------------------------------------------------------
  function splitScripts(html) {
    const scripts = [];
    const doc = String(html).replace(SCRIPT_RE, (m) => {
      const i = scripts.length;
      scripts.push(m);
      return '<!--__PPT_EDITOR_SCRIPT_' + i + '__-->';
    });
    const dm = doc.match(/^\s*<!DOCTYPE[^>]*>/i);
    return { doc, scripts, doctype: dm ? dm[0].trim() : '' };
  }

  function injectHead(doc, injection) {
    if (/<head\b[^>]*>/i.test(doc)) {
      return doc.replace(/<head\b[^>]*>/i, (m) => m + injection);
    }
    if (/<html\b[^>]*>/i.test(doc)) {
      return doc.replace(/<html\b[^>]*>/i, (m) => m + '<head>' + injection + '</head>');
    }
    return injection + doc;
  }

  function buildEditDoc(html) {
    const parts = splitScripts(html);
    let injection = '<base data-ppt-editor-base href="' + esc(S.deck.baseUrl || '') + '">';
    if (S.deck.sharedCss) injection += '<style data-ppt-editor-shared>' + S.deck.sharedCss + '</style>';
    injection += '<style data-ppt-editor-ui>' + EDITOR_UI_CSS + '</style>';
    return { doc: injectHead(parts.doc, injection), scripts: parts.scripts, doctype: parts.doctype };
  }

  function buildThumbDoc(html) {
    const parts = splitScripts(html);
    let injection = '<base data-ppt-editor-base href="' + esc(S.deck.baseUrl || '') + '">';
    if (S.deck.sharedCss) injection += '<style data-ppt-editor-shared>' + S.deck.sharedCss + '</style>';
    injection += '<style data-ppt-editor-ui>' + THUMB_UI_CSS + '</style>';
    return injectHead(parts.doc, injection);
  }

  function buildPreviewDoc(html) {
    let injection = '<base data-ppt-editor-base href="' + esc(S.deck.baseUrl || '') + '">';
    if (S.deck.sharedCss) injection += '<style data-ppt-editor-shared>' + S.deck.sharedCss + '</style>';
    return injectHead(html, injection);
  }

  function getFrameDoc() {
    const frame = $('#slideFrame');
    try { return frame.contentDocument; } catch (err) { return null; }
  }

  function serializeCurrent() {
    if (!S.deck) return '';
    if (!S.frameState || !S.frameState.ready) return S.deck.slides[S.current].html;
    const doc = getFrameDoc();
    if (!doc || !doc.documentElement) return S.deck.slides[S.current].html;

    const clone = doc.documentElement.cloneNode(true);
    const drop = 'base[data-ppt-editor-base], style[data-ppt-editor-ui], style[data-ppt-editor-shared]';
    clone.querySelectorAll(drop).forEach((n) => n.remove());
    clone.querySelectorAll('[contenteditable]').forEach((n) => n.removeAttribute('contenteditable'));
    clone.querySelectorAll('[spellcheck]').forEach((n) => n.removeAttribute('spellcheck'));
    const all = clone.querySelectorAll('*');
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (el.attributes && el.attributes.length) {
        for (let j = el.attributes.length - 1; j >= 0; j--) {
          const name = el.attributes[j].name;
          if (name.indexOf('data-ppt-editor') === 0) el.removeAttribute(name);
        }
      }
    }
    const scripts = S.frameState.scripts || [];
    let html = clone.outerHTML.replace(SCRIPT_COMMENT_RE, (m, idx) => {
      const s = scripts[Number(idx)];
      return s == null ? m : s;
    });
    const dt = S.frameState.doctype || '';
    return (dt ? dt + '\n' : '') + html;
  }

  function commitSlide() {
    if (!S.deck) return;
    if (!S.frameState || !S.frameState.ready) return;
    const html = serializeCurrent();
    S.deck.slides[S.current].html = html;
  }

  // ---------------------------------------------------------
  // 加载幻灯片
  // ---------------------------------------------------------
  let frameToken = 0;

  function showCanvasLoading(flag) {
    $('#canvasLoading').classList.toggle('hidden', !flag);
  }

  function attachFrame(doc, win) {
    doc.addEventListener('pointerdown', onFramePointerDown, true);
    doc.addEventListener('pointermove', onFramePointerMove, true);
    doc.addEventListener('pointerup', onFramePointerUp, true);
    doc.addEventListener('pointercancel', onFramePointerUp, true);
    doc.addEventListener('keydown', onFrameKeyDown, true);
    doc.addEventListener('input', onFrameInput, true);
    doc.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); }, true);
    doc.addEventListener('dragstart', (e) => e.preventDefault(), true);
    doc.addEventListener('contextmenu', (e) => e.preventDefault(), true);
    doc.addEventListener('scroll', updateOverlay, true);
    // 焦点离开画布（点了工具条 / 属性面板 / 弹窗）时自动结束文字编辑
    win.addEventListener('blur', () => {
      if (S.editing) endTextEditing();
    });
  }

  async function loadSlide(index, opts) {
    opts = opts || {};
    if (!S.deck) return;
    if (!opts.skipCommit) {
      endTextEditing();
      commitSlide();
    }
    S.selected = null;
    S.drag = null;
    S.resize = null;
    S.pendingEdit = null;
    S.editing = null;
    S.lastClickEl = null; S.lastClickTime = 0;
    S.current = clamp(index, 0, S.deck.slides.length - 1);
    S.frameState = null;

    const slide = S.deck.slides[S.current];
    const prepared = buildEditDoc(slide.html);
    const token = ++frameToken;
    showCanvasLoading(true);
    showCanvas(true);
    const frame = $('#slideFrame');

    return new Promise((resolve) => {
      const onLoad = () => {
        if (token !== frameToken) return;
        frame.removeEventListener('load', onLoad);
        let doc = null, win = null;
        try {
          doc = frame.contentDocument;
          win = frame.contentWindow;
        } catch (err) { /* ignore */ }
        if (!doc) { resolve(); return; }
        attachFrame(doc, win);
        S.frameState = { scripts: prepared.scripts, doctype: prepared.doctype, ready: true };
        showCanvasLoading(false);
        applyScale();
        // 切页时保留「批注 / 讨论」标签页，方便连续查看；其它情况回到幻灯片面板
        setRightTab((S.rightTab === 'notes' || S.rightTab === 'discuss') ? S.rightTab : 'slide');
        updateOverlay();
        refreshInspector();
        syncToolbarFromSelection();
        updateStatus();
        updateSlideNav();
        updateThumbActive();
        writeHash();
        updateHistoryButtons();
        resolve();
      };
      frame.addEventListener('load', onLoad);
      frame.srcdoc = prepared.doc;
    });
  }

  function showCanvas(flag) {
    $('#slideCanvas').style.visibility = flag ? 'visible' : 'hidden';
  }

  async function gotoSlide(index) {
    if (!S.deck) return;
    index = clamp(index, 0, S.deck.slides.length - 1);
    if (index === S.current) return;
    await loadSlide(index);
  }

  // ---------------------------------------------------------
  // 缩放
  // ---------------------------------------------------------
  function computeFitScale() {
    if (!S.deck) return 1;
    const area = $('#canvasScroll');
    const availW = Math.max(200, area.clientWidth - 76);
    const availH = Math.max(200, area.clientHeight - 58);
    return Math.min(availW / S.deck.width, availH / S.deck.height);
  }

  function applyScale() {
    if (!S.deck) return;
    S.fitScale = computeFitScale();
    S.scale = S.zoomMode === 'fit' ? S.fitScale : S.zoom;
    S.scale = clamp(S.scale, 0.05, 4);
    const W = S.deck.width, H = S.deck.height;
    const canvas = $('#slideCanvas');
    const frame = $('#slideFrame');
    frame.style.width = W + 'px';
    frame.style.height = H + 'px';
    frame.style.transform = 'scale(' + S.scale + ')';
    canvas.style.width = Math.round(W * S.scale) + 'px';
    canvas.style.height = Math.round(H * S.scale) + 'px';
    updateZoomUi();
    updateOverlay();
    layoutAllThumbs();
  }

  function updateZoomUi() {
    const pct = Math.round(S.scale * 100);
    $('#zoomLabel').textContent = pct + '%';
    const slider = $('#zoomSlider');
    slider.value = String(clamp(Math.round(S.scale * 100), 10, 200));
    const fitBtn = $('#btnZoomFit');
    if (fitBtn) fitBtn.classList.toggle('is-active', S.zoomMode === 'fit');
  }

  function setZoom(mode, value) {
    if (!S.deck) return;
    S.zoomMode = mode;
    if (mode !== 'fit' && value) S.zoom = clamp(value, 0.05, 4);
    applyScale();
  }

  // ---------------------------------------------------------
  // 缩略图
  // ---------------------------------------------------------
  function renderThumbnails() {
    const list = $('#thumbList');
    if (S.thumbObserver) { S.thumbObserver.disconnect(); S.thumbObserver = null; }
    list.innerHTML = '';
    S.thumbEls.clear();
    const W = S.deck.width, H = S.deck.height;

    S.deck.slides.forEach((sl, i) => {
      const item = document.createElement('div');
      item.className = 'thumb-item' + (i === S.current ? ' active' : '');
      item.dataset.index = String(i);
      item.draggable = true;
      item.title = sl.label;
      item.innerHTML =
        '<span class="thumb-num">' + (i + 1) + '</span>' +
        '<div class="thumb-box"><div class="thumb-skeleton"></div><iframe tabindex="-1" title="第 ' + (i + 1) + ' 页缩略图"></iframe></div>' +
        '<div class="thumb-label">' + esc(sl.label) + '</div>';
      const box = item.querySelector('.thumb-box');
      box.style.aspectRatio = W + ' / ' + H;
      const ifr = box.querySelector('iframe');
      ifr.style.width = W + 'px';
      ifr.style.height = H + 'px';
      list.appendChild(item);
      S.thumbEls.set(i, { item: item, box: box, iframe: ifr, loaded: false });
    });
    $('#lpCount').textContent = String(S.deck.slides.length);

    if ('IntersectionObserver' in window) {
      S.thumbObserver = new IntersectionObserver((entries) => {
        entries.forEach((en) => {
          if (en.isIntersecting) {
            const i = Number(en.target.dataset.index);
            loadThumb(i);
            if (S.thumbObserver) S.thumbObserver.unobserve(en.target);
          }
        });
      }, { root: list, rootMargin: '260px' });
      S.thumbEls.forEach((t) => S.thumbObserver.observe(t.item));
    } else {
      S.thumbEls.forEach((_, i) => loadThumb(i));
    }
    layoutAllThumbs();
    updateSlideNav();
  }

  function loadThumb(i) {
    const t = S.thumbEls.get(i);
    if (!t || t.loaded) return;
    t.loaded = true;
    t.iframe.addEventListener('load', () => {
      const sk = t.box.querySelector('.thumb-skeleton');
      if (sk) sk.remove();
      layoutThumb(i);
    }, { once: true });
    t.iframe.srcdoc = buildThumbDoc(S.deck.slides[i].html);
  }

  function layoutThumb(i) {
    const t = S.thumbEls.get(i);
    if (!t || !S.deck) return;
    const w = t.box.clientWidth;
    if (!w) return;
    t.iframe.style.transform = 'scale(' + (w / S.deck.width) + ')';
  }

  function layoutAllThumbs() {
    S.thumbEls.forEach((_, i) => layoutThumb(i));
  }

  function updateThumbActive() {
    S.thumbEls.forEach((t, i) => {
      t.item.classList.toggle('active', i === S.current);
      if (i === S.current) {
        try { t.item.scrollIntoView({ block: 'nearest' }); } catch (err) { /* ignore */ }
      }
    });
    updateSlideNav();
  }

  function updateSlideNav() {
    if (!S.deck) return;
    const prev = $('#btnPrevSlide'), next = $('#btnNextSlide');
    if (prev) prev.disabled = S.current <= 0;
    if (next) next.disabled = S.current >= S.deck.slides.length - 1;
  }

  function scheduleThumbRefresh(index) {
    const i = index == null ? S.current : index;
    if (i === S.current) commitSlide();
    S.thumbPending.add(i);
    clearTimeout(S.thumbTimer);
    S.thumbTimer = setTimeout(() => {
      const idxs = Array.from(S.thumbPending);
      S.thumbPending.clear();
      if (!S.deck) return;
      idxs.forEach((k) => {
        const t = S.thumbEls.get(k);
        if (!t || !t.loaded) return;
        t.iframe.srcdoc = buildThumbDoc(S.deck.slides[k].html);
      });
    }, 280);
  }

  function refreshCurrentThumbNow() {
    commitSlide();
    const t = S.thumbEls.get(S.current);
    if (!t) return;
    if (!t.loaded) { loadThumb(S.current); return; }
    t.iframe.srcdoc = buildThumbDoc(S.deck.slides[S.current].html);
  }

  // ---------------------------------------------------------
  // 大纲
  // ---------------------------------------------------------
  function hasDirectText(el) {
    if (!el) return false;
    const nodes = el.childNodes;
    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i].nodeType === 3 && nodes[i].nodeValue && nodes[i].nodeValue.trim().length) return true;
    }
    return false;
  }

  function extractOutline(html) {
    const out = [];
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      doc.querySelectorAll('script,style,noscript,template,title').forEach((n) => n.remove());
      if (!doc.body) return out;
      const els = doc.body.querySelectorAll('*');
      const seen = new Set();
      for (let i = 0; i < els.length && out.length < 28; i++) {
        const el = els[i];
        const tag = el.tagName.toUpperCase();
        if (tag === 'BR' || tag === 'SVG' || tag === 'PATH' || tag === 'IMG' || tag === 'VIDEO' || tag === 'CANVAS') continue;
        if (!hasDirectText(el)) continue;
        if (el.parentElement && el.parentElement !== doc.body && hasDirectText(el.parentElement)) continue;
        const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (text.length < 2) continue;
        if (seen.has(text)) continue;
        seen.add(text);
        out.push(text);
      }
    } catch (err) { /* ignore */ }
    return out;
  }

  function renderOutline() {
    if (!S.deck) return;
    S.outlineData = S.deck.slides.map((sl, i) => ({
      index: i, label: sl.label, lines: extractOutline(sl.html),
    }));
    paintOutline();
  }

  function paintOutline() {
    const list = $('#outlineList');
    if (!list) return;
    const q = ($('#outlineSearch').value || '').trim().toLowerCase();
    let html = '';
    let total = 0;
    S.outlineData.forEach((g) => {
      const slideHit = !q || g.label.toLowerCase().indexOf(q) >= 0;
      const lines = g.lines.filter((l) => slideHit || l.toLowerCase().indexOf(q) >= 0);
      if (q && !slideHit && !lines.length) return;
      total += lines.length;
      html += '<div class="outline-group"><div class="outline-slide"><span class="oi">' + String(g.index + 1).padStart(2, '0') + '</span>' +
        esc(g.label) + '</div>';
      lines.forEach((l) => {
        const short = l.length > 72 ? l.slice(0, 72) + '…' : l;
        html += '<button class="outline-line" data-slide="' + g.index + '" data-text="' + esc(l) + '" title="' + esc(short) + '">' + esc(short) + '</button>';
      });
      html += '</div>';
    });
    if (!html) {
      html = '<div class="outline-empty">' + (q ? '没有匹配「' + esc(q) + '」的文字' : '这份文稿里没有可列出的文字') + '</div>';
    }
    list.innerHTML = html;
  }

  function findElementByText(doc, text) {
    if (!doc || !doc.body) return null;
    const els = doc.body.querySelectorAll('*');
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    let fuzzy = null;
    for (let i = 0; i < els.length; i++) {
      const el = els[i];
      const t = norm(el.textContent);
      if (t === text) return el;
      if (!fuzzy && t && (t.indexOf(text) === 0 || text.indexOf(t) === 0) && t.length > 1) fuzzy = el;
    }
    return fuzzy;
  }

  async function jumpToOutline(slideIndex, text) {
    if (!S.deck) return;
    if (slideIndex !== S.current) await gotoSlide(slideIndex);
    const doc = getFrameDoc();
    const el = findElementByText(doc, text);
    if (el) {
      selectElement(el);
      try { el.scrollIntoView({ block: 'center' }); } catch (err) { /* ignore */ }
    } else {
      toast('已切换到第 ' + (slideIndex + 1) + ' 页');
    }
  }

  // ---------------------------------------------------------
  // 选择与几何
  // ---------------------------------------------------------
  function isMediaTag(tag) {
    return ['IMG', 'VIDEO', 'CANVAS', 'HR', 'SVG', 'INPUT', 'SELECT', 'TEXTAREA', 'BUTTON', 'A', 'IFRAME', 'BR'].indexOf(tag) >= 0;
  }

  function pickElement(target, doc) {
    // 标题里的强调 span（如荧光笔 mark-yellow）仍视作整个标题：点击标题任意处选中 h1/h2…
    try {
      const heading = target.closest && target.closest('h1, h2, h3, h4, h5, h6');
      if (heading && heading !== doc.documentElement) return heading;
    } catch (err) { /* ignore */ }
    let el = target;
    let leaf = null;
    while (el && el.nodeType === 1 && el !== doc.documentElement) {
      if (el === doc.body) break;
      if (hasDirectText(el)) return el;
      if (!leaf) leaf = el;
      if (isMediaTag(el.tagName.toUpperCase())) return el;
      el = el.parentElement;
    }
    if (leaf && leaf !== doc.body && leaf !== doc.documentElement) return leaf;
    return null;
  }

  function hasEditableText(el) {
    if (!el) return false;
    const tag = el.tagName.toUpperCase();
    if (['IMG', 'VIDEO', 'CANVAS', 'HR', 'INPUT', 'SELECT', 'TEXTAREA'].indexOf(tag) >= 0) return false;
    return (el.textContent || '').trim().length > 0;
  }

  function parseTranslate(el) {
    const v = el.style.translate || '';
    if (!v || v === 'none') return { x: 0, y: 0 };
    const m = v.match(/(-?[\d.]+)px\s+(-?[\d.]+)px/);
    if (m) return { x: parseFloat(m[1]), y: parseFloat(m[2]) };
    const parts = v.split(/\s+/).map((s) => parseFloat(s));
    return { x: isNaN(parts[0]) ? 0 : parts[0], y: isNaN(parts[1]) ? 0 : parts[1] };
  }

  function updateOverlay() {
    const ov = $('#selectOverlay');
    const el = S.selected;
    if (!ov) return;
    if (!el || !el.isConnected || !S.frameState || !S.frameState.ready) {
      ov.classList.add('hidden');
      return;
    }
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) { ov.classList.add('hidden'); return; }
    const s = S.scale;
    ov.classList.remove('hidden');
    ov.style.left = (r.left * s) + 'px';
    ov.style.top = (r.top * s) + 'px';
    ov.style.width = (r.width * s) + 'px';
    ov.style.height = (r.height * s) + 'px';
    ov.classList.toggle('editing', !!S.editing);
    const tag = $('#selTag');
    if (tag) {
      const id = el.id ? '#' + el.id : '';
      tag.textContent = el.tagName.toLowerCase() + id + ' · ' + Math.round(r.width) + '×' + Math.round(r.height);
    }
  }

  function selectElement(el, opts) {
    opts = opts || {};
    S.pendingEdit = null;
    if (S.editing && S.editing.el !== el) endTextEditing();
    if (el !== S.selected) { S.lastClickEl = null; S.lastClickTime = 0; }
    S.selected = el || null;
    if (el && !opts.keepPanel) setRightTab('obj');
    updateOverlay();
    refreshInspector();
    syncToolbarFromSelection();
    updateStatus();
  }

  function selectParent() {
    if (!S.selected) return;
    const doc = getFrameDoc();
    let p = S.selected.parentElement;
    while (p && (p === doc.body || p === doc.documentElement)) p = p.parentElement;
    if (p && p !== doc.documentElement) selectElement(p);
    else toast('已经是顶层对象');
  }

  // ---------------------------------------------------------
  // 文字编辑
  // ---------------------------------------------------------
  function beginTextEdit(el, opts) {
    opts = opts || {};
    if (!el || !hasEditableText(el)) return;
    if (S.editing) endTextEditing();
    const before = serializeCurrent();
    el.setAttribute('contenteditable', 'true');
    el.setAttribute('spellcheck', 'false');
    S.editing = { el: el, before: before };
    S.selected = el;
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    try { win.focus(); } catch (err) { /* ignore */ }
    try { el.focus({ preventScroll: true }); } catch (err) { try { el.focus(); } catch (e2) { /* ignore */ } }
    try {
      const sel = win.getSelection();
      if (opts.selectAll) {
        const range = doc.createRange();
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
      } else if (typeof opts.x === 'number' && typeof opts.y === 'number' && doc.caretRangeFromPoint) {
        const range = doc.caretRangeFromPoint(opts.x, opts.y);
        if (range) {
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
    } catch (err) { /* ignore */ }
    S.lastClickEl = null; S.lastClickTime = 0;
    updateOverlay();
    syncToolbarFromSelection();
    updateStatus();
  }

  function endTextEditing() {
    if (!S.editing) return;
    const ed = S.editing;
    S.editing = null;
    const el = ed.el;
    if (el) {
      try {
        el.removeAttribute('contenteditable');
        el.removeAttribute('spellcheck');
      } catch (err) { /* ignore */ }
    }
    const after = serializeCurrent();
    if (after !== ed.before) {
      pushSlideHistory(ed.before, after);
      scheduleThumbRefresh();
    }
    if (el && el.isConnected) S.selected = el;
    updateOverlay();
    refreshInspector();
    syncToolbarFromSelection();
    updateStatus();
  }

  function onFrameInput() {
    if (!S.editing) return;
    updateOverlayDebounced();
  }
  const updateOverlayDebounced = debounce(() => updateOverlay(), 60);

  // ---------------------------------------------------------
  // 帧内指针事件
  // ---------------------------------------------------------
  function onFramePointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const doc = getFrameDoc();
    if (!doc) return;
    const t = e.target;
    if (!t || t.nodeType !== 1) return;

    if (S.editing) {
      if (S.editing.el && S.editing.el.contains(t)) return; // 交给浏览器放置光标
      endTextEditing();
    }
    e.preventDefault();
    e.stopPropagation();

    const picked = pickElement(t, doc);
    if (!picked) { selectElement(null); return; }

    const now = performance.now();
    const isSecond = (S.lastClickEl === picked) && (now - S.lastClickTime < 420);
    const wasSelected = (S.selected === picked);

    if (isSecond && hasEditableText(picked)) {
      // 第二次按下先不立刻进入文字编辑：如果用户开始拖动，就当作移动对象；
      // 若原地松开（没有移动），才真正进入文字编辑（支持双击进入编辑）。
      selectElement(picked, { keepPanel: true });
      S.pendingEdit = { el: picked, x: e.clientX, y: e.clientY };
      startMoveDrag(e, picked);
      return;
    }

    S.pendingEdit = null;
    selectElement(picked, { keepPanel: wasSelected });
    S.lastClickEl = picked;
    S.lastClickTime = now;
    startMoveDrag(e, picked);
  }

  function startMoveDrag(e, el) {
    const doc = el.ownerDocument;
    const tr = parseTranslate(el);
    S.drag = {
      el: el, doc: doc,
      startX: e.clientX, startY: e.clientY,
      baseX: tr.x, baseY: tr.y,
      before: null, moved: false,
    };
    try { doc.documentElement.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  }

  function onFramePointerMove(e) {
    if (!S.drag) return;
    const d = S.drag;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved) {
      if (Math.sqrt(dx * dx + dy * dy) < 4) return;
      d.moved = true;
      S.pendingEdit = null;
      d.before = serializeCurrent();
    }
    d.el.style.translate = round2(d.baseX + dx) + 'px ' + round2(d.baseY + dy) + 'px';
    updateOverlay();
    updateGeometryInputs();
  }

  function onFramePointerUp() {
    if (!S.drag) return;
    const d = S.drag;
    S.drag = null;
    if (d.moved) {
      const after = serializeCurrent();
      pushSlideHistory(d.before, after);
      scheduleThumbRefresh();
      refreshInspector();
      S.lastClickEl = null;
      S.lastClickTime = 0;
      return;
    }
    if (S.pendingEdit) {
      const pe = S.pendingEdit;
      S.pendingEdit = null;
      beginTextEdit(pe.el, { x: pe.x, y: pe.y });
    }
  }

  // 画布上的拖拽手柄（父窗口）
  function onHandlePointerDown(e) {
    if (!S.selected) return;
    const handle = e.currentTarget.dataset.handle;
    if (!handle) return;
    e.preventDefault();
    e.stopPropagation();
    const el = S.selected;
    const rect = el.getBoundingClientRect();
    const tr = parseTranslate(el);
    S.resize = {
      handle: handle, el: el,
      startX: e.clientX, startY: e.clientY,
      startW: rect.width, startH: rect.height,
      baseX: tr.x, baseY: tr.y,
      before: serializeCurrent(),
    };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    document.body.style.cursor = getComputedStyle(e.currentTarget).cursor;
  }

  function setElementBox(el, w, h) {
    const cs = el.ownerDocument.defaultView.getComputedStyle(el);
    let cw = w, ch = h;
    if (cs.boxSizing !== 'border-box') {
      const px = (v) => parseFloat(v) || 0;
      const bw = px(cs.borderLeftWidth) + px(cs.borderRightWidth);
      const bh = px(cs.borderTopWidth) + px(cs.borderBottomWidth);
      cw = Math.max(1, w - px(cs.paddingLeft) - px(cs.paddingRight) - bw);
      ch = Math.max(1, h - px(cs.paddingTop) - px(cs.paddingBottom) - bh);
    }
    el.style.width = round2(cw) + 'px';
    el.style.height = round2(ch) + 'px';
  }

  function onDocPointerMove(e) {
    if (!S.resize) return;
    const r = S.resize;
    const dx = (e.clientX - r.startX) / S.scale;
    const dy = (e.clientY - r.startY) / S.scale;
    let w = r.startW, h = r.startH;
    if (r.handle.indexOf('e') >= 0) w = r.startW + dx;
    if (r.handle.indexOf('w') >= 0) w = r.startW - dx;
    if (r.handle.indexOf('s') >= 0) h = r.startH + dy;
    if (r.handle.indexOf('n') >= 0) h = r.startH - dy;
    w = Math.max(16, w);
    h = Math.max(12, h);
    let tx = r.baseX, ty = r.baseY;
    if (r.handle.indexOf('w') >= 0) tx = r.baseX + (r.startW - w);
    if (r.handle.indexOf('n') >= 0) ty = r.baseY + (r.startH - h);
    setElementBox(r.el, w, h);
    r.el.style.translate = round2(tx) + 'px ' + round2(ty) + 'px';
    updateOverlay();
    updateGeometryInputs();
  }

  function onDocPointerUp() {
    if (!S.resize) return;
    const r = S.resize;
    S.resize = null;
    document.body.style.cursor = '';
    const after = serializeCurrent();
    pushSlideHistory(r.before, after);
    scheduleThumbRefresh();
    refreshInspector();
  }

  function onDocPointerCancel() {
    if (!S.resize) return;
    S.resize = null;
    document.body.style.cursor = '';
  }

  // ---------------------------------------------------------
  // 历史 / 撤销重做
  // ---------------------------------------------------------
  function snapshotDeck() {
    return { slides: S.deck.slides.map((s) => Object.assign({}, s)), current: S.current };
  }

  function pushSlideHistory(before, after, index) {
    if (before === after) return;
    S.history.push({ type: 'slide', index: index == null ? S.current : index, before: before, after: after });
    S.future = [];
    if (S.history.length > 80) S.history.shift();
    markDirty();
    updateHistoryButtons();
  }

  function pushDeckHistory(before, after) {
    S.history.push({ type: 'deck', before: before, after: after });
    S.future = [];
    if (S.history.length > 50) S.history.shift();
    markDirty();
    updateHistoryButtons();
  }

  function updateHistoryButtons() {
    $$('[data-act="undo"]').forEach((b) => { b.disabled = S.history.length === 0; b.classList.toggle('is-disabled', S.history.length === 0); });
    $$('[data-act="redo"]').forEach((b) => { b.disabled = S.future.length === 0; b.classList.toggle('is-disabled', S.future.length === 0); });
  }

  async function applyHistoryEntry(entry, isUndo) {
    if (S.editing) endTextEditing();
    if (entry.type === 'slide') {
      if (entry.index !== S.current) commitSlide();
      const target = entry.index;
      if (target < 0 || target >= S.deck.slides.length) return;
      S.deck.slides[target].html = isUndo ? entry.before : entry.after;
      S.selected = null;
      if (target === S.current) {
        await loadSlide(target, { skipCommit: true });
      } else {
        S.current = target;
        await loadSlide(target, { skipCommit: true });
        refreshCurrentThumbNow();
      }
      refreshCurrentThumbNow();
      markDirty();
    } else {
      const snap = isUndo ? entry.before : entry.after;
      S.deck.slides = snap.slides.map((s) => Object.assign({}, s));
      S.current = clamp(snap.current, 0, S.deck.slides.length - 1);
      S.selected = null;
      renderThumbnails();
      renderOutline();
      await loadSlide(S.current, { skipCommit: true });
      markDirty();
      updateDeckChrome();
    }
    updateHistoryButtons();
  }

  async function undo() {
    if (!S.deck || S.editing || S.saving) return;
    const entry = S.history.pop();
    if (!entry) return;
    S.future.push(entry);
    await applyHistoryEntry(entry, true);
  }

  async function redo() {
    if (!S.deck || S.editing || S.saving) return;
    const entry = S.future.pop();
    if (!entry) return;
    S.history.push(entry);
    await applyHistoryEntry(entry, false);
  }

  // ---------------------------------------------------------
  // 脏标记 / 保存状态
  // ---------------------------------------------------------
  function markDirty() {
    S.dirty = true;
    updateSaveState();
  }

  // 向本地服务上报“是否有未保存修改”与心跳：自动更新重启前会等保存完成，避免丢掉编辑。
  let _activityLastAt = 0;
  let _activityLastDirty = null;
  function reportActivity(force) {
    if (!S.deck || !S.token) return;
    const now = Date.now();
    if (!force && _activityLastDirty === S.dirty && now - _activityLastAt < 15000) return;
    _activityLastAt = now;
    _activityLastDirty = S.dirty;
    try {
      fetch('/api/activity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Editor-Token': S.token },
        body: JSON.stringify({ dirty: !!S.dirty }),
        keepalive: true,
      }).catch(() => {});
    } catch (err) { /* ignore */ }
  }

  function updateSaveState(mode) {
    const box = $('#saveState');
    const txt = $('#saveStateText');
    if (!box || !txt) return;
    if (mode === 'saving') {
      box.className = 'save-state saving'; txt.textContent = '保存中…'; return;
    }
    if (mode === 'error') {
      box.className = 'save-state error'; txt.textContent = '保存失败'; return;
    }
    box.className = 'save-state' + (S.dirty ? ' dirty' : '');
    txt.textContent = S.dirty ? '未保存' : '已保存';
    if (S.deck) {
      document.title = (S.dirty ? '● ' : '') + S.deck.title + ' · HTML 演示编辑器';
    }
    reportActivity();
  }

  async function saveDeck(opts) {
    opts = opts || {};
    if (!S.deck) return false;
    if (S.saving) return false;
    if (S.editing) endTextEditing();
    commitSlide();
    S.saving = true;
    updateSaveState('saving');
    const payload = {
      id: S.deck.id,
      slides: S.deck.slides.map((s) => ({ label: s.label, html: s.html, file: s.file || null })),
    };
    try {
      const res = await api('/api/save', { method: 'POST', body: payload });
      if (res && Array.isArray(res.files)) {
        res.files.forEach((f, i) => {
          if (S.deck.slides[i] && f) S.deck.slides[i].file = f;
        });
      }
      S.dirty = false;
      updateSaveState();
      if (!opts.quiet) {
        toast(res && res.backup ? ('已保存 · 旧版本已备份到 ' + res.backup) : '已保存', 'success');
      }
      return true;
    } catch (err) {
      updateSaveState('error');
      toast('保存失败：' + err.message, 'error', 6000);
      return false;
    } finally {
      S.saving = false;
    }
  }

  // ---------------------------------------------------------
  // 状态栏 / 面板
  // ---------------------------------------------------------
  function updateStatus() {
    if (!S.deck) return;
    $('#sbDeckKind').textContent = KIND_LABEL[S.deck.kind] || S.deck.kind;
    $('#sbSlide').textContent = '第 ' + (S.current + 1) + ' / ' + S.deck.slides.length + ' 页';
    $('#sbSize').textContent = S.deck.width + ' × ' + S.deck.height;
    const sel = $('#sbSelection');
    if (S.editing) {
      sel.textContent = '正在编辑文字 · 按 Esc 结束';
    } else if (S.selected) {
      const cls = (S.selected.getAttribute && S.selected.getAttribute('class')) || '';
      sel.textContent = '<' + S.selected.tagName.toLowerCase() + '>' + (cls ? ' .' + cls.split(/\s+/).filter(Boolean).join('.') : '');
    } else {
      sel.textContent = '未选中对象';
    }
    $('#lpCount').textContent = String(S.deck.slides.length);
    updateSlideNav();
  }

  function resetInspector() {
    $('#objEmpty').classList.remove('hidden');
    $('#objForm').classList.add('hidden');
    $('#slideLabelInput').value = '';
    const sl = $('#slideMeta'); if (sl) sl.innerHTML = '';
    const dm = $('#deckMeta'); if (dm) dm.innerHTML = '';
    updateOverlay();
  }

  function setRightTab(name) {
    S.rightTab = name;
    $$('.rp-tab').forEach((b) => b.classList.toggle('active', b.dataset.rtab === name));
    $('#rpObj').classList.toggle('hidden', name !== 'obj');
    $('#rpSlide').classList.toggle('hidden', name !== 'slide');
    const rn = $('#rpNotes'), rd = $('#rpDiscuss');
    if (rn) rn.classList.toggle('hidden', name !== 'notes');
    if (rd) rd.classList.toggle('hidden', name !== 'discuss');
    if (name === 'slide') populateSlidePanel();
    if (name === 'notes') renderAnnotations();
    if (name === 'discuss') renderDiscussions();
  }

  function setRibbonTab(name) {
    S.ribbonTab = name;
    $$('.rtab').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    $$('.rpanel').forEach((p) => p.classList.toggle('active', p.dataset.panel === name));
  }

  // ---------------------------------------------------------
  // 颜色 / 样式读取
  // ---------------------------------------------------------
  function rgbToHex(color) {
    if (!color) return null;
    const s = String(color).trim();
    if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
    if (/^#[0-9a-f]{3}$/i.test(s)) {
      return ('#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toLowerCase();
    }
    const m = s.match(/rgba?\(([^)]+)\)/i);
    if (!m) return null;
    const parts = m[1].split(/[,\s/]+/).filter(Boolean).map(Number);
    if (parts.length >= 4 && parts[3] === 0) return null;
    const to2 = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
    return '#' + to2(parts[0]) + to2(parts[1]) + to2(parts[2]);
  }

  function firstFamily(stack) {
    if (!stack) return '';
    const first = String(stack).split(',')[0].trim();
    return first.replace(/^["']|["']$/g, '');
  }

  function matchFontSelect(select, stack) {
    if (!select) return;
    const first = firstFamily(stack).toLowerCase();
    let found = '';
    Array.from(select.options).forEach((o) => {
      if (!o.value) return;
      if (!found && firstFamily(o.value).toLowerCase() === first) found = o.value;
    });
    if (found) { select.value = found; return; }
    let tmp = select.querySelector('option[data-temp]');
    if (!tmp) {
      tmp = document.createElement('option');
      tmp.dataset.temp = '1';
      select.appendChild(tmp);
    }
    tmp.value = stack || '';
    tmp.textContent = first || '继承';
    select.value = tmp.value;
  }

  // ---------------------------------------------------------
  // 属性面板 — 对象
  // ---------------------------------------------------------
  function safeSetValue(input, value) {
    if (!input) return;
    if (document.activeElement === input) return;
    input.value = value;
  }

  function updateGeometryInputs() {
    if (!S.selected || !S.frameState || !S.frameState.ready) return;
    const r = S.selected.getBoundingClientRect();
    safeSetValue($('#iX'), String(Math.round(r.left)));
    safeSetValue($('#iY'), String(Math.round(r.top)));
    safeSetValue($('#iW'), String(Math.round(r.width)));
    safeSetValue($('#iH'), String(Math.round(r.height)));
  }

  function refreshInspector() {
    if (!S.deck) return;
    const el = S.selected;
    const empty = $('#objEmpty'), form = $('#objForm');
    if (!el || !el.isConnected) {
      empty.classList.remove('hidden');
      form.classList.add('hidden');
    } else {
      empty.classList.add('hidden');
      form.classList.remove('hidden');
      populateObjectPanel(el);
    }
    populateSlidePanel();
  }

  function populateObjectPanel(el) {
    const win = el.ownerDocument && el.ownerDocument.defaultView;
    if (!win) return;
    const cs = win.getComputedStyle(el);
    $('#objTag').textContent = '<' + el.tagName.toLowerCase() + '>';
    const cls = el.getAttribute('class') || '';
    $('#objClass').textContent = cls ? 'class: ' + cls : '无 class 属性';

    // 面包屑
    const chain = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur.tagName !== 'HTML') { chain.push(cur); cur = cur.parentElement; }
    const shown = chain.slice(0, 6).reverse();
    S.crumbEls = shown;
    const crumb = $('#objCrumb');
    crumb.innerHTML = '';
    shown.forEach((node, idx) => {
      if (idx) {
        const sep = document.createElement('span');
        sep.className = 'sep'; sep.textContent = '›';
        crumb.appendChild(sep);
      }
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = node.tagName.toLowerCase();
      if (idx === shown.length - 1) b.className = 'current';
      b.title = node.tagName.toLowerCase() + (node.getAttribute('class') ? '.' + node.getAttribute('class') : '');
      b.addEventListener('click', () => selectElement(node));
      crumb.appendChild(b);
    });

    // 字体
    matchFontSelect($('#iFontFamily'), cs.fontFamily);
    safeSetValue($('#iFontSize'), String(Math.round(parseFloat(cs.fontSize) || 16)));
    if (cs.lineHeight === 'normal') safeSetValue($('#iLineHeight'), '');
    else {
      const ratio = (parseFloat(cs.lineHeight) || 0) / (parseFloat(cs.fontSize) || 1);
      safeSetValue($('#iLineHeight'), String(Math.round(ratio * 100) / 100));
    }
    if (cs.letterSpacing === 'normal') safeSetValue($('#iLetterSpacing'), '');
    else safeSetValue($('#iLetterSpacing'), String(Math.round((parseFloat(cs.letterSpacing) || 0) * 100) / 100));

    const col = rgbToHex(cs.color);
    const colorInput = $('#iTextColor');
    if (col) colorInput.value = col;
    $('#iTextColorText').textContent = cs.color;

    const fill = rgbToHex(cs.backgroundColor);
    const fillInput = $('#iFillColor');
    if (fill) fillInput.value = fill;
    $('#iFillText').textContent = fill ? fill : '透明';

    // 对齐
    let align = cs.textAlign;
    if (align === 'start') align = 'left';
    if (align === 'end') align = 'right';
    $$('#iAlign button').forEach((b) => b.classList.toggle('active', b.dataset.align === align));

    updateGeometryInputs();
  }

  function populateSlidePanel() {
    if (!S.deck) return;
    const slide = S.deck.slides[S.current];
    const labelInput = $('#slideLabelInput');
    if (labelInput && document.activeElement !== labelInput) labelInput.value = slide.label || '';

    const meta = $('#slideMeta');
    if (meta) {
      const file = S.deck.kind === 'multi' ? (slide.file || '（新页面，保存后生成文件）') : (S.deck.kind === 'single' ? '内嵌于单文件' : S.deck.name);
      meta.innerHTML =
        '<div class="mrow"><span class="mk">页码</span><span>' + (S.current + 1) + ' / ' + S.deck.slides.length + '</span></div>' +
        '<div class="mrow"><span class="mk">位置</span><span><code>' + esc(file) + '</code></span></div>' +
        '<div class="mrow"><span class="mk">画布</span><span>' + S.deck.width + ' × ' + S.deck.height + ' px · 16:9</span></div>';
    }

    const deckMeta = $('#deckMeta');
    if (deckMeta) {
      const sum = S.decks.find((d) => d.id === S.deck.id);
      deckMeta.innerHTML =
        '<div class="mrow"><span class="mk">类型</span><span>' + esc(KIND_LABEL[S.deck.kind] || S.deck.kind) + '</span></div>' +
        '<div class="mrow"><span class="mk">路径</span><span><code>' + esc(S.deck.id) + '</code></span></div>' +
        '<div class="mrow"><span class="mk">大小</span><span>' + (sum ? formatBytes(sum.size) : '—') + ' · ' + S.deck.slides.length + ' 页</span></div>';
    }

    // 背景
    const doc = getFrameDoc();
    const body = doc && doc.body;
    const bgInput = $('#slideBgColor');
    const bgText = $('#slideBgText');
    if (body) {
      const cs = body.ownerDocument.defaultView.getComputedStyle(body);
      const hex = rgbToHex(cs.backgroundColor);
      if (hex && bgInput) bgInput.value = hex;
      if (bgText) bgText.textContent = hex ? hex : '透明';
    }

    const isPage = S.deck.kind === 'page';
    const canDelete = !isPage && S.deck.slides.length > 1;
    const dupBtn = $('#slideDupBtn'), delBtn = $('#slideDelBtn');
    if (dupBtn) dupBtn.disabled = isPage;
    if (delBtn) delBtn.disabled = !canDelete;
  }

  function setNeedsObjDisabled() {
    const has = !!S.selected;
    $$('#ribbon [data-needs-obj]').forEach((el) => {
      el.disabled = !has;
      el.classList.toggle('is-disabled', !has);
    });
    ['#textColorWrap', '#fillColorWrap'].forEach((sel) => {
      const n = $(sel); if (n) n.classList.toggle('is-disabled', !has);
    });
  }

  function syncToolbarFromSelection() {
    if (!S.deck) return;
    const isPage = S.deck.kind === 'page';
    $$('#ribbon [data-needs-deck]').forEach((el) => {
      el.disabled = false;
    });
    if (isPage) {
      ['add-slide', 'dup-slide', 'del-slide', 'move-up', 'move-down'].forEach((act) => {
        $$('#ribbon [data-act="' + act + '"]').forEach((b) => { b.disabled = true; });
      });
    }
    $('#btnAddSlide').disabled = isPage;
    $('#btnAddDup').disabled = isPage;

    setNeedsObjDisabled();
    const fxTiltBtn = $('#fxTiltApply');
    const fxGlassBtn = $('#fxGlassApply');
    const fxSel = S.selected;
    if (fxTiltBtn) fxTiltBtn.textContent = (fxSel && fxSel.hasAttribute && fxSel.hasAttribute('data-tilt')) ? '移除 3D 倾斜' : '应用到选中';
    if (fxGlassBtn) fxGlassBtn.textContent = (fxSel && fxSel.hasAttribute && fxSel.hasAttribute('data-liquid-glass')) ? '移除玻璃效果' : '应用到选中';
    const el = S.selected;
    if (!el || !el.isConnected) {
      // 没有选中对象时清空字体控件，避免残留上一个对象的值
      ['#fontFamily', '#fontSize', '#lineHeight', '#letterSpacing'].forEach((sel) => {
        const n = $(sel); if (n) n.value = '';
      });
      ['#btnBold', '#btnItalic', '#btnUnderline', '#btnStrike'].forEach((sel) => {
        const n = $(sel); if (n) n.classList.remove('is-active');
      });
      $$('#ribbon [data-act="align"]').forEach((b) => b.classList.remove('is-active'));
      return;
    }
    const win = el.ownerDocument.defaultView;
    const cs = win.getComputedStyle(el);

    matchFontSelect($('#fontFamily'), cs.fontFamily);
    safeSetValue($('#fontSize'), String(Math.round(parseFloat(cs.fontSize) || 16)));
    if (cs.lineHeight === 'normal') safeSetValue($('#lineHeight'), '');
    else safeSetValue($('#lineHeight'), String(Math.round((parseFloat(cs.lineHeight) / (parseFloat(cs.fontSize) || 1)) * 100) / 100));
    if (cs.letterSpacing === 'normal') safeSetValue($('#letterSpacing'), '');
    else safeSetValue($('#letterSpacing'), String(Math.round((parseFloat(cs.letterSpacing) || 0) * 100) / 100));

    const bold = (parseInt(cs.fontWeight, 10) || 400) >= 600;
    const italic = cs.fontStyle === 'italic' || cs.fontStyle === 'oblique';
    const deco = (cs.textDecorationLine || cs.textDecoration || '');
    $('#btnBold').classList.toggle('is-active', bold);
    $('#btnItalic').classList.toggle('is-active', italic);
    $('#btnUnderline').classList.toggle('is-active', deco.indexOf('underline') >= 0);
    $('#btnStrike').classList.toggle('is-active', deco.indexOf('line-through') >= 0);

    const col = rgbToHex(cs.color);
    if (col) {
      $('#textColor').value = col;
      $('#textColorBar').style.background = col;
    }
    const fill = rgbToHex(cs.backgroundColor);
    if (fill) {
      $('#fillColor').value = fill;
      $('#fillColorBar').style.background = fill;
    } else {
      $('#fillColorBar').style.background = 'transparent';
    }

    let align = cs.textAlign;
    if (align === 'start') align = 'left';
    if (align === 'end') align = 'right';
    $$('#ribbon [data-act="align"]').forEach((b) => b.classList.toggle('is-active', b.dataset.align === align));
  }

  // ---------------------------------------------------------
  // 样式修改
  // ---------------------------------------------------------
  function afterStyleMutation(before) {
    const after = serializeCurrent();
    pushSlideHistory(before, after);
    scheduleThumbRefresh();
    refreshInspector();
    syncToolbarFromSelection();
    updateOverlay();
  }

  function applyStyles(styles) {
    const el = S.selected;
    if (!el) return;
    const before = serializeCurrent();
    Object.keys(styles).forEach((k) => {
      const v = styles[k];
      el.style[k] = (v == null) ? '' : String(v);
    });
    afterStyleMutation(before);
  }

  function changeFontSize(delta, absolute) {
    const el = S.selected;
    if (!el) return;
    const cs = el.ownerDocument.defaultView.getComputedStyle(el);
    const cur = parseFloat(cs.fontSize) || 16;
    let next;
    if (absolute != null && !isNaN(absolute)) next = absolute;
    else next = cur + delta * Math.max(2, Math.round(cur * 0.1));
    next = clamp(Math.round(next), 8, 900);
    applyStyles({ fontSize: next + 'px' });
  }

  function toggleBold() {
    const el = S.selected; if (!el) return;
    const cs = el.ownerDocument.defaultView.getComputedStyle(el);
    const bold = (parseInt(cs.fontWeight, 10) || 400) >= 600;
    applyStyles({ fontWeight: bold ? '400' : '700' });
  }

  function toggleItalic() {
    const el = S.selected; if (!el) return;
    const cs = el.ownerDocument.defaultView.getComputedStyle(el);
    const italic = cs.fontStyle === 'italic' || cs.fontStyle === 'oblique';
    applyStyles({ fontStyle: italic ? 'normal' : 'italic' });
  }

  function toggleUnderline() {
    const el = S.selected; if (!el) return;
    const cs = el.ownerDocument.defaultView.getComputedStyle(el);
    const on = (cs.textDecorationLine || '').indexOf('underline') >= 0;
    applyStyles({ textDecoration: on ? 'none' : 'underline' });
  }

  function toggleStrike() {
    const el = S.selected; if (!el) return;
    const cs = el.ownerDocument.defaultView.getComputedStyle(el);
    const on = (cs.textDecorationLine || '').indexOf('line-through') >= 0;
    applyStyles({ textDecoration: on ? 'none' : 'line-through' });
  }

  function setAlign(align) {
    if (!S.selected) return;
    applyStyles({ textAlign: align });
  }

  function setFontFamily(value) {
    if (!S.selected || !value) return;
    applyStyles({ fontFamily: value });
  }

  function clearFormatting() {
    const el = S.selected;
    if (!el) return;
    const before = serializeCurrent();
    ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'textDecoration', 'textDecorationLine',
      'color', 'textAlign', 'lineHeight', 'letterSpacing', 'backgroundColor', 'backgroundImage',
      'textShadow'].forEach((p) => el.style.removeProperty(p.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())));
    afterStyleMutation(before);
  }

  function changeLayer(delta) {
    const el = S.selected;
    if (!el) return;
    const cs = el.ownerDocument.defaultView.getComputedStyle(el);
    const z = parseInt(cs.zIndex, 10);
    const base = isNaN(z) ? 0 : z;
    applyStyles({ zIndex: String(base + delta) });
  }

  function applyGeometryChange() {
    const el = S.selected;
    if (!el) return;
    const before = serializeCurrent();
    const w = Number($('#iW').value);
    const h = Number($('#iH').value);
    if (w > 0 && h > 0) setElementBox(el, w, h);
    const x = Number($('#iX').value);
    const y = Number($('#iY').value);
    const tr = parseTranslate(el);
    const r = el.getBoundingClientRect();
    let nx = tr.x, ny = tr.y;
    let changed = false;
    if (Number.isFinite(x)) { nx += x - r.left; changed = true; }
    if (Number.isFinite(y)) { ny += y - r.top; changed = true; }
    if (changed) el.style.translate = round2(nx) + 'px ' + round2(ny) + 'px';
    afterStyleMutation(before);
  }

  function resetPosition() {
    if (!S.selected) return;
    const before = serializeCurrent();
    S.selected.style.removeProperty('translate');
    afterStyleMutation(before);
  }

  function resetSize() {
    if (!S.selected) return;
    const before = serializeCurrent();
    S.selected.style.removeProperty('width');
    S.selected.style.removeProperty('height');
    afterStyleMutation(before);
  }

  function deleteSelectedElement() {
    const el = S.selected;
    if (!el || !el.isConnected) return;
    const before = serializeCurrent();
    const parent = el.parentElement;
    el.remove();
    S.selected = null;
    const after = serializeCurrent();
    pushSlideHistory(before, after);
    scheduleThumbRefresh();
    updateOverlay();
    refreshInspector();
    syncToolbarFromSelection();
    updateStatus();
    toast('已删除对象（Ctrl+Z 可撤销）');
  }

  function nudge(dx, dy) {
    const el = S.selected;
    if (!el) return;
    const tr = parseTranslate(el);
    const before = serializeCurrent();
    el.style.translate = round2(tr.x + dx) + 'px ' + round2(tr.y + dy) + 'px';
    const after = serializeCurrent();
    pushSlideHistory(before, after);
    scheduleThumbRefresh();
    updateOverlay();
    updateGeometryInputs();
  }

  // ---------------------------------------------------------
  // 幻灯片结构操作
  // ---------------------------------------------------------
  function prepareDeckChange() {
    if (S.editing) endTextEditing();
    commitSlide();
    return snapshotDeck();
  }

  function cssVar(name) {
    const doc = getFrameDoc();
    if (!doc) return '';
    try {
      const v = doc.defaultView.getComputedStyle(doc.documentElement).getPropertyValue(name);
      return (v || '').trim();
    } catch (err) { return ''; }
  }

  function blankSlideHtml() {
    const doc = getFrameDoc();
    let bg = '#fffbf4', fg = '#2b0d0e', soft = '#6b3a3b', font = '"Microsoft YaHei", "PingFang SC", sans-serif';
    let serif = 'Georgia, "Noto Serif SC", SimSun, serif';
    let accent = '#c81e25';
    if (doc && doc.body) {
      try {
        const cs = doc.defaultView.getComputedStyle(doc.body);
        bg = cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' ? cs.backgroundColor : bg;
        fg = cs.color || fg;
        font = cs.fontFamily || font;
        const h = doc.querySelector('h1,h2,h3');
        if (h) {
          const hc = doc.defaultView.getComputedStyle(h);
          if (hc.color) fg = hc.color;
          if (hc.fontFamily) serif = hc.fontFamily;
        }
        accent = cssVar('--festive-red') || cssVar('--accent-fire') || cssVar('--blue-pen') || accent;
        soft = cssVar('--ink-soft') || soft;
      } catch (err) { /* ignore */ }
    }
    let links = '';
    if (S.deck.kind === 'multi') {
      const first = S.deck.slides[0] && S.deck.slides[0].html || '';
      const head = first.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i);
      if (head) {
        const linkTags = head[1].match(/<link\b[^>]*>/gi) || [];
        links = linkTags.filter((t) => /rel\s*=\s*["']?stylesheet/i.test(t)).join('\n');
      }
    }
    return '<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="UTF-8">\n<title>新页面</title>\n' +
      (links ? links + '\n' : '') +
      '<style>\n' +
      '  * { box-sizing: border-box; }\n' +
      '  html, body { width: 100%; height: 100%; }\n' +
      '  body {\n' +
      '    margin: 0; padding: 120px 150px; overflow: hidden;\n' +
      '    display: flex; flex-direction: column; justify-content: center; gap: 30px;\n' +
      '    background: ' + bg + '; color: ' + fg + ';\n' +
      '    font-family: ' + font + ';\n' +
      '  }\n' +
      '  .ns-rule { width: 170px; height: 10px; background: ' + accent + '; }\n' +
      '  .ns-kicker { font-size: 30px; font-weight: 800; letter-spacing: .16em; color: ' + accent + '; }\n' +
      '  h1 { margin: 0; font-family: ' + serif + '; font-size: 128px; font-weight: 900; line-height: 1.15; }\n' +
      '  p { margin: 0; font-size: 40px; line-height: 1.55; color: ' + soft + '; max-width: 1800px; }\n' +
      '  .ns-hint { font-size: 28px; color: ' + soft + '; opacity: .72; }\n' +
      '</style>\n</head>\n<body>\n' +
      '  <div class="ns-rule"></div>\n' +
      '  <div class="ns-kicker">NEW SLIDE · 新的一页</div>\n' +
      '  <h1>双击这里，写下标题</h1>\n' +
      '  <p>单击选中文字，再次单击（或双击）即可编辑；在右侧「对象属性」里可调整字号、颜色与位置。</p>\n' +
      '  <div class="ns-hint">初二十五班 · 元旦晚会 · 2027</div>\n' +
      '</body>\n</html>';
  }

  async function addSlide(kind) {
    if (!S.deck) return;
    if (S.deck.kind === 'page') { toast('普通单页 HTML 不支持新增页面，请使用多文件工程或单文件离线版', 'error'); return; }
    const before = prepareDeckChange();
    const cur = S.deck.slides[S.current];
    let html, label;
    if (kind === 'dup') {
      html = cur.html;
      label = cur.label + ' 副本';
    } else {
      html = blankSlideHtml();
      label = '新页面';
    }
    S.deck.slides.splice(S.current + 1, 0, { label: label, html: html, file: null });
    S.current = S.current + 1;
    S.selected = null;
    pushDeckHistory(before, snapshotDeck());
    renderThumbnails();
    renderOutline();
    await loadSlide(S.current, { skipCommit: true });
    $('#lpCount').textContent = String(S.deck.slides.length);
    toast(kind === 'dup' ? '已复制当前页（Ctrl+Z 可撤销）' : '已新建幻灯片（Ctrl+Z 可撤销）', 'success');
  }

  async function deleteSlide() {
    if (!S.deck) return;
    if (S.deck.kind === 'page') { toast('普通单页 HTML 不能删除页面', 'error'); return; }
    if (S.deck.slides.length <= 1) { toast('至少需要保留一页', 'error'); return; }
    const label = S.deck.slides[S.current].label;
    if (!confirm('确定删除第 ' + (S.current + 1) + ' 页「' + label + '」吗？\n可以按 Ctrl+Z 撤销。')) return;
    const before = prepareDeckChange();
    S.deck.slides.splice(S.current, 1);
    S.current = clamp(S.current, 0, S.deck.slides.length - 1);
    S.selected = null;
    pushDeckHistory(before, snapshotDeck());
    renderThumbnails();
    renderOutline();
    await loadSlide(S.current, { skipCommit: true });
    toast('已删除当前页（Ctrl+Z 可撤销）');
  }

  async function moveSlide(from, to) {
    if (!S.deck) return;
    const n = S.deck.slides.length;
    if (from === to || from < 0 || from >= n || to < 0 || to >= n) return;
    const before = prepareDeckChange();
    const moved = S.deck.slides.splice(from, 1)[0];
    S.deck.slides.splice(to, 0, moved);
    let cur = S.current;
    if (cur === from) cur = to;
    else if (from < cur && to >= cur) cur -= 1;
    else if (from > cur && to <= cur) cur += 1;
    S.current = cur;
    S.selected = null;
    pushDeckHistory(before, snapshotDeck());
    renderThumbnails();
    renderOutline();
    await loadSlide(S.current, { skipCommit: true });
  }

  function renameCurrentSlide(label) {
    if (!S.deck) return;
    label = String(label || '').replace(/\s+/g, ' ').trim();
    if (!label) label = '未命名页面';
    const slide = S.deck.slides[S.current];
    if (label === slide.label) return;
    commitSlide();
    const before = snapshotDeck();
    slide.label = label.slice(0, 200);
    pushDeckHistory(before, snapshotDeck());
    const t = S.thumbEls.get(S.current);
    if (t) {
      const lab = t.item.querySelector('.thumb-label');
      if (lab) lab.textContent = slide.label;
      t.item.title = slide.label;
    }
    renderOutline();
    updateStatus();
  }

  // ---------------------------------------------------------
  // 插入对象
  // ---------------------------------------------------------
  function insertText() {
    if (!S.deck) return;
    const doc = getFrameDoc();
    if (!doc || !doc.body) return;
    const before = serializeCurrent();
    const W = S.deck.width, H = S.deck.height;
    const el = doc.createElement('div');
    el.textContent = '双击编辑文本';
    el.style.cssText =
      'position:absolute; left:' + Math.round(W / 2 - 380) + 'px; top:' + Math.round(H / 2 - 60) + 'px; ' +
      'width:760px; min-height:120px; z-index:60; margin:0; padding:8px 16px; ' +
      'font-size:64px; font-weight:800; line-height:1.3; text-align:center; ' +
      'font-family:inherit; color:inherit; background:transparent; box-sizing:border-box;';
    doc.body.appendChild(el);
    selectElement(el);
    const after = serializeCurrent();
    pushSlideHistory(before, after);
    scheduleThumbRefresh();
    refreshInspector();
    syncToolbarFromSelection();
    updateStatus();
    toast('已插入文本框：双击（或再次单击）即可编辑文字');
  }

  function insertRect() {
    if (!S.deck) return;
    const doc = getFrameDoc();
    if (!doc || !doc.body) return;
    const before = serializeCurrent();
    const W = S.deck.width, H = S.deck.height;
    const accent = cssVar('--festive-red') || cssVar('--accent-fire') || '#e8452c';
    const el = doc.createElement('div');
    el.style.cssText =
      'position:absolute; left:' + Math.round(W / 2 - 240) + 'px; top:' + Math.round(H / 2 - 150) + 'px; ' +
      'width:480px; height:300px; z-index:55; background:' + accent + '; opacity:.92; border-radius:8px;';
    doc.body.appendChild(el);
    selectElement(el);
    pushSlideHistory(before, serializeCurrent());
    scheduleThumbRefresh();
    refreshInspector();
    syncToolbarFromSelection();
    updateStatus();
    toast('已插入矩形：可拖动、缩放，或在右侧修改填充色');
  }

  function insertHr() {
    if (!S.deck) return;
    const doc = getFrameDoc();
    if (!doc || !doc.body) return;
    const before = serializeCurrent();
    const W = S.deck.width, H = S.deck.height;
    const accent = cssVar('--festive-red') || cssVar('--accent-fire') || '#e8452c';
    const el = doc.createElement('div');
    el.style.cssText =
      'position:absolute; left:' + Math.round(W * 0.18) + 'px; top:' + Math.round(H / 2) + 'px; ' +
      'width:' + Math.round(W * 0.64) + 'px; height:4px; z-index:54; background:' + accent + ';';
    doc.body.appendChild(el);
    selectElement(el);
    pushSlideHistory(before, serializeCurrent());
    scheduleThumbRefresh();
    refreshInspector();
    syncToolbarFromSelection();
    updateStatus();
    toast('已插入分隔线');
  }

  function chooseImage(callback) {
    S.imageCallback = callback;
    const input = $('#imageInput');
    input.value = '';
    input.click();
  }

  function onImagePicked(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (!/^image\//.test(file.type)) { toast('请选择图片文件', 'error'); return; }
    if (file.size > 30 * 1024 * 1024) { toast('图片太大（超过 30MB），请压缩后再试', 'error'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const cb = S.imageCallback;
      S.imageCallback = null;
      if (cb) cb(String(reader.result), file);
    };
    reader.onerror = () => toast('读取图片失败', 'error');
    reader.readAsDataURL(file);
  }

  function insertImage(dataUrl, file) {
    if (!S.deck) return;
    const doc = getFrameDoc();
    if (!doc || !doc.body) return;
    const before = serializeCurrent();
    const W = S.deck.width, H = S.deck.height;
    const img = doc.createElement('img');
    img.src = dataUrl;
    img.alt = file && file.name ? file.name : '插入的图片';
    img.style.cssText =
      'position:absolute; left:' + Math.round(W / 2 - 320) + 'px; top:' + Math.round(H / 2 - 180) + 'px; ' +
      'width:640px; height:auto; z-index:58; display:block;';
    doc.body.appendChild(img);
    selectElement(img);
    pushSlideHistory(before, serializeCurrent());
    scheduleThumbRefresh();
    refreshInspector();
    syncToolbarFromSelection();
    updateStatus();
    toast('已插入图片（已内嵌为 Base64，离线可用）');
  }

  function replaceImage(dataUrl, file) {
    const el = S.selected;
    if (!el || el.tagName.toUpperCase() !== 'IMG') return;
    const before = serializeCurrent();
    el.src = dataUrl;
    if (file && file.name) el.alt = file.name;
    pushSlideHistory(before, serializeCurrent());
    scheduleThumbRefresh();
    refreshInspector();
    updateStatus();
    toast('已替换图片');
  }

  function requestReplaceImage() {
    const el = S.selected;
    if (!el || el.tagName.toUpperCase() !== 'IMG') {
      toast('请先在画布上选中一张图片');
      return;
    }
    chooseImage((dataUrl, file) => replaceImage(dataUrl, file));
  }

  // ---------------------------------------------------------
  // 特效：第三方样式 / 动效库兼容（Vanilla-Tilt / Liquid Glass / 自定义注入）
  // ---------------------------------------------------------
  async function getVanillaTiltSource() {
    if (tiltSourceCache) return tiltSourceCache;
    const res = await fetch('/static/vendor/vanilla-tilt.min.js');
    if (!res.ok) throw new Error('找不到内置的 Vanilla-Tilt 脚本（web/vendor/vanilla-tilt.min.js）');
    tiltSourceCache = await res.text();
    return tiltSourceCache;
  }

  function buildTiltSnippet(src) {
    const safe = String(src).replace(/<\/script/gi, '<\\/script');
    return '<!-- ppt-editor:vanilla-tilt 1.8.1 (MIT) -->\n' +
      '<script>\n/*! Vanilla-Tilt v1.8.1 | MIT License | https://github.com/micku7zu/vanilla-tilt.js */\n' +
      safe + '\n</script>';
  }

  function injectBeforeHeadEnd(html, snippet) {
    if (/<\/head\s*>/i.test(html)) return html.replace(/<\/head\s*>/i, (m) => snippet + '\n' + m);
    return snippet + '\n' + html;
  }

  function injectBeforeBodyEnd(html, snippet) {
    if (/<\/body\s*>/i.test(html)) return html.replace(/<\/body\s*>/i, (m) => snippet + '\n' + m);
    return html + '\n' + snippet;
  }

  function elementPath(el) {
    if (!el || !el.ownerDocument) return [];
    const doc = el.ownerDocument;
    const parts = [];
    let cur = el;
    while (cur && cur !== doc.body && cur !== doc.documentElement) {
      const parent = cur.parentElement;
      if (!parent) break;
      parts.unshift(Array.prototype.indexOf.call(parent.children, cur));
      cur = parent;
    }
    return parts;
  }

  function resolveElementPath(doc, parts) {
    if (!doc || !doc.body || !parts) return null;
    let cur = doc.body;
    for (let i = 0; i < parts.length; i++) {
      const idx = parts[i];
      if (!cur || !cur.children || idx < 0 || idx >= cur.children.length) return null;
      cur = cur.children[idx];
    }
    return cur === doc.body ? null : cur;
  }

  /** 在当前页 HTML 字符串上做改写（重新载入编辑画布；脚本仍会被编辑视图移除/保存时还原）。 */
  async function rewriteCurrentSlideHtml(rewriter, opts) {
    opts = opts || {};
    if (!S.deck) return false;
    if (S.editing) endTextEditing();
    commitSlide();
    const before = S.deck.slides[S.current].html;
    let after;
    try {
      after = rewriter(before);
    } catch (err) {
      toast('处理失败：' + err.message, 'error');
      return false;
    }
    if (!after || after === before) return false;
    S.deck.slides[S.current].html = after;
    pushSlideHistory(before, after);
    await loadSlide(S.current, { skipCommit: true });
    if (opts.successMessage) toast(opts.successMessage, 'success', 3000);
    return true;
  }

  async function injectVanillaTilt() {
    if (!S.deck) return;
    if (S.editing) endTextEditing();
    commitSlide();
    if (/vanilla-tilt/i.test(S.deck.slides[S.current].html)) {
      toast('当前页已经引入 Vanilla-Tilt 了；选中对象后点「应用到选中」即可');
      return;
    }
    let src;
    try { src = await getVanillaTiltSource(); }
    catch (err) { toast(err.message, 'error'); return; }
    const ok = await rewriteCurrentSlideHtml((html) => {
      if (/vanilla-tilt/i.test(html)) return html;
      return injectBeforeBodyEnd(html, buildTiltSnippet(src));
    });
    if (ok) toast('已为当前页引入 Vanilla-Tilt（内联脚本，离线可用）· 选中对象后点「应用到选中」', 'success', 3400);
  }

  async function toggleTilt() {
    if (!S.deck) return;
    if (S.editing) endTextEditing();
    const el = S.selected;
    if (!el || !el.isConnected) { toast('请先在画布上选中一个对象'); return; }
    commitSlide();

    if (el.hasAttribute('data-tilt')) {
      const before = serializeCurrent();
      ['data-tilt', 'data-tilt-max', 'data-tilt-speed', 'data-tilt-glare', 'data-tilt-max-glare',
        'data-tilt-perspective', 'data-tilt-scale', 'data-tilt-reset'].forEach((a) => el.removeAttribute(a));
      const after = serializeCurrent();
      S.deck.slides[S.current].html = after;
      pushSlideHistory(before, after);
      scheduleThumbRefresh(); refreshInspector(); syncToolbarFromSelection(); updateOverlay();
      toast('已移除 3D 倾斜（Vanilla-Tilt 脚本仍保留在当前页）');
      return;
    }

    const path = elementPath(el);
    const needLib = !/vanilla-tilt/i.test(S.deck.slides[S.current].html);
    let src = null;
    if (needLib) {
      try { src = await getVanillaTiltSource(); }
      catch (err) { toast(err.message, 'error'); return; }
    }
    const before = serializeCurrent();
    el.setAttribute('data-tilt', '');
    el.setAttribute('data-tilt-max', '12');
    el.setAttribute('data-tilt-speed', '400');
    el.setAttribute('data-tilt-glare', '');
    el.setAttribute('data-tilt-max-glare', '0.25');
    el.setAttribute('data-tilt-perspective', '900');
    el.setAttribute('data-tilt-scale', '1.02');
    let after = serializeCurrent();
    if (needLib) after = injectBeforeBodyEnd(after, buildTiltSnippet(src));
    S.deck.slides[S.current].html = after;
    pushSlideHistory(before, after);
    if (needLib) {
      await loadSlide(S.current, { skipCommit: true });
      const el2 = resolveElementPath(getFrameDoc(), path);
      if (el2) selectElement(el2);
    } else {
      scheduleThumbRefresh(); refreshInspector(); syncToolbarFromSelection(); updateOverlay();
    }
    toast('已添加 Vanilla-Tilt 3D 倾斜 · 到「预览当前页」或放映时生效', 'success', 3200);
  }

  async function toggleGlass() {
    if (!S.deck) return;
    if (S.editing) endTextEditing();
    const el = S.selected;
    if (!el || !el.isConnected) { toast('请先在画布上选中一个对象'); return; }
    commitSlide();

    if (el.hasAttribute('data-liquid-glass')) {
      const before = serializeCurrent();
      el.removeAttribute('data-liquid-glass');
      const after = serializeCurrent();
      S.deck.slides[S.current].html = after;
      pushSlideHistory(before, after);
      scheduleThumbRefresh(); refreshInspector(); syncToolbarFromSelection(); updateOverlay();
      toast('已移除 Liquid Glass 玻璃效果');
      return;
    }

    const path = elementPath(el);
    const before = serializeCurrent();
    el.setAttribute('data-liquid-glass', '');
    let after = serializeCurrent();
    if (after.indexOf('data-ppt-effect="liquid-glass"') < 0) {
      after = injectBeforeHeadEnd(after,
        '<style data-ppt-effect="liquid-glass">\n' + LIQUID_GLASS_CSS + '\n</style>');
    }
    S.deck.slides[S.current].html = after;
    pushSlideHistory(before, after);
    await loadSlide(S.current, { skipCommit: true });
    const el2 = resolveElementPath(getFrameDoc(), path);
    if (el2) selectElement(el2);
    toast('已应用 Liquid Glass 玻璃拟态（纯 CSS 兼容层）', 'success', 3000);
  }

  function splitInjectionUrls(value) {
    return String(value || '').split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
  }

  function openCustomInject() {
    if (!S.deck) return;
    openModal(
      '<div class="modal-head"><div class="modal-title">自定义样式 / 脚本注入</div>' +
      '<button class="modal-x" data-close-modal title="关闭"><svg class="ic"><use href="#i-close"></use></svg></button></div>' +
      '<div class="modal-body">' +
      '<p class="hint" style="margin:0 0 10px">把任意第三方 CSS / JS 库、或者你自己的代码片段加到当前页。CSS 立刻生效；JS 在「预览当前页」或放映时运行。保存后写进 HTML，放映时不需要编辑器。</p>' +
      '<div class="inj-form">' +
      '<label class="inj-row"><span>样式表 URL（多个用空格 / 换行分隔）</span><input id="injCssUrl" type="text" spellcheck="false" placeholder="https://…/theme.css"></label>' +
      '<label class="inj-row"><span>脚本 URL</span><input id="injJsUrl" type="text" spellcheck="false" placeholder="https://…/effect.js"></label>' +
      '<div class="inj-two">' +
      '<label class="inj-row"><span>自定义 CSS 代码</span><textarea id="injCssCode" spellcheck="false" placeholder=".my-card { backdrop-filter: blur(16px); }"></textarea></label>' +
      '<label class="inj-row"><span>自定义 JS 代码</span><textarea id="injJsCode" spellcheck="false" placeholder="new MyEffect(document.querySelector(\'.my-card\'));"></textarea></label>' +
      '</div>' +
      '<label class="inj-row"><span>HTML 片段（可选，插入到 body 末尾）</span><textarea id="injHtmlCode" spellcheck="false" placeholder="&lt;div class=&quot;my-widget&quot;&gt;&lt;/div&gt;"></textarea></label>' +
      '</div>' +
      '<p class="hint">脚本以 defer 方式引入；外部 URL 需要放映环境能访问（离线演示可先把库下载到 HTML 所在目录，再填相对路径）。</p>' +
      '</div>' +
      '<div class="modal-foot"><button class="btn ghost" data-close-modal>取消</button><button class="btn primary" id="injApply">注入到当前页</button></div>'
    );
    const btn = $('#injApply');
    if (btn) btn.addEventListener('click', applyCustomInjection);
  }

  async function applyCustomInjection() {
    if (!S.deck) return;
    const cssUrls = splitInjectionUrls($('#injCssUrl').value);
    const jsUrls = splitInjectionUrls($('#injJsUrl').value);
    const cssCode = $('#injCssCode').value.trim();
    const jsCode = $('#injJsCode').value.trim();
    const htmlCode = $('#injHtmlCode').value.trim();
    if (!cssUrls.length && !jsUrls.length && !cssCode && !jsCode && !htmlCode) {
      toast('请至少填写一项要注入的内容', 'error');
      return;
    }
    closeModal();
    const ok = await rewriteCurrentSlideHtml((html) => {
      let out = html;
      const cssChunks = [];
      const jsChunks = [];
      cssUrls.forEach((u) => {
        if (out.indexOf(u) < 0) cssChunks.push('<link rel="stylesheet" href="' + esc(u) + '">');
      });
      jsUrls.forEach((u) => {
        if (out.indexOf(u) < 0) jsChunks.push('<script src="' + esc(u) + '" defer></script>');
      });
      if (cssCode) {
        cssChunks.push('<style data-ppt-custom="css">\n' + cssCode.replace(/<\/style/gi, '<\\/style') + '\n</style>');
      }
      if (jsCode) {
        jsChunks.push('<script data-ppt-custom="js">\n' + jsCode.replace(/<\/script/gi, '<\\/script') + '\n</script>');
      }
      if (htmlCode) jsChunks.push(htmlCode);
      if (cssChunks.length) out = injectBeforeHeadEnd(out, cssChunks.join('\n'));
      if (jsChunks.length) out = injectBeforeBodyEnd(out, jsChunks.join('\n'));
      return out;
    });
    if (ok) toast('已注入到当前页 · 保存后保留（可用「预览当前页」查看脚本效果）', 'success', 3200);
    else toast('没有可注入的新内容（可能已经在页面里了）');
  }

  // ---------------------------------------------------------
  // 放映 / 预览
  // ---------------------------------------------------------
  async function present(fromCurrent) {
    if (!S.deck) return;
    if (S.editing) endTextEditing();
    commitSlide();
    if (S.dirty) {
      const ok = await saveDeck({ quiet: true });
      if (!ok) return;
    }
    const url = S.deck.shellUrl + '#' + (fromCurrent ? (S.current + 1) : 1);
    const w = window.open(url, '_blank');
    if (!w) toast('浏览器拦截了新窗口，请允许本站弹出窗口后重试', 'error', 5000);
  }

  async function presentFromCurrent() {
    await present(true);
  }

  function openPreview() {
    if (!S.deck) return;
    if (S.editing) endTextEditing();
    commitSlide();
    const html = buildPreviewDoc(S.deck.slides[S.current].html);
    const W = S.deck.width, H = S.deck.height;
    openModal(
      '<div class="preview-head">' +
        '<div><div class="ptitle">预览当前页 · 第 ' + (S.current + 1) + ' 页</div>' +
        '<div class="ptip">脚本与交互已启用，内容为最新（包含未保存改动） · Esc 关闭</div></div>' +
        '<div class="pactions">' +
          '<button class="btn ghost" data-close-modal>返回编辑</button>' +
        '</div>' +
      '</div>' +
      '<div class="preview-stage" id="previewStage"><div class="preview-wrap" id="previewWrap">' +
        '<iframe id="previewFrame" title="当前页交互预览"></iframe>' +
      '</div></div>',
      'preview-modal'
    );
    const frame = $('#previewFrame');
    frame.style.width = W + 'px';
    frame.style.height = H + 'px';
    const fit = () => {
      const stage = $('#previewStage');
      const wrap = $('#previewWrap');
      if (!stage || !wrap) return;
      const s = Math.min((stage.clientWidth - 40) / W, (stage.clientHeight - 24) / H);
      wrap.style.width = Math.round(W * s) + 'px';
      wrap.style.height = Math.round(H * s) + 'px';
      frame.style.transform = 'scale(' + s + ')';
    };
    S.preview = { frame: frame };
    S.modalResize = fit;
    window.addEventListener('resize', fit);
    frame.addEventListener('load', () => {
      fit();
      try {
        frame.contentWindow.addEventListener('keydown', (ev) => {
          if (ev.key === 'Escape') { ev.preventDefault(); closeModal(); }
        });
      } catch (err) { /* ignore */ }
    });
    frame.srcdoc = html;
    requestAnimationFrame(fit);
  }

  // ---------------------------------------------------------
  // 目录选择器
  // ---------------------------------------------------------
  async function openDirModal(startPath) {
    let current = startPath || S.root || '';
    const render = async (p) => {
      let data;
      try {
        data = await api('/api/listdirs?path=' + encodeURIComponent(p || ''));
      } catch (err) {
        toast(err.message, 'error');
        return;
      }
      current = data.path || '';
      const items = (data.dirs || []).map((d) =>
        '<button class="dir-item" data-dir="' + esc(d.path) + '"><svg class="ic"><use href="#i-folder"></use></svg>' +
        '<span class="dname">' + esc(d.name) + '</span><span class="dsub">›</span></button>'
      ).join('');
      const head =
        '<div class="modal-head"><div class="modal-title">选择要扫描的目录</div>' +
        '<button class="modal-x" data-close-modal title="关闭"><svg class="ic"><use href="#i-close"></use></svg></button></div>' +
        '<div class="modal-body">' +
        '<div class="dir-now">' + esc(data.path || '此电脑') + '</div>' +
        '<div class="dir-row"><input id="dirPathInput" type="text" spellcheck="false" value="' + esc(data.path) + '" placeholder="直接输入文件夹路径，回车前往…">' +
        '<button class="btn ghost" id="dirGo">前往</button></div>' +
        '<div class="dir-list">' +
        (data.parent ? '<button class="dir-item" data-dir="' + esc(data.parent) + '"><svg class="ic"><use href="#i-arrow-up"></use></svg><span class="dname">上一级目录</span></button>' : '') +
        (items || '<div class="dir-empty">这里没有子文件夹</div>') +
        '</div></div>' +
        '<div class="modal-foot"><button class="btn ghost" data-close-modal>取消</button>' +
        '<button class="btn primary" id="dirUse">使用此文件夹</button></div>';
      openModal(head);
      $$('#modalBox .dir-item').forEach((b) => b.addEventListener('click', () => render(b.dataset.dir)));
      $('#dirGo').addEventListener('click', () => render($('#dirPathInput').value.trim()));
      $('#dirPathInput').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); render($('#dirPathInput').value.trim()); }
      });
      $('#dirUse').addEventListener('click', () => applyRoot(current));
    };
    await render(current);
  }

  async function applyRoot(path) {
    if (!path) { toast('请选择目录', 'error'); return; }
    if (S.deck && S.dirty && !confirm('切换目录会放弃当前未保存的修改，继续吗？')) return;
    try {
      const data = await api('/api/root', { method: 'POST', body: { path: path } });
      S.token = data.token; S.root = data.root; S.rootName = data.rootName; S.decks = data.decks || [];
      S.initialDeck = data.initialDeck || '';
      S.deck = null; S.dirty = false; S.selected = null; S.editing = null; S.frameState = null;
      const frame = $('#slideFrame');
      frame.removeAttribute('srcdoc');
      frame.src = 'about:blank';
      closeModal();
      showView('picker');
      renderPicker();
      writeHash();
      document.title = 'HTML 演示编辑器';
      toast('已切换到：' + data.root, 'success');
      // 输入的路径是一个 .html 文件 → 直接打开这份演示
      if (S.initialDeck && S.decks.some((d) => d.id === S.initialDeck)) {
        const target = S.initialDeck;
        S.initialDeck = '';
        await openDeck(target, 1);
      }
    } catch (err) {
      toast('切换目录失败：' + err.message, 'error');
    }
  }

  // ---------------------------------------------------------
  // 历史备份与恢复
  // ---------------------------------------------------------
  async function openBackups() {
    if (!S.deck) return;
    let data;
    try {
      data = await api('/api/backups?id=' + encodeURIComponent(S.deck.id));
    } catch (err) {
      toast('读取备份失败：' + err.message, 'error');
      return;
    }
    const list = (data && data.backups) || [];
    const rows = list.length ? list.map((b) => {
      const files = (b.files || []).map((f) => f.split('/').pop());
      const shown = files.slice(0, 4).join('、') + (files.length > 4 ? ' …' : '');
      return '<div class="backup-row"><div><div class="backup-name">' + esc(b.name) + '</div>' +
        '<div class="backup-files">' + (b.files || []).length + ' 个文件 · ' + esc(shown) + '</div></div>' +
        '<button class="btn ghost sm" data-restore="' + esc(b.name) + '">恢复此版本</button></div>';
    }).join('') : '<div class="dir-empty">还没有备份。每次保存前，旧版本会自动出现在这里。</div>';
    openModal(
      '<div class="modal-head"><div class="modal-title">历史备份与恢复</div>' +
      '<button class="modal-x" data-close-modal title="关闭"><svg class="ic"><use href="#i-close"></use></svg></button></div>' +
      '<div class="modal-body"><p class="hint" style="margin:0 0 10px">每次保存前，旧版本都会备份到扫描目录下的 <code>.ppt-editor-backups</code>（保留最近 24 次）。恢复某个版本前，也会先自动备份当前状态。</p>' +
      '<div class="backup-list">' + rows + '</div></div>' +
      '<div class="modal-foot"><button class="btn ghost" data-close-modal>关闭</button></div>'
    );
    $$('#modalBox [data-restore]').forEach((b) => b.addEventListener('click', async () => {
      const name = b.dataset.restore;
      if (!confirm('恢复备份 ' + name + ' 会覆盖当前文稿的对应文件（当前状态也会先自动备份）。继续吗？')) return;
      try {
        await api('/api/backup/restore', { method: 'POST', body: { id: S.deck.id, name: name } });
        closeModal();
        S.dirty = false;
        const id = S.deck.id;
        const slide = S.current + 1;
        await openDeck(id, slide);
        toast('已恢复备份：' + name, 'success');
      } catch (err) {
        toast('恢复失败：' + err.message, 'error');
      }
    }));
  }

  // ---------------------------------------------------------
  // 帮助
  // ---------------------------------------------------------
  function openHelp() {
    const rows = [
      ['保存当前文稿', '<kbd>Ctrl</kbd> + <kbd>S</kbd>'],
      ['撤销 / 重做', '<kbd>Ctrl</kbd> + <kbd>Z</kbd> / <kbd>Ctrl</kbd> + <kbd>Y</kbd>'],
      ['从第一页放映', '<kbd>F5</kbd>'],
      ['从当前页放映', '<kbd>Shift</kbd> + <kbd>F5</kbd>'],
      ['预览当前页（含脚本）', '放映选项卡 →「预览当前页」'],
      ['上一页 / 下一页', '<kbd>PageUp</kbd> / <kbd>PageDown</kbd>'],
      ['选中对象 / 进入文字编辑', '单击 / 再次单击或双击'],
      ['调整字号（选中对象）', '<kbd>Ctrl</kbd> + <kbd>+</kbd> / <kbd>−</kbd>'],
      ['微调选中对象位置', '方向键（<kbd>Shift</kbd> 加速）'],
      ['删除选中对象', '<kbd>Delete</kbd> / <kbd>Backspace</kbd>'],
      ['复制当前页', '<kbd>Ctrl</kbd> + <kbd>D</kbd>'],
      ['取消选中 / 结束编辑', '<kbd>Esc</kbd>'],
      ['缩放画布', '<kbd>Ctrl</kbd> + 鼠标滚轮'],
      ['加粗 / 倾斜 / 下划线', '<kbd>Ctrl</kbd> + <kbd>B</kbd> / <kbd>I</kbd> / <kbd>U</kbd>（选中对象）'],
    ];
    const grid = rows.map(([a, b]) =>
      '<div class="help-row"><span>' + a + '</span><span class="hk">' + b + '</span></div>'
    ).join('');
    openModal(
      '<div class="modal-head"><div class="modal-title">快捷键与使用帮助</div>' +
      '<button class="modal-x" data-close-modal title="关闭"><svg class="ic"><use href="#i-close"></use></svg></button></div>' +
      '<div class="modal-body">' +
      '<div class="help-grid"><div class="help-section">快捷键</div>' + grid + '</div>' +
      '<div class="help-note">' +
      '• 编辑视图会暂停页内动画与脚本（避免倒计时/翻牌等干扰编辑）；点击「放映」选项卡里的“预览当前页”可查看真实交互。<br>' +
      '• 保存会写回原 HTML 文件，并在目录下的 <b>.ppt-editor-backups</b> 中保留旧版本；多次保存只保留最近 24 份。标题栏的「历史」按钮可查看并恢复旧版本。<br>' +
      '• 新建/删除/移动幻灯片会改写 <b>window.DECK_MANIFEST</b>；新增页面的文件在保存时生成。<br>' +
      '• 单文件离线版（EMBEDDED_SLIDES）与多文件工程（slides/*.html）都支持编辑。<br>' +
      '• 「特效」选项卡可一键引入 Vanilla-Tilt（内联脚本，离线可用）/ Liquid Glass 纯 CSS 兼容层，也可以自定义注入任意 CSS·JS；这些效果在预览 / 放映时生效，保存后保留。<br>' +
      '• 主页顶部的路径输入框可直接输入目录或 .html 文件路径；启动时终端也会先提示输入路径。<br>' +
      '• 打包版 exe 每 3 分钟检查 GitHub Releases，有新版本会自动下载并重启（继承当前目录 / 端口 / 当前文稿）；有未保存修改时会等你保存后再重启。' +
      '</div></div>'
    );
  }

  // ---------------------------------------------------------
  // 幻灯片结构 / 大纲切换 / 缩放控件
  // ---------------------------------------------------------
  function bindChrome() {
    // 标题栏
    $('#btnBack').addEventListener('click', closeDeckToPicker);
    $('#btnSave').addEventListener('click', () => saveDeck());
    $('#btnPresent').addEventListener('click', () => present(false));
    $('#btnHelp').addEventListener('click', openHelp);
    $('#btnBackups').addEventListener('click', openBackups);

    // 登录 / 首次创建管理员 / 退出 / 账号管理
    $('#loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = $('#loginUser').value.trim();
      const password = $('#loginPass').value;
      if (!username || !password) { showLoginError('请输入用户名和密码', 'login'); return; }
      const btn = e.target.querySelector('button[type="submit"]');
      if (btn) btn.disabled = true;
      try {
        await api('/api/auth/login', { method: 'POST', body: { username, password } });
        $('#loginPass').value = '';
        showLoginError('', 'login');
        await authGate();
      } catch (err) {
        showLoginError(err.message, 'login');
      } finally { if (btn) btn.disabled = false; }
    });
    $('#setupForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = $('#setupUser').value.trim();
      const display_name = $('#setupName').value.trim();
      const p1 = $('#setupPass').value, p2 = $('#setupPass2').value;
      if (p1 !== p2) { showLoginError('两次输入的密码不一致', 'setup'); return; }
      if (p1.length < 4) { showLoginError('密码至少需要 4 个字符', 'setup'); return; }
      const btn = e.target.querySelector('button[type="submit"]');
      if (btn) btn.disabled = true;
      try {
        await api('/api/auth/setup', { method: 'POST', body: { username, display_name, password: p1 } });
        showLoginError('', 'setup');
        await authGate();
      } catch (err) {
        showLoginError(err.message, 'setup');
      } finally { if (btn) btn.disabled = false; }
    });
    $('#btnLogout').addEventListener('click', async () => {
      if (S.dirty && !confirm('当前有未保存的修改，退出登录将丢失。仍要退出吗？')) return;
      try { await api('/api/auth/logout', { method: 'POST', body: {} }); } catch (err) { /* ignore */ }
      S.dirty = false;
      location.reload();
    });
    $('#btnAdminUsers').addEventListener('click', () => { openAdminUsers(); });

    // 批注 / 讨论区
    $('#btnAddAnno').addEventListener('click', addAnnotationFromForm);
    $('#btnPostDiscuss').addEventListener('click', postDiscussion);
    $('#annoText').addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); addAnnotationFromForm(); }
    });
    $('#discussText').addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); postDiscussion(); }
    });
    $('#annoList').addEventListener('click', onAnnoListClick);
    $('#discussList').addEventListener('click', onDiscussListClick);

    // 主页
    $('#btnPickRoot').addEventListener('click', () => openDirModal(S.root));
    $('#btnPickRootEmpty').addEventListener('click', () => openDirModal(S.root));
    $('#btnRefreshDecks').addEventListener('click', async () => {
      try { await refreshBootstrap(); toast('已重新扫描目录', 'success'); }
      catch (err) { toast(err.message, 'error'); }
    });
    // 主页路径输入框：输入目录或 .html 文件路径 → 打开
    const applyRootInput = () => {
      const inp = $('#rootPathInput');
      const value = inp ? inp.value.trim() : '';
      if (!value) { toast('请输入目录或 .html 文件路径', 'error'); return; }
      applyRoot(value);
    };
    const applyRootBtn = $('#btnApplyRoot');
    if (applyRootBtn) applyRootBtn.addEventListener('click', applyRootInput);
    const rootPathInput = $('#rootPathInput');
    if (rootPathInput) {
      rootPathInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); applyRootInput(); }
      });
    }

    // 功能区标签
    $$('.rtab').forEach((b) => b.addEventListener('click', () => setRibbonTab(b.dataset.tab)));
    // 左侧标签
    $$('.lp-tab').forEach((b) => b.addEventListener('click', () => {
      const tab = b.dataset.ltab;
      $$('.lp-tab').forEach((x) => x.classList.toggle('active', x === b));
      $('#thumbList').classList.toggle('hidden', tab !== 'slides');
      $('#outlinePanel').classList.toggle('hidden', tab !== 'outline');
      if (tab === 'outline') {
        renderOutline();
        setTimeout(() => { const inp = $('#outlineSearch'); if (inp) inp.focus(); }, 30);
      }
    }));
    // 右侧标签
    $$('.rp-tab').forEach((b) => b.addEventListener('click', () => setRightTab(b.dataset.rtab)));

    // 缩略图列表事件（委托）
    $('#thumbList').addEventListener('click', (e) => {
      const it = e.target.closest('.thumb-item');
      if (!it) return;
      const i = Number(it.dataset.index);
      if (i !== S.current) gotoSlide(i);
    });
    $('#thumbList').addEventListener('dragstart', (e) => {
      const it = e.target.closest('.thumb-item');
      if (!it) return;
      S.thumbDrag = Number(it.dataset.index);
      try {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(S.thumbDrag));
      } catch (err) { /* ignore */ }
      it.classList.add('dragging');
    });
    $('#thumbList').addEventListener('dragend', () => {
      S.thumbDrag = null;
      $$('.thumb-item', $('#thumbList')).forEach((x) => x.classList.remove('dragging', 'drag-over'));
    });
    $('#thumbList').addEventListener('dragover', (e) => {
      if (S.thumbDrag == null) return;
      const it = e.target.closest('.thumb-item');
      if (!it) return;
      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'move'; } catch (err) { /* ignore */ }
      $$('.thumb-item.drag-over', $('#thumbList')).forEach((x) => { if (x !== it) x.classList.remove('drag-over'); });
      it.classList.add('drag-over');
    });
    $('#thumbList').addEventListener('drop', (e) => {
      const it = e.target.closest('.thumb-item');
      if (!it) return;
      e.preventDefault();
      let from = S.thumbDrag;
      if (from == null) { try { from = Number(e.dataTransfer.getData('text/plain')); } catch (err) { from = NaN; } }
      const to = Number(it.dataset.index);
      S.thumbDrag = null;
      $$('.thumb-item.drag-over', $('#thumbList')).forEach((x) => x.classList.remove('drag-over'));
      if (Number.isFinite(from) && from !== to) moveSlide(from, to);
    });

    // 左侧底部按钮
    $('#btnAddSlide').addEventListener('click', () => addSlide('blank'));
    $('#btnAddDup').addEventListener('click', () => addSlide('dup'));

    // 大纲搜索
    $('#outlineSearch').addEventListener('input', debounce(paintOutline, 120));
    $('#outlineList').addEventListener('click', (e) => {
      const b = e.target.closest('.outline-line');
      if (!b) return;
      jumpToOutline(Number(b.dataset.slide), b.dataset.text);
    });

    // 画布翻页 / 缩放
    $('#btnPrevSlide').addEventListener('click', () => gotoSlide(S.current - 1));
    $('#btnNextSlide').addEventListener('click', () => gotoSlide(S.current + 1));
    $('#zoomSlider').addEventListener('input', (e) => setZoom('manual', Number(e.target.value) / 100));
    $('#sbZoomIn').addEventListener('click', () => setZoom('manual', Math.min(4, Math.round(S.scale * 100 + 10) / 100)));
    $('#sbZoomOut').addEventListener('click', () => setZoom('manual', Math.max(0.05, Math.round(S.scale * 100 - 10) / 100)));
    $('#btnFit').addEventListener('click', () => setZoom('fit'));

    $('#canvasScroll').addEventListener('wheel', (e) => {
      if (!e.ctrlKey || !S.deck) return;
      e.preventDefault();
      const dir = e.deltaY < 0 ? 1 : -1;
      setZoom('manual', clamp(Math.round(S.scale * 100 + dir * 5) / 100, 0.05, 4));
    }, { passive: false });

    // 文本编辑相关：选区改变时刷新工具状态（用 iframe 的 selectionchange 在 attachFrame 里没有绑定，省略）

    // 右侧对象面板
    $('#iFontFamily').addEventListener('change', (e) => setFontFamily(e.target.value));
    $('#iFontSize').addEventListener('change', (e) => changeFontSize(0, Number(e.target.value)));
    $('#iLineHeight').addEventListener('change', (e) => {
      const v = e.target.value.trim();
      applyStyles({ lineHeight: v === '' ? '' : v });
    });
    $('#iLetterSpacing').addEventListener('change', (e) => {
      const v = e.target.value.trim();
      applyStyles({ letterSpacing: v === '' ? '' : v + 'px' });
    });
    $('#iTextColor').addEventListener('change', (e) => applyStyles({ color: e.target.value }));
    $('#iFillColor').addEventListener('change', (e) => applyStyles({ backgroundColor: e.target.value }));
    $('#iFillNone').addEventListener('click', () => applyStyles({ backgroundColor: 'transparent' }));
    $$('#iAlign button').forEach((b) => b.addEventListener('click', () => setAlign(b.dataset.align)));
    ['#iX', '#iY', '#iW', '#iH'].forEach((sel) => {
      const input = $(sel);
      input.addEventListener('change', applyGeometryChange);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
    });
    $('#iResetPos').addEventListener('click', resetPosition);
    $('#iResetSize').addEventListener('click', resetSize);
    $('#iSelectParent').addEventListener('click', selectParent);
    $('#iDeleteObj').addEventListener('click', deleteSelectedElement);

    // 右侧幻灯片面板
    $('#slideLabelInput').addEventListener('change', (e) => renameCurrentSlide(e.target.value));
    $('#slideBgColor').addEventListener('change', (e) => {
      const doc = getFrameDoc(); if (!doc || !doc.body) return;
      const before = serializeCurrent();
      doc.body.style.backgroundColor = e.target.value;
      afterStyleMutation(before);
    });
    $('#slideBgNone').addEventListener('click', () => {
      const doc = getFrameDoc(); if (!doc || !doc.body) return;
      const before = serializeCurrent();
      doc.body.style.removeProperty('background-color');
      afterStyleMutation(before);
    });
    $('#slideDupBtn').addEventListener('click', () => addSlide('dup'));
    $('#slideDelBtn').addEventListener('click', deleteSlide);

    // 功能区按钮委托
    $('#ribbon').addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b || b.disabled) return;
      handleAction(b.dataset.act, b);
    });

    // 功能区控件
    $('#fontFamily').addEventListener('change', (e) => setFontFamily(e.target.value));
    $('#fontSize').addEventListener('change', (e) => changeFontSize(0, Number(e.target.value)));
    $('#lineHeight').addEventListener('change', (e) => {
      const v = e.target.value.trim();
      applyStyles({ lineHeight: v === '' ? '' : v });
    });
    $('#letterSpacing').addEventListener('change', (e) => {
      const v = e.target.value.trim();
      applyStyles({ letterSpacing: v === '' ? '' : v + 'px' });
    });
    $('#textColor').addEventListener('change', (e) => applyStyles({ color: e.target.value }));
    $('#fillColor').addEventListener('change', (e) => applyStyles({ backgroundColor: e.target.value }));

    // 图片选择
    $('#imageInput').addEventListener('change', onImagePicked);
    $('#replaceImageInput').addEventListener('change', onImagePicked);

    // 模态框背景点击 / 关闭按钮
    $('#modalBackdrop').addEventListener('click', (e) => {
      if (e.target === $('#modalBackdrop')) closeModal();
      const closer = e.target.closest && e.target.closest('[data-close-modal]');
      if (closer) { e.preventDefault(); closeModal(); }
    });

    // 选中手柄
    $$('#selectOverlay .sel-handle').forEach((h) => h.addEventListener('pointerdown', onHandlePointerDown));
    document.addEventListener('pointermove', onDocPointerMove);
    document.addEventListener('pointerup', onDocPointerUp);
    document.addEventListener('pointercancel', onDocPointerCancel);

    // 尺寸变化
    if ('ResizeObserver' in window) {
      const ro = new ResizeObserver(debounce(() => { if (S.deck) applyScale(); }, 60));
      ro.observe($('#canvasScroll'));
      ro.observe($('#thumbList'));
    }
    window.addEventListener('resize', debounce(() => {
      if (S.deck) applyScale();
      layoutPickerCovers();
    }, 100));

    // 键盘
    window.addEventListener('keydown', onWindowKeyDown);

    // 离开确认
    window.addEventListener('beforeunload', (e) => {
      if (S.dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
  }

  function handleAction(act, btn) {
    switch (act) {
      case 'undo': undo(); break;
      case 'redo': redo(); break;
      case 'add-slide': addSlide('blank'); break;
      case 'dup-slide': addSlide('dup'); break;
      case 'del-slide': deleteSlide(); break;
      case 'move-up': moveSlide(S.current, S.current - 1); break;
      case 'move-down': moveSlide(S.current, S.current + 1); break;
      case 'font-inc': changeFontSize(1); break;
      case 'font-dec': changeFontSize(-1); break;
      case 'bold': toggleBold(); break;
      case 'italic': toggleItalic(); break;
      case 'underline': toggleUnderline(); break;
      case 'strike': toggleStrike(); break;
      case 'align': setAlign(btn.dataset.align); break;
      case 'front': changeLayer(1); break;
      case 'back': changeLayer(-1); break;
      case 'clear-format': clearFormatting(); break;
      case 'select-parent': selectParent(); break;
      case 'insert-text': insertText(); break;
      case 'insert-rect': insertRect(); break;
      case 'insert-image': chooseImage((dataUrl, file) => insertImage(dataUrl, file)); break;
      case 'insert-hr': insertHr(); break;
      case 'replace-image': requestReplaceImage(); break;
      case 'present': present(false); break;
      case 'present-current': presentFromCurrent(); break;
      case 'preview': openPreview(); break;
      case 'fx-tilt-inject': injectVanillaTilt(); break;
      case 'fx-tilt-toggle': toggleTilt(); break;
      case 'fx-glass-toggle': toggleGlass(); break;
      case 'fx-custom': openCustomInject(); break;
      case 'zoom-fit': setZoom('fit'); break;
      case 'zoom-50': setZoom('manual', 0.5); break;
      case 'zoom-75': setZoom('manual', 0.75); break;
      case 'zoom-100': setZoom('manual', 1); break;
      case 'zoom-125': setZoom('manual', 1.25); break;
      case 'zoom-150': setZoom('manual', 1.5); break;
      case 'reload-deck': reloadDeckFromDisk(); break;
      default: break;
    }
  }

  // ---------------------------------------------------------
  // 键盘
  // ---------------------------------------------------------
  function handleShortcut(e) {
    if (!S.deck) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = (e.key || '').toLowerCase();

    if (mod && k === 's') { e.preventDefault(); saveDeck(); return; }
    if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (mod && k === 'y') { e.preventDefault(); redo(); return; }
    if (mod && k === 'd') { e.preventDefault(); addSlide('dup'); return; }
    if (e.key === 'F5') { e.preventDefault(); present(!!e.shiftKey); return; }
    if (e.key === 'Escape') {
      if (S.selected) { e.preventDefault(); selectElement(null); }
      return;
    }
    if (e.key === 'PageDown') { e.preventDefault(); gotoSlide(S.current + 1); return; }
    if (e.key === 'PageUp') { e.preventDefault(); gotoSlide(S.current - 1); return; }
    if (e.key === 'Home' && mod) { e.preventDefault(); gotoSlide(0); return; }
    if (e.key === 'End' && mod) { e.preventDefault(); gotoSlide(S.deck.slides.length - 1); return; }

    if (!mod && S.selected) {
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelectedElement(); return; }
      if (e.key === 'Enter') { e.preventDefault(); beginTextEdit(S.selected); return; }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        if (e.key === 'ArrowLeft') nudge(-step, 0);
        else if (e.key === 'ArrowRight') nudge(step, 0);
        else if (e.key === 'ArrowUp') nudge(0, -step);
        else nudge(0, step);
        return;
      }
    }
    if (mod && (e.key === '+' || e.key === '=')) { e.preventDefault(); changeFontSize(1); return; }
    if (mod && e.key === '-') { e.preventDefault(); changeFontSize(-1); return; }
  }

  function onWindowKeyDown(e) {
    // 模态框打开时只处理 Esc
    if (!$('#modalBackdrop').classList.contains('hidden')) {
      if (e.key === 'Escape') { e.preventDefault(); closeModal(); }
      return;
    }
    if (!S.deck) return;

    const t = e.target;
    if (t && t.closest && t.closest('input, textarea, select, [contenteditable="true"]')) {
      if ((e.ctrlKey || e.metaKey) && (e.key || '').toLowerCase() === 's') { e.preventDefault(); saveDeck(); }
      return;
    }
    // 按钮 / 链接获得焦点时，仍然允许带修饰键的全局快捷键与 F5，但不抢 Enter / Delete / 方向键
    if (t && t.closest && t.closest('button, a') && !(e.ctrlKey || e.metaKey) && e.key !== 'F5') {
      return;
    }
    if (S.editing) {
      // 焦点还在画布里时编辑按键交给 iframe 原生处理；若焦点已回到父窗口，仍允许保存与退出编辑
      if ((e.ctrlKey || e.metaKey) && (e.key || '').toLowerCase() === 's') { e.preventDefault(); saveDeck(); }
      else if (e.key === 'Escape') { e.preventDefault(); endTextEditing(); }
      return;
    }
    handleShortcut(e);
  }

  function onFrameKeyDown(e) {
    if (!$('#modalBackdrop').classList.contains('hidden')) {
      if (e.key === 'Escape') { e.preventDefault(); closeModal(); }
      return;
    }
    if (S.editing) {
      if (e.key === 'Escape') { e.preventDefault(); endTextEditing(); }
      return;
    }
    handleShortcut(e);
  }

  // ---------------------------------------------------------
  // 初始化
  // ---------------------------------------------------------
  // ---------------------------------------------------------
  // 讨论区 / 批注 / 备注（协作数据独立存放，放映时不显示）
  // ---------------------------------------------------------
  function canDeleteCollab(item) {
    if (!item || !S.user) return false;
    return item.username === S.user.username || S.user.role === 'admin';
  }

  async function refreshCollab() {
    if (!S.deck) {
      S.collab = { discussions: [], annotations: [] };
      S.collabDeck = null;
      renderAnnotations();
      renderDiscussions();
      return;
    }
    const deckId = S.deck.id;
    S.collabDeck = deckId;
    try {
      const data = await api('/api/collab?deck=' + encodeURIComponent(deckId));
      if (!S.deck || S.deck.id !== deckId) return;
      S.collab = { discussions: data.discussions || [], annotations: data.annotations || [] };
    } catch (err) { return; }
    renderAnnotations();
    renderDiscussions();
  }

  function renderAnnotations() {
    const box = $('#annoList');
    if (!box) return;
    const all = (S.collab && S.collab.annotations) || [];
    const items = all.filter((a) => Number(a.slide) === S.current);
    const cnt = $('#annoCount');
    if (cnt) cnt.textContent = items.length ? ('本页 ' + items.length + ' 条') : '';
    if (!S.deck) { box.innerHTML = '<div class="collab-empty">打开一份演示后可查看批注。</div>'; return; }
    if (!items.length) {
      box.innerHTML = '<div class="collab-empty">本页还没有批注 / 备注。<br>在上方写一条；批注可勾选“关联选中对象”，点击卡片底部锚点可定位。</div>';
      return;
    }
    box.innerHTML = items.map((a) => {
      const isNote = a.kind === 'note';
      const deleted = canDeleteCollab(a) ? '<button class="anno-del" data-anno-del="' + esc(a.id) + '">删除</button>' : '';
      let foot = '<span>' + (isNote ? '备注（放映不显示）' : '页面批注') + '</span>';
      if (a.anchor && a.anchor.snippet) {
        foot += '<button class="anno-anchor" data-anno-anchor="' + esc(a.id) + '" title="点击定位到批注关联的对象">↪ ' +
          esc((a.anchor.tag || '') + ' · ' + a.anchor.snippet) + '</button>';
      }
      return '<div class="anno-card ' + (isNote ? 'kind-note' : 'kind-comment') + '">' +
        '<div class="anno-head"><span class="anno-kind">' + (isNote ? '备注框' : '批注框') + '</span><b>' + esc(a.display_name || a.username) + '</b>' +
        '<span class="anno-time">' + esc((a.time || '').slice(5, 16)) + '</span></div>' +
        '<div class="anno-text">' + esc(a.text || '') + '</div>' +
        '<div class="anno-foot">' + foot + deleted + '</div></div>';
    }).join('');
  }

  function renderDiscussions() {
    const box = $('#discussList');
    if (!box) return;
    const all = ((S.collab && S.collab.discussions) || []).slice().sort((a, b) => (a.created_at || 0) - (b.created_at || 0));
    if (!S.deck) { box.innerHTML = '<div class="collab-empty">打开一份演示后可查看讨论区。</div>'; return; }
    if (!all.length) { box.innerHTML = '<div class="collab-empty">还没有人发言，来讨论一下这套演示的内容吧。</div>'; return; }
    box.innerHTML = all.map((m) => {
      const del = canDeleteCollab(m) ? '<button class="discuss-del" data-discuss-del="' + esc(m.id) + '">删除</button>' : '';
      const slideBadge = (m.slide !== null && m.slide !== undefined) ? '<span class="discuss-slide">第 ' + (Number(m.slide) + 1) + ' 页</span>' : '';
      return '<div class="discuss-card">' +
        '<div class="discuss-head"><b>' + esc(m.display_name || m.username) + '</b>' + slideBadge +
        '<span class="anno-time">' + esc((m.time || '').slice(5, 16)) + '</span></div>' +
        '<div class="discuss-text">' + esc(m.text || '') + '</div>' +
        '<div class="discuss-foot"><span>@' + esc(m.username) + '</span>' + del + '</div></div>';
    }).join('');
  }

  async function addAnnotationFromForm() {
    if (!S.deck) return;
    const ta = $('#annoText');
    const text = ta.value.trim();
    if (!text) { toast('请先写批注 / 备注内容'); ta.focus(); return; }
    const kindEl = document.querySelector('input[name="annoKind"]:checked');
    const kind = kindEl ? kindEl.value : 'comment';
    let anchor = null;
    if (kind === 'comment' && $('#annoAnchor').checked && S.selected && S.selected.isConnected) {
      const el = S.selected;
      anchor = {
        path: elementPath(el),
        tag: el.tagName.toLowerCase(),
        snippet: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60),
      };
    }
    try {
      await api('/api/annotations', { method: 'POST', body: { deck: S.deck.id, slide: S.current, kind, text, anchor } });
      ta.value = '';
      await refreshCollab();
      toast(kind === 'note' ? '已添加备注框（放映时不显示）' : '已添加批注框（放映时不显示）', 'success');
    } catch (err) { toast('添加失败：' + err.message, 'error'); }
  }

  async function postDiscussion() {
    if (!S.deck) return;
    const ta = $('#discussText');
    const text = ta.value.trim();
    if (!text) { toast('请先写讨论内容'); ta.focus(); return; }
    const slide = $('#discussCite').checked ? S.current : null;
    try {
      await api('/api/discussions', { method: 'POST', body: { deck: S.deck.id, text, slide } });
      ta.value = '';
      await refreshCollab();
      toast('已发表到讨论区', 'success');
    } catch (err) { toast('发表失败：' + err.message, 'error'); }
  }

  async function onAnnoListClick(e) {
    const del = e.target.closest('[data-anno-del]');
    if (del) {
      if (!confirm('删除这条批注 / 备注？')) return;
      try {
        await api('/api/annotations/delete', { method: 'POST', body: { deck: S.deck.id, id: del.dataset.annoDel } });
        await refreshCollab();
        toast('已删除', 'success');
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    const anc = e.target.closest('[data-anno-anchor]');
    if (anc) {
      const item = ((S.collab && S.collab.annotations) || []).find((x) => x.id === anc.dataset.annoAnchor);
      const el = item && item.anchor && Array.isArray(item.anchor.path)
        ? resolveElementPath(getFrameDoc(), item.anchor.path) : null;
      if (el) { selectElement(el); toast('已定位到批注关联的对象'); }
      else { toast('关联的对象已变化，无法定位'); }
    }
  }

  async function onDiscussListClick(e) {
    const del = e.target.closest('[data-discuss-del]');
    if (!del) return;
    if (!confirm('删除这条讨论？')) return;
    try {
      await api('/api/discussions/delete', { method: 'POST', body: { deck: S.deck.id, id: del.dataset.discussDel } });
      await refreshCollab();
      toast('已删除', 'success');
    } catch (err) { toast(err.message, 'error'); }
  }

  // ---------------------------------------------------------
  // 账号管理（仅运行本机的管理员；服务端会再校验）
  // ---------------------------------------------------------
  function openAdminUsers() {
    if (!S.canManageUsers) { toast('账号只能在运行编辑器的电脑上，由本机管理员创建 / 管理', 'error'); return; }
    showAdminUsersModal();
  }

  async function showAdminUsersModal() {
    let data, auditData;
    try {
      data = await api('/api/admin/users');
      auditData = await api('/api/audit?limit=30');
    } catch (err) { toast('读取账号失败：' + err.message, 'error'); return; }
    const users = data.users || [];
    const rows = users.map((u) => {
      const isSelf = u.username === (S.user && S.user.username);
      const acts = isSelf ? '<span class="udisplay">当前登录</span>' :
        '<span class="uacts"><button class="link-btn" data-admin-reset="' + esc(u.username) + '">重置密码</button>' +
        '<button class="link-btn" data-admin-del="' + esc(u.username) + '">删除</button></span>';
      return '<div class="admin-user-row"><span class="uname">' + esc(u.username) + '</span>' +
        '<span class="udisplay">' + esc(u.display_name || '') + '</span>' +
        '<span class="urole">' + (u.role === 'admin' ? '管理员' : '成员') + '</span>' + acts + '</div>';
    }).join('') || '<div class="collab-empty">还没有账号</div>';
    const auditRows = (auditData.entries || []).slice().reverse().map((ev) => {
      const d = ev.detail && typeof ev.detail === 'object' ? JSON.stringify(ev.detail) : '';
      return '<div class="audit-row"><span class="atime">' + esc((ev.time || '').slice(5)) + '</span>' +
        '<span class="auser">' + esc(ev.user || '—') + '</span><span>' + esc(ev.action || '') +
        (d ? ' · ' + esc(d.slice(0, 120)) : '') + '</span></div>';
    }).join('') || '<div class="collab-empty">暂无操作日志</div>';

    openModal(
      '<div class="modal-head"><div class="modal-title">账号管理 <span class="muted normal" style="font-size:11px">（仅运行本机的服务端可创建）</span></div>' +
      '<button class="modal-x" data-close-modal title="关闭"><svg class="ic"><use href="#i-close"></use></svg></button></div>' +
      '<div class="modal-body">' +
      '<p class="hint" style="margin:0 0 10px">账号保存在启动目录的 <code>.html-ppt-editor/users.json</code>（密码为 PBKDF2 哈希）；<b>远程端只能登录，不能在网页里创建账号</b>。</p>' +
      '<div class="admin-list">' + rows + '</div>' +
      '<div class="ins-sec-title" style="margin-top:14px">创建新账号</div>' +
      '<form id="adminCreateForm" class="admin-create" autocomplete="off">' +
        '<label>用户名<input id="adminNewUser" type="text" maxlength="32" required placeholder="2–32 个字符"></label>' +
        '<label>显示名称<input id="adminNewName" type="text" maxlength="40" placeholder="显示在批注 / 讨论里"></label>' +
        '<label>密码（至少 4 位）<input id="adminNewPass" type="password" required></label>' +
        '<label>角色<select id="adminNewRole"><option value="user">成员</option><option value="admin">管理员</option></select></label>' +
        '<button type="submit" class="btn primary sm wide" style="height:32px">创建账号</button>' +
      '</form>' +
      '<div class="admin-audit"><div class="ins-sec-title">最近操作日志（.html-ppt-editor/audit.log）</div>' + auditRows + '</div>' +
      '</div>' +
      '<div class="modal-foot"><button class="btn ghost" data-close-modal>关闭</button></div>'
    );
    $('#adminCreateForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = {
        username: $('#adminNewUser').value.trim(),
        display_name: $('#adminNewName').value.trim(),
        password: $('#adminNewPass').value,
        role: $('#adminNewRole').value,
      };
      try {
        await api('/api/admin/users', { method: 'POST', body: payload });
        toast('已创建账号：' + payload.username, 'success');
        await showAdminUsersModal();
      } catch (err) { toast('创建失败：' + err.message, 'error'); }
    });
    $$('#modalBox [data-admin-del]').forEach((b) => b.addEventListener('click', async () => {
      const uname = b.dataset.adminDel;
      if (!confirm('确定删除账号 ' + uname + ' 吗？')) return;
      try {
        await api('/api/admin/users/delete', { method: 'POST', body: { username: uname } });
        toast('已删除账号：' + uname, 'success');
        await showAdminUsersModal();
      } catch (err) { toast('删除失败：' + err.message, 'error'); }
    }));
    $$('#modalBox [data-admin-reset]').forEach((b) => b.addEventListener('click', async () => {
      const uname = b.dataset.adminReset;
      const pw = prompt('给 ' + uname + ' 设置新密码（至少 4 位）：');
      if (!pw) return;
      try {
        await api('/api/admin/users/password', { method: 'POST', body: { username: uname, password: pw } });
        toast('已重置 ' + uname + ' 的密码', 'success');
      } catch (err) { toast('重置失败：' + err.message, 'error'); }
    }));
  }

  function showLoginError(msg, pane) {
    const el = $(pane === 'setup' ? '#setupError' : '#loginError');
    if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('hidden', !msg);
  }

  async function authGate() {
    let st;
    try {
      st = await api('/api/auth/status');
    } catch (err) {
      showView('login');
      showLoginError(err.message, 'login');
      return;
    }
    S.isLocal = !!st.isLocal;
    S.canManageUsers = !!st.canManageUsers;
    if (st.authenticated) {
      S.user = st.user;
      updateUserChrome();
      await startApp();
      return;
    }
    S.user = null;
    updateUserChrome();
    showView('login');
    // 尚无账号时：只有本机（运行编辑器的电脑）才显示“首次创建管理员”表单；远程端只提示
    const mustSetup = !!st.needsSetup && !!st.isLocal;
    $('#loginPane').classList.toggle('hidden', mustSetup);
    $('#setupPane').classList.toggle('hidden', !mustSetup);
    $('#loginNoAccount').classList.toggle('hidden', !(st.needsSetup && !st.isLocal));
    showLoginError('', 'login');
    showLoginError('', 'setup');
    setTimeout(() => {
      const target = mustSetup ? $('#setupUser') : $('#loginUser');
      if (target) target.focus();
    }, 30);
  }

  async function startApp() {
    try {
      await refreshBootstrap();
    } catch (err) {
      document.body.insertAdjacentHTML('beforeend',
        '<div style="position:fixed;left:20px;bottom:20px;z-index:999;background:#9f352f;color:#fff;padding:10px 14px;border-radius:8px">' +
        esc(err.message) + '</div>');
      return;
    }
    const h = parseHash();
    if (h.deck && S.decks.some((d) => d.id === h.deck)) {
      await openDeck(h.deck, h.slide);
    } else if (S.initialDeck && S.decks.some((d) => d.id === S.initialDeck)) {
      // 启动时输入的是某个 .html 文件 → 直接打开这份演示
      const target = S.initialDeck;
      S.initialDeck = '';
      await openDeck(target, 1);
    } else if (S.decks.length === 1) {
      await openDeck(S.decks[0].id, 1);
    } else {
      showView('picker');
      writeHash();
    }
  }

  async function boot() {
    // 对象属性面板里的字体下拉框与功能区共用同一组选项
    const srcSel = $('#fontFamily'), dstSel = $('#iFontFamily');
    if (srcSel && dstSel && !dstSel.options.length) dstSel.innerHTML = srcSel.innerHTML;
    bindChrome();
    // 心跳：让本地服务知道浏览器还开着，以及当前有没有未保存修改（自动更新重启用）
    setInterval(() => { if (S.deck) reportActivity(true); }, 20000);
    await authGate();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

})();
