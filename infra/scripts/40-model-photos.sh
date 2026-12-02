#!/usr/bin/env bash
# Uploads the two model photos the pre-sign-in "Dressing a model" try-on uses.
# Defaults are the full-length sample photos from the v11 design (placeholders); pass your own:
#   ENV=dev [MEN=path.jpg] [WOMEN=path.jpg] ./40-model-photos.sh
# Needs: az login, and "Storage Blob Data Contributor" on the environment's storage account.
set -euo pipefail
# shellcheck disable=SC1091
_LOCAL_ENV="$(cd "$(dirname "$0")/.." && pwd)/local.env"; [ -f "$_LOCAL_ENV" ] && set -a && . "$_LOCAL_ENV" && set +a
ENV=${ENV:?set ENV to dev or beta}
RG=rg-stylist-$ENV
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
MEN=${MEN:-$ROOT/apps/mobile/assets/img/md.jpg}
WOMEN=${WOMEN:-$ROOT/apps/mobile/assets/img/dlean.jpg}
SA=$(az storage account list -g "$RG" --query "[0].name" -o tsv)
[ -n "$SA" ] || { echo "No storage account in $RG"; exit 1; }
for pair in "men:$MEN" "women:$WOMEN"; do
  who=${pair%%:*}; file=${pair#*:}
  [ -f "$file" ] || { echo "Missing $file"; exit 1; }
  # JPEG only, under 2 MB (the try-on refuses larger photos).
  head -c 3 "$file" | od -An -tx1 | grep -q "ff d8 ff" || { echo "$file is not a JPEG"; exit 1; }
  [ "$(stat -c %s "$file")" -lt 2097152 ] || { echo "$file is over 2 MB"; exit 1; }
  az storage blob upload --auth-mode login --account-name "$SA" --container-name products \
    --name "models/$who.jpg" --file "$file" --content-type image/jpeg --overwrite -o none
  echo "uploaded products/models/$who.jpg <- $file"
done
