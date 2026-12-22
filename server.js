'use strict';
/*
 * REVO server — backend API do app REVO (antes FLUXO).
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
 * v16 honesto: sem vídeos/pessoas demo. Feed, busca e perfil só mostram
 * vídeos reais enviados (mediaUrl) de contas reais registradas; presença
 * vem de heartbeat/autenticação recente. LIVE só lista lives reais.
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
const MAX_UPLOAD = 50 * 1024 * 1024;
const UPLOAD_DIR = process.env.REVO_UPLOAD_DIR || path.join(path.dirname(DB_FILE), 'data', 'uploads');
const UPLOAD_TYPES = { 'video/mp4': '.mp4', 'video/webm': '.webm',
  'video/quicktime': '.mov', 'video/x-m4v': '.m4v' };
const MEDIA_TYPES = { '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.mov': 'video/quicktime', '.m4v': 'video/x-m4v' };
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const FACEBOOK_APP_ID = process.env.FACEBOOK_APP_ID || '';
const FACEBOOK_APP_SECRET = process.env.FACEBOOK_APP_SECRET || '';
// v12: conta fundadora oficial do Kaua. O username é reservado: ninguém
// registra @kaua_022_; o dono reivindica com REVO_FOUNDER_CLAIM_CODE
// (variável secreta no Render) ou com o e-mail REVO_FOUNDER_EMAIL.
const FOUNDER_USERNAME = 'kaua_022_';
const FOUNDER_CLAIM_CODE = process.env.REVO_FOUNDER_CLAIM_CODE || '';
const FOUNDER_EMAIL = (process.env.REVO_FOUNDER_EMAIL || '').trim().toLowerCase();
const RESERVED_USERNAMES = new Set([FOUNDER_USERNAME, 'revo', 'revo.oficial', 'admin', 'suporte', 'official']);
const STARTED_AT = Date.now();

// ---------- banco ----------
function founderUser() {
  return { username: FOUNDER_USERNAME, email: '', providers: {}, name: 'Kaua',
    bio: '👑 Fundador do REVO · conta oficial verificada', salt: '', passHash: '',
    founder: true, verified: true, official: true, claimed: false, createdAt: Date.now() };
}
function seed() {
  return {
    users: { [FOUNDER_USERNAME]: founderUser() }, // fundador reservado (fora de /api/people até reivindicar)
    tokens: {},       // tokenHash -> {username,expiresAt}
    videos: [],       // v16: nenhum vídeo demo/semeado — só upload real entra
    follows: {},      // username -> [usernames] (novos usuários já seguem o fundador)
    messages: [],     // {id,from,to,text,videoId,createdAt,readBy:[]}
    notifications: [], // {id,to,type,from,videoId,text,createdAt,read}
    lives: {},        // id -> {id,username,title,chat:[],hearts,startedAt,lastSeen,ended}
  };
}
let db;
try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
catch (e) { db = seed(); save(); }
// migração v7: bancos antigos ganham reposts/email/providers sem perder dados
db.users = db.users || {}; db.tokens = db.tokens || {}; db.videos = db.videos || [];
db.follows = db.follows || {}; db.messages = db.messages || []; db.lives = db.lives || {};
db.notifications = db.notifications || [];
for (const m of db.messages) { m.readBy = m.readBy || [m.from]; m.videoId = m.videoId || ''; }
for (const v of db.videos) { v.likes = v.likes || []; v.comments = v.comments || []; v.reposts = v.reposts || []; }
// migração v16: expurga vídeos demo e o antigo founder-welcome de bancos
// existentes (Render). Vídeos reais de contas reais ficam intactos.
db.videos = db.videos.filter((v) => !v.demo && v.id !== 'founder-welcome');
// migração v12: fundador oficial em bancos antigos (Render) sem perder dados.
// Se o Kaua já tinha criado a conta, ela vira fundadora verificada e segue
// com a mesma senha (claimed). Se não tinha, nasce reservada e sem senha,
// esperando a reivindicação com o código secreto.
(function ensureFounder() {
  let f = db.users[FOUNDER_USERNAME];
  if (!f) { f = founderUser(); db.users[FOUNDER_USERNAME] = f; }
  f.founder = true; f.verified = true; f.official = true;
  f.name = f.name || 'Kaua';
  if (!f.bio) f.bio = '👑 Fundador do REVO · conta oficial verificada';
  if (f.passHash) f.claimed = true;
  // toda conta existente segue o fundador (crescimento honesto, sem número fingido)
  for (const u of Object.keys(db.users)) {
    if (u === FOUNDER_USERNAME) continue;
    const list = db.follows[u] || (db.follows[u] = []);
    if (!list.includes(FOUNDER_USERNAME)) list.push(FOUNDER_USERNAME);
  }
})();
save(); // persiste a migração v16 (expurgo demo) já na subida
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
function isRealAccount(u) {
  if (!u) return false;
  if (u.username === FOUNDER_USERNAME && !u.claimed) return false; // reservado, ainda não é pessoa na rede
  return !!(u.passHash || u.claimed || Object.keys(u.providers || {}).length);
}
function isRealVideo(v) {
  return !!(v && !v.demo && v.id !== 'founder-welcome' &&
    String(v.mediaUrl || '').trim() && isRealAccount(db.users[cleanUser(v.username)]));
}
const realVideos = () => db.videos.filter(isRealVideo);
function publicPerson(u, me) {
  const lastSeen = u.lastSeen || null;
  return { username: '@' + u.username, name: u.name, online: !!(lastSeen && now() - lastSeen < 45000),
    lastSeen,
    followers: Object.keys(db.follows).filter((k) => (db.follows[k] || []).includes(u.username)).length,
    following: (db.follows[u.username] || []).length,
    founder: u.username === FOUNDER_USERNAME || !!u.founder,
    verified: u.username === FOUNDER_USERNAME || !!u.verified,
    followingByMe: me ? (db.follows[me.username] || []).includes(u.username) : false };
}
function publicUser(u) {
  if (!u) return null;
  const followers = Object.keys(db.follows).filter((k) => (db.follows[k] || []).includes(u.username)).length;
  const isFounder = u.username === FOUNDER_USERNAME || !!u.founder;
  return { username: u.username, name: u.name, bio: u.bio || '', email: u.email || '',
    providers: Object.keys(u.providers || {}), followers, following: (db.follows[u.username] || []).length,
    founder: isFounder, verified: isFounder || !!u.verified, official: isFounder || !!u.official,
    claimed: isFounder ? !!u.claimed : true,
    badge: isFounder ? '👑 Fundador verificado' : (u.verified ? '✔ Verificado' : '') };
}
function publicVideo(v, me) {
  return {
    id: v.id, username: v.username, name: v.name, caption: v.caption, tags: v.tags,
    song: v.song, emoji: v.emoji, mood: v.mood, mediaUrl: v.mediaUrl, duration: v.duration,
    likes: v.likes.length, comments: v.comments.length, shares: v.shares, demo: !!v.demo,
    reposts: (v.reposts || []).length,
    repostedBy: (v.reposts || []).map((u) => ({ username: '@' + u, name: (db.users[u] && db.users[u].name) || u,
      founder: u === FOUNDER_USERNAME, verified: u === FOUNDER_USERNAME })),
    authorFounder: cleanUser(v.username) === FOUNDER_USERNAME,
    authorVerified: cleanUser(v.username) === FOUNDER_USERNAME,
    likedByMe: me ? v.likes.includes(me) : false,
    repostedByMe: me ? (v.reposts || []).includes(me) : false,
    followingByMe: me ? (db.follows[me] || []).includes(cleanUser(v.username)) : false,
    createdAt: v.createdAt,
  };
}
function notify(to, type, from, videoId, text) {
  if (!to || to === from) return;
  db.notifications.unshift({ id: id('n'), to, type, from, videoId: videoId || '',
    text: text || '', createdAt: now(), read: false });
  if (db.notifications.length > 5000) db.notifications = db.notifications.slice(0, 5000);
}
function publicNotification(n) {
  const u = db.users[n.from];
  return { id: n.id, type: n.type, from: '@' + n.from, name: (u && u.name) || n.from,
    founder: n.from === FOUNDER_USERNAME, verified: n.from === FOUNDER_USERNAME,
    videoId: n.videoId, text: n.text, createdAt: n.createdAt, read: !!n.read };
}
function unreadCounts(username) {
  return {
    notifications: db.notifications.filter((n) => n.to === username && !n.read).length,
    messages: db.messages.filter((m) => m.to === username && !(m.readBy || []).includes(username)).length,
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
  while (db.users[cand] || RESERVED_USERNAMES.has(cand)) cand = u.slice(0, 24) + (n++);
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
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Range',
    'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length',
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


// ---------- upload de vídeo real + mídia com Range ----------
function handleUpload(req, res) {
  const me = authUser(req);
  if (!me) { req.resume(); return send(res, 401, { error: 'precisa entrar na conta pra enviar vídeo' }); }
  const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const ext = UPLOAD_TYPES[contentType];
  if (!ext) { req.resume(); return send(res, 415, { error: 'tipo de vídeo não aceito (use MP4, WebM, MOV ou M4V)' }); }
  const declared = parseInt(req.headers['content-length'] || '0', 10);
  if (declared > MAX_UPLOAD) { req.resume(); return send(res, 413, { error: 'vídeo grande demais (máximo 50 MB)' }); }
  const uploadId = 'up' + crypto.randomBytes(12).toString('hex');
  const file = uploadId + ext;
  let size = 0, failed = false;
  try { fs.mkdirSync(UPLOAD_DIR, { recursive: true }); }
  catch (e) { req.resume(); return send(res, 500, { error: 'não consegui preparar o armazenamento de vídeos' }); }
  const out = fs.createWriteStream(path.join(UPLOAD_DIR, file));
  const fail = (code, msg) => { if (failed) return; failed = true;
    try { out.destroy(); } catch (_) {}
    fs.unlink(path.join(UPLOAD_DIR, file), () => {});
    if (!res.headersSent) send(res, code, { error: msg }); };
  req.on('data', (ch) => { size += ch.length;
    if (size > MAX_UPLOAD) { req.unpipe(out); req.resume(); fail(413, 'vídeo grande demais (máximo 50 MB)'); } });
  req.on('error', () => fail(400, 'upload interrompido'));
  out.on('error', () => fail(500, 'não consegui salvar o vídeo'));
  out.on('finish', () => { if (failed) return;
    if (!size) return fail(400, 'arquivo de vídeo vazio');
    me.lastSeen = now(); save();
    send(res, 201, { id: uploadId, mediaUrl: '/media/' + file, size, contentType }); });
  req.pipe(out);
}
function handleMedia(req, res, file) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(file) || file.includes('..'))
    return send(res, 404, { error: 'arquivo não encontrado' });
  const full = path.join(UPLOAD_DIR, file);
  let stat;
  try { stat = fs.statSync(full); } catch (e) { return send(res, 404, { error: 'arquivo não encontrado' }); }
  if (!stat.isFile()) return send(res, 404, { error: 'arquivo não encontrado' });
  const type = MEDIA_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes',
    'Access-Control-Allow-Origin': CORS,
    'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length',
    'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'public, max-age=31536000, immutable' };
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (!m || (m[1] === '' && m[2] === '')) {
      res.writeHead(416, { ...headers, 'Content-Range': 'bytes */' + stat.size }); return res.end(); }
    let start, end;
    if (m[1] === '') { const suffix = parseInt(m[2], 10);
      if (!suffix) { res.writeHead(416, { ...headers, 'Content-Range': 'bytes */' + stat.size }); return res.end(); }
      start = Math.max(0, stat.size - suffix); end = stat.size - 1;
    } else { start = parseInt(m[1], 10);
      end = m[2] === '' ? stat.size - 1 : Math.min(parseInt(m[2], 10), stat.size - 1); }
    if (start >= stat.size || end < start) {
      res.writeHead(416, { ...headers, 'Content-Range': 'bytes */' + stat.size }); return res.end(); }
    res.writeHead(206, { ...headers, 'Content-Range': 'bytes ' + start + '-' + end + '/' + stat.size,
      'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(full, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...headers, 'Content-Length': stat.size });
  if (req.method === 'HEAD') return res.end();
  return fs.createReadStream(full).pipe(res);
}

// ---------- rotas ----------
async function route(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname.replace(/\/+$/, '') || '/';
  const seg = p.split('/').filter(Boolean).map(decodeURIComponent);
  const method = req.method;
  if (method === 'OPTIONS') return send(res, 204, {});
  if (seg[0] === 'media' && seg[1] && seg.length === 2 && (method === 'GET' || method === 'HEAD'))
    return handleMedia(req, res, seg[1]);
  if (p === '/api/uploads/video' && method === 'POST') return handleUpload(req, res);
  if (rateLimited(req.socket.remoteAddress || '?')) return send(res, 429, { error: 'muitas requisições, espera um pouco' });

  if (p === '/' || p === '/api/health')
    return send(res, 200, { ok: true, app: 'REVO', version: '16.0.0', videos: realVideos().length,
      users: Object.values(db.users).filter(isRealAccount).length, uptimeMs: now() - STARTED_AT, time: now(),
      features: { realVideoUpload: true, presence: true, realPeopleOnly: true },
      founder: { username: '@' + FOUNDER_USERNAME, claimed: !!(db.users[FOUNDER_USERNAME] || {}).claimed },
      auth: { email: true, google: !!GOOGLE_CLIENT_ID, facebook: !!(FACEBOOK_APP_ID && FACEBOOK_APP_SECRET) } });

  if (p === '/oauth/callback' && method === 'GET') {
    // Página de retorno do login Google/Facebook: lê o token do fragmento,
    // troca por um token FLUXO e mostra pra colar no app.
    // Registre ESTA URL (https://SEU-SERVIDOR/oauth/callback) como
    // redirect URI no Google Cloud Console / Facebook Login.
    const html = '<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">' +
      '<title>REVO login</title><body style="font-family:sans-serif;background:#07131F;color:#fff;padding:24px">' +
      '<h2>👑 REVO</h2><p id=m>Conectando…</p><textarea id=t rows=4 style="width:100%"></textarea>' +
      '<p><button onclick="navigator.clipboard.writeText(document.getElementById(\'t\').value)">Copiar token</button></p>' +
      '<script>const f=new URLSearchParams(location.hash.slice(1));' +
      'const prov=f.get("id_token")?"google":"facebook";' +
      'fetch("/api/auth/oauth",{method:"POST",headers:{"Content-Type":"application/json"},' +
      'body:JSON.stringify({provider:prov,idToken:f.get("id_token")||"",accessToken:f.get("access_token")||""})})' +
      '.then(r=>r.json()).then(j=>{if(j.token){document.getElementById("m").textContent=' +
      '"Conectado como @"+j.user.username+" — copia o token e cola no app REVO:";' +
      'document.getElementById("t").value=j.token;}else{document.getElementById("m").textContent="Erro: "+(j.error||"falhou");}})' +
      '.catch(e=>{document.getElementById("m").textContent="Erro de rede";});</script>';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(html);
  }
  const body = (method === 'GET' || method === 'DELETE') ? {} : await readBody(req);
  if (body === null) return send(res, 400, { error: 'JSON inválido ou corpo grande demais' });
  const me = authUser(req);
  if (me) me.lastSeen = now(); // qualquer pedido autenticado conta como presença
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
    if (RESERVED_USERNAMES.has(username))
      return send(res, 403, { error: '@' + username + ' é reservado (conta oficial do fundador) — escolhe outro usuário' });
    if (db.users[username]) return send(res, 409, { error: 'esse usuário já existe' });
    if (email && userByEmail(email)) return send(res, 409, { error: 'esse e-mail já tem conta — entra com ele' });
    const salt = crypto.randomBytes(16).toString('hex');
    db.users[username] = { username, email, providers: {}, name: String(body.name || username).slice(0, 60),
      bio: '', salt, passHash: hashPass(pass, salt), createdAt: now(), lastSeen: now() };
    // toda conta nova já segue o fundador: ele é o mais seguido de verdade,
    // sem seguidor fingido — o número cresce com as contas reais
    db.follows[username] = [FOUNDER_USERNAME];
    const token = issueToken(username); save();
    return send(res, 201, { token, user: publicUser(db.users[username]) });
  }
  if (p === '/api/auth/claim-founder' && method === 'POST') {
    // Só o Kaua: exige o código secreto do Render (REVO_FOUNDER_CLAIM_CODE)
    // ou o e-mail configurado em REVO_FOUNDER_EMAIL. Sem isso, ninguém pega
    // a conta fundadora — nem registrando o username (reservado acima).
    const f = db.users[FOUNDER_USERNAME];
    if (f.claimed) return send(res, 409, { error: 'a conta fundadora já foi reivindicada — entra com tua senha' });
    const code = String(body.claimCode || '');
    const email = cleanEmail(body.email);
    const pass = String(body.password || '');
    const codeOk = FOUNDER_CLAIM_CODE && code.length > 0 &&
      crypto.timingSafeEqual(Buffer.from(sha(code)), Buffer.from(sha(FOUNDER_CLAIM_CODE)));
    const emailOk = FOUNDER_EMAIL && email === FOUNDER_EMAIL;
    if (!codeOk && !emailOk)
      return send(res, 403, { error: 'código de fundador inválido (confere REVO_FOUNDER_CLAIM_CODE no Render)' });
    if (email && !validEmail(email)) return send(res, 400, { error: 'e-mail inválido' });
    if (email && userByEmail(email) && userByEmail(email).username !== FOUNDER_USERNAME)
      return send(res, 409, { error: 'esse e-mail já tem outra conta' });
    if (pass.length < 6) return send(res, 400, { error: 'senha precisa de 6+ caracteres' });
    f.salt = crypto.randomBytes(16).toString('hex');
    f.passHash = hashPass(pass, f.salt);
    if (email) f.email = email;
    if (body.name) f.name = String(body.name).slice(0, 60);
    f.claimed = true; f.lastSeen = now();
    const token = issueToken(FOUNDER_USERNAME); save();
    return send(res, 200, { token, user: publicUser(f) });
  }
  if (p === '/api/auth/login' && method === 'POST') {
    // aceita usuário OU e-mail no campo username/email
    const ident = cleanEmail(body.email || body.username);
    const pass = String(body.password || '');
    const u = validEmail(ident) ? userByEmail(ident) : db.users[cleanUser(ident)];
    if (!u || !u.passHash || hashPass(pass, u.salt) !== u.passHash)
      return send(res, 401, { error: 'usuário/e-mail ou senha errados' });
    u.lastSeen = now();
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
    if (!u && FOUNDER_EMAIL && info.email === FOUNDER_EMAIL) {
      u = db.users[FOUNDER_USERNAME]; u.claimed = true; // e-mail do fundador reivindica
    }
    if (!u) {
      const username = uniqueUsername((info.email || info.name || provider).split('@')[0]);
      u = { username, email: info.email || '', providers: {}, name: String(info.name || username).slice(0, 60),
        bio: '', salt: '', passHash: '', createdAt: now(), lastSeen: now() };
      db.users[username] = u;
      db.follows[username] = [FOUNDER_USERNAME];
    }
    u.providers = u.providers || {}; u.providers[provider] = info.providerId;
    if (!u.email && info.email) u.email = info.email;
    u.lastSeen = now();
    const token = issueToken(u.username); save();
    return send(res, 200, { token, user: publicUser(u) });
  }
  if (p === '/api/me' && method === 'GET') { if (needAuth()) return;
    return send(res, 200, { user: publicUser(me), unread: unreadCounts(me.username) }); }
  if (p === '/api/notifications' && method === 'GET') {
    if (needAuth()) return;
    const list = db.notifications.filter((n) => n.to === me.username).slice(0, 100);
    return send(res, 200, { notifications: list.map(publicNotification), unread: unreadCounts(me.username) });
  }
  if (p === '/api/notifications/read-all' && method === 'POST') {
    if (needAuth()) return;
    for (const n of db.notifications) if (n.to === me.username) n.read = true;
    save(); return send(res, 200, { ok: true, unread: unreadCounts(me.username) });
  }
  if (p === '/api/inbox' && method === 'GET') {
    if (needAuth()) return;
    return send(res, 200, { unread: unreadCounts(me.username),
      notifications: db.notifications.filter((n) => n.to === me.username).slice(0, 50).map(publicNotification) });
  }
  if (p === '/api/me' && method === 'PATCH') {
    if (needAuth()) return;
    if (body.name !== undefined) me.name = String(body.name).slice(0, 60);
    if (body.bio !== undefined) me.bio = String(body.bio).slice(0, 160);
    save(); return send(res, 200, { user: publicUser(me) });
  }

  // --- presença / pessoas reais ---
  if (p === '/api/presence' && method === 'POST') {
    if (needAuth()) return;
    me.lastSeen = now(); save();
    return send(res, 200, { ok: true, online: true, username: '@' + me.username, lastSeen: me.lastSeen });
  }
  if (p === '/api/people' && method === 'GET') {
    const people = Object.values(db.users).filter(isRealAccount)
      .map((u) => publicPerson(u, me))
      .sort((a, b) => (b.online - a.online) || (b.founder - a.founder) ||
        (b.followers - a.followers) || String(a.username).localeCompare(String(b.username)));
    return send(res, 200, { people });
  }

  // --- feed / vídeos ---
  if (p === '/api/feed' && method === 'GET') {
    const limit = Math.min(50, Math.max(1, parseInt(url.searchParams.get('limit') || '20', 10) || 20));
    const mood = url.searchParams.get('mood') || '';
    let list = realVideos().sort((a, b) => b.createdAt - a.createdAt);
    if (url.searchParams.get('following') === '1' && me) {
      const fol = new Set(db.follows[me.username] || []); fol.add(me.username);
      list = list.filter((v) => fol.has(cleanUser(v.username)));
    }
    if (mood && mood !== 'Tudo') list = list.filter((v) => v.mood === mood);
    return send(res, 200, { videos: list.slice(0, limit).map((v) => publicVideo(v, me && me.username)),
      founder: isRealAccount(db.users[FOUNDER_USERNAME]) ? publicUser(db.users[FOUNDER_USERNAME]) : null });
  }
  if (p === '/api/videos' && method === 'POST') {
    if (needAuth()) return;
    const caption = String(body.caption || '').slice(0, 300);
    if (!caption) return send(res, 400, { error: 'legenda vazia' });
    const mediaUrl = String(body.mediaUrl || '').trim().slice(0, 500);
    if (!mediaUrl) return send(res, 400, { error: 'envia o arquivo do vídeo primeiro (POST /api/uploads/video) e publica com o mediaUrl' });
    const v = {
      id: id('v'), username: '@' + me.username, name: me.name, caption,
      tags: String(body.tags || '#revo').slice(0, 200), song: String(body.song || 'som original').slice(0, 120),
      emoji: String(body.emoji || '🎬').slice(0, 8), mood: String(body.mood || 'Tudo').slice(0, 40),
      mediaUrl, // /media/<arquivo> do upload real (ou URL externa do arquivo)
      duration: Math.min(600, Math.max(1, parseInt(body.duration, 10) || 15)),
      likes: [], comments: [], shares: 0, reposts: [], demo: false, createdAt: now(),
    };
    db.videos.unshift(v);
    for (const u of Object.keys(db.follows))
      if ((db.follows[u] || []).includes(me.username))
        notify(u, 'video', me.username, v.id, 'postou um vídeo novo');
    save();
    return send(res, 201, { video: publicVideo(v, me.username) });
  }
  if (seg[0] === 'api' && seg[1] === 'videos' && seg[2]) {
    const v = db.videos.find((x) => x.id === seg[2]);
    if (!v || (!isRealVideo(v) && !(seg.length === 3 && method === 'DELETE')))
      return send(res, 404, { error: 'vídeo não encontrado' });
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
      if (i >= 0) v.likes.splice(i, 1);
      else { v.likes.push(me.username);
        notify(cleanUser(v.username), 'like', me.username, v.id, 'curtiu seu vídeo'); }
      save(); return send(res, 200, { liked: i < 0, likes: v.likes.length });
    }
    if (seg[3] === 'share' && method === 'POST') {
      v.shares++;
      if (me) notify(cleanUser(v.username), 'share', me.username, v.id, 'compartilhou seu vídeo');
      save(); return send(res, 200, { shares: v.shares }); }
    if (seg[3] === 'repost' && method === 'POST') {
      if (needAuth()) return;
      v.reposts = v.reposts || [];
      const i = v.reposts.indexOf(me.username);
      if (i >= 0) v.reposts.splice(i, 1);
      else { v.reposts.push(me.username);
        notify(cleanUser(v.username), 'repost', me.username, v.id, 'republicou seu vídeo'); }
      save();
      return send(res, 200, { reposted: i < 0, reposts: v.reposts.length,
        repostedBy: v.reposts.map((u) => ({ username: '@' + u, name: (db.users[u] && db.users[u].name) || u, founder: u === FOUNDER_USERNAME, verified: u === FOUNDER_USERNAME })) });
    }
    if (seg[3] === 'reposts' && method === 'GET')
      return send(res, 200, { reposts: (v.reposts || []).length,
        repostedBy: (v.reposts || []).map((u) => ({ username: '@' + u, name: (db.users[u] && db.users[u].name) || u, founder: u === FOUNDER_USERNAME, verified: u === FOUNDER_USERNAME })) });
    if (seg[3] === 'comments' && method === 'GET')
      return send(res, 200, { comments: v.comments.slice(-200) });
    if (seg[3] === 'comments' && method === 'POST') {
      if (needAuth()) return;
      const text = String(body.text || '').trim().slice(0, 500);
      if (!text) return send(res, 400, { error: 'comentário vazio' });
      const replyTo = String(body.replyTo || '').trim().slice(0, 60);
      const cm = { id: id('c'), username: '@' + me.username, name: me.name, text, replyTo, likes: 0, createdAt: now(),
        founder: me.username === FOUNDER_USERNAME, verified: me.username === FOUNDER_USERNAME };
      v.comments.push(cm);
      notify(cleanUser(v.username), 'comment', me.username, v.id, (replyTo ? 'respondeu ' + replyTo + ': ' : 'comentou: ') + text.slice(0, 80));
      if (replyTo && cleanUser(replyTo) !== cleanUser(v.username))
        notify(cleanUser(replyTo), 'comment-reply', me.username, v.id, 'respondeu seu comentário: ' + text.slice(0, 80));
      save();
      return send(res, 201, { comment: cm, comments: v.comments.length });
    }
  }

  // --- usuários / seguir / busca ---
  if (seg[0] === 'api' && seg[1] === 'users' && seg[2]) {
    const target = cleanUser(seg[2]);
    if (seg.length === 3 && method === 'GET') {
      const u = db.users[target];
      if (!isRealAccount(u)) return send(res, 404, { error: 'usuário não encontrado' });
      const vids = realVideos().filter((v) => cleanUser(v.username) === target);
      return send(res, 200, {
        user: publicUser(u),
        videos: vids.map((v) => publicVideo(v, me && me.username)),
        repostedVideos: realVideos().filter((v) => (v.reposts || []).includes(target))
          .map((v) => publicVideo(v, me && me.username)),
        followingByMe: me ? (db.follows[me.username] || []).includes(target) : false,
      });
    }
    if (seg[3] === 'follow' && method === 'POST') {
      if (needAuth()) return;
      if (!db.users[target]) return send(res, 404, { error: 'usuário não encontrado' });
      if (target === me.username) return send(res, 400, { error: 'não dá pra seguir você mesmo' });
      const list = db.follows[me.username] || (db.follows[me.username] = []);
      const i = list.indexOf(target);
      if (i >= 0) list.splice(i, 1);
      else { list.push(target); notify(target, 'follow', me.username, '', 'começou a seguir você'); }
      save(); return send(res, 200, { following: i < 0,
        followers: Object.keys(db.follows).filter((k) => (db.follows[k] || []).includes(target)).length });
    }
  }
  if (seg[0] === 'api' && seg[1] === 'users' && seg[2] && (seg[3] === 'followers' || seg[3] === 'following') && method === 'GET') {
    const target = cleanUser(seg[2]);
    const names = seg[3] === 'followers'
      ? Object.keys(db.follows).filter((k) => (db.follows[k] || []).includes(target))
      : (db.follows[target] || []);
    const users = names.filter((u) => isRealAccount(db.users[u])).map((u) => publicUser(db.users[u]))
      .sort((a, b) => (b.founder - a.founder) || (b.followers - a.followers));
    return send(res, 200, { users, count: users.length });
  }
  if (p === '/api/search' && method === 'GET') {
    const q = (url.searchParams.get('q') || '').toLowerCase().replace('#', '');
    const videos = realVideos().filter((v) => !q ||
      (v.caption + ' ' + v.tags + ' ' + v.username + ' ' + v.name + ' ' + v.song).toLowerCase().includes(q));
    const users = Object.values(db.users).filter(isRealAccount).filter((u) => !q ||
      (u.username + ' ' + u.name).toLowerCase().includes(q)).map(publicUser)
      .sort((a, b) => (b.founder - a.founder) || (b.followers - a.followers));
    return send(res, 200, { videos: videos.slice(0, 30).map((v) => publicVideo(v, me && me.username)), users,
      founder: isRealAccount(db.users[FOUNDER_USERNAME]) ? publicUser(db.users[FOUNDER_USERNAME]) : null });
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
    return send(res, 200, { conversations: Object.entries(by)
      .sort((a, b) => b[1].createdAt - a[1].createdAt)
      .map(([username, last]) => ({ username: '@' + username,
        name: (db.users[username] && db.users[username].name) || username,
        founder: username === FOUNDER_USERNAME, verified: username === FOUNDER_USERNAME,
        unread: db.messages.filter((m) => m.from === username && m.to === me.username &&
          !(m.readBy || []).includes(me.username)).length, last })),
      unread: unreadCounts(me.username) });
  }
  if (seg[0] === 'api' && seg[1] === 'messages' && seg[2]) {
    if (needAuth()) return;
    const other = cleanUser(seg[2]);
    if (method === 'GET')
      return send(res, 200, { messages: db.messages.filter((m) =>
        (m.from === me.username && m.to === other) || (m.from === other && m.to === me.username)).slice(-200)
        .map((m) => ({ ...m, from: '@' + m.from, to: '@' + m.to,
          video: m.videoId ? (() => { const v = realVideos().find((x) => x.id === m.videoId);
            return v ? publicVideo(v, me.username) : null; })() : null })) });
    if (seg[3] === 'read' && method === 'POST') {
      for (const m of db.messages)
        if (m.from === other && m.to === me.username) {
          m.readBy = m.readBy || []; if (!m.readBy.includes(me.username)) m.readBy.push(me.username); }
      save(); return send(res, 200, { ok: true, unread: unreadCounts(me.username) });
    }
    if (method === 'POST' && seg.length === 3) {
      if (!isRealAccount(db.users[other])) return send(res, 404, { error: 'usuário não encontrado' });
      const text = String(body.text || '').trim().slice(0, 1000);
      const videoId = String(body.videoId || '').trim();
      let shared = null;
      if (videoId) {
        shared = realVideos().find((x) => x.id === videoId);
        if (!shared) return send(res, 404, { error: 'vídeo pra enviar não encontrado' });
      }
      if (!text && !shared) return send(res, 400, { error: 'mensagem vazia' });
      const m = { id: id('m'), from: me.username, to: other,
        text: text || ('🎬 ' + shared.caption), videoId: shared ? shared.id : '',
        createdAt: now(), readBy: [me.username] };
      db.messages.push(m);
      notify(other, shared ? 'video-message' : 'message', me.username, m.videoId,
        shared ? 'te enviou um vídeo' : 'te mandou uma mensagem');
      save();
      return send(res, 201, { message: { ...m, from: '@' + m.from, to: '@' + m.to,
        video: shared ? publicVideo(shared, me.username) : null } });
    }
  }

  // --- LIVE (só lives reais) ---
  const liveAlive = (l) => !l.ended && now() - l.lastSeen < 90000;
  if (p === '/api/live' && method === 'GET')
    return send(res, 200, { lives: Object.values(db.lives).filter(liveAlive)
      .map((l) => ({ id: l.id, username: '@' + l.username, title: l.title, hearts: l.hearts, startedAt: l.startedAt,
        founder: l.username === FOUNDER_USERNAME, verified: l.username === FOUNDER_USERNAME })) });
  if (p === '/api/live/start' && method === 'POST') {
    if (needAuth()) return;
    const l = { id: id('live'), username: me.username, title: String(body.title || 'Ao vivo no REVO').slice(0, 120),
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
      const entry = { id: id('lc'), username: '@' + me.username, name: me.name, text, createdAt: now(),
        founder: me.username === FOUNDER_USERNAME, verified: me.username === FOUNDER_USERNAME };
      l.chat.push(entry);
      if (l.chat.length > 500) l.chat = l.chat.slice(-500);
      save(); return send(res, 201, { ok: true, message: entry, chat: l.chat.slice(-100), hearts: l.hearts });
    }
    if (seg[3] === 'gift' && method === 'POST') {
      const value = Math.min(1000, Math.max(1, parseInt(body.value, 10) || 1));
      const gift = String(body.gift || 'presente').slice(0, 80);
      l.hearts += value;
      const entry = { id: id('lg'), username: '@' + me.username, name: me.name,
        text: 'enviou ' + gift + ' (+' + value + ')', gift, value, createdAt: now(),
        founder: me.username === FOUNDER_USERNAME, verified: me.username === FOUNDER_USERNAME };
      l.chat.push(entry); if (l.chat.length > 500) l.chat = l.chat.slice(-500);
      notify(l.username, 'live-gift', me.username, '', 'enviou ' + gift + ' na sua LIVE');
      save(); return send(res, 200, { hearts: l.hearts, message: entry, chat: l.chat.slice(-100) });
    }
  }

  return send(res, 404, { error: 'rota não encontrada: ' + method + ' ' + p });
}

const server = http.createServer((req, res) => {
  route(req, res).catch((e) => { console.error(e); try { send(res, 500, { error: 'erro interno' }); } catch (_) {} });
});
if (require.main === module)
  server.listen(PORT, () => console.log('REVO server ouvindo na porta ' + PORT + ' (db: ' + DB_FILE + ')'));
module.exports = server;
