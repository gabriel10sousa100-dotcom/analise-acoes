#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

project=analise-de-acoes-531a3
account=b3-web-push
email="$account@$project.iam.gserviceaccount.com"
secret=B3_WEB_PUSH_VAPID

billing=$(gcloud billing projects describe "$project" --format='value(billingEnabled)')
if [[ "${billing,,}" != true ]]; then
  echo "O projeto $project precisa de faturamento ativo antes de publicar as funções." >&2
  exit 1
fi

gcloud services enable cloudfunctions.googleapis.com run.googleapis.com cloudbuild.googleapis.com \
  artifactregistry.googleapis.com cloudscheduler.googleapis.com secretmanager.googleapis.com --project="$project" --quiet

if ! gcloud iam service-accounts describe "$email" --project="$project" >/dev/null 2>&1; then
  gcloud iam service-accounts create "$account" --display-name='Envio de notificações do B3 Ações' --project="$project" --quiet
fi
gcloud projects add-iam-policy-binding "$project" --member="serviceAccount:$email" \
  --role=roles/datastore.user --condition=None --quiet >/dev/null

npm ci --prefix functions --no-audit --no-fund
if ! gcloud secrets describe "$secret" --project="$project" >/dev/null 2>&1; then
  node -e 'process.stdout.write(JSON.stringify(require("./functions/node_modules/web-push").generateVAPIDKeys()))' |
    gcloud secrets create "$secret" --replication-policy=automatic --data-file=- --project="$project" --quiet
fi
gcloud secrets add-iam-policy-binding "$secret" --member="serviceAccount:$email" \
  --role=roles/secretmanager.secretAccessor --project="$project" --quiet >/dev/null

npm exec --yes --package firebase-tools@14.27.0 -- firebase deploy --project "$project" \
  --only functions:notificationDevices,functions:dispatchBackgroundAlerts --non-interactive
curl --fail --silent --show-error --max-time 15 "https://us-central1-$project.cloudfunctions.net/notificationDevices" |
  node -e 'const data = JSON.parse(require("node:fs").readFileSync(0, "utf8")); if (!/^[\w-]{87}$/.test(data.publicKey || "")) process.exit(1)'
echo 'Serviço de notificações ativo.'
