# TimescaleDB Setup Guide (Optional High-Scale Tier)

TimescaleDB runs **inside PostgreSQL** as an extension — no second database is required. Drizzle, SQL joins with `assets` / `alarms` / `users`, RBAC, and existing queries stay unchanged.

## When to Enable It
- **Wait** if you are running a small demo or < 500 telemetry points/sec (native PostgreSQL + `partition-telemetry` is sufficient).
- **Enable** when scaling toward **10+ pumps at 1-second frequency** (~1B rows/month uncompressed) or multi-year raw history.

## 1. Install TimescaleDB on PostgreSQL

### Option A: Docker (Recommended)
Swap your PostgreSQL image for the official TimescaleDB image matching your Postgres major version (e.g., PG 16):

```yaml
services:
  postgres:
    image: timescale/timescaledb:latest-pg16
    environment:
      POSTGRES_DB: datahub
      POSTGRES_USER: postgres
      POSTGRES_PASSWORD: <strong-password>
    ports:
      - "5432:5432"
    volumes:
      - pgdata:/var/lib/postgresql/data
```

### Option B: Ubuntu / Debian VM
```bash
sudo apt install -y gnupg postgresql-common apt-transport-https lsb-release wget
sudo sh -c "echo 'deb https://packagecloud.io/timescale/timescaledb/ubuntu/ $(lsb_release -c -s) main' > /etc/apt/sources.list.d/timescaledb.list"
wget --quiet -O - https://packagecloud.io/timescale/timescaledb/gpgkey | sudo gpg --dearmor -o /etc/apt/trusted.gpg.d/timescaledb.gpg
sudo apt update
sudo apt install -y timescaledb-2-postgresql-16
sudo timescaledb-tune --yes
sudo systemctl restart postgresql
```

### Option C: macOS (Homebrew)
```bash
brew tap timescale/tap
brew install timescaledb
timescaledb-tune --yes
brew services restart postgresql@16
```

## 2. Check Readiness (Safe, Read-Only)
```bash
pnpm --filter @workspace/db run enable-timescaledb
```
This checks the PostgreSQL version, whether `timescaledb` is available, `public.telemetry`'s size and primary key, and whether it is already partitioned or converted.

## 3. Convert `public.telemetry` to a Compressed Hypertable
1. **Take a full backup first** (`scripts/ops/nexus-backup.sh` or `pg_dump`).
2. Run migration `0003_project_id_and_timescale_prep.sql` and `pnpm --filter @workspace/db run backfill-project-id -- --yes` so `project_id` is populated.
3. Run:
```bash
pnpm --filter @workspace/db run enable-timescaledb -- --yes
```

Optional environment overrides:
- `TIMESCALE_CHUNK_INTERVAL="1 month"` (default)
- `TIMESCALE_COMPRESS_AFTER="7 days"` (default)

## 4. Verify
```sql
SELECT hypertable_name, num_chunks, compression_enabled
FROM timescaledb_information.hypertables
WHERE hypertable_name = 'telemetry';

SELECT * FROM pg_size_pretty(hypertable_size('public.telemetry'));
SELECT * FROM timescaledb_information.compression_settings WHERE hypertable_name = 'telemetry';
```

## Notes
- `public.telemetry` primary key changes from `(id)` to `(id, "timestamp")` (required by TimescaleDB hypertables).
- Existing API queries, dashboards, and `Data Management` tabs continue working without changes.
- Once enabled, do **not** run `partition-telemetry` on `public.telemetry` (TimescaleDB manages chunking directly).
