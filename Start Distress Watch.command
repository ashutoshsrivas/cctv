#!/usr/bin/env bash
#
# Distress watch — double-click launcher.
#
# Installs whatever is missing (Python environment, Python packages, web
# packages, production build), starts both servers on free ports, and opens
# the app in your browser. Safe to run on a machine that has never seen this
# project. Written for bash 3.2, the version macOS ships.

set -uo pipefail

cd "$(dirname "$0")" 2>/dev/null || exit 1
ROOT="$(pwd)"
LOGS="$ROOT/logs"
mkdir -p "$LOGS"

BACKEND_LOG="$LOGS/backend.log"
WEB_LOG="$LOGS/web.log"
LOCK="$LOGS/instance.port"

BACKEND_PID=""
WEB_PID=""
BACKEND_PORT=""
WEB_PORT=""

if [ -t 1 ]; then
  BOLD=$'\033[1m'; DIM=$'\033[2m'; RED=$'\033[31m'
  GREEN=$'\033[32m'; AMBER=$'\033[33m'; RESET=$'\033[0m'
else
  BOLD=""; DIM=""; RED=""; GREEN=""; AMBER=""; RESET=""
fi

step() { printf "\n%s==>%s %s%s%s\n" "$AMBER" "$RESET" "$BOLD" "$1" "$RESET"; }
info() { printf "    %s\n" "$1"; }
ok()   { printf "    %s*%s %s\n" "$GREEN" "$RESET" "$1"; }

hold_open() {
  printf "\n%sPress Return to close this window.%s " "$DIM" "$RESET"
  read -r _ 2>/dev/null
}

# die "headline" "extra line" ...
die() {
  printf "\n%s%sCould not start: %s%s\n" "$RED" "$BOLD" "$1" "$RESET"
  shift
  if [ "$#" -gt 0 ]; then
    printf "\n"
    while [ "$#" -gt 0 ]; do printf "  %s\n" "$1"; shift; done
  fi
  hold_open
  exit 1
}

# Kill a process and everything it spawned. Node and uvicorn both fork, so
# signalling only the top process can leave servers holding their ports.
kill_tree() {
  local pid="$1" sig="$2" kid
  [ -n "$pid" ] || return 0
  for kid in $(pgrep -P "$pid" 2>/dev/null); do
    kill_tree "$kid" "$sig"
  done
  kill "$sig" "$pid" 2>/dev/null
}

still_alive() {
  [ -n "$1" ] && kill -0 "$1" 2>/dev/null
}

cleanup() {
  trap - INT TERM HUP EXIT
  printf "\n%sStopping...%s\n" "$DIM" "$RESET"
  rm -f "$LOCK"

  kill_tree "$WEB_PID" -TERM
  kill_tree "$BACKEND_PID" -TERM

  # Give them a moment to shut down cleanly, then insist.
  local n=0
  while [ "$n" -lt 10 ]; do
    still_alive "$WEB_PID" || still_alive "$BACKEND_PID" || break
    sleep 1
    n=$((n + 1))
  done
  kill_tree "$WEB_PID" -KILL
  kill_tree "$BACKEND_PID" -KILL

  printf "%sStopped.%s\n" "$DIM" "$RESET"
  exit 0
}

open_browser() {
  if command -v open >/dev/null 2>&1; then
    open "$1" >/dev/null 2>&1
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$1" >/dev/null 2>&1
  fi
}

port_busy() { lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1; }

# Prefer the usual port, then walk upwards until something is free.
find_free_port() {
  local p="$1" last="$2"
  while [ "$p" -le "$last" ]; do
    port_busy "$p" || { printf "%s" "$p"; return 0; }
    p=$((p + 1))
  done
  return 1
}

serves_our_app() {
  curl -fsS --max-time 3 "http://localhost:$1/" 2>/dev/null \
    | grep -q "Distress watch"
}

is_our_backend() {
  curl -fsS --max-time 3 "http://127.0.0.1:$1/health" 2>/dev/null \
    | grep -q '"ready":true'
}

printf "\n%s%sDistress watch%s\n" "$BOLD" "$AMBER" "$RESET"
printf "%s%s%s\n" "$DIM" "$ROOT" "$RESET"

# --- already running? ------------------------------------------------------
if [ -f "$LOCK" ]; then
  EXISTING="$(cat "$LOCK" 2>/dev/null)"
  if [ -n "$EXISTING" ] && serves_our_app "$EXISTING"; then
    printf "\n%sAlready running at http://localhost:%s%s\n" "$GREEN" "$EXISTING" "$RESET"
    open_browser "http://localhost:$EXISTING"
    printf "%sOpened it in your browser. You can close this window.%s\n\n" "$DIM" "$RESET"
    exit 0
  fi
  rm -f "$LOCK"   # stale
fi

# --- 1. Python -------------------------------------------------------------
step "Checking Python"

find_python() {
  local c p
  for c in python3.13 python3.12 python3.11 python3.10 python3.9 \
           /opt/homebrew/bin/python3.13 /usr/local/bin/python3.13 \
           /opt/homebrew/bin/python3.12 /usr/local/bin/python3.12 \
           /Library/Frameworks/Python.framework/Versions/3.13/bin/python3.13 \
           /Library/Frameworks/Python.framework/Versions/3.12/bin/python3.12 \
           python3; do
    p="$(command -v "$c" 2>/dev/null)" || continue
    [ -x "$p" ] || continue
    if "$p" -c 'import sys; raise SystemExit(0 if (3,9) <= sys.version_info < (3,14) else 1)' >/dev/null 2>&1; then
      printf "%s" "$p"
      return 0
    fi
  done
  return 1
}

PYTHON="$(find_python)"
if [ -z "$PYTHON" ]; then
  if command -v brew >/dev/null 2>&1; then
    info "No suitable Python found. Installing python@3.13 with Homebrew."
    info "This can take several minutes on a new machine."
    brew install python@3.13 || die "Homebrew could not install Python 3.13."
    PYTHON="$(find_python)"
  fi
fi
[ -n "$PYTHON" ] || die \
  "TensorFlow needs Python 3.9-3.13, and no such version is installed." \
  "Install Homebrew, then double-click this file again:" \
  '  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"' \
  "" \
  "Or install Python 3.13 directly from https://www.python.org/downloads/"
ok "Python $("$PYTHON" -c 'import sys; print("%d.%d.%d" % sys.version_info[:3])')"

# --- 2. Node ---------------------------------------------------------------
step "Checking Node.js"

node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  command -v npm >/dev/null 2>&1 || return 1
  local major
  major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)" || return 1
  [ -n "$major" ] && [ "$major" -ge 20 ] 2>/dev/null
}

# Finder may launch this without the shell setup that puts nvm on PATH.
if ! node_ok && [ -s "$HOME/.nvm/nvm.sh" ]; then
  info "Loading Node from nvm..."
  export NVM_DIR="$HOME/.nvm"
  # shellcheck disable=SC1090
  . "$NVM_DIR/nvm.sh" >/dev/null 2>&1
fi

if ! node_ok; then
  if command -v brew >/dev/null 2>&1; then
    info "Node.js 20+ not found. Installing it with Homebrew."
    brew install node || die "Homebrew could not install Node.js."
  fi
fi
node_ok || die \
  "This app needs Node.js 20 or newer." \
  "Install Homebrew, then double-click this file again:" \
  '  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"' \
  "" \
  "Or install Node directly from https://nodejs.org/"
ok "Node $(node -v)"

# --- 3. Python packages ----------------------------------------------------
step "Checking Python packages"

VENV="$ROOT/backend/.venv"
VENV_PY="$VENV/bin/python"
STAMP="$VENV/.requirements-stamp"

if [ ! -x "$VENV_PY" ]; then
  info "Creating the Python environment..."
  rm -rf "$VENV"
  "$PYTHON" -m venv "$VENV" || die "Could not create a Python environment at backend/.venv"
fi

WANT_HASH="$(shasum -a 256 "$ROOT/backend/requirements.txt" 2>/dev/null | cut -d' ' -f1)"
HAVE_HASH="$(cat "$STAMP" 2>/dev/null || true)"

if [ "$WANT_HASH" != "$HAVE_HASH" ] \
   || ! "$VENV_PY" -c 'import tensorflow, tf_keras, fastapi, uvicorn, PIL' >/dev/null 2>&1; then
  info "Installing Python packages. TensorFlow is a large download,"
  info "so the first run can take several minutes. Please wait."
  "$VENV_PY" -m pip install --upgrade pip --quiet >/dev/null 2>&1
  if ! "$VENV_PY" -m pip install -r "$ROOT/backend/requirements.txt"; then
    die "Installing the Python packages failed." \
        "Run this to see the full error:" \
        "  backend/.venv/bin/pip install -r backend/requirements.txt"
  fi
  printf "%s" "$WANT_HASH" > "$STAMP"
  ok "Python packages installed"
else
  ok "Python packages already installed"
fi

# --- 4. Web packages -------------------------------------------------------
step "Checking web packages"

if [ ! -d "$ROOT/web/node_modules" ] \
   || [ "$ROOT/web/package-lock.json" -nt "$ROOT/web/node_modules/.package-lock.json" ]; then
  info "Installing web packages..."
  if ! (cd "$ROOT/web" && npm install --no-audit --no-fund); then
    die "Installing the web packages failed." \
        "Run this to see the full error:" \
        "  npm --prefix web install"
  fi
  ok "Web packages installed"
else
  ok "Web packages already installed"
fi

# --- 5. Build --------------------------------------------------------------
step "Checking the build"

needs_build() {
  [ -f "$ROOT/web/.next/BUILD_ID" ] || return 0
  [ -n "$(find "$ROOT/web/app" "$ROOT/web/next.config.ts" "$ROOT/web/package.json" \
            -newer "$ROOT/web/.next/BUILD_ID" 2>/dev/null | head -n 1)" ]
}

if needs_build; then
  info "Building the app (about a minute)..."
  if ! (cd "$ROOT/web" && npm run build); then
    die "The web build failed." \
        "Run this to see the full error:" \
        "  npm --prefix web run build"
  fi
  ok "Build ready"
else
  ok "Build up to date"
fi

# --- 6. Model server -------------------------------------------------------
step "Starting the model server"

trap cleanup INT TERM HUP

if is_our_backend 8000; then
  BACKEND_PORT=8000
  ok "Reusing the model server already on port 8000"
else
  BACKEND_PORT="$(find_free_port 8000 8040)"
  [ -n "$BACKEND_PORT" ] || die "No free port between 8000 and 8040 for the model server."
  [ "$BACKEND_PORT" = "8000" ] || info "Port 8000 is taken, using $BACKEND_PORT instead."

  : > "$BACKEND_LOG"
  ( cd "$ROOT" && exec env PORT="$BACKEND_PORT" "$VENV_PY" backend/main.py >>"$BACKEND_LOG" 2>&1 ) &
  BACKEND_PID=$!

  info "Loading the model..."
  printf "    "
  READY=0
  i=0
  while [ "$i" -lt 150 ]; do
    if is_our_backend "$BACKEND_PORT"; then READY=1; break; fi
    if ! kill -0 "$BACKEND_PID" 2>/dev/null; then
      printf "\n"
      printf "%sThe model server stopped while starting. Last lines of logs/backend.log:%s\n\n" "$RED" "$RESET"
      tail -n 20 "$BACKEND_LOG"
      hold_open
      exit 1
    fi
    printf "."
    sleep 1
    i=$((i + 1))
  done
  printf "\n"
  [ "$READY" = "1" ] || die \
    "The model server did not become ready in time." \
    "See logs/backend.log for details."
  ok "Model server ready on port $BACKEND_PORT"
fi

# --- 7. Web app ------------------------------------------------------------
step "Starting the app"

WEB_PORT="$(find_free_port 3000 3040)"
[ -n "$WEB_PORT" ] || die "No free port between 3000 and 3040 for the app."
[ "$WEB_PORT" = "3000" ] || info "Port 3000 is taken, using $WEB_PORT instead."

: > "$WEB_LOG"
NEXT_BIN="$ROOT/web/node_modules/.bin/next"
[ -x "$NEXT_BIN" ] || die "The Next.js binary is missing from web/node_modules." \
    "Run 'npm --prefix web install' and try again."

( cd "$ROOT/web" && exec env INFERENCE_URL="http://127.0.0.1:$BACKEND_PORT" \
    "$NEXT_BIN" start --port "$WEB_PORT" >>"$WEB_LOG" 2>&1 ) &
WEB_PID=$!

printf "    "
UP=0
i=0
while [ "$i" -lt 60 ]; do
  if serves_our_app "$WEB_PORT"; then UP=1; break; fi
  if ! kill -0 "$WEB_PID" 2>/dev/null; then
    printf "\n"
    printf "%sThe app stopped while starting. Last lines of logs/web.log:%s\n\n" "$RED" "$RESET"
    tail -n 20 "$WEB_LOG"
    hold_open
    exit 1
  fi
  printf "."
  sleep 1
  i=$((i + 1))
done
printf "\n"
[ "$UP" = "1" ] || die "The app did not start in time." "See logs/web.log for details."

APP_URL="http://localhost:$WEB_PORT"
printf "%s" "$WEB_PORT" > "$LOCK"
ok "App ready"

# --- 8. Open it ------------------------------------------------------------
open_browser "$APP_URL"

printf "\n%s%sDistress watch is running.%s\n" "$GREEN" "$BOLD" "$RESET"
printf "   %s\n" "$APP_URL"
printf "\n%sClick Start monitoring in the browser, then allow the camera.%s\n" "$DIM" "$RESET"
printf "%sKeep this window open while you use the app.%s\n" "$DIM" "$RESET"
printf "%sPress Ctrl-C, or close this window, to stop everything.%s\n\n" "$DIM" "$RESET"

trap cleanup EXIT
wait
