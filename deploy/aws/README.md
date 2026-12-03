# Deploying CDR Purifier on AWS

Target layout: one **EC2** instance running the app + Caddy (HTTPS) in Docker, and an **RDS PostgreSQL 16**
database in the same VPC. The app is a single long-running process (live feed and source runners live in
memory), so run exactly **one** app container.

```
 browser / dialer ──HTTPS──▶ EC2 (Caddy :443 ─▶ app :3000) ──5432──▶ RDS PostgreSQL
                                      └──3306 (read-only)──▶ Vicidial MySQL
```

Approximate size and cost (us-east-1 list prices, check current pricing):

| Piece | Suggested | Approx. / month |
| --- | --- | --- |
| EC2 | t3.small (2 vCPU, 2 GB), 30 GB gp3 | ~$17 |
| RDS | db.t4g.micro, PostgreSQL 16, 20 GB gp3, 7-day backups | ~$15 |
| Elastic IP, data transfer | | ~$4 |

Lightsail also works for the app server, but RDS then needs VPC peering; EC2 + RDS in one VPC is simpler.

## 1. Database (RDS)

1. RDS → Create database → PostgreSQL 16, template *Production* or *Dev/Test*, `db.t4g.micro`.
2. Storage 20 GB gp3, enable storage autoscaling.
3. **Public access: No.** VPC security group: new, `cdr-db`.
4. Backups: retention 7+ days. Enable deletion protection. Encryption on (default).
5. Initial database name: `cdr`. Save the master user and password in a password manager.

## 2. Server (EC2)

1. EC2 → Launch instance → Amazon Linux 2023, `t3.small`, 30 GB gp3, same VPC as RDS.
2. Security group `cdr-app`:
   - 443 and 80 from the IPs that will use the dashboard (office / VPN). Use `0.0.0.0/0` only if remote agents need it.
   - 22 from your own IP only (or use SSM Session Manager and open nothing).
   - Optional tcp/udp listener ports from your dialer IPs only.
3. Edit `cdr-db`: allow 5432 **from security group `cdr-app`** only.
4. Allocate an Elastic IP and attach it. Point your domain's A record (e.g. `cdr.example.com`) at it.
5. On the Vicidial server firewall / MySQL, allow 3306 from the Elastic IP only, and create the read-only user:

   ```sql
   CREATE USER 'cdr_reader'@'<elastic ip>' IDENTIFIED BY '<strong password>';
   GRANT SELECT ON asterisk.vicidial_log TO 'cdr_reader'@'<elastic ip>';
   GRANT SELECT ON asterisk.vicidial_closer_log TO 'cdr_reader'@'<elastic ip>';
   ```

## 3. Install

Merge PR #1 into `main` first; the server deploys `main`.

SSH (or SSM) into the instance. The repository is private, so give the server a read-only deploy key:

```bash
sudo dnf install -y git || sudo apt-get install -y git
ssh-keygen -t ed25519 -N "" -f ~/.ssh/cdr_deploy -C "cdr-server"
cat ~/.ssh/cdr_deploy.pub
```

On GitHub: repository → Settings → Deploy keys → Add deploy key → paste the key, leave "Allow write access" off. Then:

```bash
sudo mkdir -p /opt/cdr && sudo chown "$USER" /opt/cdr
GIT_SSH_COMMAND="ssh -i ~/.ssh/cdr_deploy -o StrictHostKeyChecking=accept-new" \
  git clone git@github.com:muneeb819/CDR-Purifier.git /opt/cdr/app
git -C /opt/cdr/app config core.sshCommand "ssh -i ~/.ssh/cdr_deploy"
sudo bash /opt/cdr/app/deploy/aws/bootstrap.sh     # installs Docker + Compose
cd /opt/cdr/app
cp deploy/aws/env.production.example .env
nano .env                         # fill in DATABASE_URL, ADMIN_*, DOMAIN, allow-lists
sudo docker compose up -d --build
sudo docker compose logs -f app   # wait for "Ready", then open https://<your domain>
```

`DOMAIN` must already point at the Elastic IP so Caddy can get the HTTPS certificate. No domain yet? Use
`DOMAIN=<elastic-ip-with-dashes>.sslip.io` (e.g. `3-91-10-20.sslip.io`): a free hostname that resolves to your IP
and still gets a real certificate.

Quick checks after the first start:

```bash
curl -s https://<domain>/api/health          # {"ok":true}
sudo docker compose ps                        # app "healthy", caddy "running"
sudo docker compose logs app | grep -E "migrations applied|created first admin"
```

Troubleshooting:

| Symptom | Fix |
| --- | --- |
| `{"ok":false}` / app restarting | `DATABASE_URL` wrong, or `cdr-db` security group does not allow 5432 from `cdr-app` |
| Browser certificate error | DNS not pointing at the Elastic IP yet, or ports 80/443 closed; check `docker compose logs caddy` |
| Can't sign in | Admin is only created when the users table is empty; check `ADMIN_EMAIL`/`ADMIN_PASSWORD` (12+ chars) and the app log |
| Vicidial source error "private address" | Add the Vicidial IP to `CDR_SOURCE_ALLOW_HOSTS`, then `docker compose up -d` |

Sign in with `ADMIN_EMAIL` / `ADMIN_PASSWORD`, change the password, then remove `ADMIN_PASSWORD` from `.env`.

## 4. Connect Vicidial

Sources tab → start a `vicidial` source:

```json
{ "host": "10.0.0.5", "port": "3306", "user": "cdr_reader", "database": "asterisk",
  "tables": "outbound,inbound", "interval": "30", "start_from": "2026-11-01" }
```

Put the password in `.env` as `CDR_VICIDIAL_DB_PASSWORD` (it is never shown back in the UI), and add the
Vicidial host to `CDR_SOURCE_ALLOW_HOSTS`. Custom campaign statuses go under Access → Custom Vicidial statuses.

## 5. Updates

```bash
cd /opt/cdr/app && sudo bash deploy/update.sh
```

Takes an RDS snapshot reminder, pulls `main`, rebuilds, and restarts. Migrations run automatically on start.

## 6. Backups and monitoring

- **Database:** RDS automated backups (point-in-time restore). Take a manual snapshot before big updates.
- **Files** (`/app/data`: reports, scrubbed lists): `deploy/backup-data.sh` syncs the Docker volume to S3;
  run it nightly from cron with an instance role that can write to the bucket.
- **Health:** `GET /api/health` returns 200 when the app and database are up. Add a Route 53 health check
  or an external uptime monitor on `https://<domain>/api/health` with an email alert.
- **Logs:** `docker compose logs app`. Rotated at 5 × 20 MB.
