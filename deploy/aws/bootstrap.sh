#!/usr/bin/env bash
# One-time setup of an Amazon Linux 2023 or Ubuntu 22.04+ host for CDR Purifier.
set -euo pipefail

if command -v dnf >/dev/null; then
  dnf install -y docker git
  systemctl enable --now docker
  mkdir -p /usr/local/lib/docker/cli-plugins
  arch=$(uname -m)
  curl -fsSL "https://github.com/docker/compose/releases/download/v2.29.7/docker-compose-linux-${arch}" \
    -o /usr/local/lib/docker/cli-plugins/docker-compose
  chmod +x /usr/local/lib/docker/cli-plugins/docker-compose
elif command -v apt-get >/dev/null; then
  apt-get update
  apt-get install -y docker.io docker-compose-v2 git
  systemctl enable --now docker
else
  echo "Unsupported OS: install Docker and the Compose plugin manually." >&2
  exit 1
fi

mkdir -p /opt/cdr
docker compose version
echo "Docker is ready. Next: clone the repo into /opt/cdr/app (see deploy/aws/README.md)."
