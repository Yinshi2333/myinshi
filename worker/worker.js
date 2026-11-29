/* ============================================================
 * 引识 Yinshi · API Worker
 * 存储：Cloudflare R2（绑定名 BUCKET）
 * 环境变量：PAGE_PW / MASTER_PW / SECRET / PUSH_KEY
 * 功能：记录 CRUD、文件上传下载、访客统计、额度保护（≥90% 全站停机）
 * ============================================================ */

const TE = new TextEncoder();

/* ---------- 免费额度（硬上限） ---------- */
const LIMIT = {
  r2Bytes: 10 * 1024 ** 3,        // R2 存储 10 GB / 月
  r2Write: 1000000,               // Class A 写操作 100 万 / 月
  r2Read: 10000000,               // Class B 读操作 1000 万 / 月
  diskBytes: 0,                   // 甲骨文磁盘：以服务器上报的总量为准
  egress: 10 * 1024 ** 4,         // 甲骨文出站 10 TB / 月
};
const GUARD_AT = 0.9;             // 达到 90% 即锁站
const MAX_FILE = 80 * 1024 * 1024;
const DL_TTL = 6 * 60 * 60;       // 下载签名 6 小时
const TOKEN_TTL = 7 * 24 * 3600;  // 登录令牌 7 天

const K = {
  records: '_data/records.json',
  files: '_data/files.json',
  stats: '_data/stats.json',
  server: '_data/server.json',
};

/* ---------- 基础工具 ---------- */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,X-Token,X-Push-Key,X-Param',
  'Access-Control-Max-Age': '86400',
};

function jsonOut(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS, ...extra },
  });
}
const err = (code, msg, status = 400, extra = {}) => jsonOut({ ok: false, error: code, message: msg, ...extra }, status);

function uid(n = 12) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
function bufFromHex(h) {
  const b = new Uint8Array(h.length / 2);
  for (let i = 0; i < b.length; i++) b[i] = parseInt(h.substr(i * 2, 2), 16);
  return b;
}
function safeEqual(a, b) {
  const x = String(a), y = String(b);
  if (x.length !== y.length) return false;
  let r = 0;
  for (let i = 0; i < x.length; i++) r |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return r === 0;
}
async function hmac(msg, secret) {
  const key = await crypto.subtle.importKey('raw', TE.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, TE.encode(msg)));
}
async function hashPw(pw, saltHex) {
  const key = await crypto.subtle.importKey('raw', TE.encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: bufFromHex(saltHex), iterations: 12000, hash: 'SHA-256' }, key, 256);
  return hex(bits);
}
const isMaster = (env, pw) => safeEqual(pw || '', env.MASTER_PW || '\u0000none');

/* ---------- R2 读写 ---------- */
async function getJson(env, key, dflt) {
  const o = await env.BUCKET.get(key);
  if (!o) return dflt;
  try { return JSON.parse(await o.text()); } catch { return dflt; }
}
async function putJson(env, key, obj) {
  await env.BUCKET.put(key, JSON.stringify(obj), { httpMetadata: { contentType: 'application/json' } });
}

/* 统计 ---------- */
/* 按北京时间（UTC+8）划天/月：否则凌晨 0-8 点的访问会被算到前一天的桶里 */
const TZ_MS = 8 * 3600000;
const tzNow = () => new Date(Date.now() + TZ_MS);
const monthKey = (d) => (d ? new Date(d) : tzNow()).toISOString().slice(0, 7);
const dayKey = (d) => (d ? new Date(d) : tzNow()).toISOString().slice(0, 10);
/* 访客明细按天分片存储：每次访问只读写当天那个文件，历史再多也不影响写入速度 */
const visitKey = (d) => `_data/visits/${d}.json`;
const DAY_CAP = 2000;      // 单日最多保留条数
const KEEP_DAYS = 365;     // 明细保留天数（按天分片后可安全放大）
const emptyStats = () => ({ m: monthKey(), up: 0, down: 0, writes: 0, reads: 0, ips: [], days: {}, vdays: {} });

/* UA 粗解析：够用即可，不引第三方库 */
function osOf(ua) {
  const s = ua.toLowerCase();
  if (/windows nt 10|windows nt 11/.test(s)) return 'Windows 10/11';
  if (/windows/.test(s)) return 'Windows';
  if (/iphone/.test(s)) return 'iPhone';
  if (/ipad/.test(s)) return 'iPad';
  if (/android/.test(s)) return 'Android';
  if (/mac os x|macintosh/.test(s)) return 'macOS';
  if (/linux/.test(s)) return 'Linux';
  if (/harmony/.test(s)) return 'HarmonyOS';
  return '未知系统';
}
function brOf(ua) {
  const s = ua;
  if (/MicroMessenger/i.test(s)) return '微信';
  if (/QuarkPC|Quark/i.test(s)) return '夸克';
  if (/QQBrowser/i.test(s)) return 'QQ浏览器';
  if (/Edg\//i.test(s)) return 'Edge';
  if (/Chrome\//i.test(s) && !/Edg|OPR/.test(s)) return 'Chrome';
  if (/Firefox\//i.test(s)) return 'Firefox';
  if (/Safari\//i.test(s)) return 'Safari';
  return '其它';
}


async function loadStats(env) {
  const s = await getJson(env, K.stats, null);
  const st = s && typeof s === 'object' ? s : emptyStats();
  st.days = st.days || {};
  st.ips = st.ips || [];
  st.vdays = st.vdays || {};          // 明细索引：{ 'YYYY-MM-DD': 条数 }
  delete st.recent;                    // 旧版的单数组明细已废弃，迁到按天分片
  if (st.m !== monthKey()) { st.m = monthKey(); st.up = 0; st.down = 0; st.writes = 0; st.reads = 0; st.ips = []; }
  // 只保留最近 14 天的聚合统计
  const keys = Object.keys(st.days).sort();
  while (keys.length > 14) delete st.days[keys.shift()];
  // 明细索引最多留 KEEP_DAYS 天
  const vk = Object.keys(st.vdays).sort();
  while (vk.length > KEEP_DAYS) delete st.vdays[vk.shift()];
  return st;
}
/* 读取某天的访客明细 */
async function loadDay(env, d) {
  const a = await getJson(env, visitKey(d), []);
  return Array.isArray(a) ? a : [];
}
/* 清理超过保留天数的分片文件（仅在跨天时触发，不增加日常开销） */
async function pruneVisits(env, st) {
  const cutoff = Date.now() - KEEP_DAYS * 86400000;
  const old = Object.keys(st.vdays).filter((d) => {
    const t = Date.parse(d + 'T00:00:00+08:00');
    return !isNaN(t) && t < cutoff;
  });
  if (!old.length) return;
  for (const d of old) {
    try { await env.BUCKET.delete(visitKey(d)); } catch (e) { /* 忽略单个失败 */ }
    delete st.vdays[d];
  }
  await saveStats(env, st);
}
async function saveStats(env, st) { await putJson(env, K.stats, st); }

async function touchVisit(request, env) {
  try {
    const d = dayKey();
    const ip = request.headers.get('CF-Connecting-IP') || '0';
    const uaRaw = request.headers.get('User-Agent') || '';

    /* 第一轮：并行读取聚合统计与当天分片（原来是串行，白等多一次往返） */
    const [st, list] = await Promise.all([loadStats(env), loadDay(env, d)]);

    const day = st.days[d] || (st.days[d] = { v: 0, u: 0, c: {}, dev: {} });
    day.v++;
    const h = (await hmac(ip, env.SECRET || 'x')).slice(0, 12);
    if (!st.ips.includes(h)) {
      st.ips.push(h);
      day.u++;
      if (st.ips.length > 2000) st.ips.shift();
    }
    const cf = request.cf || {};
    const country = cf.country || '未知';
    day.c[country] = (day.c[country] || 0) + 1;
    const ua = uaRaw.toLowerCase();
    const dev = /mobile|android|iphone|ipad|harmony/.test(ua) ? '移动端' : '桌面端';
    day.dev[dev] = (day.dev[dev] || 0) + 1;

    /* 明细记录：写入「当天」分片，历史再多也不拖慢写入 */
    list.unshift({
      t: Date.now(),
      ip: ip === '0' ? '未知' : ip,
      cc: cf.country || '',
      reg: cf.region || '',
      city: cf.city || '',
      dev: dev,
      os: osOf(uaRaw),
      br: brOf(uaRaw),
      p: new URL(request.url).pathname,
    });
    if (list.length > DAY_CAP) list.length = DAY_CAP;

    st.vdays[d] = list.length;
    const dayChanged = st.lastDay !== d;
    st.lastDay = d;

    /* 第二轮：并行写回两个对象 */
    await Promise.all([
      putJson(env, visitKey(d), list),
      saveStats(env, st),
    ]);

    if (dayChanged) { try { await pruneVisits(env, st); } catch (e) {} }
  } catch (e) { /* 统计失败不影响主流程 */ }
}

/* ---------- 额度 ---------- */
function buildQuota(st, server, records, files) {
  let used = 0;
  for (const f of files) used += Number(f.size) || 0;
  for (const r of records) used += TE.encode(r.body || '').length;

  const diskTotal = Number(server && server.diskTotal) || 0;
  const diskUsed = Number(server && server.diskUsed) || 0;
  const egress = Number(server && server.netOutMonth) || 0;

  const items = [
    { k: 'r2', label: 'Cloudflare R2 存储', unit: 'B', used: used, limit: LIMIT.r2Bytes },
    { k: 'r2w', label: 'R2 写入次数（本月）', unit: 'n', used: st.writes || 0, limit: LIMIT.r2Write },
    { k: 'r2r', label: 'R2 读取次数（本月）', unit: 'n', used: st.reads || 0, limit: LIMIT.r2Read },
    { k: 'disk', label: '甲骨文磁盘已用', unit: 'B', used: diskUsed, limit: diskTotal || 0 },
    { k: 'egress', label: '甲骨文出站流量（本月）', unit: 'B', used: egress, limit: LIMIT.egress },
  ].map((it) => ({ ...it, pct: it.limit > 0 ? Math.min(1, it.used / it.limit) : 0 }));

  const worst = items.reduce((a, b) => (b.pct > a.pct ? b : a), items[0]);
  return {
    items,
    worst: { k: worst.k, label: worst.label, pct: worst.pct },
    blocked: worst.pct >= GUARD_AT,
    guardAt: GUARD_AT,
    serverTs: (server && server.ts) || 0,
  };
}

async function checkQuota(env) {
  const [st, server, records, files] = await Promise.all([
    loadStats(env), getJson(env, K.server, null),
    getJson(env, K.records, []), getJson(env, K.files, []),
  ]);
  return buildQuota(st, server, records, files);
}

/* ---------- 防爆破（同一 IP + UA 连续错 8 次，锁 15 分钟） ---------- */
const RL = { max: 8, window: 10 * 60 * 1000, block: 15 * 60 * 1000 };

async function rlId(request, env) {
  const ip = request.headers.get('CF-Connecting-IP') || '0';
  const ua = (request.headers.get('User-Agent') || '').slice(0, 60);
  return (await hmac(`rl|${ip}|${ua}`, env.SECRET || 'x')).slice(0, 20);
}

async function rlCheck(env, request) {
  const id = await rlId(request, env);
  const st = (await getJson(env, '_data/rl.json', null)) || { e: {} };
  if (!st.e) st.e = {};
  const rec = st.e[id];
  if (rec && rec.u && rec.u > Date.now()) {
    return { id, ok: false, wait: Math.max(1, Math.ceil((rec.u - Date.now()) / 60000)), st };
  }
  return { id, ok: true, st };
}

async function rlFail(env, id, st) {
  const now = Date.now();
  const rec = st.e[id] || { f: 0, t: now, u: 0 };
  if (now - rec.t > RL.window) { rec.f = 0; rec.t = now; }
  rec.f += 1;
  if (rec.f >= RL.max) { rec.u = now + RL.block; rec.f = 0; rec.t = now; }
  st.e[id] = rec;
  for (const k of Object.keys(st.e)) {
    const v = st.e[k];
    if ((!v.u || v.u < now) && now - v.t > 3600000) delete st.e[k];
  }
  try { await putJson(env, '_data/rl.json', st); } catch (e) {}
}

async function rlClear(env, id, st) {
  if (!st.e[id]) return;
  delete st.e[id];
  try { await putJson(env, '_data/rl.json', st); } catch (e) {}
}

async function guardPw(env, request, pw, salt, hash) {
  const rl = await rlCheck(env, request);
  if (!rl.ok) return { blocked: true, wait: rl.wait };
  const ok = isMaster(env, pw) || safeEqual(await hashPw(pw, salt), hash);
  if (!ok) { await rlFail(env, rl.id, rl.st); return { ok: false }; }
  await rlClear(env, rl.id, rl.st);
  return { ok: true };
}

/* ---------- 令牌 ----------
   字符串格式仍是 exp.sig，但作用域被编进签名：sig = HMAC(`tok|exp|scope`)。
   同一串令牌只对签发它的作用域有效，因此「记录页密码」换到的令牌
   打不开文件接口，反之亦然；主人密码签发 scope=all。 */
async function issueToken(env, scope) {
  const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL;
  const sig = await hmac(`tok|${exp}|${scope}`, env.SECRET || '');
  return `${exp}.${sig}`;
}
async function tokenScope(env, req) {
  const t = req.headers.get('X-Token') || '';
  const [exp, sig] = t.split('.');
  if (!exp || !sig) return null;
  if (Number(exp) * 1000 < Date.now()) return null;
  for (const s of ['all', 'rec', 'fil']) {
    if (safeEqual(sig, await hmac(`tok|${exp}|${s}`, env.SECRET || ''))) return s;
  }
  return null;
}
async function validToken(env, req, need) {
  const s = await tokenScope(env, req);
  if (!s) return false;
  if (!need) return true;
  return s === 'all' || s === need;
}
async function issueParamToken(env) {
  const exp = Math.floor(Date.now() / 1000) + 2 * 3600;
  const sig = await hmac(`param|${exp}`, env.SECRET || '');
  return `${exp}.${sig}`;
}
async function validParamToken(env, req) {
  const t = req.headers.get('X-Param') || '';
  const [exp, sig] = t.split('.');
  if (!exp || !sig) return false;
  if (Number(exp) * 1000 < Date.now()) return false;
  return safeEqual(sig, await hmac(`param|${exp}`, env.SECRET || ''));
}
async function dlUrl(env, id) {
  const exp = Math.floor(Date.now() / 1000) + DL_TTL;
  const sig = (await hmac(`dl|${id}|${exp}`, env.SECRET || '')).slice(0, 32);
  return `/api/dl/${id}?e=${exp}&s=${sig}`;
}

/* ---------- 主入口 ---------- */
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    try {
      if (path === '/api/health' || (path === '/' && request.method === 'GET')) {
        const q = await checkQuota(env);
        return jsonOut({ ok: true, service: 'yinshi-api', v: 2, blocked: q.blocked });
      }

      /* 访问上报 + 全局状态
         访客统计写入放后台：前端是 fire-and-forget 上报，不必等 R2 读写完成再回响应。
         本地直调 fetch(request, env) 时没有 ctx，退回串行 await 以兼容测试。 */
      if (path === '/api/ping') {
        if (url.searchParams.get('v') === '1') {
          if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(touchVisit(request, env));
          else await touchVisit(request, env);
        }
        const q = await checkQuota(env);
        return jsonOut({ ok: true, blocked: q.blocked, worst: q.worst, guardAt: q.guardAt });
      }

      /* 参数页密码（未设置 PARAM_PW 时保持旧的公开行为） */
      if (path === '/api/params/auth' && request.method === 'POST') {
        const q0 = await checkQuota(env);
        if (q0.blocked) return err('QUOTA_LOCK', '额度已达保护线，功能已锁定', 403, { quota: q0 });
        if (!env.PARAM_PW) return jsonOut({ ok: true, token: 'open' });
        const b0 = await request.json().catch(() => ({}));
        const pw0 = String(b0.pw || '');
        const rl0 = await rlCheck(env, request);
        if (!rl0.ok) return err('TOO_MANY', '尝试过于频繁，请 ' + rl0.wait + ' 分钟后再试', 429);
        if (safeEqual(pw0, env.PARAM_PW)) {
          await rlClear(env, rl0.id, rl0.st);
          return jsonOut({ ok: true, token: await issueParamToken(env) });
        }
        await rlFail(env, rl0.id, rl0.st);
        return err('BAD_PW', '密码不正确', 401);
      }

      /* 参数页数据 */
      if (path === '/api/status') {
        if (env.PARAM_PW) {
          const okp = (await validParamToken(env, request)) || (await validToken(env, request, 'all'));
          if (!okp) return err('NO_AUTH', '请先输入参数页密码', 401);
        }
        const [q, st, server, todayList] = await Promise.all([
          checkQuota(env), loadStats(env), getJson(env, K.server, null), loadDay(env, dayKey()),
        ]);
        const days = Object.entries(st.days).sort().slice(-7).map(([d, v]) => ({ d, v: v.v || 0, u: v.u || 0 }));
        const today = st.days[dayKey()] || { v: 0, u: 0, c: {}, dev: {} };
        const topCountries = Object.entries(today.c || {}).sort((a, b) => b[1] - a[1]).slice(0, 5);
        /* 可选日期列表：按天分片后可以回看很久以前 */
        const vdays = Object.keys(st.vdays || {}).sort().reverse()
          .map((d) => ({ d, n: st.vdays[d] || 0 })).slice(0, 365);
        return jsonOut({
          ok: true, quota: q, server: server || null,
          visitors: {
            today: today.v || 0, todayUniq: today.u || 0,
            monthUniq: st.ips.length, days,
            countries: topCountries, devices: today.dev || {},
            recent: todayList.slice(0, 500),
            recentTotal: st.vdays[dayKey()] || todayList.length,
            vdays,
          },
          traffic: { up: st.up || 0, down: st.down || 0 },
        });
      }

      /* 指定日期的访客明细（参数页翻历史用） */
      if (path === '/api/visits') {
        if (env.PARAM_PW) {
          const okp = (await validParamToken(env, request)) || (await validToken(env, request, 'all'));
          if (!okp) return err('NO_AUTH', '请先输入参数页密码', 401);
        }
        const d = String(url.searchParams.get('d') || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return err('BAD_DATE', '日期格式应为 YYYY-MM-DD', 400);
        const list = await loadDay(env, d);
        return jsonOut({ ok: true, d, total: list.length, list: list.slice(0, 500) });
      }

      /* 文件页口令：FILE_PW 单独一把（未设置时回落到 PAGE_PW / 主人密码） */
      if (path === '/api/fileauth' && request.method === 'POST') {
        const qf = await checkQuota(env);
        if (qf.blocked) return err('QUOTA_LOCK', '额度已达保护线，功能已锁定', 403, { quota: qf });
        const bf = await request.json().catch(() => ({}));
        const pwf = String(bf.pw || '');
        const rlf = await rlCheck(env, request);
        if (!rlf.ok) return err('TOO_MANY', '尝试过于频繁，请 ' + rlf.wait + ' 分钟后再试', 429);
        if (safeEqual(pwf, env.FILE_PW || env.PAGE_PW || '') || isMaster(env, pwf)) {
          await rlClear(env, rlf.id, rlf.st);
          const scf = isMaster(env, pwf) ? 'all' : 'fil';
          return jsonOut({ ok: true, token: await issueToken(env, scf), scope: scf });
        }
        await rlFail(env, rlf.id, rlf.st);
        return err('BAD_PW', '密码不正确', 401);
      }

      /* 整站密码 */
      if (path === '/api/auth' && request.method === 'POST') {
        const q = await checkQuota(env);
        if (q.blocked) return err('QUOTA_LOCK', '额度已达保护线，功能已锁定', 403, { quota: q });
        const body = await request.json().catch(() => ({}));
        const pw = String(body.pw || '');
        const rl = await rlCheck(env, request);
        if (!rl.ok) return err('TOO_MANY', '尝试过于频繁，请 ' + rl.wait + ' 分钟后再试', 429);
        if (safeEqual(pw, env.PAGE_PW || '') || isMaster(env, pw)) {
          await rlClear(env, rl.id, rl.st);
          const sc = isMaster(env, pw) ? 'all' : 'rec';
          return jsonOut({ ok: true, token: await issueToken(env, sc), scope: sc });
        }
        await rlFail(env, rl.id, rl.st);
        return err('BAD_PW', '密码不正确', 401);
      }

      /* ---------- 记录 ---------- */
      if (path === '/api/list') {
        const kind0 = url.searchParams.get('kind') || 'records';
        if (!(await validToken(env, request, kind0 === 'records' ? 'rec' : 'fil')))
          return err('NO_AUTH', '请先进入页面', 401);
        const kind = kind0;
        if (kind === 'records') {
          const records = await getJson(env, K.records, []);
          const files = await getJson(env, K.files, []);
          const items = records.map((r) => ({
            id: r.id, name: r.name, ts: r.ts, upd: r.upd || r.ts,
            att: files.filter((f) => f.rid === r.id).length,
          })).sort((a, b) => (b.upd || 0) - (a.upd || 0));
          return jsonOut({ ok: true, items });
        }
        const files = await getJson(env, K.files, []);
        const items = files.filter((f) => !f.rid).map((f) => ({
          id: f.id, name: f.name, note: f.note, size: f.size, type: f.type, ts: f.ts,
        })).sort((a, b) => b.ts - a.ts);
        return jsonOut({ ok: true, items });
      }

      if (path === '/api/record/open' && request.method === 'POST') {
        if (!(await validToken(env, request, 'rec'))) return err('NO_AUTH', '请先进入页面', 401);
        if ((await checkQuota(env)).blocked) return err('QUOTA_LOCK', '额度已达保护线，功能已锁定', 403);
        const body = await request.json().catch(() => ({}));
        const records = await getJson(env, K.records, []);
        const rec = records.find((r) => r.id === body.id);
        if (!rec) return err('NOT_FOUND', '记录不存在', 404);
        const pw = String(body.pw || '');
        const g = await guardPw(env, request, pw, rec.salt, rec.hash);
        if (g.blocked) return err('TOO_MANY', '尝试过于频繁，请 ' + g.wait + ' 分钟后再试', 429);
        if (!g.ok) return err('BAD_PW', '密码不正确', 401);
        const files = await getJson(env, K.files, []);
        const att = [];
        for (const f of files.filter((x) => x.rid === rec.id)) {
          att.push({ id: f.id, name: f.name, size: f.size, type: f.type, url: await dlUrl(env, f.id) });
        }
        return jsonOut({ ok: true, record: { id: rec.id, name: rec.name, note: rec.note, body: rec.body, ts: rec.ts, upd: rec.upd }, att, master: isMaster(env, pw) });
      }

      if (path === '/api/record/save' && request.method === 'POST') {
        if (!(await validToken(env, request, 'rec'))) return err('NO_AUTH', '请先进入页面', 401);
        if ((await checkQuota(env)).blocked) return err('QUOTA_LOCK', '额度已达保护线，功能已锁定', 403);
        const b = await request.json().catch(() => ({}));
        const name = String(b.name || '').trim();
        if (!name) return err('EMPTY_NAME', '请填写记录名称');
        const note = String(b.note || '');
        const cont = String(b.body || '');
        const pw = String(b.pw || '');
        const records = await getJson(env, K.records, []);
        const now = Date.now();

        if (b.id) {
          const rec = records.find((r) => r.id === b.id);
          if (!rec) return err('NOT_FOUND', '记录不存在', 404);
          const g = await guardPw(env, request, pw, rec.salt, rec.hash);
          if (g.blocked) return err('TOO_MANY', '尝试过于频繁，请 ' + g.wait + ' 分钟后再试', 429);
          if (!g.ok) return err('BAD_PW', '密码不正确', 401);
          rec.name = name; rec.note = note; rec.body = cont; rec.upd = now;
          if (!isMaster(env, pw)) { rec.salt = uid(8); rec.hash = await hashPw(pw, rec.salt); }
          await putJson(env, K.records, records);
          return jsonOut({ ok: true, id: rec.id });
        }

        if (pw.length < 1) return err('EMPTY_PW', '请为该记录设置密码');
        const salt = uid(8);
        const rec = { id: uid(8), name, note, body: cont, salt, hash: await hashPw(pw, salt), ts: now, upd: now };
        records.push(rec);
        await putJson(env, K.records, records);
        return jsonOut({ ok: true, id: rec.id });
      }

      if (path === '/api/record/delete' && request.method === 'POST') {
        if (!(await validToken(env, request, 'rec'))) return err('NO_AUTH', '请先进入页面', 401);
        if ((await checkQuota(env)).blocked) return err('QUOTA_LOCK', '额度已达保护线，功能已锁定', 403);
        const b = await request.json().catch(() => ({}));
        const records = await getJson(env, K.records, []);
        const rec = records.find((r) => r.id === b.id);
        if (!rec) return err('NOT_FOUND', '记录不存在', 404);
        const pw = String(b.pw || '');
        const g = await guardPw(env, request, pw, rec.salt, rec.hash);
        if (g.blocked) return err('TOO_MANY', '尝试过于频繁，请 ' + g.wait + ' 分钟后再试', 429);
        if (!g.ok) return err('BAD_PW', '密码不正确', 401);
        const files = await getJson(env, K.files, []);
        const keep = [], drop = [];
        for (const f of files) (f.rid === rec.id ? drop : keep).push(f);
        for (const f of drop) await env.BUCKET.delete(f.key);
        await putJson(env, K.files, keep);
        await putJson(env, K.records, records.filter((r) => r.id !== rec.id));
        return jsonOut({ ok: true });
      }

      /* ---------- 文件 ---------- */
      if (path === '/api/file/upload' && request.method === 'POST') {
        if (!(await validToken(env, request, 'fil'))) return err('NO_AUTH', '请先进入页面', 401);
        const q = await checkQuota(env);
        if (q.blocked) return err('QUOTA_LOCK', '额度已达保护线，功能已锁定', 403, { quota: q });

        const form = await request.formData();
        const file = form.get('file');
        if (!file || typeof file === 'string') return err('NO_FILE', '没有收到文件');
        if (file.size > MAX_FILE) return err('TOO_BIG', `单个文件不能超过 ${MAX_FILE / 1024 / 1024}MB`);
        const name = String(form.get('name') || '').trim() || file.name;
        const note = String(form.get('note') || '');
        const pw = String(form.get('pw') || '');
        const rid = String(form.get('rid') || '');
        if (pw.length < 1) return err('EMPTY_PW', '请为该文件设置密码');

        // 上传前预估额度：超过 90% 直接拒绝，避免写爆
        const r2Item = q.items.find((i) => i.k === 'r2');
        if (r2Item && r2Item.limit > 0) {
          const projected = (r2Item.used + file.size) / r2Item.limit;
          if (projected >= GUARD_AT) return err('QUOTA_LOCK', '存储将超过 90% 保护线，已拒绝上传', 403, { quota: q });
        }

        const id = uid(8);
        const key = `blob/${id}`;
        await env.BUCKET.put(key, await file.arrayBuffer(), {
          httpMetadata: { contentType: file.type || 'application/octet-stream' },
        });

        const salt = uid(8);
        const files = await getJson(env, K.files, []);
        files.push({
          id, rid: rid || '', name, note, key, filename: file.name,
          size: file.size, type: file.type || '', salt, hash: await hashPw(pw, salt), ts: Date.now(),
        });
        await putJson(env, K.files, files);

        const st = await loadStats(env);
        st.up = (st.up || 0) + file.size;
        st.writes = (st.writes || 0) + 2;
        await saveStats(env, st);
        return jsonOut({ ok: true, id, size: file.size });
      }

      if (path === '/api/file/open' && request.method === 'POST') {
        if (!(await validToken(env, request, 'fil'))) return err('NO_AUTH', '请先进入页面', 401);
        if ((await checkQuota(env)).blocked) return err('QUOTA_LOCK', '额度已达保护线，功能已锁定', 403);
        const b = await request.json().catch(() => ({}));
        const files = await getJson(env, K.files, []);
        const f = files.find((x) => x.id === b.id);
        if (!f) return err('NOT_FOUND', '文件不存在', 404);
        const pw = String(b.pw || '');
        const g = await guardPw(env, request, pw, f.salt, f.hash);
        if (g.blocked) return err('TOO_MANY', '尝试过于频繁，请 ' + g.wait + ' 分钟后再试', 429);
        if (!g.ok) return err('BAD_PW', '密码不正确', 401);
        return jsonOut({ ok: true, url: await dlUrl(env, f.id), name: f.name, filename: f.filename, size: f.size, note: f.note, type: f.type });
      }

      if (path === '/api/file/delete' && request.method === 'POST') {
        if (!(await validToken(env, request, 'fil'))) return err('NO_AUTH', '请先进入页面', 401);
        if ((await checkQuota(env)).blocked) return err('QUOTA_LOCK', '额度已达保护线，功能已锁定', 403);
        const b = await request.json().catch(() => ({}));
        const files = await getJson(env, K.files, []);
        const f = files.find((x) => x.id === b.id);
        if (!f) return err('NOT_FOUND', '文件不存在', 404);
        const pw = String(b.pw || '');
        const g = await guardPw(env, request, pw, f.salt, f.hash);
        if (g.blocked) return err('TOO_MANY', '尝试过于频繁，请 ' + g.wait + ' 分钟后再试', 429);
        if (!g.ok) return err('BAD_PW', '密码不正确', 401);
        await env.BUCKET.delete(f.key);
        await putJson(env, K.files, files.filter((x) => x.id !== f.id));
        return jsonOut({ ok: true });
      }

      /* 下载（签名链接，不走密码，链接 6 小时失效） */
      if (path.startsWith('/api/dl/')) {
        const id = path.slice('/api/dl/'.length);
        const e = url.searchParams.get('e') || '';
        const s = url.searchParams.get('s') || '';
        if (!e || Number(e) * 1000 < Date.now()) return err('EXPIRED', '链接已过期，请重新验证密码', 403);
        const expect = (await hmac(`dl|${id}|${e}`, env.SECRET || '')).slice(0, 32);
        if (!safeEqual(s, expect)) return err('BAD_SIG', '链接无效', 403);

        const files = await getJson(env, K.files, []);
        const f = files.find((x) => x.id === id);
        if (!f) return err('NOT_FOUND', '文件不存在', 404);
        const obj = await env.BUCKET.get(f.key);
        if (!obj) return err('NOT_FOUND', '文件已被清理', 404);

        try {
          const st = await loadStats(env);
          st.down = (st.down || 0) + (f.size || 0);
          st.reads = (st.reads || 0) + 1;
          await saveStats(env, st);
        } catch (e2) {}

        const fn = (f.filename || f.name || 'download').replace(/["\r\n]/g, '');
        return new Response(obj.body, {
          headers: {
            ...CORS,
            'Content-Type': f.type || 'application/octet-stream',
            'Content-Length': String(f.size || 0),
            'Content-Disposition': `attachment; filename="${encodeURIComponent(fn)}"; filename*=UTF-8''${encodeURIComponent(fn)}`,
            'Cache-Control': 'private, max-age=0',
          },
        });
      }

      /* 甲骨文服务器主动上报 */
      if (path === '/api/server/push' && request.method === 'POST') {
        if (!safeEqual(request.headers.get('X-Push-Key') || '', env.PUSH_KEY || '\u0000')) {
          return err('NO_AUTH', '推送密钥不正确', 401);
        }
        const b = await request.json().catch(() => ({}));
        const pick = (x) => (Number.isFinite(Number(x)) ? Number(x) : 0);
        const payload = {
          ts: Date.now(),
          host: String(b.host || 'oracle').slice(0, 60),
          diskTotal: pick(b.diskTotal), diskUsed: pick(b.diskUsed), diskFree: pick(b.diskFree),
          memTotal: pick(b.memTotal), memUsed: pick(b.memUsed),
          load1: pick(b.load1), uptime: pick(b.uptime),
          netIn: pick(b.netIn), netOut: pick(b.netOut),
          netInMonth: pick(b.netInMonth), netOutMonth: pick(b.netOutMonth),
          month: String(b.month || monthKey()).slice(0, 7),
        };
        await putJson(env, K.server, payload);
        const q = await checkQuota(env);
        return jsonOut({ ok: true, blocked: q.blocked, worst: q.worst });
      }

      return err('NOT_FOUND', '接口不存在', 404);
    } catch (e) {
      return err('SERVER_ERROR', String((e && e.message) || e), 500);
    }
  },
};
