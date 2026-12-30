---
name: lgtm-site
argument-hint: "<name>: <what the site should do>"
description: Build, run, deploy, preview or change an LGTM site - a small web site of plain HTML, CSS and JS files deployed as its own Cloudflare Worker at <name>.lgtm.page, with sign-in, a database, file storage, API routes, realtime and AI. Use when asked to make or publish a site, app, tool, page or game "on lgtm", "as an LGTM site" or at a *.lgtm.page address, or when the folder has an lgtm.json.
---

# Building an LGTM site

An **LGTM site** is a folder of plain files. There is no build step, no
framework and no shared design: each site owns its whole look. One command
deploys it as its own Cloudflare Worker with its own database, files,
realtime and AI key. Always call it an "LGTM site".

```
my-site/
  lgtm.json     name, access, and the rules for everything below
  site/         html, css, js, images: served as they are (real 404s)
  api/          optional server routes: api/todos/[id].js -> /api/todos/:id
  pages/        optional handlers for paths no file serves: pages/[name].js -> /:name
  migrations/   optional D1 SQL files, applied in name order
  .env          the site's own secrets (never commit it)
```

## The one-shot path

```sh
lgtm new my-site && cd my-site     # scaffold
# ...write site/, api/, lgtm.json...
lgtm dev                            # http://localhost:8787, local data, stub sign-in
lgtm deploy                         # prints https://my-site.lgtm.page when it is live
```

If `lgtm` is not installed, or `lgtm deploy` says a setting is missing, use
the `lgtm-setup` skill first. Never ask the user to open a dashboard:
`lgtm deploy` creates everything the site needs.

To publish the source and get previews on pull requests:

```sh
git init -b main && git add -A && git commit -m "Initial site"
gh repo create <owner>/my-site --private --source=. --push
lgtm ci setup && git add -A && git commit -m "Add workflows" && git push
```

After that, pushing to main deploys, and every pull request gets its own
full copy at `my-site-pr-<N>.lgtm.page`, removed when it closes.

`lgtm destroy --yes` deletes the site and all its data. Only run it when
the user asks for exactly that.

## lgtm.json

Everything is denied unless this file allows it. An unknown key or a bad
value stops the deploy. The file is never served to browsers.

```json
{
  "name": "my-site",
  "access": "public",
  "secrets": ["STRIPE_KEY"],
  "db": {
    "collections": {
      "posts": {
        "read": "public",
        "create": "user",
        "update": "owner",
        "delete": "owner"
      }
    }
  },
  "files": {
    "rules": {
      "avatars/": {
        "read": "public",
        "write": "owner",
        "maxBytes": 2000000,
        "types": ["image/*"]
      }
    }
  },
  "realtime": {
    "channels": {
      "lobby": { "subscribe": "public", "publish": "user" },
      "room/*": { "subscribe": "user", "publish": "user" }
    }
  },
  "ai": { "models": ["fast"], "system": "You are a terse cooking assistant." },
  "exports": ["lib/*"]
}
```

- `name`: lowercase letters, digits, hyphens. It is the subdomain.
- `access`: who can open the site at all. `"public"`, `"signed-in"`, or
  `{ "allowedUsers": ["me@example.com", "*@team.dev"] }`. The Worker
  enforces it for every page, file and route.
- A **rule** is `"none"` (default), `"public"`, `"user"` (any signed-in
  user), `"owner"` (whoever created the item) or `{ "allowedUsers": [...] }`.
- `secrets`: names of values in the site's `.env`, pushed as Worker secrets
  and read in API routes as `ctx.env.NAME`. Never put a secret in `site/`.
- `exports`: files under `site/` other sites may load cross-origin.

## In the browser: lgtm.js

Load it from the platform in any module script. It talks only to the
site's own origin.

```js
import lgtm from "https://apps.lgtm.page/lgtm.js";
await lgtm.ready; // now lgtm.user is known

lgtm.user; // { id, name, email, picture, username } or null
lgtm.auth.login(); // full-page redirect to sign in, then back
lgtm.auth.login({ provider: "github" }); // skip the chooser ("github" or "google")
await lgtm.auth.logout();
lgtm.auth.onChange((user) => {});

const posts = lgtm.db.collection("posts");
const { items, cursor } = await posts.list({
  limit: 20,
  order: "-created",
  where: { tag: "news" },
  mine: false,
});
const post = await posts.create({ title: "Hi" }); // { id, owner, created, updated, data }
await posts.get(id); // null if missing
await posts.update(id, { title: "Hello" }); // merges fields
await posts.replace(id, { title: "Hello" });
await posts.delete(id);

await lgtm.files.put("avatars/me.png", fileOrBlob); // { path, size, type, url }
img.src = lgtm.files.url("avatars/me.png");
await lgtm.files.list("avatars/");
await lgtm.files.delete("avatars/me.png");

const lobby = lgtm.realtime.channel("lobby"); // WebSocket; { transport: "sse" } to only receive
lobby.on("message", (event) => {}); // event: { id, event, data, sender, at }
lobby.onPresence(({ members, anonymous }) => {});
await lobby.publish("message", { text: "hi" });
lgtm.realtime.channel("db:posts").on("*", (event) => {}); // create / update / delete of a collection
lobby.close();

const reply = await lgtm.ai.chat({
  messages: [{ role: "user", content: "hi" }],
}); // { text, usage, model }
const stream = lgtm.ai.stream({ messages });
for await (const text of stream) output.textContent += text;
```

Every failure is an `LgtmError` with a stable `.code` and `.status`:
`auth_required` (401), `forbidden`, `user_not_allowed`, `model_not_allowed`,
`message_not_allowed` (403), `not_found` (404), `conflict` (409),
`too_large` (413), `rate_limited`, `budget_exceeded` (429). Show the user
something useful for `auth_required` (offer sign-in) and `rate_limited`.

Documents are JSON objects up to 100 KB. Key per-user data on
`lgtm.user.id`, never on email. `where` is equality on fields (`"a.b"`
reaches into objects). A channel replays what a subscriber missed while it
was disconnected, for up to 10 minutes or 200 events.

## On the server: api/

A file is a route. Export a function per HTTP method (or `default` for all).
Return an object (sent as JSON), a `Response`, or nothing (204).
`_`-prefixed files and folders are helpers, not routes.

```js
// api/todos/[id].js  ->  /api/todos/:id      ([...rest] catches several segments)
export async function GET(ctx) {
  const user = ctx.requireUser(); // 401 if signed out
  const todo = await ctx.docs.get("todos", ctx.params.id);
  if (!todo || todo.owner !== user.id)
    ctx.error(404, "not_found", "No such todo");
  return todo;
}
```

`ctx` has: `request`, `url`, `params`, `user`, `requireUser()`, `env`
(secrets and bindings), `db` (the D1 database, for SQL against tables from
`migrations/`), `docs` (the document store with **no rules applied**: you
are the server, check ownership yourself), `files` (the R2 bucket),
`realtime.publish(channel, event, data)`, `json(body, init)`,
`error(status, code, message)`, `waitUntil(promise)`, `asset(path)` (a file
from `site/`, as a `Response`; `/` is index.html).

Routes run on Cloudflare Workers: `fetch`, Web Crypto and streams work;
Node built-ins and the filesystem do not. A write (`POST`, `PUT`, ...) from
another origin is refused before your handler runs.

## Pages: paths outside /api

A file under `pages/` answers a path that no file in `site/` serves. Use it
when an address is data, not a file: `/<username>`, `/p/<id>`. It is written
like an API route and gets the same `ctx`.

```js
// pages/[name].js  ->  /:name
export async function GET(ctx) {
  const doc = await ctx.docs.get("profiles", ctx.params.name);
  if (!doc) return; // nothing: the site's 404 page is sent
  const html = await (await ctx.asset("/")).text(); // site/index.html
  return new Response(html.replace("<title>", `<title>${ctx.params.name} · `), {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}
```

- A file in `site/` always wins. A page is only asked when there is none.
- Return a `Response` or an object (sent as JSON). Return nothing, or have no
  handler for the method, and the 404 page is sent as usual. `HEAD` uses `GET`.
- `pages/api/` and `pages/_lgtm/` are refused: those paths are taken.
- This is how a path gets its own title and link preview: crawlers do not
  run scripts, so the tags must be in the HTML the server sends. Escape
  anything stored before putting it in HTML.
- A public site with `pages/` runs its Worker on every request, files too.
  Without `pages/` its files are served without the Worker.

## AI

Off unless `ai` is in lgtm.json. Sign-in is always required; there is no
anonymous option. Lock it down as far as the feature allows:

```json
"ai": {
  "models": ["fast"],
  "system": "You write one-line greetings.",
  "messagePatterns": { "user": "Greet .{1,40}\\." },
  "maxChars": 200, "maxTokens": 100,
  "rateLimitSeconds": 30, "dailyTokens": 5000, "siteDailyTokens": 100000,
  "allowedUsers": ["*@team.dev"]
}
```

- `models`: aliases the site owner's settings allow. If `lgtm deploy` says
  an alias is not allowed, pick one it lists; do not invent model names.
- `system`: a prompt the server adds. Callers then cannot send their own.
- `messagePatterns`: per role, a regular expression the **whole** message
  must match. Roles without a pattern are refused. Use it whenever the
  page builds the prompt from a template.
- `dailyTokens` is per user and `siteDailyTokens` is for all users together,
  per UTC day. Signing in is free, so always set the site figure on a site
  anyone can sign in to: it is what stops someone with many accounts.
- Every limit is enforced in the Worker. Limits in the page (an input's
  `maxlength`, say) are for the user's benefit only; assume callers skip the
  page and post to the route directly.
- Images need `maxImages` above 0; build parts with `lgtm.ai.imagePart(file)`.
- Under `lgtm dev` a stub replies, so the page can be built without a model.

## Sharing scripts between LGTM sites

Any site can list files in `exports` and another site imports them by URL:

```js
import { render } from "https://apps.lgtm.page/lib/markdown.js"; // safe markdown -> HTML
import { createEditor } from "https://apps.lgtm.page/lib/editor.js"; // textarea + live preview
```

Shared modules are unstyled; style them in the site's own CSS.

## Rules that keep a site safe

- Put the rule in lgtm.json, not in page JavaScript. A check in `site/` is
  only a courtesy; the Worker is what enforces.
- Use `"owner"` for anything personal. With `read: "owner"` each user sees
  only their own documents and files, and change events too.
- Never build HTML from stored or user text with `innerHTML`. Use
  `textContent`, or the markdown module's `render()`.
- Uploaded SVG, HTML and XML are only ever served as downloads.
- Do not weaken `access`, a rule or the AI policy to make an error go away.
  Fix the caller or ask the user.

## Checking your work

1. `lgtm dev`, then load the page and exercise each feature. The dev
   sign-in form at `/_lgtm/v1/auth/login` signs in as any email.
2. Check a refusal as well as a success (signed out, another user).
3. `lgtm deploy`, then open the address it prints and repeat the main path
   with real sign-in.
