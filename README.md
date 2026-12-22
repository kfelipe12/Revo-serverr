# REVO server 👑 v16.0.0

Backend do app **REVO**: conta obrigatória (usuário, **e-mail**, **Google**, **Facebook**),
**conta fundadora oficial @kaua_022_** reservada/verificada, **upload de vídeo
real** (arquivo guardado no servidor, servido com Range), **presença online**
(heartbeat) e **pessoas reais** (`/api/people` — só contas registradas, sem
demo), publicar, curtir, comentar/responder, **republicar + quem republicou**,
seguir, **DM com vídeo no chat**, **notificações reais**, seguidores e LIVE.
**Zero dependências** — só Node ≥ 18.

**v16 sem demo:** nenhum vídeo/pessoa de exemplo é semeado; a migração expurga
vídeos `demo` e o antigo `founder-welcome` de bancos existentes. Feed, busca e
perfil só mostram vídeos reais enviados (`mediaUrl` não vazio, autor com conta
real). Feed vazio é vazio de verdade — o app mostra estado vazio honesto.

## Rodar local

```bash
cd fluxo-server
node server.js          # http://localhost:8787
node test.js            # teste v16 (44 verificações)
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
   `{"ok":true,"app":"REVO","version":"16.0.0","features":{"realVideoUpload":true,"presence":true,"realPeopleOnly":true},...}`.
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
| `/api/uploads/video` | POST 🔒 | upload cru do arquivo (mp4/webm/mov/m4v, ≤50 MB) → `{id,mediaUrl,size,contentType}` |
| `/media/<arquivo>` | GET | arquivo do vídeo, com Range/206 |
| `/api/feed?limit=&mood=&following=1` | GET | feed só de vídeos reais (com `reposts`/`repostedBy`) |
| `/api/videos` | POST 🔒 | publicar (metadados + `mediaUrl` obrigatório do upload) |
| `/api/videos/:id` | GET/DELETE 🔒 | ver / apagar (dono) |
| `/api/videos/:id/like` | POST 🔒 | curtir/descurtir |
| `/api/videos/:id/repost` | POST 🔒 | republicar/desfazer → `{reposted, reposts, repostedBy}` |
| `/api/videos/:id/reposts` | GET | quem republicou: `{reposts, repostedBy:[{username,name}]}` |
| `/api/videos/:id/share` | POST | contar compartilhamento |
| `/api/videos/:id/comments` | GET/POST 🔒 | comentários |
| `/api/users/:username` | GET | perfil + vídeos + `repostedVideos` |
| `/api/users/:username/follow` | POST 🔒 | seguir/deixar de seguir |
| `/api/search?q=` | GET | buscar vídeos e usuários |
| `/api/conversations` | GET 🔒 | minhas conversas |
| `/api/messages/:username` | GET/POST 🔒 | conversa |
| `/api/live` | GET | lives reais acontecendo agora |
| `/api/live/start` | POST 🔒 | iniciar live |
| `/api/live/:id` | GET | live + chat |
| `/api/live/:id/chat` · `/gift` · `/heartbeat` · `/end` | POST 🔒 | chat, presente, manter viva, encerrar |

🔒 = precisa do token. Senhas guardadas com scrypt + salt; token guardado
só como hash. Rate limit de 240 req/min por IP.

Sem catálogo demo: o feed nasce vazio e enche só com upload real de contas
reais. Presença: qualquer pedido autenticado e o `POST /api/presence`
atualizam `lastSeen`; online = visto há menos de 45 segundos.

## Variáveis de ambiente

`PORT`, `FLUXO_DB`, `FLUXO_CORS`, `REVO_UPLOAD_DIR` (padrão: `data/uploads`
ao lado do banco), `REVO_FOUNDER_CLAIM_CODE`, `REVO_FOUNDER_EMAIL`,
`GOOGLE_CLIENT_ID`, `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET`.


## Atualizar o servidor que já está no Render (v16)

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
