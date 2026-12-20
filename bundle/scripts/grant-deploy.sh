#!/usr/bin/env bash
# Grant the deploy service principal what the analytics repo's prod deploy needs, and let people
# read what it builds (decisions 70 and 82; docs/deploy.md, step 11).
#
#   deploy principal, prod schema: USE_SCHEMA, SELECT, CREATE_TABLE, CREATE_MATERIALIZED_VIEW
#   each reader group, prod schema: USE_SCHEMA, SELECT
#   deploy principal, SQL warehouse: CAN_USE, when WAREHOUSE is set (name or id), so the deploy can
#                     register metric views in prod (M3)
#
# The grain_models pipeline runs as the deploy principal, so it owns every table it creates, and no
# one else can read a new model until they are granted. A grant on the schema covers every table in
# it, new ones included, so reader groups are granted once here instead of per model. People get
# access through groups only, never one by one (decision 82): add them to a reader group.
#
# Run it once, as a user who can grant on the prod schema (its owner, the catalog owner or a
# workspace admin). It only adds privileges. It refuses the Grain app's own principal: the agents
# must never write to prod. Safe to run again.
#
# Usage: bundle/scripts/grant-deploy.sh <deploy-sp-application-id> <prod-catalog.schema> <reader-group>...
#   reader groups: one or more groups, such as your team's group; never a user or service principal
#   WAREHOUSE: the SQL warehouse in .grain/grain.yml (analytical.warehouse), by name or id
set -euo pipefail

usage="usage: grant-deploy.sh <deploy-sp-application-id> <prod-catalog.schema> <reader-group>..."
deploy_sp=${1:?$usage}
prod_schema=${2:?$usage}
shift 2
reader_groups=("$@")
if [ ${#reader_groups[@]} -eq 0 ]; then
  echo "grant-deploy: name at least one reader group. $usage" >&2
  exit 1
fi
uuid='^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
for group in "${reader_groups[@]}"; do
  if [[ "$group" == *@* || "$group" =~ $uuid ]]; then
    echo "grant-deploy: \"$group\" is a user or service principal. Grant to groups only: add people to a group and name the group." >&2
    exit 1
  fi
done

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
if [ -n "${WAREHOUSE:-}" ]; then
  warehouse_id=$WAREHOUSE
  if [[ ! "$WAREHOUSE" =~ ^[0-9a-f]{16}$ ]]; then
    warehouse_id=$(databricks warehouses list --output json |
      jq -r --arg n "$WAREHOUSE" '[.[] | select((.name | ascii_downcase) == ($n | ascii_downcase)) | .id][0] // empty')
    [ -n "$warehouse_id" ] || { echo "grant-deploy: no SQL warehouse named \"$WAREHOUSE\"." >&2; exit 1; }
  fi
  # PATCH adds this principal's permission and keeps everyone else's.
  databricks api patch "/api/2.0/permissions/warehouses/$warehouse_id" \
    --json "$(jq -nc --arg p "$deploy_sp" '{access_control_list: [{service_principal_name: $p, permission_level: "CAN_USE"}]}')" >/dev/null
  echo "grant-deploy: $deploy_sp: warehouse $WAREHOUSE: CAN_USE"
fi
for group in "${reader_groups[@]}"; do
  grant "$group" catalog "${prod_schema%%.*}" USE_CATALOG
  grant "$group" schema "$prod_schema" USE_SCHEMA SELECT
done
echo "grant-deploy: done. Merges to the analytics repo's main branch now deploy to $prod_schema."
