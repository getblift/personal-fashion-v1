#!/usr/bin/env bash
# One-off: recreate the Container Apps environment without our own VNet, so Azure stops creating
# (and billing us for) a Standard load balancer and public IP. An environment's VNet setting can't
# be changed in place. Only for an environment without the private Azure Postgres (dev: Neon).
#
# What changes: the API's address (a new *.azurecontainerapps.io domain); a few minutes' downtime.
# What stays: images, secrets, storage, logs, identity, the Foundry deployments.
#
# Usage: ENV=dev [IMAGE_TAG=<git sha>] [LLM_PROVIDER=azure|openrouter] ./30-recreate-env.sh [--apply]
set -euo pipefail
ENV=${ENV:?set ENV to dev}
[ "$ENV" = "dev" ] || { echo "Only dev: beta keeps its VNet for the private Postgres." >&2; exit 1; }
RG=rg-stylist-$ENV
N=stylist-$ENV
HERE=$(cd "$(dirname "$0")" && pwd)

echo "[0] read what must survive from the live app"
API_IMAGE=$(az containerapp show -g "$RG" -n "$N-api" --query "properties.template.containers[?name=='api'].image | [0]" -o tsv)
VISION_IMAGE=$(az containerapp show -g "$RG" -n "$N-api" --query "properties.template.containers[?name=='vision'].image | [0]" -o tsv || true)
secret() { az containerapp secret show -g "$RG" -n "$N-api" --secret-name "$1" --query value -o tsv 2>/dev/null || true; }
export DATABASE_URL=${DATABASE_URL:-$(secret database-url)}
export TRY_ACCESS_CODE=${TRY_ACCESS_CODE:-$(secret try-access-code)}
export POSTHOG_API_KEY=${POSTHOG_API_KEY:-$(secret posthog-api-key)}
export LLM_API_KEY=${LLM_API_KEY:-$(secret llm-api-key)}
[ "$LLM_API_KEY" = "unset" ] && LLM_API_KEY=''
export IMAGE_TAG=${IMAGE_TAG:-${API_IMAGE##*:}}
[ -n "$VISION_IMAGE" ] && export VISION_TAG=${VISION_TAG:-${VISION_IMAGE##*:}}
echo "    api image tag $IMAGE_TAG, vision ${VISION_TAG:-none}, old address $(az containerapp show -g "$RG" -n "$N-api" --query properties.configuration.ingress.fqdn -o tsv)"
[ -n "$DATABASE_URL" ] || { echo "Could not read database-url; set DATABASE_URL." >&2; exit 1; }

if [ "${1:-}" != "--apply" ]; then
  echo "Preview only: would delete $N-api, the jobs and $N-env (and $N-vnet), then redeploy. Re-run with --apply."
  exit 0
fi

echo "[1] delete apps and jobs, then the environment (its load balancer and IP go with it)"
for j in $(az containerapp job list -g "$RG" --query "[].name" -o tsv); do az containerapp job delete -g "$RG" -n "$j" --yes; done
az containerapp delete -g "$RG" -n "$N-api" --yes
az containerapp env delete -g "$RG" -n "$N-env" --yes
az network vnet delete -g "$RG" -n "$N-vnet" 2>/dev/null || true

echo "[2] redeploy (no VNet: createPostgres is false in dev)"
"$HERE/10-deploy.sh" --apply

echo "[3] new address: https://$(az containerapp show -g "$RG" -n "$N-api" --query properties.configuration.ingress.fqdn -o tsv)"
echo "    load balancers left in the managed group: $(az network lb list -g "ME_${N}-env_${RG}_$(az group show -n "$RG" --query location -o tsv)" --query 'length(@)' -o tsv 2>/dev/null || echo 0)"
