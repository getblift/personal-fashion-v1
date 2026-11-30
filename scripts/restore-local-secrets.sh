#!/usr/bin/env bash
# Recreates /root/.stylist-secrets (used by the deploy commands) from the secrets already stored on
# the dev API container app, including the database address (the app holds the only other copy).
# Needs `az login` first. Prints no secret values.
#   ENV=dev scripts/restore-local-secrets.sh
set -euo pipefail
ENV=${ENV:-dev}
RG=rg-stylist-$ENV
APP=stylist-$ENV-api
DIR=${SECRETS_DIR:-/root/.stylist-secrets}

az account show >/dev/null 2>&1 || { echo "Run 'az login' first." >&2; exit 1; }
umask 077
mkdir -p "$DIR"

fetch() { # <azure secret name> <local file>
  local value
  value=$(az containerapp secret show -g "$RG" -n "$APP" --secret-name "$1" --query value -o tsv)
  if [ -z "$value" ] || [ "$value" = "unset" ]; then echo "Secret $1 is empty on $APP" >&2; exit 1; fi
  printf '%s' "$value" > "$DIR/$2"
  echo "wrote $DIR/$2 (${#value} characters)"
}

# Optional: present only after PostHog is set up. Missing is fine.
fetch_optional() {
  local value
  value=$(az containerapp secret show -g "$RG" -n "$APP" --secret-name "$1" --query value -o tsv 2>/dev/null || true)
  if [ -z "$value" ] || [ "$value" = "unset" ]; then echo "skipped $2 ($1 not set on $APP)"; return; fi
  printf '%s' "$value" > "$DIR/$2"
  echo "wrote $DIR/$2 (${#value} characters)"
}

fetch llm-api-key openrouter
fetch try-access-code try-code
fetch_optional posthog-api-key posthog
fetch_optional database-url database-url
