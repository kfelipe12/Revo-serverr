'use strict';
/* Teste de fumaça: sobe o servidor numa porta livre com banco temporário
 * e exercita auth, feed, publicar, curtir, comentar, seguir, mensagem e live. */
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.REVO_FOUNDER_CLAIM_CODE = 'codigo-secreto-teste';
process.env.FLUXO_DB = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fluxo-')), 'data.json');
const server = require('./server');

let base, token, token2, videoId, liveId, fails = 0;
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
    check('health', r.status === 200 && r.json.ok, r);

    // v12: @kaua_022_ é reservado — ninguém registra, só o dono reivindica
    r = await call('POST', '/api/auth/register', { username: 'kaua_022_', password: 'senha123', name: 'Impostor' });
    check('register fundador reservado -> 403', r.status === 403 && /reservado/.test(r.json.error), r);
    r = await call('POST', '/api/auth/register', { username: '@Kaua_022_', password: 'senha123' });
    check('register reservado maiúsculo -> 403', r.status === 403, r);
    r = await call('POST', '/api/auth/claim-founder', { claimCode: 'errado', password: 'senha123' });
    check('claim código errado -> 403', r.status === 403, r);
    r = await call('POST', '/api/auth/claim-founder', { claimCode: 'codigo-secreto-teste', password: 'senha123', name: 'Kaua' });
    check('claim fundador', r.status === 200 && !!r.json.token && r.json.user.founder === true &&
      r.json.user.verified === true && r.json.user.claimed === true, r); token = r.json.token;
    r = await call('POST', '/api/auth/claim-founder', { claimCode: 'codigo-secreto-teste', password: 'outrasenha' });
    check('claim de novo -> 409', r.status === 409, r);
    r = await call('POST', '/api/auth/login', { username: 'kaua_022_', password: 'errada' });
    check('login senha errada -> 401', r.status === 401, r);
    r = await call('POST', '/api/auth/login', { username: 'kaua_022_', password: 'senha123' });
    check('login', r.status === 200 && !!r.json.token, r); token = r.json.token;
    r = await call('POST', '/api/auth/register', { username: 'bia.teste', password: 'senha456', name: 'Bia' });
    check('register 2', r.status === 201, r); token2 = r.json.token;

    r = await call('GET', '/api/me', undefined, token);
    check('me', r.status === 200 && r.json.user.username === 'kaua_022_', r);
    r = await call('PATCH', '/api/me', { bio: 'criador 🇧🇷' }, token);
    check('patch me', r.status === 200 && r.json.user.bio.includes('criador'), r);

    r = await call('GET', '/api/feed');
    check('feed abre com fundador', r.status === 200 && r.json.videos.length >= 6 &&
      r.json.videos[0].id === 'founder-welcome' && r.json.videos[0].authorFounder === true &&
      r.json.founder.username === 'kaua_022_', r.json.videos && r.json.videos[0]);

    r = await call('POST', '/api/videos', { caption: 'Meu primeiro vídeo online 🎉', tags: '#fluxo', emoji: '🎬', mood: 'Rir 😂' }, token);
    check('publicar vídeo', r.status === 201 && !!r.json.video.id, r); videoId = r.json.video.id;
    r = await call('POST', '/api/videos', { caption: 'sem conta' });
    check('publicar sem auth -> 401', r.status === 401, r);

    r = await call('POST', '/api/videos/' + videoId + '/like', {}, token2);
    check('curtir', r.status === 200 && r.json.liked === true && r.json.likes === 1, r);
    r = await call('POST', '/api/videos/' + videoId + '/like', {}, token2);
    check('descurtir', r.status === 200 && r.json.liked === false && r.json.likes === 0, r);

    r = await call('POST', '/api/videos/' + videoId + '/comments', { text: 'top demais 🔥' }, token2);
    check('comentar', r.status === 201 && r.json.comments === 1, r);
    r = await call('GET', '/api/videos/' + videoId + '/comments');
    check('listar comentários', r.status === 200 && r.json.comments[0].text.includes('top'), r);

    // conta nova já segue o fundador (mais seguido de verdade, sem fingir número)
    r = await call('GET', '/api/users/kaua_022_', undefined, token2);
    check('auto-segue fundador + selo', r.status === 200 && r.json.followingByMe === true &&
      r.json.user.founder === true && /Fundador/.test(r.json.user.badge) &&
      r.json.user.followers >= 1 && r.json.videos.length >= 1, r);
    r = await call('POST', '/api/users/kaua_022_/follow', {}, token2);
    check('deixar de seguir fundador', r.status === 200 && r.json.following === false, r);
    r = await call('POST', '/api/users/kaua_022_/follow', {}, token2);
    check('seguir fundador de novo', r.status === 200 && r.json.following === true, r);
    r = await call('GET', '/api/users/kaua_022_', undefined, token2);
    check('perfil fundador + vídeos', r.status === 200 && r.json.user.followers >= 1 &&
      r.json.videos.some((v) => v.id === videoId) &&
      r.json.videos.every((v) => v.authorFounder === true), r);
    r = await call('GET', '/api/feed?following=1', undefined, token2);
    check('feed seguindo', r.status === 200 && r.json.videos.some((v) => v.id === videoId), r.json.videos.map((v) => v.id));
    r = await call('GET', '/api/search?q=primeiro');
    check('busca', r.status === 200 && r.json.videos.length === 1, r);
    r = await call('GET', '/api/search?q=kaua');
    check('busca fundador primeiro c/ selo', r.status === 200 && r.json.users[0].username === 'kaua_022_' &&
      r.json.users[0].verified === true, r.json.users);
    r = await call('GET', '/api/search?q=');
    check('busca vazia fundador no topo', r.status === 200 && r.json.users[0].founder === true, r.json.users);

    r = await call('POST', '/api/messages/bia.teste', { text: 'oi bia!' }, token);
    check('enviar mensagem', r.status === 201, r);
    r = await call('GET', '/api/messages/kaua_022_', undefined, token2);
    check('receber mensagem', r.status === 200 && r.json.messages.length === 1, r);
    r = await call('GET', '/api/conversations', undefined, token2);
    check('conversas', r.status === 200 && r.json.conversations.length === 1, r);

    r = await call('GET', '/api/live');
    check('live lista vazia (sem fingir)', r.status === 200 && r.json.lives.length === 0, r);
    r = await call('POST', '/api/live/start', { title: 'Live do Kaua' }, token);
    check('iniciar live', r.status === 201 && !!r.json.live.id, r); liveId = r.json.live.id;
    r = await call('POST', '/api/live/' + liveId + '/chat', { text: 'salve!' }, token2);
    check('chat da live', r.status === 201, r);
    r = await call('POST', '/api/live/' + liveId + '/gift', { value: 5 }, token2);
    check('presente na live', r.status === 200 && r.json.hearts === 5, r);
    r = await call('GET', '/api/live');
    check('live listada', r.status === 200 && r.json.lives.length === 1, r);
    r = await call('POST', '/api/live/' + liveId + '/end', {}, token);
    check('encerrar live', r.status === 200, r);
    r = await call('GET', '/api/live');
    check('live encerrada some', r.status === 200 && r.json.lives.length === 0, r);

    // v7: republicar + lista de quem republicou + perfil
    r = await call('POST', '/api/videos/' + videoId + '/repost', {}, token2);
    check('republicar', r.status === 200 && r.json.reposted === true && r.json.reposts === 1 &&
      r.json.repostedBy[0].username === '@bia.teste', r);
    r = await call('GET', '/api/videos/' + videoId + '/reposts');
    check('quem republicou', r.status === 200 && r.json.repostedBy.length === 1, r);
    r = await call('GET', '/api/users/bia.teste', undefined, token2);
    check('perfil aba republicados', r.status === 200 && r.json.repostedVideos.length === 1, r);
    r = await call('POST', '/api/videos/' + videoId + '/repost', {}, token2);
    check('desfazer republicar', r.status === 200 && r.json.reposted === false && r.json.reposts === 0, r);
    r = await call('POST', '/api/videos/' + videoId + '/repost', {});
    check('republicar sem auth -> 401', r.status === 401, r);
    // v7: login por e-mail
    r = await call('POST', '/api/auth/register', { email: 'kaua@exemplo.com', password: 'senha789', name: 'Kaua Email' });
    check('register por e-mail', r.status === 201 && r.json.user.email === 'kaua@exemplo.com', r);
    r = await call('POST', '/api/auth/register', { email: 'kaua@exemplo.com', password: 'outrasenha' });
    check('e-mail duplicado -> 409', r.status === 409, r);
    r = await call('POST', '/api/auth/login', { email: 'kaua@exemplo.com', password: 'senha789' });
    check('login por e-mail', r.status === 200 && !!r.json.token, r);
    r = await call('POST', '/api/auth/login', { username: 'kaua@exemplo.com', password: 'errada' });
    check('login e-mail senha errada -> 401', r.status === 401, r);
    // v7: OAuth sem app ID configurado = erro honesto, nunca login fingido
    r = await call('POST', '/api/auth/oauth', { provider: 'google', idToken: 'token-falso' });
    check('oauth google sem config -> 501 honesto', r.status === 501 && /GOOGLE_CLIENT_ID/.test(r.json.error), r);
    r = await call('POST', '/api/auth/oauth', { provider: 'facebook', accessToken: 'token-falso' });
    check('oauth facebook sem config -> 501 honesto', r.status === 501 && /FACEBOOK_APP_ID/.test(r.json.error), r);
    r = await call('GET', '/api/health');
    check('health v7 auth providers', r.status === 200 && r.json.auth.email === true &&
      r.json.auth.google === false && r.json.auth.facebook === false, r);
    check('health fundador reivindicado', r.status === 200 && r.json.app === 'REVO' &&
      r.json.founder.username === '@kaua_022_' && r.json.founder.claimed === true, r.json.founder);

    // v12: catálogo original cheio, várias categorias (demo, sem famoso de verdade)
    r = await call('GET', '/api/feed?limit=50');
    check('catálogo cheio 25+ vídeos', r.status === 200 && r.json.videos.length >= 25, r.json.videos.length);
    check('catálogo categorias', new Set(r.json.videos.map((v) => v.mood)).size >= 5,
      [...new Set(r.json.videos.map((v) => v.mood))]);
    // v12: notificações reais (seguir/curtir/comentar/republicar/mensagem/vídeo novo)
    r = await call('GET', '/api/notifications', undefined, token);
    check('notificações do fundador', r.status === 200 && r.json.notifications.length >= 3 &&
      r.json.notifications.some((n) => n.type === 'follow') &&
      r.json.unread.notifications >= 3, r.json.notifications.map((n) => n.type));
    r = await call('POST', '/api/notifications/read-all', {}, token);
    check('marcar notificações lidas', r.status === 200 && r.json.unread.notifications === 0, r);
    r = await call('GET', '/api/users/kaua_022_/followers');
    check('quem segue o fundador', r.status === 200 && r.json.users.some((u) => u.username === 'bia.teste'), r.json.users);
    r = await call('GET', '/api/users/bia.teste/following');
    check('quem a bia segue (fundador 1º)', r.status === 200 && r.json.users[0].username === 'kaua_022_', r.json.users);
    // DM: enviar vídeo no chat + não lidas + marcar lida
    r = await call('POST', '/api/messages/bia.teste', { videoId, text: 'olha esse vídeo 🎬' }, token);
    check('enviar vídeo no chat', r.status === 201 && r.json.message.videoId === videoId &&
      r.json.message.video.id === videoId, r);
    r = await call('POST', '/api/messages/bia.teste', { videoId: 'nao-existe' }, token);
    check('vídeo inexistente no chat -> 404', r.status === 404, r);
    r = await call('GET', '/api/conversations', undefined, token2);
    check('conversa com não lidas', r.status === 200 && r.json.unread.messages >= 1 &&
      r.json.conversations[0].unread >= 1 && r.json.conversations[0].founder === true, r.json);
    r = await call('GET', '/api/messages/kaua_022_', undefined, token2);
    check('chat traz vídeo compartilhado', r.status === 200 &&
      r.json.messages.some((m) => m.videoId === videoId && m.video), r.json.messages.length);
    r = await call('POST', '/api/messages/kaua_022_/read', {}, token2);
    check('marcar chat lido', r.status === 200 && r.json.unread.messages === 0, r);
    r = await call('GET', '/api/inbox', undefined, token2);
    check('inbox resumo', r.status === 200 && r.json.unread && Array.isArray(r.json.notifications), r.json.unread);
    r = await call('GET', '/api/me', undefined, token2);
    check('me com unread', r.status === 200 && r.json.unread && typeof r.json.unread.messages === 'number', r.json.unread);
    // vídeo novo de quem segue aparece no feed seguindo + notifica
    r = await call('POST', '/api/videos', { caption: 'Vídeo novo do fundador 👑', tags: '#revo' }, token);
    const founderVideo2 = r.json.video.id;
    r = await call('GET', '/api/feed?following=1', undefined, token2);
    check('vídeo do fundador no feed seguindo', r.json.videos.some((v) => v.id === founderVideo2), r.json.videos.map((v) => v.id));
    r = await call('GET', '/api/notifications', undefined, token2);
    check('notificação vídeo novo', r.json.notifications.some((n) => n.type === 'video' && n.founder === true),
      r.json.notifications.map((n) => n.type));

    r = await call('GET', '/api/nao-existe');
    check('404', r.status === 404, r);
  } catch (e) {
    console.error('ERRO', e); fails++;
  }
  console.log(fails === 0 ? '\nTODOS OS TESTES PASSARAM ✅' : '\n' + fails + ' FALHA(S) ❌');
  server.close(() => process.exit(fails ? 1 : 0));
});
