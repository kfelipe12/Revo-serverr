# REVO server 👑 v20.0.0

Backend do app **REVO**: conta obrigatória (usuário, **e-mail**, **Google**, **Facebook**),
**conta fundadora oficial @kaua_022_** reservada/verificada, **upload de vídeo
real** (arquivo guardado no servidor, servido com Range), **presença online**
(heartbeat) e **pessoas reais** (`/api/people` — só contas registradas, sem
demo), publicar, curtir, comentar/responder, **republicar + quem republicou**,
seguir, **DM premium** (digitando…, reações ❤️😂🔥👏😮, lido com `readAt`,
responder com `replyTo`, **mensagem de voz** com upload de áudio e vídeo),
**notificações reais**, seguidores e **LIVE premium** (espectadores únicos
com pico, ranking de presentes, reações, mensagem fixada, modo lento e
título — controles só do dono). **Zero dependências** — só Node ≥ 18.
Tudo retrocompatível com a v19/v16: rotas e campos antigos continuam valendo.

✂️ **Editor/social (v20):**
- Publicar extrai **hashtags** de legenda/tags/campo `hashtags` (sem `#`,
  minúsculas, únicas) e **menções** `@user` só de contas reais (autor e
  inválidas fora), com `coverTimeSec` (segundo da capa) e notificação
  `mention` pra quem foi marcado. `publicVideo` traz `hashtags[]`,
  `mentions[]`/`taggedUsers[]` (`{username,name,founder,verified}`),
  `coverTimeSec`, `sharePath` (`/v/:id`) e `shareUrl` (absoluto se
  `REVO_PUBLIC_URL` estiver setada, senão o próprio `sharePath`).
  Busca acha hashtag com/sem `#` e menção com/sem `@`.
- Feed com abas: `?tab=foryou` (recência + engajamento real + autor
  online/fundador, só ordena vídeo real) e `?tab=following` (só seguidos
  + eu; sem login, lista vazia honesta com `precisaLogin:true`).
  `following=1` legado continua valendo. Resposta traz `tab`.
- `GET /api/hashtags` (em alta de vídeos reais: `{tag,count,videos}`) e
  `GET /api/hashtags/:tag/videos`.
- `GET /api/suggestions`: pessoas reais pra seguir (fundador primeiro,
  online antes, fora quem já sigo).
- Perfil traz `likedVideos` só pro dono (pros outros `[]` +
  `likedPrivate:true`) e `counts {videos,likesReceived,reposts,liked}`.
- Comentário com **curtida** (`POST .../comments/:commentId/like`,
  toggle), `replyToId` validado no vídeo e `publicComment` com
  `likes`/`likedByMe`/`replyTo`/`replyToId`. Comentário antigo com
  `likes` número migra pra `likeBase` (a base não se perde).
- **Rascunhos** do editor (`/api/drafts`, só o dono, máx. 50): legenda,
  tags, hashtags, menções, mídia, capa, `coverTimeSec`, duração, mood e
  música; `mediaUrl` validado igual ao publicar.
- Compartilhar devolve `sharePath`/`shareUrl` e `GET /v/:id` é a página
  pública do link (Open Graph com título/capa + “Abrir no REVO”, sem
  dado privado; vídeo inexistente → 404 HTML).

**v16 sem demo:** nenhum vídeo/pessoa de exemplo é semeado; a migração expurga
vídeos `demo` e o antigo `founder-welcome` de bancos existentes. Feed, busca e
perfil só mostram vídeos reais enviados (`mediaUrl` não vazio, autor com conta
real). Feed vazio é vazio de verdade — o app mostra estado vazio honesto.

🎬 **Vídeo real confiável (v18):**
- `POST /api/uploads/thumbnail` (auth, JPG/PNG/WebP até 2 MB): capa REAL do
  vídeo (frame capturado no app/PWA), servida em `/media/...` e devolvida no
  feed/perfil como `thumbUrl` — grade e feed mostram a capa, não gradiente.
- Upload responde `sha256` + `verified` (arquivo conferido no disco).
- Publicar é **idempotente** com `clientUploadId`: retry do app não duplica.
- Publicar com arquivo que sumiu do servidor → **409 honesto** (app avisa e
  reenvia), em vez de vídeo fantasma no feed.
- `GET /api/videos/:id` e a resposta de publicar trazem `verification`
  (`saved`, `mediaExists`, `mediaSize`, `thumbExists`) pro app confirmar
  pós-publicação. `GET /api/my/videos` lista os vídeos do dono.
- Feed traz `mediaExists`: se o host apagou o arquivo, o app mostra aviso
  honesto em vez de fingir que toca.

💾 **Backup/persistência (v18, dentro do grátis):** cada `save()` grava o
JSON de forma atômica + cópia `FLUXO_DB.bak` ao lado; se o principal sumir/
corromper, o servidor restaura do `.bak` sozinho (`restoredFromBackup` no
health). Fundador reivindicado pode `GET /api/admin/backup` (exporta contas/
vídeos/mensagens, sem tokens de sessão) e `POST /api/admin/restore` pra
restaurar. **Limite honesto:** no Render free o disco é efêmero — banco,
`.bak` e uploads somem juntos num restart. Persistência de verdade pede
disco persistente (pago) ou banco/storage externo; o código já está pronto
pra apontar `FLUXO_DB`/`REVO_UPLOAD_DIR` pra um disco persistente sem mudar
rota nenhuma.

## Rodar local

```bash
cd fluxo-server
node server.js          # http://localhost:8787
node test.js            # teste v20 (167 verificações)
curl localhost:8787/api/health
```

No app: **Configurações → Servidor online**, cola a URL
(ex.: `http://192.168.0.10:8787` com o celular na mesma rede Wi-Fi do PC),
liga o modo online e toca em **Entrar / criar conta**.
Sem servidor configurado o app continua funcionando 100% offline.

## Publicar na internet (deploy) — passo exato no Render

1. Sobe esta pasta num repositório do GitHub (arquivos: `server.js`,
   `package.json`, `render.yaml`, `Dockerfile`, `test.js`, `README.md`).
2. Em [render.com](https://render.com): **New → Blueprint** e aponta pro
   repositório — o `render.yaml` daqui já configura tudo
   (start `node server.js`, health check `/api/health`, plano free).
   Alternativa manual: **New → Web Service** → Build: *(vazio)* →
   Start: `node server.js` → Health Check Path: `/api/health`.
3. Deploy. A URL pública fica `https://fluxo-server.onrender.com`
   (confere o nome exato no painel).
4. Testa: abre `https://SUA-URL/api/health` no navegador — tem que voltar
   `{"ok":true,"app":"REVO","version":"20.0.0","features":{"chatV2":true,"liveV2":true,"realVideoUpload":true,"presence":true,"realPeopleOnly":true,"videoThumbnail":true,"publishVerify":true,"idempotentPublish":true,"backupExport":true,"videoEditor":true,"hashtags":true,"mentions":true,"drafts":true,"feedTabs":true,"commentLikes":true,"shareLinks":true,"suggestions":true},...}`.
5. No app FLUXO: **Configurações → Servidor online → URL do servidor**,
   cola a URL, liga **Modo online** e entra/cria conta.
   (Opcional: **Só no Wi-Fi** pra não gastar dados móveis.)

Outros hosts: Railway (New Project → Deploy from repo → Start
`node server.js`), Fly.io (`fly launch`, usa o `Dockerfile`), VPS
(`docker build -t fluxo . && docker run -p 8787:8787 -v fluxo-data:/data fluxo`).

⚠️ **Persistência:** o banco é um arquivo JSON (`FLUXO_DB`). No plano free
do Render ele fica em `/tmp` e **some a cada restart/deploy**. Pra valer:
disco persistente do Render apontando `FLUXO_DB=/data/data.json`, ou trocar
`load/save` por Postgres/SQLite mantendo as rotas.

🎤 **Áudio de verdade (v17):** `POST /api/uploads/audio` (auth, corpo cru,
`Content-Type: audio/mp4|x-m4a|mpeg|ogg|wav|webm` → m4a/mp3/ogg/wav/webm,
máx. **10 MB**) devolve o mesmo `201 {id, mediaUrl, size, contentType}` e o
arquivo é servido em `GET /media/<arquivo>` com Range, igual ao vídeo.
Depois manda a mensagem de voz com
`POST /api/messages/:username {kind:"voice", mediaUrl, duration}`.

🎬 **Vídeo de verdade (v16):** `POST /api/uploads/video` (auth, corpo cru,
`Content-Type: video/mp4|webm|quicktime|x-m4v`, máx. **50 MB**) guarda o
arquivo em `data/uploads` ao lado do banco (ou em `REVO_UPLOAD_DIR`) e devolve
`201 {id, mediaUrl:"/media/<arquivo>", size, contentType}`. Depois
`POST /api/videos` publica com esse `mediaUrl` (obrigatório — sem arquivo, sem
post). `GET /media/<arquivo>` serve o vídeo com **Range (206)**, pro player
tocar e avançar sem baixar tudo. ⚠️ No Render free o disco some a cada
restart/deploy junto com o JSON — pra valer, disco persistente apontando
`FLUXO_DB` e `REVO_UPLOAD_DIR` pra ele.

## Login Google / Facebook (OAuth real, precisa configurar)

Sem configurar, `POST /api/auth/oauth` responde **501 honesto**
("não configurado") — o app mostra isso e o login por e-mail/usuário
continua funcionando. Pra ligar de verdade:

- **Google:** Google Cloud Console → APIs & Services → Credentials →
  OAuth client ID (tipo **Web**). Copia o Client ID pra variável
  `GOOGLE_CLIENT_ID` no host. No app, cola o mesmo Client ID em
  **Configurações → Google Client ID** (o app abre o login do Google,
  pega o `idToken` e manda pro servidor, que confere no Google).
- **Facebook:** developers.facebook.com → criar app → Facebook Login.
  `FACEBOOK_APP_ID` + `FACEBOOK_APP_SECRET` no host (secret **só** no
  servidor, nunca no app). No app, cola o App ID em
  **Configurações → Facebook App ID**.

O servidor verifica o token direto no provedor (Google `tokeninfo` +
conferência do `aud`; Facebook `debug_token` + `/me`) e cria/vincula a
conta FLUXO pelo e-mail/provedor. Senha nunca passa pelo app social.

## API

Auth: header `Authorization: Bearer <token>` (vale 30 dias).

| Rota | Método | O quê |
|---|---|---|
| `/api/health` | GET | status, versão, uptime, provedores de login ativos |
| `/api/auth/register` | POST | `{username?, email?, password, name}` → `{token, user}` |
| `/api/auth/login` | POST | `{username ou email, password}` → `{token, user}` |
| `/api/auth/oauth` | POST | `{provider: "google", idToken}` ou `{provider:"facebook", accessToken}` |
| `/api/me` | GET/PATCH | meu perfil / editar nome e bio |
| `/api/presence` | POST 🔒 | heartbeat de presença (online = visto há <45s) |
| `/api/people` | GET | só contas reais: `{people:[{username,name,online,lastSeen,followers,following,founder,verified,followingByMe}]}` (fundador não reivindicado fica fora) |
| `/api/suggestions?limit=` | GET | pessoas reais pra seguir (fundador primeiro, online antes, fora quem já sigo): `{suggestions:[publicPerson]}` |
| `/api/hashtags?limit=` | GET | hashtags em alta de vídeos reais: `{hashtags:[{tag,count,videos}]}` |
| `/api/hashtags/:tag/videos` | GET | vídeos reais da hashtag (aceita com/sem `#`): `{tag,count,videos}` |
| `/api/uploads/video` | POST 🔒 | upload cru do arquivo (mp4/webm/mov/m4v, ≤50 MB) → `{id,mediaUrl,size,contentType}` |
| `/api/uploads/audio` | POST 🔒 | upload cru de áudio (m4a/mp3/ogg/wav/webm, ≤10 MB) → `{id,mediaUrl,size,contentType}` |
| `/media/<arquivo>` | GET | arquivo de vídeo/áudio, com Range/206 |
| `/api/feed?tab=foryou\|following&limit=&mood=` | GET | feed só de vídeos reais; `foryou` ranqueia recência+engajamento+online/fundador, `following` só seguidos+eu (sem login: `[]` + `precisaLogin:true`); `following=1` legado vale; resposta traz `tab` |
| `/api/videos` | POST 🔒 | publicar (metadados + `mediaUrl` obrigatório do upload; aceita `hashtags`, `mentions`/`taggedUsers`, `coverTimeSec` — hashtag/menção também saem da legenda/tags) |
| `/api/drafts` | GET/POST 🔒 | meus rascunhos / criar (máx. 50; campos do editor, `mediaUrl` validado igual publicar) |
| `/api/drafts/:id` | GET/PUT/DELETE 🔒 | rascunho só do dono (de outro → 404) |
| `/api/videos/:id` | GET/DELETE 🔒 | ver / apagar (dono) |
| `/api/videos/:id/like` | POST 🔒 | curtir/descurtir |
| `/api/videos/:id/repost` | POST 🔒 | republicar/desfazer → `{reposted, reposts, repostedBy}` |
| `/api/videos/:id/reposts` | GET | quem republicou: `{reposts, repostedBy:[{username,name}]}` |
| `/api/videos/:id/share` | POST | contar compartilhamento → `{shares, sharePath, shareUrl}` |
| `/v/:id` | GET | página pública do link compartilhado (OG título/capa + abrir no REVO; inexistente → 404 HTML) |
| `/api/videos/:id/comments` | GET/POST 🔒 | comentários (`publicComment` com `likes`/`likedByMe`/`replyTo`/`replyToId`; POST aceita `replyToId` do próprio vídeo) |
| `/api/videos/:id/comments/:commentId/like` | POST 🔒 | curtir/descurtir comentário → `{liked, likes, comment}` |
| `/api/users/:username` | GET | perfil + vídeos + `repostedVideos` + `likedVideos` (só dono; senão `[]` + `likedPrivate:true`) + `counts` |
| `/api/users/:username/follow` | POST 🔒 | seguir/deixar de seguir |
| `/api/search?q=` | GET | buscar vídeos e usuários (hashtag com/sem `#`, menção com/sem `@`) |
| `/api/conversations` | GET 🔒 | minhas conversas (com `typing` por conversa) |
| `/api/typing` | POST 🔒 | `{to, typing}` — digitando… (expira em 4s) |
| `/api/messages/:username` | GET/POST 🔒 | conversa (`typing` do outro + mensagens com `kind/mediaUrl/duration/replyTo/reactions/readAt`) / enviar `{text?, kind?: text\|video\|voice, mediaUrl? (/media/ ou https), replyTo?, duration?, videoId?}` |
| `/api/messages/:username/read` | POST 🔒 | marcar conversa como lida (grava `readAt`) |
| `/api/messages/:id/react` | POST 🔒 | `{emoji}` ❤️😂🔥👏😮 — reagir/desfazer (toggle, só participantes) |
| `/api/messages/:id/read` | POST 🔒 | marcar 1 mensagem como lida (`readAt`) |
| `/api/live` | GET | lives reais agora (com `viewers/peakViewers/giftsTotal/...`) |
| `/api/live/start` | POST 🔒 | iniciar live |
| `/api/live/:id` | GET | live + chat + estado premium |
| `/api/live/:id/heartbeat` | POST 🔒 | entrar/ficar (espectador único <20s) → `viewers, peakViewers, giftsTotal, giftLeaderboard (top 5), pinnedMessage, slowModeSec, hearts, reactions, chat` |
| `/api/live/:id/leave` | POST 🔒 | sair da live |
| `/api/live/:id/chat` | POST 🔒 | chat (modo lento vale pra não-dono: 429 + `retryAfter`) |
| `/api/live/:id/gift` | POST 🔒 | presente (soma `giftsTotal` + ranking + mensagem de sistema no chat) |
| `/api/live/:id/react` | POST 🔒 | `{emoji}` — reação soma `hearts`/`reactions` |
| `/api/live/:id/control` | POST 🔒 | só dono: `{action: pin\|unpin\|slowmode\|title, messageId?, seconds?: 0\|3\|5\|10, title?}` |
| `/api/live/:id/end` | POST 🔒 | encerrar (só dono) |

🔒 = precisa do token. Senhas guardadas com scrypt + salt; token guardado
só como hash. Rate limit de 240 req/min por IP.

Sem catálogo demo: o feed nasce vazio e enche só com upload real de contas
reais. Presença: qualquer pedido autenticado e o `POST /api/presence`
atualizam `lastSeen`; online = visto há menos de 45 segundos.

## Variáveis de ambiente

`PORT`, `FLUXO_DB`, `FLUXO_CORS`, `REVO_UPLOAD_DIR` (padrão: `data/uploads`
ao lado do banco), `REVO_PUBLIC_URL` (opcional: URL pública do REVO pra
`shareUrl` absoluto e link da página `/v/:id`; sem ela, `shareUrl` é o
`sharePath`), `REVO_FOUNDER_CLAIM_CODE` (**secreto, só no host** — é
ele que reivindica a conta fundadora; e-mail sozinho nunca reivindica),
`REVO_FOUNDER_EMAIL` (opcional: sobrescreve o e-mail padrão do fundador,
usado só pra reconhecer o dono em login Google/Facebook verificado e pra
reservar esse e-mail no cadastro), `GOOGLE_CLIENT_ID`, `FACEBOOK_APP_ID`,
`FACEBOOK_APP_SECRET`.


## Atualizar o servidor que já está no Render (v20)

1. No GitHub `kfelipe12/Revo-serverr`: **Add file → Upload files** e sobe
   `server.js`, `test.js` e `README.md` novos (sobrescreve) → **Commit changes**.
   O Render faz deploy sozinho.
2. No Render → teu serviço → **Environment**: adiciona
   `REVO_FOUNDER_CLAIM_CODE` com um código secreto que só tu sabe
   (ex.: uma frase forte). Salva (ele reinicia).
3. Abre o REVO → onboarding → **👑 Sou o Kaua** → digita o código,
   teu e-mail e cria a senha. Pronto: @kaua_022_ é teu, verificado.
4. Quem baixar o app cria a própria conta; `@kaua_022_` é reservado
   (ninguém registra) e toda conta nova já te segue — teu número de
   seguidores é real e cresce com as contas de verdade.

Banco antigo migra sozinho: vídeos demo e o `founder-welcome` são expurgados,
vídeos reais e contas ficam; se tu já tinha conta, ela vira fundadora
verificada com a mesma senha; contas existentes passam a te seguir.
Na v20, vídeos antigos ganham hashtags/menções extraídas da legenda/tags,
comentários antigos guardam a contagem em `likeBase` e `drafts` nasce vazio.
