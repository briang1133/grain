#!/usr/bin/env bash
# Grant the Grain app's service principal what its agents need in Unity Catalog, and nothing more
# (issue #24; CLAUDE.md: "Enforce this with grants, not only with application code").
#
#   dev catalog:  USE_CATALOG, CREATE_SCHEMA  (agents create and own one schema per issue)
#   prod schema:  USE_SCHEMA, SELECT          (agents read prod; they never write to it)
#
# Run it once after the first deploy, as a user who can grant on both (a workspace admin or the
# catalog owner). It only adds privileges; it reports, and does not remove, any write privilege
# the principal already holds on prod. Safe to run again.
#
# Usage: bundle/scripts/grant-app.sh [app-name] [dev-catalog] [prod-catalog.schema]
#   defaults: grain workspace workspace.dental_claims (the dev and prod in .grain/grain.yml)
set -euo pipefail

app=${1:-grain}
dev_catalog=${2:-workspace}
prod_schema=${3:-workspace.dental_claims}

sp=$(databricks apps get "$app" --output json | jq -r '.service_principal_client_id // empty')
[ -n "$sp" ] || { echo "grant-app: app $app has no service principal yet; deploy it first." >&2; exit 1; }
echo "grant-app: app $app runs as $sp"

grant() { # securable-type full-name privilege...
  local type=$1 name=$2
  shift 2
  local add
  add=$(printf '%s\n' "$@" | jq -R . | jq -sc .)
  databricks api patch "/api/2.1/unity-catalog/permissions/$type/$name" \
    --json "{\"changes\":[{\"principal\":\"$sp\",\"add\":$add}]}" >/dev/null
  echo "grant-app: $type $name: $*"
}

grant catalog "$dev_catalog" USE_CATALOG CREATE_SCHEMA
grant catalog "${prod_schema%%.*}" USE_CATALOG
grant schema "$prod_schema" USE_SCHEMA SELECT

writes=$(databricks api get "/api/2.1/unity-catalog/permissions/schema/$prod_schema" --output json |
  jq -r --arg sp "$sp" '.privilege_assignments[]? | select(.principal == $sp) | .privileges[]?
    | select(. != "USE_SCHEMA" and . != "SELECT" and . != "EXECUTE" and . != "READ_VOLUME")')
if [ -n "$writes" ]; then
  echo "grant-app: WARNING: $sp holds more than read access on $prod_schema: $(echo $writes). Revoke it." >&2
  exit 2
fi
echo "grant-app: done. The smoke agent checks these from inside a job run."
