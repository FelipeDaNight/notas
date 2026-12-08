/* Notas — editor de páginas em blocos, offline, feito para o iPhone (PWA).
   Salva no aparelho (IndexedDB) e, com login, sincroniza na nuvem (Supabase). */
(() => {
  'use strict';

  // ============ utilidades ============
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const isMobile = () => matchMedia('(max-width: 820px)').matches;
  const isTouch = () => matchMedia('(hover: none)').matches;
  const KEY = 'notas.db.v1';

  // ============ armazenamento (IndexedDB) ============
  const idb = (() => {
    let dbp = null;
    const open = () => dbp ||= new Promise((res, rej) => {
      const r = indexedDB.open('notas', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('images'); };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const run = (st, mode, fn) => open().then((d) => new Promise((res, rej) => {
      const t = d.transaction(st, mode);
      const req = fn(t.objectStore(st));
      t.oncomplete = () => res(req && req.result);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    }));
    return {
      get: (st, k) => run(st, 'readonly', (s) => s.get(k)),
      put: (st, k, v) => run(st, 'readwrite', (s) => s.put(v, k)),
      clear: (st) => run(st, 'readwrite', (s) => s.clear()),
    };
  })();

  // ============ dados ============
  let db = null;
  let currentId = null;
  let saveTimer = null;
  let useLS = false; // reserva caso o IndexedDB não esteja disponível
  const sigs = new Map();
  const bc = 'BroadcastChannel' in window ? new BroadcastChannel('notas') : null;

  function normalize(d) {
    d.pages ||= {}; d.root ||= []; d.settings ||= {};
    d.settings.expanded ||= {};
    d.sync ||= {};
    d.sync.dirty ||= {}; d.sync.tomb ||= {}; d.sync.uploaded ||= {};
    d.metaUpdated ||= 0;
    return d;
  }
  const sigOf = (p) => { const { updated, ...rest } = p; return JSON.stringify(rest); };
  const metaSig = () => JSON.stringify(db.root);
  function resetSigs() {
    sigs.clear();
    for (const p of Object.values(db.pages)) sigs.set(p.id, sigOf(p));
    sigs.set('__meta', metaSig());
  }

  async function load() {
    let d = null;
    try { d = await idb.get('kv', 'db'); } catch (e) { useLS = true; }
    let fromLS = false;
    if (!d) {
      try {
        const raw = localStorage.getItem(KEY);
        if (raw) { d = JSON.parse(raw); fromLS = true; if (!useLS) await migrateImages(d); }
      } catch (e) { console.error(e); }
    }
    db = normalize(d || seed());
    resetSigs();
    await persistNow();
    if (fromLS && !useLS) try { localStorage.removeItem(KEY); } catch {}
  }

  // versões antigas guardavam fotos como texto (data URL); agora ficam como arquivos
  async function migrateImages(d) {
    const toBlob = async (u) => (await fetch(u)).blob();
    for (const p of Object.values(d.pages || {})) {
      for (const b of p.blocks || []) {
        if (b.type === 'image' && b.src?.startsWith('data:')) {
          const id = uid();
          await idb.put('images', id, await toBlob(b.src));
          b.img = id; delete b.src;
        }
      }
      const m = /^url\("(data:[^"]+)"\)$/.exec(p.cover || '');
      if (m) { const id = uid(); await idb.put('images', id, await toBlob(m[1])); p.cover = 'img:' + id; }
    }
  }

  // descobre o que mudou desde o último salvamento e marca para sincronizar
  function stamp() {
    const now = Date.now();
    let changed = false;
    for (const p of Object.values(db.pages)) {
      const sg = sigOf(p);
      if (sigs.get(p.id) !== sg) {
        sigs.set(p.id, sg);
        p.updated = Math.max(now, (p.updated || 0) + 1);
        db.sync.dirty[p.id] = 1;
        changed = true;
      }
    }
    const ms = metaSig();
    if (sigs.get('__meta') !== ms) { sigs.set('__meta', ms); db.metaUpdated = now; db.sync.dirty.__meta = 1; changed = true; }
    return changed;
  }

  function persist() {
    const changed = stamp();
    persistNow();
    if (changed) { bc?.postMessage('changed'); syncSoon(); }
  }

  let writing = null, writeAgain = false;
  function persistNow() {
    if (useLS) {
      try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { toast('Sem espaço para salvar. Exporte um backup.'); }
      return Promise.resolve();
    }
    if (writing) { writeAgain = true; return writing; }
    // o IndexedDB copia os dados na hora e grava em segundo plano, sem travar a digitação
    writing = idb.put('kv', 'db', db)
      .catch((e) => { console.error(e); toast('Não foi possível salvar.'); })
      .finally(() => { writing = null; if (writeAgain) { writeAgain = false; persistNow(); } });
    return writing;
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 400);
    updateQuickStart();
  }

  function flush() {
    clearTimeout(saveTimer);
    if (currentId && db.pages[currentId] && editor.dataset.page === currentId) {
      db.pages[currentId].blocks = collectBlocks();
    }
    persist();
  }

  function mkPage(parent = null, title = '', icon = '') {
    const id = uid();
    if (db.settings) db.settings.pristine = false;
    db.pages[id] = {
      id, title, icon, cover: '', parent, children: [], blocks: [],
      favorite: false, trashed: false, full: false, created: Date.now(), updated: Date.now(),
    };
    if (parent && db.pages[parent]) {
      db.pages[parent].children.push(id);
      db.settings.expanded[parent] = true;
    } else db.root.push(id);
    return id;
  }

  // conserta a árvore depois de juntar dados de vários aparelhos
  function fixTree() {
    const P = db.pages;
    const uniq = (a) => [...new Set(a)];
    db.root = uniq(db.root).filter((id) => P[id] && !(P[id].parent && P[P[id].parent]));
    for (const p of Object.values(P)) {
      p.children = uniq(p.children || []).filter((c) => P[c] && P[c].parent === p.id);
    }
    for (const p of Object.values(P)) {
      if (p.parent && P[p.parent]) { if (!P[p.parent].children.includes(p.id)) P[p.parent].children.push(p.id); }
      else { p.parent = null; if (!db.root.includes(p.id)) db.root.push(p.id); }
    }
  }

  const B = (type, html = '', extra = {}) => ({ id: uid(), type, html, ...extra });

  function seed() {
    db = { pages: {}, root: [], settings: { theme: 'auto', expanded: {}, pristine: true } };
    const welcome = mkPage(null, 'Bem-vindo ao Notas', '👋');
    const tasks = mkPage(welcome, 'Minhas tarefas', '✅');
    db.pages[tasks].blocks = [
      B('todo', 'Instalar o app na tela de início', { checked: true }),
      B('todo', 'Criar minha primeira página'),
      B('todo', 'Experimentar o comando <code>/</code>'),
    ];
    db.pages[welcome].blocks = [
      B('callout', 'Tudo fica salvo <b>no seu aparelho</b> e funciona sem internet. Entre numa conta em <b>Conta</b> para guardar na nuvem.', { icon: '💡' }),
      B('h2', 'Primeiros passos'),
      B('bullet', 'Toque no <b>＋</b> da barra de baixo para adicionar títulos, tarefas, listas, fotos e subpáginas.'),
      B('bullet', 'Enquanto escreve, a barra acima do teclado tem atalhos: ＋ bloco, <b>Aa</b> transformar, tarefa, lista, negrito, itálico, destaque e mover.'),
      B('bullet', 'Toque no <b>⋮⋮</b> à esquerda de um bloco para transformar, mover, colorir ou apagar. Arraste para reordenar.'),
      B('bullet', 'Selecione um texto para aplicar <b>negrito</b>, <i>itálico</i>, <mark>destaque</mark> ou link.'),
      B('bullet', 'Deslize da borda esquerda para abrir suas páginas.'),
      B('p', 'No teclado do computador também funcionam o comando <code>/</code> e atalhos como <code>#</code>, <code>-</code>, <code>[]</code> e <code>---</code>.'),
      B('toggle', 'Como instalar no iPhone', {
        open: false,
        body: 'No Safari, toque em Compartilhar → “Adicionar à Tela de Início”. O app abre em tela cheia e funciona sem internet.',
      }),
      B('page', '', { pageId: tasks }),
      B('divider'),
      B('quote', 'Faça backups em Ajustes → Exportar. Seus dados não saem do aparelho.'),
    ];
    db.settings.expanded[welcome] = true;
    db.settings.pristine = true;
    return db;
  }

  const alive = (id) => db.pages[id] && !db.pages[id].trashed;
  const titleOf = (p) => (p && p.title.trim()) || 'Sem título';
  const iconOf = (p) => (p && p.icon) || '📄';

  function ancestors(id) {
    const out = [];
    let p = db.pages[id];
    while (p && p.parent && db.pages[p.parent]) { p = db.pages[p.parent]; out.unshift(p); }
    return out;
  }
  function descendants(id) {
    const out = [];
    const walk = (pid) => (db.pages[pid]?.children || []).forEach((c) => { if (db.pages[c]) { out.push(c); walk(c); } });
    walk(id);
    return out;
  }
  function detach(id) {
    const p = db.pages[id];
    const list = p.parent && db.pages[p.parent] ? db.pages[p.parent].children : db.root;
    const i = list.indexOf(id);
    if (i >= 0) list.splice(i, 1);
  }

  // ============ sanitização ============
  const ALLOWED = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'DEL', 'CODE', 'A', 'BR', 'MARK']);
  function sanitize(html) {
    const t = document.createElement('template');
    t.innerHTML = html || '';
    const clean = (node) => {
      for (const ch of Array.from(node.childNodes)) {
        if (ch.nodeType === 3) continue;
        if (ch.nodeType !== 1) { ch.remove(); continue; }
        clean(ch);
        if (!ALLOWED.has(ch.tagName)) {
          const isBlock = /^(DIV|P|LI|H[1-6])$/.test(ch.tagName);
          const frag = document.createDocumentFragment();
          if (isBlock && ch.previousSibling) frag.appendChild(document.createElement('br'));
          while (ch.firstChild) frag.appendChild(ch.firstChild);
          ch.replaceWith(frag);
          continue;
        }
        for (const a of Array.from(ch.attributes)) {
          if (!(ch.tagName === 'A' && a.name === 'href')) ch.removeAttribute(a.name);
        }
        if (ch.tagName === 'A') {
          const href = ch.getAttribute('href') || '';
          if (!/^(https?:|mailto:|tel:)/i.test(href)) ch.removeAttribute('href');
          ch.setAttribute('target', '_blank');
          ch.setAttribute('rel', 'noopener');
        }
      }
    };
    clean(t.content);
    let out = t.innerHTML;
    if (out === '<br>') out = '';
    return out;
  }
  const plain = (html) => { const d = document.createElement('div'); d.innerHTML = html || ''; return d.textContent; };

  // ============ tipos de bloco ============
  const TEXT_TYPES = new Set(['p', 'h1', 'h2', 'h3', 'todo', 'bullet', 'number', 'toggle', 'quote', 'callout', 'code']);
  const LIST_TYPES = new Set(['todo', 'bullet', 'number', 'toggle']);
  const PLACEHOLDER = {
    p: isTouch() ? 'Escreva algo ou toque em ＋' : 'Digite “/” para comandos',
    h1: 'Título 1', h2: 'Título 2', h3: 'Título 3', todo: 'Tarefa', bullet: 'Lista', number: 'Lista',
    toggle: 'Alternável', quote: 'Citação', callout: 'Escreva algo…', code: '',
  };

  const COMMANDS = [
    { group: 'Blocos básicos', type: 'p', ic: 'Aa', name: 'Texto', desc: 'Parágrafo simples', kw: 'texto paragrafo text' },
    { group: 'Blocos básicos', type: 'page', ic: '📄', name: 'Página', desc: 'Subpágina dentro desta', kw: 'pagina page subpagina' },
    { group: 'Blocos básicos', type: 'todo', ic: '☑︎', name: 'Lista de tarefas', desc: 'Acompanhe tarefas', kw: 'tarefa todo check' },
    { group: 'Blocos básicos', type: 'h1', ic: 'H1', name: 'Título 1', desc: 'Título grande', kw: 'titulo heading h1' },
    { group: 'Blocos básicos', type: 'h2', ic: 'H2', name: 'Título 2', desc: 'Título médio', kw: 'titulo heading h2' },
    { group: 'Blocos básicos', type: 'h3', ic: 'H3', name: 'Título 3', desc: 'Título pequeno', kw: 'titulo heading h3' },
    { group: 'Blocos básicos', type: 'bullet', ic: '•', name: 'Lista com marcadores', desc: 'Lista simples', kw: 'lista bullet marcador' },
    { group: 'Blocos básicos', type: 'number', ic: '1.', name: 'Lista numerada', desc: 'Lista com números', kw: 'lista numerada number' },
    { group: 'Blocos básicos', type: 'toggle', ic: '▸', name: 'Alternável', desc: 'Conteúdo que abre e fecha', kw: 'toggle alternavel recolher' },
    { group: 'Blocos básicos', type: 'quote', ic: '❝', name: 'Citação', desc: 'Destaque uma frase', kw: 'citacao quote' },
    { group: 'Blocos básicos', type: 'callout', ic: '💡', name: 'Destaque', desc: 'Caixa com ícone', kw: 'callout destaque aviso' },
    { group: 'Blocos básicos', type: 'divider', ic: '—', name: 'Divisória', desc: 'Separe seções', kw: 'divisoria linha divider' },
    { group: 'Mídia', type: 'image', ic: '🖼', name: 'Imagem', desc: 'Foto da galeria ou câmera', kw: 'imagem foto image' },
    { group: 'Mídia', type: 'code', ic: '</>', name: 'Código', desc: 'Bloco de código', kw: 'codigo code' },
  ];

  // ============ DOM dos blocos ============
  const editor = $('#editor');
  let lastFocusedBlock = null;

  function blockEl(b) {
    const el = document.createElement('div');
    el.className = 'block';
    el.dataset.id = b.id || uid();
    el.dataset.type = b.type;
    if (b.color) el.dataset.color = b.color;

    const handle = document.createElement('button');
    handle.className = 'handle';
    handle.type = 'button';
    handle.textContent = '⋮⋮';
    handle.setAttribute('aria-label', 'Opções do bloco');
    handle.tabIndex = -1;
    el.appendChild(handle);

    const wrap = document.createElement('div');
    wrap.className = 'bwrap';
    el.appendChild(wrap);
    const main = document.createElement('div');
    main.className = 'bmain';

    const content = () => {
      const c = document.createElement('div');
      c.className = 'content';
      try { c.contentEditable = b.type === 'code' ? 'plaintext-only' : 'true'; } catch { c.contentEditable = 'true'; }
      c.dataset.placeholder = PLACEHOLDER[b.type] ?? '';
      c.spellcheck = b.type !== 'code';
      if (b.type === 'code') c.textContent = b.html || '';
      else c.innerHTML = sanitize(b.html);
      return c;
    };

    switch (b.type) {
      case 'todo': {
        el.dataset.checked = b.checked ? '1' : '0';
        const pre = document.createElement('div');
        pre.className = 'prefix';
        pre.innerHTML = '<button class="check" type="button" aria-label="Concluir" tabindex="-1"></button>';
        wrap.appendChild(pre);
        main.appendChild(content());
        break;
      }
      case 'bullet': {
        const pre = document.createElement('div');
        pre.className = 'prefix bullet-dot';
        wrap.appendChild(pre);
        main.appendChild(content());
        break;
      }
      case 'number': {
        const pre = document.createElement('div');
        pre.className = 'prefix num';
        pre.textContent = '1.';
        wrap.appendChild(pre);
        main.appendChild(content());
        break;
      }
      case 'toggle': {
        el.dataset.open = b.open ? '1' : '0';
        const pre = document.createElement('div');
        pre.className = 'prefix';
        pre.innerHTML = '<button class="tg-arrow" type="button" aria-label="Abrir/fechar" tabindex="-1">▶</button>';
        wrap.appendChild(pre);
        main.appendChild(content());
        const body = document.createElement('div');
        body.className = 'tbody';
        body.contentEditable = 'true';
        body.dataset.placeholder = 'Conteúdo do alternável…';
        body.innerHTML = sanitize(b.body);
        main.appendChild(body);
        break;
      }
      case 'callout': {
        const ic = document.createElement('button');
        ic.className = 'callout-ic';
        ic.type = 'button';
        ic.tabIndex = -1;
        ic.textContent = b.icon || '💡';
        wrap.appendChild(ic);
        main.appendChild(content());
        break;
      }
      case 'code': {
        const lang = document.createElement('div');
        lang.className = 'code-lang';
        lang.textContent = 'código';
        wrap.appendChild(lang);
        main.appendChild(content());
        break;
      }
      case 'divider':
        main.appendChild(document.createElement('hr'));
        break;
      case 'page': {
        el.dataset.page = b.pageId || '';
        const btn = document.createElement('button');
        btn.className = 'pagelink';
        btn.type = 'button';
        fillPageLink(btn, b.pageId);
        main.appendChild(btn);
        break;
      }
      case 'image': {
        const img = document.createElement('img');
        if (b.img) { img.dataset.img = b.img; img.className = 'loading'; } else img.src = b.src || '';
        img.alt = plain(b.caption) || 'imagem';
        img.loading = 'lazy';
        main.appendChild(img);
        const cap = document.createElement('div');
        cap.className = 'caption';
        cap.contentEditable = 'true';
        cap.dataset.placeholder = 'Legenda';
        cap.innerHTML = sanitize(b.caption);
        main.appendChild(cap);
        break;
      }
      default:
        main.appendChild(content());
    }
    wrap.appendChild(main);
    if (b.remind) {
      el.dataset.remind = String(b.remind);
      if (b.reminded) el.dataset.reminded = '1';
      renderRemChip(el);
    }
    return el;
  }

  function fillPageLink(btn, pid) {
    const p = db.pages[pid];
    btn.classList.toggle('missing', !p || p.trashed);
    btn.innerHTML = `<span class="pl-ic">${esc(p ? iconOf(p) : '📄')}</span><span>${esc(p ? titleOf(p) + (p.trashed ? ' (na lixeira)' : '') : 'Página excluída')}</span>`;
  }

  function readBlock(el) {
    const type = el.dataset.type;
    const b = { id: el.dataset.id, type };
    if (el.dataset.color) b.color = el.dataset.color;
    const c = $('.content', el);
    if (c) b.html = type === 'code' ? c.textContent : sanitize(c.innerHTML);
    if (type === 'todo') b.checked = el.dataset.checked === '1';
    if (type === 'toggle') { b.open = el.dataset.open === '1'; b.body = sanitize($('.tbody', el).innerHTML); }
    if (type === 'callout') b.icon = $('.callout-ic', el).textContent;
    if (type === 'page') b.pageId = el.dataset.page;
    if (el.dataset.remind) { b.remind = +el.dataset.remind; if (el.dataset.reminded) b.reminded = true; }
    if (type === 'image') {
      const img = $('img', el);
      if (img.dataset.img) b.img = img.dataset.img; else b.src = img.getAttribute('src');
      b.caption = sanitize($('.caption', el).innerHTML);
    }
    return b;
  }
  const collectBlocks = () => $$('.block', editor).map(readBlock);

  function renumber() {
    let n = 0;
    for (const el of $$('.block', editor)) {
      if (el.dataset.type === 'number') { n++; $('.num', el).textContent = n + '.'; } else n = 0;
    }
  }

  // ============ cursor ============
  const contentOf = (el) => el && $('.content', el);
  const blockOf = (node) => node && (node.nodeType === 1 ? node : node.parentElement)?.closest('.block');

  function placeCaret(target, atEnd = true) {
    if (!target) return;
    target.focus({ preventScroll: true });
    const r = document.createRange();
    r.selectNodeContents(target);
    r.collapse(!atEnd);
    const s = getSelection();
    s.removeAllRanges();
    s.addRange(r);
    ensureVisible(target);
  }
  function ensureVisible(target) {
    requestAnimationFrame(() => {
      const r = target.getBoundingClientRect();
      const vv = window.visualViewport;
      const bottom = (vv ? vv.height + vv.offsetTop : innerHeight) - 70;
      if (r.bottom > bottom) $('#scroller').scrollBy({ top: r.bottom - bottom + 20 });
      else if (r.top < 60) $('#scroller').scrollBy({ top: r.top - 80 });
    });
  }
  function caretRange() {
    const s = getSelection();
    return s.rangeCount ? s.getRangeAt(0) : null;
  }
  function textBeforeCaret(c) {
    const r = caretRange();
    if (!r) return '';
    const pre = document.createRange();
    pre.selectNodeContents(c);
    pre.setEnd(r.startContainer, r.startOffset);
    return pre.toString();
  }
  function atStart(c) {
    const r = caretRange();
    return r && r.collapsed && textBeforeCaret(c) === '' && !htmlBeforeCaretHasBr(c, r);
  }
  function htmlBeforeCaretHasBr(c, r) {
    const pre = document.createRange();
    pre.selectNodeContents(c);
    pre.setEnd(r.startContainer, r.startOffset);
    const d = document.createElement('div');
    d.appendChild(pre.cloneContents());
    return !!d.querySelector('br,img');
  }
  function atEnd(c) {
    const r = caretRange();
    if (!r || !r.collapsed) return false;
    const post = document.createRange();
    post.selectNodeContents(c);
    post.setStart(r.endContainer, r.endOffset);
    return post.toString() === '';
  }
  function extractAfterCaret(c) {
    const r = caretRange();
    r.deleteContents();
    const post = document.createRange();
    post.selectNodeContents(c);
    post.setStart(r.endContainer, r.endOffset);
    const d = document.createElement('div');
    d.appendChild(post.extractContents());
    return sanitize(d.innerHTML);
  }

  // ============ operações em blocos ============
  function insertAfter(ref, b, focus = true) {
    const el = blockEl(b);
    if (ref) ref.after(el); else editor.prepend(el);
    renumber();
    if (focus) {
      const c = contentOf(el) || $('.caption', el);
      if (c) placeCaret(c, false);
    }
    scheduleSave();
    return el;
  }

  function changeType(el, type, opts = {}) {
    const old = readBlock(el);
    const nb = { id: old.id, type, html: TEXT_TYPES.has(old.type) ? old.html : '', color: old.color, remind: old.remind, reminded: old.reminded };
    if (old.type === 'code' && type !== 'code') nb.html = esc(old.html).replace(/\n/g, '<br>');
    if (type === 'code' && old.type !== 'code') nb.html = plain(old.html);
    if (type === 'toggle') { nb.open = true; nb.body = ''; }
    if (type === 'callout') nb.icon = '💡';
    const nel = blockEl(nb);
    el.replaceWith(nel);
    renumber();
    const c = contentOf(nel);
    if (c && opts.focus !== false) placeCaret(c, true);
    scheduleSave();
    return nel;
  }

  function removeBlock(el, focusPrev = true) {
    const prev = prevText(el), next = el.nextElementSibling;
    el.remove();
    renumber();
    if (focusPrev) {
      const t = prev || (next && contentOf(next));
      if (t) placeCaret(contentOf(t) || t, true);
    }
    if (!editor.children.length) insertAfter(null, B('p'), focusPrev);
    scheduleSave();
  }

  function prevText(el) {
    let p = el.previousElementSibling;
    while (p && !contentOf(p)) p = p.previousElementSibling;
    return p;
  }
  function nextText(el) {
    let n = el.nextElementSibling;
    while (n && !contentOf(n)) n = n.nextElementSibling;
    return n;
  }

  function moveBlock(el, dir) {
    if (!el) return;
    if (dir < 0 && el.previousElementSibling) el.previousElementSibling.before(el);
    else if (dir > 0 && el.nextElementSibling) el.nextElementSibling.after(el);
    else return;
    renumber();
    scheduleSave();
    ensureVisible(el);
  }

  function duplicateBlock(el) {
    const b = readBlock(el);
    b.id = uid();
    if (b.type === 'page') {
      const np = duplicatePage(b.pageId, db.pages[b.pageId]?.parent);
      if (np) b.pageId = np;
    }
    insertAfter(el, b, false);
  }

  // ============ eventos do editor ============
  editor.addEventListener('keydown', onKeyDown);
  editor.addEventListener('input', onInput);
  editor.addEventListener('paste', onPaste);
  editor.addEventListener('focusin', (e) => {
    $$('.block.focus', editor).forEach((b) => b.classList.remove('focus'));
    const fb = blockOf(e.target);
    fb?.classList.add('focus');
    if (fb) lastFocusedBlock = fb;
    updateKbar();
  });
  editor.addEventListener('focusout', () => setTimeout(() => {
    if (!editor.contains(document.activeElement)) $$('.block.focus', editor).forEach((b) => b.classList.remove('focus'));
    updateKbar();
  }, 60));

  editor.addEventListener('click', (e) => {
    const el = blockOf(e.target);
    if (!el) return;
    if (e.target.closest('.check, .tg-arrow, .callout-ic')) db.settings.pristine = false;
    if (e.target.closest('.rem-chip')) { reminderSheet(el); return; }
    if (e.target.closest('.check')) {
      el.dataset.checked = el.dataset.checked === '1' ? '0' : '1';
      renderRemChip(el);
      scheduleSave();
      setTimeout(updateRemCount, 500);
    } else if (e.target.closest('.tg-arrow')) {
      el.dataset.open = el.dataset.open === '1' ? '0' : '1';
      if (el.dataset.open === '1') placeCaret($('.tbody', el), true);
      scheduleSave();
    } else if (e.target.closest('.pagelink')) {
      const pid = el.dataset.page;
      if (db.pages[pid] && !db.pages[pid].trashed) openPage(pid);
      else if (db.pages[pid]?.trashed) toast('Esta página está na lixeira.');
    } else if (e.target.closest('.callout-ic')) {
      emojiPicker((em) => { $('.callout-ic', el).textContent = em; scheduleSave(); });
    } else if (e.target.closest('.handle')) {
      if (Date.now() - lastDragEnd > 300) blockMenu(el);
    }
  });

  $('#editorTail').addEventListener('click', () => {
    const last = editor.lastElementChild;
    if (last && last.dataset.type === 'p' && !plain(readBlock(last).html)) placeCaret(contentOf(last), true);
    else insertAfter(last, B('p'));
  });

  function onKeyDown(e) {
    if (slash.open && handleSlashKey(e)) return;
    const c = e.target;
    const el = blockOf(c);
    if (!el) return;
    const type = el.dataset.type;
    const isContent = c.classList.contains('content');

    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      if (c.classList.contains('tbody')) return; // quebra de linha normal dentro do alternável
      if (type === 'code') {
        if (e.metaKey || e.ctrlKey) { e.preventDefault(); insertAfter(el, B('p')); }
        return;
      }
      e.preventDefault();
      if (c.classList.contains('caption')) { insertAfter(el, B('p')); return; }
      const empty = !plain(c.innerHTML) && !c.querySelector('br,img');
      if (empty && type !== 'p') {
        changeType(el, 'p');
        return;
      }
      const rest = extractAfterCaret(c);
      const nt = LIST_TYPES.has(type) ? type : 'p';
      const nb = B(nt, rest);
      if (nt === 'toggle') { nb.open = false; nb.body = ''; }
      insertAfter(el, nb);
      const nc = contentOf(el.nextElementSibling);
      if (nc) placeCaret(nc, false);
      scheduleSave();
      return;
    }

    if (e.key === 'Backspace' && isContent && atStart(c) && caretRange()?.collapsed) {
      if (type !== 'p') {
        e.preventDefault();
        changeType(el, 'p');
        placeCaret(contentOf(editor.querySelector(`[data-id="${el.dataset.id}"]`)), false);
        return;
      }
      const prev = el.previousElementSibling;
      if (!prev) return;
      e.preventDefault();
      const pc = contentOf(prev);
      if (!pc || prev.dataset.type === 'code') {
        if (!plain(c.innerHTML)) removeBlock(el);
        else if (!pc) { prev.classList.add('sel'); setTimeout(() => prev.classList.remove('sel'), 600); }
        return;
      }
      const html = sanitize(c.innerHTML);
      el.remove();
      pc.focus();
      const marker = document.createTextNode('');
      pc.appendChild(marker);
      const t = document.createElement('template');
      t.innerHTML = html;
      pc.appendChild(t.content);
      const r = document.createRange();
      r.setStart(marker, 0);
      r.collapse(true);
      const s = getSelection();
      s.removeAllRanges();
      s.addRange(r);
      renumber();
      scheduleSave();
      return;
    }

    if (e.key === 'ArrowUp' && isContent && atStart(c)) {
      const p = prevText(el);
      if (p) { e.preventDefault(); placeCaret(contentOf(p), true); }
    } else if (e.key === 'ArrowDown' && isContent && atEnd(c)) {
      const n = nextText(el);
      if (n) { e.preventDefault(); placeCaret(contentOf(n), false); }
    } else if (e.key === 'Tab' && type === 'code') {
      e.preventDefault();
      document.execCommand('insertText', false, '  ');
    } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && 'biu'.includes(e.key.toLowerCase()) && e.key.length === 1) {
      e.preventDefault();
      document.execCommand({ b: 'bold', i: 'italic', u: 'underline' }[e.key.toLowerCase()]);
    } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      moveBlock(el, e.key === 'ArrowUp' ? -1 : 1);
      placeCaret(c, true);
    }
  }

  const MD = [
    [/^#\s$/, 'h1'], [/^##\s$/, 'h2'], [/^###\s$/, 'h3'],
    [/^[-*+]\s$/, 'bullet'], [/^1[.)]\s$/, 'number'],
    [/^\[\s?\]\s$/, 'todo'], [/^\[x\]\s$/i, 'todo', true],
    [/^>\s$/, 'toggle'], [/^["“]\s$/, 'quote'], [/^\|\s$/, 'quote'],
  ];

  function onInput(e) {
    db.settings.pristine = false;
    const c = e.target;
    const el = blockOf(c);
    if (!el) return;
    if (c.innerHTML === '<br>') c.innerHTML = '';
    if (c.classList.contains('content')) {
      const type = el.dataset.type;
      const txt = c.textContent.replace(/ /g, ' ');
      if (type === 'p' || (type !== 'code' && /^#{1,3}\s$/.test(txt))) {
        for (const [re, t, checked] of MD) {
          if (re.test(txt)) {
            c.innerHTML = '';
            const nel = changeType(el, t);
            if (checked) nel.dataset.checked = '1';
            return;
          }
        }
        if (type === 'p' && /^(---|—-|___|\*\*\*)$/.test(txt)) {
          const nel = changeType(el, 'divider', { focus: false });
          insertAfter(nel, B('p'));
          return;
        }
        if (type === 'p' && /^```$/.test(txt)) {
          c.innerHTML = '';
          changeType(el, 'code');
          return;
        }
      }
      if (type !== 'code') {
        if (e.inputType === 'insertText' && e.data === '/') openSlash(el);
        else if (slash.open) updateSlash();
      }
    }
    scheduleSave();
  }

  function onPaste(e) {
    const c = e.target.closest('[contenteditable]');
    if (!c) return;
    const el = blockOf(c);
    const files = Array.from(e.clipboardData?.files || []).filter((f) => f.type.startsWith('image/'));
    if (files.length && el) {
      e.preventDefault();
      files.forEach((f) => addImageFile(f, el));
      return;
    }
    const text = e.clipboardData?.getData('text/plain');
    if (text == null) return;
    e.preventDefault();
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    if (!c.classList.contains('content') || el.dataset.type === 'code' || lines.length === 1) {
      document.execCommand('insertText', false, text);
      return;
    }
    document.execCommand('insertText', false, lines.shift());
    let ref = el;
    for (const line of lines) ref = insertAfter(ref, mdLineToBlock(line), false);
    const lc = contentOf(ref);
    if (lc) placeCaret(lc, true);
    scheduleSave();
  }

  function mdLineToBlock(line) {
    let m;
    if ((m = line.match(/^###\s+(.*)/))) return B('h3', esc(m[1]));
    if ((m = line.match(/^##\s+(.*)/))) return B('h2', esc(m[1]));
    if ((m = line.match(/^#\s+(.*)/))) return B('h1', esc(m[1]));
    if ((m = line.match(/^\s*[-*+]\s+\[( |x)\]\s+(.*)/i))) return B('todo', esc(m[2]), { checked: m[1].toLowerCase() === 'x' });
    if ((m = line.match(/^\s*[-*+•]\s+(.*)/))) return B('bullet', esc(m[1]));
    if ((m = line.match(/^\s*\d+[.)]\s+(.*)/))) return B('number', esc(m[1]));
    if ((m = line.match(/^>\s?(.*)/))) return B('quote', esc(m[1]));
    if (/^(---|\*\*\*|___)\s*$/.test(line)) return B('divider');
    return B('p', esc(line));
  }

  // ============ menu "/" ============
  const slash = { open: false, el: null, items: [], hi: 0, mode: 'slash' };
  const slashBox = $('#slash');

  function openSlash(el, mode = 'slash') {
    slash.open = true;
    slash.el = el;
    slash.mode = mode;
    slash.hi = 0;
    updateSlash();
  }
  function closeSlash() {
    slash.open = false;
    slashBox.hidden = true;
  }
  function slashQuery() {
    if (slash.mode !== 'slash') return '';
    const c = contentOf(slash.el);
    if (!c || !c.contains(caretRange()?.startContainer)) return null;
    const before = textBeforeCaret(c);
    const i = before.lastIndexOf('/');
    if (i < 0) return null;
    const q = before.slice(i + 1);
    if (q.length > 24 || /\s{2}/.test(q) || q.includes('\n')) return null;
    return q;
  }
  const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  function updateSlash() {
    const q = slashQuery();
    if (q === null) return closeSlash();
    const nq = norm(q.trim());
    slash.items = COMMANDS.filter((c) => !nq || norm(c.name + ' ' + c.kw).includes(nq));
    if (slash.hi >= slash.items.length) slash.hi = 0;
    if (!slash.items.length && q.length > 3) return closeSlash();
    let html = '', grp = '';
    slash.items.forEach((c, i) => {
      if (c.group !== grp) { grp = c.group; html += `<div class="pop-label">${esc(grp)}</div>`; }
      html += `<button class="pop-item ${i === slash.hi ? 'hi' : ''}" data-i="${i}" type="button">
        <span class="pop-ic">${esc(c.ic)}</span><span class="pop-txt"><b>${esc(c.name)}</b><small>${esc(c.desc)}</small></span></button>`;
    });
    slashBox.innerHTML = html || '<div class="pop-empty">Nenhum resultado</div>';
    slashBox.hidden = false;
    positionSlash();
    slashBox.querySelector('.hi')?.scrollIntoView({ block: 'nearest' });
  }

  function positionSlash() {
    const anchor = (caretRange()?.getBoundingClientRect?.() || {});
    const fallback = contentOf(slash.el)?.getBoundingClientRect() || slash.el.getBoundingClientRect();
    const rect = anchor.height ? anchor : fallback;
    const vv = window.visualViewport;
    const vh = vv ? vv.height + vv.offsetTop : innerHeight;
    const kb = $('#kbar').hidden ? 0 : 48;
    const w = Math.min(300, innerWidth - 20);
    const h = Math.min(340, slashBox.scrollHeight);
    let top = rect.bottom + 6;
    if (top + h > vh - kb - 8) top = Math.max(8 + (vv?.offsetTop || 0), rect.top - h - 6);
    slashBox.style.top = top + 'px';
    slashBox.style.left = Math.max(10, Math.min(rect.left, innerWidth - w - 10)) + 'px';
  }

  function handleSlashKey(e) {
    if (e.key === 'ArrowDown') { slash.hi = (slash.hi + 1) % Math.max(1, slash.items.length); updateSlash(); e.preventDefault(); return true; }
    if (e.key === 'ArrowUp') { slash.hi = (slash.hi - 1 + slash.items.length) % Math.max(1, slash.items.length); updateSlash(); e.preventDefault(); return true; }
    if (e.key === 'Enter' && slash.items.length) { e.preventDefault(); runCommand(slash.items[slash.hi]); return true; }
    if (e.key === 'Escape') { closeSlash(); e.preventDefault(); return true; }
    return false;
  }

  noBlur(slashBox, (e) => {
    const b = e.target.closest('.pop-item');
    if (b) runCommand(slash.items[+b.dataset.i]);
  });

  function removeSlashText() {
    if (slash.mode !== 'slash') return;
    const q = slashQuery();
    if (q === null) return;
    const r = caretRange();
    const n = q.length + 1;
    if (r.startContainer.nodeType === 3 && r.startOffset >= n) {
      const rr = document.createRange();
      rr.setStart(r.startContainer, r.startOffset - n);
      rr.setEnd(r.startContainer, r.startOffset);
      rr.deleteContents();
    } else {
      const s = getSelection();
      for (let i = 0; i < n; i++) s.modify?.('extend', 'backward', 'character');
      s.getRangeAt(0).deleteContents();
    }
  }

  function runCommand(cmd) {
    if (!cmd) return;
    const el = slash.el;
    removeSlashText();
    closeSlash();
    addBlock(cmd.type, el);
  }

  // insere um bloco do tipo escolhido depois de "el" (ou transforma "el", se estiver vazio)
  function addBlock(type, el, opts = {}) {
    if (!currentId) return;
    if (!el || !el.isConnected) el = editor.lastElementChild;
    const c = contentOf(el);
    const empty = !!c && el.dataset.type !== 'code' && !plain(c.innerHTML) && !c.querySelector('img');
    if (type === 'page') {
      const pid = mkPage(currentId);
      const b = B('page', '', { pageId: pid });
      if (empty) el.replaceWith(blockEl(b)); else insertAfter(el, b, false);
      flush();
      renderSidebar();
      openPage(pid, { focusTitle: true });
      return;
    }
    if (type === 'image') { pickImage(el, empty, opts.camera); return; }
    if (type === 'divider') {
      const target = empty ? changeType(el, 'divider', { focus: false }) : insertAfter(el, B('divider'), false);
      insertAfter(target, B('p'));
      return;
    }
    if (empty) changeType(el, type);
    else {
      const nb = B(type);
      if (type === 'toggle') { nb.open = true; nb.body = ''; }
      if (type === 'callout') nb.icon = '💡';
      insertAfter(el, nb);
    }
  }

  // ============ seletor de blocos com botões ============
  const PICKER = [
    ['Texto', [['p', 'Aa', 'Texto'], ['h1', 'H1', 'Título'], ['h2', 'H2', 'Subtítulo'], ['h3', 'H3', 'Tópico']]],
    ['Listas', [['todo', '☑︎', 'Tarefa'], ['bullet', '•', 'Marcadores'], ['number', '1.', 'Numerada'], ['toggle', '▸', 'Alternável']]],
    ['Destaques', [['callout', '💡', 'Destaque'], ['quote', '❝', 'Citação'], ['code', '</>', 'Código'], ['divider', '—', 'Divisória']]],
    ['Mídia e páginas', [['image', '🖼', 'Foto'], ['camera', '📷', 'Câmera'], ['page', '📄', 'Subpágina']]],
  ];

  function blockPicker(ref, mode = 'add') {
    if (!currentId) return;
    const el = ref && ref.isConnected ? ref : (activeBlock() || editor.lastElementChild);
    const canTurn = el && TEXT_TYPES.has(el.dataset.type);
    const groups = mode === 'turn'
      ? [['Transformar em', PICKER.slice(0, 3).flatMap(([, g]) => g).filter(([t]) => TEXT_TYPES.has(t))]]
      : PICKER;
    const html = `<div class="sheet-title">${mode === 'turn' ? 'Transformar bloco' : 'Adicionar bloco'}</div>` + groups.map(([g, items]) => `
      <div class="pick-label">${esc(g)}</div>
      <div class="pick-grid">${items.map(([t, ic, name]) => `<button type="button" class="tile ${mode === 'turn' && el?.dataset.type === t ? 'on' : ''}" data-t="${t}"><span class="tile-ic">${esc(ic)}</span><span>${esc(name)}</span></button>`).join('')}</div>`).join('')
      + (mode === 'add' && canTurn ? '<button type="button" class="sheet-item" data-turn="1"><span class="si-ic">↻</span>Transformar o bloco atual…</button>' : '');
    const panel = openSheet(null, [{ html }]);
    panel.onclick = (e) => {
      if (e.target.closest('[data-turn]')) { closeSheet(); blockPicker(el, 'turn'); return; }
      const t = e.target.closest('.tile')?.dataset.t;
      if (!t) return;
      closeSheet();
      if (mode === 'turn') changeType(el, t);
      else if (t === 'camera') addBlock('image', el, { camera: true });
      else addBlock(t, el);
    };
  }

  // ============ comece com / modelos ============
  const quick = $('#quick');
  function updateQuickStart() {
    const blocks = editor.children;
    const show = !!currentId && blocks.length === 1 && blocks[0].dataset.type === 'p' && !plain(contentOf(blocks[0])?.innerHTML || '');
    if (quick.hidden === show) quick.hidden = !show;
  }
  const today = () => new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());
  const TEMPLATES = {
    diario: () => ({ title: 'Diário · ' + new Date().toLocaleDateString('pt-BR'), icon: '📔', blocks: [
      B('callout', today(), { icon: '☀️' }), B('h3', 'Como estou me sentindo'), B('p'),
      B('h3', 'Três coisas pelas quais sou grato'), B('number'), B('number'), B('number'),
      B('h3', 'Prioridades de hoje'), B('todo'), B('todo'), B('h3', 'Notas'), B('p')] }),
    semana: () => ({ title: 'Semana', icon: '🗓', blocks: ['Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Fim de semana']
      .flatMap((d) => [B('h3', d), B('todo')]) }),
    reuniao: () => ({ title: 'Reunião', icon: '👥', blocks: [
      B('callout', `<b>Data:</b> ${new Date().toLocaleDateString('pt-BR')} · <b>Participantes:</b> `, { icon: '📅' }),
      B('h2', 'Pauta'), B('bullet'), B('h2', 'Anotações'), B('p'), B('h2', 'Próximos passos'), B('todo')] }),
    compras: () => ({ title: 'Lista de compras', icon: '🛒', blocks: [
      B('h3', 'Mercado'), B('todo'), B('h3', 'Feira'), B('todo'), B('h3', 'Farmácia'), B('todo')] }),
  };
  quick.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    const p = db.pages[currentId];
    if (!b || !p) return;
    const first = editor.firstElementChild;
    if (b.dataset.q) { addBlock(b.dataset.q, first); updateQuickStart(); return; }
    const tpl = TEMPLATES[b.dataset.tpl]?.();
    if (!tpl) return;
    if (!p.title) p.title = tpl.title;
    if (!p.icon) p.icon = tpl.icon;
    p.blocks = tpl.blocks;
    persist();
    renderHead(); renderEditor(); renderSidebar(); renderCrumbs();
    const fc = $$('.content', editor).find((c) => !plain(c.innerHTML));
    if (fc) placeCaret(fc, true);
  });

  // ============ imagens ============
  const imgCache = new Map();
  async function imageURL(id) {
    if (!id) return '';
    if (imgCache.has(id)) return imgCache.get(id);
    let blob = null;
    try { blob = useLS ? null : await idb.get('images', id); } catch {}
    if (!blob) blob = await downloadImage(id);
    if (!blob) return '';
    const url = URL.createObjectURL(blob);
    imgCache.set(id, url);
    return url;
  }
  function hydrateImages(root = editor) {
    $$('img[data-img]', root).forEach(async (img) => {
      if (img.dataset.loaded === img.dataset.img) return;
      const u = await imageURL(img.dataset.img);
      if (u) { img.src = u; img.dataset.loaded = img.dataset.img; img.classList.remove('loading'); }
      else img.classList.add('missing');
    });
  }
  // guarda a foto e devolve os campos do bloco ({img} ou, sem IndexedDB, {src})
  async function storeImage(file, max = 1400, q = 0.82) {
    const cv = await drawScaled(file, max);
    if (useLS) return { src: cv.toDataURL('image/jpeg', q) };
    const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', q));
    const id = uid();
    await idb.put('images', id, blob);
    imgCache.set(id, URL.createObjectURL(blob));
    syncSoon();
    return { img: id };
  }
  function drawScaled(file, max) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, max / Math.max(img.width, img.height));
        const cv = document.createElement('canvas');
        cv.width = Math.round(img.width * k);
        cv.height = Math.round(img.height * k);
        cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
        URL.revokeObjectURL(url);
        res(cv);
      };
      img.onerror = rej;
      img.src = url;
    });
  }

  let imgTarget = null, imgReplace = false;
  function pickImage(el, replace, camera = false) {
    imgTarget = el; imgReplace = replace;
    const inp = $('#fileImg');
    inp.value = '';
    if (camera) inp.setAttribute('capture', 'environment'); else inp.removeAttribute('capture');
    inp.click();
  }
  $('#fileImg').addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    if (f) addImageFile(f, imgTarget, imgReplace);
  });
  async function addImageFile(file, ref, replace = false) {
    try {
      const fields = await storeImage(file);
      const b = B('image', '', { ...fields, caption: '' });
      if (replace && ref && ref.isConnected) {
        const nel = blockEl(b);
        ref.replaceWith(nel);
        if (!nel.nextElementSibling) insertAfter(nel, B('p'), false);
      } else {
        const anchor = ref && ref.isConnected ? ref : editor.lastElementChild;
        const nel = insertAfter(anchor, b, false);
        if (!nel.nextElementSibling) insertAfter(nel, B('p'), false);
      }
      hydrateImages();
      scheduleSave();
    } catch (err) {
      console.error(err);
      toast('Não foi possível carregar a imagem.');
    }
  }

  // ============ alça: toque = menu, arrastar = mover ============
  let drag = null, lastDragEnd = 0;
  editor.addEventListener('pointerdown', (e) => {
    const h = e.target.closest('.handle');
    if (!h) return;
    e.preventDefault();
    const el = blockOf(h);
    drag = { el, x: e.clientX, y: e.clientY, moving: false, id: e.pointerId };
    h.setPointerCapture?.(e.pointerId);
  });
  editor.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.moving && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 6) {
      drag.moving = true;
      drag.el.classList.add('dragging');
      drag.line = document.createElement('div');
      drag.line.className = 'drop-line';
      editor.appendChild(drag.line);
    }
    if (drag.moving) {
      e.preventDefault();
      const blocks = $$('.block', editor).filter((b) => b !== drag.el);
      let target = null, before = true;
      for (const b of blocks) {
        const r = b.getBoundingClientRect();
        if (e.clientY < r.top + r.height / 2) { target = b; before = true; break; }
        target = b; before = false;
      }
      drag.target = target; drag.before = before;
      if (target) {
        const er = editor.getBoundingClientRect(), r = target.getBoundingClientRect();
        drag.line.style.top = ((before ? r.top : r.bottom) - er.top - 2) + 'px';
      }
      autoScroll(e.clientY);
    }
  });
  const endDrag = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (d.moving) {
      d.el.classList.remove('dragging');
      d.line?.remove();
      if (d.target) { d.before ? d.target.before(d.el) : d.target.after(d.el); renumber(); scheduleSave(); }
      lastDragEnd = Date.now();
    }
  };
  editor.addEventListener('pointerup', endDrag);
  editor.addEventListener('pointercancel', endDrag);
  function autoScroll(y) {
    const sc = $('#scroller'), r = sc.getBoundingClientRect();
    if (y < r.top + 60) sc.scrollBy(0, -12);
    else if (y > r.bottom - 60) sc.scrollBy(0, 12);
  }

  // ============ folha de ações ============
  const sheet = $('#sheet');
  function openSheet(title, items) {
    const panel = $('.sheet-panel', sheet);
    let html = title ? `<div class="sheet-title">${esc(title)}</div>` : '';
    items.forEach((it, i) => {
      if (it === '-') html += '<div class="sheet-sep"></div>';
      else if (it.html) html += it.html;
      else html += `<button class="sheet-item ${it.danger ? 'danger' : ''}" data-i="${i}" type="button"><span class="si-ic">${esc(it.ic || '')}</span>${esc(it.label)}</button>`;
    });
    panel.innerHTML = html;
    panel.onclick = (e) => {
      const b = e.target.closest('.sheet-item');
      if (b) { closeSheet(); items[+b.dataset.i].run(); }
    };
    sheet.hidden = false;
    document.activeElement?.blur?.();
    return panel;
  }
  function closeSheet() { sheet.hidden = true; }
  sheet.addEventListener('click', (e) => { if (e.target === sheet) closeSheet(); });

  const COLORS = ['', 'gray', 'brown', 'orange', 'yellow', 'green', 'blue', 'purple', 'pink', 'red'];

  function blockMenu(el) {
    $$('.block.sel').forEach((b) => b.classList.remove('sel'));
    el.classList.add('sel');
    const isText = TEXT_TYPES.has(el.dataset.type);
    const items = [];
    if (isText) items.push({ ic: '↻', label: 'Transformar em…', run: () => turnIntoMenu(el) });
    items.push(
      { ic: '⧉', label: 'Duplicar', run: () => duplicateBlock(el) },
      { ic: '↑', label: 'Mover para cima', run: () => moveBlock(el, -1) },
      { ic: '↓', label: 'Mover para baixo', run: () => moveBlock(el, 1) },
      { ic: '＋', label: 'Inserir bloco abaixo', run: () => blockPicker(el) },
    );
    items.push({ ic: '⏰', label: el.dataset.remind ? 'Lembrete: ' + fmtWhen(+el.dataset.remind) : 'Lembrete…', run: () => reminderSheet(el) });
    if (el.dataset.type === 'page') items.push({ ic: '↗', label: 'Abrir página', run: () => alive(el.dataset.page) && openPage(el.dataset.page) });
    if (el.dataset.type === 'image') items.push({ ic: '🖼', label: 'Trocar imagem', run: () => pickImage(el, true) });
    items.push('-');
    if (isText && el.dataset.type !== 'code') {
      items.push({
        html: `<div class="sheet-title">Cor do texto</div><div class="color-row">${COLORS.map((c) =>
          `<button class="color-dot ${(el.dataset.color || '') === c ? 'on' : ''}" data-color="${c}" type="button" aria-label="${c || 'padrão'}" style="background:${c ? `var(--c-${c})` : 'var(--fg)'}"></button>`).join('')}</div>`,
      }, '-');
    }
    items.push({
      ic: '🗑', label: el.dataset.type === 'page' ? 'Apagar bloco (página vai para lixeira)' : 'Apagar', danger: true,
      run: () => {
        const pid = el.dataset.type === 'page' ? el.dataset.page : null;
        removeBlock(el, false);
        if (pid && db.pages[pid] && !db.pages[pid].trashed) trashPage(pid);
      },
    });
    const panel = openSheet(null, items);
    panel.addEventListener('click', (e) => {
      const d = e.target.closest('.color-dot');
      if (!d) return;
      if (d.dataset.color) el.dataset.color = d.dataset.color; else delete el.dataset.color;
      scheduleSave();
      closeSheet();
    });
    const clear = new MutationObserver(() => { if (sheet.hidden) { el.classList.remove('sel'); clear.disconnect(); } });
    clear.observe(sheet, { attributes: true, attributeFilter: ['hidden'] });
  }

  function turnIntoMenu(el) { blockPicker(el, 'turn'); }

  // ============ barra do teclado (iPhone) ============
  const kbar = $('#kbar');
  function activeBlock() { return blockOf(document.activeElement); }
  function updateKbar() {
    const a = document.activeElement;
    const show = isTouch() && a && editor.contains(a) && a.isContentEditable;
    kbar.hidden = !show;
    document.body.classList.toggle('kb', !!show);
    if (show) positionKbar();
  }
  function positionKbar() {
    const vv = window.visualViewport;
    if (!vv) return;
    const off = Math.max(0, innerHeight - (vv.height + vv.offsetTop));
    kbar.style.transform = `translateY(${-off}px)`;
  }
  window.visualViewport?.addEventListener('resize', () => { positionKbar(); if (slash.open) positionSlash(); positionFmt(); });
  window.visualViewport?.addEventListener('scroll', positionKbar);

  noBlur(kbar, (e) => {
    const k = e.target.closest('button')?.dataset.k;
    const el = activeBlock();
    if (!k) return;
    if (k === 'done') { document.activeElement?.blur(); kbar.hidden = true; return; }
    if (!el) return;
    switch (k) {
      case 'add': blockPicker(el); break;
      case 'turn': if (TEXT_TYPES.has(el.dataset.type)) blockPicker(el, 'turn'); break;
      case 'todo': case 'bullet': case 'h2':
        if (TEXT_TYPES.has(el.dataset.type)) changeType(el, el.dataset.type === k ? 'p' : k);
        break;
      case 'bold': case 'italic': document.execCommand(k); scheduleSave(); break;
      case 'mark': wrapSelection('mark'); scheduleSave(); break;
      case 'remind': reminderSheet(el); break;
      case 'up': moveBlock(el, -1); break;
      case 'down': moveBlock(el, 1); break;
    }
  });

  // ============ barra de formatação ============
  const fmt = $('#fmt');
  document.addEventListener('selectionchange', () => {
    clearTimeout(fmt._t);
    fmt._t = setTimeout(() => { positionFmt(); if (slash.open && slash.mode === 'slash') updateSlash(); }, 80);
  });
  function positionFmt() {
    const s = getSelection();
    const r = s.rangeCount ? s.getRangeAt(0) : null;
    const host = r && (r.commonAncestorContainer.nodeType === 1 ? r.commonAncestorContainer : r.commonAncestorContainer.parentElement);
    const editable = host?.closest?.('.content, .tbody, .caption');
    if (!r || r.collapsed || !editable || !editor.contains(editable) || blockOf(editable)?.dataset.type === 'code') { fmt.hidden = true; return; }
    const rect = r.getBoundingClientRect();
    fmt.hidden = false;
    const w = fmt.offsetWidth;
    // no iPhone o menu nativo fica acima da seleção, então a barra vai embaixo
    let top = isTouch() ? rect.bottom + 12 : rect.top - fmt.offsetHeight - 8;
    if (top < 8) top = rect.bottom + 10;
    fmt.style.top = top + 'px';
    fmt.style.left = Math.max(8, Math.min(rect.left + rect.width / 2 - w / 2, innerWidth - w - 8)) + 'px';
  }
  noBlur(fmt, (e) => {
    const f = e.target.closest('button')?.dataset.f;
    if (!f) return;
    if (f === 'code' || f === 'mark') wrapSelection(f);
    else if (f === 'link') {
      const sel = getSelection();
      const saved = sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
      const url = prompt('Endereço do link (https://…)', 'https://');
      if (saved) { sel.removeAllRanges(); sel.addRange(saved); }
      if (url && url !== 'https://') document.execCommand('createLink', false, /^(https?:|mailto:|tel:)/i.test(url) ? url : 'https://' + url);
    } else document.execCommand(f);
    scheduleSave();
    positionFmt();
  });
  function wrapSelection(tag) {
    const s = getSelection();
    if (!s.rangeCount) return;
    const r = s.getRangeAt(0);
    const host = r.commonAncestorContainer.nodeType === 1 ? r.commonAncestorContainer : r.commonAncestorContainer.parentElement;
    const existing = host.closest(tag);
    if (existing) {
      const frag = document.createDocumentFragment();
      while (existing.firstChild) frag.appendChild(existing.firstChild);
      existing.replaceWith(frag);
      return;
    }
    const w = document.createElement(tag);
    w.appendChild(r.extractContents());
    w.querySelectorAll(tag).forEach((n) => n.replaceWith(...n.childNodes));
    r.insertNode(w);
    s.removeAllRanges();
    const nr = document.createRange();
    nr.selectNodeContents(w);
    s.addRange(nr);
  }

  // botões que não tiram o foco do texto (essencial no iPhone)
  // toque: age no touchend (se não houve rolagem) e cancela o clique sintético
  function noBlur(node, fn) {
    let start = null, touched = 0;
    node.addEventListener('touchstart', (e) => {
      const t = e.touches[0];
      start = { x: t.clientX, y: t.clientY };
    }, { passive: true });
    node.addEventListener('touchend', (e) => {
      const t = e.changedTouches[0];
      if (!start || !e.target.closest('button')) return;
      if (Math.hypot(t.clientX - start.x, t.clientY - start.y) > 10) return;
      e.preventDefault();
      touched = Date.now();
      fn(e);
    }, { passive: false });
    node.addEventListener('mousedown', (e) => {
      if (!e.target.closest('button')) return;
      e.preventDefault();
      if (Date.now() - touched < 800) return;
      fn(e);
    });
  }

  // ============ título e cabeçalho ============
  const titleEl = $('#pageTitle');
  titleEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || (e.key === 'ArrowDown')) {
      e.preventDefault();
      const first = editor.firstElementChild;
      if (e.key === 'Enter') {
        if (first && first.dataset.type === 'p' && !plain(readBlock(first).html)) placeCaret(contentOf(first), false);
        else insertAfter(null, B('p'));
      } else if (first && contentOf(first)) placeCaret(contentOf(first), false);
    }
  });
  titleEl.addEventListener('input', () => {
    db.settings.pristine = false;
    if (titleEl.innerHTML === '<br>') titleEl.innerHTML = '';
    const p = db.pages[currentId];
    if (!p) return;
    p.title = titleEl.textContent.replace(/\n/g, ' ');
    document.title = titleOf(p) + ' · Notas';
    // atualiza só os textos (sem redesenhar o menu inteiro a cada letra)
    $$(`.tree-row[data-id="${p.id}"] .t-title`).forEach((t) => { t.textContent = titleOf(p); });
    const crumb = $(`#crumbs button[data-id="${p.id}"]`);
    if (crumb) crumb.textContent = `${iconOf(p)} ${titleOf(p)}`;
    scheduleSave();
  });
  titleEl.addEventListener('paste', (e) => {
    e.preventDefault();
    document.execCommand('insertText', false, (e.clipboardData.getData('text/plain') || '').replace(/\s*\n\s*/g, ' '));
  });

  $('#pageIcon').addEventListener('click', () => emojiPicker((em) => setIcon(em), true));
  $('#btnAddIcon').addEventListener('click', () => {
    const p = db.pages[currentId];
    if (p && !p.icon) setIcon(EMOJIS[Math.floor(Math.random() * 40)]);
    else emojiPicker((em) => setIcon(em), true);
  });
  function setIcon(em) {
    const p = db.pages[currentId];
    if (!p) return;
    p.icon = em;
    renderHead();
    renderSidebar();
    renderCrumbs();
    flush();
  }
  $('#btnAddCover').addEventListener('click', coverPicker);
  $('#cover').addEventListener('click', coverPicker);

  const COVERS = [
    'linear-gradient(135deg,#f6d365,#fda085)', 'linear-gradient(135deg,#a1c4fd,#c2e9fb)',
    'linear-gradient(135deg,#d4fc79,#96e6a1)', 'linear-gradient(135deg,#fbc2eb,#a6c1ee)',
    'linear-gradient(135deg,#667eea,#764ba2)', 'linear-gradient(135deg,#43cea2,#185a9d)',
    'linear-gradient(135deg,#ff9a9e,#fecfef)', 'linear-gradient(135deg,#232526,#414345)',
    'linear-gradient(120deg,#e0c3fc,#8ec5fc)', 'linear-gradient(135deg,#f093fb,#f5576c)',
    'linear-gradient(135deg,#fddb92,#d1fdff)', 'linear-gradient(135deg,#0ba360,#3cba92)',
  ];
  function coverPicker() {
    const p = db.pages[currentId];
    if (!p) return;
    const body = openModal('Capa', `<div class="cover-grid">${COVERS.map((c, i) => `<button type="button" data-i="${i}" style="background:${c}"></button>`).join('')}</div>
      <div class="set-row"><button class="btn" data-act="photo">Usar foto…</button>${p.cover ? '<button class="btn danger" data-act="remove">Remover capa</button>' : ''}</div>`);
    body.onclick = (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.i) p.cover = COVERS[+b.dataset.i];
      else if (b.dataset.act === 'remove') p.cover = '';
      else if (b.dataset.act === 'photo') {
        const inp = document.createElement('input');
        inp.type = 'file'; inp.accept = 'image/*';
        inp.onchange = async () => {
          if (!inp.files[0]) return;
          const f = await storeImage(inp.files[0], 1600, 0.78);
          p.cover = f.img ? 'img:' + f.img : `url("${f.src}")`;
          renderHead(); flush();
        };
        inp.click();
      }
      closeModal();
      renderHead();
      flush();
    };
  }

  // ============ emojis ============
  const EMOJIS = ('📄 📝 📌 📎 📚 📖 📓 📒 📅 🗓 ✅ ☑️ 💡 🔥 ⭐ 🌟 ✨ 🎯 🚀 🏁 💼 🏠 🏡 🧠 💭 💬 📣 🔔 🛒 💰 💳 📈 📊 🧾 🗂 📁 🔒 🔑 🧩 🎨 🎵 🎬 📷 🎮 ⚽ 🏋️ 🧘 🍎 🍕 ☕ 🍳 🌱 🌻 🌙 ☀️ 🌈 ⛰ 🌊 ✈️ 🗺 🚗 🐶 🐱 ❤️ 💙 💚 💜 🧡 💛 🤍 😀 😎 🤓 🥳 🙏 👍 👋 🎉 🎁 🧪 🔧 🛠 💻 📱 ⌚ 🖊 ✏️ 📐 🧭 ⚠️ ❗ ❓ 🔗 🏷 🗒').split(' ');
  function emojiPicker(cb, allowRemove = false) {
    const body = openModal('Escolher ícone', `<div class="emoji-grid">${EMOJIS.map((e) => `<button type="button">${e}</button>`).join('')}</div>
      ${allowRemove ? '<div class="set-row"><button class="btn danger" data-rm="1">Remover ícone</button></div>' : ''}`);
    body.onclick = (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      closeModal();
      cb(b.dataset.rm ? '' : b.textContent);
    };
  }

  // ============ modal ============
  const modal = $('#modal');
  function openModal(title, bodyHtml, headHtml) {
    const panel = $('.modal-panel', modal);
    panel.innerHTML = `<div class="modal-head">${headHtml || esc(title)}<button class="icon-btn close" type="button" aria-label="Fechar">✕</button></div><div class="modal-body">${bodyHtml}</div>`;
    $('.close', panel).onclick = closeModal;
    modal.hidden = false;
    return $('.modal-body', panel);
  }
  function closeModal() { modal.hidden = true; }
  modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });

  function toast(msg, action) {
    const t = $('#toast');
    t.innerHTML = esc(msg) + (action ? ` <button type="button">${esc(action.label)}</button>` : '');
    t.hidden = false;
    if (action) $('button', t).onclick = () => { t.hidden = true; action.run(); };
    clearTimeout(t._t);
    t._t = setTimeout(() => { t.hidden = true; }, action ? 5000 : 2600);
  }

  // ============ páginas ============
  function openPage(id, opts = {}) {
    if (currentId) flush();
    closeSlash();
    fmt.hidden = true;
    currentId = id && alive(id) ? id : null;
    db.settings.last = currentId;
    if (currentId) {
      ancestors(currentId).forEach((a) => { db.settings.expanded[a.id] = true; });
      history.replaceState(null, '', '#' + currentId);
    }
    lastFocusedBlock = null;
    persist();
    render();
    $('#scroller').scrollTop = 0;
    const pg = $('#page');
    pg.classList.remove('enter'); void pg.offsetWidth; pg.classList.add('enter');
    if (isMobile()) document.body.classList.remove('sb-open');
    if (currentId && (opts.focusTitle || !db.pages[currentId].title)) {
      if (!isTouch() || opts.focusTitle) placeCaret(titleEl, true);
    }
  }

  function newPage(parent = null) {
    if (currentId) flush();
    const id = mkPage(parent);
    if (parent === currentId && currentId) {
      // adiciona link na página atual
      const last = editor.lastElementChild;
      insertAfter(last, B('page', '', { pageId: id }), false);
      flush();
    } else if (parent && db.pages[parent]) {
      db.pages[parent].blocks.push(B('page', '', { pageId: id }));
    }
    persist();
    openPage(id, { focusTitle: true });
  }

  function trashPage(id, notify = true) {
    const p = db.pages[id];
    if (!p) return;
    if (currentId) flush();
    [id, ...descendants(id)].forEach((d) => { db.pages[d].trashed = true; });
    p.trashedAt = Date.now();
    persist();
    if (currentId && !alive(currentId)) {
      const fallback = (p.parent && alive(p.parent)) ? p.parent : db.root.find(alive);
      openPage(fallback || null);
    } else render();
    if (notify) toast('Página movida para a lixeira', { label: 'Desfazer', run: () => restorePage(id) });
  }

  function restorePage(id) {
    const p = db.pages[id];
    if (!p) return;
    [id, ...descendants(id)].forEach((d) => { db.pages[d].trashed = false; });
    delete p.trashedAt;
    if (p.parent && (!db.pages[p.parent] || db.pages[p.parent].trashed)) {
      detach(id);
      p.parent = null;
      db.root.push(id);
    }
    persist();
    render();
  }

  function deleteForever(id) {
    const p = db.pages[id];
    if (!p) return;
    detach(id);
    [id, ...descendants(id)].forEach((d) => { delete db.pages[d]; sigs.delete(d); delete db.sync.dirty[d]; db.sync.tomb[d] = Date.now(); });
    persist();
    syncSoon();
  }

  function duplicatePage(id, parent) {
    const src = db.pages[id];
    if (!src) return null;
    const nid = mkPage(parent ?? src.parent, src.title ? src.title + ' (cópia)' : '', src.icon);
    const np = db.pages[nid];
    np.cover = src.cover;
    np.full = src.full;
    np.blocks = JSON.parse(JSON.stringify(src.blocks)).map((b) => ({ ...b, id: uid() }));
    // duplica subpáginas
    np.blocks.forEach((b) => {
      if (b.type === 'page' && src.children.includes(b.pageId)) b.pageId = duplicatePage(b.pageId, nid, true) || b.pageId;
    });
    // a recursão acima usou mkPage(nid) que já adicionou aos filhos; remova o sufixo "(cópia)" deles
    np.children.forEach((c) => { db.pages[c].title = db.pages[c].title.replace(/ \(cópia\)$/, ''); });
    return nid;
  }

  function movePage(id, newParent) {
    const p = db.pages[id];
    if (!p || newParent === id || descendants(id).includes(newParent)) return;
    if (currentId) flush();
    const oldParent = p.parent;
    detach(id);
    // remove o link da página antiga
    if (oldParent && db.pages[oldParent]) db.pages[oldParent].blocks = db.pages[oldParent].blocks.filter((b) => !(b.type === 'page' && b.pageId === id));
    p.parent = newParent || null;
    if (newParent) {
      db.pages[newParent].children.push(id);
      db.pages[newParent].blocks.push(B('page', '', { pageId: id }));
      db.settings.expanded[newParent] = true;
    } else db.root.push(id);
    persist();
    if (currentId === oldParent || currentId === newParent) { currentId && (renderEditor()); }
    render();
    toast('Página movida');
  }

  function movePicker(id) {
    const options = [{ id: '', label: '🏠 Nível principal', depth: 0 }];
    const walk = (list, depth) => list.filter(alive).forEach((pid) => {
      if (pid === id) return;
      options.push({ id: pid, label: iconOf(db.pages[pid]) + ' ' + titleOf(db.pages[pid]), depth });
      walk(db.pages[pid].children, depth + 1);
    });
    walk(db.root, 0);
    const body = openModal('Mover para…', options.map((o) =>
      `<button class="res" type="button" data-id="${o.id}" style="padding-left:${10 + o.depth * 18}px"><span class="r-main"><span class="r-title">${esc(o.label)}</span></span></button>`).join(''));
    body.onclick = (e) => {
      const b = e.target.closest('.res');
      if (!b) return;
      closeModal();
      movePage(id, b.dataset.id || null);
    };
  }

  function pageMenu(id) {
    const p = db.pages[id];
    if (!p) return;
    const items = [
      { ic: p.favorite ? '★' : '☆', label: p.favorite ? 'Remover dos favoritos' : 'Adicionar aos favoritos', run: () => { p.favorite = !p.favorite; persist(); render(); } },
      { ic: '＋', label: 'Nova subpágina', run: () => newPage(id) },
      { ic: '⧉', label: 'Duplicar', run: () => { if (currentId) flush(); const n = duplicatePage(id); persist(); openPage(n); } },
      { ic: '↪', label: 'Mover para…', run: () => movePicker(id) },
    ];
    if (id === currentId) {
      items.push(
        { ic: '↔', label: p.full ? 'Largura normal' : 'Largura total', run: () => { p.full = !p.full; persist(); renderHead(); } },
        { ic: '⬇', label: 'Exportar como Markdown', run: () => exportMarkdown(id) },
      );
    }
    items.push('-', { ic: '🗑', label: 'Mover para a lixeira', danger: true, run: () => trashPage(id) });
    const info = `Editada ${fmtDate(p.updated)}`;
    openSheet(`${iconOf(p)} ${titleOf(p)} · ${info}`, items);
  }

  function fmtDate(ts) {
    try { return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short' }).format(ts); } catch { return ''; }
  }

  // ============ renderização ============
  function render() {
    renderSidebar();
    const has = !!currentId;
    $('#page').hidden = !has;
    $('#cover').hidden = !has;
    $('#empty').hidden = has || db.root.some(alive);
    if (!has && db.root.some(alive)) { openPage(db.root.find(alive)); return; }
    renderCrumbs();
    if (has) { renderHead(); renderEditor(); }
    updateRemCount();
    document.title = has ? titleOf(db.pages[currentId]) + ' · Notas' : 'Notas';
  }

  function renderHead() {
    const p = db.pages[currentId];
    if (!p) return;
    if (document.activeElement !== titleEl) titleEl.textContent = p.title;
    $('#pageIcon').textContent = p.icon || '';
    $('#btnAddIcon').hidden = !!p.icon;
    $('#btnAddCover').hidden = !!p.cover;
    const cv = $('#cover');
    cv.classList.toggle('has', !!p.cover);
    if (p.cover?.startsWith('img:')) {
      const id = p.cover.slice(4);
      cv.style.background = 'var(--bg-hover)';
      imageURL(id).then((u) => { if (u && db.pages[currentId]?.cover === p.cover) cv.style.background = `center / cover no-repeat url("${u}")`; });
    } else cv.style.background = p.cover ? `center / cover no-repeat ${p.cover}` : '';
    $('#page').classList.toggle('full', !!p.full);
    const fav = $('#btnFav');
    fav.textContent = p.favorite ? '★' : '☆';
    fav.classList.toggle('on', p.favorite);
  }

  function renderEditor() {
    const p = db.pages[currentId];
    editor.innerHTML = '';
    const blocks = p.blocks.length ? p.blocks : [B('p')];
    const frag = document.createDocumentFragment();
    blocks.forEach((b) => frag.appendChild(blockEl(b)));
    editor.appendChild(frag);
    editor.dataset.page = currentId;
    renumber();
    hydrateImages();
    updateQuickStart();
  }

  function renderCrumbs() {
    const c = $('#crumbs');
    if (!currentId) { c.innerHTML = ''; return; }
    const path = [...ancestors(currentId), db.pages[currentId]];
    const shown = path.length > 3 && isMobile() ? [path[0], null, path[path.length - 1]] : path;
    c.innerHTML = shown.map((p) => p
      ? `<button type="button" data-id="${p.id}">${esc(iconOf(p))} ${esc(titleOf(p))}</button>`
      : '<span class="sep">…</span>').join('<span class="sep">/</span>');
  }
  $('#crumbs').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) openPage(b.dataset.id);
  });

  function renderSidebar() {
    // favoritos
    const favs = Object.values(db.pages).filter((p) => p.favorite && !p.trashed);
    $('#favSection').hidden = !favs.length;
    $('#favList').innerHTML = favs.map((p) => rowHtml(p, 0, false)).join('');
    // árvore
    const out = [];
    const walk = (list, depth) => {
      list.filter(alive).forEach((id) => {
        const p = db.pages[id];
        const kids = p.children.filter(alive);
        out.push(rowHtml(p, depth, true, kids.length > 0));
        if (db.settings.expanded[id]) {
          if (kids.length) walk(kids, depth + 1);
          else out.push(`<div class="tree-empty" style="--depth:${depth + 1}">Sem páginas dentro</div>`);
        }
      });
    };
    walk(db.root, 0);
    $('#tree').innerHTML = out.join('') || '<div class="tree-empty">Nenhuma página</div>';
  }

  function rowHtml(p, depth, tree) {
    const open = db.settings.expanded[p.id];
    return `<div class="tree-row ${p.id === currentId ? 'active' : ''}" data-id="${p.id}" style="--depth:${depth}" role="button" tabindex="0">
      <button class="chev ${open && tree ? 'open' : ''}" type="button" data-act="toggle" aria-label="Expandir">${tree ? '▶' : ''}</button>
      <span class="t-icon">${esc(iconOf(p))}</span><span class="t-title">${esc(titleOf(p))}</span>
      <span class="t-actions"><button type="button" data-act="menu" aria-label="Opções">⋯</button>${tree ? '<button type="button" data-act="add" aria-label="Nova subpágina">+</button>' : ''}</span>
    </div>`;
  }

  $('#sidebar').addEventListener('click', (e) => {
    const row = e.target.closest('.tree-row');
    if (!row) return;
    const id = row.dataset.id;
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'toggle' && row.closest('#tree')) {
      db.settings.expanded[id] = !db.settings.expanded[id];
      persist();
      renderSidebar();
    } else if (act === 'menu') pageMenu(id);
    else if (act === 'add') newPage(id);
    else openPage(id);
  });

  // ============ busca ============
  function openSearch() {
    if (currentId) flush();
    const body = openModal('', '', '<span>🔍</span><input id="q" type="search" placeholder="Buscar páginas e conteúdo…" autocomplete="off" enterkeyhint="go">');
    const q = $('#q');
    let hi = 0, results = [];
    const run = () => {
      const term = norm(q.value.trim());
      results = [];
      for (const p of Object.values(db.pages)) {
        if (p.trashed) continue;
        const title = titleOf(p);
        const text = p.blocks.map((b) => plain(b.html) + ' ' + plain(b.body || '') + ' ' + plain(b.caption || '')).join(' • ');
        if (!term) { results.push({ p, score: p.updated }); continue; }
        const tn = norm(title), xn = norm(text);
        if (tn.includes(term)) results.push({ p, score: 2e13 + p.updated });
        else {
          const i = xn.indexOf(term);
          if (i >= 0) results.push({ p, score: p.updated, snip: text.slice(Math.max(0, i - 30), i + term.length + 60), i: Math.min(30, i), len: term.length });
        }
      }
      results.sort((a, b) => b.score - a.score);
      results = results.slice(0, 50);
      hi = 0;
      body.innerHTML = (term ? '' : '<div class="pop-label">Recentes</div>') + (results.map((r, k) => {
        const path = ancestors(r.p.id).map(titleOf).join(' / ');
        let snip = '';
        if (r.snip) snip = `<div class="r-snip">${esc(r.snip.slice(0, r.i))}<mark>${esc(r.snip.slice(r.i, r.i + r.len))}</mark>${esc(r.snip.slice(r.i + r.len))}</div>`;
        return `<button class="res ${k === hi ? 'hi' : ''}" type="button" data-id="${r.p.id}"><span class="r-ic">${esc(iconOf(r.p))}</span>
          <span class="r-main"><div class="r-title">${esc(titleOf(r.p))}</div>${path ? `<div class="r-path">${esc(path)}</div>` : ''}${snip}</span></button>`;
      }).join('') || '<div class="pop-empty">Nada encontrado</div>');
    };
    q.addEventListener('input', run);
    q.addEventListener('keydown', (e) => {
      const btns = $$('.res', body);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        hi = (hi + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % btns.length;
        btns.forEach((b, i) => b.classList.toggle('hi', i === hi));
        btns[hi]?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter' && btns[hi]) { closeModal(); openPage(btns[hi].dataset.id); }
      else if (e.key === 'Escape') closeModal();
    });
    body.onclick = (e) => { const b = e.target.closest('.res'); if (b) { closeModal(); openPage(b.dataset.id); } };
    run();
    setTimeout(() => q.focus(), 30);
  }

  // ============ lixeira ============
  function openTrash() {
    if (currentId) flush();
    const body = openModal('Lixeira', '');
    const draw = () => {
      const items = Object.values(db.pages)
        .filter((p) => p.trashed && (!p.parent || !db.pages[p.parent]?.trashed))
        .sort((a, b) => (b.trashedAt || 0) - (a.trashedAt || 0));
      body.innerHTML = items.map((p) => `<div class="res" data-id="${p.id}"><span class="r-ic">${esc(iconOf(p))}</span>
        <span class="r-main"><div class="r-title">${esc(titleOf(p))}</div><div class="r-path">${descendants(p.id).length ? descendants(p.id).length + ' subpágina(s) · ' : ''}${fmtDate(p.trashedAt || p.updated)}</div></span>
        <span class="r-act"><button type="button" data-act="restore">Restaurar</button><button type="button" data-act="del">Excluir</button></span></div>`).join('')
        || '<div class="pop-empty">A lixeira está vazia.</div>';
      if (items.length) body.insertAdjacentHTML('beforeend', '<div class="set-row"><span></span><button class="btn danger" data-act="empty" type="button">Esvaziar lixeira</button></div>');
    };
    body.onclick = (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      const id = e.target.closest('.res')?.dataset.id;
      if (act === 'restore') { restorePage(id); draw(); toast('Página restaurada'); }
      else if (act === 'del' && confirm('Excluir esta página para sempre?')) { deleteForever(id); draw(); render(); }
      else if (act === 'empty' && confirm('Excluir para sempre todas as páginas da lixeira?')) {
        Object.values(db.pages).filter((p) => p.trashed && (!p.parent || !db.pages[p.parent]?.trashed)).forEach((p) => deleteForever(p.id));
        draw(); render();
      }
    };
    draw();
  }

  // ============ ajustes, exportar, importar ============
  function openSettings() {
    if (currentId) flush();
    const t = db.settings.theme || 'auto';
    const count = Object.values(db.pages).filter((p) => !p.trashed).length;
    const body = openModal('Ajustes', `
      <button class="set-row account-row" data-act="account" type="button">
        <span class="avatar">${sync.user ? initial(sync.user) : '☁︎'}</span>
        <span class="s-txt">${sync.user ? esc(userName(sync.user)) : 'Entrar ou criar conta'}<small>${esc(syncLabel())}</small></span>
        <span class="chev-r">›</span></button>
      <button class="set-row account-row" data-act="notify" type="button">
        <span class="avatar">⏰</span>
        <span class="s-txt">Notificações<small>${esc(notifyLabel())}</small></span>
        <span class="chev-r">›</span></button>
      <div class="set-row"><div class="s-txt">Tema</div>
        <div class="seg">${[['auto', 'Auto'], ['light', 'Claro'], ['dark', 'Escuro']].map(([v, l]) => `<button type="button" data-theme="${v}" class="${t === v ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      <div class="set-row"><div class="s-txt">Backup<small>Salva páginas e fotos num arquivo .json</small></div><button class="btn" data-act="export" type="button">Exportar</button></div>
      <div class="set-row"><div class="s-txt">Restaurar backup<small>Substitui os dados atuais</small></div><button class="btn" data-act="import" type="button">Importar</button></div>
      <div class="set-row"><div class="s-txt">Armazenamento<small id="storageInfo">${count} página(s)</small></div></div>
      <div class="set-row"><div class="s-txt">Instalar no iPhone<small>Safari → Compartilhar → “Adicionar à Tela de Início”</small></div></div>
      <div class="set-row"><div class="s-txt">Apagar tudo<small>Remove as páginas deste aparelho${sync.user ? ' (a conta não é afetada)' : ''}</small></div><button class="btn danger" data-act="reset" type="button">Apagar</button></div>`);
    navigator.storage?.estimate?.().then((e) => {
      const el = $('#storageInfo', body);
      if (el && e.usage != null) el.textContent = `${count} página(s) · ${(e.usage / 1048576).toFixed(1)} MB usados neste aparelho`;
    });
    body.onclick = (e) => {
      const th = e.target.closest('.seg [data-theme]')?.dataset.theme;
      if (th) { db.settings.theme = th; applyTheme(); persist(); $$('[data-theme]', body).forEach((b) => b.classList.toggle('on', b.dataset.theme === th)); return; }
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'account') openAccount();
      else if (act === 'notify') openNotifySettings();
      else if (act === 'export') exportJson();
      else if (act === 'import') { $('#fileJson').value = ''; $('#fileJson').click(); }
      else if (act === 'reset' && confirm('Apagar TODAS as páginas deste aparelho? Isso não pode ser desfeito.')) {
        resetLocal();
        closeModal();
      }
    };
  }

  async function resetLocal() {
    const keepUser = db?.sync?.user;
    try { localStorage.removeItem(KEY); if (!useLS) await idb.clear('images'); } catch {}
    imgCache.clear();
    db = normalize(seed());
    if (sync.user && keepUser) {
      // continua conectado: baixa tudo da conta de novo
      db.sync.user = keepUser;
      db.root = []; db.pages = {};
    }
    resetSigs();
    currentId = null;
    await persistNow();
    if (sync.user) await syncNow();
    openPage(db.root.find(alive) || null);
  }

  async function shareOrDownload(name, text, mime) {
    const blob = new Blob([text], { type: mime });
    const file = new File([blob], name, { type: mime });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  const blobToDataURL = (blob) => new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(blob); });
  function imageIdsOf(p) {
    const ids = (p.blocks || []).filter((b) => b.type === 'image' && b.img).map((b) => b.img);
    if (p.cover?.startsWith('img:')) ids.push(p.cover.slice(4));
    return ids;
  }

  async function exportJson() {
    flush();
    toast('Preparando backup…');
    const images = {};
    for (const p of Object.values(db.pages)) {
      for (const id of imageIdsOf(p)) {
        if (images[id]) continue;
        let blob = null;
        try { blob = await idb.get('images', id); } catch {}
        if (!blob) blob = await downloadImage(id);
        if (blob) images[id] = await blobToDataURL(blob);
      }
    }
    const { sync: _omit, ...data } = db;
    const d = new Date().toISOString().slice(0, 10);
    shareOrDownload(`notas-backup-${d}.json`, JSON.stringify({ app: 'notas', version: 2, exported: Date.now(), db: data, images }), 'application/json');
  }

  $('#fileJson').addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      const nd = data.db || data;
      if (!nd.pages || !Array.isArray(nd.root)) throw new Error('formato');
      if (!confirm('Substituir todas as páginas atuais pelo backup?' + (sync.user ? ' As páginas também serão enviadas para a sua conta.' : ''))) return;
      for (const [id, url] of Object.entries(data.images || {})) {
        if (!useLS) await idb.put('images', id, await (await fetch(url)).blob());
      }
      if (!useLS) await migrateImages(nd);
      const oldSync = db.sync;
      // páginas que existiam e não estão no backup viram "apagadas" na conta
      const tomb = { ...oldSync.tomb };
      Object.keys(db.pages).forEach((id) => { if (!nd.pages[id]) tomb[id] = Date.now(); });
      db = normalize(nd);
      db.sync = { ...oldSync, tomb, dirty: {} };
      fixTree();
      sigs.clear();
      persist(); // marca tudo como alterado e sincroniza
      currentId = null;
      closeModal();
      applyTheme();
      openPage(db.settings.last && alive(db.settings.last) ? db.settings.last : db.root.find(alive));
      toast('Backup restaurado');
    } catch (err) {
      console.error(err);
      toast('Arquivo inválido.');
    }
  });

  // ============ lembretes e notificações ============
  function fmtWhen(ts) {
    const d = new Date(ts), now = new Date();
    const hm = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(d) - day(now)) / 864e5);
    if (diff === 0) return 'hoje ' + hm;
    if (diff === 1) return 'amanhã ' + hm;
    if (diff === -1) return 'ontem ' + hm;
    if (diff > 1 && diff < 7) return d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '') + ' ' + hm;
    return d.toLocaleDateString('pt-BR', { day: 'numeric', month: 'short' }).replace('.', '') + (d.getFullYear() !== now.getFullYear() ? ' ' + d.getFullYear() : '') + ' ' + hm;
  }

  function renderRemChip(el) {
    const wrap = el.querySelector(':scope > .bwrap');
    if (!wrap) return;
    let chip = wrap.querySelector(':scope > .rem-chip');
    const ts = +el.dataset.remind || 0;
    if (!ts) { chip?.remove(); return; }
    if (!chip) {
      chip = document.createElement('button');
      chip.type = 'button'; chip.className = 'rem-chip'; chip.tabIndex = -1;
      wrap.appendChild(chip);
    }
    const done = el.dataset.type === 'todo' && el.dataset.checked === '1';
    chip.textContent = '⏰ ' + fmtWhen(ts);
    chip.classList.toggle('late', !done && ts < Date.now());
    chip.classList.toggle('done', done);
  }

  function allReminders() {
    if (currentId && editor.dataset.page === currentId && db.pages[currentId]) db.pages[currentId].blocks = collectBlocks();
    const out = [];
    for (const p of Object.values(db.pages)) {
      if (p.trashed) continue;
      for (const b of p.blocks || []) {
        if (!b.remind) continue;
        out.push({ id: b.id, pageId: p.id, page: p, block: b, at: b.remind, text: plain(b.html || b.caption || '').trim(), done: b.type === 'todo' && !!b.checked, reminded: !!b.reminded });
      }
    }
    return out.sort((a, b) => a.at - b.at);
  }

  function updateRemCount() {
    if (!db) return;
    const pend = allReminders().filter((r) => !r.done);
    const c = $('#remCount');
    c.hidden = !pend.length;
    c.textContent = pend.length;
    c.classList.toggle('late', pend.some((r) => r.at < Date.now()));
  }

  function reminderSheet(el) {
    if (!el || !el.isConnected) return;
    const cur = +el.dataset.remind || 0;
    const now = new Date();
    const at = (d, h, m = 0) => { const x = new Date(); x.setDate(x.getDate() + d); x.setHours(h, m, 0, 0); return x.getTime(); };
    const opts = [['Daqui a 1 hora', Date.now() + 3600e3]];
    if (now.getHours() < 17) opts.push(['Hoje às 18:00', at(0, 18)]);
    else if (now.getHours() < 20) opts.push(['Hoje às 21:00', at(0, 21)]);
    opts.push(['Amanhã às 9:00', at(1, 9)]);
    const toMon = ((8 - now.getDay()) % 7) || 7;
    if (toMon > 1) opts.push(['Segunda às 9:00', at(toMon, 9)]);
    const local = (ts) => new Date(ts - new Date(ts).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    const html = `<div class="sheet-title">⏰ Lembrete${cur ? ' · ' + esc(fmtWhen(cur)) : ''}</div>`
      + opts.map(([l, ts]) => `<button class="sheet-item" data-ts="${ts}" type="button"><span class="si-ic">⏰</span>${esc(l)}<span style="margin-left:auto;color:var(--fg-faint);font-size:13px">${esc(fmtWhen(ts))}</span></button>`).join('')
      + `<div class="pick-label">Escolher data e hora</div><div class="rem-pick"><input type="datetime-local" value="${local(cur || at(1, 9))}"><button class="primary-btn wide" data-act="custom" type="button">Salvar lembrete</button></div>`
      + (cur ? '<button class="sheet-item danger" data-act="remove" type="button"><span class="si-ic">✕</span>Remover lembrete</button>' : '')
      + notifyTipHtml(true);
    const panel = openSheet(null, [{ html }]);
    panel.onclick = (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      let ts;
      if (b.dataset.ts) ts = +b.dataset.ts;
      else if (b.dataset.act === 'custom') {
        const v = $('input', panel).value;
        ts = v ? new Date(v).getTime() : NaN;
        if (!(ts > Date.now())) { toast('Escolha um horário no futuro.'); return; }
      } else if (b.dataset.act === 'remove') ts = 0;
      else if (b.dataset.act === 'notify') { closeSheet(); enableNotifications(); return; }
      else return;
      closeSheet();
      setReminder(el, ts);
    };
  }

  function setReminder(el, ts) {
    if (ts) { el.dataset.remind = String(ts); delete el.dataset.reminded; }
    else { delete el.dataset.remind; delete el.dataset.reminded; }
    renderRemChip(el);
    flush();
    updateRemCount();
    if (ts) {
      toast('⏰ Lembrete ' + fmtWhen(ts));
      // pedir permissão precisa acontecer dentro do toque do usuário
      if (window.Notification?.permission === 'default') {
        Notification.requestPermission().then((p) => { if (p === 'granted') enablePush(true); });
      }
    }
  }

  function goToBlock(pid, bid) {
    if (!alive(pid)) return;
    if (pid !== currentId) openPage(pid);
    const el = editor.querySelector(`[data-id="${CSS.escape(bid)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.remove('flash'); void el.offsetWidth; el.classList.add('flash');
  }

  function openReminders() {
    if (currentId) flush();
    const list = allReminders();
    const pending = list.filter((r) => !r.done), done = list.filter((r) => r.done);
    const row = (r) => `<button class="rem-row ${!r.done && r.at < Date.now() ? 'late' : ''}" data-page="${esc(r.pageId)}" data-block="${esc(r.id)}" type="button">
      <span class="r-ic">${r.done ? '✅' : '⏰'}</span>
      <span class="r-main"><div class="r-title">${esc(r.text || 'Lembrete')}</div><div class="r-path">${esc(iconOf(r.page) + ' ' + titleOf(r.page))}</div></span>
      <span class="rem-when">${esc(fmtWhen(r.at))}</span></button>`;
    const body = openModal('Lembretes', notifyTipHtml(true)
      + (pending.length ? pending.map(row).join('') : '<div class="pop-empty">Nenhum lembrete pendente. Toque no ⋮⋮ de um bloco (ou no ⏰ acima do teclado) e escolha “Lembrete”.</div>')
      + (done.length ? '<div class="pop-label">Concluídos</div>' + done.map(row).join('') : ''));
    body.onclick = (e) => {
      if (e.target.closest('[data-act="notify"]')) { closeModal(); enableNotifications(); return; }
      const b = e.target.closest('.rem-row');
      if (!b) return;
      closeModal();
      goToBlock(b.dataset.page, b.dataset.block);
    };
  }

  // avisa os lembretes que venceram (com o app aberto)
  const LATE_WINDOW = 10 * 60e3;
  function checkReminders() {
    if (!db) return;
    const now = Date.now();
    let changed = false;
    for (const r of allReminders()) {
      if (r.done || r.reminded || r.at > now) continue;
      r.block.reminded = true;
      changed = true;
      const el = r.pageId === currentId ? editor.querySelector(`[data-id="${CSS.escape(r.id)}"]`) : null;
      if (el) el.dataset.reminded = '1';
      // muito atrasado (app estava fechado): o servidor já avisou; só mostra na lista
      if (now - r.at < LATE_WINDOW) showReminder(r);
    }
    if (changed) persist();
    $$('.block[data-remind]', editor).forEach(renderRemChip);
    updateRemCount();
  }

  async function showReminder(r) {
    const title = r.text || 'Lembrete';
    toast('⏰ ' + title, { label: 'Abrir', run: () => goToBlock(r.pageId, r.id) });
    if (!document.hidden) return;
    try {
      if (window.Notification?.permission === 'granted') {
        const reg = await navigator.serviceWorker?.getRegistration();
        reg?.showNotification(title, { body: `${iconOf(r.page)} ${titleOf(r.page)}`, tag: 'rem-' + r.id, icon: 'icons/icon-192.png', data: { url: './#' + r.pageId + ':' + r.id } });
      }
    } catch {}
  }

  const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  function notifyState() {
    if (!('Notification' in window) || !('serviceWorker' in navigator)) return isIOS && !standalone() ? 'install' : 'unsupported';
    if (Notification.permission === 'denied') return 'denied';
    if (Notification.permission === 'default') return 'ask';
    if (!sync.user) return 'local';
    if (!db.settings.pushOk) return 'server';
    return 'ok';
  }
  function notifyLabel() {
    return { install: 'Instale o app na Tela de Início para ativar', unsupported: 'Não disponível neste navegador', denied: 'Bloqueadas nos Ajustes do iPhone',
      ask: 'Toque para ativar', local: 'Ativas com o app aberto', server: 'Ativas com o app aberto · falta o servidor', ok: 'Ativas, mesmo com o app fechado' }[notifyState()];
  }
  function notifyTipHtml(withButton) {
    const st = notifyState();
    const msg = {
      install: 'Para receber notificações no iPhone, adicione o app à Tela de Início (Safari → Compartilhar → “Adicionar à Tela de Início”) e abra por lá.',
      unsupported: 'Este navegador não mostra notificações. O lembrete aparece quando o app estiver aberto.',
      denied: 'As notificações estão bloqueadas. Ative em Ajustes do iPhone → Notificações → Notas.',
      ask: 'Ative as notificações para ser avisado na hora.',
      local: 'Você será avisado com o app aberto. Para receber avisos com o app fechado, entre na sua conta.',
      server: 'Para receber avisos com o app fechado, falta ligar as notificações no servidor.',
      ok: '',
    }[st];
    if (!msg) return '';
    const btn = withButton && (st === 'ask' || st === 'server')
      ? `<button class="btn" data-act="notify" type="button" style="margin-top:8px;display:block">${st === 'ask' ? 'Ativar notificações' : 'Ver como ligar'}</button>` : '';
    return `<div class="notify-tip">${esc(msg)}${btn}</div>`;
  }

  async function enableNotifications() {
    let st = notifyState();
    if (st === 'ask') {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { toast('Notificações não permitidas.'); return; }
      st = notifyState();
      if (st !== 'server') toast('Notificações ativadas');
    }
    if (st === 'server' || st === 'ok') {
      const ok = await enablePush();
      if (ok) toast('Notificações ativadas, mesmo com o app fechado');
      else openPushSetup();
    } else if (st !== 'local') openNotifySettings();
  }

  const b64ToBytes = (str) => {
    const pad = '='.repeat((4 - (str.length % 4)) % 4);
    const bin = atob((str + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  };
  const sameBytes = (a, b) => { if (!a) return false; const x = new Uint8Array(a); return x.length === b.length && x.every((v, i) => v === b[i]); };
  const pushFnURL = () => sbConfig().url + '/functions/v1/notas-push';

  // inscreve este aparelho para receber avisos do servidor (Web Push)
  async function enablePush(silent = false) {
    if (!sync.client || !sync.user || !('PushManager' in window) || window.Notification?.permission !== 'granted') return false;
    try {
      const cfg = sbConfig();
      const res = await fetch(pushFnURL() + '?origin=' + encodeURIComponent(location.origin), { headers: { apikey: cfg.key } });
      if (!res.ok) throw new Error('função notas-push respondeu ' + res.status);
      const { publicKey } = await res.json();
      const key = b64ToBytes(publicKey);
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (sub && !sameBytes(sub.options?.applicationServerKey, key)) { await sub.unsubscribe(); sub = null; }
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      const j = sub.toJSON();
      const { error } = await sync.client.from('notas_push_subs').upsert(
        { user_id: sync.user.id, endpoint: j.endpoint, keys: j.keys, ua: navigator.userAgent.slice(0, 200) }, { onConflict: 'endpoint' });
      if (error) throw error;
      db.settings.pushOk = true;
      db.settings.pushEndpoint = j.endpoint;
      db.sync.remSig = '';
      persistNow();
      syncSoon(300);
      return true;
    } catch (e) {
      console.warn('push', e);
      db.settings.pushOk = false;
      if (!silent) toast('O servidor ainda não está pronto para notificações.');
      return false;
    }
  }

  // mantém no servidor a lista de lembretes futuros (o servidor envia na hora certa)
  async function syncReminders(uidUser) {
    if (sync.noRemTable) return;
    const want = new Map();
    for (const r of allReminders()) {
      if (r.done || r.reminded || r.at < Date.now() - 60e3) continue;
      want.set(r.id, {
        user_id: uidUser, id: r.id, page_id: r.pageId, sent: false,
        title: (r.text || 'Lembrete').slice(0, 140), body: `${iconOf(r.page)} ${titleOf(r.page)}`.slice(0, 140),
        at: new Date(r.at).toISOString(),
      });
    }
    const sig = JSON.stringify([...want.values()]);
    if (sig === db.sync.remSig) return;
    const T = () => sync.client.from('notas_reminders');
    const { data: have, error } = await T().select('id,at,title,body,sent');
    if (error) { if (/notas_reminders|relation|schema cache/i.test(error.message)) sync.noRemTable = true; throw error; }
    const old = new Map(have.map((h) => [h.id, h]));
    const del = have.filter((h) => !h.sent && !want.has(h.id)).map((h) => h.id);
    const up = [...want.values()].filter((w) => {
      const h = old.get(w.id);
      return !h || new Date(h.at).getTime() !== new Date(w.at).getTime() || h.title !== w.title || h.body !== w.body;
    });
    for (const part of chunk(del, 100)) { const { error: e1 } = await T().delete().in('id', part); if (e1) throw e1; }
    for (const part of chunk(up, 100)) { const { error: e2 } = await T().upsert(part, { onConflict: 'user_id,id' }); if (e2) throw e2; }
    db.sync.remSig = sig;
  }

  function openNotifySettings() {
    const st = notifyState();
    const body = openModal('Notificações', `
      <div class="acct-card"><span class="avatar big">⏰</span><div><b>${esc(notifyLabel())}</b><small>${isIOS ? 'iPhone' : 'Este aparelho'}</small></div></div>
      ${notifyTipHtml(false)}
      <div class="acct-actions">
        ${st === 'ask' || st === 'server' || st === 'ok' ? `<button class="primary-btn wide" data-act="enable" type="button">${st === 'ok' ? 'Enviar notificação de teste' : 'Ativar notificações'}</button>` : ''}
        ${st === 'local' ? '<button class="primary-btn wide" data-act="login" type="button">Entrar na conta</button>' : ''}
        ${sync.user ? '<button class="btn wide" data-act="setup" type="button">Como ligar as notificações no servidor</button>' : ''}
      </div>`);
    body.onclick = async (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'enable') {
        if (st === 'ok') { await testPush(); return; }
        closeModal(); enableNotifications();
      } else if (act === 'login') openAccount();
      else if (act === 'setup') openPushSetup();
    };
  }

  async function testPush() {
    try {
      const res = await fetch(pushFnURL(), { method: 'POST', headers: { apikey: sbConfig().key, 'Content-Type': 'application/json' }, body: JSON.stringify({ test: db.settings.pushEndpoint }) });
      toast(res.ok ? 'Teste enviado. A notificação deve chegar em instantes.' : 'O servidor não conseguiu enviar o teste.');
    } catch { toast('Sem conexão com o servidor.'); }
  }

  function openPushSetup() {
    const url = sbConfig().url || 'https://SEU-PROJETO.supabase.co';
    const cron = `create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.schedule('notas-lembretes', '* * * * *', $$
  select net.http_post(
    url := '${url}/functions/v1/notas-push',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := '{}'::jsonb
  );
$$);`;
    const texts = { cron };
    fetch('supabase.sql').then((r) => r.ok && r.text()).then((t) => { if (t) texts.sql = t; }).catch(() => {});
    fetch('supabase/functions/notas-push/index.ts').then((r) => r.ok && r.text()).then((t) => { if (t) texts.fn = t; }).catch(() => {});
    const body = openModal('Notificações no servidor', `
      <p class="acct-note">Para o iPhone avisar com o app fechado, o Supabase precisa enviar as notificações. É feito uma vez só, no painel do Supabase:</p>
      <ol class="steps">
        <li><b>SQL Editor</b> → cole o SQL das tabelas e toque em Run. <button class="btn" data-copy="sql" type="button">Copiar SQL das tabelas</button></li>
        <li><b>Edge Functions</b> → Deploy a new function → editor. Nome: <b>notas-push</b>. Cole o código e publique. <button class="btn" data-copy="fn" type="button">Copiar código da função</button></li>
        <li>Nos ajustes da função, desligue <b>Verify JWT</b> (Enforce JWT verification).</li>
        <li><b>SQL Editor</b> de novo → cole o agendador (roda a cada minuto). <button class="btn" data-copy="cron" type="button">Copiar agendador</button></li>
        <li>Volte aqui e toque em <b>Ativar e testar</b>.</li>
      </ol>
      <div class="acct-actions"><button class="primary-btn wide" data-act="test" type="button">Ativar e testar</button></div>`);
    body.onclick = async (e) => {
      const c = e.target.closest('[data-copy]')?.dataset.copy;
      if (c) {
        const t = texts[c];
        if (!t) { toast('Ainda carregando… tente de novo.'); return; }
        try { await navigator.clipboard.writeText(t); toast('Copiado'); } catch { prompt('Copie o texto:', t); }
        return;
      }
      if (e.target.closest('[data-act="test"]')) {
        if (window.Notification?.permission === 'default') await Notification.requestPermission();
        const ok = await enablePush();
        if (ok) { closeModal(); await testPush(); }
      }
    };
  }

  // ============ conta e sincronização (Supabase) ============
  const SB_KEY = 'notas.supabase';
  const sync = { client: null, user: null, running: false, again: false, timer: null, state: 'off', error: '' };

  function sbConfig() {
    let c = {};
    try { c = JSON.parse(localStorage.getItem(SB_KEY) || '{}'); } catch {}
    const g = window.NOTAS_CONFIG || {};
    return { url: (c.url || g.supabaseUrl || '').trim(), key: (c.key || g.supabaseAnonKey || '').trim(), custom: !!c.url };
  }

  function loadScript(src) {
    return new Promise((res, rej) => {
      if (window.supabase?.createClient) return res();
      const sc = document.createElement('script');
      sc.src = src; sc.onload = res; sc.onerror = rej;
      document.head.appendChild(sc);
    });
  }

  async function initSync() {
    const cfg = sbConfig();
    sync.client = null; sync.user = null;
    if (!cfg.url || !cfg.key) { setSyncState('off'); return; }
    try {
      await loadScript('vendor/supabase.js');
      sync.client = window.supabase.createClient(cfg.url, cfg.key, {
        auth: { persistSession: true, autoRefreshToken: true, storageKey: 'notas.auth', detectSessionInUrl: true },
      });
      const { data } = await sync.client.auth.getSession();
      sync.user = data.session?.user || null;
      sync.client.auth.onAuthStateChange((ev, session) => {
        const was = sync.user?.id;
        sync.user = session?.user || null;
        setSyncState(sync.user ? 'idle' : 'out');
        if (sync.user) hideAuth();
        // não chamar o Supabase dentro deste callback; agenda para depois
        if (sync.user && sync.user.id !== was) setTimeout(() => { syncNow(); enablePush(true); }, 0);
        if (ev === 'PASSWORD_RECOVERY') setTimeout(askNewPassword, 300);
      });
      setSyncState(sync.user ? 'idle' : 'out');
      if (sync.user) { syncNow(); enablePush(true); }
    } catch (e) {
      console.error(e);
      setSyncState('error', 'Não foi possível conectar ao servidor.');
    }
  }

  async function askNewPassword() {
    const pw = prompt('Digite a nova senha (mínimo 6 caracteres):');
    if (!pw) return;
    const { error } = await sync.client.auth.updateUser({ password: pw });
    toast(error ? traduz(error.message) : 'Senha alterada.');
  }

  function syncLabel() {
    switch (sync.state) {
      case 'off': return 'Notas salvas só neste aparelho';
      case 'out': return 'Entre para salvar as notas na nuvem';
      case 'syncing': return 'Sincronizando…';
      case 'offline': return 'Sem internet · salvo no aparelho';
      case 'error': return sync.error || 'Erro ao sincronizar';
      case 'ok': return 'Sincronizado ' + (db.sync.last ? 'às ' + new Date(db.sync.last).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '');
      default: return 'Conectado';
    }
  }

  function setSyncState(state, error = '') {
    sync.state = state;
    sync.error = error;
    const badge = $('#syncBadge');
    if (badge) {
      badge.dataset.state = state;
      badge.title = syncLabel();
      $('.sync-txt', badge).textContent = state === 'off' || state === 'out' ? 'Entrar' : state === 'syncing' ? 'Sincronizando' : state === 'offline' ? 'Offline' : state === 'error' ? 'Erro' : 'Na nuvem';
    }
    $('#navAccount')?.setAttribute('data-state', state);
  }

  function syncSoon(ms = 1500) {
    if (!sync.user) return;
    clearTimeout(sync.timer);
    sync.timer = setTimeout(syncNow, ms);
  }

  async function downloadImage(id) {
    if (!sync.client || !sync.user || !navigator.onLine) return null;
    try {
      const { data, error } = await sync.client.storage.from('notas').download(`${sync.user.id}/${id}`);
      if (error || !data) return null;
      if (!useLS) await idb.put('images', id, data);
      db.sync.uploaded[id] = 1;
      return data;
    } catch { return null; }
  }

  const chunk = (a, n) => { const out = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; };
  const editingNow = () => editor.contains(document.activeElement) || document.activeElement === titleEl;

  async function syncNow() {
    if (!sync.client || !sync.user) return;
    if (!navigator.onLine) { setSyncState('offline'); return; }
    if (sync.running) { sync.again = true; return; }
    sync.running = true;
    clearTimeout(sync.timer);
    setSyncState('syncing');
    const uidUser = sync.user.id;
    let touchedTree = false, touchedCurrent = false;
    try {
      if (currentId && editor.dataset.page === currentId) {
        db.pages[currentId].blocks = collectBlocks();
        stamp();
      }
      const T = () => sync.client.from('notas_docs');
      const { data: rows, error } = await T().select('id,updated,deleted');
      if (error) throw error;

      // primeira vez desta conta neste aparelho
      if (db.sync.user !== uidUser) {
        if (rows.length && db.settings.pristine) {
          // aparelho novo, só com a página de boas-vindas: usa o que está na conta
          db.pages = {}; db.root = []; sigs.clear(); db.metaUpdated = 0;
        }
        db.sync = { user: uidUser, dirty: {}, tomb: {}, uploaded: {} };
        Object.keys(db.pages).forEach((id) => { db.sync.dirty[id] = 1; });
        if (db.root.length) db.sync.dirty.__meta = 1;
        touchedTree = true;
      }

      const remote = new Map(rows.map((r) => [r.id, r]));
      const fetchIds = [];
      for (const r of rows) {
        if (r.id === '__meta') {
          if (r.updated > db.metaUpdated) fetchIds.push(r.id);
          else if (r.updated < db.metaUpdated) db.sync.dirty.__meta = 1;
          continue;
        }
        const local = db.pages[r.id];
        if (r.deleted) {
          if (local && (local.updated || 0) <= r.updated) {
            delete db.pages[r.id]; sigs.delete(r.id); delete db.sync.dirty[r.id];
            touchedTree = true;
            if (r.id === currentId) { touchedCurrent = true; editor.dataset.page = ''; }
          } else if (local) db.sync.dirty[r.id] = 1;
          delete db.sync.tomb[r.id];
          continue;
        }
        if (db.sync.tomb[r.id]) continue;
        if (!local || r.updated > (local.updated || 0)) {
          if (local && r.id === currentId && editingNow()) { sync.again = true; continue; }
          fetchIds.push(r.id);
        } else if (r.updated < local.updated) db.sync.dirty[r.id] = 1;
      }
      for (const id of Object.keys(db.pages)) if (!remote.has(id)) db.sync.dirty[id] = 1;

      // baixa o que mudou em outros aparelhos
      for (const ids of chunk(fetchIds, 100)) {
        const { data, error: e2 } = await T().select('id,data,updated').in('id', ids);
        if (e2) throw e2;
        for (const r of data) {
          if (r.id === '__meta') {
            db.root = Array.isArray(r.data?.root) ? r.data.root : db.root;
            db.metaUpdated = r.updated;
            delete db.sync.dirty.__meta;
          } else if (r.data) {
            const local = db.pages[r.id];
            if (local && (local.updated || 0) > r.updated) continue; // mudou aqui enquanto baixava
            db.pages[r.id] = { ...r.data, updated: r.updated };
            sigs.set(r.id, sigOf(db.pages[r.id]));
            delete db.sync.dirty[r.id];
            // o editor na tela ficou desatualizado: ninguém deve ler dele até redesenhar
            if (r.id === currentId) { touchedCurrent = true; editor.dataset.page = ''; }
          }
          touchedTree = true;
        }
      }
      if (touchedTree) {
        fixTree();
        // a árvore consertada pode ter mudado páginas: marca e envia
        stamp();
      }

      // envia o que mudou aqui
      const pushed = {};
      const up = [];
      for (const id of Object.keys(db.sync.dirty)) {
        if (id === '__meta') { up.push({ user_id: uidUser, id, data: { root: db.root }, updated: db.metaUpdated || Date.now(), deleted: false }); pushed[id] = db.metaUpdated; continue; }
        const p = db.pages[id];
        if (!p) { delete db.sync.dirty[id]; continue; }
        up.push({ user_id: uidUser, id, data: p, updated: p.updated, deleted: false });
        pushed[id] = p.updated;
      }
      for (const [id, ts] of Object.entries(db.sync.tomb)) {
        up.push({ user_id: uidUser, id, data: null, updated: ts, deleted: true });
      }
      for (const part of chunk(up, 40)) {
        const { error: e3 } = await T().upsert(part, { onConflict: 'user_id,id' });
        if (e3) throw e3;
        for (const r of part) {
          if (r.deleted) delete db.sync.tomb[r.id];
          else if (r.id === '__meta' ? db.metaUpdated === pushed[r.id] : db.pages[r.id]?.updated === pushed[r.id]) delete db.sync.dirty[r.id];
        }
      }

      // envia fotos que ainda não estão na nuvem
      for (const p of Object.values(db.pages)) {
        for (const id of imageIdsOf(p)) {
          if (db.sync.uploaded[id]) continue;
          let blob = null;
          try { blob = useLS ? null : await idb.get('images', id); } catch {}
          if (!blob) continue;
          const { error: e4 } = await sync.client.storage.from('notas').upload(`${uidUser}/${id}`, blob, { upsert: true, contentType: blob.type || 'image/jpeg' });
          if (!e4) db.sync.uploaded[id] = 1;
          else console.warn('upload', e4);
        }
      }

      await syncReminders(uidUser).catch((e) => console.warn('lembretes', e));

      db.sync.last = Date.now();
      db.settings.pristine = false;
      await persistNow();
      setSyncState('ok');
      if (touchedTree || touchedCurrent) {
        if (currentId && !db.pages[currentId]) currentId = null;
        if (touchedCurrent) render();
        else { renderSidebar(); renderCrumbs(); }
        if (!currentId) openPage(db.settings.last && alive(db.settings.last) ? db.settings.last : db.root.find(alive));
      }
    } catch (e) {
      console.error(e);
      const msg = String(e.message || e);
      setSyncState(navigator.onLine ? 'error' : 'offline',
        /notas_docs|relation|schema cache/i.test(msg) ? 'Servidor sem a tabela “notas_docs” (veja o README)' : traduz(msg));
    } finally {
      sync.running = false;
      if (sync.again) { sync.again = false; syncSoon(3000); }
    }
  }

  function traduz(msg) {
    const m = String(msg || '');
    if (/Invalid login credentials/i.test(m)) return 'E-mail ou senha incorretos.';
    if (/Email not confirmed/i.test(m)) return 'Confirme seu e-mail pelo link que enviamos e tente de novo.';
    if (/already registered|already been registered/i.test(m)) return 'Este e-mail já tem conta. Use “Entrar”.';
    if (/Password should be at least/i.test(m)) return 'A senha precisa ter pelo menos 6 caracteres.';
    if (/rate limit|too many/i.test(m)) return 'Muitas tentativas. Espere um pouco e tente de novo.';
    if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return 'Sem conexão com o servidor.';
    if (/invalid.*email|Unable to validate email/i.test(m)) return 'E-mail inválido.';
    return m;
  }

  function openAccount() {
    if (sync.user) {
      const body = openModal('Conta', `
        <div class="acct-card"><span class="avatar big">${initial(sync.user)}</span>
          <div><b>${esc(userName(sync.user))}</b><small>${esc(sync.user.email)} · ${esc(syncLabel())}</small></div></div>
        <p class="acct-note">Suas notas ficam salvas na sua conta e aparecem em qualquer aparelho em que você entrar. Sem internet, o app continua funcionando e envia as mudanças depois.</p>
        <div class="acct-actions">
          <button class="primary-btn wide" data-act="sync" type="button">Sincronizar agora</button>
          <button class="btn wide" data-act="logout" type="button">Sair da conta</button>
          <button class="link-btn" data-act="server" type="button">Servidor</button>
        </div>`);
      body.onclick = async (e) => {
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'sync') { await syncNow(); closeModal(); toast(syncLabel()); }
        else if (act === 'logout') {
          if (currentId) flush();
          await syncNow();
          const wipe = confirm('Remover as notas deste aparelho ao sair?\n\nElas continuam salvas na sua conta. Toque em “Cancelar” para manter uma cópia aqui.');
          await sync.client.auth.signOut();
          sync.user = null;
          setSyncState('out');
          if (wipe) {
            db.sync = { dirty: {}, tomb: {}, uploaded: {} };
            await resetLocal();
          }
          closeModal();
          showAuth('login', { msg: 'Você saiu da conta.', ok: true });
        } else if (act === 'server') openServerSetup();
      };
      return;
    }
    showAuth('login');
  }

  // ============ tela de entrada (login / cadastro) ============
  const SKIP_KEY = 'notas.semConta';
  const userName = (u) => (u?.user_metadata?.name || '').trim() || (u?.email || '').split('@')[0];
  const initial = (u) => esc((userName(u) || '?')[0].toUpperCase());
  const eye = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';

  function hideAuth() {
    const el = $('#auth');
    if (!el) return;
    document.activeElement?.blur();
    el.classList.add('out');
    setTimeout(() => el.remove(), 260);
  }

  function showAuth(mode = 'login', opts = {}) {
    const cfg = sbConfig();
    if (!cfg.url || !cfg.key) mode = 'server';
    let el = $('#auth');
    if (!el) {
      el = document.createElement('div');
      el.id = 'auth';
      el.className = 'auth-screen';
      document.body.appendChild(el);
      closeModal(); closeSheet();
      document.body.classList.remove('sb-open');
      if (currentId) flush();
    }
    const field = (label, html) => `<label class="a-field"><span>${label}</span>${html}</label>`;
    const pw = (name, ph, ac) => `<div class="a-pw"><input class="a-input" name="${name}" type="password" placeholder="${ph}" autocomplete="${ac}" required><button type="button" class="a-eye" data-act="eye" aria-label="Mostrar senha">${eye}</button></div>`;
    const email = field('E-mail', `<input class="a-input" name="email" type="email" placeholder="voce@email.com" autocomplete="username" inputmode="email" autocapitalize="none" autocorrect="off" spellcheck="false" required value="${esc(opts.email || '')}">`);
    const sub = {
      login: 'Entre para ver suas notas em qualquer aparelho',
      signup: 'Crie sua conta para começar',
      forgot: 'Vamos te mandar um link para criar uma senha nova',
      server: 'Conecte o servidor da conta (só uma vez)',
    }[mode];
    let fields = '', submit = '', links = '';
    if (mode === 'login') {
      fields = email + field('Senha', pw('password', 'Sua senha', 'current-password'));
      submit = 'Entrar';
      links = `<button type="button" class="a-link" data-act="forgot">Esqueci minha senha</button>
        <button type="button" class="a-link strong" data-act="signup">Criar uma conta nova</button>`;
    } else if (mode === 'signup') {
      fields = field('Nome', '<input class="a-input" name="name" placeholder="Como quer ser chamado" autocomplete="name" autocapitalize="words" required>') + email +
        field('Senha', pw('password', 'Mínimo de 8 caracteres', 'new-password')) +
        field('Confirmar senha', pw('password2', 'Repita a senha', 'new-password'));
      submit = 'Criar conta';
      links = '<button type="button" class="a-link strong" data-act="login">Já tenho conta — entrar</button>';
    } else if (mode === 'forgot') {
      fields = email;
      submit = 'Enviar link';
      links = '<button type="button" class="a-link strong" data-act="login">Voltar para entrar</button>';
    } else {
      fields = `<p class="a-note">O login usa o <b>Supabase</b> (gratuito). Crie um projeto em supabase.com, rode o SQL do README e cole aqui o <b>Project URL</b> e a chave <b>anon public</b> (Project Settings → API).</p>` +
        field('Project URL', `<input class="a-input" name="url" type="url" placeholder="https://xxxx.supabase.co" value="${esc(cfg.url)}" autocapitalize="none" autocorrect="off" spellcheck="false" required>`) +
        field('Chave anon public', `<input class="a-input" name="key" placeholder="eyJhbGciOi…" value="${esc(cfg.key)}" autocapitalize="none" autocorrect="off" spellcheck="false" required>`);
      submit = 'Conectar';
      links = cfg.custom ? '<button type="button" class="a-link" data-act="clear">Usar o servidor padrão do app</button>' : '';
    }
    el.innerHTML = `
      <div class="a-glow"></div>
      <div class="a-wrap">
        <div class="a-hero">
          <img class="a-logo" src="icons/apple-touch-icon.png" alt="">
          <h1>Notas</h1>
          <p>${sub}</p>
        </div>
        <form class="a-form" novalidate>
          <div class="a-msg" role="alert" hidden></div>
          ${fields}
          <button class="a-btn" type="submit">${submit}</button>
          <div class="a-links">${links}</div>
        </form>
        <div class="a-foot">
          <div class="a-or"><span>ou</span></div>
          <button type="button" class="a-skip" data-act="skip">Continuar sem conta</button>
          <small>As notas ficam salvas só neste aparelho. Dá para entrar depois em Ajustes.</small>
        </div>
      </div>`;
    const form = $('.a-form', el), msg = $('.a-msg', el), btn = $('.a-btn', el);
    const say = (text, ok) => { msg.hidden = !text; msg.textContent = text || ''; msg.classList.toggle('ok', !!ok); };
    if (opts.msg) say(opts.msg, opts.ok);
    if (!matchMedia('(pointer: coarse)').matches) setTimeout(() => $('input', form)?.focus(), 80);

    el.onclick = async (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const act = b.dataset.act;
      if (act === 'eye') {
        const inp = b.previousElementSibling;
        inp.type = inp.type === 'password' ? 'text' : 'password';
        b.classList.toggle('on', inp.type === 'text');
      } else if (act === 'login' || act === 'signup' || act === 'forgot') {
        showAuth(act, { email: form.email?.value });
      } else if (act === 'skip') {
        localStorage.setItem(SKIP_KEY, '1');
        hideAuth();
      } else if (act === 'clear') {
        localStorage.removeItem(SKIP_KEY);
        localStorage.removeItem(SB_KEY);
        await initSync();
        showAuth('login');
      }
    };

    form.onsubmit = async (e) => {
      e.preventDefault();
      say('');
      const v = (n) => (form[n]?.value || '').trim();
      if (mode === 'server') {
        const url = v('url').replace(/\/+$/, ''), key = v('key');
        if (!/^https:\/\/.+/.test(url)) return say('Confira o Project URL (começa com https://).');
        if (key.length < 20) return say('Confira a chave anon public.');
        localStorage.setItem(SB_KEY, JSON.stringify({ url, key }));
        btn.disabled = true; btn.textContent = 'Aguarde…';
        await initSync();
        if (sync.state === 'error') { btn.disabled = false; btn.textContent = submit; return say('Não foi possível conectar. Confira os dados.'); }
        return sync.user ? hideAuth() : showAuth('login', { msg: 'Servidor conectado. Agora entre ou crie sua conta.', ok: true });
      }
      const mail = v('email');
      if (!/^\S+@\S+\.\S+$/.test(mail)) return say('Digite um e-mail válido.');
      if (mode === 'signup') {
        if (!v('name')) return say('Digite seu nome.');
        if (form.password.value.length < 8) return say('A senha precisa ter pelo menos 8 caracteres.');
        if (form.password.value !== form.password2.value) return say('As senhas não são iguais.');
      } else if (mode === 'login' && !form.password.value) return say('Digite sua senha.');
      btn.disabled = true; btn.textContent = 'Aguarde…';
      const back = location.origin + location.pathname;
      try {
        if (mode === 'login') {
          const { error } = await sync.client.auth.signInWithPassword({ email: mail, password: form.password.value });
          if (error) throw error;
          localStorage.removeItem(SKIP_KEY);
          hideAuth();
          toast('Bem-vindo! Sincronizando suas notas…');
        } else if (mode === 'signup') {
          const { data, error } = await sync.client.auth.signUp({ email: mail, password: form.password.value, options: { data: { name: v('name') }, emailRedirectTo: back } });
          if (error) throw error;
          if (data.user && Array.isArray(data.user.identities) && !data.user.identities.length) throw new Error('already registered');
          localStorage.removeItem(SKIP_KEY);
          if (data.session) { hideAuth(); toast('Conta criada! Suas notas estão indo para a nuvem.'); }
          else showAuth('login', { email: mail, ok: true, msg: 'Conta criada! Abra o e-mail de confirmação, toque no link e depois entre aqui.' });
          return;
        } else {
          const { error } = await sync.client.auth.resetPasswordForEmail(mail, { redirectTo: back });
          if (error) throw error;
          return showAuth('login', { email: mail, ok: true, msg: 'Se existir uma conta com esse e-mail, o link chega em instantes.' });
        }
      } catch (err) {
        say(traduz(err.message));
      }
      if (btn.isConnected) { btn.disabled = false; btn.textContent = submit; }
    };
  }

  function openServerSetup() {
    closeModal();
    showAuth('server');
  }

  function htmlToMd(html) {
    const d = document.createElement('div');
    d.innerHTML = html || '';
    const walk = (n) => Array.from(n.childNodes).map((c) => {
      if (c.nodeType === 3) return c.textContent;
      const inner = walk(c);
      switch (c.tagName) {
        case 'B': case 'STRONG': return `**${inner}**`;
        case 'I': case 'EM': return `*${inner}*`;
        case 'S': case 'STRIKE': case 'DEL': return `~~${inner}~~`;
        case 'CODE': return '`' + inner + '`';
        case 'MARK': return `==${inner}==`;
        case 'A': return `[${inner}](${c.getAttribute('href') || ''})`;
        case 'BR': return '\n';
        default: return inner;
      }
    }).join('');
    return walk(d);
  }

  function pageToMd(id) {
    const p = db.pages[id];
    let n = 0;
    const lines = [`# ${p.icon ? p.icon + ' ' : ''}${titleOf(p)}`, ''];
    for (const b of p.blocks) {
      const t = htmlToMd(b.html);
      if (b.type !== 'number') n = 0;
      switch (b.type) {
        case 'h1': lines.push(`## ${t}`); break;
        case 'h2': lines.push(`### ${t}`); break;
        case 'h3': lines.push(`#### ${t}`); break;
        case 'todo': lines.push(`- [${b.checked ? 'x' : ' '}] ${t}`); break;
        case 'bullet': lines.push(`- ${t}`); break;
        case 'number': lines.push(`${++n}. ${t}`); break;
        case 'quote': lines.push(`> ${t}`); break;
        case 'callout': lines.push(`> ${b.icon || '💡'} ${t}`); break;
        case 'toggle': lines.push(`<details><summary>${t}</summary>\n\n${htmlToMd(b.body)}\n</details>`); break;
        case 'code': lines.push('```\n' + (b.html || '') + '\n```'); break;
        case 'divider': lines.push('---'); break;
        case 'page': lines.push(`📄 ${titleOf(db.pages[b.pageId])}`); break;
        case 'image': lines.push(`![${plain(b.caption)}](imagem)`); break;
        default: lines.push(t);
      }
      if (!['bullet', 'number', 'todo'].includes(b.type)) lines.push('');
    }
    return lines.join('\n').replace(/\n{3,}/g, '\n\n');
  }
  function exportMarkdown(id) {
    flush();
    const name = (titleOf(db.pages[id]).replace(/[\\/:*?"<>|]+/g, '-').slice(0, 60) || 'pagina') + '.md';
    shareOrDownload(name, pageToMd(id), 'text/markdown');
  }

  // ============ tema ============
  function applyTheme() {
    const t = db.settings.theme || 'auto';
    const dark = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    $$('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', dark ? '#191919' : '#ffffff'));
  }
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyTheme);

  // ============ botões gerais ============
  $('#sbOpen').addEventListener('click', () => { document.activeElement?.blur(); document.body.classList.add('sb-open'); });
  $('#sbClose').addEventListener('click', () => document.body.classList.remove('sb-open'));
  $('#scrim').addEventListener('click', () => document.body.classList.remove('sb-open'));
  const fromSidebar = (fn) => () => { document.body.classList.remove('sb-open'); fn(); };
  $('#btnSearch').addEventListener('click', fromSidebar(openSearch));
  $('#btnSettings').addEventListener('click', fromSidebar(openSettings));
  $('#btnTrash').addEventListener('click', fromSidebar(openTrash));
  $('#btnReminders').addEventListener('click', fromSidebar(openReminders));
  $('#btnNewPage').addEventListener('click', () => newPage(null));
  $('#btnNewPageTop').addEventListener('click', () => newPage(null));
  $('#btnFirstPage').addEventListener('click', () => newPage(null));
  $('#btnMore').addEventListener('click', () => currentId && pageMenu(currentId));
  $('#btnFav').addEventListener('click', () => {
    const p = db.pages[currentId];
    if (!p) return;
    p.favorite = !p.favorite;
    persist();
    renderHead();
    renderSidebar();
  });

  // menu lateral que acompanha o dedo (deslizar da borda esquerda abre; para a esquerda fecha)
  const sidebar = $('#sidebar'), scrim = $('#scrim');
  let sw = null;
  document.addEventListener('touchstart', (e) => {
    if (!isMobile() || e.touches.length > 1 || !sheet.hidden || !modal.hidden) { sw = null; return; }
    const t = e.touches[0];
    const open = document.body.classList.contains('sb-open');
    if ((!open && t.clientX < 22) || (open && (sidebar.contains(e.target) || e.target === scrim))) {
      sw = { x: t.clientX, y: t.clientY, open, w: sidebar.offsetWidth, active: false, t: Date.now() };
    } else sw = null;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!sw) return;
    const t = e.touches[0];
    const dx = t.clientX - sw.x, dy = t.clientY - sw.y;
    if (!sw.active) {
      if (Math.abs(dx) < 8 || Math.abs(dy) > Math.abs(dx)) { if (Math.abs(dy) > 10) sw = null; return; }
      sw.active = true;
      document.body.classList.add('sb-drag');
      document.activeElement?.blur?.();
    }
    const x = Math.max(-sw.w, Math.min(0, (sw.open ? 0 : -sw.w) + dx));
    sw.x1 = x;
    sidebar.style.transform = `translateX(${x}px)`;
    scrim.style.opacity = String(1 + x / sw.w);
    if (e.cancelable) e.preventDefault();
  }, { passive: false });
  const endSwipe = (e) => {
    if (!sw) return;
    const s0 = sw; sw = null;
    if (!s0.active) return;
    document.body.classList.remove('sb-drag');
    sidebar.style.transform = ''; scrim.style.opacity = '';
    const t = e.changedTouches?.[0];
    const v = t ? (t.clientX - s0.x) / Math.max(1, Date.now() - s0.t) : 0; // px/ms
    const openNow = v > 0.4 ? true : v < -0.4 ? false : (s0.x1 ?? -s0.w) > (s0.open ? -s0.w * 0.35 : -s0.w * 0.65);
    document.body.classList.toggle('sb-open', openNow);
  };
  document.addEventListener('touchend', endSwipe, { passive: true });
  document.addEventListener('touchcancel', endSwipe, { passive: true });

  // folhas de opções fecham arrastando para baixo
  let sd = null;
  sheet.addEventListener('touchstart', (e) => {
    const panel = $('.sheet-panel', sheet);
    if (panel.scrollTop > 0) { sd = null; return; }
    sd = { y: e.touches[0].clientY, panel, dy: 0, t: Date.now() };
  }, { passive: true });
  sheet.addEventListener('touchmove', (e) => {
    if (!sd) return;
    sd.dy = Math.max(0, e.touches[0].clientY - sd.y);
    if (sd.dy > 4) {
      sd.panel.style.transition = 'none';
      sd.panel.style.transform = `translateY(${sd.dy}px)`;
      if (e.cancelable) e.preventDefault();
    }
  }, { passive: false });
  sheet.addEventListener('touchend', () => {
    if (!sd) return;
    const { panel, dy, t } = sd; sd = null;
    panel.style.transition = '';
    if (dy > 110 || (dy > 30 && dy / (Date.now() - t) > 0.6)) {
      panel.style.transform = 'translateY(100%)';
      setTimeout(() => { closeSheet(); panel.style.transform = ''; }, 160);
    } else panel.style.transform = '';
  });

  // barra inferior
  noBlur($('#bnav'), (e) => {
    const k = e.target.closest('button')?.dataset.nav;
    if (k === 'pages') document.body.classList.add('sb-open');
    else if (k === 'search') openSearch();
    else if (k === 'add') {
      if (!currentId) { newPage(null); return; }
      // sem bloco em foco: adiciona no fim da página
      blockPicker(lastFocusedBlock && lastFocusedBlock.isConnected ? lastFocusedBlock : editor.lastElementChild);
    } else if (k === 'newpage') newPage(null);
    else if (k === 'account') openSettings();
  });
  $('#syncBadge').addEventListener('click', () => { document.body.classList.remove('sb-open'); openAccount(); });

  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSearch(); }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'p' && e.shiftKey) { e.preventDefault(); newPage(null); }
    if (e.key === 'Escape') { closeSheet(); if (!modal.hidden) closeModal(); }
  });
  document.addEventListener('click', (e) => {
    if (slash.open && !slashBox.contains(e.target) && !kbar.contains(e.target)) closeSlash();
  });
  window.addEventListener('hashchange', () => openFromHash(location.hash.slice(1)));
  function openFromHash(h) {
    const [pid, bid] = decodeURIComponent(h || '').split(':');
    if (!alive(pid)) return false;
    if (bid) goToBlock(pid, bid);
    else if (pid !== currentId) openPage(pid);
    return true;
  }
  navigator.serviceWorker?.addEventListener('message', (e) => {
    if (e.data?.type === 'open') openFromHash(new URL(e.data.url).hash.slice(1));
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
  window.addEventListener('pagehide', flush);
  // outra aba/janela alterou os dados
  if (bc) bc.onmessage = async () => {
    if (editingNow()) return;
    try {
      const d = await idb.get('kv', 'db');
      if (!d) return;
      db = normalize(d);
      resetSigs();
      if (!alive(currentId)) currentId = db.root.find(alive) || null;
      render();
    } catch {}
  };
  window.addEventListener('online', () => syncNow());
  window.addEventListener('offline', () => sync.user && setSyncState('offline'));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { syncSoon(300); checkReminders(); } });
  setInterval(() => { if (!document.hidden) syncNow(); }, 60000);

  // ============ início ============
  (async () => {
    await load();
    applyTheme();
    const [hashPage, hashBlock] = decodeURIComponent(location.hash.slice(1)).split(':');
    const start = alive(hashPage) ? hashPage : alive(db.settings.last) ? db.settings.last : db.root.find(alive);
    openPage(start || null);
    if (hashBlock && start === hashPage) goToBlock(hashPage, hashBlock);
    document.body.classList.add('ready');
    checkReminders();
    setInterval(checkReminders, 15000);
    const askLogin = !localStorage.getItem(SKIP_KEY);
    await initSync();
    if (askLogin && !sync.user) showAuth('login');
  })();

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
