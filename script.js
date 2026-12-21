/* FreeLLM AI Studio — منطق رابط کاربری
 * ساختار:  Utils → Icons → Storage → Api → Md (Markdown) → Ui → Chat → Settings → App
 * نکته: هیچ کلیدی در این فایل نگهداری نمی‌شود؛ همه‌ی درخواست‌ها به server.py (هم‌مبدأ) می‌روند.
 */
'use strict';

(() => {
  /* ======================================================================
   * Utils
   * ==================================================================== */
  const $ = (sel, root = document) => root.querySelector(sel);
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const nf = new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 1 });
  const nfInt = new Intl.NumberFormat('fa-IR');

  function fmtTime(ts) {
    try {
      return new Date(ts).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
    } catch { return ''; }
  }
  function fmtDuration(ms) {
    if (!Number.isFinite(ms)) return '';
    return ms < 1000 ? `${nfInt.format(Math.round(ms))} میلی‌ثانیه` : `${nf.format(ms / 1000)} ثانیه`;
  }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }
  function debounce(fn, ms) {
    let t;
    const wrapped = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
    wrapped.flush = (...a) => { clearTimeout(t); fn(...a); };
    return wrapped;
  }
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
      return ok;
    }
  }

  const Icons = {
    copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5 15V6.5A2.5 2.5 0 0 1 7.5 4H15"/></svg>',
    check: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    retry: '<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/></svg>',
    edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4z"/></svg>',
    trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>',
    bot: '<svg viewBox="0 0 24 24"><path d="M5 17l4.5-11 3.5 7 2-3.5L19 17"/></svg>',
  };

  /* ======================================================================
   * Storage (localStorage) — گفتگوها و تنظیمات غیرمحرمانه
   * ==================================================================== */
  const LS = {
    convs: 'fllm.conversations.v1',
    settings: 'fllm.settings.v1',
    active: 'fllm.active.v1',
  };
  const DEFAULT_SETTINGS = {
    model: 'auto',
    systemPrompt: '',
    language: 'auto',
    temperature: '',
    maxHistory: 20,
    stream: true,
  };
  const LANG_INSTRUCTION = {
    fa: 'Always respond in Persian (Farsi).',
    en: 'Always respond in English.',
    ar: 'Always respond in Arabic.',
    tr: 'Always respond in Turkish.',
    de: 'Always respond in German.',
    fr: 'Always respond in French.',
    es: 'Always respond in Spanish.',
  };
  const DEFAULT_TITLE = 'گفتگوی جدید';

  const Storage = {
    read(key, fallback) {
      try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
      } catch { return fallback; }
    },
    write(key, value) {
      try { localStorage.setItem(key, JSON.stringify(value)); return true; }
      catch (e) {
        Ui.toast('ذخیره‌سازی در مرورگر ممکن نشد (حافظه پر است؟).', 'bad');
        return false;
      }
    },
    remove(key) { try { localStorage.removeItem(key); } catch { /* ignore */ } },
  };

  /* ======================================================================
   * State
   * ==================================================================== */
  const state = {
    convs: [],
    activeId: null,
    settings: { ...DEFAULT_SETTINGS },
    models: [],
    sending: false,
    abort: null,
    autoScroll: true,
    search: '',
    health: null,
  };

  const activeConv = () => state.convs.find((c) => c.id === state.activeId) || null;
  const saveConvs = debounce(() => Storage.write(LS.convs, state.convs), 600);
  const saveConvsNow = () => saveConvs.flush();
  const saveSettings = () => Storage.write(LS.settings, state.settings);
  const saveActive = () => (state.activeId ? Storage.write(LS.active, state.activeId) : Storage.remove(LS.active));

  /* ======================================================================
   * Api — تمام ارتباط‌ها با server.py
   * ==================================================================== */
  class ApiError extends Error {
    constructor(message, { status = 0, hint = '', detail = '', source = '' } = {}) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
      this.hint = hint;
      this.detail = detail;
      this.source = source;
    }
  }

  function errorFromPayload(data, status, fallbackText = '') {
    const e = data && typeof data === 'object' ? (data.error ?? data) : null;
    if (e && typeof e === 'object') {
      return new ApiError(String(e.message || e.detail || fallbackText || `خطای ${status}`), {
        status: e.status || status, hint: e.hint || '', detail: e.detail || '', source: e.source || '',
      });
    }
    if (typeof e === 'string') return new ApiError(e, { status });
    return new ApiError(fallbackText || `خطای HTTP ${status}`, { status });
  }

  function networkError(err) {
    return new ApiError('ارتباط با سرور سایت برقرار نشد.', {
      hint: 'اتصال اینترنت و در دسترس بودن سایت را بررسی کنید.',
      detail: String(err && err.message ? err.message : err),
      source: 'browser',
    });
  }

  const API_STORAGE = { url: 'hamid_api_base_url', key: 'hamid_api_key', timeout: 'hamid_api_timeout' };
  function localApiConfig() {
    return {
      api_base_url: localStorage.getItem(API_STORAGE.url) || '',
      api_key: localStorage.getItem(API_STORAGE.key) || '',
      timeout_seconds: Number(localStorage.getItem(API_STORAGE.timeout) || 120),
    };
  }
  function saveLocalApiConfig(cfg) {
    localStorage.setItem(API_STORAGE.url, String(cfg.api_base_url || '').trim());
    localStorage.setItem(API_STORAGE.key, String(cfg.api_key || '').trim());
    localStorage.setItem(API_STORAGE.timeout, String(cfg.timeout_seconds || 120));
  }
  async function apiJson(path, payload = {}, signal) {
    let res;
    const body = { ...localApiConfig(), ...payload };
    try {
      res = await fetch(path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal,
      });
    } catch (e) { throw networkError(e); }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* not json */ }
    if (!res.ok) throw errorFromPayload(data, res.status, text.slice(0, 300));
    return data;
  }

  const Api = {
    getConfig: async () => {
      const c = localApiConfig();
      return { ...c, has_key: !!c.api_key, key_count: c.api_key ? 1 : 0, key_hints: c.api_key ? ['••••' + c.api_key.slice(-4)] : [] };
    },
    saveConfig: async (body) => {
      const current = localApiConfig();
      const next = {
        api_base_url: body.api_base_url !== undefined ? body.api_base_url : current.api_base_url,
        api_key: body.api_key !== undefined ? body.api_key : (body.clear_key ? '' : current.api_key),
        timeout_seconds: body.timeout_seconds !== undefined ? body.timeout_seconds : current.timeout_seconds,
      };
      saveLocalApiConfig(next);
      return Api.getConfig();
    },
    health: () => apiJson('/api/health'),
    async models() {
      const data = await apiJson('/api/models');
      const list = Array.isArray(data) ? data : (data && (data.data || data.models)) || [];
      const ids = list.map((m) => (typeof m === 'string' ? m : m && (m.id || m.name))).filter(Boolean);
      return [...new Set(ids)];
    },
    chat(payload, signal) {
      return fetch('/api/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...localApiConfig(), ...payload }), signal,
      });
    },
  };

  /* ======================================================================
   * Md — رندر Markdown ایمن (ابتدا escape، سپس تبدیل)
   * ==================================================================== */
  const Md = (() => {
    const HASH_LANGS = new Set(['python', 'py', 'sh', 'bash', 'shell', 'zsh', 'yaml', 'yml', 'ruby', 'rb', 'toml', 'ini', 'powershell', 'ps1', 'dockerfile', 'makefile', 'r', 'perl', 'conf', 'env']);
    const KW = 'abstract|and|as|async|await|break|case|catch|class|const|continue|def|default|del|do|elif|else|enum|except|export|extends|False|final|finally|for|from|fn|func|function|if|impl|implements|import|in|interface|is|lambda|let|match|mut|new|None|not|null|or|package|pass|private|protected|pub|public|raise|return|self|static|struct|super|switch|this|throw|True|true|false|try|type|typeof|undefined|use|var|void|while|with|yield|int|float|double|string|bool|char|long|SELECT|FROM|WHERE|INSERT|INTO|UPDATE|DELETE|JOIN|CREATE|TABLE|ORDER|BY|GROUP|LIMIT|VALUES|AND|OR|NOT|NULL|AS|ON';
    const STR = String.raw`"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\x60(?:\\.|[^\x60\\])*\x60`;

    function highlight(code, lang) {
      lang = (lang || '').toLowerCase();
      let comment;
      if (HASH_LANGS.has(lang)) comment = String.raw`#[^\n]*`;
      else if (lang === 'sql') comment = String.raw`--[^\n]*|\/\*[\s\S]*?\*\/`;
      else if (lang === 'html' || lang === 'xml') comment = String.raw`<!--[\s\S]*?-->`;
      else if (lang === 'css') comment = String.raw`\/\*[\s\S]*?\*\/`;
      else comment = String.raw`\/\/[^\n]*|\/\*[\s\S]*?\*\/`;
      if (code.length > 60000) return esc(code);
      const re = new RegExp(`(${comment})|(${STR})|\\b(\\d+(?:\\.\\d+)?)\\b|\\b(${KW})\\b`, 'g');
      let out = '', last = 0, m;
      while ((m = re.exec(code))) {
        if (m[0].length === 0) { re.lastIndex++; continue; }
        if (m.index > last) out += esc(code.slice(last, m.index));
        const cls = m[1] !== undefined ? 'c' : m[2] !== undefined ? 's' : m[3] !== undefined ? 'n' : 'k';
        out += `<span class="tk-${cls}">${esc(m[0])}</span>`;
        last = re.lastIndex;
      }
      return out + esc(code.slice(last));
    }

    function inline(text) {
      const codes = [];
      text = text.replace(/`([^`\n]+)`/g, (_, c) => { codes.push(c); return `\u0001${codes.length - 1}\u0001`; });
      text = esc(text);
      text = text.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
      text = text.replace(/\*\*([^\n]+?)\*\*/g, '<strong>$1</strong>');
      text = text.replace(/(^|[^*\w])\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\*)/g, '$1<em>$2</em>');
      text = text.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
      return text.replace(/\u0001(\d+)\u0001/g, (_, i) => `<code>${esc(codes[+i])}</code>`);
    }

    const RE = {
      placeholder: /^\u0000(\d+)\u0000$/,
      heading: /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/,
      hr: /^\s{0,3}([-*_])(\s*\1){2,}\s*$/,
      quote: /^\s{0,3}>\s?(.*)$/,
      item: /^(\s*)([-*+]|(\d+)[.)])\s+(.*)$/,
      tableSep: /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/,
    };

    const isTableStart = (lines, i) => lines[i].includes('|') && i + 1 < lines.length && RE.tableSep.test(lines[i + 1]) && lines[i + 1].includes('-');
    const isBlockStart = (lines, i) => {
      const l = lines[i];
      return RE.placeholder.test(l.trim()) || RE.heading.test(l) || RE.hr.test(l) || RE.quote.test(l) || RE.item.test(l) || isTableStart(lines, i);
    };

    function codeBlock(b) {
      return `<div class="code-block"><div class="code-head"><span>${esc(b.lang || 'code')}</span><button type="button" class="copy-code">کپی</button></div><pre dir="ltr"><code>${highlight(b.code, b.lang)}</code></pre></div>`;
    }

    function renderList(items) {
      let html = '';
      const stack = [];
      const tag = (s) => (s.ordered ? 'ol' : 'ul');
      for (const it of items) {
        while (stack.length && it.indent < stack[stack.length - 1].indent) html += `</li></${tag(stack.pop())}>`;
        const top = stack[stack.length - 1];
        if (!top || it.indent > top.indent) {
          const start = it.ordered && it.num !== 1 ? ` start="${it.num}"` : '';
          html += `<${it.ordered ? 'ol' : 'ul'}${start}>`;
          stack.push({ indent: it.indent, ordered: it.ordered });
        } else {
          html += '</li>';
        }
        html += `<li>${inline(it.text)}`;
      }
      while (stack.length) html += `</li></${tag(stack.pop())}>`;
      return html;
    }

    const splitRow = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

    function render(src, { cursor = false } = {}) {
      const blocks = [];
      src = String(src).replace(/\r\n?/g, '\n');
      src = src.replace(/(^|\n)[ \t]*```([^\n`]*)\n([\s\S]*?)(?:\n[ \t]*```[ \t]*(?=\n|$)|$)/g, (m, pre, info, code) => {
        blocks.push({ lang: info.trim().split(/\s+/)[0] || '', code });
        return `${pre}\u0000${blocks.length - 1}\u0000`;
      });

      const lines = src.split('\n');
      const out = [];
      let i = 0;
      while (i < lines.length) {
        const line = lines[i];
        if (!line.trim()) { i++; continue; }
        let m;

        if ((m = line.trim().match(RE.placeholder))) { out.push(codeBlock(blocks[+m[1]])); i++; continue; }
        if ((m = line.match(RE.heading))) {
          const n = Math.min(m[1].length, 4);
          out.push(`<h${n}>${inline(m[2])}</h${n}>`); i++; continue;
        }
        if (RE.hr.test(line)) { out.push('<hr>'); i++; continue; }

        if (RE.quote.test(line)) {
          const q = [];
          while (i < lines.length && RE.quote.test(lines[i])) { q.push(lines[i].match(RE.quote)[1]); i++; }
          out.push(`<blockquote>${inline(q.join('\n')).replace(/\n/g, '<br>')}</blockquote>`);
          continue;
        }

        if (isTableStart(lines, i)) {
          const head = splitRow(lines[i]);
          i += 2;
          const rows = [];
          while (i < lines.length && lines[i].trim() && lines[i].includes('|')) { rows.push(splitRow(lines[i])); i++; }
          out.push('<div class="table-wrap"><table><thead><tr>' + head.map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>'
            + rows.map((r) => '<tr>' + head.map((_, k) => `<td>${inline(r[k] || '')}</td>`).join('') + '</tr>').join('') + '</tbody></table></div>');
          continue;
        }

        if (RE.item.test(line)) {
          const items = [];
          while (i < lines.length) {
            const l = lines[i];
            const im = l.match(RE.item);
            if (im) {
              items.push({ indent: im[1].replace(/\t/g, '    ').length, ordered: !!im[3], num: im[3] ? +im[3] : 1, text: im[4] });
              i++;
            } else if (!l.trim()) {
              let j = i;
              while (j < lines.length && !lines[j].trim()) j++;
              if (j < lines.length && RE.item.test(lines[j]) && j - i <= 1) i = j; else break;
            } else if (/^\s+\S/.test(l) && !isBlockStart(lines, i) && items.length) {
              items[items.length - 1].text += ' ' + l.trim(); i++;
            } else break;
          }
          out.push(renderList(items));
          continue;
        }

        const para = [line];
        i++;
        while (i < lines.length && lines[i].trim() && !isBlockStart(lines, i)) { para.push(lines[i]); i++; }
        out.push(`<p>${inline(para.join('\n')).replace(/\n/g, '<br>')}</p>`);
      }

      let html = out.join('');
      if (cursor) {
        const c = '<span class="cursor"></span>';
        html = /<\/(p|li|h\d)>$/.test(html) ? html.replace(/(<\/(?:p|li|h\d)>)$/, c + '$1') : html + c;
      }
      return html;
    }

    return { render, highlight };
  })();

  /* ======================================================================
   * Ui
   * ==================================================================== */
  const els = {};
  const SUGGESTIONS = [
    { emoji: '💡', title: 'ایده‌پردازی', prompt: 'پنج ایده‌ی خلاقانه برای یک پروژه‌ی کوچک برنامه‌نویسی پیشنهاد بده و برای هر کدام یک خط توضیح بنویس.' },
    { emoji: '🧑‍💻', title: 'کدنویسی', prompt: 'یک تابع پایتون بنویس که یک فایل CSV را بخواند و میانگین هر ستون عددی را چاپ کند.' },
    { emoji: '✍️', title: 'نوشتن', prompt: 'یک ایمیل رسمی و کوتاه برای درخواست مرخصی سه‌روزه به مدیرم بنویس.' },
    { emoji: '🌍', title: 'ترجمه', prompt: 'این جمله را به انگلیسی و آلمانی ترجمه کن: «امروز هوا عالی است و می‌خواهم پیاده‌روی کنم.»' },
    { emoji: '📚', title: 'یادگیری', prompt: 'تفاوت پروسس (Process) و ترد (Thread) را با یک مثال ساده توضیح بده.' },
    { emoji: '🧮', title: 'حل مسئله', prompt: 'گام‌به‌گام ثابت کن مجموع زوایای داخلی هر مثلث ۱۸۰ درجه است.' },
  ];

  const Ui = {
    cacheEls() {
      [
        'app', 'sidebar', 'backdrop', 'menuBtn', 'closeSidebarBtn', 'newChatBtn', 'searchInput', 'convList',
        'settingsBtn', 'settingsTopBtn', 'clearAllBtn', 'modelSelect', 'refreshModelsBtn', 'statusPill', 'statusText',
        'chatArea', 'welcome', 'suggestions', 'messages', 'composer', 'input', 'sendBtn', 'scrollBottomBtn', 'toasts',
        'settingsDialog', 'settingsForm', 'confirmDialog',
      ].forEach((id) => { els[id] = document.getElementById(id); });
    },

    toast(text, kind = '', ms = 3200) {
      const t = document.createElement('div');
      t.className = `toast ${kind}`;
      t.textContent = text;
      els.toasts.appendChild(t);
      setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 320); }, ms);
    },

    confirm(title, text, okLabel = 'تأیید') {
      return new Promise((resolve) => {
        const d = els.confirmDialog;
        $('#confirmTitle').textContent = title;
        $('#confirmText').textContent = text;
        const yes = $('#confirmYes'), no = $('#confirmNo');
        yes.textContent = okLabel;
        let result = false;
        const onYes = () => { result = true; d.close(); };
        const onNo = () => d.close();
        const onBackdrop = (e) => { if (e.target === d) d.close(); };
        const onClose = () => {
          yes.removeEventListener('click', onYes); no.removeEventListener('click', onNo);
          d.removeEventListener('click', onBackdrop); d.removeEventListener('close', onClose);
          resolve(result);
        };
        yes.addEventListener('click', onYes); no.addEventListener('click', onNo);
        d.addEventListener('click', onBackdrop); d.addEventListener('close', onClose);
        d.showModal();
        no.focus();
      });
    },

    setStatus(kind, text, title) {
      els.statusPill.className = `status ${kind}`;
      els.statusText.textContent = text;
      els.statusPill.title = title || text;
    },

    openSidebar(open) { els.app.classList.toggle('sidebar-open', open); },

    /* ---- فهرست گفتگوها ---- */
    renderConvList() {
      const q = state.search.trim().toLowerCase();
      const list = state.convs
        .filter((c) => !q || c.title.toLowerCase().includes(q) || c.messages.some((m) => (m.content || '').toLowerCase().includes(q)))
        .sort((a, b) => b.updatedAt - a.updatedAt);

      els.convList.textContent = '';
      if (!list.length) {
        const empty = document.createElement('div');
        empty.className = 'conv-empty';
        empty.textContent = q ? 'نتیجه‌ای پیدا نشد.' : 'هنوز گفتگویی نداری.';
        els.convList.appendChild(empty);
        return;
      }

      const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
      const day = 86400000;
      const groupOf = (ts) => {
        if (ts >= startOfDay.getTime()) return 'امروز';
        if (ts >= startOfDay.getTime() - day) return 'دیروز';
        if (ts >= startOfDay.getTime() - 7 * day) return '۷ روز اخیر';
        return 'قدیمی‌تر';
      };

      let lastGroup = '';
      for (const c of list) {
        const g = groupOf(c.updatedAt);
        if (g !== lastGroup) {
          const gl = document.createElement('div');
          gl.className = 'conv-group';
          gl.textContent = g;
          els.convList.appendChild(gl);
          lastGroup = g;
        }
        els.convList.appendChild(Ui.convItem(c));
      }
    },

    convItem(c) {
      const item = document.createElement('div');
      item.className = 'conv-item' + (c.id === state.activeId ? ' active' : '');
      item.dataset.id = c.id;

      const title = document.createElement('button');
      title.type = 'button';
      title.className = 'conv-title';
      title.textContent = c.title;
      title.title = c.title;
      title.dir = 'auto';
      title.addEventListener('click', () => Chat.select(c.id));

      const actions = document.createElement('div');
      actions.className = 'conv-actions';
      const ren = document.createElement('button');
      ren.type = 'button'; ren.className = 'icon-btn'; ren.title = 'تغییر نام'; ren.setAttribute('aria-label', 'تغییر نام'); ren.innerHTML = Icons.edit;
      ren.addEventListener('click', (e) => { e.stopPropagation(); Ui.startRename(item, c); });
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'icon-btn del'; del.title = 'حذف'; del.setAttribute('aria-label', 'حذف گفتگو'); del.innerHTML = Icons.trash;
      del.addEventListener('click', (e) => { e.stopPropagation(); Chat.remove(c.id); });
      actions.append(ren, del);

      item.append(title, actions);
      return item;
    },

    startRename(item, conv) {
      item.classList.add('editing');
      const input = document.createElement('input');
      input.className = 'conv-edit';
      input.value = conv.title;
      input.maxLength = 80;
      input.dir = 'auto';
      const old = $('.conv-title', item);
      item.replaceChild(input, old);
      input.focus();
      input.select();
      let done = false;
      const finish = (commit) => {
        if (done) return;
        done = true;
        if (commit) Chat.rename(conv.id, input.value);
        else Ui.renderConvList();
      };
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); finish(true); }
        else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
      });
      input.addEventListener('blur', () => finish(true));
    },

    /* ---- پیام‌ها ---- */
    renderSuggestions() {
      els.suggestions.textContent = '';
      SUGGESTIONS.forEach((s, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'suggest';
        b.style.animationDelay = `${0.05 * i + 0.1}s`;
        b.innerHTML = `<span class="emoji">${s.emoji}</span><b>${esc(s.title)}</b><span>${esc(s.prompt)}</span>`;
        b.addEventListener('click', () => Chat.send(s.prompt));
        els.suggestions.appendChild(b);
      });
    },

    renderMessages() {
      const conv = activeConv();
      const has = !!(conv && conv.messages.length);
      els.welcome.hidden = has;
      els.messages.textContent = '';
      if (!has) { Ui.updateScrollBtn(); return; }
      const lastAssistantId = [...conv.messages].reverse().find((m) => m.role === 'assistant')?.id;
      const lastId = conv.messages[conv.messages.length - 1].id;
      for (const m of conv.messages) {
        els.messages.appendChild(Ui.messageEl(m, { canRegen: m.id === lastAssistantId && m.id === lastId }));
      }
    },

    messageEl(m, { canRegen = false } = {}) {
      const wrap = document.createElement('article');
      wrap.className = `msg ${m.role}` + (m.status === 'error' ? ' error' : '');
      wrap.dataset.id = m.id;

      const avatar = document.createElement('div');
      avatar.className = 'avatar';
      if (m.role === 'assistant') avatar.innerHTML = Icons.bot; else avatar.textContent = 'شما';

      const bubble = document.createElement('div');
      bubble.className = 'bubble';
      const inner = document.createElement('div');
      inner.className = 'bubble-in';
      const body = document.createElement('div');
      body.className = 'msg-body';
      body.dir = 'auto';
      inner.appendChild(body);
      const meta = document.createElement('div');
      meta.className = 'msg-meta';
      bubble.append(inner, meta);
      wrap.append(avatar, bubble);

      Ui.fillBody(m, body, inner);
      Ui.fillMeta(m, meta, canRegen);
      return wrap;
    },

    fillBody(m, body, inner) {
      if (m.role === 'user') { body.textContent = m.content; return; }
      if (m.status === 'error') {
        const e = m.error || {};
        let html = `<div class="err-title">خطا در دریافت پاسخ${e.status ? ` (${esc(nfInt.format(e.status).replace(/٬/g, ''))})` : ''}</div>`;
        html += `<div class="err-msg">${esc(e.message || 'خطای ناشناخته')}</div>`;
        if (e.hint) html += `<div class="err-hint">${esc(e.hint)}</div>`;
        if (e.detail) html += `<details class="err-details"><summary>جزئیات فنی</summary><pre>${esc(e.detail)}</pre></details>`;
        if (m.content) html = Md.render(m.content) + html;
        body.innerHTML = html;
        return;
      }
      if (m.status === 'pending' && !m.content) {
        body.innerHTML = '<div class="typing"><span class="dots"><i></i><i></i><i></i></span><span class="typing-text">در حال تولید پاسخ…</span></div>';
        return;
      }
      body.innerHTML = Md.render(m.content, { cursor: m.status === 'pending' });
    },

    fillMeta(m, meta, canRegen) {
      meta.textContent = '';
      const add = (node) => meta.appendChild(node);
      const span = (text, cls = '') => { const s = document.createElement('span'); s.textContent = text; if (cls) s.className = cls; return s; };
      const sep = () => span('•', 'sep');
      const btn = (label, icon, onClick) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'meta-btn'; b.innerHTML = `${icon}<span>${label}</span>`;
        b.addEventListener('click', onClick);
        return b;
      };

      if (m.status === 'pending') {
        add(span('', 'live-timer'));
        return;
      }
      add(span(fmtTime(m.time)));
      if (m.role === 'assistant') {
        if (m.duration) { add(sep()); add(span(fmtDuration(m.duration))); }
        const tag = m.routed || m.model;
        if (tag && m.status !== 'error') {
          add(sep());
          const t = span(tag, 'model-tag');
          t.title = m.routed ? `مسیر پاسخ: ${m.routed}` : `مدل: ${m.model}`;
          add(t);
        }
        if (m.status === 'stopped') { add(sep()); add(span('متوقف شد', 'stopped-tag')); }
      }
      if (m.status === 'error') {
        add(btn('تلاش مجدد', Icons.retry, () => Chat.regenerate()));
      } else if (m.content) {
        const copyBtn = btn('کپی', Icons.copy, async () => {
          const ok = await copyText(m.content);
          if (ok) {
            copyBtn.classList.add('done'); copyBtn.innerHTML = `${Icons.check}<span>کپی شد</span>`;
            setTimeout(() => { copyBtn.classList.remove('done'); copyBtn.innerHTML = `${Icons.copy}<span>کپی</span>`; }, 1600);
          } else Ui.toast('کپی انجام نشد.', 'bad');
        });
        add(copyBtn);
      }
      if (m.role === 'assistant' && canRegen && m.status !== 'error') {
        add(btn('پاسخ دوباره', Icons.retry, () => Chat.regenerate()));
      }
    },

    msgEl(id) { return els.messages.querySelector(`.msg[data-id="${id}"]`); },

    updateStreaming(m) {
      const node = Ui.msgEl(m.id);
      if (!node) return;
      Ui.fillBody(m, $('.msg-body', node), $('.bubble-in', node));
      if (state.autoScroll) Ui.scrollBottom(false);
    },

    resetScroll() {
      const c = activeConv();
      if (c && c.messages.length) Ui.scrollBottom(false); else els.chatArea.scrollTo({ top: 0, behavior: 'auto' });
    },
    scrollBottom(smooth = true) {
      els.chatArea.scrollTo({ top: els.chatArea.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    },
    nearBottom() {
      const a = els.chatArea;
      return a.scrollHeight - a.scrollTop - a.clientHeight < 120;
    },
    updateScrollBtn() {
      els.scrollBottomBtn.hidden = Ui.nearBottom() || !(activeConv() && activeConv().messages.length);
    },

    setBusy(busy) {
      state.sending = busy;
      els.sendBtn.classList.toggle('busy', busy);
      els.sendBtn.title = busy ? 'توقف پاسخ' : 'ارسال (Enter)';
      els.sendBtn.setAttribute('aria-label', busy ? 'توقف پاسخ' : 'ارسال');
      Ui.updateSendEnabled();
    },
    updateSendEnabled() {
      els.sendBtn.disabled = !state.sending && !els.input.value.trim();
    },
    autosize() {
      const t = els.input;
      t.style.height = 'auto';
      t.style.height = Math.min(t.scrollHeight, 200) + 'px';
    },

    renderModels() {
      const sel = els.modelSelect;
      const current = state.settings.model || 'auto';
      const ids = [...new Set(['auto', ...state.models])];
      if (!ids.includes(current)) ids.push(current);
      sel.textContent = '';
      for (const id of ids) {
        const o = document.createElement('option');
        o.value = id;
        o.textContent = id === 'auto' ? 'auto (خودکار)' : id;
        sel.appendChild(o);
      }
      sel.value = current;
    },
  };

  /* ======================================================================
   * Chat — منطق گفتگو
   * ==================================================================== */
  const Chat = {
    create() {
      const now = Date.now();
      const conv = { id: uid(), title: DEFAULT_TITLE, titleAuto: true, createdAt: now, updatedAt: now, messages: [] };
      state.convs.push(conv);
      return conv;
    },

    pruneEmptyExcept(keepId) {
      const before = state.convs.length;
      state.convs = state.convs.filter((c) => c.messages.length || c.id === keepId);
      return before !== state.convs.length;
    },

    newChat() {
      if (state.sending) return Ui.toast('تا پایان پاسخ صبر کن یا آن را متوقف کن.');
      const empty = state.convs.find((c) => !c.messages.length);
      const conv = empty || Chat.create();
      Chat.select(conv.id, { focus: true });
    },

    select(id, { focus = false } = {}) {
      if (state.sending && id !== state.activeId) return Ui.toast('تا پایان پاسخ صبر کن یا آن را متوقف کن.');
      state.activeId = id;
      Chat.pruneEmptyExcept(id);
      saveActive(); saveConvsNow();
      state.autoScroll = true;
      Ui.renderConvList();
      Ui.renderMessages();
      Ui.resetScroll();
      Ui.openSidebar(false);
      if (focus) els.input.focus();
    },

    rename(id, title) {
      const c = state.convs.find((x) => x.id === id);
      if (c) {
        const t = title.trim().replace(/\s+/g, ' ').slice(0, 80);
        if (t) { c.title = t; c.titleAuto = false; saveConvs(); }
      }
      Ui.renderConvList();
    },

    async remove(id) {
      const c = state.convs.find((x) => x.id === id);
      if (!c) return;
      if (state.sending && id === state.activeId) return Ui.toast('ابتدا پاسخ در حال تولید را متوقف کن.');
      const ok = await Ui.confirm('حذف گفتگو', `گفتگوی «${c.title}» برای همیشه حذف شود؟`, 'حذف');
      if (!ok) return;
      state.convs = state.convs.filter((x) => x.id !== id);
      if (state.activeId === id) { state.activeId = null; saveActive(); }
      saveConvsNow();
      Ui.renderConvList();
      Ui.renderMessages();
      Ui.toast('گفتگو حذف شد.', 'ok');
    },

    async clearAll() {
      if (state.sending) return Ui.toast('ابتدا پاسخ در حال تولید را متوقف کن.');
      if (!state.convs.length) return Ui.toast('تاریخچه خالی است.');
      const ok = await Ui.confirm('پاک کردن تاریخچه', 'همه‌ی گفتگوها برای همیشه حذف می‌شوند. ادامه می‌دهی؟', 'پاک کردن همه');
      if (!ok) return;
      state.convs = []; state.activeId = null;
      saveActive(); saveConvsNow();
      Ui.renderConvList(); Ui.renderMessages();
      Ui.toast('تاریخچه پاک شد.', 'ok');
    },

    makeTitle(text) {
      const t = text.trim().split('\n')[0].replace(/\s+/g, ' ');
      return t.length > 42 ? t.slice(0, 42).trimEnd() + '…' : t || DEFAULT_TITLE;
    },

    buildPayload(conv, pendingIndex) {
      const s = state.settings;
      let history = conv.messages.slice(0, pendingIndex)
        .filter((m) => m.role === 'user' || (m.role === 'assistant' && m.status !== 'error' && (m.content || '').trim()))
        .map((m) => ({ role: m.role, content: m.content }));
      history = history.slice(-Math.max(1, s.maxHistory | 0 || 20));
      while (history.length && history[0].role !== 'user') history.shift();

      const sys = [s.systemPrompt.trim(), LANG_INSTRUCTION[s.language] || ''].filter(Boolean).join('\n\n');
      const messages = sys ? [{ role: 'system', content: sys }, ...history] : history;
      const payload = { model: s.model || 'auto', messages, stream: !!s.stream };
      const temp = parseFloat(s.temperature);
      if (s.temperature !== '' && Number.isFinite(temp)) payload.temperature = Math.min(2, Math.max(0, temp));
      return payload;
    },

    async send(text) {
      text = (text || '').trim();
      if (!text) return;
      if (state.sending) return Ui.toast('منتظر پایان پاسخ بمان یا دکمه‌ی توقف را بزن.');
      let conv = activeConv();
      if (!conv) { conv = Chat.create(); state.activeId = conv.id; saveActive(); }
      if (conv.titleAuto && !conv.messages.length) conv.title = Chat.makeTitle(text);
      conv.messages.push({ id: uid(), role: 'user', content: text, time: Date.now(), status: 'done' });
      conv.updatedAt = Date.now();
      els.input.value = '';
      Ui.autosize();
      await Chat.generate(conv);
    },

    async regenerate() {
      const conv = activeConv();
      if (!conv || state.sending) return;
      const last = conv.messages[conv.messages.length - 1];
      if (last && last.role === 'assistant') conv.messages.pop();
      if (!conv.messages.length || conv.messages[conv.messages.length - 1].role !== 'user') return;
      await Chat.generate(conv);
    },

    async generate(conv) {
      const msg = { id: uid(), role: 'assistant', content: '', time: Date.now(), status: 'pending' };
      conv.messages.push(msg);
      conv.updatedAt = Date.now();
      state.autoScroll = true;
      Ui.renderConvList(); Ui.renderMessages(); Ui.scrollBottom(false);

      const ctrl = new AbortController();
      state.abort = ctrl;
      Ui.setBusy(true);
      const t0 = performance.now();
      const timer = setInterval(() => {
        const node = Ui.msgEl(msg.id);
        if (!node) return;
        const lt = $('.live-timer', node);
        if (lt) lt.textContent = `${nf.format((performance.now() - t0) / 1000)} ثانیه`;
      }, 100);

      try {
        const payload = Chat.buildPayload(conv, conv.messages.length - 1);
        const res = await Api.chat(payload, ctrl.signal).catch((e) => { if (e.name === 'AbortError') throw e; throw networkError(e); });
        msg.routed = res.headers.get('x-routed-via') || '';

        if (!res.ok) {
          const text = await res.text();
          let data = null;
          try { data = JSON.parse(text); } catch { /* ignore */ }
          throw errorFromPayload(data, res.status, text.slice(0, 400));
        }

        const ctype = (res.headers.get('content-type') || '').toLowerCase();
        if (payload.stream && ctype.includes('text/event-stream') && res.body) {
          await Chat.readStream(res, msg);
        } else {
          const data = await res.json().catch(() => { throw new ApiError('پاسخ دریافتی JSON معتبر نبود.', { status: res.status }); });
          if (data && data.error) throw errorFromPayload(data, res.status);
          const choice = data && data.choices && data.choices[0];
          msg.content = (choice && ((choice.message && choice.message.content) || choice.text)) || '';
          if (data && data.model) msg.model = data.model;
        }
        if (!msg.content.trim()) throw new ApiError('مدل پاسخ خالی برگرداند.', { hint: 'دوباره تلاش کن یا مدل دیگری انتخاب کن.' });
        msg.status = 'done';
      } catch (e) {
        if (e.name === 'AbortError') {
          msg.status = 'stopped';
          if (!msg.content.trim()) conv.messages = conv.messages.filter((m) => m.id !== msg.id);
        } else {
          msg.status = 'error';
          msg.error = {
            message: e.message || String(e), status: e.status || 0, hint: e.hint || '', detail: e.detail || '',
          };
        }
      } finally {
        clearInterval(timer);
        msg.duration = performance.now() - t0;
        state.abort = null;
        conv.updatedAt = Date.now();
        Ui.setBusy(false);
        saveConvsNow();
        Ui.renderConvList();
        Ui.renderMessages();
        if (state.autoScroll) Ui.scrollBottom(false);
        els.input.focus({ preventScroll: true });
      }
    },

    async readStream(res, msg) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buf = '';
      let frame = 0;
      const schedule = () => {
        if (frame) return;
        frame = requestAnimationFrame(() => { frame = 0; Ui.updateStreaming(msg); });
      };
      const handleLine = (line) => {
        line = line.trim();
        if (!line.startsWith('data:')) return false;
        const data = line.slice(5).trim();
        if (!data) return false;
        if (data === '[DONE]') return true;
        let obj;
        try { obj = JSON.parse(data); } catch { return false; }
        if (obj.error) throw errorFromPayload(obj, 0);
        if (obj.model && !msg.model) msg.model = obj.model;
        const ch = obj.choices && obj.choices[0];
        const piece = ch && ((ch.delta && ch.delta.content) || (ch.message && ch.message.content) || ch.text);
        if (typeof piece === 'string' && piece) { msg.content += piece; schedule(); }
        return false;
      };

      try {
        let finished = false;
        while (!finished) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, idx);
            buf = buf.slice(idx + 1);
            if (handleLine(line)) { finished = true; break; }
          }
        }
        buf += decoder.decode();
        if (buf.trim()) handleLine(buf);
      } finally {
        if (frame) cancelAnimationFrame(frame);
        reader.cancel().catch(() => {});
      }
      Ui.updateStreaming(msg);
    },

    stop() { if (state.abort) state.abort.abort(); },
  };

  /* ======================================================================
   * Health & models
   * ==================================================================== */
  let healthBusy = false;
  async function checkHealth() {
    if (healthBusy) return;
    healthBusy = true;
    try {
      const h = await Api.health();
      state.health = h;
      const ms = Number.isFinite(h.latency_ms) ? ` · ${nfInt.format(h.latency_ms)}ms` : '';
      if (h.state === 'online') Ui.setStatus('online', 'متصل' + ms, `${h.base_url}\n${h.message}`);
      else if (h.state === 'auth') Ui.setStatus('auth', 'نیاز به کلید API', h.message);
      else if (h.state === 'error') Ui.setStatus('error', `خطای API (${h.status})`, h.message);
      else Ui.setStatus('offline', 'قطع', h.message || 'اتصال به FreeLLMAPI برقرار نیست.');
      return h;
    } catch (e) {
      Ui.setStatus('offline', 'سرور محلی در دسترس نیست', `${e.message}\n${e.hint || ''}`);
    } finally { healthBusy = false; }
  }

  async function loadModels(manual = false) {
    els.refreshModelsBtn.classList.add('spin');
    try {
      state.models = await Api.models();
      Ui.renderModels();
      if (manual) Ui.toast(`${nfInt.format(state.models.length)} مدل دریافت شد.`, 'ok');
    } catch (e) {
      Ui.renderModels();
      if (manual) Ui.toast(`دریافت مدل‌ها ناموفق بود: ${e.message}`, 'bad', 5000);
    } finally { els.refreshModelsBtn.classList.remove('spin'); }
  }

  /* ======================================================================
   * Settings
   * ==================================================================== */
  const Settings = {
    async open() {
      Ui.openSidebar(false);
      els.settingsDialog.showModal();
      await Settings.fill();
    },

    async fill() {
      const f = (id) => document.getElementById(id);
      const s = state.settings;
      f('setSystem').value = s.systemPrompt;
      f('setLanguage').value = s.language;
      f('setTemp').value = s.temperature;
      f('setHistory').value = s.maxHistory;
      f('setStream').checked = !!s.stream;
      f('setApiKey').value = '';
      f('testResult').textContent = '';
      f('testResult').className = 'test-result';
      Settings.showError('');
      try {
        const cfg = await Api.getConfig();
        f('setApiUrl').value = cfg.api_base_url;
        f('setTimeout').value = cfg.timeout_seconds;
        Settings.renderKeyHint(cfg);
      } catch (e) {
        f('setApiUrl').value = '';
        Settings.showError(`${e.message} ${e.hint || ''}`);
      }
    },

    renderKeyHint(cfg) {
      const list = document.getElementById('keyList');
      const input = document.getElementById('setApiKey');
      document.getElementById('clearKeyBtn').hidden = !cfg.has_key;
      document.getElementById('addKeyBtn').disabled = cfg.key_count >= cfg.max_keys;
      list.textContent = '';
      (cfg.key_hints || []).forEach((hint, i) => {
        const li = document.createElement('li');
        li.className = 'key-item';
        const label = document.createElement('span');
        label.textContent = `کلید ${nfInt.format(i + 1)}`;
        const code = document.createElement('code');
        code.textContent = hint;
        const del = document.createElement('button');
        del.type = 'button'; del.className = 'icon-btn'; del.title = 'حذف این کلید'; del.setAttribute('aria-label', `حذف کلید ${i + 1}`);
        del.innerHTML = Icons.trash;
        del.addEventListener('click', () => Settings.removeKey(i));
        li.append(label, code, del);
        list.appendChild(li);
      });
      input.placeholder = cfg.key_count ? 'برای جایگزینی، کلید جدید را وارد کنید' : 'کلید API شخصی شما';
    },

    async addKey() {
      const input = document.getElementById('setApiKey');
      const v = input.value.trim();
      if (!v) return Settings.showError('ابتدا کلید را در کادر بنویس.');
      Settings.showError('');
      try {
        const cfg = await Api.saveConfig({
          api_base_url: document.getElementById('setApiUrl').value.trim(),
          timeout_seconds: Number(document.getElementById('setTimeout').value || 120),
          api_key: v,
        });
        input.value = '';
        Settings.renderKeyHint(cfg);
        Ui.toast('کلید فقط در مرورگر همین دستگاه ذخیره شد.', 'ok');
        checkHealth(); loadModels();
      } catch (e) { Settings.showError(e.message); }
    },

    async removeKey(i) {
      try {
        const cfg = await Api.saveConfig({ clear_key: true });
        Settings.renderKeyHint(cfg);
        Ui.toast('کلید حذف شد.', 'ok');
        checkHealth();
      } catch (e) { Settings.showError(e.message); }
    },

    showError(msg) {
      const p = document.getElementById('settingsError');
      p.textContent = msg;
      p.hidden = !msg;
    },

    readLocal() {
      const f = (id) => document.getElementById(id);
      const tempRaw = f('setTemp').value.trim();
      if (tempRaw !== '') {
        const t = Number(tempRaw);
        if (!Number.isFinite(t) || t < 0 || t > 2) throw new Error('Temperature باید عددی بین ۰ و ۲ باشد.');
      }
      const hist = parseInt(f('setHistory').value, 10);
      if (!Number.isFinite(hist) || hist < 1 || hist > 200) throw new Error('تعداد پیام‌های تاریخچه باید بین ۱ تا ۲۰۰ باشد.');
      const to = parseInt(f('setTimeout').value, 10);
      if (!Number.isFinite(to) || to < 5 || to > 600) throw new Error('مهلت پاسخ باید بین ۵ تا ۶۰۰ ثانیه باشد.');
      return {
        local: {
          systemPrompt: f('setSystem').value,
          language: f('setLanguage').value,
          temperature: tempRaw,
          maxHistory: hist,
          stream: f('setStream').checked,
        },
        api: { api_base_url: f('setApiUrl').value.trim(), timeout_seconds: to },
        key: f('setApiKey').value.trim(),
      };
    },

    async saveApi(api, key) {
      const body = { ...api };
      if (key) body.api_key = key;
      const cfg = await Api.saveConfig(body);
      document.getElementById('setApiKey').value = '';
      document.getElementById('setApiUrl').value = cfg.api_base_url;
      Settings.renderKeyHint(cfg);
      return cfg;
    },

    async test() {
      const out = document.getElementById('testResult');
      const btn = document.getElementById('testConnBtn');
      Settings.showError('');
      let vals;
      try { vals = Settings.readLocal(); } catch (e) { return Settings.showError(e.message); }
      btn.disabled = true;
      out.className = 'test-result'; out.textContent = 'در حال آزمایش…';
      try {
        await Settings.saveApi(vals.api, vals.key);
        const h = await Api.health();
        const ms = Number.isFinite(h.latency_ms) ? ` (${nfInt.format(h.latency_ms)}ms)` : '';
        if (h.state === 'online') { out.className = 'test-result ok'; out.textContent = '✓ اتصال برقرار است' + ms; }
        else if (h.state === 'auth') { out.className = 'test-result warn'; out.textContent = '⚠ ' + h.message; }
        else { out.className = 'test-result bad'; out.textContent = '✗ ' + (h.message || 'اتصال ناموفق'); }
        checkHealth(); loadModels();
      } catch (e) {
        out.className = 'test-result bad';
        out.textContent = '✗ ' + e.message;
      } finally { btn.disabled = false; }
    },

    async save() {
      Settings.showError('');
      let vals;
      try { vals = Settings.readLocal(); } catch (e) { return Settings.showError(e.message); }
      const btn = document.getElementById('saveSettingsBtn');
      btn.disabled = true;
      try {
        await Settings.saveApi(vals.api, vals.key);
      } catch (e) {
        btn.disabled = false;
        return Settings.showError(`${e.message}${e.hint ? ' — ' + e.hint : ''}`);
      }
      Object.assign(state.settings, vals.local);
      saveSettings();
      btn.disabled = false;
      els.settingsDialog.close();
      Ui.toast('تنظیمات ذخیره شد.', 'ok');
      checkHealth(); loadModels();
    },

    async clearKey() {
      const ok = await Ui.confirm('حذف همه‌ی کلیدها', 'همه‌ی کلیدهای ذخیره‌شده در سرور حذف شوند؟', 'حذف همه');
      if (!ok) return;
      try {
        const cfg = await Api.saveConfig({ clear_key: true });
        Settings.renderKeyHint(cfg);
        Ui.toast('کلید از این دستگاه حذف شد.', 'ok');
        checkHealth();
      } catch (e) { Settings.showError(e.message); }
    },

    async resetSettings() {
      const ok = await Ui.confirm('بازنشانی تنظیمات', 'System Prompt، زبان، دما و سایر تنظیمات به حالت پیش‌فرض برمی‌گردند (گفتگوها و کلید API حفظ می‌شوند).', 'بازنشانی');
      if (!ok) return;
      state.settings = { ...DEFAULT_SETTINGS };
      saveSettings();
      Ui.renderModels();
      Settings.fill();
      Ui.toast('تنظیمات بازنشانی شد.', 'ok');
    },

    exportData() {
      const data = { app: 'FreeLLM AI Studio', version: 1, exportedAt: new Date().toISOString(), settings: state.settings, conversations: state.convs };
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `freellm-chats-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      Ui.toast('فایل خروجی ساخته شد.', 'ok');
    },

    async importData(file) {
      if (!file) return;
      try {
        const data = JSON.parse(await file.text());
        const list = Array.isArray(data) ? data : data.conversations;
        if (!Array.isArray(list)) throw new Error('ساختار فایل معتبر نیست.');
        const ids = new Set(state.convs.map((c) => c.id));
        let n = 0;
        for (const c of list) {
          if (!c || !Array.isArray(c.messages)) continue;
          const msgs = c.messages
            .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
            .map((m) => ({ ...m, id: m.id || uid(), status: m.status === 'pending' ? 'stopped' : (m.status || 'done'), time: Number(m.time) || Date.now() }));
          const id = c.id && !ids.has(c.id) ? String(c.id) : uid();
          ids.add(id);
          state.convs.push({
            id, title: String(c.title || DEFAULT_TITLE).slice(0, 80), titleAuto: false,
            createdAt: Number(c.createdAt) || Date.now(), updatedAt: Number(c.updatedAt) || Date.now(), messages: msgs,
          });
          n++;
        }
        saveConvsNow();
        Ui.renderConvList();
        Ui.toast(`${nfInt.format(n)} گفتگو وارد شد.`, 'ok');
      } catch (e) {
        Ui.toast(`وارد کردن ناموفق بود: ${e.message}`, 'bad', 5000);
      } finally { document.getElementById('importFile').value = ''; }
    },
  };

  /* ======================================================================
   * App — اتصال رویدادها
   * ==================================================================== */
  function bindEvents() {
    // ارسال
    els.composer.addEventListener('submit', (e) => {
      e.preventDefault();
      if (state.sending) return Chat.stop();
      Chat.send(els.input.value);
    });
    els.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        if (state.sending) return Ui.toast('منتظر پایان پاسخ بمان یا دکمه‌ی توقف را بزن.');
        Chat.send(els.input.value);
      }
    });
    els.input.addEventListener('input', () => { Ui.autosize(); Ui.updateSendEnabled(); });

    // نوار کناری
    els.newChatBtn.addEventListener('click', () => Chat.newChat());
    els.menuBtn.addEventListener('click', () => Ui.openSidebar(true));
    els.closeSidebarBtn.addEventListener('click', () => Ui.openSidebar(false));
    els.backdrop.addEventListener('click', () => Ui.openSidebar(false));
    els.searchInput.addEventListener('input', () => { state.search = els.searchInput.value; Ui.renderConvList(); });
    els.clearAllBtn.addEventListener('click', () => Chat.clearAll());
    document.getElementById('clearAllBtn2').addEventListener('click', async () => {
      await Chat.clearAll();
    });

    // مدل
    els.modelSelect.addEventListener('change', () => { state.settings.model = els.modelSelect.value; saveSettings(); });
    els.refreshModelsBtn.addEventListener('click', () => loadModels(true));

    // اسکرول
    els.chatArea.addEventListener('scroll', () => { state.autoScroll = Ui.nearBottom(); Ui.updateScrollBtn(); }, { passive: true });
    els.scrollBottomBtn.addEventListener('click', () => { state.autoScroll = true; Ui.scrollBottom(true); });

    // کپی کد (delegation)
    els.messages.addEventListener('click', async (e) => {
      const btn = e.target.closest('.copy-code');
      if (!btn) return;
      const code = btn.closest('.code-block').querySelector('pre').textContent;
      const ok = await copyText(code);
      btn.textContent = ok ? 'کپی شد ✓' : 'ناموفق';
      btn.classList.toggle('done', ok);
      setTimeout(() => { btn.textContent = 'کپی'; btn.classList.remove('done'); }, 1500);
    });

    // تنظیمات
    els.settingsBtn.addEventListener('click', () => Settings.open());
    els.settingsTopBtn.addEventListener('click', () => Settings.open());
    els.settingsForm.addEventListener('submit', (e) => { e.preventDefault(); Settings.save(); });
    els.settingsDialog.addEventListener('click', (e) => { if (e.target === els.settingsDialog) els.settingsDialog.close(); });
    els.settingsDialog.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => els.settingsDialog.close()));
    document.getElementById('testConnBtn').addEventListener('click', () => Settings.test());
    document.getElementById('clearKeyBtn').addEventListener('click', () => Settings.clearKey());
    document.getElementById('addKeyBtn').addEventListener('click', () => Settings.addKey());
    document.getElementById('exportBtn').addEventListener('click', () => Settings.exportData());
    document.getElementById('importBtn').addEventListener('click', () => document.getElementById('importFile').click());
    document.getElementById('importFile').addEventListener('change', (e) => Settings.importData(e.target.files[0]));
    document.getElementById('resetSettingsBtn').addEventListener('click', () => Settings.resetSettings());

    // ذخیره‌ی نهایی هنگام بستن صفحه
    window.addEventListener('beforeunload', () => { saveConvsNow(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) checkHealth(); });
  }

  function loadState() {
    state.settings = { ...DEFAULT_SETTINGS, ...Storage.read(LS.settings, {}) };
    const convs = Storage.read(LS.convs, []);
    state.convs = (Array.isArray(convs) ? convs : []).filter((c) => c && Array.isArray(c.messages));
    // پیام‌هایی که هنگام بسته شدن صفحه نیمه‌کاره مانده‌اند
    for (const c of state.convs) {
      for (const m of c.messages) if (m.status === 'pending') m.status = m.content ? 'stopped' : 'error';
      c.messages = c.messages.filter((m) => !(m.status === 'error' && !m.error));
    }
    const active = Storage.read(LS.active, null);
    state.activeId = state.convs.some((c) => c.id === active) ? active : null;
    // گفتگوهای خالی (بدون پیام) نگه داشته نمی‌شوند، مگر گفتگوی فعال
    state.convs = state.convs.filter((c) => c.messages.length || c.id === state.activeId);
  }

  function init() {
    Ui.cacheEls();
    loadState();
    bindEvents();
    Ui.renderSuggestions();
    Ui.renderModels();
    Ui.renderConvList();
    Ui.renderMessages();
    Ui.resetScroll();
    Ui.setBusy(false);
    checkHealth().then(() => loadModels());
    setInterval(() => { if (!document.hidden) checkHealth(); }, 15000);
    els.input.focus();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  // برای عیب‌یابی در کنسول (بدون افشای اطلاعات حساس)
  window.__FreeLLM = { state, Md };
})();
