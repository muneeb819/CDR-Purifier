#!/usr/bin/env bash
# Copy the app's data volume (reports, scrubbed lists) to S3. Usage: backup-data.sh s3://bucket/prefix
set -euo pipefail
dest=${1:?usage: backup-data.sh s3://bucket/prefix}
vol=$(docker volume ls --format '{{.Name}}' | grep -E '_appdata$' | head -1)
src=$(docker volume inspect "$vol" --format '{{.Mountpoint}}')
aws s3 sync "$src" "$dest/$(date +%F)/" --only-show-errors
echo "backed up $src to $dest/$(date +%F)/"
