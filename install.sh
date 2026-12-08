#!/bin/sh
# Installs tpng on this Mac, or updates it:
#
#   curl -fsSL https://raw.githubusercontent.com/tiipeng/tpng/main/install.sh | sh
#
# It needs nothing beforehand. Everything goes into ~/.tpng: the code, and a Node of its own with Codex, so it neither
# needs nor changes yours. It adds the command tpng to ~/.local/bin and, if your terminal does not look there yet, one
# line to ~/.zprofile. Git comes from Apple: without it, Apple's own window asks to install it. At the end the
# setup opens in your browser; services start only when you finish it. Settings: TPNG_DIR, TPNG_BIN, TPNG_REPO, TPNG_REF,
# TPNG_QUIET=1 (open nothing).
set -eu

TPNG_DIR="${TPNG_DIR:-$HOME/.tpng}"
TPNG_BIN="${TPNG_BIN:-$HOME/.local/bin}"
TPNG_REPO="${TPNG_REPO:-https://github.com/tiipeng/tpng.git}"
TPNG_REF="${TPNG_REF:-main}"
CODE="${TPNG_PREPARE:-$TPNG_DIR/code}" # TPNG_PREPARE: tpng's own update builds a new version there, next to the running one
NODE="$TPNG_DIR/node"
NODE_VERSION="22.23.5"
NODE_FROM="${TPNG_NODE_FROM:-https://nodejs.org/dist/v$NODE_VERSION}"
CODEX_VERSION="0.166.0"

say() { printf '%s\n' "$*"; }
stop() { printf 'tpng: %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = "Darwin" ] || stop "runs on macOS only for now (launchd for its services)."
# asked of the system, not of this shell: under Rosetta the shell says x86_64 on an Apple chip
if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = "1" ]; then
  arch="arm64"; sum="e7131995759b61a0170b646010d2ad35a5d37b4cb0d471f3e8317eac6f742f3d"
else
  arch="x64"; sum="c53383238206b9ae4db23c5d8a63645e2e753bec8ab51a49cc81939aa64e9422"
fi

# without Apple's command line tools /usr/bin/git only opens their window
if ! xcode-select -p >/dev/null 2>&1; then
  say "Apple's command line tools are missing. A window opens: click Install. This goes on by itself afterwards."
  xcode-select --install >/dev/null 2>&1 || true
  until xcode-select -p >/dev/null 2>&1; do sleep 5; done
fi

mkdir -p "$TPNG_DIR"
if [ "$("$NODE/bin/node" -v 2>/dev/null || true)" != "v$NODE_VERSION" ]; then
  say "Getting Node $NODE_VERSION for tpng …"
  work=$(mktemp -d "$TPNG_DIR/node-new.XXXXXX")
  trap 'rm -rf "$work"' EXIT
  name="node-v$NODE_VERSION-darwin-$arch"
  curl -fsSL "$NODE_FROM/$name.tar.gz" -o "$work/node.tar.gz" || stop "Node could not be downloaded. Is this Mac online?"
  [ "$(shasum -a 256 "$work/node.tar.gz" | cut -d ' ' -f 1)" = "$sum" ] || stop "the downloaded Node is not the published one; nothing was installed."
  tar -xzf "$work/node.tar.gz" -C "$work"
  rm -rf "$NODE.old"
  [ -e "$NODE" ] && mv "$NODE" "$NODE.old"
  mv "$work/$name" "$NODE"
  rm -rf "$NODE.old"
fi
PATH="$NODE/bin:$PATH"
export PATH npm_config_update_notifier=false # no advice about npm in between
if [ "$("$NODE/bin/codex" --version 2>/dev/null || true)" != "codex-cli $CODEX_VERSION" ]; then
  say "Getting Codex, which the team works with …"
  npm install -g --prefix "$NODE" --no-audit --no-fund --loglevel=error "@openai/codex@$CODEX_VERSION" >/dev/null \
    || stop "Codex could not be installed. Run the installer again."
fi

if [ -n "${TPNG_PREPARE:-}" ]; then
  :
elif [ -d "$CODE/.git" ]; then
  say "Updating tpng in $CODE …"
  git -C "$CODE" fetch --quiet origin "$TPNG_REF"
  git -C "$CODE" checkout --quiet "$TPNG_REF" 2>/dev/null || true
  git -C "$CODE" merge --quiet --ff-only FETCH_HEAD || stop "$CODE has local changes; move them away and run the installer again."
else
  [ -e "$CODE" ] && stop "$CODE exists but is no tpng checkout; move it away and run the installer again."
  say "Getting tpng into $CODE …"
  git clone --quiet --branch "$TPNG_REF" "$TPNG_REPO" "$CODE"
fi

say "Building (a minute or two) …"
(cd "$CODE" && npm ci --no-audit --no-fund --loglevel=error >/dev/null && npm run build --silent >/dev/null) \
  || stop "the build failed; run it yourself to see why: cd $CODE && npm ci && npm run build"

[ -n "${TPNG_PREPARE:-}" ] && exit 0

mkdir -p "$TPNG_BIN"
link="$TPNG_BIN/tpng"
if [ -e "$link" ] || [ -L "$link" ]; then
  case "$(readlink "$link" 2>/dev/null || true)" in
    "$CODE/bin/avs") ;;
    *) stop "$link exists and is not tpng's; move it away and run the installer again." ;;
  esac
else
  ln -s "$CODE/bin/avs" "$link"
fi

say ""
say "tpng is installed."
run="tpng"
case ":$PATH:" in
  *":$TPNG_BIN:"*) ;;
  *)
    grep -qsF "$TPNG_BIN" "$HOME/.zprofile" || printf '\n# tpng\nexport PATH="%s:$PATH"\n' "$TPNG_BIN" >> "$HOME/.zprofile"
    run="$link"
    say "New terminal windows know the command tpng; in this one type $link."
    ;;
esac
say ""
say "Your company will live in ~/tpng/company (another place with TPNG_HOME)."
if [ ! -e "${TPNG_HOME:-$HOME/tpng/company}/config/ceo.json" ] && [ -z "${TPNG_QUIET:-}" ] && (: </dev/tty) 2>/dev/null; then
  say "Your browser opens for the setup. Later: $run"
  exec "$link" </dev/tty
fi
say ""
say "  $run         set up your company in the browser, later the console"
say "  $run demo    look at HQ with an invented company first"
