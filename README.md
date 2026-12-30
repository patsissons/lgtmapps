# lgtmapps

A framework for **LGTM sites**: small web sites made of plain HTML, CSS and
JavaScript files, each deployed as its own Cloudflare Worker at
`<name>.lgtm.page` (or your own domain) with one command. This repo is the
framework and the LGTM site at <https://apps.lgtm.page> that distributes it.

An LGTM site gets, without a build step:

- static hosting with real 404s
- sign-in through an OpenID Connect issuer (`auth.lgtm.page` by default)
- a database (Cloudflare D1), file storage (R2) and server API routes
- realtime channels over WebSockets and SSE (Durable Objects)
- AI through OpenRouter: off by default, signed-in users only, limited to
  the models, prompts and budgets the site's `lgtm.json` allows
- scripts it can share with other LGTM sites
- a full, isolated preview copy per pull request

Every LGTM site owns its whole design. The only thing they share is the
platform module, loaded from <https://apps.lgtm.page/lgtm.js>.

## An LGTM site

```
my-site/
  lgtm.json     name, access, and the rules for everything below
  site/         html, css, js, images: served as they are
  api/          optional server routes: api/todos/[id].js -> /api/todos/:id
  pages/        optional handlers for paths no file serves: pages/[name].js -> /:name
  migrations/   optional D1 SQL
  .env          the site's own secrets (gitignored)
```

```sh
lgtm new my-site && cd my-site
lgtm dev        # http://localhost:8787, local data, stub sign-in and AI
lgtm deploy     # https://my-site.lgtm.page
```

Everything is denied until `lgtm.json` allows it, and the site's Worker
enforces it. The full reference is one file, written for agents and shown
to people at <https://apps.lgtm.page/reference>:
[`skills/lgtm-site/SKILL.md`](skills/lgtm-site/SKILL.md). Setting up a
machine, or your own domain, is in
[`skills/lgtm-setup/SKILL.md`](skills/lgtm-setup/SKILL.md).

## This repo

| Path                        | What it is                                                         |
| --------------------------- | ------------------------------------------------------------------ |
| `packages/runtime`          | The Worker every LGTM site runs (`/_lgtm/v1/*`)                    |
| `packages/client`           | `lgtm.js`, the browser module                                      |
| `packages/cli`              | `lgtm`: setup, new, dev, deploy, destroy, preview, ci              |
| `packages/modules`          | Shared modules: markdown rendering and an editor                   |
| `lgtm.json`, `site/`, `api` | apps.lgtm.page itself, an LGTM site: docs and a demo of everything |
| `skills/`, `.claude-plugin` | Agent skills, also served at apps.lgtm.page/skills/                |

The CLI is one file that carries the runtime it deploys, so a site needs no
dependencies. `pnpm build` bundles the packages into `dist/` and copies
what apps.lgtm.page serves (`lgtm.js`, `cli.mjs`, `lib/`, `skills/`) into
`site/`. `site/install.sh` installs the CLI on a machine:
`curl -fsSL https://apps.lgtm.page/install.sh | sh`.

## Working on it

```sh
pnpm install
pnpm validate   # format check, typecheck, lint, unit tests
pnpm dev        # build, then run apps.lgtm.page locally on :8787
pnpm run deploy # build, then deploy apps.lgtm.page
```

Deploying needs the settings in `.env.example`, kept in `~/.lgtm.env` or a
gitignored `.env`. Sign-in on `*.lgtm.page` relies on the wildcard client
rule in the identity broker ([patsissons/lgtm.page](https://github.com/patsissons/lgtm.page)).

## Security model, briefly

- One Worker, database, bucket and AI key per site. Nothing is shared, so a
  site cannot read or spend another's.
- `lgtm.json` is bundled into the Worker and never served. Rules default to
  `none`.
- Sessions are sealed HttpOnly cookies; writes from another origin are
  refused; uploaded files that could run script are only served as downloads.
- AI needs a signed-in user, takes the user's turn and token reservation
  before calling the provider, and sends only a request rebuilt from the
  policy. Each site's OpenRouter key has its own monthly cap.
