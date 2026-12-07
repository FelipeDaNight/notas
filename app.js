/* Notas — editor de páginas em blocos, offline, feito para o iPhone (PWA).
   Tudo fica salvo no próprio aparelho (localStorage). */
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

  // ============ dados ============
  let db = null;
  let currentId = null;
  let saveTimer = null;

  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const d = JSON.parse(raw);
        d.pages ||= {}; d.root ||= []; d.settings ||= {};
        d.settings.expanded ||= {};
        return d;
      }
    } catch (e) { console.error(e); }
    return seed();
  }

  function persist() {
    try {
      localStorage.setItem(KEY, JSON.stringify(db));
    } catch (e) {
      toast('Sem espaço para salvar. Remova imagens grandes ou exporte um backup.');
    }
  }

  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 350);
  }

  function flush() {
    clearTimeout(saveTimer);
    if (currentId && db.pages[currentId]) {
      const p = db.pages[currentId];
      p.blocks = collectBlocks();
      p.updated = Date.now();
    }
    persist();
  }

  function mkPage(parent = null, title = '', icon = '') {
    const id = uid();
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

  const B = (type, html = '', extra = {}) => ({ id: uid(), type, html, ...extra });

  function seed() {
    db = { pages: {}, root: [], settings: { theme: 'auto', expanded: {} } };
    const welcome = mkPage(null, 'Bem-vindo ao Notas', '👋');
    const tasks = mkPage(welcome, 'Minhas tarefas', '✅');
    db.pages[tasks].blocks = [
      B('todo', 'Instalar o app na tela de início', { checked: true }),
      B('todo', 'Criar minha primeira página'),
      B('todo', 'Experimentar o comando <code>/</code>'),
    ];
    db.pages[welcome].blocks = [
      B('callout', 'Tudo aqui fica salvo <b>no seu aparelho</b> e funciona offline.', { icon: '💡' }),
      B('h2', 'Primeiros passos'),
      B('p', 'Digite <code>/</code> em qualquer linha para inserir títulos, listas, tarefas, citações, código, imagens e subpáginas.'),
      B('p', 'Atalhos de digitação: <code>#</code> título, <code>-</code> lista, <code>1.</code> numerada, <code>[]</code> tarefa, <code>&gt;</code> alternável, <code>"</code> citação, <code>---</code> divisória, <code>```</code> código.'),
      B('bullet', 'Toque no <b>⋮⋮</b> à esquerda de um bloco para transformar, mover, colorir ou apagar.'),
      B('bullet', 'Arraste o <b>⋮⋮</b> para reordenar blocos.'),
      B('bullet', 'Selecione um texto para aplicar <b>negrito</b>, <i>itálico</i>, <mark>destaque</mark> ou link.'),
      B('toggle', 'Como instalar no iPhone', {
        open: false,
        body: 'No Safari, toque em Compartilhar → “Adicionar à Tela de Início”. O app abre em tela cheia e funciona sem internet.',
      }),
      B('page', '', { pageId: tasks }),
      B('divider'),
      B('quote', 'Faça backups em Ajustes → Exportar. Seus dados não saem do aparelho.'),
    ];
    db.settings.expanded[welcome] = true;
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
    p: isTouch() ? 'Toque em ＋ ou digite “/” para comandos' : 'Digite “/” para comandos',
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
  const TURN_INTO = COMMANDS.filter((c) => TEXT_TYPES.has(c.type));

  // ============ DOM dos blocos ============
  const editor = $('#editor');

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
        img.src = b.src || '';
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
    if (type === 'image') { b.src = $('img', el).getAttribute('src'); b.caption = sanitize($('.caption', el).innerHTML); }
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
    const nb = { id: old.id, type, html: TEXT_TYPES.has(old.type) ? old.html : '', color: old.color };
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
    blockOf(e.target)?.classList.add('focus');
    updateKbar();
  });
  editor.addEventListener('focusout', () => setTimeout(() => {
    if (!editor.contains(document.activeElement)) $$('.block.focus', editor).forEach((b) => b.classList.remove('focus'));
    updateKbar();
  }, 60));

  editor.addEventListener('click', (e) => {
    const el = blockOf(e.target);
    if (!el) return;
    if (e.target.closest('.check')) {
      el.dataset.checked = el.dataset.checked === '1' ? '0' : '1';
      scheduleSave();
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
    const c = contentOf(el);
    const empty = c && !plain(c.innerHTML) && !c.querySelector('img');
    if (cmd.type === 'page') {
      const pid = mkPage(currentId);
      const b = B('page', '', { pageId: pid });
      if (empty) { const nel = blockEl(b); el.replaceWith(nel); } else insertAfter(el, b, false);
      flush();
      renderSidebar();
      openPage(pid, { focusTitle: true });
      return;
    }
    if (cmd.type === 'image') {
      pickImage(el, empty);
      return;
    }
    if (cmd.type === 'divider') {
      const target = empty ? changeType(el, 'divider', { focus: false }) : insertAfter(el, B('divider'), false);
      insertAfter(target, B('p'));
      return;
    }
    if (empty) changeType(el, cmd.type);
    else {
      const nb = B(cmd.type);
      if (cmd.type === 'toggle') { nb.open = true; nb.body = ''; }
      if (cmd.type === 'callout') nb.icon = '💡';
      insertAfter(el, nb);
    }
  }

  // ============ imagens ============
  let imgTarget = null, imgReplace = false;
  function pickImage(el, replace) {
    imgTarget = el; imgReplace = replace;
    const inp = $('#fileImg');
    inp.value = '';
    inp.click();
  }
  $('#fileImg').addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    if (f) addImageFile(f, imgTarget, imgReplace);
  });
  async function addImageFile(file, ref, replace = false) {
    try {
      const src = await compressImage(file);
      const b = B('image', '', { src, caption: '' });
      if (replace && ref) {
        const nel = blockEl(b);
        ref.replaceWith(nel);
        insertAfter(nel, B('p'), false);
      } else {
        const nel = insertAfter(ref || editor.lastElementChild, b, false);
        if (!nel.nextElementSibling) insertAfter(nel, B('p'), false);
      }
      scheduleSave();
    } catch (err) {
      toast('Não foi possível carregar a imagem.');
    }
  }
  function compressImage(file, max = 1400, q = 0.82) {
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
        res(cv.toDataURL('image/jpeg', q));
      };
      img.onerror = rej;
      img.src = url;
    });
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
      { ic: '＋', label: 'Inserir bloco abaixo', run: () => { const n = insertAfter(el, B('p')); openSlash(n, 'insert'); } },
    );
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

  function turnIntoMenu(el) {
    openSheet('Transformar em', TURN_INTO.map((c) => ({ ic: c.ic, label: c.name, run: () => changeType(el, c.type, { focus: !isTouch() }) })));
  }

  // ============ barra do teclado (iPhone) ============
  const kbar = $('#kbar');
  function activeBlock() { return blockOf(document.activeElement); }
  function updateKbar() {
    const a = document.activeElement;
    const show = isTouch() && a && editor.contains(a) && a.isContentEditable;
    kbar.hidden = !show;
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
      case 'add': {
        const c = contentOf(el);
        if (c && document.activeElement === c && !plain(c.innerHTML)) openSlash(el, 'insert');
        else { const n = insertAfter(el, B('p')); openSlash(n, 'insert'); }
        break;
      }
      case 'todo': case 'bullet': case 'h2':
        if (TEXT_TYPES.has(el.dataset.type)) changeType(el, el.dataset.type === k ? 'p' : k);
        break;
      case 'bold': case 'italic': document.execCommand(k); break;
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
    if (titleEl.innerHTML === '<br>') titleEl.innerHTML = '';
    const p = db.pages[currentId];
    if (!p) return;
    p.title = titleEl.textContent.replace(/\n/g, ' ');
    document.title = titleOf(p) + ' · Notas';
    renderSidebar();
    renderCrumbs();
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
          p.cover = `url("${await compressImage(inp.files[0], 1600, .78)}")`;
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
    persist();
    render();
    $('#scroller').scrollTop = 0;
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
    [id, ...descendants(id)].forEach((d) => delete db.pages[d]);
    persist();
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
    cv.style.background = p.cover || '';
    cv.style.backgroundSize = 'cover';
    cv.style.backgroundPosition = 'center';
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
    renumber();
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
    const size = new Blob([localStorage.getItem(KEY) || '']).size;
    const count = Object.values(db.pages).filter((p) => !p.trashed).length;
    const body = openModal('Ajustes', `
      <div class="set-row"><div class="s-txt">Tema</div>
        <div class="seg">${[['auto', 'Auto'], ['light', 'Claro'], ['dark', 'Escuro']].map(([v, l]) => `<button type="button" data-theme="${v}" class="${t === v ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      <div class="set-row"><div class="s-txt">Backup<small>Salva todas as páginas num arquivo .json</small></div><button class="btn" data-act="export" type="button">Exportar</button></div>
      <div class="set-row"><div class="s-txt">Restaurar backup<small>Substitui os dados atuais</small></div><button class="btn" data-act="import" type="button">Importar</button></div>
      <div class="set-row"><div class="s-txt">Armazenamento<small>${count} página(s) · ${(size / 1024).toFixed(0)} KB usados neste aparelho</small></div></div>
      <div class="set-row"><div class="s-txt">Instalar no iPhone<small>Safari → Compartilhar → “Adicionar à Tela de Início”</small></div></div>
      <div class="set-row"><div class="s-txt">Apagar tudo<small>Remove todas as páginas deste aparelho</small></div><button class="btn danger" data-act="reset" type="button">Apagar</button></div>`);
    body.onclick = (e) => {
      const th = e.target.closest('[data-theme]')?.dataset.theme;
      if (th) { db.settings.theme = th; applyTheme(); persist(); $$('[data-theme]', body).forEach((b) => b.classList.toggle('on', b.dataset.theme === th)); return; }
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'export') exportJson();
      else if (act === 'import') { $('#fileJson').value = ''; $('#fileJson').click(); }
      else if (act === 'reset' && confirm('Apagar TODAS as páginas deste aparelho? Isso não pode ser desfeito.')) {
        localStorage.removeItem(KEY);
        db = seed();
        currentId = null;
        persist();
        closeModal();
        openPage(db.root[0]);
      }
    };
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

  function exportJson() {
    flush();
    const d = new Date().toISOString().slice(0, 10);
    shareOrDownload(`notas-backup-${d}.json`, JSON.stringify({ app: 'notas', version: 1, exported: Date.now(), db }, null, 1), 'application/json');
  }

  $('#fileJson').addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      const nd = data.db || data;
      if (!nd.pages || !Array.isArray(nd.root)) throw new Error('formato');
      if (!confirm('Substituir todas as páginas atuais pelo backup?')) return;
      nd.settings ||= {}; nd.settings.expanded ||= {};
      db = nd;
      currentId = null;
      persist();
      closeModal();
      applyTheme();
      openPage(db.settings.last && alive(db.settings.last) ? db.settings.last : db.root.find(alive));
      toast('Backup restaurado');
    } catch (err) {
      toast('Arquivo inválido.');
    }
  });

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

  // deslizar da borda esquerda abre o menu
  let sw = null;
  document.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    sw = (t.clientX < 24 || document.body.classList.contains('sb-open')) ? { x: t.clientX, y: t.clientY } : null;
  }, { passive: true });
  document.addEventListener('touchend', (e) => {
    if (!sw || !isMobile()) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - sw.x, dy = Math.abs(t.clientY - sw.y);
    if (dy < 60 && dx > 60) document.body.classList.add('sb-open');
    if (dy < 60 && dx < -60) document.body.classList.remove('sb-open');
    sw = null;
  }, { passive: true });

  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSearch(); }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'p' && e.shiftKey) { e.preventDefault(); newPage(null); }
    if (e.key === 'Escape') { closeSheet(); if (!modal.hidden) closeModal(); }
  });
  document.addEventListener('click', (e) => {
    if (slash.open && !slashBox.contains(e.target) && !kbar.contains(e.target)) closeSlash();
  });
  window.addEventListener('hashchange', () => {
    const id = location.hash.slice(1);
    if (id && id !== currentId && alive(id)) openPage(id);
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
  window.addEventListener('pagehide', flush);
  // outra aba alterou os dados
  window.addEventListener('storage', (e) => {
    if (e.key !== KEY || !e.newValue) return;
    db = JSON.parse(e.newValue);
    if (!alive(currentId)) currentId = db.root.find(alive) || null;
    render();
  });

  // ============ início ============
  db = load();
  applyTheme();
  persist();
  const fromHash = location.hash.slice(1);
  const start = alive(fromHash) ? fromHash : alive(db.settings.last) ? db.settings.last : db.root.find(alive);
  openPage(start || null);

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
})();
