'use strict';
/* Teste de fumaça: sobe o servidor numa porta livre com banco temporário
 * e exercita auth, feed, publicar, curtir, comentar, seguir, mensagem e live. */
const fs = require('fs');
const os = require('os');
const path = require('path');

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

    r = await call('POST', '/api/auth/register', { username: 'kaua_022_', password: 'senha123', name: 'Kaua' });
    check('register', r.status === 201 && !!r.json.token, r); token = r.json.token;
    r = await call('POST', '/api/auth/register', { username: 'kaua_022_', password: 'senha123' });
    check('register duplicado -> 409', r.status === 409, r);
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
    check('feed (demo)', r.status === 200 && r.json.videos.length >= 5 && r.json.videos[0].demo === true, r.json.videos && r.json.videos.length);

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

    r = await call('POST', '/api/users/kaua_022_/follow', {}, token2);
    check('seguir', r.status === 200 && r.json.following === true, r);
    r = await call('GET', '/api/users/kaua_022_', undefined, token2);
    check('perfil + vídeos', r.status === 200 && r.json.user.followers === 1 && r.json.videos.length === 1, r);
    r = await call('GET', '/api/feed?following=1', undefined, token2);
    check('feed seguindo', r.status === 200 && r.json.videos.some((v) => v.id === videoId), r.json.videos.map((v) => v.id));
    r = await call('GET', '/api/search?q=primeiro');
    check('busca', r.status === 200 && r.json.videos.length === 1, r);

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

    r = await call('GET', '/api/nao-existe');
    check('404', r.status === 404, r);
  } catch (e) {
    console.error('ERRO', e); fails++;
  }
  console.log(fails === 0 ? '\nTODOS OS TESTES PASSARAM ✅' : '\n' + fails + ' FALHA(S) ❌');
  server.close(() => process.exit(fails ? 1 : 0));
});
