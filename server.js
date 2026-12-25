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
 *
 * v17 chat+LIVE premium (retrocompatível): digitando…, reações, lido
 * (readAt), responder (replyTo), mensagem de voz/vídeo com upload de
 * áudio; LIVE com espectadores únicos/pico, ranking de presentes,
 * reações, mensagem fixada, modo lento e título (controles do dono).
 *
 * v18 vídeo real confiável (retrocompatível): capa/thumbnail real do
 * vídeo (upload de imagem), publicação idempotente (clientUploadId —
 * retry não duplica), verificação pós-publicação (GET /api/videos/:id
 * confirma registro + arquivo presente), sha256/tamanho no upload,
 * backup local .bak com restauração automática se o JSON principal
 * corromper/sumir e exportar/restaurar backup só pro fundador.
 * LIMITE HONESTO: em host grátis com disco efêmero (Render free) o
 * .bak mora no mesmo disco e some junto num restart; persistência de
 * verdade pede disco persistente/banco/storage externo.
 *
 * v20 editor/social (retrocompatível): hashtags e menções reais na
 * publicação (extraídas de legenda/tags, menção só de conta real),
 * coverTimeSec, feed com abas foryou/following, hashtags em alta,
 * sugestões de pessoas reais, perfil com curtidos privados + counts,
 * curtida em comentário (likedBy interno + likeBase legado),
 * rascunhos do dono e link compartilhável /v/:id com Open Graph.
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
const MAX_AUDIO_UPLOAD = 10 * 1024 * 1024;
const MAX_THUMB_UPLOAD = 2 * 1024 * 1024;
const THUMB_UPLOAD_TYPES = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp' };
const DB_BACKUP = process.env.FLUXO_DB_BACKUP || (DB_FILE + '.bak');
let restoredFromBackup = false;
const AUDIO_UPLOAD_TYPES = { 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a', 'audio/m4a': '.m4a',
  'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/ogg': '.ogg',
  'audio/wav': '.wav', 'audio/x-wav': '.wav', 'audio/wave': '.wav', 'audio/webm': '.webm' };
const MEDIA_TYPES = { '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.mov': 'video/quicktime', '.m4v': 'video/x-m4v',
  '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
const REACTION_EMOJIS = ['❤️', '😂', '🔥', '👏', '😮'];
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const FACEBOOK_APP_ID = process.env.FACEBOOK_APP_ID || '';
const FACEBOOK_APP_SECRET = process.env.FACEBOOK_APP_SECRET || '';
// v12: conta fundadora oficial do Kaua. O username é reservado: ninguém
// registra @kaua_022_. A reivindicação por senha exige SEMPRE o código
// secreto REVO_FOUNDER_CLAIM_CODE (só variável de ambiente no Render,
// nunca no código). O e-mail do fundador tem padrão conhecido e serve
// só pra reconhecer o dono num login OAuth verificado (Google/Facebook
// conferem a posse do e-mail) — saber o e-mail sozinho NÃO reivindica.
const FOUNDER_USERNAME = 'kaua_022_';
const FOUNDER_CLAIM_CODE = process.env.REVO_FOUNDER_CLAIM_CODE || '';
const FOUNDER_EMAIL = (process.env.REVO_FOUNDER_EMAIL || 'kfelipee581@gmail.com').trim().toLowerCase();
const RESERVED_USERNAMES = new Set([FOUNDER_USERNAME, 'revo', 'revo.oficial', 'admin', 'suporte', 'official']);
// v20: URL pública opcional pra montar shareUrl absoluto e o link
// "abrir no REVO" da página /v/:id. Sem ela, shareUrl = sharePath.
const PUBLIC_URL = String(process.env.REVO_PUBLIC_URL || '').trim().replace(/\/+$/, '');
const STARTED_AT = Date.now();

// ---------- helpers puros v20 (antes do banco: a migração usa) ----------
const cleanUser = (s) => String(s || '').trim().toLowerCase().replace(/^@/, '');
function normalizeHashtag(raw) {
  const m = /^[\p{L}\p{N}_]+/u.exec(String(raw || '').trim().replace(/^#+/, '').toLowerCase());
  return m ? m[0].slice(0, 50) : '';
}
function extractHashtags(caption, tags, extra) {
  const out = [], seen = new Set();
  const push = (raw) => { const t = normalizeHashtag(raw);
    if (t && !seen.has(t) && out.length < 30) { seen.add(t); out.push(t); } };
  for (const m of String(caption || '').matchAll(/#([\p{L}\p{N}_]+)/gu)) push(m[1]);
  const fromTokens = (value) => {
    const items = Array.isArray(value) ? value : String(value || '').split(/[\s,]+/);
    for (const item of items) {
      const s = String(item || '').trim();
      if (!s) continue;
      if (s.includes('#')) for (const m of s.matchAll(/#([\p{L}\p{N}_]+)/gu)) push(m[1]);
      else push(s); // tags sem # também viram hashtag ("grau, moto")
    }
  };
  fromTokens(tags);
  fromTokens(extra);
  return out;
}
function extractMentionCandidates(texts, extra) {
  const out = [], seen = new Set();
  const push = (raw) => { const u = cleanUser(raw).replace(/\.+$/, '');
    if (u && !seen.has(u) && out.length < 30) { seen.add(u); out.push(u); } };
  for (const text of [].concat(texts || []))
    for (const m of String(text || '').matchAll(/@([A-Za-z0-9_.]{3,30})/g)) push(m[1]);
  const items = Array.isArray(extra) ? extra : String(extra || '').split(/[\s,]+/);
  for (const item of items) {
    const s = String(item || '').trim();
    if (!s) continue;
    if (s.includes('@')) for (const m of s.matchAll(/@([A-Za-z0-9_.]{3,30})/g)) push(m[1]);
    else if (typeof item === 'object' && item) push(item.username || '');
    else push(s);
  }
  return out;
}
function parseCoverTimeSec(value, duration) {
  const n = parseFloat(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const cap = Math.min(600, Math.max(0, parseFloat(duration) || 600));
  return Math.round(Math.min(n, cap) * 1000) / 1000;
}
const sharePathFor = (videoId) => '/v/' + videoId;
const shareUrlFor = (videoId) => PUBLIC_URL ? PUBLIC_URL + sharePathFor(videoId) : sharePathFor(videoId);
const escapeHtml = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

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
    drafts: [],       // v20: rascunhos do editor {id,username,caption,tags,...}
  };
}
let db;
try { db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
catch (e) {
  // v18: JSON principal sumiu/corrompeu -> tenta o backup local antes de zerar
  try { db = JSON.parse(fs.readFileSync(DB_BACKUP, 'utf8')); restoredFromBackup = true;
    console.error('banco restaurado do backup local:', DB_BACKUP); }
  catch (e2) { db = seed(); }
}
// migração v7: bancos antigos ganham reposts/email/providers sem perder dados
db.users = db.users || {}; db.tokens = db.tokens || {}; db.videos = db.videos || [];
db.follows = db.follows || {}; db.messages = db.messages || []; db.lives = db.lives || {};
db.notifications = db.notifications || []; db.drafts = db.drafts || [];
for (const m of db.messages) { // migração v17: campos do chat premium
  m.readBy = m.readBy || [m.from]; m.videoId = m.videoId || '';
  m.kind = m.kind || (m.videoId ? 'video' : 'text');
  m.mediaUrl = m.mediaUrl || ''; m.duration = m.duration || 0;
  m.replyTo = m.replyTo || ''; m.readAt = m.readAt || null;
  if (!Array.isArray(m.reactions)) m.reactions = [];
  for (const r of m.reactions) r.users = (r.users || []).map((u) => u.startsWith('@') ? u : '@' + u);
}
for (const v of db.videos) { // migração v20: hashtags/menções/capa + like de comentário
  v.likes = v.likes || []; v.comments = v.comments || []; v.reposts = v.reposts || [];
  if (!Array.isArray(v.hashtags)) v.hashtags = extractHashtags(v.caption, v.tags);
  else v.hashtags = extractHashtags('', '', v.hashtags);
  if (!Array.isArray(v.mentions)) {
    v.mentions = extractMentionCandidates([v.caption, v.tags]).filter((u) => {
      const acc = db.users[u];
      return u !== cleanUser(v.username) && acc &&
        !(u === FOUNDER_USERNAME && !acc.claimed) &&
        !!(acc.passHash || acc.claimed || Object.keys(acc.providers || {}).length);
    });
  } else v.mentions = v.mentions.map(cleanUser).filter(Boolean);
  v.taggedUsers = [...v.mentions];
  v.coverTimeSec = parseCoverTimeSec(v.coverTimeSec, v.duration);
  for (const c of v.comments) { // likes número legado -> likeBase, likedBy nasce vazio
    if (!Array.isArray(c.likedBy)) { c.likeBase = Math.max(0, parseInt(c.likes, 10) || 0); c.likedBy = []; }
    c.likeBase = Math.max(0, parseInt(c.likeBase, 10) || 0);
    c.replyTo = c.replyTo || ''; c.replyToId = c.replyToId || '';
  }
}
for (const d of db.drafts) { // migração v20: rascunhos ganham campos do editor
  d.caption = d.caption || ''; d.tags = d.tags || '';
  if (!Array.isArray(d.hashtags)) d.hashtags = extractHashtags(d.caption, d.tags);
  if (!Array.isArray(d.mentions)) d.mentions = [];
  d.mediaUrl = d.mediaUrl || ''; d.thumbUrl = d.thumbUrl || '';
  d.coverTimeSec = parseCoverTimeSec(d.coverTimeSec, d.duration);
  d.duration = d.duration || 0; d.mood = d.mood || 'Tudo'; d.song = d.song || '';
  d.createdAt = d.createdAt || d.updatedAt || Date.now();
  d.updatedAt = d.updatedAt || d.createdAt;
}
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
    // v18: cópia de segurança ao lado (mesmo disco — protege de corrupção,
    // não de restart em host com disco efêmero)
    try { fs.copyFileSync(DB_FILE, DB_BACKUP); } catch (e) {}
  } catch (e) { console.error('save falhou:', e.message); }
}
function mediaInfo(mediaUrl) {
  const m = /^\/media\/([A-Za-z0-9][A-Za-z0-9._-]*)$/.exec(String(mediaUrl || ''));
  if (!m) return { local: false, exists: null, size: null };
  try { const st = fs.statSync(path.join(UPLOAD_DIR, m[1]));
    return { local: true, exists: st.isFile(), size: st.isFile() ? st.size : null }; }
  catch (e) { return { local: true, exists: false, size: null }; }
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
// v20: menção só vale pra conta real (fundador só depois de reivindicado),
// nunca o próprio autor; inválida é ignorada em silêncio.
function resolveMentions(candidates, authorUsername) {
  return [...new Set((candidates || []).map(cleanUser))].filter((u) =>
    u && u !== authorUsername && isRealAccount(db.users[u]));
}
function publicMention(u) {
  const acc = db.users[u] || {};
  return { username: '@' + u, name: acc.name || u,
    founder: u === FOUNDER_USERNAME, verified: u === FOUNDER_USERNAME || !!acc.verified };
}
const videoHashtags = (v) => Array.isArray(v.hashtags)
  ? extractHashtags('', '', v.hashtags) : extractHashtags(v.caption, v.tags);
const videoMentions = (v) => resolveMentions(
  Array.isArray(v.mentions) ? v.mentions
    : extractMentionCandidates([v.caption, v.tags]), cleanUser(v.username));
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
  const mentions = videoMentions(v).map(publicMention);
  return {
    id: v.id, username: v.username, name: v.name, caption: v.caption, tags: v.tags,
    hashtags: videoHashtags(v), mentions, taggedUsers: mentions,
    coverTimeSec: parseCoverTimeSec(v.coverTimeSec, v.duration),
    sharePath: sharePathFor(v.id), shareUrl: shareUrlFor(v.id),
    song: v.song, emoji: v.emoji, mood: v.mood, mediaUrl: v.mediaUrl, duration: v.duration,
    thumbUrl: v.thumbUrl || '', mediaSize: v.mediaSize || null,
    mediaExists: mediaInfo(v.mediaUrl).exists,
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
// v20: likedBy é interno; fora vai só a contagem (likeBase legado + novos).
function commentLikes(c) {
  const base = Array.isArray(c.likedBy)
    ? Math.max(0, parseInt(c.likeBase, 10) || 0)
    : Math.max(0, parseInt(c.likes, 10) || 0);
  return base + (Array.isArray(c.likedBy) ? c.likedBy.length : 0);
}
function publicComment(c, me) {
  return { id: c.id, username: c.username, name: c.name, text: c.text,
    replyTo: c.replyTo || '', replyToId: c.replyToId || '',
    likes: commentLikes(c),
    likedByMe: !!(me && Array.isArray(c.likedBy) && c.likedBy.includes(me)),
    createdAt: c.createdAt,
    founder: cleanUser(c.username) === FOUNDER_USERNAME,
    verified: cleanUser(c.username) === FOUNDER_USERNAME || !!c.verified };
}
function publicDraft(d) {
  const mentions = resolveMentions(
    Array.isArray(d.mentions) ? d.mentions : [], cleanUser(d.username)).map(publicMention);
  return { id: d.id, username: '@' + cleanUser(d.username),
    caption: d.caption || '', tags: d.tags || '',
    hashtags: Array.isArray(d.hashtags) ? extractHashtags('', '', d.hashtags)
      : extractHashtags(d.caption, d.tags),
    mentions, taggedUsers: mentions,
    mediaUrl: d.mediaUrl || '', thumbUrl: d.thumbUrl || '',
    coverTimeSec: parseCoverTimeSec(d.coverTimeSec, d.duration),
    duration: d.duration || 0, mood: d.mood || 'Tudo', song: d.song || '',
    createdAt: d.createdAt || d.updatedAt || null, updatedAt: d.updatedAt || d.createdAt || null };
}
// mesma validação do publicar: /media/... existente ou https; '' se vazio.
function validateMediaUrl(raw) {
  const mediaUrl = String(raw || '').trim().slice(0, 500);
  if (!mediaUrl) return { mediaUrl: '' };
  if (!(/^\/media\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(mediaUrl) || mediaUrl.startsWith('https://')))
    return { error: 'mediaUrl inválido (use /media/... do upload ou uma URL https)', status: 400 };
  const info = mediaInfo(mediaUrl);
  if (info.local && !info.exists)
    return { error: 'o arquivo do vídeo não está mais no servidor (pode ter reiniciado e apagado) — envia o vídeo de novo', status: 409 };
  return { mediaUrl, info };
}
function cleanThumbUrl(raw) {
  let thumbUrl = String(raw || '').trim().slice(0, 500);
  if (thumbUrl && !(/^\/media\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(thumbUrl) || thumbUrl.startsWith('https://')))
    thumbUrl = '';
  if (thumbUrl && mediaInfo(thumbUrl).local && !mediaInfo(thumbUrl).exists) thumbUrl = '';
  return thumbUrl;
}
// v20 rascunho: monta/valida os campos do editor (criar e editar).
function draftFieldsFrom(body, base, ownerUsername) {
  const caption = body.caption !== undefined ? String(body.caption || '').slice(0, 300) : (base.caption || '');
  const tags = body.tags !== undefined ? String(body.tags || '').slice(0, 200) : (base.tags || '');
  let mediaUrl = base.mediaUrl || '';
  if (body.mediaUrl !== undefined) {
    const check = validateMediaUrl(body.mediaUrl); // igual publicar, se presente
    if (check.error) return check;
    mediaUrl = check.mediaUrl;
  }
  const duration = body.duration !== undefined
    ? Math.min(600, Math.max(0, parseInt(body.duration, 10) || 0)) : (base.duration || 0);
  const textTouched = body.caption !== undefined || body.tags !== undefined;
  const hashtags = (textTouched || body.hashtags !== undefined || !base.id)
    ? extractHashtags(caption, tags, body.hashtags)
    : extractHashtags('', '', base.hashtags || []);
  const mentions = (textTouched || body.mentions !== undefined ||
      body.taggedUsers !== undefined || !base.id)
    ? resolveMentions([...extractMentionCandidates([caption, tags], body.mentions),
        ...extractMentionCandidates([], body.taggedUsers)], ownerUsername)
    : resolveMentions(base.mentions || [], ownerUsername);
  return { fields: { caption, tags, hashtags, mentions, taggedUsers: [...mentions],
    mediaUrl, thumbUrl: body.thumbUrl !== undefined ? cleanThumbUrl(body.thumbUrl) : (base.thumbUrl || ''),
    coverTimeSec: parseCoverTimeSec(
      body.coverTimeSec !== undefined ? body.coverTimeSec : base.coverTimeSec, duration || 600),
    duration,
    mood: body.mood !== undefined ? String(body.mood || 'Tudo').slice(0, 40) : (base.mood || 'Tudo'),
    song: body.song !== undefined ? String(body.song || '').slice(0, 120) : (base.song || '') } };
}
// v20 foryou: recência + engajamento real + autor online/fundador.
// Só ordena vídeos reais existentes — nunca inventa vídeo.
function feedScore(v) {
  const ageHours = Math.max(0, (now() - (v.createdAt || 0)) / 3600000);
  const engagement = Math.min(100, (v.likes || []).length * 3 +
    (v.comments || []).length * 4 + (v.reposts || []).length * 5 + (v.shares || 0) * 2);
  const author = db.users[cleanUser(v.username)] || {};
  const online = author.lastSeen && now() - author.lastSeen < 45000 ? 10 : 0;
  const founder = cleanUser(v.username) === FOUNDER_USERNAME ? 8 : 0;
  return 50 * Math.exp(-ageHours / 72) + engagement + online + founder;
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
// v17: "digitando…" é efêmero (memória, expira em 4s) — não vai pro banco.
const typingState = new Map(); // "de->para" -> timestamp
function isTyping(from, to) {
  const t = typingState.get(from + '->' + to);
  return !!(t && now() - t < 4000);
}
function publicMessage(m, me) {
  const v = m.videoId ? realVideos().find((x) => x.id === m.videoId) : null;
  return { id: m.id, from: '@' + m.from, to: '@' + m.to, text: m.text,
    videoId: m.videoId || '', kind: m.kind || (m.videoId ? 'video' : 'text'),
    mediaUrl: m.mediaUrl || '', duration: m.duration || 0, replyTo: m.replyTo || '',
    reactions: (m.reactions || []).map((r) => ({ emoji: r.emoji, users: [...(r.users || [])] })),
    readBy: [...(m.readBy || [])], readAt: m.readAt || null, createdAt: m.createdAt,
    video: v ? publicVideo(v, me) : null };
}
// v17 LIVE: estado premium com migração preguiçosa de lives antigas.
function ensureLive(l) {
  l.chat = l.chat || []; l.hearts = l.hearts || 0;
  l.viewers = l.viewers || {}; // username -> lastSeen (espectador único)
  l.peakViewers = l.peakViewers || 0;
  if (l.giftsTotal === undefined) l.giftsTotal = l.hearts; // legado: hearts era só presente
  l.giftTotals = l.giftTotals || {}; // username -> total de presentes
  l.reactions = l.reactions || {};   // emoji -> contagem
  if (l.pinnedMessage === undefined) l.pinnedMessage = null;
  l.slowModeSec = l.slowModeSec || 0;
  l.lastChatAt = l.lastChatAt || {}; // username -> ts (modo lento)
  return l;
}
function liveViewerCount(l) {
  const t = now();
  for (const u of Object.keys(l.viewers)) if (t - l.viewers[u] >= 20000) delete l.viewers[u];
  return Object.keys(l.viewers).length;
}
function touchViewer(l, username) {
  l.viewers[username] = now();
  const n = liveViewerCount(l);
  if (n > l.peakViewers) l.peakViewers = n;
  return n;
}
function giftLeaderboard(l) {
  return Object.entries(l.giftTotals || {})
    .sort((a, b) => b[1] - a[1]).slice(0, 5)
    .map(([u, total]) => ({ username: '@' + u, name: (db.users[u] && db.users[u].name) || u,
      total, value: total, founder: u === FOUNDER_USERNAME, verified: u === FOUNDER_USERNAME }));
}
function liveState(l, withChat) {
  ensureLive(l);
  const st = { id: l.id, username: '@' + l.username, title: l.title, hearts: l.hearts,
    viewers: liveViewerCount(l), peakViewers: l.peakViewers, giftsTotal: l.giftsTotal,
    giftLeaderboard: giftLeaderboard(l), pinnedMessage: l.pinnedMessage,
    pinnedMessageId: l.pinnedMessage ? l.pinnedMessage.id : null,
    slowModeSec: l.slowModeSec, reactions: { ...l.reactions }, startedAt: l.startedAt,
    founder: l.username === FOUNDER_USERNAME, verified: l.username === FOUNDER_USERNAME };
  if (withChat) st.chat = l.chat.slice(-100);
  return st;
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
    'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}
function sendHtml(res, code, html) {
  res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8',
    'Access-Control-Allow-Origin': CORS, 'X-Content-Type-Options': 'nosniff' });
  res.end(html);
}
function readBody(req, maxBody) {
  const limit = maxBody || MAX_BODY;
  return new Promise((resolve) => {
    let data = '', tooBig = false;
    req.on('data', (ch) => { data += ch; if (data.length > limit) tooBig = true; });
    req.on('end', () => {
      if (tooBig) return resolve(null);
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch (e) { resolve(null); }
    });
    req.on('error', () => resolve(null));
  });
}


// ---------- upload de vídeo real + mídia com Range ----------
function handleUpload(req, res, kind) {
  const isAudio = kind === 'audio';
  const isThumb = kind === 'thumbnail';
  const types = isThumb ? THUMB_UPLOAD_TYPES : (isAudio ? AUDIO_UPLOAD_TYPES : UPLOAD_TYPES);
  const max = isThumb ? MAX_THUMB_UPLOAD : (isAudio ? MAX_AUDIO_UPLOAD : MAX_UPLOAD);
  const label = isThumb ? 'capa' : (isAudio ? 'áudio' : 'vídeo');
  const me = authUser(req);
  if (!me) { req.resume(); return send(res, 401, { error: 'precisa entrar na conta pra enviar ' + label }); }
  const contentType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const ext = types[contentType];
  if (!ext) { req.resume(); return send(res, 415, { error: isThumb
    ? 'tipo de capa não aceito (use JPG, PNG ou WebP)'
    : (isAudio
      ? 'tipo de áudio não aceito (use M4A, MP3, OGG, WAV ou WebM)'
      : 'tipo de vídeo não aceito (use MP4, WebM, MOV ou M4V)') }); }
  const declared = parseInt(req.headers['content-length'] || '0', 10);
  if (declared > max) { req.resume(); return send(res, 413,
    { error: label + ' grande demais (máximo ' + Math.round(max / 1048576) + ' MB)' }); }
  const uploadId = 'up' + crypto.randomBytes(12).toString('hex');
  const file = uploadId + ext;
  let size = 0, failed = false;
  const hash = crypto.createHash('sha256');
  try { fs.mkdirSync(UPLOAD_DIR, { recursive: true }); }
  catch (e) { req.resume(); return send(res, 500, { error: 'não consegui preparar o armazenamento de mídia' }); }
  const out = fs.createWriteStream(path.join(UPLOAD_DIR, file));
  const fail = (code, msg) => { if (failed) return; failed = true;
    try { out.destroy(); } catch (_) {}
    fs.unlink(path.join(UPLOAD_DIR, file), () => {});
    if (!res.headersSent) send(res, code, { error: msg }); };
  req.on('data', (ch) => { size += ch.length; hash.update(ch);
    if (size > max) { req.unpipe(out); req.resume(); fail(413,
      label + ' grande demais (máximo ' + Math.round(max / 1048576) + ' MB)'); } });
  req.on('error', () => fail(400, 'upload interrompido'));
  out.on('error', () => fail(500, 'não consegui salvar o ' + label));
  out.on('finish', () => { if (failed) return;
    if (!size) return fail(400, 'arquivo de ' + label + ' vazio');
    me.lastSeen = now(); save();
    // v18: confirma no disco antes de responder — cliente pode conferir
    const info = mediaInfo('/media/' + file);
    send(res, 201, { id: uploadId, mediaUrl: '/media/' + file, size, contentType,
      sha256: hash.digest('hex'), verified: info.exists === true && info.size === size,
      kind: isThumb ? 'thumbnail' : (isAudio ? 'audio' : 'video') }); });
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
  if (p === '/api/uploads/video' && method === 'POST') return handleUpload(req, res, 'video');
  if (p === '/api/uploads/audio' && method === 'POST') return handleUpload(req, res, 'audio');
  if (p === '/api/uploads/thumbnail' && method === 'POST') return handleUpload(req, res, 'thumbnail');
  if (rateLimited(req.socket.remoteAddress || '?')) return send(res, 429, { error: 'muitas requisições, espera um pouco' });

  // v20: página pública do link compartilhado (só dados públicos do vídeo)
  if (seg[0] === 'v' && seg[1] && seg.length === 2 && method === 'GET') {
    const v = realVideos().find((x) => x.id === seg[1]);
    const openUrl = PUBLIC_URL || '/';
    if (!v) return sendHtml(res, 404, '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1"><title>Vídeo não encontrado · REVO</title></head>' +
      '<body style="font-family:sans-serif;background:#07131F;color:#fff;padding:24px">' +
      '<h1>Vídeo não encontrado</h1><p>Esse link não aponta pra um vídeo do REVO.</p>' +
      '<p><a style="color:#4dd0ff" href="' + escapeHtml(openUrl) + '">Abrir no REVO</a></p></body></html>');
    const title = v.caption || 'Vídeo no REVO';
    const author = '@' + cleanUser(v.username);
    const thumb = v.thumbUrl ? (v.thumbUrl.startsWith('https://') ? v.thumbUrl
      : (PUBLIC_URL ? PUBLIC_URL + v.thumbUrl : v.thumbUrl)) : '';
    const hashtags = videoHashtags(v).map((t) => '#' + t).join(' ');
    return sendHtml(res, 200, '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>' + escapeHtml(title) + ' · REVO</title>' +
      '<meta property="og:type" content="video.other">' +
      '<meta property="og:site_name" content="REVO">' +
      '<meta property="og:title" content="' + escapeHtml(title) + '">' +
      '<meta property="og:description" content="' + escapeHtml(author + ' no REVO' + (hashtags ? ' · ' + hashtags : '')) + '">' +
      '<meta property="og:url" content="' + escapeHtml(shareUrlFor(v.id)) + '">' +
      (thumb ? '<meta property="og:image" content="' + escapeHtml(thumb) + '">' : '') +
      '</head><body style="font-family:sans-serif;background:#07131F;color:#fff;padding:24px">' +
      '<h1>' + escapeHtml(title) + '</h1><p>' + escapeHtml(author) + ' no REVO</p>' +
      (thumb ? '<p><img alt="Capa do vídeo" style="max-width:100%;border-radius:12px" src="' + escapeHtml(thumb) + '"></p>' : '') +
      '<p><a style="color:#4dd0ff" href="' + escapeHtml(openUrl) + '">Abrir no REVO</a></p></body></html>');
  }

  if (p === '/' || p === '/api/health')
    return send(res, 200, { ok: true, app: 'REVO', version: '20.0.0', videos: realVideos().length,
      users: Object.values(db.users).filter(isRealAccount).length, uptimeMs: now() - STARTED_AT, time: now(),
      features: { chatV2: true, liveV2: true, realVideoUpload: true, presence: true, realPeopleOnly: true,
        videoThumbnail: true, publishVerify: true, idempotentPublish: true, backupExport: true,
        videoEditor: true, hashtags: true, mentions: true, drafts: true, feedTabs: true,
        commentLikes: true, shareLinks: true, suggestions: true },
      persistence: { mode: 'json+backup-local', restoredFromBackup,
        warning: 'host grátis com disco efêmero pode apagar banco e uploads em restart' },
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
  const body = (method === 'GET' || method === 'DELETE') ? {} : await readBody(req, p === '/api/admin/restore' ? 8 * 1024 * 1024 : MAX_BODY);
  if (body === null) return send(res, 400, { error: 'JSON inválido ou corpo grande demais' });
  const me = authUser(req);
  if (me) me.lastSeen = now(); // qualquer pedido autenticado conta como presença
  const needAuth = () => { if (!me) { send(res, 401, { error: 'precisa entrar na conta' }); return true; } return false; };

  // --- v18: backup (só fundador reivindicado) ---
  if (p === '/api/admin/backup' && method === 'GET') {
    if (needAuth()) return;
    if (me.username !== FOUNDER_USERNAME || !me.claimed)
      return send(res, 403, { error: 'só o fundador reivindicado exporta backup' });
    const { tokens, ...rest } = db; // tokens de sessão não vão no backup
    return send(res, 200, { ok: true, app: 'REVO', version: '20.0.0',
      exportedAt: now(), backup: rest,
      note: 'guarda este arquivo: ele restaura contas/vídeos/mensagens se o servidor grátis apagar tudo (arquivos de vídeo em /media não vão dentro)' });
  }
  if (p === '/api/admin/restore' && method === 'POST') {
    if (needAuth()) return;
    if (me.username !== FOUNDER_USERNAME || !me.claimed)
      return send(res, 403, { error: 'só o fundador reivindicado restaura backup' });
    const incoming = body.backup || body;
    if (!incoming || typeof incoming !== 'object' || !incoming.users || !Array.isArray(incoming.videos))
      return send(res, 400, { error: 'backup inválido (precisa de users e videos)' });
    const keepTokens = db.tokens;
    db = { users: incoming.users, tokens: keepTokens, videos: incoming.videos,
      follows: incoming.follows || {}, messages: incoming.messages || [],
      notifications: incoming.notifications || [], lives: incoming.lives || {},
      drafts: Array.isArray(incoming.drafts) ? incoming.drafts : [] };
    if (!db.users[FOUNDER_USERNAME]) db.users[FOUNDER_USERNAME] = founderUser();
    db.videos = db.videos.filter((v) => !v.demo && v.id !== 'founder-welcome');
    save();
    return send(res, 200, { ok: true, restored: true, videos: realVideos().length,
      users: Object.values(db.users).filter(isRealAccount).length });
  }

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
    if (email && FOUNDER_EMAIL && email === FOUNDER_EMAIL)
      return send(res, 403, { error: 'esse e-mail é do fundador — reivindica a conta oficial com o código secreto' });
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
    // Só o Kaua: exige SEMPRE o código secreto do Render
    // (REVO_FOUNDER_CLAIM_CODE, só env). O e-mail do fundador é conhecido,
    // então e-mail sozinho nunca reivindica — nem registrando o username
    // (reservado acima) nem o e-mail (reservado no register).
    const f = db.users[FOUNDER_USERNAME];
    if (f.claimed) return send(res, 409, { error: 'a conta fundadora já foi reivindicada — entra com tua senha' });
    const code = String(body.claimCode || '');
    const email = cleanEmail(body.email);
    const pass = String(body.password || '');
    const codeOk = FOUNDER_CLAIM_CODE && code.length > 0 &&
      crypto.timingSafeEqual(Buffer.from(sha(code)), Buffer.from(sha(FOUNDER_CLAIM_CODE)));
    if (!codeOk)
      return send(res, 403, { error: 'código de fundador inválido (confere REVO_FOUNDER_CLAIM_CODE no Render)' });
    if (email && !validEmail(email)) return send(res, 400, { error: 'e-mail inválido' });
    if (email && userByEmail(email) && userByEmail(email).username !== FOUNDER_USERNAME)
      return send(res, 409, { error: 'esse e-mail já tem outra conta' });
    if (pass.length < 6) return send(res, 400, { error: 'senha precisa de 6+ caracteres' });
    f.salt = crypto.randomBytes(16).toString('hex');
    f.passHash = hashPass(pass, f.salt);
    f.email = email || FOUNDER_EMAIL || f.email;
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
    if (!u && FOUNDER_EMAIL && info.email === FOUNDER_EMAIL) {
      // provedor verificou a posse do e-mail do fundador: é o dono
      u = db.users[FOUNDER_USERNAME]; u.claimed = true;
    }
    if (!u && info.email) u = userByEmail(info.email);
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
  // v20: sugestões — pessoas reais, fundador primeiro, online antes,
  // fora quem eu já sigo (e eu mesmo). Sem conta real, lista vazia honesta.
  if (p === '/api/suggestions' && method === 'GET') {
    const limit = Math.min(50, Math.max(1, parseInt(url.searchParams.get('limit') || '20', 10) || 20));
    const following = new Set(me ? (db.follows[me.username] || []) : []);
    const suggestions = Object.values(db.users).filter(isRealAccount)
      .filter((u) => !me || (u.username !== me.username && !following.has(u.username)))
      .map((u) => publicPerson(u, me))
      .sort((a, b) => (b.founder - a.founder) || (b.online - a.online) ||
        (b.followers - a.followers) || String(a.username).localeCompare(String(b.username)))
      .slice(0, limit);
    return send(res, 200, { suggestions });
  }
  // v20: hashtags em alta só de vídeos reais
  if (p === '/api/hashtags' && method === 'GET') {
    const limit = Math.min(100, Math.max(1, parseInt(url.searchParams.get('limit') || '30', 10) || 30));
    const byTag = new Map();
    for (const v of realVideos())
      for (const tag of videoHashtags(v)) {
        const cur = byTag.get(tag) || { tag, count: 0, videos: 0, latestAt: 0 };
        cur.count++; cur.videos = cur.count;
        cur.latestAt = Math.max(cur.latestAt, v.createdAt || 0);
        byTag.set(tag, cur);
      }
    const hashtags = [...byTag.values()]
      .sort((a, b) => (b.count - a.count) || (b.latestAt - a.latestAt) || a.tag.localeCompare(b.tag))
      .slice(0, limit)
      .map(({ tag, count, videos }) => ({ tag, count, videos }));
    return send(res, 200, { hashtags });
  }
  if (seg[0] === 'api' && seg[1] === 'hashtags' && seg[2] && seg[3] === 'videos' &&
      seg.length === 4 && method === 'GET') {
    const tag = normalizeHashtag(seg[2]);
    const limit = Math.min(50, Math.max(1, parseInt(url.searchParams.get('limit') || '30', 10) || 30));
    const videos = tag ? realVideos().filter((v) => videoHashtags(v).includes(tag))
      .sort((a, b) => b.createdAt - a.createdAt) : [];
    return send(res, 200, { tag, count: videos.length,
      videos: videos.slice(0, limit).map((v) => publicVideo(v, me && me.username)) });
  }

  // --- feed / vídeos ---
  if (p === '/api/feed' && method === 'GET') {
    const limit = Math.min(50, Math.max(1, parseInt(url.searchParams.get('limit') || '20', 10) || 20));
    const mood = url.searchParams.get('mood') || '';
    // v20: ?tab=foryou|following; following=1 legado vira tab=following.
    let tab = String(url.searchParams.get('tab') || '').trim().toLowerCase();
    if (!tab) tab = url.searchParams.get('following') === '1' ? 'following' : 'foryou';
    if (!['foryou', 'following'].includes(tab))
      return send(res, 400, { error: 'tab inválida (use foryou ou following)' });
    const founder = isRealAccount(db.users[FOUNDER_USERNAME])
      ? publicUser(db.users[FOUNDER_USERNAME]) : null;
    if (tab === 'following' && !me) // sem login: vazio honesto, sem fingir feed
      return send(res, 200, { videos: [], tab, precisaLogin: true, founder });
    let list = realVideos();
    if (tab === 'following') {
      const fol = new Set(db.follows[me.username] || []); fol.add(me.username);
      list = list.filter((v) => fol.has(cleanUser(v.username)))
        .sort((a, b) => b.createdAt - a.createdAt);
    } else {
      list = list.sort((a, b) => (feedScore(b) - feedScore(a)) || (b.createdAt - a.createdAt));
    }
    if (mood && mood !== 'Tudo') list = list.filter((v) => v.mood === mood);
    return send(res, 200, { videos: list.slice(0, limit).map((v) => publicVideo(v, me && me.username)),
      tab, precisaLogin: false, founder });
  }
  if (p === '/api/videos' && method === 'POST') {
    if (needAuth()) return;
    const caption = String(body.caption || '').slice(0, 300);
    if (!caption) return send(res, 400, { error: 'legenda vazia' });
    if (!String(body.mediaUrl || '').trim())
      return send(res, 400, { error: 'envia o arquivo do vídeo primeiro (POST /api/uploads/video) e publica com o mediaUrl' });
    const mediaCheck = validateMediaUrl(body.mediaUrl);
    if (mediaCheck.error) return send(res, mediaCheck.status, { error: mediaCheck.error });
    const mediaUrl = mediaCheck.mediaUrl;
    const minfo = mediaCheck.info || mediaInfo(mediaUrl);
    const thumbUrl = cleanThumbUrl(body.thumbUrl);
    const clientUploadId = String(body.clientUploadId || '').trim().slice(0, 80);
    if (clientUploadId) { // v18: retry da publicação não duplica o vídeo
      const dup = db.videos.find((x) => x.clientUploadId === clientUploadId &&
        cleanUser(x.username) === me.username);
      if (dup) return send(res, 200, { video: publicVideo(dup, me.username), duplicate: true,
        verification: { saved: true, mediaExists: mediaInfo(dup.mediaUrl).exists,
          mediaSize: mediaInfo(dup.mediaUrl).size } });
    }
    const tags = String(body.tags || '#revo').slice(0, 200);
    const duration = Math.min(600, Math.max(1, parseInt(body.duration, 10) || 15));
    // v20: hashtags de legenda/tags/campo hashtags; menções só de conta real
    const hashtags = extractHashtags(caption, tags, body.hashtags);
    const mentions = resolveMentions([
      ...extractMentionCandidates([caption, tags], body.mentions),
      ...extractMentionCandidates([], body.taggedUsers),
    ], me.username);
    const v = {
      id: id('v'), username: '@' + me.username, name: me.name, caption,
      tags, hashtags, mentions, taggedUsers: [...mentions],
      coverTimeSec: parseCoverTimeSec(body.coverTimeSec, duration),
      song: String(body.song || 'som original').slice(0, 120),
      emoji: String(body.emoji || '🎬').slice(0, 8), mood: String(body.mood || 'Tudo').slice(0, 40),
      mediaUrl, // /media/<arquivo> do upload real (ou URL externa do arquivo)
      thumbUrl, clientUploadId, mediaSize: minfo.size,
      sha256: String(body.sha256 || '').slice(0, 64),
      duration,
      likes: [], comments: [], shares: 0, reposts: [], demo: false, createdAt: now(),
    };
    db.videos.unshift(v);
    for (const u of Object.keys(db.follows))
      if ((db.follows[u] || []).includes(me.username))
        notify(u, 'video', me.username, v.id, 'postou um vídeo novo');
    for (const u of mentions)
      notify(u, 'mention', me.username, v.id, 'mencionou você num vídeo');
    save();
    return send(res, 201, { video: publicVideo(v, me.username),
      verification: { saved: true, mediaExists: mediaInfo(v.mediaUrl).exists,
        mediaSize: mediaInfo(v.mediaUrl).size,
        thumbExists: v.thumbUrl ? mediaInfo(v.thumbUrl).exists : null } });
  }
  if (p === '/api/my/videos' && method === 'GET') {
    if (needAuth()) return;
    const mine = realVideos().filter((v) => cleanUser(v.username) === me.username)
      .sort((a, b) => b.createdAt - a.createdAt);
    return send(res, 200, { videos: mine.map((v) => publicVideo(v, me.username)) });
  }
  // --- v20: rascunhos (só o dono, máx. 50 por usuário) ---
  if (p === '/api/drafts' && method === 'GET') {
    if (needAuth()) return;
    const drafts = db.drafts.filter((d) => cleanUser(d.username) === me.username)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return send(res, 200, { drafts: drafts.map(publicDraft) });
  }
  if (p === '/api/drafts' && method === 'POST') {
    if (needAuth()) return;
    if (db.drafts.filter((d) => cleanUser(d.username) === me.username).length >= 50)
      return send(res, 409, { error: 'limite de 50 rascunhos atingido — apaga um pra criar outro' });
    const built = draftFieldsFrom(body, {}, me.username);
    if (built.error) return send(res, built.status, { error: built.error });
    const draft = { id: id('d'), username: me.username, ...built.fields,
      createdAt: now(), updatedAt: now() };
    db.drafts.unshift(draft); save();
    return send(res, 201, { draft: publicDraft(draft) });
  }
  if (seg[0] === 'api' && seg[1] === 'drafts' && seg[2] && seg.length === 3) {
    if (needAuth()) return;
    const draft = db.drafts.find((d) => d.id === seg[2] && cleanUser(d.username) === me.username);
    if (!draft) return send(res, 404, { error: 'rascunho não encontrado' }); // de outro dono = 404
    if (method === 'GET') return send(res, 200, { draft: publicDraft(draft) });
    if (method === 'PUT') {
      const built = draftFieldsFrom(body, draft, me.username);
      if (built.error) return send(res, built.status, { error: built.error });
      Object.assign(draft, built.fields, { updatedAt: now() }); save();
      return send(res, 200, { draft: publicDraft(draft) });
    }
    if (method === 'DELETE') {
      db.drafts = db.drafts.filter((d) => d.id !== draft.id); save();
      return send(res, 200, { ok: true });
    }
  }
  if (seg[0] === 'api' && seg[1] === 'videos' && seg[2]) {
    const v = db.videos.find((x) => x.id === seg[2]);
    if (!v || (!isRealVideo(v) && !(seg.length === 3 && method === 'DELETE')))
      return send(res, 404, { error: 'vídeo não encontrado' });
    if (seg.length === 3 && method === 'GET') return send(res, 200, { video: publicVideo(v, me && me.username),
      verification: { saved: true, mediaExists: mediaInfo(v.mediaUrl).exists,
        mediaSize: mediaInfo(v.mediaUrl).size,
        thumbExists: v.thumbUrl ? mediaInfo(v.thumbUrl).exists : null } });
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
      v.shares = (v.shares || 0) + 1;
      if (me) notify(cleanUser(v.username), 'share', me.username, v.id, 'compartilhou seu vídeo');
      save(); return send(res, 200, { shares: v.shares,
        sharePath: sharePathFor(v.id), shareUrl: shareUrlFor(v.id) }); }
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
    if (seg[3] === 'comments' && seg.length === 4 && method === 'GET')
      return send(res, 200, { comments: v.comments.slice(-200)
        .map((c) => publicComment(c, me && me.username)) });
    if (seg[3] === 'comments' && seg[4] && seg[5] === 'like' && seg.length === 6 && method === 'POST') {
      if (needAuth()) return;
      const cm = v.comments.find((c) => c.id === seg[4]);
      if (!cm) return send(res, 404, { error: 'comentário não encontrado' });
      if (!Array.isArray(cm.likedBy)) { // legado restaurado sem migração
        cm.likeBase = Math.max(0, parseInt(cm.likes, 10) || 0); cm.likedBy = []; }
      const i = cm.likedBy.indexOf(me.username);
      if (i >= 0) cm.likedBy.splice(i, 1);
      else { cm.likedBy.push(me.username);
        notify(cleanUser(cm.username), 'comment-like', me.username, v.id, 'curtiu seu comentário'); }
      save();
      return send(res, 200, { liked: i < 0, likes: commentLikes(cm),
        comment: publicComment(cm, me.username) });
    }
    if (seg[3] === 'comments' && seg.length === 4 && method === 'POST') {
      if (needAuth()) return;
      const text = String(body.text || '').trim().slice(0, 500);
      if (!text) return send(res, 400, { error: 'comentário vazio' });
      const replyToId = String(body.replyToId || '').trim().slice(0, 80);
      let parent = null;
      if (replyToId) {
        parent = v.comments.find((c) => c.id === replyToId);
        if (!parent) return send(res, 400, { error: 'replyToId inválido (comentário não é desse vídeo)' });
      }
      const replyTo = String(body.replyTo || '').trim().slice(0, 60) ||
        (parent ? parent.username : '');
      const cm = { id: id('c'), username: '@' + me.username, name: me.name, text,
        replyTo, replyToId, likedBy: [], likeBase: 0, createdAt: now(),
        founder: me.username === FOUNDER_USERNAME, verified: me.username === FOUNDER_USERNAME };
      v.comments.push(cm);
      notify(cleanUser(v.username), 'comment', me.username, v.id, (replyTo ? 'respondeu ' + replyTo + ': ' : 'comentou: ') + text.slice(0, 80));
      if (replyTo && cleanUser(replyTo) !== cleanUser(v.username))
        notify(cleanUser(replyTo), 'comment-reply', me.username, v.id, 'respondeu seu comentário: ' + text.slice(0, 80));
      save();
      return send(res, 201, { comment: publicComment(cm, me.username), comments: v.comments.length });
    }
  }

  // --- usuários / seguir / busca ---
  if (seg[0] === 'api' && seg[1] === 'users' && seg[2]) {
    const target = cleanUser(seg[2]);
    if (seg.length === 3 && method === 'GET') {
      const u = db.users[target];
      if (!isRealAccount(u)) return send(res, 404, { error: 'usuário não encontrado' });
      const byRecent = (a, b) => b.createdAt - a.createdAt;
      const vids = realVideos().filter((v) => cleanUser(v.username) === target).sort(byRecent);
      const reposted = realVideos().filter((v) => (v.reposts || []).includes(target)).sort(byRecent);
      const liked = realVideos().filter((v) => (v.likes || []).includes(target)).sort(byRecent);
      const isOwner = !!(me && me.username === target);
      return send(res, 200, {
        user: publicUser(u),
        videos: vids.map((v) => publicVideo(v, me && me.username)),
        repostedVideos: reposted.map((v) => publicVideo(v, me && me.username)),
        // v20: curtidos só pro dono; pros outros, lista vazia + likedPrivate
        likedVideos: isOwner ? liked.map((v) => publicVideo(v, me.username)) : [],
        likedPrivate: !isOwner,
        counts: { videos: vids.length,
          likesReceived: vids.reduce((sum, v) => sum + (v.likes || []).length, 0),
          reposts: reposted.length, liked: liked.length },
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
    // v20: "#grau" e "grau" acham a hashtag; "@bia" e "bia" acham a menção
    const q = (url.searchParams.get('q') || '').trim().toLowerCase().replace(/^[#@]+/, '');
    const videos = realVideos().filter((v) => !q ||
      (v.caption + ' ' + v.tags + ' ' + v.username + ' ' + v.name + ' ' + v.song + ' ' +
        videoHashtags(v).map((t) => '#' + t + ' ' + t).join(' ') + ' ' +
        videoMentions(v).map((u) => '@' + u + ' ' + u + ' ' +
          ((db.users[u] && db.users[u].name) || '')).join(' ')).toLowerCase().includes(q))
      .sort((a, b) => b.createdAt - a.createdAt);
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
        typing: isTyping(username, me.username),
        unread: db.messages.filter((m) => m.from === username && m.to === me.username &&
          !(m.readBy || []).includes(me.username)).length,
        last })),
      unread: unreadCounts(me.username) });
  }
  if (p === '/api/typing' && method === 'POST') {
    if (needAuth()) return;
    const to = cleanUser(body.to || body.username);
    if (!isRealAccount(db.users[to])) return send(res, 404, { error: 'usuário não encontrado' });
    const typing = body.typing !== false;
    if (typing) typingState.set(me.username + '->' + to, now());
    else typingState.delete(me.username + '->' + to);
    return send(res, 200, { ok: true, to: '@' + to, typing, expiresInMs: typing ? 4000 : 0 });
  }
  if (seg[0] === 'api' && seg[1] === 'messages' && seg[2]) {
    if (needAuth()) return;
    // v17: /api/messages/:id/react e /:id/read (id da mensagem) têm
    // prioridade; /:username/read continua sendo o "ler conversa" antigo.
    const byId = db.messages.find((m) => m.id === seg[2]);
    if (seg[3] === 'react' && method === 'POST') {
      if (!byId) return send(res, 404, { error: 'mensagem não encontrada' });
      if (byId.from !== me.username && byId.to !== me.username)
        return send(res, 403, { error: 'você não faz parte dessa conversa' });
      let emoji = String(body.emoji || '').trim();
      if (emoji === '❤') emoji = '❤️';
      if (!REACTION_EMOJIS.includes(emoji))
        return send(res, 400, { error: 'reação não aceita (use ❤️ 😂 🔥 👏 😮)' });
      byId.reactions = byId.reactions || [];
      const mine = '@' + me.username;
      const cur = byId.reactions.find((r) => r.emoji === emoji);
      const had = !!(cur && cur.users.includes(mine));
      for (const r of byId.reactions) r.users = r.users.filter((u) => u !== mine); // 1 reação por pessoa
      if (!had) {
        if (cur) cur.users.push(mine);
        else byId.reactions.push({ emoji, users: [mine] });
      }
      byId.reactions = byId.reactions.filter((r) => r.users.length);
      save();
      const pub = publicMessage(byId, me.username);
      return send(res, 200, { ok: true, reacted: !had, emoji, reactions: pub.reactions, message: pub });
    }
    if (seg[3] === 'read' && method === 'POST' && byId) {
      if (byId.from !== me.username && byId.to !== me.username)
        return send(res, 403, { error: 'você não faz parte dessa conversa' });
      if (byId.to === me.username && !byId.readAt) {
        byId.readAt = now();
        byId.readBy = byId.readBy || [];
        if (!byId.readBy.includes(me.username)) byId.readBy.push(me.username);
        save();
      }
      return send(res, 200, { ok: true, readAt: byId.readAt || null,
        message: publicMessage(byId, me.username), unread: unreadCounts(me.username) });
    }
    const other = cleanUser(seg[2]);
    if (method === 'GET' && seg.length === 3) {
      const typing = isTyping(other, me.username);
      return send(res, 200, { typing, peerTyping: typing,
        typingUser: typing ? '@' + other : null,
        messages: db.messages.filter((m) =>
          (m.from === me.username && m.to === other) || (m.from === other && m.to === me.username)).slice(-200)
          .map((m) => publicMessage(m, me.username)) });
    }
    if (seg[3] === 'read' && method === 'POST') {
      for (const m of db.messages)
        if (m.from === other && m.to === me.username) {
          m.readBy = m.readBy || [];
          if (!m.readBy.includes(me.username)) m.readBy.push(me.username);
          if (!m.readAt) m.readAt = now();
        }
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
      let kind = String(body.kind || '').trim().toLowerCase();
      if (!kind) kind = shared ? 'video' : 'text';
      if (!['text', 'video', 'voice'].includes(kind))
        return send(res, 400, { error: 'kind inválido (use text, video ou voice)' });
      const mediaUrl = String(body.mediaUrl || '').trim().slice(0, 500);
      if (mediaUrl && !(/^\/media\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(mediaUrl) || mediaUrl.startsWith('https://')))
        return send(res, 400, { error: 'mediaUrl inválido (use /media/... do upload ou uma URL https)' });
      if ((kind === 'voice' || kind === 'video') && !mediaUrl && !shared)
        return send(res, 400, { error: kind === 'voice'
          ? 'envia o áudio primeiro (POST /api/uploads/audio) e manda o mediaUrl'
          : 'envia o vídeo primeiro (POST /api/uploads/video) e manda o mediaUrl ou videoId' });
      const replyTo = String(body.replyTo || '').trim().slice(0, 60);
      if (replyTo && !db.messages.some((m) => m.id === replyTo &&
          ((m.from === me.username && m.to === other) || (m.from === other && m.to === me.username))))
        return send(res, 400, { error: 'replyTo inválido (mensagem não é dessa conversa)' });
      const duration = Math.min(600, Math.max(0, Math.round(parseFloat(body.duration) || 0)));
      if (!text && !shared && !mediaUrl) return send(res, 400, { error: 'mensagem vazia' });
      const m = { id: id('m'), from: me.username, to: other,
        text: text || (shared ? '🎬 ' + shared.caption : kind === 'voice' ? '🎤 Áudio' : '🎬 Vídeo'),
        videoId: shared ? shared.id : '', kind, mediaUrl, duration, replyTo,
        reactions: [], createdAt: now(), readBy: [me.username], readAt: null };
      db.messages.push(m);
      typingState.delete(me.username + '->' + other); // enviou = parou de digitar
      notify(other, shared || kind === 'video' ? 'video-message' : kind === 'voice' ? 'voice-message' : 'message',
        me.username, m.videoId,
        shared || kind === 'video' ? 'te enviou um vídeo' : kind === 'voice' ? 'te enviou um áudio' : 'te mandou uma mensagem');
      save();
      return send(res, 201, { message: publicMessage(m, me.username) });
    }
  }

  // --- LIVE (só lives reais) ---
  const liveAlive = (l) => !l.ended && now() - l.lastSeen < 90000;
  if (p === '/api/live' && method === 'GET')
    return send(res, 200, { lives: Object.values(db.lives).filter(liveAlive)
      .map((l) => liveState(l, false)) });
  if (p === '/api/live/start' && method === 'POST') {
    if (needAuth()) return;
    const l = { id: id('live'), username: me.username, title: String(body.title || 'Ao vivo no REVO').slice(0, 120),
      chat: [], hearts: 0, startedAt: now(), lastSeen: now(), ended: false,
      viewers: {}, peakViewers: 0, giftsTotal: 0, giftTotals: {}, reactions: {},
      pinnedMessage: null, slowModeSec: 0, lastChatAt: {} };
    touchViewer(l, me.username);
    db.lives[l.id] = l; save();
    return send(res, 201, { live: liveState(l, true) });
  }
  if (seg[0] === 'api' && seg[1] === 'live' && seg[2]) {
    const l = db.lives[seg[2]];
    if (!l || l.ended) return send(res, 404, { error: 'live não encontrada ou encerrada' });
    ensureLive(l);
    if (seg.length === 3 && method === 'GET')
      return send(res, 200, { live: liveState(l, true) });
    if (needAuth()) return;
    if (seg[3] === 'heartbeat' && method === 'POST') {
      // entrar/ficar na live = heartbeat; só o dono mantém a live viva
      if (l.username === me.username) l.lastSeen = now();
      touchViewer(l, me.username); save();
      return send(res, 200, { ok: true, ...liveState(l, true) });
    }
    if (seg[3] === 'leave' && method === 'POST') {
      delete l.viewers[me.username]; save();
      return send(res, 200, { ok: true, ...liveState(l, false) });
    }
    if (seg[3] === 'end' && method === 'POST') {
      if (l.username !== me.username) return send(res, 403, { error: 'só o dono encerra' });
      l.ended = true; save();
      return send(res, 200, { ok: true, ...liveState(l, false) });
    }
    if (seg[3] === 'react' && method === 'POST') {
      let emoji = String(body.emoji || '❤️').trim();
      if (emoji === '❤') emoji = '❤️';
      if (!REACTION_EMOJIS.includes(emoji))
        return send(res, 400, { error: 'reação não aceita (use ❤️ 😂 🔥 👏 😮)' });
      l.hearts += 1;
      l.reactions[emoji] = (l.reactions[emoji] || 0) + 1;
      touchViewer(l, me.username); save();
      return send(res, 200, { ok: true, emoji, ...liveState(l, false) });
    }
    if (seg[3] === 'control' && method === 'POST') {
      if (l.username !== me.username)
        return send(res, 403, { error: 'só o dono da live controla (fixar, modo lento, título)' });
      const action = String(body.action || '').trim().toLowerCase();
      if (action === 'pin') {
        const entry = l.chat.find((c) => c.id === String(body.messageId || ''));
        if (!entry) return send(res, 404, { error: 'mensagem do chat não encontrada pra fixar' });
        l.pinnedMessage = entry;
      } else if (action === 'unpin') {
        l.pinnedMessage = null;
      } else if (action === 'slowmode') {
        const sec = parseInt(body.seconds ?? body.slowModeSec, 10);
        if (![0, 3, 5, 10, 30].includes(sec))
          return send(res, 400, { error: 'modo lento inválido (use 0, 3, 5, 10 ou 30 segundos)' });
        l.slowModeSec = sec;
      } else if (action === 'title') {
        const title = String(body.title || '').trim().slice(0, 120);
        if (!title) return send(res, 400, { error: 'título vazio' });
        l.title = title;
      } else {
        return send(res, 400, { error: 'ação inválida (use pin, unpin, slowmode ou title)' });
      }
      l.lastSeen = now(); save();
      return send(res, 200, { ok: true, action, ...liveState(l, true) });
    }
    if (seg[3] === 'chat' && method === 'POST') {
      const text = String(body.text || '').trim().slice(0, 300);
      if (!text) return send(res, 400, { error: 'mensagem vazia' });
      if (l.slowModeSec > 0 && l.username !== me.username) {
        const waitMs = l.slowModeSec * 1000 - (now() - (l.lastChatAt[me.username] || 0));
        if (waitMs > 0) {
          const retryAfter = Math.ceil(waitMs / 1000);
          return send(res, 429, { error: 'modo lento: espera ' + retryAfter + 's pra mandar outra',
            retryAfter, retryAfterSec: retryAfter, slowModeSec: l.slowModeSec });
        }
      }
      const entry = { id: id('lc'), username: '@' + me.username, name: me.name, text, createdAt: now(),
        founder: me.username === FOUNDER_USERNAME, verified: me.username === FOUNDER_USERNAME };
      l.chat.push(entry);
      if (l.chat.length > 500) l.chat = l.chat.slice(-500);
      l.lastChatAt[me.username] = now();
      touchViewer(l, me.username);
      save(); return send(res, 201, { ok: true, message: entry, ...liveState(l, true) });
    }
    if (seg[3] === 'gift' && method === 'POST') {
      const value = Math.min(1000, Math.max(1, parseInt(body.value, 10) || 1));
      const gift = String(body.gift || 'presente').slice(0, 80);
      l.hearts += value;
      l.giftsTotal += value;
      l.giftTotals[me.username] = (l.giftTotals[me.username] || 0) + value;
      const entry = { id: id('lg'), username: '@' + me.username, name: me.name,
        text: 'enviou ' + gift + ' (+' + value + ')', gift, value, system: true, createdAt: now(),
        founder: me.username === FOUNDER_USERNAME, verified: me.username === FOUNDER_USERNAME };
      l.chat.push(entry); if (l.chat.length > 500) l.chat = l.chat.slice(-500);
      touchViewer(l, me.username);
      notify(l.username, 'live-gift', me.username, '', 'enviou ' + gift + ' na sua LIVE');
      save(); return send(res, 200, { ok: true, message: entry, ...liveState(l, true) });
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
