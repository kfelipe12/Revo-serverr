# FLUXO server 🌊 v2 (app v7)

Backend do app **FLUXO**: conta (usuário, **e-mail**, **Google**, **Facebook**),
feed, publicar vídeo, curtir, **republicar + quem republicou**, comentar,
seguir, mensagens e LIVE. **Zero dependências** — só Node ≥ 18.

## Rodar local

```bash
cd fluxo-server
node server.js          # http://localhost:8787
node test.js            # teste de fumaça (41 verificações)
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
   `{"ok":true,"app":"FLUXO","version":"2.0.0",...}`.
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

⚠️ **Vídeo de verdade:** `POST /api/videos` guarda os *metadados* +
`mediaUrl`. O arquivo do vídeo vai pra um storage (S3, Cloudinary, R2…)
e a URL dele entra no `mediaUrl`. Upload direto pro servidor não está
incluído de propósito (banda/disco).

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
| `/api/feed?limit=&mood=&following=1` | GET | feed (com `reposts`/`repostedBy`) |
| `/api/videos` | POST 🔒 | publicar (metadados + `mediaUrl`) |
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

Os 5 vídeos iniciais do feed são catálogo de exemplo marcados `demo:true`
— não são usuários online fingidos, e a lista de LIVE só mostra lives
reais iniciadas pela API.

## Variáveis de ambiente

Veja `.env.example`: `PORT`, `FLUXO_DB`, `FLUXO_CORS`,
`GOOGLE_CLIENT_ID`, `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET`.
