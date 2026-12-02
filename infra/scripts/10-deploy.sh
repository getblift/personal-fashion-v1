#!/usr/bin/env bash
# Step 1-3: preview, then deploy the Bicep template. Secrets come from the shell, never from files.
# Usage: ENV=dev [LLM_API_KEY=... only with llmProvider=openrouter] [PG_ADMIN_PASSWORD=...] [TRY_ACCESS_CODE=...] [POSTHOG_API_KEY=...] [VISION_TAG=<git sha>] [IMAGE_TAG=<git sha>] ./10-deploy.sh [--apply]
#        ENV=beta PG_ADMIN_PASSWORD=... ./10-deploy.sh [--apply]
set -euo pipefail
# Account-specific names (subscription, owner email, registry, Foundry): infra/local.env, not in git.
# shellcheck disable=SC1091
_LOCAL_ENV="$(cd "$(dirname "$0")/.." && pwd)/local.env"; [ -f "$_LOCAL_ENV" ] && set -a && . "$_LOCAL_ENV" && set +a
ENV=${ENV:?set ENV to dev or beta}
RG=rg-stylist-$ENV
HERE=$(cd "$(dirname "$0")/../bicep" && pwd)
NAME=stylist-$ENV-$(date +%Y%m%d%H%M)

# LLM_PROVIDER: azure (default: managed identity, no key) or openrouter (needs LLM_API_KEY).
PARAMS=(-p "$HERE/$ENV.bicepparam" -p llmProvider="${LLM_PROVIDER:-azure}" -p llmApiKey="${LLM_API_KEY:-}" -p databaseUrl="${DATABASE_URL:-}" -p tryAccessCode="${TRY_ACCESS_CODE:-}" -p posthogApiKey="${POSTHOG_API_KEY:-}")
# Azure Postgres (createPostgres in the parameter file): the admin password comes from
# PG_ADMIN_PASSWORD or the local secrets folder. If it is ever lost, reset it on the server
# (az postgres flexible-server update --admin-password) and redeploy.
if grep -q "^param createPostgres = true" "$HERE/$ENV.bicepparam"; then
  PG_ADMIN_PASSWORD=${PG_ADMIN_PASSWORD:-$(cat "${SECRETS_DIR:-/root/.stylist-secrets}/pg-admin-password-$ENV" 2>/dev/null || true)}
  PARAMS+=(-p pgAdminPassword="${PG_ADMIN_PASSWORD:?set PG_ADMIN_PASSWORD or save it in the secrets folder as pg-admin-password-$ENV}")
fi
# Images: IMAGE_TAG if given; otherwise keep whatever our registry image is live now, so an
# infrastructure-only change never puts the placeholder image back.
REG=${ACR_NAME:?set ACR_NAME in infra/local.env}.azurecr.io
if [ -z "${IMAGE_TAG:-}" ]; then
  # Any failure to read the live state stops the script: a network blip must never downgrade the API.
  if ! LIVE=$(az containerapp list -g "$RG" --query "[?name=='stylist-$ENV-api'].properties.template.containers[0].image | [0]" -o tsv); then
    echo "Could not read the live API image. Re-run, or set IMAGE_TAG explicitly." >&2
    exit 1
  fi
  case "$LIVE" in
    "$REG/stylist-api:"*) IMAGE_TAG=${LIVE##*:}; echo "[1.0] keeping live image tag $IMAGE_TAG" ;;
    "") echo "[1.0] API not created yet; using the template's placeholder image" ;;
    *) echo "Live API image is '$LIVE' (not ours). Set IMAGE_TAG explicitly." >&2; exit 1 ;;
  esac
fi
# Identity-lock sidecar: VISION_TAG if given, otherwise keep the live sidecar image (if any).
if [ -n "${VISION_TAG:-}" ]; then
  PARAMS+=(-p visionImage="$REG/stylist-vision:$VISION_TAG")
else
  LIVE_VISION=$(az containerapp show -g "$RG" -n "stylist-$ENV-api" --query "properties.template.containers[?name=='vision'].image | [0]" -o tsv 2>/dev/null || true)
  [ -n "$LIVE_VISION" ] && PARAMS+=(-p visionImage="$LIVE_VISION") && echo "[1.0] keeping live vision image $LIVE_VISION"
fi
if [ -n "${IMAGE_TAG:-}" ]; then
  PARAMS+=(-p apiImage="$REG/stylist-api:$IMAGE_TAG" -p workerImage="$REG/stylist-worker:$IMAGE_TAG")
fi

echo "[1.1] offline compile"
az bicep build -f "$HERE/main.bicep" --stdout > /dev/null

echo "[1.2] preview (what-if): shows creates/changes, applies nothing"
az deployment group what-if -g "$RG" -n "$NAME" -f "$HERE/main.bicep" "${PARAMS[@]}" --result-format FullResourcePayloads

if [ "${1:-}" != "--apply" ]; then
  echo "Preview only. Re-run with --apply after reviewing."
  exit 0
fi

echo "[1.3] deploy"
az deployment group create -g "$RG" -n "$NAME" -f "$HERE/main.bicep" "${PARAMS[@]}" \
  --query "properties.{state:provisioningState, outputs:outputs}" -o json

echo "[1.4] new API revision, so changed secrets (database address, keys) take effect"
# Container Apps reads secrets when a revision starts; a deploy that only changes a secret keeps the
# old value in the running revision (seen 1 Dec 2026: the new database read as "not_configured").
az containerapp update -g "$RG" -n "stylist-$ENV-api" --revision-suffix "d$(date +%m%d%H%M)" -o none
