#!/usr/bin/env bash
# One-time adoption of resources created before this bundle existed (by the S2 spike bundle).
# For each bundle resource that this bundle's state does not yet track, bind it to the
# existing workspace resource with the same name, if there is one. Safe to run on every deploy:
# it does nothing once the resources are bound, and nothing in a fresh workspace.
set -euo pipefail
cd "$(dirname "$0")/.."

summary=$(databricks bundle summary --output json)
tracked() { jq -e --arg t "$1" --arg k "$2" '.resources[$t][$k].id // empty' <<<"$summary" >/dev/null; }

adopt() { # bundle-type key remote-id existence-check-command...
  local type=$1 key=$2 id=$3
  shift 3
  if tracked "$type" "$key"; then
    echo "adopt: $type.$key already tracked"
  elif "$@" >/dev/null 2>&1; then
    echo "adopt: binding $type.$key to existing $id"
    databricks bundle deployment bind "$key" "$id" --auto-approve
  else
    echo "adopt: no existing $id; the deploy will create it"
  fi
}

adopt postgres_projects grain_db projects/grain databricks postgres get-project projects/grain
adopt apps grain_app grain databricks apps get grain
