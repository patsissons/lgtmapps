#!/bin/sh
# Installs or updates the lgtm CLI, which builds and deploys LGTM sites.
#
#   curl -fsSL https://apps.lgtm.page/install.sh | sh
#
# The CLI goes in ~/.lgtm/bin. To put it on PATH, this links it into a
# personal bin directory that is already on PATH (~/.local/bin, ~/bin or
# ~/.bin). Only when there is none does it add ~/.lgtm/bin to the shell
# profile. Everything runs from main, called on the last line, so a download
# that was cut short runs nothing.
set -eu

say() {
  printf '%s\n' "$*"
}

fail() {
  printf 'lgtm install: %s\n' "$*" >&2
  exit 1
}

# on_path DIR: is DIR an entry of PATH, with or without a trailing slash?
on_path() {
  case ":$PATH:" in
    *":$1:"* | *":$1/:"*) return 0 ;;
    *) return 1 ;;
  esac
}

# link_into DIR: links lgtm into DIR, unless something else is in the way.
link_into() {
  link="$1/lgtm"
  if [ -L "$link" ]; then
    rm -f "$link"
  elif [ -e "$link" ]; then
    say "Left $link alone: it is not a link made by this installer."
    return 1
  fi
  ln -s "$bin/lgtm" "$link"
}

# The file the user's shell reads at startup.
profile_file() {
  case "${SHELL##*/}" in
    zsh) say "${ZDOTDIR:-$HOME}/.zshrc" ;;
    bash)
      if [ "$(uname -s)" = Darwin ]; then
        say "$HOME/.bash_profile"
      else
        say "$HOME/.bashrc"
      fi
      ;;
    fish) say "$HOME/.config/fish/config.fish" ;;
    *) say "$HOME/.profile" ;;
  esac
}

add_to_profile() {
  profile=$(profile_file)
  if [ -f "$profile" ] && grep -q '\.lgtm/bin' "$profile"; then
    say "$profile already adds ~/.lgtm/bin to PATH. Open a new shell to use lgtm."
    return 0
  fi
  mkdir -p "$(dirname "$profile")"
  case "${SHELL##*/}" in
    fish) line='fish_add_path "$HOME/.lgtm/bin"' ;;
    *) line='export PATH="$HOME/.lgtm/bin:$PATH"' ;;
  esac
  printf '\n# lgtm\n%s\n' "$line" >>"$profile"
  say "Added ~/.lgtm/bin to PATH in $profile. Open a new shell to use lgtm."
}

main() {
  [ -n "${HOME:-}" ] || fail "HOME is not set."
  SHELL="${SHELL:-}"
  command -v curl >/dev/null 2>&1 || fail "curl is needed."
  command -v node >/dev/null 2>&1 || fail "Node 22 or newer is needed."
  node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' ||
    fail "Node 22 or newer is needed, this is $(node --version)."

  platform="${LGTM_PLATFORM_URL:-https://apps.lgtm.page}"
  bin="$HOME/.lgtm/bin"
  mkdir -p "$bin"

  # Download beside the target, so a failed download leaves the old CLI.
  tmp="$bin/lgtm.mjs.download"
  curl -fsSL "${platform%/}/cli.mjs" -o "$tmp" || {
    rm -f "$tmp"
    fail "could not download ${platform%/}/cli.mjs"
  }
  mv "$tmp" "$bin/lgtm.mjs"
  printf '#!/bin/sh\nexec node "$HOME/.lgtm/bin/lgtm.mjs" "$@"\n' >"$bin/lgtm"
  chmod +x "$bin/lgtm"

  placed=""
  if on_path "$bin"; then
    placed="$bin is already on PATH."
  else
    for dir in "$HOME/.local/bin" "$HOME/bin" "$HOME/.bin"; do
      if on_path "$dir" && [ -d "$dir" ] && [ -w "$dir" ] && link_into "$dir"; then
        placed="Linked $dir/lgtm to $bin/lgtm."
        break
      fi
    done
  fi
  if [ -n "$placed" ]; then
    say "$placed"
  else
    add_to_profile
  fi
  say "Installed lgtm $(node "$bin/lgtm.mjs" --version)."
}

main "$@"
