'use strict';
/* Teste v16: sobe o servidor com banco temporário que já contém demo antigo
 * e exercita migração, presença/pessoas reais, upload de vídeo real + Range,
 * publicar, feed da outra conta, seguir/comentar/responder/republicar/DM/LIVE. */
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'revo16-'));
process.env.REVO_FOUNDER_CLAIM_CODE = 'codigo-secreto-teste';
process.env.FLUXO_DB = path.join(tmp, 'data.json');
process.env.REVO_UPLOAD_DIR = path.join(tmp, 'data', 'uploads');
// Banco "antigo" (pré-v16): demo + founder-welcome + 1 vídeo real antigo.
fs.writeFileSync(process.env.FLUXO_DB, JSON.stringify({
  users: {
    kaua_022_: { username: 'kaua_022_', email: '', providers: {}, name: 'Kaua', bio: '',
      salt: '', passHash: '', founder: true, verified: true, official: true, claimed: false, createdAt: 1 },
    antiga: { username: 'antiga', email: 'antiga@exemplo.com', providers: {}, name: 'Antiga',
      bio: '', salt: 'x', passHash: 'hash-antigo', createdAt: 2 },
  },
  tokens: {},
  videos: [
    { id: 'demo1', username: '@lia.danca', name: 'Lia', caption: 'demo danca', tags: '#danca',
      song: '', emoji: '💃', mood: 'Tudo', mediaUrl: '', duration: 15, likes: [], comments: [],
      shares: 0, reposts: [], demo: true, createdAt: 3 },
    { id: 'founder-welcome', username: '@kaua_022_', name: 'Kaua', caption: 'bem-vindo fake',
      tags: '', song: '', emoji: '👑', mood: 'Tudo', mediaUrl: '', duration: 15, likes: [],
      comments: [], shares: 0, reposts: [], demo: false, founder: true, createdAt: 4 },
    { id: 'sem-media', username: '@antiga', name: 'Antiga', caption: 'legenda sem arquivo',
      tags: '', song: '', emoji: '🎬', mood: 'Tudo', mediaUrl: '', duration: 15, likes: [],
      comments: [], shares: 0, reposts: [], demo: false, createdAt: 5 },
    { id: 'real-antigo', username: '@antiga', name: 'Antiga', caption: 'vídeo real antigo',
      tags: '#revo', song: '', emoji: '🎬', mood: 'Tudo', mediaUrl: '/media/antigo.mp4',
      duration: 15, likes: [], comments: [], shares: 0, reposts: [], demo: false, createdAt: 6 },
  ],
  follows: { antiga: ['kaua_022_'] }, messages: [], notifications: [], lives: {},
}));
const server = require('./server');

let base, token, token2, videoId, liveId, mediaUrl, fails = 0;
function check(name, cond, extra) {
  console.log((cond ? 'OK  ' : 'FAIL') + ' ' + name + (cond ? '' : '  ' + JSON.stringify(extra || '')));
  if (!cond) fails++;
}
async function call(method, p, body, tok) {
  const r = await fetch(base + p, {
    method, headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: 'Bearer ' + tok } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: await r.json().catch(() => ({})) };
}

server.listen(0, async () => {
  base = 'http://127.0.0.1:' + server.address().port;
  try {
    let r = await call('GET', '/api/health');
    check('health v16 + features', r.status === 200 && r.json.ok && r.json.version === '16.0.0' &&
      r.json.features.realVideoUpload === true && r.json.features.presence === true &&
      r.json.features.realPeopleOnly === true, r.json);
    check('health fundador ainda não reivindicado', r.json.founder.username === '@kaua_022_' &&
      r.json.founder.claimed === false, r.json.founder);

    // migração v16 expurgou demo + founder-welcome do banco existente
    const dbOnDisk = fs.readFileSync(process.env.FLUXO_DB, 'utf8');
    check('migração expurga demo/founder-welcome do DB',
      !dbOnDisk.includes('demo1') && !dbOnDisk.includes('founder-welcome'), dbOnDisk.slice(0, 200));
    r = await call('GET', '/api/feed?limit=50');
    check('feed sem demo, só vídeo real com mediaUrl', r.status === 200 &&
      r.json.videos.length === 1 && r.json.videos[0].id === 'real-antigo' &&
      r.json.videos.every((v) => v.mediaUrl && !v.demo), r.json.videos);
    r = await call('GET', '/api/search?q=danca');
    check('busca sem demo', r.status === 200 && r.json.videos.length === 0 && r.json.users.length === 0, r.json);
    r = await call('GET', '/api/users/lia.danca');
    check('perfil demo -> 404', r.status === 404, r);
    r = await call('GET', '/api/people');
    check('people: só contas reais, fundador não reivindicado fora',
      r.status === 200 && r.json.people.length === 1 && r.json.people[0].username === '@antiga' &&
      r.json.people[0].online === false && r.json.people[0].followingByMe === false, r.json.people);

    // fundador reservado + reivindicação (preservado)
    r = await call('POST', '/api/auth/register', { username: 'kaua_022_', password: 'senha123', name: 'Impostor' });
    check('register fundador reservado -> 403', r.status === 403 && /reservado/.test(r.json.error), r);
    r = await call('POST', '/api/auth/claim-founder', { claimCode: 'errado', password: 'senha123' });
    check('claim código errado -> 403', r.status === 403, r);
    r = await call('POST', '/api/auth/claim-founder', { claimCode: 'codigo-secreto-teste', password: 'senha123', name: 'Kaua' });
    check('claim fundador', r.status === 200 && !!r.json.token && r.json.user.founder === true &&
      r.json.user.verified === true && r.json.user.claimed === true, r); token = r.json.token;
    r = await call('POST', '/api/auth/login', { username: 'kaua_022_', password: 'senha123' });
    check('login fundador', r.status === 200 && !!r.json.token, r); token = r.json.token;
    r = await call('POST', '/api/auth/register', { username: 'bia.teste', password: 'senha456', name: 'Bia' });
    check('register segunda conta', r.status === 201, r); token2 = r.json.token;

    // presença + pessoas online
    r = await call('POST', '/api/presence', {});
    check('presence sem auth -> 401', r.status === 401, r);
    r = await call('POST', '/api/presence', {}, token2);
    check('presence heartbeat', r.status === 200 && r.json.ok === true && r.json.online === true &&
      r.json.username === '@bia.teste' && r.json.lastSeen > 0, r);
    r = await call('GET', '/api/people', undefined, token2);
    const bia = r.json.people.find((p) => p.username === '@bia.teste');
    const kaua = r.json.people.find((p) => p.username === '@kaua_022_');
    check('people online + campos', r.status === 200 && !!bia && bia.online === true && bia.name === 'Bia' &&
      typeof bia.followers === 'number' && typeof bia.following === 'number' &&
      bia.founder === false && bia.verified === false && bia.followingByMe === false &&
      !!kaua && kaua.online === true && kaua.founder === true && kaua.verified === true &&
      kaua.followingByMe === true && kaua.followers >= 1, r.json.people);
    check('people sem demo', !r.json.people.some((p) => /lia|demo/.test(p.username)), r.json.people);

    // upload real: rejeições
    const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(64, 7)]);
    let up = await fetch(base + '/api/uploads/video', { method: 'POST',
      headers: { 'Content-Type': 'video/mp4' }, body: mp4 });
    check('upload sem auth -> 401', up.status === 401, up.status);
    up = await fetch(base + '/api/uploads/video', { method: 'POST',
      headers: { 'Content-Type': 'text/plain', Authorization: 'Bearer ' + token }, body: 'oi' });
    check('upload tipo errado -> 415', up.status === 415, up.status);
    up = await fetch(base + '/api/uploads/video', { method: 'POST',
      headers: { 'Content-Type': 'video/mp4', Authorization: 'Bearer ' + token }, body: mp4 });
    const upJson = await up.json().catch(() => ({}));
    check('upload mp4 -> 201 {id,mediaUrl,size,contentType}', up.status === 201 && !!upJson.id &&
      /^\/media\/[A-Za-z0-9._-]+\.mp4$/.test(upJson.mediaUrl) && upJson.size === mp4.length &&
      upJson.contentType === 'video/mp4', upJson);
    mediaUrl = upJson.mediaUrl;
    check('arquivo salvo em REVO_UPLOAD_DIR',
      fs.existsSync(path.join(process.env.REVO_UPLOAD_DIR, path.basename(mediaUrl))), mediaUrl);

    // GET /media com Range
    let mr = await fetch(base + mediaUrl, { headers: { Range: 'bytes=2-5' } });
    const slice = Buffer.from(await mr.arrayBuffer());
    check('media Range -> 206 parcial', mr.status === 206 &&
      mr.headers.get('content-range') === 'bytes 2-5/' + mp4.length &&
      slice.equals(mp4.subarray(2, 6)), { status: mr.status, cr: mr.headers.get('content-range') });
    mr = await fetch(base + mediaUrl);
    check('media GET completo -> 200', mr.status === 200 &&
      Buffer.from(await mr.arrayBuffer()).equals(mp4), mr.status);
    mr = await fetch(base + '/media/nao-existe.mp4');
    check('media inexistente -> 404', mr.status === 404, mr.status);

    // publicar exige mediaUrl; com mediaUrl a outra conta vê no feed
    r = await call('POST', '/api/videos', { caption: 'sem arquivo' }, token);
    check('publicar sem mediaUrl -> 400', r.status === 400, r);
    r = await call('POST', '/api/videos', { caption: 'Meu vídeo real 🎬', tags: '#revo', mediaUrl }, token);
    check('publicar com mediaUrl', r.status === 201 && !!r.json.video.id &&
      r.json.video.mediaUrl === mediaUrl, r); videoId = r.json.video.id;
    r = await call('GET', '/api/feed?limit=50', undefined, token2);
    check('outra conta vê no feed', r.status === 200 &&
      r.json.videos.some((v) => v.id === videoId && v.mediaUrl === mediaUrl) &&
      r.json.videos.every((v) => v.mediaUrl && !v.demo), r.json.videos.map((v) => v.id));

    // seguir / curtir / comentar / responder / republicar (quem republicou)
    r = await call('POST', '/api/users/bia.teste/follow', {}, token);
    check('seguir', r.status === 200 && r.json.following === true && r.json.followers === 1, r);
    r = await call('POST', '/api/videos/' + videoId + '/like', {}, token2);
    check('curtir', r.status === 200 && r.json.liked === true && r.json.likes === 1, r);
    r = await call('POST', '/api/videos/' + videoId + '/comments', { text: 'top demais 🔥' }, token2);
    check('comentar', r.status === 201 && r.json.comments === 1, r);
    r = await call('POST', '/api/videos/' + videoId + '/comments', { text: 'valeu!', replyTo: '@bia.teste' }, token);
    check('responder comentário', r.status === 201 && r.json.comment.replyTo === '@bia.teste', r);
    r = await call('GET', '/api/videos/' + videoId + '/comments');
    check('listar comentários c/ resposta', r.status === 200 && r.json.comments.length === 2 &&
      r.json.comments[1].replyTo === '@bia.teste', r.json.comments);
    r = await call('POST', '/api/videos/' + videoId + '/repost', {}, token2);
    check('republicar + quem republicou', r.status === 200 && r.json.reposted === true &&
      r.json.repostedBy[0].username === '@bia.teste', r);
    r = await call('GET', '/api/users/bia.teste', undefined, token2);
    check('perfil aba republicados só real', r.status === 200 && r.json.repostedVideos.length === 1 &&
      r.json.videos.every((v) => v.mediaUrl), r.json);
    r = await call('GET', '/api/users/kaua_022_', undefined, token2);
    check('perfil fundador só vídeos reais', r.status === 200 && r.json.user.founder === true &&
      r.json.videos.length === 1 && r.json.videos[0].id === videoId, r.json.videos);

    // DM (texto + vídeo) e notificações
    r = await call('POST', '/api/messages/bia.teste', { text: 'oi bia!', videoId }, token);
    check('DM com vídeo', r.status === 201 && r.json.message.videoId === videoId &&
      r.json.message.video.mediaUrl === mediaUrl, r);
    r = await call('GET', '/api/messages/kaua_022_', undefined, token2);
    check('receber DM', r.status === 200 && r.json.messages.length === 1, r);
    r = await call('POST', '/api/messages/lia.danca', { text: 'oi demo' }, token);
    check('DM pra pessoa inexistente -> 404', r.status === 404, r);
    r = await call('GET', '/api/notifications', undefined, token);
    check('notificações reais', r.status === 200 && r.json.notifications.length >= 2, r.json.notifications);

    // LIVE real
    r = await call('GET', '/api/live');
    check('live lista vazia (sem fingir)', r.status === 200 && r.json.lives.length === 0, r);
    r = await call('POST', '/api/live/start', { title: 'Live do Kaua' }, token);
    check('iniciar live', r.status === 201 && !!r.json.live.id, r); liveId = r.json.live.id;
    r = await call('POST', '/api/live/' + liveId + '/chat', { text: 'salve!' }, token2);
    check('chat da live', r.status === 201 && r.json.message.text === 'salve!', r);
    r = await call('POST', '/api/live/' + liveId + '/gift', { value: 5, gift: '❤️ Coração' }, token2);
    check('presente na live', r.status === 200 && r.json.hearts === 5, r);
    r = await call('POST', '/api/live/' + liveId + '/end', {}, token);
    check('encerrar live', r.status === 200, r);

    // e-mail + OAuth honesto (preservado)
    r = await call('POST', '/api/auth/register', { email: 'kaua@exemplo.com', password: 'senha789', name: 'Kaua Email' });
    check('register por e-mail', r.status === 201 && r.json.user.email === 'kaua@exemplo.com', r);
    r = await call('POST', '/api/auth/login', { email: 'kaua@exemplo.com', password: 'senha789' });
    check('login por e-mail', r.status === 200 && !!r.json.token, r);
    r = await call('POST', '/api/auth/oauth', { provider: 'google', idToken: 'token-falso' });
    check('oauth google sem config -> 501 honesto', r.status === 501 && /GOOGLE_CLIENT_ID/.test(r.json.error), r);
    r = await call('GET', '/api/nao-existe');
    check('404', r.status === 404, r);
  } catch (e) {
    console.error('ERRO', e); fails++;
  }
  console.log(fails === 0 ? '\nTODOS OS TESTES PASSARAM ✅' : '\n' + fails + ' FALHA(S) ❌');
  server.close(() => process.exit(fails ? 1 : 0));
});
