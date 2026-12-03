#!/usr/bin/env bash
# Pull the latest main and restart. Run from the repo root on the server.
set -euo pipefail
echo "Reminder: take an RDS snapshot first if this update includes database changes (new files in drizzle/)."
git fetch origin main
git diff --stat HEAD origin/main -- drizzle/ || true
git merge --ff-only origin/main
sudo docker compose up -d --build app
sudo docker compose ps
