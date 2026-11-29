/* ============ 引识Yinshi · 前端逻辑 ============ */
(function () {
  'use strict';

  const API_LIST = [
    'https://api.myinshi.com',
    'https://yinshi-api.yinshi98233.workers.dev',
  ];
  const LS_API = 'ys_api_base';
  const SS = { tok: 'ys_tok', rec: 'ys_ok_rec', fil: 'ys_ok_fil', par: 'ys_ok_par', ptok: 'ys_par_tok' };

  /* 参数页密码的 SHA-256（明文不落在源码里） */
  const PARAMS_HASH = 'ffee99c0babc453ee93fa1e46da0d31897859916f8d6e0171fed501e371cd1e1';

  const state = {
    api: localStorage.getItem(LS_API) || '',
    token: sessionStorage.getItem(SS.tok) || '',
    paramTok: sessionStorage.getItem(SS.ptok) || '',
    view: 'home',
    blocked: false,
    recId: null,
    recPw: '',
    recMaster: false,
    atts: [],
    picked: [],
    records: [],
    files: [],
    timer: 0,
  };

  const $ = (s, r) => (r || document).querySelector(s);
  const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

  /* ---------- 格式化 ---------- */
  function fmtBytes(b) {
    if (!b || b < 1) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0, n = b;
    while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
    const s = n >= 100 ? n.toFixed(0) : n >= 10 ? n.toFixed(1) : n.toFixed(2);
    return s + ' ' + u[i];
  }
  function fmtNum(n) {
    n = Number(n) || 0;
    if (n >= 1e8) return (n / 1e8).toFixed(2) + ' 亿';
    if (n >= 1e4) return (n / 1e4).toFixed(n >= 1e5 ? 1 : 2) + ' 万';
    return String(n);
  }
  function fmtDate(ts) {
    if (!ts) return '—';
    const d = new Date(ts);
    const p = (x) => String(x).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  function fmtAgo(ts) {
    if (!ts) return '等待上报';
    const s = Math.floor((Date.now() - ts) / 1000);
    if (s < 90) return '刚刚更新';
    if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
    if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
    return Math.floor(s / 86400) + ' 天前';
  }

  let toastTimer = 0;
  function toast(msg, bad) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.toggle('bad', !!bad);
    el.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('on'), 2600);
  }

  /* ---------- 接口 ---------- */
  async function call(path, opt) {
    opt = opt || {};
    if (!state.api) throw new Error('NO_API');
    const headers = Object.assign({}, opt.headers || {});
    if (state.token) headers['X-Token'] = state.token;
    if (state.paramTok) headers['X-Param'] = state.paramTok;
    if (opt.body && !(opt.body instanceof FormData)) headers['Content-Type'] = 'application/json';
    const res = await fetch(state.api + path, {
      method: opt.method || 'GET',
      headers,
      body: opt.body,
      cache: 'no-store',
    });
    let data = {};
    try { data = await res.json(); } catch (e) { data = { ok: false, message: '返回格式异常' }; }
    if (data && data.error === 'QUOTA_LOCK') {
      applyBlocked(true, (data.quota && data.quota.worst) || { label: '免费额度', pct: 0.9 });
    }
    if (data && data.error === 'NO_AUTH') {
      state.token = '';
      sessionStorage.removeItem(SS.tok);
      sessionStorage.removeItem(SS.rec);
      sessionStorage.removeItem(SS.fil);
    }
    return data;
  }

  async function pickApi() {
    const list = state.api ? [state.api].concat(API_LIST.filter((x) => x !== state.api)) : API_LIST.slice();
    for (const base of list) {
      try {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 6000);
        const r = await fetch(base + '/api/ping', { signal: ctl.signal, cache: 'no-store' });
        clearTimeout(t);
        if (!r.ok) continue;
        const d = await r.json();
        if (d && d.ok) {
          state.api = base;
          localStorage.setItem(LS_API, base);
          return d;
        }
      } catch (e) { /* 试下一个 */ }
    }
    return null;
  }

  /* ---------- 弹窗 ---------- */
  function askPw(opt) {
    return new Promise((resolve) => {
      const mask = $('#mask'), input = $('#dlgInput'), okb = $('#dlgOk'),
            cancel = $('#dlgCancel'), errEl = $('#dlgErr');
      $('#dlgTitle').textContent = opt.title || '需要密码';
      $('#dlgDesc').textContent = opt.desc || '请输入密码后继续';
      input.value = '';
      input.placeholder = opt.placeholder || '请输入密码';
      okb.textContent = opt.okText || '确认';
      okb.disabled = false;
      errEl.classList.add('hidden');
      mask.classList.remove('hidden');
      setTimeout(() => input.focus(), 80);

      function close(v) {
        mask.classList.add('hidden');
        okb.onclick = null; cancel.onclick = null; input.onkeydown = null;
        resolve(v);
      }
      async function submit() {
        const pw = input.value;
        if (!pw) { errEl.textContent = '请输入密码'; errEl.classList.remove('hidden'); return; }
        okb.disabled = true;
        const old = okb.textContent;
        okb.textContent = '验证中…';
        let msg = null;
        try { msg = opt.verify ? await opt.verify(pw) : null; }
        catch (e) { msg = '网络异常，请重试'; }
        okb.disabled = false;
        okb.textContent = old;
        if (msg) { errEl.textContent = msg; errEl.classList.remove('hidden'); input.focus(); input.select(); return; }
        close(pw);
      }
      okb.onclick = submit;
      cancel.onclick = () => close(null);
      input.onkeydown = (e) => {
        if (e.key === 'Enter') { e.preventDefault(); submit(); }
        if (e.key === 'Escape') close(null);
      };
    });
  }

  /* ---------- 整站密码 ---------- */
  async function ensureGate(kind) {
    const flag = kind === 'records' ? SS.rec : SS.fil;
    if (sessionStorage.getItem(flag) && state.token) return true;
    const label = kind === 'records' ? '记录' : '文件';
    const pw = await askPw({
      title: '进入' + label,
      desc: '请输入' + label + '页面密码',
      okText: '进入',
      verify: async (p) => {
        const r = await call('/api/auth', { method: 'POST', body: JSON.stringify({ pw: p }) });
        if (r.ok) { state.token = r.token; sessionStorage.setItem(SS.tok, r.token); return null; }
        if (r.error === 'QUOTA_LOCK') return '额度已达保护线，暂时无法进入';
        return '密码不正确';
      },
    });
    if (pw === null) return false;
    sessionStorage.setItem(flag, '1');
    return true;
  }

  async function sha256Hex(str) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  async function ensureParamsGate() {
    if (sessionStorage.getItem(SS.par)) return true;
    const pw = await askPw({
      title: '进入参数',
      desc: '请输入参数页面密码',
      okText: '进入',
      verify: async (p) => {
        let h = '';
        try { h = await sha256Hex(p); } catch (e) { return '当前浏览器不支持，请用 HTTPS 打开'; }
        if (h !== PARAMS_HASH) return '密码不正确';
        const r = await call('/api/params/auth', { method: 'POST', body: JSON.stringify({ pw: p }) });
        if (r.ok) {
          if (r.token && r.token !== 'open') {
            state.paramTok = r.token;
            sessionStorage.setItem(SS.ptok, r.token);
          }
          return null;
        }
        if (r.error === 'TOO_MANY') return r.message || '尝试过于频繁，请稍后再试';
        if (r.error === 'BAD_PW') return '密码不正确';
        return null; /* 服务端还没升级时，本地校验已通过就放行 */
      },
    });
    if (pw === null) return false;
    sessionStorage.setItem(SS.par, '1');
    return true;
  }

  /* ---------- 路由 ---------- */
  function go(view, silent) {
    if (view === 'params') {
      /* 门禁弹窗背后保持主界面场景，避免直接开 #params 时是空白灰底 */
      if (!document.querySelector('#view-home.active')) paint('home');
      ensureParamsGate().then((ok) => {
        if (!ok) return;
        paint('params');
        if (!silent) location.hash = view;
      });
      return;
    }
    if (view !== 'home') {
      if (!document.querySelector('#view-home.active')) paint('home');
      ensureGate(view).then((ok) => { if (ok) paint(view); else paint('home'); });
      if (!silent) location.hash = view;
      return;
    }
    paint(view);
    if (!silent) location.hash = view;
  }

  function paint(view) {
    state.view = view;
    $$('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + view));
    document.body.dataset.view = view;
    $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.go === view));
    $('.nav-params').classList.toggle('active', view === 'params');
    window.scrollTo({ top: 0, behavior: 'instant' in document.documentElement.style ? 'instant' : 'auto' });
    clearInterval(state.timer);
    if (view === 'records') loadRecords();
    if (view === 'files') loadFiles();
    if (view === 'params') {
      loadParams();
      state.timer = setInterval(() => { if (state.view === 'params') loadParams(); }, 30000);
    }
  }

  /* ---------- 记录 ---------- */
  async function loadRecords() {
    const r = await call('/api/list?kind=records');
    if (!r.ok) { if (r.error !== 'NO_AUTH') toast(r.message || '读取失败', true); return; }
    state.records = r.items || [];
    renderRecords();
  }

  function renderRecords() {
    const box = $('#recList');
    $('#recCount').textContent = state.records.length;
    if (!state.records.length) {
      box.innerHTML = '<div class="empty">还没有记录</div>';
      return;
    }
    box.innerHTML = '';
    state.records.forEach((it) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'saved-item' + (state.recId === it.id ? ' active' : '');
      const top = document.createElement('div');
      top.className = 'si-top';
      const nm = document.createElement('span');
      nm.className = 'si-name';
      nm.textContent = it.name || '未命名';
      const lk = document.createElement('span');
      lk.className = 'si-lock';
      lk.textContent = '🔒';
      top.appendChild(nm); top.appendChild(lk);
      const meta = document.createElement('div');
      meta.className = 'si-meta';
      meta.textContent = fmtDate(it.upd || it.ts) + (it.att ? ' · ' + it.att + ' 附件' : '');
      b.appendChild(top); b.appendChild(meta);
      b.onclick = () => openRecord(it);
      box.appendChild(b);
    });
  }

  async function openRecord(it) {
    let opened = null;
    const pw = await askPw({
      title: '查看记录',
      desc: '「' + (it.name || '未命名') + '」需要密码',
      okText: '打开',
      verify: async (p) => {
        const r = await call('/api/record/open', { method: 'POST', body: JSON.stringify({ id: it.id, pw: p }) });
        if (r.ok) { opened = r; return null; }
        if (r.error === 'QUOTA_LOCK') return '额度已达保护线';
        if (r.error === 'BAD_PW') return '密码不正确';
        return r.message || '打开失败';
      },
    });
    if (pw === null || !opened) return;

    state.recId = it.id;
    state.recPw = pw;
    state.recMaster = !!opened.master;
    state.atts = (opened.att || []).map((a) => ({ id: a.id, name: a.name, size: a.size, url: a.url }));

    $('#recName').value = opened.record.name || '';
    $('#recNote').value = opened.record.note || '';
    $('#recBody').value = opened.record.body || '';
    $('#recPw').value = '';
    $('#recPw').placeholder = '已验证 · 留空则不改密码';
    $('#recEditorTitle').textContent = '编辑记录';
    $('#recState').textContent = '已打开';
    $('#recSaveBtn').textContent = '保存修改';
    $('#recDelBtn').classList.remove('hidden');
    renderAtts();
    renderRecords();
  }

  function renderAtts() {
    const box = $('#recAtts');
    box.innerHTML = '';
    state.atts.forEach((a, i) => {
      const c = document.createElement('div');
      c.className = 'chip';
      if (a.url) {
        const link = document.createElement('a');
        link.href = state.api + a.url;
        link.textContent = a.name;
        link.title = fmtBytes(a.size);
        c.appendChild(link);
      } else {
        const s = document.createElement('span');
        s.textContent = a.name;
        s.title = fmtBytes(a.size);
        c.appendChild(s);
      }
      const x = document.createElement('b');
      x.textContent = '×';
      x.title = '移除';
      x.onclick = () => { state.atts.splice(i, 1); renderAtts(); };
      c.appendChild(x);
      box.appendChild(c);
    });
  }

  function resetEditor() {
    state.recId = null;
    state.recPw = '';
    state.recMaster = false;
    state.atts = [];
    $('#recName').value = '';
    $('#recNote').value = '';
    $('#recBody').value = '';
    $('#recPw').value = '';
    $('#recPw').placeholder = '记录密码';
    $('#recEditorTitle').textContent = '新建记录';
    $('#recState').textContent = '未保存';
    $('#recSaveBtn').textContent = '新建记录';
    $('#recDelBtn').classList.add('hidden');
    renderAtts();
    renderRecords();
    $('#recName').focus();
  }

  async function saveRecord() {
    if (state.blocked) return toast('额度已达保护线，已停止写入', true);
    const name = $('#recName').value.trim();
    const note = $('#recNote').value.trim();
    const body = $('#recBody').value;
    let pw = $('#recPw').value;

    if (!name) { toast('请填写记录名称', true); $('#recName').focus(); return; }
    if (!state.recId && !pw) { toast('请为这条记录设置密码', true); $('#recPw').focus(); return; }
    if (state.recId && !pw) pw = state.recPw;

    const btn = $('#recSaveBtn');
    btn.disabled = true;
    const old = btn.textContent;
    btn.textContent = '保存中…';
    try {
      const r = await call('/api/record/save', {
        method: 'POST',
        body: JSON.stringify({ id: state.recId || undefined, name, note, body, pw }),
      });
      if (!r.ok) { toast(r.message || '保存失败', true); return; }

      const id = r.id;
      const pend = state.atts.filter((a) => a.file);
      if (pend.length) {
        $('#recState').textContent = '上传附件 0/' + pend.length;
        let done = 0;
        for (const a of pend) {
          const fd = new FormData();
          fd.append('file', a.file);
          fd.append('name', a.name);
          fd.append('note', '');
          fd.append('pw', pw);
          fd.append('rid', id);
          const up = await xhrUpload(fd, null);
          if (up.ok) {
            a.file = null; a.id = up.id;
            done++;
            $('#recState').textContent = '上传附件 ' + done + '/' + pend.length;
          } else {
            toast('附件「' + a.name + '」上传失败：' + (up.message || ''), true);
          }
        }
      }

      state.recId = id;
      state.recPw = pw;
      $('#recPw').value = '';
      $('#recPw').placeholder = '已验证 · 留空则不改密码';
      $('#recEditorTitle').textContent = '编辑记录';
      $('#recSaveBtn').textContent = '保存修改';
      $('#recDelBtn').classList.remove('hidden');
      $('#recState').textContent = '已保存 ' + fmtDate(Date.now());
      toast('已保存到云端');
      await loadRecords();
      // 重新拉取附件真实链接
      const re = await call('/api/record/open', { method: 'POST', body: JSON.stringify({ id, pw }) });
      if (re.ok) {
        state.atts = (re.att || []).map((a) => ({ id: a.id, name: a.name, size: a.size, url: a.url }));
        renderAtts();
      }
    } finally {
      btn.disabled = false;
      btn.textContent = old === '保存中…' ? btn.textContent : old;
    }
  }

  async function deleteRecord() {
    if (!state.recId) return;
    const pw = await askPw({
      title: '删除记录',
      desc: '删除后附件一并清除，不可恢复。请输入该记录的密码确认。',
      okText: '删除',
      verify: async (p) => {
        const r = await call('/api/record/delete', { method: 'POST', body: JSON.stringify({ id: state.recId, pw: p }) });
        if (r.ok) return null;
        if (r.error === 'BAD_PW') return '密码不正确';
        return r.message || '删除失败';
      },
    });
    if (pw === null) return;
    toast('已删除');
    resetEditor();
    await loadRecords();
  }

  /* ---------- 文件 ---------- */
  function xhrUpload(fd, onProgress) {
    return new Promise((resolve) => {
      if (!state.api) return resolve({ ok: false, message: '未连接后台' });
      const xhr = new XMLHttpRequest();
      xhr.open('POST', state.api + '/api/file/upload');
      if (state.token) xhr.setRequestHeader('X-Token', state.token);
      xhr.timeout = 300000;
      if (onProgress) xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
      xhr.onload = () => {
        let d = {};
        try { d = JSON.parse(xhr.responseText); } catch (e) { d = { ok: false, message: '返回异常' }; }
        if (d.error === 'QUOTA_LOCK') applyBlocked(true, { label: '存储额度', pct: 0.9 });
        resolve(d);
      };
      xhr.onerror = () => resolve({ ok: false, message: '网络中断' });
      xhr.ontimeout = () => resolve({ ok: false, message: '上传超时' });
      xhr.send(fd);
    });
  }

  function renderPicked() {
    const box = $('#pickList');
    box.innerHTML = '';
    state.picked.forEach((f, i) => {
      const row = document.createElement('div');
      row.className = 'pick';
      const n = document.createElement('span');
      n.className = 'pn';
      n.textContent = f.name;
      const s = document.createElement('span');
      s.className = 'ps';
      s.textContent = fmtBytes(f.size);
      const x = document.createElement('button');
      x.type = 'button';
      x.textContent = '×';
      x.onclick = () => { state.picked.splice(i, 1); renderPicked(); };
      row.appendChild(n); row.appendChild(s); row.appendChild(x);
      box.appendChild(row);
    });
  }

  function addPicked(files) {
    for (const f of files) {
      if (f.size > 80 * 1024 * 1024) { toast('「' + f.name + '」超过 80MB，已跳过', true); continue; }
      state.picked.push(f);
    }
    renderPicked();
  }

  async function doUpload() {
    if (state.blocked) return toast('额度已达保护线，已停止写入', true);
    const files = state.picked.slice();
    if (!files.length) return toast('请先选择文件', true);
    const pw = $('#filePw').value;
    if (!pw) { toast('请设置查看密码', true); $('#filePw').focus(); return; }
    const title = $('#fileTitle').value.trim();
    const note = $('#fileNote').value.trim();

    const btn = $('#fileUploadBtn');
    const bar = $('#upBar'), fill = bar.querySelector('i');
    btn.disabled = true;
    bar.classList.add('on');

    let okCount = 0;
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const fd = new FormData();
      fd.append('file', f);
      fd.append('name', files.length > 1 ? (title ? title + ' · ' + f.name : f.name) : (title || f.name));
      fd.append('note', note);
      fd.append('pw', pw);
      btn.textContent = '上传中 ' + (i + 1) + '/' + files.length;
      const r = await xhrUpload(fd, (p) => { fill.style.width = Math.round(((i + p) / files.length) * 100) + '%'; });
      if (r.ok) okCount++;
      else { toast('「' + f.name + '」失败：' + (r.message || ''), true); break; }
    }

    fill.style.width = '100%';
    setTimeout(() => { bar.classList.remove('on'); fill.style.width = '0%'; }, 500);
    btn.disabled = false;
    btn.textContent = '上传文件';

    if (okCount) {
      toast('已上传 ' + okCount + ' 个文件');
      state.picked = [];
      renderPicked();
      $('#fileTitle').value = '';
      $('#fileNote').value = '';
      $('#filePw').value = '';
      $('#fileInput').value = '';
      await loadFiles();
    }
  }

  async function loadFiles() {
    const r = await call('/api/list?kind=files');
    if (!r.ok) { if (r.error !== 'NO_AUTH') toast(r.message || '读取失败', true); return; }
    state.files = r.items || [];
    renderFiles();
  }

  function iconOf(type, name) {
    const t = (type || '') + ' ' + (name || '');
    if (/video|mp4|mov|mkv|avi|webm/i.test(t)) return '▶';
    if (/image|png|jpe?g|gif|webp|heic|svg/i.test(t)) return '◨';
    if (/audio|mp3|wav|flac|m4a|aac/i.test(t)) return '♪';
    if (/zip|rar|7z|tar|gz/i.test(t)) return '▤';
    if (/pdf/i.test(t)) return '▦';
    if (/word|doc|xls|ppt|sheet|text|txt|md/i.test(t)) return '▧';
    return '▢';
  }

  function renderFiles() {
    const box = $('#fileList');
    $('#fileCount').textContent = state.files.length;
    if (!state.files.length) {
      box.innerHTML = '<div class="empty">还没有文件</div>';
      return;
    }
    box.innerHTML = '';
    state.files.forEach((f) => {
      const row = document.createElement('div');
      row.className = 'file-item';

      const ico = document.createElement('div');
      ico.className = 'fi-ico';
      ico.textContent = iconOf(f.type, f.name);

      const main = document.createElement('div');
      main.className = 'fi-main';
      const nm = document.createElement('div');
      nm.className = 'fi-name';
      nm.textContent = f.name || '未命名';
      const sub = document.createElement('div');
      sub.className = 'fi-sub';
      const bits = [fmtBytes(f.size), fmtDate(f.ts)];
      if (f.note) bits.unshift(f.note);
      sub.textContent = bits.join(' · ');
      main.appendChild(nm); main.appendChild(sub);

      const act = document.createElement('div');
      act.className = 'fi-act';
      const dl = document.createElement('button');
      dl.type = 'button'; dl.textContent = '下载';
      dl.onclick = () => openFile(f, 'download');
      const cp = document.createElement('button');
      cp.type = 'button'; cp.textContent = '链接';
      cp.onclick = () => openFile(f, 'link');
      const rm = document.createElement('button');
      rm.type = 'button'; rm.textContent = '删除';
      rm.onclick = () => removeFile(f);
      act.appendChild(dl); act.appendChild(cp); act.appendChild(rm);

      row.appendChild(ico); row.appendChild(main); row.appendChild(act);
      box.appendChild(row);
    });
  }

  async function openFile(f, mode) {
    let res = null;
    const pw = await askPw({
      title: mode === 'link' ? '获取分享链接' : '下载文件',
      desc: '「' + (f.name || '未命名') + '」需要密码',
      okText: mode === 'link' ? '生成链接' : '下载',
      verify: async (p) => {
        const r = await call('/api/file/open', { method: 'POST', body: JSON.stringify({ id: f.id, pw: p }) });
        if (r.ok) { res = r; return null; }
        if (r.error === 'QUOTA_LOCK') return '额度已达保护线';
        if (r.error === 'BAD_PW') return '密码不正确';
        return r.message || '打开失败';
      },
    });
    if (pw === null || !res) return;

    const full = state.api + res.url;
    if (mode === 'link') {
      try {
        await navigator.clipboard.writeText(full);
        toast('链接已复制（6 小时内有效）');
      } catch (e) {
        window.prompt('复制下面的链接（6 小时内有效）', full);
      }
      return;
    }
    const a = document.createElement('a');
    a.href = full;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast('开始下载');
  }

  async function removeFile(f) {
    const pw = await askPw({
      title: '删除文件',
      desc: '「' + (f.name || '未命名') + '」将被永久删除，请输入该文件的密码确认。',
      okText: '删除',
      verify: async (p) => {
        const r = await call('/api/file/delete', { method: 'POST', body: JSON.stringify({ id: f.id, pw: p }) });
        if (r.ok) return null;
        if (r.error === 'BAD_PW') return '密码不正确';
        return r.message || '删除失败';
      },
    });
    if (pw === null) return;
    toast('已删除');
    await loadFiles();
  }

  /* ---------- 参数 ---------- */
  function applyBlocked(blocked, worst) {
    state.blocked = !!blocked;
    const ls = $('#lockScreen');
    if (blocked) {
      const p = worst && worst.pct ? Math.round(worst.pct * 100) : 90;
      $('#lockReason').textContent =
        '「' + (worst && worst.label ? worst.label : '免费额度') + '」已用到 ' + p +
        '%，触及 90% 保护线，本站已自动停止登录与写入。';
      ls.classList.remove('hidden');
    } else {
      ls.classList.add('hidden');
    }
  }

  function renderQuota(q) {
    const grid = $('#quotaGrid');
    grid.innerHTML = '';
    (q.items || []).forEach((it) => {
      const pct = Math.min(1, it.pct || 0);
      const p100 = pct * 100;
      const card = document.createElement('div');
      card.className = 'qcard' + (pct >= 0.9 ? ' high' : pct >= 0.7 ? ' mid' : '');
      const usedTxt = it.unit === 'B' ? fmtBytes(it.used) : fmtNum(it.used);
      const limTxt = it.unit === 'B' ? fmtBytes(it.limit) : fmtNum(it.limit);
      const stateTxt = pct >= 0.9 ? '已达保护线' : pct >= 0.7 ? '注意' : '正常';
      card.innerHTML =
        '<div class="qc-top"><span class="qc-label"></span><span class="qc-pct"></span></div>' +
        '<div class="qc-bar"><i></i></div>' +
        '<div class="qc-foot"><span class="u"></span><span class="st"></span></div>';
      $('.qc-label', card).textContent = it.label;
      $('.qc-pct', card).textContent = p100 < 0.1 ? '0%' : p100 < 10 ? p100.toFixed(1) + '%' : Math.round(p100) + '%';
      $('.qc-bar i', card).style.width = Math.max(1.5, pct * 100) + '%';
      $('.u', card).textContent = usedTxt + ' / ' + (it.limit ? limTxt : '待上报');
      $('.st', card).textContent = stateTxt;
      grid.appendChild(card);
    });

    const banner = $('#guardBanner');
    banner.classList.remove('warn', 'bad');
    const w = q.worst || { pct: 0, label: '' };
    if (q.blocked) {
      banner.classList.add('bad');
      $('#gbTitle').textContent = '已停机 · ' + w.label;
      $('#gbDesc').textContent = '占用已达 ' + Math.round(w.pct * 100) + '%，全站登录与写入已停止。释放空间或等待次月重置后自动恢复。';
    } else if (w.pct >= 0.7) {
      banner.classList.add('warn');
      $('#gbTitle').textContent = '接近保护线 · ' + w.label;
      $('#gbDesc').textContent = '占用 ' + Math.round(w.pct * 100) + '%，达到 90% 将自动停机，建议清理一些文件。';
    } else {
      $('#gbTitle').textContent = '额度保护已开启 · 全部正常';
      $('#gbDesc').textContent = '当前最高占用 ' + Math.round((w.pct || 0) * 100) + '%，任一指标到 90% 全站自动停止。';
    }
  }

  function renderVisitors(v, t) {
    const row = $('#statRow');
    row.innerHTML = '';
    const items = [
      { b: fmtNum(v.today), s: '今日访问' },
      { b: fmtNum(v.todayUniq), s: '今日独立' },
      { b: fmtNum(v.monthUniq), s: '本月独立 IP' },
      { b: fmtBytes(t.up), s: '本月上传' },
      { b: fmtBytes(t.down), s: '本月下载' },
    ];
    items.forEach((i) => {
      const d = document.createElement('div');
      d.className = 'stat';
      d.innerHTML = '<b></b><span></span>';
      $('b', d).textContent = i.b;
      $('span', d).textContent = i.s;
      row.appendChild(d);
    });

    const sp = $('#spark');
    sp.innerHTML = '';
    const days = v.days || [];
    const max = Math.max(1, ...days.map((d) => d.v));
    days.forEach((d) => {
      const col = document.createElement('div');
      col.className = 'col';
      const bar = document.createElement('div');
      bar.className = 'bar';
      bar.style.height = Math.max(4, (d.v / max) * 78) + 'px';
      bar.title = d.d + ' · ' + d.v + ' 次访问';
      const lb = document.createElement('div');
      lb.className = 'lb';
      lb.textContent = d.d ? d.d.slice(5) : '';
      col.appendChild(bar); col.appendChild(lb);
      sp.appendChild(col);
    });

    const geo = $('#geo');
    geo.innerHTML = '';
    (v.countries || []).forEach((c) => {
      const g = document.createElement('span');
      g.className = 'g';
      g.innerHTML = '<span></span><i></i>';
      $('span', g).textContent = c[0] || '未知';
      $('i', g).textContent = c[1] + ' 次';
      geo.appendChild(g);
    });
    Object.entries(v.devices || {}).forEach(([k, n]) => {
      const g = document.createElement('span');
      g.className = 'g';
      g.innerHTML = '<span></span><i></i>';
      $('span', g).textContent = k;
      $('i', g).textContent = n + ' 次';
      geo.appendChild(g);
    });
    $('#paramFresh').textContent = '更新于 ' + fmtDate(Date.now());
  }

  function renderServer(s) {
    const row = $('#srvRow');
    row.innerHTML = '';
    if (!s || !s.ts) {
      $('#srvFresh').textContent = '尚未收到上报';
      row.innerHTML = '<div class="empty">服务器上报脚本还没跑起来</div>';
      return;
    }
    $('#srvFresh').textContent = fmtAgo(s.ts);
    const items = [
      { b: fmtBytes(s.diskUsed), s: '磁盘已用' },
      { b: fmtBytes(s.diskTotal), s: '磁盘总量' },
      { b: fmtBytes(s.memUsed), s: '内存已用' },
      { b: (s.load1 || 0).toFixed(2), s: '负载 1 分钟' },
      { b: fmtBytes(s.netOutMonth), s: '本月出站' },
      { b: Math.floor((s.uptime || 0) / 86400) + ' 天', s: '已运行' },
    ];
    items.forEach((i) => {
      const d = document.createElement('div');
      d.className = 'stat';
      d.innerHTML = '<b></b><span></span>';
      $('b', d).textContent = i.b;
      $('span', d).textContent = i.s;
      row.appendChild(d);
    });
  }

  async function loadParams() {
    const r = await call('/api/status');
    if (!r.ok) {
      if (r.error === 'NO_AUTH') {
        state.paramTok = '';
        sessionStorage.removeItem(SS.ptok);
        sessionStorage.removeItem(SS.par);
        go('params');
        return;
      }
      if (r.message) toast(r.message, true);
      return;
    }
    applyBlocked(r.quota.blocked, r.quota.worst);
    renderQuota(r.quota);
    renderVisitors(r.visitors || { today: 0, todayUniq: 0, monthUniq: 0, days: [], countries: [], devices: {} }, r.traffic || { up: 0, down: 0 });
    renderServer(r.server);
  }

  /* ---------- 事件 ---------- */
  function bind() {
    $$('[data-go]').forEach((el) => {
      el.addEventListener('click', (e) => { e.preventDefault(); go(el.dataset.go); });
    });

    $('#recSaveBtn').onclick = () => saveRecord();
    $('#recDelBtn').onclick = () => deleteRecord();

    $('#recUploadBtn').onclick = () => $('#recFileInput').click();
    $('#recFileInput').onchange = (e) => {
      const fs = Array.from(e.target.files || []);
      for (const f of fs) {
        if (f.size > 80 * 1024 * 1024) { toast('「' + f.name + '」超过 80MB，已跳过', true); continue; }
        state.atts.push({ file: f, name: f.name, size: f.size });
      }
      e.target.value = '';
      renderAtts();
      $('#recState').textContent = '有 ' + state.atts.filter((a) => a.file).length + ' 个附件待上传';
    };

    // 已存记录面板：新建
    const head = $('.saved-panel .panel-head');
    const nb = document.createElement('button');
    nb.type = 'button';
    nb.className = 'link-soft';
    nb.textContent = '+ 新建';
    nb.onclick = () => resetEditor();
    head.appendChild(nb);

    const dz = $('#dropZone'), fi = $('#fileInput');
    dz.onclick = () => fi.click();
    fi.onchange = (e) => { addPicked(Array.from(e.target.files || [])); e.target.value = ''; };
    ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('over'); }));
    dz.addEventListener('drop', (e) => {
      if (e.dataTransfer && e.dataTransfer.files) addPicked(Array.from(e.dataTransfer.files));
    });

    $('#fileUploadBtn').onclick = () => doUpload();

    window.addEventListener('hashchange', () => {
      const v = (location.hash || '#home').replace('#', '') || 'home';
      if (v !== state.view) go(v, true);
    });
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's' && state.view === 'records') {
        e.preventDefault(); saveRecord();
      }
    });
  }

  /* ---------- 主界面构图自适应 ---------- */
  function fitScene() {
    const svg = $('.scene-svg');
    if (!svg) return;
    const r = window.innerWidth / Math.max(1, window.innerHeight);
    if (r < 0.78) svg.setAttribute('viewBox', '706 16 470 1010');
    else if (r < 1.05) svg.setAttribute('viewBox', '170 -10 1190 960');
    else svg.setAttribute('viewBox', '0 0 1440 900');
  }

  /* ---------- 启动 ---------- */
  (async function boot() {
    bind();
    fitScene();
    window.addEventListener('resize', fitScene);
    const hashView = (location.hash || '#home').replace('#', '') || 'home';
    const first = ['home', 'records', 'files', 'params'].includes(hashView) ? hashView : 'home';

    const ping = await pickApi();
    if (!ping) {
      toast('后台连接失败，请检查网络后刷新', true);
    } else {
      applyBlocked(ping.blocked, ping.worst);
      fetch(state.api + '/api/ping?v=1', { cache: 'no-store' }).catch(() => {});
    }
    go(first, true);
    if (!location.hash) location.hash = 'home';
  })();
})();
