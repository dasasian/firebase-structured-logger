#!/usr/bin/env bash
# Deploy the Go Cloud Run smoke service from the working tree.
#
# `gcloud run deploy --source` uploads one folder, so the server and the module it builds on
# are put together in a temporary one. The project, bucket and app id come from
# typescript/smoke/.env.local and are passed explicitly; nothing here relies on gcloud's
# active project.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
module="$(cd "$here/.." && pwd)"
env_file="$module/../typescript/smoke/.env.local"

value() { grep "^$1=" "$env_file" | cut -d= -f2- || true; }  # a missing key is empty, not fatal
project="$(value FSL_SMOKE_PROJECT)"
bucket="$(value FSL_SMOKE_BUCKET)"
app_id="$(value FSL_SMOKE_APP_ID)"
region="$(value FSL_SMOKE_REGION)"
region="${region:-us-central1}"

if [[ -z "$project" || -z "$bucket" ]]; then
  echo "FSL_SMOKE_PROJECT and FSL_SMOKE_BUCKET must be set in typescript/smoke/.env.local" >&2
  exit 1
fi

staged="$(mktemp -d)"
trap 'rm -rf "$staged"' EXIT
mkdir "$staged/fsl"
cp "$here/main.go" "$here/go.mod" "$here/go.sum" "$staged/"
cp "$module/go.mod" "$module/go.sum" "$staged/fsl/"
find "$module" -maxdepth 1 -name '*.go' ! -name '*_test.go' -exec cp {} "$staged/fsl/" \;
(cd "$staged" && go mod edit -replace=github.com/dasasian/firebase-structured-logger/go=./fsl && go build -o /dev/null .)

gcloud run deploy fsl-cloudrun-go-smoke \
  --project "$project" \
  --region "$region" \
  --source "$staged" \
  --no-allow-unauthenticated \
  --set-env-vars "FSL_SMOKE_BUCKET=$bucket,FSL_SMOKE_APP_ID=${app_id:-smoke-app}" \
  --quiet
