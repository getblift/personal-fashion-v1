#!/usr/bin/env bash
# Step 0: guardrails. No-cost actions only. Safe to re-run.
# Usage: ENV=dev ./00-guardrails.sh
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
# shellcheck disable=SC1091
[ -f "$HERE/../local.env" ] && set -a && . "$HERE/../local.env" && set +a
SUB=${AZURE_SUBSCRIPTION_ID:?set AZURE_SUBSCRIPTION_ID in infra/local.env}
ENV=${ENV:?set ENV to dev or beta}
RG=rg-stylist-$ENV
LOC=eastus2
OWNER=${OWNER_EMAIL:?set OWNER_EMAIL in infra/local.env}

echo "[0.1] select subscription"
az account set --subscription "$SUB"
az account show --query "{name:name, spendingLimit:id}" -o table

echo "[0.2] confirm spending limit is still On"
az rest --method get --url "https://management.azure.com/subscriptions/$SUB?api-version=2022-12-01" \
  --query "subscriptionPolicies.spendingLimit" -o tsv

echo "[0.3] register only the providers the MVP needs (free)"
for p in Microsoft.App Microsoft.OperationalInsights Microsoft.SignalRService Microsoft.Network Microsoft.ManagedIdentity Microsoft.Consumption; do
  az provider register -n "$p" --wait
  printf '  %-32s %s\n' "$p" "$(az provider show -n "$p" --query registrationState -o tsv)"
done
if [ "$ENV" != "dev" ]; then
  az provider register -n Microsoft.DBforPostgreSQL --wait
fi

echo "[0.4] resource group with cost tags"
az group create -n "$RG" -l "$LOC" --tags project=stylist env="$ENV" owner="$OWNER" -o table
