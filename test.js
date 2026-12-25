'use strict';
/* Teste v20 (inclui v19/v18/v17): sobe o servidor com banco temporário que já contém demo antigo
 * e exercita migração, presença/pessoas reais, upload de vídeo real + Range,
 * publicar, feed da outra conta, seguir/comentar/responder/republicar,
 * DM premium (digitando/reação/lido/resposta/voz), LIVE premium
 * (espectadores/pico/ranking/reação/fixar/modo lento) e o v20: hashtags/
 * menções, abas do feed, hashtags em alta, sugestões, perfil com curtidos
 * privados, curtida em comentário, rascunhos e link /v/:id com OG. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'revo20-'));
process.env.REVO_FOUNDER_CLAIM_CODE = 'codigo-secreto-teste';
process.env.REVO_PUBLIC_URL = 'https://revo.exemplo.com/';
process.env.FLUXO_DB = path.join(tmp, 'data.json');
process.env.REVO_UPLOAD_DIR = path.join(tmp, 'data', 'uploads');
// Banco "antigo" (pré-v16): demo + founder-welcome + 1 vídeo real antigo.
fs.writeFileSync(process.env.FLUXO_DB, JSON.stringify({
  users: {
    kaua_022_: { username: 'kaua_022_', email: '', providers: {}, name: 'Kaua', bio: '',
      salt: '', passHash: '', founder: true, verified: true, official: true, claimed: false, createdAt: 1 },
    antiga: { username: 'antiga', email: 'antiga@exemplo.com', providers: {}, name: 'Antiga',
      bio: '', salt: 'sal-antiga',
      passHash: crypto.scryptSync('senha-antiga', 'sal-antiga', 64).toString('hex'), createdAt: 2 },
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
      duration: 15, likes: [], shares: 0, reposts: [], demo: false, createdAt: 6,
      // comentário legado v19: likes é número (vira likeBase na migração v20)
      comments: [{ id: 'c-antigo', username: '@antiga', name: 'Antiga',
        text: 'comentário antigo', replyTo: '', likes: 7, createdAt: 6 }] },
  ],
  follows: { antiga: ['kaua_022_'] }, messages: [], notifications: [], lives: {},
  // 50 rascunhos da antiga: testa o limite por usuário sem 50 requests
  drafts: Array.from({ length: 50 }, (_, i) => ({ id: 'draft-antigo-' + i,
    username: 'antiga', caption: 'rascunho antigo ' + i, tags: '', hashtags: [],
    mentions: [], mediaUrl: '', thumbUrl: '', coverTimeSec: 0, duration: 0,
    mood: 'Tudo', song: '', createdAt: 10 + i, updatedAt: 10 + i })),
}));
const server = require('./server');

let base, token, token2, token3, videoId, liveId, mediaUrl, dmId, liveChatId, fails = 0, total = 0;
function check(name, cond, extra) {
  total++;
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
    check('health v20 + features', r.status === 200 && r.json.ok && r.json.version === '20.0.0' &&
      r.json.features.chatV2 === true && r.json.features.liveV2 === true &&
      r.json.features.realVideoUpload === true && r.json.features.presence === true &&
      r.json.features.realPeopleOnly === true && r.json.features.videoThumbnail === true &&
      r.json.features.publishVerify === true && r.json.features.idempotentPublish === true &&
      r.json.features.backupExport === true && r.json.features.videoEditor === true &&
      r.json.features.hashtags === true && r.json.features.mentions === true &&
      r.json.features.drafts === true && r.json.features.feedTabs === true &&
      r.json.features.commentLikes === true && r.json.features.shareLinks === true &&
      r.json.features.suggestions === true && !!r.json.persistence, r.json);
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
    check('feed padrão tab=foryou + vídeo antigo migrado v20', r.json.tab === 'foryou' &&
      r.json.precisaLogin === false &&
      JSON.stringify(r.json.videos[0].hashtags) === '["revo"]' &&
      Array.isArray(r.json.videos[0].mentions) && r.json.videos[0].mentions.length === 0 &&
      r.json.videos[0].coverTimeSec === 0 &&
      r.json.videos[0].sharePath === '/v/real-antigo' &&
      r.json.videos[0].shareUrl === 'https://revo.exemplo.com/v/real-antigo', r.json.videos[0]);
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
    r = await call('POST', '/api/auth/claim-founder', { email: 'kfelipee581@gmail.com', password: 'senha123' });
    check('claim só com e-mail do fundador -> 403 (exige código secreto)', r.status === 403, r);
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
    check('upload mp4 -> 201 {id,mediaUrl,size,contentType,sha256,verified}', up.status === 201 && !!upJson.id &&
      /^\/media\/[A-Za-z0-9._-]+\.mp4$/.test(upJson.mediaUrl) && upJson.size === mp4.length &&
      upJson.contentType === 'video/mp4' && /^[a-f0-9]{64}$/.test(upJson.sha256) &&
      upJson.verified === true, upJson);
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
    check('perfil dono vê curtidos + counts v20', r.json.likedPrivate === false &&
      r.json.likedVideos.length === 1 && r.json.likedVideos[0].id === videoId &&
      r.json.counts.videos === 0 && r.json.counts.likesReceived === 0 &&
      r.json.counts.reposts === 1 && r.json.counts.liked === 1, r.json.counts);
    r = await call('GET', '/api/users/kaua_022_', undefined, token2);
    check('perfil fundador só vídeos reais', r.status === 200 && r.json.user.founder === true &&
      r.json.videos.length === 1 && r.json.videos[0].id === videoId, r.json.videos);
    check('perfil de outro: curtidos privados + counts', r.json.likedPrivate === true &&
      Array.isArray(r.json.likedVideos) && r.json.likedVideos.length === 0 &&
      r.json.counts.videos === 1 && r.json.counts.likesReceived === 1 &&
      r.json.counts.reposts === 0 && r.json.counts.liked === 0, r.json.counts);

    // DM (texto + vídeo) e notificações
    r = await call('POST', '/api/messages/bia.teste', { text: 'oi bia!', videoId }, token);
    check('DM com vídeo', r.status === 201 && r.json.message.videoId === videoId &&
      r.json.message.video.mediaUrl === mediaUrl && r.json.message.kind === 'video' &&
      r.json.message.readAt === null && Array.isArray(r.json.message.reactions), r);
    dmId = r.json.message.id;
    r = await call('GET', '/api/messages/kaua_022_', undefined, token2);
    check('receber DM', r.status === 200 && r.json.messages.length === 1 &&
      r.json.typing === false, r);

    // chat premium v17: digitando, reação, lido, resposta, voz
    r = await call('POST', '/api/typing', { to: '@kaua_022_', typing: true }, token2);
    check('typing POST', r.status === 200 && r.json.ok === true && r.json.typing === true, r);
    r = await call('GET', '/api/messages/bia.teste', undefined, token);
    check('conversa mostra digitando do outro (<4s)', r.status === 200 && r.json.typing === true &&
      r.json.typingUser === '@bia.teste' && r.json.messages[0].kind === 'video' &&
      'readAt' in r.json.messages[0] && 'replyTo' in r.json.messages[0] &&
      'mediaUrl' in r.json.messages[0] && 'duration' in r.json.messages[0], r.json);
    r = await call('POST', '/api/typing', { to: '@kaua_022_', typing: false }, token2);
    check('typing false limpa', r.status === 200 && r.json.typing === false, r);
    r = await call('GET', '/api/messages/bia.teste', undefined, token);
    check('digitando some após limpar', r.status === 200 && r.json.typing === false, r.json.typing);
    r = await call('POST', '/api/auth/register', { username: 'caio.teste', password: 'senha999', name: 'Caio' });
    check('register terceira conta (não participante)', r.status === 201, r); token3 = r.json.token;
    r = await call('POST', '/api/messages/' + dmId + '/react', { emoji: '🔥' }, token3);
    check('reagir fora da conversa -> 403', r.status === 403, r);
    r = await call('POST', '/api/messages/' + dmId + '/react', { emoji: '💩' }, token2);
    check('reação fora da lista -> 400', r.status === 400, r);
    r = await call('POST', '/api/messages/' + dmId + '/react', { emoji: '❤️' }, token2);
    check('reagir ❤️', r.status === 200 && r.json.reacted === true &&
      r.json.reactions.length === 1 && r.json.reactions[0].emoji === '❤️' &&
      r.json.reactions[0].users.includes('@bia.teste'), r);
    r = await call('POST', '/api/messages/' + dmId + '/react', { emoji: '❤️' }, token2);
    check('reagir de novo desfaz (toggle)', r.status === 200 && r.json.reacted === false &&
      r.json.reactions.length === 0, r);
    r = await call('POST', '/api/messages/' + dmId + '/react', { emoji: '🔥' }, token2);
    check('reagir 🔥 fica na mensagem', r.status === 200 && r.json.message.reactions[0].emoji === '🔥', r);
    r = await call('POST', '/api/messages/' + dmId + '/read', {}, token2);
    check('read por id grava readAt', r.status === 200 && r.json.readAt > 0 &&
      r.json.message.readAt === r.json.readAt, r);
    r = await call('GET', '/api/messages/bia.teste', undefined, token);
    check('remetente vê readAt + reação', r.status === 200 &&
      r.json.messages.find((m) => m.id === dmId).readAt > 0 &&
      r.json.messages.find((m) => m.id === dmId).reactions[0].users.includes('@bia.teste'), r.json.messages);
    r = await call('POST', '/api/messages/kaua_022_', { text: 'recebido!', replyTo: dmId }, token2);
    check('responder com replyTo', r.status === 201 && r.json.message.replyTo === dmId &&
      r.json.message.kind === 'text', r);
    r = await call('POST', '/api/messages/kaua_022_', { text: 'x', replyTo: 'm-nao-existe' }, token2);
    check('replyTo inválido -> 400', r.status === 400, r);
    r = await call('POST', '/api/messages/bia.teste/read', {}, token);
    check('read da conversa (legado) grava readAt', r.status === 200 && r.json.ok === true, r);
    r = await call('GET', '/api/messages/kaua_022_', undefined, token2);
    check('readAt do legado visível', r.json.messages.some((m) => m.text === 'recebido!' && m.readAt > 0),
      r.json.messages);
    r = await call('POST', '/api/messages/bia.teste', { kind: 'voice', mediaUrl: 'http://inseguro.exemplo/a.m4a' }, token);
    check('mediaUrl http -> 400 (só /media/ ou https)', r.status === 400, r);
    r = await call('POST', '/api/messages/bia.teste', { kind: 'sticker', text: 'oi' }, token);
    check('kind inválido -> 400', r.status === 400, r);
    // upload de áudio + mensagem de voz
    const m4a = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypM4A '), Buffer.alloc(48, 3)]);
    let au = await fetch(base + '/api/uploads/audio', { method: 'POST',
      headers: { 'Content-Type': 'audio/mp4' }, body: m4a });
    check('upload áudio sem auth -> 401', au.status === 401, au.status);
    au = await fetch(base + '/api/uploads/audio', { method: 'POST',
      headers: { 'Content-Type': 'text/plain', Authorization: 'Bearer ' + token2 }, body: 'oi' });
    check('upload áudio tipo errado -> 415', au.status === 415, au.status);
    au = await fetch(base + '/api/uploads/audio', { method: 'POST',
      headers: { 'Content-Type': 'audio/mp4', Authorization: 'Bearer ' + token2 }, body: m4a });
    const auJson = await au.json().catch(() => ({}));
    check('upload m4a -> 201 mediaUrl .m4a', au.status === 201 &&
      /^\/media\/[A-Za-z0-9._-]+\.m4a$/.test(auJson.mediaUrl) && auJson.size === m4a.length, auJson);
    const audioUrl = auJson.mediaUrl;
    mr = await fetch(base + audioUrl, { headers: { Range: 'bytes=0-3' } });
    check('áudio em /media com Range -> 206', mr.status === 206 &&
      (mr.headers.get('content-type') || '').startsWith('audio/'), { status: mr.status, ct: mr.headers.get('content-type') });
    await mr.arrayBuffer();
    r = await call('POST', '/api/messages/kaua_022_',
      { kind: 'voice', mediaUrl: audioUrl, duration: 7 }, token2);
    check('mensagem de voz', r.status === 201 && r.json.message.kind === 'voice' &&
      r.json.message.mediaUrl === audioUrl && r.json.message.duration === 7, r);
    r = await call('GET', '/api/messages/bia.teste', undefined, token);
    check('receber voz na conversa', r.status === 200 &&
      r.json.messages.some((m) => m.kind === 'voice' && m.mediaUrl === audioUrl && m.duration === 7),
      r.json.messages.map((m) => m.kind));
    r = await call('POST', '/api/messages/lia.danca', { text: 'oi demo' }, token);
    check('DM pra pessoa inexistente -> 404', r.status === 404, r);
    r = await call('GET', '/api/notifications', undefined, token);
    check('notificações reais', r.status === 200 && r.json.notifications.length >= 2, r.json.notifications);

    // LIVE real
    r = await call('GET', '/api/live');
    check('live lista vazia (sem fingir)', r.status === 200 && r.json.lives.length === 0, r);
    r = await call('POST', '/api/live/start', { title: 'Live do Kaua' }, token);
    check('iniciar live', r.status === 201 && !!r.json.live.id && r.json.live.viewers === 1 &&
      r.json.live.peakViewers === 1 && r.json.live.slowModeSec === 0 &&
      r.json.live.pinnedMessage === null, r); liveId = r.json.live.id;
    r = await call('POST', '/api/live/' + liveId + '/heartbeat', {}, token);
    check('heartbeat dono: viewers/peak/campos v17', r.status === 200 && r.json.viewers === 1 &&
      r.json.peakViewers === 1 && r.json.giftsTotal === 0 &&
      Array.isArray(r.json.giftLeaderboard) && r.json.hearts === 0, r);
    r = await call('POST', '/api/live/' + liveId + '/heartbeat', {}, token2);
    check('heartbeat espectadora entra (viewers=2)', r.status === 200 && r.json.viewers === 2 &&
      r.json.peakViewers === 2, r);
    r = await call('POST', '/api/live/' + liveId + '/heartbeat', {}, token2);
    check('heartbeat repetido não duplica espectador', r.status === 200 && r.json.viewers === 2, r);
    r = await call('POST', '/api/live/' + liveId + '/chat', { text: 'salve!' }, token2);
    check('chat da live', r.status === 201 && r.json.message.text === 'salve!' &&
      r.json.viewers === 2, r);
    liveChatId = r.json.message.id;
    r = await call('POST', '/api/live/' + liveId + '/gift', { value: 5, gift: '❤️ Coração' }, token2);
    check('presente na live + ranking', r.status === 200 && r.json.hearts === 5 &&
      r.json.giftsTotal === 5 && r.json.giftLeaderboard.length === 1 &&
      r.json.giftLeaderboard[0].username === '@bia.teste' && r.json.giftLeaderboard[0].total === 5 &&
      r.json.chat.some((c) => c.system === true && /Coração/.test(c.text)), r);
    r = await call('POST', '/api/live/' + liveId + '/gift', { value: 2, gift: '🔥 Fogo' }, token);
    check('ranking ordenado top presenteadores', r.status === 200 && r.json.giftsTotal === 7 &&
      r.json.giftLeaderboard[0].username === '@bia.teste' &&
      r.json.giftLeaderboard[1].username === '@kaua_022_' && r.json.giftLeaderboard[1].total === 2, r);
    r = await call('POST', '/api/live/' + liveId + '/react', { emoji: '🔥' }, token2);
    check('reação na live soma hearts/reactions', r.status === 200 && r.json.hearts === 8 &&
      r.json.reactions['🔥'] === 1 && r.json.viewers === 2, r);
    r = await call('POST', '/api/live/' + liveId + '/react', { emoji: '💩' }, token2);
    check('reação live fora da lista -> 400', r.status === 400, r);
    r = await call('POST', '/api/live/' + liveId + '/control',
      { action: 'pin', messageId: liveChatId }, token2);
    check('control por não-dono -> 403', r.status === 403, r);
    r = await call('POST', '/api/live/' + liveId + '/control',
      { action: 'slowmode', seconds: 5 }, token2);
    check('slowmode por não-dono -> 403', r.status === 403, r);
    r = await call('POST', '/api/live/' + liveId + '/control',
      { action: 'pin', messageId: liveChatId }, token);
    check('dono fixa mensagem', r.status === 200 && r.json.pinnedMessage &&
      r.json.pinnedMessage.id === liveChatId && r.json.pinnedMessage.text === 'salve!', r);
    r = await call('POST', '/api/live/' + liveId + '/control',
      { action: 'slowmode', seconds: 7 }, token);
    check('slowmode inválido -> 400', r.status === 400, r);
    r = await call('POST', '/api/live/' + liveId + '/control',
      { action: 'slowmode', seconds: 5 }, token);
    check('dono liga modo lento 5s', r.status === 200 && r.json.slowModeSec === 5, r);
    r = await call('POST', '/api/live/' + liveId + '/chat', { text: 'de novo!' }, token2);
    check('modo lento bloqueia não-dono -> 429 retryAfter', r.status === 429 &&
      r.json.retryAfter >= 1 && r.json.slowModeSec === 5, r);
    r = await call('POST', '/api/live/' + liveId + '/chat', { text: 'dono fala livre' }, token);
    check('dono isento do modo lento', r.status === 201, r);
    r = await call('POST', '/api/live/' + liveId + '/control',
      { action: 'title', title: 'Live premium 🔥' }, token);
    check('dono troca título', r.status === 200 && r.json.title === 'Live premium 🔥', r);
    r = await call('POST', '/api/live/' + liveId + '/control', { action: 'unpin' }, token);
    check('dono desafixa', r.status === 200 && r.json.pinnedMessage === null, r);
    r = await call('POST', '/api/live/' + liveId + '/control',
      { action: 'slowmode', seconds: 0 }, token);
    check('dono desliga modo lento', r.status === 200 && r.json.slowModeSec === 0, r);
    r = await call('POST', '/api/live/' + liveId + '/leave', {}, token2);
    check('leave sai dos viewers, pico fica', r.status === 200 && r.json.viewers === 1 &&
      r.json.peakViewers === 2, r);
    r = await call('GET', '/api/live/' + liveId);
    check('GET live com estado v17', r.status === 200 && r.json.live.viewers === 1 &&
      r.json.live.peakViewers === 2 && r.json.live.giftsTotal === 7 &&
      r.json.live.title === 'Live premium 🔥' && Array.isArray(r.json.live.chat), r.json.live);
    r = await call('GET', '/api/live');
    check('lista lives com viewers', r.status === 200 && r.json.lives.length === 1 &&
      r.json.lives[0].viewers === 1 && r.json.lives[0].peakViewers === 2, r.json.lives);
    r = await call('POST', '/api/live/' + liveId + '/end', {}, token);
    check('encerrar live', r.status === 200, r);

    // --- v18: capa real + publicação idempotente + verificação + backup ---
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 3),
      Buffer.from([0xff, 0xd9])]);
    up = await fetch(base + '/api/uploads/thumbnail', { method: 'POST',
      headers: { 'Content-Type': 'image/jpeg' }, body: jpg });
    check('capa sem auth -> 401', up.status === 401, up.status);
    up = await fetch(base + '/api/uploads/thumbnail', { method: 'POST',
      headers: { 'Content-Type': 'text/plain', Authorization: 'Bearer ' + token }, body: 'oi' });
    check('capa tipo errado -> 415', up.status === 415, up.status);
    up = await fetch(base + '/api/uploads/thumbnail', { method: 'POST',
      headers: { 'Content-Type': 'image/jpeg', Authorization: 'Bearer ' + token }, body: jpg });
    const thumbJson = await up.json().catch(() => ({}));
    check('upload capa jpg -> 201 verificado', up.status === 201 &&
      /^\/media\/[A-Za-z0-9._-]+\.jpg$/.test(thumbJson.mediaUrl) &&
      thumbJson.size === jpg.length && thumbJson.verified === true &&
      thumbJson.kind === 'thumbnail', thumbJson);
    mr = await fetch(base + thumbJson.mediaUrl);
    check('capa servida como image/jpeg', mr.status === 200 &&
      (mr.headers.get('content-type') || '').includes('image/jpeg'), mr.status);

    const mp4b = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(96, 9)]);
    up = await fetch(base + '/api/uploads/video', { method: 'POST',
      headers: { 'Content-Type': 'video/mp4', Authorization: 'Bearer ' + token }, body: mp4b });
    const upB = await up.json().catch(() => ({}));
    const pubBody = { caption: 'Vídeo com capa real 🖼️', tags: '#revo', mediaUrl: upB.mediaUrl,
      thumbUrl: thumbJson.mediaUrl, clientUploadId: 'teste-idempotente-1', sha256: upB.sha256 };
    r = await call('POST', '/api/videos', pubBody, token);
    check('publicar com capa + verificação', r.status === 201 &&
      r.json.video.thumbUrl === thumbJson.mediaUrl && r.json.video.mediaExists === true &&
      r.json.verification.saved === true && r.json.verification.mediaExists === true &&
      r.json.verification.mediaSize === mp4b.length && r.json.verification.thumbExists === true, r);
    const video2Id = r.json.video.id;
    r = await call('POST', '/api/videos', pubBody, token);
    check('retry mesma clientUploadId não duplica', r.status === 200 && r.json.duplicate === true &&
      r.json.video.id === video2Id, r);
    r = await call('GET', '/api/feed?limit=50', undefined, token2);
    check('feed: capa real + mediaExists, sem duplicar', r.status === 200 &&
      r.json.videos.filter((v) => v.id === video2Id).length === 1 &&
      r.json.videos.find((v) => v.id === video2Id).thumbUrl === thumbJson.mediaUrl, r.json.videos);
    r = await call('GET', '/api/videos/' + video2Id, undefined, token2);
    check('verificação pós-publicação GET vídeo', r.status === 200 &&
      r.json.verification.saved === true && r.json.verification.mediaExists === true &&
      r.json.verification.thumbExists === true, r);
    r = await call('GET', '/api/my/videos', undefined, token);
    check('meus vídeos lista os 2 reais', r.status === 200 && r.json.videos.length === 2 &&
      r.json.videos.every((v) => v.mediaUrl), r.json.videos);
    r = await call('POST', '/api/videos',
      { caption: 'arquivo sumiu', mediaUrl: '/media/nao-existe-123.mp4' }, token);
    check('publicar com arquivo sumido -> 409 honesto', r.status === 409 &&
      /não está mais no servidor/.test(r.json.error), r);
    check('backup .bak existe ao lado do banco',
      fs.existsSync(process.env.FLUXO_DB + '.bak'), process.env.FLUXO_DB + '.bak');
    r = await call('GET', '/api/admin/backup', undefined, token2);
    check('backup por não-fundador -> 403', r.status === 403, r);
    r = await call('GET', '/api/admin/backup', undefined, token);
    check('fundador exporta backup sem tokens', r.status === 200 && r.json.ok === true &&
      r.json.version === '20.0.0' && Array.isArray(r.json.backup.drafts) &&
      !!r.json.backup.users.kaua_022_ && Array.isArray(r.json.backup.videos) &&
      !('tokens' in r.json.backup), r.json && Object.keys(r.json.backup || {}));
    const backupExportado = r.json.backup;
    r = await call('POST', '/api/admin/restore', { backup: { lixo: true } }, token);
    check('restaurar backup inválido -> 400', r.status === 400, r);
    r = await call('POST', '/api/admin/restore', { backup: backupExportado }, token2);
    check('restaurar por não-fundador -> 403', r.status === 403, r);
    r = await call('POST', '/api/admin/restore', { backup: backupExportado }, token);
    check('fundador restaura backup', r.status === 200 && r.json.restored === true &&
      r.json.videos >= 2, r);
    r = await call('GET', '/api/feed?limit=50', undefined, token);
    check('feed continua após restore', r.status === 200 &&
      r.json.videos.some((v) => v.id === video2Id), r.json.videos.map((v) => v.id));

    // --- v20: hashtags + menções + coverTimeSec + sharePath na publicação ---
    r = await call('POST', '/api/videos', {
      caption: 'Grau com @kaua_022_ e @caio.teste e @ninguem.real e @bia.teste #GRAU #Revo',
      tags: '#grau #Moto #REVO', hashtags: ['#Extra', 'extra'], mentions: ['@kaua_022_'],
      coverTimeSec: 3.5, duration: 20, mediaUrl }, token2);
    check('publicar v20 hashtags normalizadas únicas', r.status === 201 &&
      JSON.stringify(r.json.video.hashtags) === '["grau","revo","moto","extra"]', r.json.video);
    check('publicar v20 menções só conta real, sem autor/inválida',
      JSON.stringify(r.json.video.mentions.map((m) => m.username)) ===
        '["@kaua_022_","@caio.teste"]' &&
      r.json.video.mentions[0].name === 'Kaua' && r.json.video.mentions[0].founder === true &&
      r.json.video.mentions[0].verified === true &&
      JSON.stringify(r.json.video.taggedUsers) === JSON.stringify(r.json.video.mentions),
      r.json.video.mentions);
    check('publicar v20 coverTimeSec + sharePath/shareUrl', r.json.video.coverTimeSec === 3.5 &&
      r.json.video.sharePath === '/v/' + r.json.video.id &&
      r.json.video.shareUrl === 'https://revo.exemplo.com/v/' + r.json.video.id, r.json.video);
    const mentionVideoId = r.json.video.id;
    r = await call('GET', '/api/notifications', undefined, token);
    check('mencionado fundador recebe notificação mention', r.status === 200 &&
      r.json.notifications.some((n) => n.type === 'mention' && n.from === '@bia.teste' &&
        n.videoId === mentionVideoId), r.json.notifications.slice(0, 3));
    r = await call('GET', '/api/notifications', undefined, token3);
    check('mencionado caio recebe notificação mention', r.status === 200 &&
      r.json.notifications.some((n) => n.type === 'mention' && n.from === '@bia.teste' &&
        n.videoId === mentionVideoId), r.json.notifications.slice(0, 3));
    for (const q of ['#grau', 'grau', '@caio.teste', 'caio.teste']) {
      r = await call('GET', '/api/search?q=' + encodeURIComponent(q));
      check('busca v20 acha por "' + q + '"', r.status === 200 &&
        r.json.videos.some((v) => v.id === mentionVideoId), r.json.videos.map((v) => v.id));
    }
    r = await call('POST', '/api/videos',
      { caption: 'Vídeo novo do Caio', tags: '#grau', mediaUrl }, token3);
    check('publicar caio #grau cover padrão 0', r.status === 201 &&
      JSON.stringify(r.json.video.hashtags) === '["grau"]' &&
      r.json.video.coverTimeSec === 0 && r.json.video.mentions.length === 0, r.json.video);
    const caioVideoId = r.json.video.id;

    // hashtags em alta + vídeos da hashtag
    r = await call('GET', '/api/hashtags');
    const tagRevo = r.json.hashtags.find((h) => h.tag === 'revo');
    const tagGrau = r.json.hashtags.find((h) => h.tag === 'grau');
    check('hashtags trending reais ordenadas', r.status === 200 &&
      r.json.hashtags[0].tag === 'revo' && tagRevo.count === 4 && tagRevo.videos === 4 &&
      tagGrau.count === 2 && tagGrau.videos === 2 &&
      r.json.hashtags.every((h) => !h.tag.startsWith('#')), r.json.hashtags);
    r = await call('GET', '/api/hashtags/' + encodeURIComponent('#GRAU') + '/videos');
    check('vídeos da hashtag #GRAU normaliza', r.status === 200 && r.json.tag === 'grau' &&
      r.json.count === 2 && r.json.videos.some((v) => v.id === mentionVideoId) &&
      r.json.videos.some((v) => v.id === caioVideoId), r.json);
    r = await call('GET', '/api/hashtags/nao-existe/videos');
    check('hashtag inexistente lista vazia honesta', r.status === 200 &&
      r.json.count === 0 && r.json.videos.length === 0, r.json);

    // feed tabs: following honesto + legado + foryou ranqueado
    r = await call('GET', '/api/feed?tab=following');
    check('following sem login vazio + precisaLogin', r.status === 200 &&
      r.json.tab === 'following' && r.json.precisaLogin === true &&
      r.json.videos.length === 0, r.json);
    r = await call('GET', '/api/feed?tab=following&limit=50', undefined, token2);
    check('following só seguidos + eu', r.status === 200 && r.json.tab === 'following' &&
      r.json.precisaLogin === false &&
      r.json.videos.some((v) => v.id === videoId) &&
      r.json.videos.some((v) => v.id === mentionVideoId) &&
      !r.json.videos.some((v) => v.id === caioVideoId) &&
      !r.json.videos.some((v) => v.id === 'real-antigo'), r.json.videos.map((v) => v.id));
    r = await call('GET', '/api/feed?following=1&limit=50', undefined, token2);
    check('following=1 legado vira tab following', r.status === 200 &&
      r.json.tab === 'following' &&
      !r.json.videos.some((v) => v.id === caioVideoId), r.json.tab);
    r = await call('GET', '/api/feed?tab=banana');
    check('tab inválida -> 400', r.status === 400, r);
    // engajamento real no vídeo da bia, depois um vídeo novíssimo sem nada:
    // o foryou tem que pôr o engajado na frente do só-recente
    await call('POST', '/api/videos/' + mentionVideoId + '/like', {}, token);
    await call('POST', '/api/videos/' + mentionVideoId + '/like', {}, token3);
    await call('POST', '/api/videos/' + mentionVideoId + '/comments', { text: 'grau top!' }, token);
    await call('POST', '/api/videos/' + mentionVideoId + '/repost', {}, token3);
    await call('POST', '/api/videos/' + mentionVideoId + '/share', {}, token);
    r = await call('POST', '/api/videos',
      { caption: 'Vídeo mais novo sem engajamento', tags: '#novo', mediaUrl }, token3);
    const newestVideoId = r.json.video.id;
    r = await call('GET', '/api/feed?tab=foryou&limit=50', undefined, token2);
    const fyIds = r.json.videos.map((v) => v.id);
    check('foryou ranqueia engajamento acima de só-recente', r.status === 200 &&
      r.json.tab === 'foryou' && fyIds.includes('real-antigo') &&
      fyIds.indexOf(mentionVideoId) < fyIds.indexOf(newestVideoId), fyIds);

    // sugestões de pessoas reais
    r = await call('GET', '/api/suggestions');
    check('suggestions sem login: fundador primeiro, só reais', r.status === 200 &&
      r.json.suggestions[0].username === '@kaua_022_' &&
      r.json.suggestions[0].founder === true &&
      r.json.suggestions.some((s) => s.username === '@bia.teste') &&
      !r.json.suggestions.some((s) => /lia|demo/.test(s.username)), r.json.suggestions);
    r = await call('GET', '/api/suggestions', undefined, token);
    check('suggestions fundador: fora eu e quem sigo, online antes', r.status === 200 &&
      !r.json.suggestions.some((s) => s.username === '@kaua_022_') &&
      !r.json.suggestions.some((s) => s.username === '@bia.teste') &&
      r.json.suggestions.findIndex((s) => s.username === '@caio.teste') <
        r.json.suggestions.findIndex((s) => s.username === '@antiga') &&
      r.json.suggestions.find((s) => s.username === '@caio.teste').online === true,
      r.json.suggestions);
    r = await call('GET', '/api/suggestions', undefined, token2);
    check('suggestions bia: fora eu e fundador já seguido', r.status === 200 &&
      !r.json.suggestions.some((s) => s.username === '@bia.teste') &&
      !r.json.suggestions.some((s) => s.username === '@kaua_022_') &&
      r.json.suggestions.some((s) => s.username === '@caio.teste'), r.json.suggestions);

    // perfil v20 com estado atual
    r = await call('GET', '/api/users/bia.teste', undefined, token2);
    check('perfil bia dono: curtidos + counts', r.status === 200 &&
      r.json.likedPrivate === false &&
      r.json.likedVideos.some((v) => v.id === videoId) &&
      r.json.counts.videos === 1 && r.json.counts.likesReceived === 2 &&
      r.json.counts.reposts === 1 && r.json.counts.liked === 1, r.json.counts);
    r = await call('GET', '/api/users/bia.teste', undefined, token);
    check('perfil bia visto por outro: curtidos privados', r.status === 200 &&
      r.json.likedPrivate === true && r.json.likedVideos.length === 0 &&
      r.json.counts.liked === 1 && r.json.counts.videos === 1, r.json);
    r = await call('GET', '/api/users/kaua_022_', undefined, token);
    check('perfil fundador dono: curtidos + counts', r.status === 200 &&
      r.json.likedPrivate === false &&
      r.json.likedVideos.some((v) => v.id === mentionVideoId) &&
      r.json.counts.videos === 2 && r.json.counts.likesReceived === 1 &&
      r.json.counts.liked === 1, r.json.counts);

    // comentários v20: replyToId, curtida, legado likeBase
    r = await call('GET', '/api/videos/' + videoId + '/comments', undefined, token);
    const biaComment = r.json.comments.find((c) => c.username === '@bia.teste');
    check('comentário público v20 campos', r.status === 200 && !!biaComment &&
      biaComment.likes === 0 && biaComment.likedByMe === false &&
      biaComment.replyTo === '' && biaComment.replyToId === '' &&
      !('likedBy' in biaComment), biaComment);
    r = await call('POST', '/api/videos/' + videoId + '/comments',
      { text: 'concordo!', replyToId: biaComment.id }, token3);
    check('responder com replyToId deriva replyTo', r.status === 201 &&
      r.json.comment.replyToId === biaComment.id &&
      r.json.comment.replyTo === '@bia.teste' && r.json.comment.likes === 0, r.json.comment);
    r = await call('POST', '/api/videos/' + videoId + '/comments',
      { text: 'x', replyToId: 'c-nao-existe' }, token3);
    check('replyToId inválido -> 400', r.status === 400, r);
    r = await call('GET', '/api/notifications', undefined, token2);
    check('resposta notifica autora do comentário', r.status === 200 &&
      r.json.notifications.some((n) => n.type === 'comment-reply' &&
        n.from === '@caio.teste' && n.videoId === videoId), r.json.notifications.slice(0, 3));
    r = await call('POST', '/api/videos/' + videoId + '/comments/' + biaComment.id + '/like', {});
    check('curtir comentário sem auth -> 401', r.status === 401, r);
    r = await call('POST', '/api/videos/' + videoId + '/comments/c-nao-existe/like', {}, token);
    check('curtir comentário inexistente -> 404', r.status === 404, r);
    r = await call('POST', '/api/videos/' + videoId + '/comments/' + biaComment.id + '/like', {}, token);
    check('curtir comentário', r.status === 200 && r.json.liked === true &&
      r.json.likes === 1 && r.json.comment.likedByMe === true &&
      !('likedBy' in r.json.comment), r.json);
    r = await call('GET', '/api/videos/' + videoId + '/comments', undefined, token2);
    check('likedByMe é de quem olha', r.json.comments.find((c) => c.id === biaComment.id)
      .likedByMe === false &&
      r.json.comments.find((c) => c.id === biaComment.id).likes === 1, r.json.comments);
    r = await call('POST', '/api/videos/' + videoId + '/comments/' + biaComment.id + '/like', {}, token);
    check('descurtir comentário (toggle)', r.status === 200 && r.json.liked === false &&
      r.json.likes === 0 && r.json.comment.likedByMe === false, r.json);
    r = await call('GET', '/api/videos/real-antigo/comments');
    check('comentário legado likes número vira likeBase', r.status === 200 &&
      r.json.comments.length === 1 && r.json.comments[0].likes === 7 &&
      r.json.comments[0].likedByMe === false, r.json.comments);
    r = await call('POST', '/api/videos/real-antigo/comments/c-antigo/like', {}, token2);
    check('curtir legado soma sobre a base', r.status === 200 && r.json.liked === true &&
      r.json.likes === 8, r.json);
    r = await call('POST', '/api/videos/real-antigo/comments/c-antigo/like', {}, token2);
    check('descurtir legado volta pra base', r.status === 200 && r.json.liked === false &&
      r.json.likes === 7, r.json);

    // rascunhos v20
    r = await call('GET', '/api/drafts');
    check('drafts sem auth -> 401', r.status === 401, r);
    r = await call('POST', '/api/drafts', { caption: 'x' });
    check('criar draft sem auth -> 401', r.status === 401, r);
    r = await call('POST', '/api/drafts', {
      caption: 'Rascunho #Grau com @kaua_022_', tags: '#rascunho', mediaUrl,
      thumbUrl: thumbJson.mediaUrl, coverTimeSec: 2, duration: 12,
      mood: 'Grau', song: 'som teste' }, token2);
    check('criar rascunho campos do editor', r.status === 201 && !!r.json.draft.id &&
      r.json.draft.username === '@bia.teste' &&
      JSON.stringify(r.json.draft.hashtags) === '["grau","rascunho"]' &&
      JSON.stringify(r.json.draft.mentions.map((m) => m.username)) === '["@kaua_022_"]' &&
      r.json.draft.mediaUrl === mediaUrl && r.json.draft.thumbUrl === thumbJson.mediaUrl &&
      r.json.draft.coverTimeSec === 2 && r.json.draft.duration === 12 &&
      r.json.draft.mood === 'Grau' && r.json.draft.song === 'som teste' &&
      r.json.draft.updatedAt > 0, r.json.draft);
    const draftId = r.json.draft.id;
    const draftUpdatedAt = r.json.draft.updatedAt;
    r = await call('GET', '/api/drafts', undefined, token2);
    check('listar meus rascunhos', r.status === 200 &&
      r.json.drafts.some((d) => d.id === draftId), r.json.drafts);
    r = await call('GET', '/api/drafts', undefined, token);
    check('rascunho não vaza pra outro dono', r.status === 200 &&
      !r.json.drafts.some((d) => d.id === draftId), r.json.drafts);
    r = await call('GET', '/api/drafts/' + draftId, undefined, token);
    check('GET rascunho de outro -> 404', r.status === 404, r);
    r = await call('PUT', '/api/drafts/' + draftId, { caption: 'invadindo' }, token);
    check('PUT rascunho de outro -> 404', r.status === 404, r);
    r = await call('DELETE', '/api/drafts/' + draftId, undefined, token);
    check('DELETE rascunho de outro -> 404', r.status === 404, r);
    r = await call('PUT', '/api/drafts/' + draftId,
      { mediaUrl: 'http://inseguro.exemplo/v.mp4' }, token2);
    check('draft mediaUrl http -> 400 igual publicar', r.status === 400, r);
    r = await call('PUT', '/api/drafts/' + draftId,
      { mediaUrl: '/media/nao-existe-123.mp4' }, token2);
    check('draft mediaUrl sumido -> 409 igual publicar', r.status === 409, r);
    r = await call('PUT', '/api/drafts/' + draftId, {
      caption: 'Rascunho editado #Moto @caio.teste', tags: '#editado', mood: 'Moto' }, token2);
    check('editar rascunho recalcula hashtag/menção', r.status === 200 &&
      JSON.stringify(r.json.draft.hashtags) === '["moto","editado"]' &&
      JSON.stringify(r.json.draft.mentions.map((m) => m.username)) === '["@caio.teste"]' &&
      r.json.draft.mood === 'Moto' && r.json.draft.mediaUrl === mediaUrl &&
      r.json.draft.updatedAt >= draftUpdatedAt, r.json.draft);
    r = await call('GET', '/api/drafts/' + draftId, undefined, token2);
    check('GET meu rascunho', r.status === 200 && r.json.draft.id === draftId, r.json.draft);
    r = await call('DELETE', '/api/drafts/' + draftId, undefined, token2);
    check('apagar meu rascunho', r.status === 200 && r.json.ok === true, r);
    r = await call('GET', '/api/drafts/' + draftId, undefined, token2);
    check('rascunho apagado -> 404', r.status === 404, r);
    r = await call('POST', '/api/auth/login', { username: 'antiga', password: 'senha-antiga' });
    check('login antiga (dona dos 50 rascunhos)', r.status === 200 && !!r.json.token, r);
    const tokenAntiga = r.json.token;
    r = await call('GET', '/api/drafts', undefined, tokenAntiga);
    check('antiga tem 50 rascunhos', r.status === 200 && r.json.drafts.length === 50,
      r.json.drafts && r.json.drafts.length);
    r = await call('POST', '/api/drafts', { caption: 'um a mais' }, tokenAntiga);
    check('limite 50 rascunhos -> 409', r.status === 409 && /50/.test(r.json.error), r);

    // compartilhar + página OG /v/:id
    r = await call('POST', '/api/videos/' + videoId + '/share', {});
    check('share retorna sharePath/shareUrl', r.status === 200 && r.json.shares >= 1 &&
      r.json.sharePath === '/v/' + videoId &&
      r.json.shareUrl === 'https://revo.exemplo.com/v/' + videoId, r.json);
    let og = await fetch(base + '/v/' + video2Id);
    const ogHtml = await og.text();
    check('página /v/:id OG com capa e link REVO', og.status === 200 &&
      (og.headers.get('content-type') || '').includes('text/html') &&
      ogHtml.includes('property="og:title"') && ogHtml.includes('Vídeo com capa real') &&
      ogHtml.includes('property="og:image"') &&
      ogHtml.includes('https://revo.exemplo.com' + thumbJson.mediaUrl) &&
      ogHtml.includes('href="https://revo.exemplo.com"') &&
      ogHtml.includes('Abrir no REVO') &&
      !ogHtml.includes('kfelipee581@gmail.com'), ogHtml.slice(0, 300));
    og = await fetch(base + '/v/nao-existe');
    const og404 = await og.text();
    check('página /v/:id inexistente -> 404 HTML', og.status === 404 &&
      (og.headers.get('content-type') || '').includes('text/html') &&
      og404.includes('Vídeo não encontrado') && og404.includes('Abrir no REVO'), og404.slice(0, 200));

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
  console.log(fails === 0 ? '\nTODOS OS TESTES PASSARAM ✅ (' + total + ' verificações)'
    : '\n' + fails + ' FALHA(S) ❌ de ' + total + ' verificações');
  server.close(() => process.exit(fails ? 1 : 0));
});
