#!/usr/bin/env bash
# Removes one environment completely. Shared resources (ACR, Foundry) are untouched,
# but the role assignments this project added to them are removed first.
# Usage: ENV=dev ./90-teardown.sh --yes
set -euo pipefail
# Account-specific names (subscription, owner email, registry, Foundry): infra/local.env, not in git.
# shellcheck disable=SC1091
_LOCAL_ENV="$(cd "$(dirname "$0")/.." && pwd)/local.env"; [ -f "$_LOCAL_ENV" ] && set -a && . "$_LOCAL_ENV" && set +a
ENV=${ENV:?set ENV}
RG=rg-stylist-$ENV
[ "${1:-}" = "--yes" ] || { echo "Refusing without --yes"; exit 1; }
PID=$(az identity show -g $RG -n stylist-$ENV-id --query principalId -o tsv 2>/dev/null || true)
if [ -n "$PID" ]; then
  az role assignment delete --assignee-object-id "$PID" --scope "$(az acr show -n "$ACR_NAME" --query id -o tsv)" || true
  az role assignment delete --assignee-object-id "$PID" --scope "$(az cognitiveservices account show -g "$FOUNDRY_RESOURCE_GROUP" -n "$FOUNDRY_NAME" --query id -o tsv)" || true
fi
az group delete -n "$RG" --yes --no-wait
echo "Deletion started for $RG. Check: az group show -n $RG"
