#!/usr/bin/env bash
# Downloads one try-on trace (photos, renders and trace.json) from Blob Storage for review.
# The trace ID is in the app's try-on response, in PostHog ($ai_trace_id) and in the API logs.
# Needs `az login` with read access to the storage account (Storage Blob Data Reader).
#   ENV=dev scripts/trace.sh <trace id> [output folder]
set -euo pipefail
ID=${1:?usage: scripts/trace.sh <trace id> [output folder]}
[[ "$ID" =~ ^[0-9a-f-]{36}$ ]] || { echo "Not a trace ID: $ID" >&2; exit 1; }
ENV=${ENV:-dev}
OUT=${2:-./traces/$ID}
ACCOUNT=$(az containerapp show -g "rg-stylist-$ENV" -n "stylist-$ENV-api" \
  --query "properties.template.containers[0].env[?name=='STORAGE_ACCOUNT'].value | [0]" -o tsv)
mkdir -p "$OUT"
az storage blob download-batch --auth-mode login --account-name "$ACCOUNT" -s traces -d "$OUT" \
  --pattern "$ID/*" --only-show-errors >/dev/null
echo "Saved to $OUT/$ID:"
ls -1 "$OUT/$ID"
