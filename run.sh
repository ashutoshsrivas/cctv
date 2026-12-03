#!/usr/bin/env bash
# Starts the Python inference server and the Next.js app together.
# Stop both with Ctrl-C.
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -x backend/.venv/bin/python ]; then
  echo "Python environment missing. Create it with:"
  echo "  python3.13 -m venv backend/.venv"
  echo "  backend/.venv/bin/pip install -r backend/requirements.txt"
  exit 1
fi

backend/.venv/bin/python backend/main.py &
BACKEND_PID=$!
trap 'kill $BACKEND_PID 2>/dev/null || true' EXIT INT TERM

echo "Waiting for the model to load..."
for _ in $(seq 1 90); do
  if curl -fsS --max-time 2 http://127.0.0.1:8000/health 2>/dev/null | grep -q '"ready":true'; then
    echo "Model ready."
    break
  fi
  sleep 1
done

npm --prefix web run dev
