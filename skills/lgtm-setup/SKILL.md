---
name: lgtm-setup
description: Set up a machine to build and deploy LGTM sites - install the lgtm CLI and fill in ~/.lgtm.env (Cloudflare token, domain, auth issuer, OpenRouter management key). Use when the lgtm command is missing, when "lgtm setup" or "lgtm deploy" reports a missing or failing setting, or when someone wants to run the LGTM site framework on their own domain.
---

# Setting up to deploy LGTM sites

## 1. Install the CLI

It is one file and needs Node 22 or newer.

```sh
curl -fsSL https://apps.lgtm.page/install.sh | sh
lgtm --version
```

The CLI goes in `~/.lgtm/bin`. The installer links `lgtm` into `~/.local/bin`,
`~/bin` or `~/.bin` when one of them exists and is already on PATH. Only when
none is does it add `~/.lgtm/bin` to the shell profile, and it says so: open
a new shell then. Do not edit the shell profile yourself.

To update, run it again.

## 2. Settings

```sh
lgtm setup
```

The first run creates `~/.lgtm.env` (readable only by the user). Running it
again checks each value and says what is wrong. The file holds:

| Setting                     | What it is                                                                                             |
| --------------------------- | ------------------------------------------------------------------------------------------------------ |
| `CLOUDFLARE_API_TOKEN`      | A token that can edit Workers Scripts, D1, Workers R2 Storage, and on the zone: DNS and Workers Routes |
| `CLOUDFLARE_ACCOUNT_ID`     | The account the zone is on                                                                             |
| `LGTM_DOMAIN`               | Sites are served at `<name>.<LGTM_DOMAIN>` (default `lgtm.page`)                                       |
| `LGTM_AUTH_ISSUER`          | The OpenID Connect issuer for sign-in (default `https://auth.lgtm.page`)                               |
| `LGTM_PLATFORM_URL`         | Where lgtm.js and the CLI are served (default `https://apps.lgtm.page`)                                |
| `OPENROUTER_MANAGEMENT_KEY` | Optional, for AI: makes one capped key per site. It cannot call models                                 |
| `LGTM_AI_MODELS`            | The models sites may use: `fast=vendor/model-id, smart=vendor/other-id`                                |
| `LGTM_AI_MONTHLY_LIMIT_USD` | Monthly spend cap of each site's key (default 5)                                                       |
| `LGTM_AI_PREVIEW_LIMIT_USD` | The same for a preview copy (default 1)                                                                |

**These are secrets. The user fills them in.** Do not print the file, echo
a value, paste one into a command line, or commit it. If a value is
missing, tell the user which one and where to create it, and stop there:

- Cloudflare token: dash.cloudflare.com -> My Profile -> API Tokens.
- OpenRouter management key: openrouter.ai -> Settings -> Management keys.

A site's own secrets go in that site's `.env`, listed by name under
`secrets` in its lgtm.json.

## Using your own domain

Set `LGTM_DOMAIN` to a zone on your Cloudflare account. Sign-in needs an
OpenID Connect issuer that accepts `https://<name>.<your domain>` as a
public PKCE client with the site's origin as its `client_id`:
auth.lgtm.page does this for lgtm.page only, so point `LGTM_AUTH_ISSUER`
at your own. Sites then load lgtm.js from `LGTM_PLATFORM_URL`, which can
stay at apps.lgtm.page or be your own deployment of
github.com/patsissons/lgtmapps.
