#!/usr/bin/env bash
# Grant the deploy service principal what the analytics repo's prod deploy needs, and let people
# read what it builds (decision 70; docs/deploy.md, step 11).
#
#   deploy principal, prod schema: USE_SCHEMA, SELECT, CREATE_TABLE, CREATE_MATERIALIZED_VIEW
#   each reader,      prod schema: USE_SCHEMA, SELECT
#
# The grain_models pipeline runs as the deploy principal, so it owns every table it creates, and no
# one else can read a new model until they are granted. A grant on the schema covers every table in
# it, new ones included, so readers are granted once here instead of per model.
#
# Run it once, as a user who can grant on the prod schema (its owner, the catalog owner or a
# workspace admin). It only adds privileges. It refuses the Grain app's own principal: the agents
# must never write to prod. Safe to run again.
#
# Usage: bundle/scripts/grant-deploy.sh <deploy-sp-application-id> [prod-catalog.schema] [reader...]
#   prod default: workspace.dental_claims
#   readers: users or groups, such as "account users" or your team's group; default: you
set -euo pipefail

deploy_sp=${1:?usage: grant-deploy.sh <deploy-sp-application-id> [prod-catalog.schema] [reader...]}
prod_schema=${2:-workspace.dental_claims}
shift $(($# < 2 ? $# : 2))
readers=("$@")
if [ ${#readers[@]} -eq 0 ]; then
  readers=("$(databricks current-user me --output json | jq -r '.userName')")
fi

app_sp=$(databricks apps get "${GRAIN_APP:-grain}" --output json 2>/dev/null | jq -r '.service_principal_client_id // empty' || true)
if [ -n "$app_sp" ] && [ "$app_sp" = "$deploy_sp" ]; then
  echo "grant-deploy: $deploy_sp is the Grain app's principal. The agents must never write to prod; use the deploy principal." >&2
  exit 1
fi

grant() { # principal securable-type full-name privilege...
  local who=$1 type=$2 name=$3
  shift 3
  local add
  add=$(printf '%s\n' "$@" | jq -R . | jq -sc .)
  databricks api patch "/api/2.1/unity-catalog/permissions/$type/$name" \
    --json "$(jq -nc --arg p "$who" --argjson a "$add" '{changes: [{principal: $p, add: $a}]}')" >/dev/null
  echo "grant-deploy: $who: $type $name: $*"
}

grant "$deploy_sp" catalog "${prod_schema%%.*}" USE_CATALOG
grant "$deploy_sp" schema "$prod_schema" USE_SCHEMA SELECT CREATE_TABLE CREATE_MATERIALIZED_VIEW
for reader in "${readers[@]}"; do
  grant "$reader" catalog "${prod_schema%%.*}" USE_CATALOG
  grant "$reader" schema "$prod_schema" USE_SCHEMA SELECT
done
echo "grant-deploy: done. Merges to the analytics repo's main branch now deploy to $prod_schema."
