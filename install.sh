#!/bin/sh
# Installs tpng on this Mac, or updates it:
#
#   curl -fsSL https://raw.githubusercontent.com/tiipeng/tpng/main/install.sh | sh
#
# It puts the code in ~/.tpng/code, builds it and adds the command tpng to ~/.local/bin. It changes nothing else on
# this Mac: no system settings, no shell files, no services; those come later with "tpng start" and
# "tpng services --install", when you ask for them. Settings: TPNG_DIR, TPNG_BIN, TPNG_REPO, TPNG_REF.
set -eu

TPNG_DIR="${TPNG_DIR:-$HOME/.tpng}"
TPNG_BIN="${TPNG_BIN:-$HOME/.local/bin}"
TPNG_REPO="${TPNG_REPO:-https://github.com/tiipeng/tpng.git}"
TPNG_REF="${TPNG_REF:-main}"
CODE="$TPNG_DIR/code"

say() { printf '%s\n' "$*"; }
stop() { printf 'tpng: %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = "Darwin" ] || stop "runs on macOS only for now (launchd for its services, the keychain for keys)."
command -v git >/dev/null 2>&1 || stop "git is missing. Install Apple's command line tools: xcode-select --install"
command -v node >/dev/null 2>&1 || stop "Node.js 22 or newer is missing. With Homebrew: brew install node — or from https://nodejs.org"
major=$(node -p 'process.versions.node.split(".")[0]')
minor=$(node -p 'process.versions.node.split(".")[1]')
if [ "$major" -lt 22 ] || { [ "$major" -eq 22 ] && [ "$minor" -lt 12 ]; }; then
  stop "Node.js $(node -v) is too old; tpng needs 22.12 or newer. With Homebrew: brew upgrade node"
fi
command -v npm >/dev/null 2>&1 || stop "npm is missing; it comes with Node.js."

mkdir -p "$TPNG_DIR"
if [ -d "$CODE/.git" ]; then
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
case ":$PATH:" in
  *":$TPNG_BIN:"*) ;;
  *) say "Add $TPNG_BIN to your PATH first, for example: echo 'export PATH=\"$TPNG_BIN:\$PATH\"' >> ~/.zshrc && exec zsh" ;;
esac
say ""
say "  tpng demo     look at the Zentrale with an invented company"
say "  tpng start    set up your own company with a few questions"
say ""
say "Your company lives in ~/AVS/company (another place with AVS_HOME). Messages of tpng still say avs: it is the same command."
