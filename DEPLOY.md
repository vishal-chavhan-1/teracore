# Deploy TeraCore anywhere

Paste a TeraBox share link → watch in the built-in player → download the file.
Files and folders work, across the known TeraBox mirror domains.

> Use only links you own or that were publicly shared with you.
> This project is not affiliated with TeraBox.

## Run locally

Requires Node.js 18.17+ (22 recommended). No dependencies to install.

```bash
npm start
# open http://localhost:3000
```

## Option 1 — Cloudflare Workers

Static assets and the API deploy together as one Worker
(`worker.js` + `wrangler.jsonc` are already in the project).

```bash
npm install                  # installs wrangler (dev dependency)
npx wrangler login           # once, opens your browser
npx wrangler secret put TOKEN_SECRET   # paste a long random string
npm run cf:deploy
# -> https://teracore.<your-subdomain>.workers.dev
```

Optional: `npx wrangler secret put NDUS` for your own signed-in session.

Local test first: copy `.dev.vars.example` to `.dev.vars`, set
`TOKEN_SECRET`, then `npm run cf:dev`.

Or connect the repo in the Cloudflare dashboard under
**Workers & Pages → Create → Import a repository** (Workers Builds) and use
deploy command `npx wrangler deploy`. Add `TOKEN_SECRET` under
**Settings → Variables and Secrets** before the first deploy.

Workers notes, honestly:

- The free plan is fine for resolving and streaming. Segment-assembled
  downloads of long videos make many subrequests and can hit free-plan
  CPU/subrequest limits; the direct-link route (signed-in session) is the
  reliable path there, and the paid Workers plan raises the limits a lot.
- Cache and rate limiting are per-isolate in-memory, so on Workers they are
  best-effort rather than global. That is fine for a personal deployment.

## Option 2 — Vercel

1. Push this folder to a GitHub repo (or use the Vercel CLI: `vercel deploy --prod`).
2. In Vercel: **Add New → Project → Import** your repo.
3. Framework preset: **Other**. Leave build/output settings as detected —
   `vercel.json` already points at `public/` and the `api/` functions.
4. Add the environment variables below, then **Deploy**.

## Option 3 — Netlify

1. Push to GitHub, then **Add new site → Import an existing project**.
2. `netlify.toml` already sets publish = `public` and the API function.
3. Add the environment variables below, then deploy.

## Option 4 — Render

1. **New → Blueprint**, connect your repo. `render.yaml` is included.
2. Render generates `TOKEN_SECRET` for you. Deploy.

Or manually: Web Service, runtime Node, build command `echo ok`,
start command `npm start`.

## Option 5 — Docker (Railway, Fly.io, VPS, home server)

```bash
docker build -t teracore .
docker run -p 3000:3000 -e TOKEN_SECRET="a-long-random-string" teracore
# open http://localhost:3000
```

Railway/Fly: point them at this repo — they detect the `Dockerfile`.
Set `TOKEN_SECRET` in their variables/secrets UI.

## Environment variables

| Variable | Required | What it does |
|---|---|---|
| `TOKEN_SECRET` | **Yes, in production** | Long random string. Signs stream/download tokens so they verify across serverless instances. |
| `PORT` | No | Port for `npm start` / Docker (default `3000`). Hosts usually set this. |
| `RATE_LIMIT_PER_MIN` | No | Per-IP resolve limit (default `30`). Keep this on for a public site. |
| `CORS_ORIGIN` | No | Empty = same-origin only (recommended). Only set `*` for a deliberately public API. |
| `NDUS` | No | *Your own* signed-in TeraBox session cookie, for full-length video and higher quality on your deployment. Treat it like a password: server env only, never commit it, never share it. |
| `TOKEN_TTL_S` | No | Stream/download token lifetime in seconds (default `3600`). |

Generate a secret:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## Notes for public hosting

- Streaming and downloads proxy through your host, so bandwidth counts
  against your plan. Serverless hosts also have function time limits —
  very large downloads are happier on Render/Docker/a VPS.
- Without a signed-in session (`NDUS` env, or a visitor pasting their own
  cookie on a deployment they trust), TeraBox may only serve a short preview.
- Keep the rate limit on, and watch your host's usage dashboard.

## API

Same origin as the site: `GET /api`, `POST /api/resolve`,
`GET /api/playlist.m3u8?t=…`, `GET /api/download?t=…`, `GET /api/health`.
Full details are in the site's API section and the original README below.
