'use strict';
/*
 * FLUXO server — backend API do app FLUXO.
 * Zero dependências: só a stdlib do Node (>=18).
 *
 * Auth (registro/login com senha hasheada scrypt + token Bearer),
 * feed, publicar vídeo (metadados + mediaUrl), curtir, comentar,
 * seguir, mensagens e LIVE (iniciar/chat/presente/encerrar).
 *
 * Persistência: arquivo JSON (FLUXO_DB). Bom pra começar e pra um
 * servidor pequeno; pra escalar, troque load()/save() por um banco
 * de verdade (Postgres/SQLite) mantendo as rotas.
 *
 * Honesto: os vídeos "demo" do feed inicial são catálogo de exemplo
 * (demo:true), não usuários online fingidos. LIVE só lista lives
 * reais iniciadas pela API.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = parseInt(process.env.PORT || '8787', 10);
const DB_FILE = process.env.FLUXO_DB || path.join(__dirname, 'data.json');
const CORS = process.env.FLUXO_CORS || '*';
const TOKEN_TTL_MS = 30 * 24 * 3600 * 1000;
const MAX_BODY = 256 * 1024;
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const FACEBOOK_APP_ID = process.env.FACEBOOK_APP_ID || '';
const FACEBOOK_APP_SECRET = process.env.FACEBOOK_APP_SECRET || '';
const STARTED_AT = Date.now();

// ---------- banco ----------
function seed() {
  const demo = [
    ['@lia.danca', 'Lia Sol', 'Tutorial de dança em 15 segundos, tenta aí!', '#danca #tutorial #fyp', 'batida do verão - DJ Lume', '💃', 'Dançar 💃'],
    ['@chef.marcus', 'Marcus Chef', 'Bolo de cenoura fofinho sem erro 🥕', '#receita #bolo', 'piano calmo - Theo', '🍰', 'Comer 🍰'],
    ['@ana.viagens', 'Ana Clara', 'Pôr do sol mais bonito que já vi 🌅', '#viagem #praia', 'violão acústico - Ana Clara', '🌅', 'Relaxar 🌿'],
    ['@humor.do.ze', 'Zé Humor', 'Quando a mãe chama pelo nome completo 😂', '#humor #comedia', 'som original - humor.do.ze', '😂', 'Rir 😂'],
    ['@felipe.ciencia', 'Felipe Ciência', 'Por que o céu é azul? Explico em 30s 🔭', '#ciencia #aprenda', 'som original - felipe.ciencia', '🔭', 'Aprender 💡'],
  ];
  return {
    users: {},        // username -> {username,name,bio,passHash,salt,createdAt}
    tokens: {},       // tokenHash -> {username,expiresAt}
    videos: demo.map((d, i) => ({
      id: 'demo' + (i + 1), username: d[0], name: d[1], caption: d[2], tags: d[3],
      song: d[4], emoji: d[5], mood: d[6], mediaUrl: '', duration: 15,
      likes: [], comments: [], shares: 0, reposts: [], demo: true, createdAt: Date.now() - (i + 1) * 3600000,
    })),
    follows: {},      // username -> [usernames]
    messages: [],     // {id,from,to,text,createdAt}
    lives: {},        // id -> {id,username,title,chat:[],hearts,startedAt,lastSeen,ended}
  };
}
let db;
try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
catch (e) { db = seed(); save(); }
// migração v7: bancos antigos ganham reposts/email/providers sem perder dados
db.users = db.users || {}; db.tokens = db.tokens || {}; db.videos = db.videos || [];
db.follows = db.follows || {}; db.messages = db.messages || []; db.lives = db.lives || {};
for (const v of db.videos) { v.likes = v.likes || []; v.comments = v.comments || []; v.reposts = v.reposts || []; }
function save() {
  try {
    fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db));
    fs.renameSync(tmp, DB_FILE);
  } catch (e) { console.error('save falhou:', e.message); }
}

// ---------- helpers ----------
const now = () => Date.now();
const id = (p) => p + crypto.randomBytes(8).toString('hex');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
function hashPass(pass, salt) { return crypto.scryptSync(pass, salt, 64).toString('hex'); }
function publicUser(u) {
  if (!u) return null;
  const followers = Object.keys(db.follows).filter((k) => (db.follows[k] || []).includes(u.username)).length;
  return { username: u.username, name: u.name, bio: u.bio || '', email: u.email || '',
    providers: Object.keys(u.providers || {}), followers, following: (db.follows[u.username] || []).length };
}
function publicVideo(v, me) {
  return {
    id: v.id, username: v.username, name: v.name, caption: v.caption, tags: v.tags,
    song: v.song, emoji: v.emoji, mood: v.mood, mediaUrl: v.mediaUrl, duration: v.duration,
    likes: v.likes.length, comments: v.comments.length, shares: v.shares, demo: !!v.demo,
    reposts: (v.reposts || []).length,
    repostedBy: (v.reposts || []).map((u) => ({ username: '@' + u, name: (db.users[u] && db.users[u].name) || u })),
    likedByMe: me ? v.likes.includes(me) : false,
    repostedByMe: me ? (v.reposts || []).includes(me) : false, createdAt: v.createdAt,
  };
}
function authUser(req) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) return null;
  const t = db.tokens[sha(h.slice(7))];
  if (!t || t.expiresAt < now()) return null;
  return db.users[t.username] || null;
}
function issueToken(username) {
  const token = crypto.randomBytes(32).toString('hex');
  db.tokens[sha(token)] = { username, expiresAt: now() + TOKEN_TTL_MS };
  return token;
}
const cleanUser = (s) => String(s || '').trim().toLowerCase().replace(/^@/, '');
const validUser = (s) => /^[a-z0-9_.]{3,30}$/.test(s);
const cleanEmail = (s) => String(s || '').trim().toLowerCase();
const validEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s);
const userByEmail = (email) => Object.values(db.users).find((u) => u.email && u.email === email);
function uniqueUsername(base) {
  let u = cleanUser(base).replace(/[^a-z0-9_.]/g, '').slice(0, 24) || 'fluxo';
  if (u.length < 3) u = (u + 'fluxo').slice(0, 24);
  let cand = u, n = 2;
  while (db.users[cand]) cand = u.slice(0, 24) + (n++);
  return cand;
}
async function verifyOAuth(provider, token) {
  // Verificação REAL no provedor. Sem app ID configurado no servidor,
  // retorna {error} honesto — nunca finge login social.
  if (provider === 'google') {
    if (!GOOGLE_CLIENT_ID) return { error: 'login Google não configurado no servidor (falta GOOGLE_CLIENT_ID)' };
    const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(token));
    if (!r.ok) return { error: 'token do Google inválido' };
    const j = await r.json();
    if (j.aud !== GOOGLE_CLIENT_ID) return { error: 'token do Google é de outro app' };
    return { providerId: String(j.sub), email: cleanEmail(j.email), name: j.name || '' };
  }
  if (provider === 'facebook') {
    if (!FACEBOOK_APP_ID || !FACEBOOK_APP_SECRET)
      return { error: 'login Facebook não configurado no servidor (faltam FACEBOOK_APP_ID/SECRET)' };
    const dbg = await fetch('https://graph.facebook.com/debug_token?input_token=' +
      encodeURIComponent(token) + '&access_token=' +
      encodeURIComponent(FACEBOOK_APP_ID + '|' + FACEBOOK_APP_SECRET));
    const dj = await dbg.json().catch(() => ({}));
    if (!dbg.ok || !dj.data || !dj.data.is_valid || String(dj.data.app_id) !== FACEBOOK_APP_ID)
      return { error: 'token do Facebook inválido' };
    const r = await fetch('https://graph.facebook.com/me?fields=id,name,email&access_token=' + encodeURIComponent(token));
    if (!r.ok) return { error: 'não consegui ler o perfil do Facebook' };
    const j = await r.json();
    return { providerId: String(j.id), email: cleanEmail(j.email), name: j.name || '' };
  }
  return { error: 'provedor desconhecido (use google ou facebook)' };
}

// rate limit simples por IP
const hits = new Map();
function rateLimited(ip) {
  const t = now(), arr = (hits.get(ip) || []).filter((x) => t - x < 60000);
  arr.push(t); hits.set(ip, arr);
  return arr.length > 240;
}

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': CORS,
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve) => {
    let data = '', tooBig = false;
    req.on('data', (ch) => { data += ch; if (data.length > MAX_BODY) tooBig = true; });
    req.on('end', () => {
      if (tooBig) return resolve(null);
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch (e) { resolve(null); }
    });
    req.on('error', () => resolve(null));
  });
}

// ---------- rotas ----------
async function route(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname.replace(/\/+$/, '') || '/';
  const seg = p.split('/').filter(Boolean).map(decodeURIComponent);
  const method = req.method;
  if (method === 'OPTIONS') return send(res, 204, {});
  if (rateLimited(req.socket.remoteAddress || '?')) return send(res, 429, { error: 'muitas requisições, espera um pouco' });

  if (p === '/' || p === '/api/health')
    return send(res, 200, { ok: true, app: 'FLUXO', version: '2.0.0', videos: db.videos.length,
      users: Object.keys(db.users).length, uptimeMs: now() - STARTED_AT, time: now(),
      auth: { email: true, google: !!GOOGLE_CLIENT_ID, facebook: !!(FACEBOOK_APP_ID && FACEBOOK_APP_SECRET) } });

  if (p === '/oauth/callback' && method === 'GET') {
    // Página de retorno do login Google/Facebook: lê o token do fragmento,
    // troca por um token FLUXO e mostra pra colar no app.
    // Registre ESTA URL (https://SEU-SERVIDOR/oauth/callback) como
    // redirect URI no Google Cloud Console / Facebook Login.
    const html = '<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">' +
      '<title>FLUXO login</title><body style="font-family:sans-serif;background:#07131F;color:#fff;padding:24px">' +
      '<h2>≋ FLUXO</h2><p id=m>Conectando…</p><textarea id=t rows=4 style="width:100%"></textarea>' +
      '<p><button onclick="navigator.clipboard.writeText(document.getElementById(\'t\').value)">Copiar token</button></p>' +
      '<script>const f=new URLSearchParams(location.hash.slice(1));' +
      'const prov=f.get("id_token")?"google":"facebook";' +
      'fetch("/api/auth/oauth",{method:"POST",headers:{"Content-Type":"application/json"},' +
      'body:JSON.stringify({provider:prov,idToken:f.get("id_token")||"",accessToken:f.get("access_token")||""})})' +
      '.then(r=>r.json()).then(j=>{if(j.token){document.getElementById("m").textContent=' +
      '"Conectado como @"+j.user.username+" — copia o token e cola no app FLUXO:";' +
      'document.getElementById("t").value=j.token;}else{document.getElementById("m").textContent="Erro: "+(j.error||"falhou");}})' +
      '.catch(e=>{document.getElementById("m").textContent="Erro de rede";});</script>';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(html);
  }
  const body = (method === 'GET' || method === 'DELETE') ? {} : await readBody(req);
  if (body === null) return send(res, 400, { error: 'JSON inválido ou corpo grande demais' });
  const me = authUser(req);
  const needAuth = () => { if (!me) { send(res, 401, { error: 'precisa entrar na conta' }); return true; } return false; };

  // --- auth ---
  if (p === '/api/auth/register' && method === 'POST') {
    const email = cleanEmail(body.email);
    let username = cleanUser(body.username);
    if (!username && email) username = uniqueUsername(email.split('@')[0]);
    const pass = String(body.password || '');
    if (email && !validEmail(email)) return send(res, 400, { error: 'e-mail inválido' });
    if (!validUser(username)) return send(res, 400, { error: 'usuário inválido (3-30 letras/números/_/.)' });
    if (pass.length < 6) return send(res, 400, { error: 'senha precisa de 6+ caracteres' });
    if (db.users[username]) return send(res, 409, { error: 'esse usuário já existe' });
    if (email && userByEmail(email)) return send(res, 409, { error: 'esse e-mail já tem conta — entra com ele' });
    const salt = crypto.randomBytes(16).toString('hex');
    db.users[username] = { username, email, providers: {}, name: String(body.name || username).slice(0, 60),
      bio: '', salt, passHash: hashPass(pass, salt), createdAt: now() };
    const token = issueToken(username); save();
    return send(res, 201, { token, user: publicUser(db.users[username]) });
  }
  if (p === '/api/auth/login' && method === 'POST') {
    // aceita usuário OU e-mail no campo username/email
    const ident = cleanEmail(body.email || body.username);
    const pass = String(body.password || '');
    const u = validEmail(ident) ? userByEmail(ident) : db.users[cleanUser(ident)];
    if (!u || !u.passHash || hashPass(pass, u.salt) !== u.passHash)
      return send(res, 401, { error: 'usuário/e-mail ou senha errados' });
    const token = issueToken(u.username); save();
    return send(res, 200, { token, user: publicUser(u) });
  }
  if (p === '/api/auth/oauth' && method === 'POST') {
    const provider = String(body.provider || '').toLowerCase();
    const tokenIn = String(body.idToken || body.accessToken || body.token || '');
    if (!tokenIn) return send(res, 400, { error: 'faltou o token do provedor' });
    let info;
    try { info = await verifyOAuth(provider, tokenIn); }
    catch (e) { return send(res, 502, { error: 'não consegui falar com o ' + provider }); }
    if (info.error) return send(res, 501, { error: info.error });
    let u = Object.values(db.users).find((x) => x.providers && x.providers[provider] === info.providerId);
    if (!u && info.email) u = userByEmail(info.email);
    if (!u) {
      const username = uniqueUsername((info.email || info.name || provider).split('@')[0]);
      u = { username, email: info.email || '', providers: {}, name: String(info.name || username).slice(0, 60),
        bio: '', salt: '', passHash: '', createdAt: now() };
      db.users[username] = u;
    }
    u.providers = u.providers || {}; u.providers[provider] = info.providerId;
    if (!u.email && info.email) u.email = info.email;
    const token = issueToken(u.username); save();
    return send(res, 200, { token, user: publicUser(u) });
  }
  if (p === '/api/me' && method === 'GET') { if (needAuth()) return; return send(res, 200, { user: publicUser(me) }); }
  if (p === '/api/me' && method === 'PATCH') {
    if (needAuth()) return;
    if (body.name !== undefined) me.name = String(body.name).slice(0, 60);
    if (body.bio !== undefined) me.bio = String(body.bio).slice(0, 160);
    save(); return send(res, 200, { user: publicUser(me) });
  }

  // --- feed / vídeos ---
  if (p === '/api/feed' && method === 'GET') {
    const limit = Math.min(50, Math.max(1, parseInt(url.searchParams.get('limit') || '20', 10) || 20));
    const mood = url.searchParams.get('mood') || '';
    let list = db.videos.slice().sort((a, b) => b.createdAt - a.createdAt);
    if (url.searchParams.get('following') === '1' && me) {
      const fol = new Set(db.follows[me.username] || []); fol.add(me.username);
      list = list.filter((v) => fol.has(cleanUser(v.username)));
    }
    if (mood && mood !== 'Tudo') list = list.filter((v) => v.mood === mood);
    return send(res, 200, { videos: list.slice(0, limit).map((v) => publicVideo(v, me && me.username)) });
  }
  if (p === '/api/videos' && method === 'POST') {
    if (needAuth()) return;
    const caption = String(body.caption || '').slice(0, 300);
    if (!caption) return send(res, 400, { error: 'legenda vazia' });
    const v = {
      id: id('v'), username: '@' + me.username, name: me.name, caption,
      tags: String(body.tags || '#fluxo').slice(0, 200), song: String(body.song || 'som original').slice(0, 120),
      emoji: String(body.emoji || '🎬').slice(0, 8), mood: String(body.mood || 'Tudo').slice(0, 40),
      mediaUrl: String(body.mediaUrl || '').slice(0, 500), // URL do arquivo (storage externo)
      duration: Math.min(600, Math.max(1, parseInt(body.duration, 10) || 15)),
      likes: [], comments: [], shares: 0, reposts: [], demo: false, createdAt: now(),
    };
    db.videos.unshift(v); save();
    return send(res, 201, { video: publicVideo(v, me.username) });
  }
  if (seg[0] === 'api' && seg[1] === 'videos' && seg[2]) {
    const v = db.videos.find((x) => x.id === seg[2]);
    if (!v) return send(res, 404, { error: 'vídeo não encontrado' });
    if (seg.length === 3 && method === 'GET') return send(res, 200, { video: publicVideo(v, me && me.username) });
    if (seg.length === 3 && method === 'DELETE') {
      if (needAuth()) return;
      if (cleanUser(v.username) !== me.username) return send(res, 403, { error: 'só o dono apaga' });
      db.videos = db.videos.filter((x) => x.id !== v.id); save();
      return send(res, 200, { ok: true });
    }
    if (seg[3] === 'like' && method === 'POST') {
      if (needAuth()) return;
      const i = v.likes.indexOf(me.username);
      if (i >= 0) v.likes.splice(i, 1); else v.likes.push(me.username);
      save(); return send(res, 200, { liked: i < 0, likes: v.likes.length });
    }
    if (seg[3] === 'share' && method === 'POST') { v.shares++; save(); return send(res, 200, { shares: v.shares }); }
    if (seg[3] === 'repost' && method === 'POST') {
      if (needAuth()) return;
      v.reposts = v.reposts || [];
      const i = v.reposts.indexOf(me.username);
      if (i >= 0) v.reposts.splice(i, 1); else v.reposts.push(me.username);
      save();
      return send(res, 200, { reposted: i < 0, reposts: v.reposts.length,
        repostedBy: v.reposts.map((u) => ({ username: '@' + u, name: (db.users[u] && db.users[u].name) || u })) });
    }
    if (seg[3] === 'reposts' && method === 'GET')
      return send(res, 200, { reposts: (v.reposts || []).length,
        repostedBy: (v.reposts || []).map((u) => ({ username: '@' + u, name: (db.users[u] && db.users[u].name) || u })) });
    if (seg[3] === 'comments' && method === 'GET')
      return send(res, 200, { comments: v.comments.slice(-200) });
    if (seg[3] === 'comments' && method === 'POST') {
      if (needAuth()) return;
      const text = String(body.text || '').trim().slice(0, 500);
      if (!text) return send(res, 400, { error: 'comentário vazio' });
      const cm = { id: id('c'), username: '@' + me.username, name: me.name, text, likes: 0, createdAt: now() };
      v.comments.push(cm); save();
      return send(res, 201, { comment: cm, comments: v.comments.length });
    }
  }

  // --- usuários / seguir / busca ---
  if (seg[0] === 'api' && seg[1] === 'users' && seg[2]) {
    const target = cleanUser(seg[2]);
    if (seg.length === 3 && method === 'GET') {
      const u = db.users[target];
      const vids = db.videos.filter((v) => cleanUser(v.username) === target);
      if (!u && !vids.length) return send(res, 404, { error: 'usuário não encontrado' });
      return send(res, 200, {
        user: u ? publicUser(u) : { username: target, name: vids[0].name, bio: '', followers: 0, following: 0 },
        videos: vids.map((v) => publicVideo(v, me && me.username)),
        repostedVideos: db.videos.filter((v) => (v.reposts || []).includes(target))
          .map((v) => publicVideo(v, me && me.username)),
        followingByMe: me ? (db.follows[me.username] || []).includes(target) : false,
      });
    }
    if (seg[3] === 'follow' && method === 'POST') {
      if (needAuth()) return;
      if (target === me.username) return send(res, 400, { error: 'não dá pra seguir você mesmo' });
      const list = db.follows[me.username] || (db.follows[me.username] = []);
      const i = list.indexOf(target);
      if (i >= 0) list.splice(i, 1); else list.push(target);
      save(); return send(res, 200, { following: i < 0 });
    }
  }
  if (p === '/api/search' && method === 'GET') {
    const q = (url.searchParams.get('q') || '').toLowerCase().replace('#', '');
    const videos = db.videos.filter((v) => !q ||
      (v.caption + ' ' + v.tags + ' ' + v.username + ' ' + v.name + ' ' + v.song).toLowerCase().includes(q));
    const users = Object.values(db.users).filter((u) => !q ||
      (u.username + ' ' + u.name).toLowerCase().includes(q)).map(publicUser);
    return send(res, 200, { videos: videos.slice(0, 30).map((v) => publicVideo(v, me && me.username)), users });
  }

  // --- mensagens ---
  if (p === '/api/conversations' && method === 'GET') {
    if (needAuth()) return;
    const by = {};
    for (const m of db.messages) {
      if (m.from !== me.username && m.to !== me.username) continue;
      const other = m.from === me.username ? m.to : m.from;
      if (!by[other] || by[other].createdAt < m.createdAt) by[other] = m;
    }
    return send(res, 200, { conversations: Object.entries(by).map(([username, last]) => ({ username, last })) });
  }
  if (seg[0] === 'api' && seg[1] === 'messages' && seg[2]) {
    if (needAuth()) return;
    const other = cleanUser(seg[2]);
    if (method === 'GET')
      return send(res, 200, { messages: db.messages.filter((m) =>
        (m.from === me.username && m.to === other) || (m.from === other && m.to === me.username)).slice(-200) });
    if (method === 'POST') {
      const text = String(body.text || '').trim().slice(0, 1000);
      if (!text) return send(res, 400, { error: 'mensagem vazia' });
      const m = { id: id('m'), from: me.username, to: other, text, createdAt: now() };
      db.messages.push(m); save();
      return send(res, 201, { message: m });
    }
  }

  // --- LIVE (só lives reais) ---
  const liveAlive = (l) => !l.ended && now() - l.lastSeen < 90000;
  if (p === '/api/live' && method === 'GET')
    return send(res, 200, { lives: Object.values(db.lives).filter(liveAlive)
      .map((l) => ({ id: l.id, username: '@' + l.username, title: l.title, hearts: l.hearts, startedAt: l.startedAt })) });
  if (p === '/api/live/start' && method === 'POST') {
    if (needAuth()) return;
    const l = { id: id('live'), username: me.username, title: String(body.title || 'Ao vivo no FLUXO').slice(0, 120),
      chat: [], hearts: 0, startedAt: now(), lastSeen: now(), ended: false };
    db.lives[l.id] = l; save();
    return send(res, 201, { live: { id: l.id, username: '@' + l.username, title: l.title } });
  }
  if (seg[0] === 'api' && seg[1] === 'live' && seg[2]) {
    const l = db.lives[seg[2]];
    if (!l || l.ended) return send(res, 404, { error: 'live não encontrada ou encerrada' });
    if (seg.length === 3 && method === 'GET')
      return send(res, 200, { live: { id: l.id, username: '@' + l.username, title: l.title, hearts: l.hearts, chat: l.chat.slice(-100) } });
    if (needAuth()) return;
    if (seg[3] === 'heartbeat' && method === 'POST') { l.lastSeen = now(); save(); return send(res, 200, { ok: true, hearts: l.hearts }); }
    if (seg[3] === 'end' && method === 'POST') {
      if (l.username !== me.username) return send(res, 403, { error: 'só o dono encerra' });
      l.ended = true; save(); return send(res, 200, { ok: true });
    }
    if (seg[3] === 'chat' && method === 'POST') {
      const text = String(body.text || '').trim().slice(0, 300);
      if (!text) return send(res, 400, { error: 'mensagem vazia' });
      l.chat.push({ username: '@' + me.username, text, createdAt: now() });
      if (l.chat.length > 500) l.chat = l.chat.slice(-500);
      save(); return send(res, 201, { ok: true });
    }
    if (seg[3] === 'gift' && method === 'POST') {
      const value = Math.min(1000, Math.max(1, parseInt(body.value, 10) || 1));
      l.hearts += value; save(); return send(res, 200, { hearts: l.hearts });
    }
  }

  return send(res, 404, { error: 'rota não encontrada: ' + method + ' ' + p });
}

const server = http.createServer((req, res) => {
  route(req, res).catch((e) => { console.error(e); try { send(res, 500, { error: 'erro interno' }); } catch (_) {} });
});
if (require.main === module)
  server.listen(PORT, () => console.log('FLUXO server ouvindo na porta ' + PORT + ' (db: ' + DB_FILE + ')'));
module.exports = server;
