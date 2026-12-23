# lgtmapps

A framework for **LGTM sites**: small web sites made of plain HTML, CSS and
JavaScript files, each deployed as its own Cloudflare Worker at
`<name>.lgtm.page` (or your own domain) with one command.

> Work in progress. The pieces marked _planned_ below are not built yet.

An LGTM site gets, without a build step:

- static hosting with real 404s
- sign-in through an OpenID Connect issuer (`auth.lgtm.page` by default)
- a database (Cloudflare D1), file storage (R2) and server API routes
- realtime channels over WebSockets and SSE (Durable Objects)
- AI through OpenRouter, off by default, limited to the models, users and
  budget the site's `lgtm.json` allows
- scripts it can share with other LGTM sites

Every LGTM site owns its whole design. The only thing they share is the
platform module, loaded from <https://apps.lgtm.page/lgtm.js>.

## An LGTM site

```
my-site/
  lgtm.json     name, access, database and file rules, AI policy, channels
  site/         html, css, js, images: served as they are
  api/          optional server routes: api/todos/[id].js -> /api/todos/:id
  cron/         optional scheduled handlers
  migrations/   optional D1 SQL
  .env          site secrets (gitignored)
```

## This repo

| Path               | What it is                                                      |
| ------------------ | --------------------------------------------------------------- |
| `packages/runtime` | The Worker every LGTM site runs (`/_lgtm/v1/*`)                 |
| `packages/client`  | `lgtm.js`, the browser module                                   |
| `packages/cli`     | `lgtm`: setup, new, dev, deploy, destroy, preview, ci (planned) |
| `packages/modules` | Shared modules such as markdown (planned)                       |
| `site/`, `api/`    | apps.lgtm.page, itself an LGTM site (planned)                   |
| `skills/`          | Agent skills for building and deploying LGTM sites (planned)    |

## Setup

```sh
pnpm install
pnpm validate   # format check, typecheck, lint, unit tests
pnpm build      # dist/lgtm.js, dist/runtime.mjs, dist/cli.mjs
```

Deploying needs the settings in `.env.example`, kept in `~/.lgtm.env` or a
gitignored `.env`.
