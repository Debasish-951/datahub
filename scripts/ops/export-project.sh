#!/usr/bin/env bash
# One-command, strictly project-scoped backup export for a single customer.
#
# Exports ONLY one root project's subtree (assets, attributes, alarm rules,
# alarms, alarm history, 15m/1h rollups, and raw telemetry) into a compressed
# tarball with SHA-256 checksums. Never includes users, API keys, credentials,
# or any other customer's data.
#
# Usage:
#   DATABASE_URL="postgres://..." ./scripts/ops/export-project.sh <project-uuid> [output-dir]
#
# Optional date window (UTC ISO timestamps):
#   FROM="2026-01-01T00:00:00Z" TO="2026-12-31T23:59:59Z" \
#     DATABASE_URL="postgres://..." ./scripts/ops/export-project.sh <project-uuid>

set -euo pipefail

PROJECT_ID="${1:-}"
OUT_DIR="${2:-.}"
FROM="${FROM:-}"
TO="${TO:-}"

if [[ -z "$PROJECT_ID" ]]; then
  echo "Usage: DATABASE_URL=... $0 <project-uuid> [output-dir]" >&2
  exit 1
fi

if ! [[ "$PROJECT_ID" =~ ^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$ ]]; then
  echo "Error: project-uuid must be a valid UUID." >&2
  exit 1
fi

if [[ -z "${DATABASE_URL:-}" ]]; then
  echo "Error: DATABASE_URL is not set." >&2
  exit 1
fi

command -v psql >/dev/null 2>&1 || { echo "Error: psql is required but not installed." >&2; exit 1; }
command -v gzip >/dev/null 2>&1 || { echo "Error: gzip is required but not installed." >&2; exit 1; }
command -v tar  >/dev/null 2>&1 || { echo "Error: tar is required but not installed." >&2; exit 1; }
command -v node >/dev/null 2>&1 || { echo "Error: node is required but not installed." >&2; exit 1; }
umask 077

# Verify the UUID is a root project (parent_id IS NULL).
PROJECT_NAME=$(psql "$DATABASE_URL" -At -v ON_ERROR_STOP=1 \
  -v pid="$PROJECT_ID" \
  -c "SELECT name FROM assets WHERE id = :'pid'::uuid AND parent_id IS NULL;" )

if [[ -z "$PROJECT_NAME" ]]; then
  echo "Error: project $PROJECT_ID not found (must be a root asset with parent_id IS NULL)." >&2
  exit 1
fi

SAFE_SLUG=$(printf '%s' "$PROJECT_NAME" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g; s/^-+|-+$//g' | cut -c1-48)
SAFE_SLUG="${SAFE_SLUG:-project}"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p "$OUT_DIR"
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

SUBTREE_CTE="WITH RECURSIVE tree AS (
  SELECT id, ARRAY[id] AS path FROM assets WHERE id = '$PROJECT_ID'::uuid
  UNION ALL
  SELECT a.id, t.path || a.id FROM assets a JOIN tree t ON a.parent_id = t.id WHERE NOT a.id = ANY(t.path)
)"

TIME_FILTER=""
BUCKET_FILTER=""
ISO_RE='^[0-9]{4}-[0-9]{2}-[0-9]{2}([T ][0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})?)?$'
if [[ -n "$FROM" ]]; then
  if ! [[ "$FROM" =~ $ISO_RE ]]; then
    echo "Error: FROM must be an ISO-8601 date/timestamp." >&2
    exit 1
  fi
  TIME_FILTER+=" AND \"timestamp\" >= '$FROM'::timestamptz"
  BUCKET_FILTER+=" AND bucket >= '$FROM'::timestamptz"
fi
if [[ -n "$TO" ]]; then
  if ! [[ "$TO" =~ $ISO_RE ]]; then
    echo "Error: TO must be an ISO-8601 date/timestamp." >&2
    exit 1
  fi
  TIME_FILTER+=" AND \"timestamp\" <= '$TO'::timestamptz"
  BUCKET_FILTER+=" AND bucket <= '$TO'::timestamptz"
fi

echo "Exporting project: $PROJECT_NAME ($PROJECT_ID)"

export_csv_gz() {
  local name="$1"
  local query="$2"
  echo "  -> ${name}.csv.gz"
  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "\\copy ($query) TO STDOUT WITH (FORMAT csv, HEADER true)" \
    | gzip -6 > "$WORK/${name}.csv.gz"
}

export_csv_gz "assets" \
  "$SUBTREE_CTE SELECT a.* FROM assets a JOIN tree t ON t.id = a.id ORDER BY a.created_at ASC"

export_csv_gz "attributes" \
  "$SUBTREE_CTE SELECT at.* FROM attributes at JOIN tree t ON t.id = at.asset_id ORDER BY at.asset_id, at.name"

export_csv_gz "alarm_rules" \
  "$SUBTREE_CTE SELECT r.* FROM alarm_rules r JOIN tree t ON t.id = r.asset_id ORDER BY r.created_at ASC"

export_csv_gz "alarms" \
  "$SUBTREE_CTE SELECT al.* FROM alarms al JOIN tree t ON t.id = al.asset_id ORDER BY al.triggered_at DESC"

export_csv_gz "alarm_history" \
  "$SUBTREE_CTE SELECT ah.* FROM alarm_history ah JOIN tree t ON t.id = ah.asset_id ORDER BY ah.triggered_at DESC"

export_csv_gz "telemetry_rollups_1h" \
  "$SUBTREE_CTE SELECT r.* FROM telemetry_rollups r JOIN tree t ON t.id = r.asset_id WHERE true $BUCKET_FILTER ORDER BY r.bucket ASC, r.asset_id ASC, r.metric ASC"

export_csv_gz "telemetry_rollups_15m" \
  "$SUBTREE_CTE SELECT r.* FROM telemetry_rollups_15m r JOIN tree t ON t.id = r.asset_id WHERE true $BUCKET_FILTER ORDER BY r.bucket ASC, r.asset_id ASC, r.metric ASC"

export_csv_gz "telemetry_raw" \
  "$SUBTREE_CTE SELECT tel.* FROM telemetry tel JOIN tree t ON t.id = tel.asset_id WHERE true $TIME_FILTER ORDER BY tel.\"timestamp\" ASC, tel.id ASC"

cat > "$WORK/manifest.json" <<EOF
{
  "format": "datahub-project-sql-export-v1",
  "projectId": "$PROJECT_ID",
  "projectName": $(printf '%s' "$PROJECT_NAME" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.stringify(s)))'),
  "exportedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "from": $(if [[ -n "$FROM" ]]; then printf '"%s"' "$FROM"; else printf 'null'; fi),
  "to": $(if [[ -n "$TO" ]]; then printf '"%s"' "$TO"; else printf 'null'; fi)
}
EOF

(cd "$WORK" && (command -v sha256sum >/dev/null 2>&1 && sha256sum *.gz manifest.json || shasum -a 256 *.gz manifest.json) > SHA256SUMS)

OUT_FILE="$OUT_DIR/project-${SAFE_SLUG}-${STAMP}.tar.gz"
TMP_OUT="${OUT_FILE}.partial"
tar -czf "$TMP_OUT" -C "$WORK" .
mv "$TMP_OUT" "$OUT_FILE"
echo "Done: $OUT_FILE"
