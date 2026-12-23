# lgtmapps

The framework behind LGTM sites, and the LGTM site at apps.lgtm.page that
distributes it. Read `README.md` first.

## Terminology

An **LGTM site** (or "lgtm site") is any site built and deployed with this
framework. Use that term everywhere: code, CLI output, docs, skills,
`llms.txt`. Never "app", "microsite" or "page". `site/` in code formatting is
only the folder of static files inside an LGTM site.

## Rules

- Run `pnpm format-and-validate` before every commit.
- Secrets live in `~/.lgtm.env` or a gitignored `.env`. Never print them, and
  never commit them: this repo is public.
- `lgtm.json` of an LGTM site holds its access rules and AI policy and must
  never be served to a browser.
- Routes under `/_lgtm/v1` only gain fields and routes. `lgtm.js` is loaded
  by every LGTM site from apps.lgtm.page, so a new client must keep working
  against every runtime version already deployed.
- AI is denied by default and always needs a signed-in user. Policy is
  enforced in the Worker from the deployed bundle, never from the request.
- The identity broker is in the sibling repo `../lgtm` (patsissons/lgtm.page).
