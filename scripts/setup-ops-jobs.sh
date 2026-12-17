#!/usr/bin/env bash
# One-time production setup for the daily graph backup, the daily reminders, the daily flight price snapshot and
# the VM's disk snapshots
# (docs/operations.md). Run it in Cloud Shell with the Gadaboo project selected. Safe to run again: each step
# creates what is missing and updates what exists.
#
# It reuses what the live API already has: the image `trippr-api` runs, its service account (which can already
# read the trippr-* secrets) and its PUBLIC_WEB_URL. Nothing here prints or stores a secret's value.
set -euo pipefail
export CLOUDSDK_CORE_DISABLE_PROMPTS=1

REGION="${REGION:-us-central1}"
PROJECT="${PROJECT:-$(gcloud config get-value project 2>/dev/null)}"
if [ -z "$PROJECT" ]; then
  echo "No project selected. Run: gcloud config set project YOUR_PROJECT_ID" >&2
  exit 1
fi
gcloud config set project "$PROJECT" >/dev/null
echo "Project $PROJECT, region $REGION"

echo "== Enabling the APIs the jobs need"
gcloud services enable run.googleapis.com cloudscheduler.googleapis.com compute.googleapis.com storage.googleapis.com

echo "== Reading the live API's settings"
SERVICE_JSON="$(gcloud run services describe trippr-api --region "$REGION" --format=json)"
IMAGE="$(jq -r '.spec.template.spec.containers[0].image' <<<"$SERVICE_JSON")"
RUNTIME_SA="$(jq -r '.spec.template.spec.serviceAccountName // empty' <<<"$SERVICE_JSON")"
if [ -z "$RUNTIME_SA" ]; then
  PROJECT_NUMBER="$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')"
  RUNTIME_SA="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"
fi
PUBLIC_WEB_URL="$(jq -r '.spec.template.spec.containers[0].env[]? | select(.name=="PUBLIC_WEB_URL") | .value // empty' <<<"$SERVICE_JSON")"
PUBLIC_WEB_URL="${PUBLIC_WEB_URL:-https://gadaboo.ca}"
echo "Image:           $IMAGE"
echo "Service account: $RUNTIME_SA"
echo "Web URL:         $PUBLIC_WEB_URL"

VPC_FLAGS=(--network default --subnet default --vpc-egress private-ranges-only)

# ---------------------------------------------------------------------------------------------------------------
echo "== 1. Backup bucket"
BUCKET="${BACKUP_BUCKET:-${PROJECT}-trippr-backups}"
if gcloud storage buckets describe "gs://$BUCKET" >/dev/null 2>&1; then
  echo "gs://$BUCKET exists"
else
  gcloud storage buckets create "gs://$BUCKET" --location "$REGION" --uniform-bucket-level-access
fi
# The job deletes old backups, so it needs objectAdmin, not just objectCreator.
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" \
  --member "serviceAccount:$RUNTIME_SA" --role roles/storage.objectAdmin >/dev/null

echo "== 2. Backup job (trippr-backup)"
gcloud run jobs deploy trippr-backup \
  --image "$IMAGE" --region "$REGION" --service-account "$RUNTIME_SA" \
  --command node --args dist/backup.js,--drill \
  "${VPC_FLAGS[@]}" \
  --set-env-vars "NODE_ENV=production,BACKUP_LOCATION=gs://$BUCKET/graph" \
  --set-secrets "FALKORDB_URL=trippr-falkordb-url:latest" \
  --memory 1Gi --task-timeout 900 --max-retries 1

echo "== 3. Reminders job (trippr-reminders)"
REMINDER_SECRETS="FALKORDB_URL=trippr-falkordb-url:latest,APP_JWT_SECRET=trippr-app-jwt-secret:latest"
TELEGRAM_SECRET="${TELEGRAM_SECRET:-trippr-telegram-bot-token}"
if gcloud secrets describe "$TELEGRAM_SECRET" >/dev/null 2>&1; then
  REMINDER_SECRETS="$REMINDER_SECRETS,TELEGRAM_BOT_TOKEN=$TELEGRAM_SECRET:latest"
  echo "Telegram: using secret $TELEGRAM_SECRET"
else
  echo "Telegram: no secret $TELEGRAM_SECRET yet. Run this script again after setting up the bot."
fi
REMINDER_ENV="NODE_ENV=production,PUBLIC_WEB_URL=$PUBLIC_WEB_URL"
if [ -n "${POSTMARK_SECRET:-}" ] && [ -n "${REMINDERS_FROM_EMAIL:-}" ]; then
  REMINDER_SECRETS="$REMINDER_SECRETS,POSTMARK_SERVER_TOKEN=$POSTMARK_SECRET:latest"
  REMINDER_ENV="$REMINDER_ENV,REMINDERS_FROM_EMAIL=$REMINDERS_FROM_EMAIL"
  echo "Email: Postmark secret $POSTMARK_SECRET, from $REMINDERS_FROM_EMAIL"
else
  echo "Email: off (set POSTMARK_SECRET and REMINDERS_FROM_EMAIL and run again to turn it on)"
fi
gcloud run jobs deploy trippr-reminders \
  --image "$IMAGE" --region "$REGION" --service-account "$RUNTIME_SA" \
  --command node --args dist/reminders.js \
  "${VPC_FLAGS[@]}" \
  --set-env-vars "$REMINDER_ENV" \
  --set-secrets "$REMINDER_SECRETS" \
  --task-timeout 600 --max-retries 0

echo "== 3b. Flight price snapshot job (trippr-flight-snapshots)"
# It does nothing until FLIGHT_PRICES_ENABLED is on and the Travelpayouts token is set, so it is safe to create
# before the token exists. Price-drop notices for watched flights go out by the same channels as reminders, plus
# web push when the VAPID keys exist.
FLIGHT_SECRETS="$REMINDER_SECRETS"
FLIGHT_ENV="$REMINDER_ENV,FLIGHT_PRICES_ENABLED=${FLIGHT_PRICES_ENABLED:-true}"
TRAVELPAYOUTS_SECRET="${TRAVELPAYOUTS_SECRET:-trippr-travelpayouts-token}"
if gcloud secrets describe "$TRAVELPAYOUTS_SECRET" >/dev/null 2>&1; then
  FLIGHT_SECRETS="$FLIGHT_SECRETS,TRAVELPAYOUTS_TOKEN=$TRAVELPAYOUTS_SECRET:latest"
  echo "Flight prices: using secret $TRAVELPAYOUTS_SECRET"
else
  echo "Flight prices: no secret $TRAVELPAYOUTS_SECRET yet, so the job will do nothing. Run this script again after adding it."
fi
if gcloud secrets describe trippr-vapid-public >/dev/null 2>&1 && gcloud secrets describe trippr-vapid-private >/dev/null 2>&1; then
  FLIGHT_SECRETS="$FLIGHT_SECRETS,VAPID_PUBLIC_KEY=trippr-vapid-public:latest,VAPID_PRIVATE_KEY=trippr-vapid-private:latest"
  echo "Web push: on for price-drop notices"
else
  echo "Web push: off (no trippr-vapid-public and trippr-vapid-private secrets yet)"
fi
gcloud run jobs deploy trippr-flight-snapshots \
  --image "$IMAGE" --region "$REGION" --service-account "$RUNTIME_SA" \
  --command node --args dist/flight-snapshots.js \
  "${VPC_FLAGS[@]}" \
  --set-env-vars "$FLIGHT_ENV" \
  --set-secrets "$FLIGHT_SECRETS" \
  --task-timeout 1800 --max-retries 0

echo "== 4. Daily schedules (Cloud Scheduler)"
for JOB in trippr-backup trippr-reminders trippr-flight-snapshots; do
  gcloud run jobs add-iam-policy-binding "$JOB" --region "$REGION" \
    --member "serviceAccount:$RUNTIME_SA" --role roles/run.invoker >/dev/null
done
schedule() { # name, cron, job
  local uri="https://run.googleapis.com/v2/projects/$PROJECT/locations/$REGION/jobs/$3:run"
  local verb=create
  if gcloud scheduler jobs describe "$1" --location "$REGION" >/dev/null 2>&1; then verb=update; fi
  gcloud scheduler jobs "$verb" http "$1" --location "$REGION" --schedule "$2" --time-zone UTC \
    --uri "$uri" --http-method POST --oauth-service-account-email "$RUNTIME_SA"
}
schedule trippr-backup-daily "17 3 * * *" trippr-backup      # 03:17 UTC
schedule trippr-reminders-daily "41 22 * * *" trippr-reminders # 22:41 UTC: early morning in East Asia
schedule trippr-flight-snapshots-daily "5 9 * * *" trippr-flight-snapshots # 09:05 UTC

echo "== 5. Daily disk snapshots of the FalkorDB VM"
if [ -n "${VM:-}" ] && [ -n "${ZONE:-}" ]; then
  VM_LINE="$VM $ZONE"
else
  VM_LINE="$(gcloud compute instances list --format='value(name,zone.basename())' --filter='name~falkordb' | head -n1)"
  if [ -z "$VM_LINE" ] && [ "$(gcloud compute instances list --format='value(name)' | wc -l)" -eq 1 ]; then
    VM_LINE="$(gcloud compute instances list --format='value(name,zone.basename())')"
  fi
fi
if [ -z "$VM_LINE" ]; then
  echo "Skipped: couldn't tell which VM runs FalkorDB. Run again with VM=its-name ZONE=its-zone in front." >&2
else
  read -r VM_NAME VM_ZONE <<<"$VM_LINE"
  BOOT_DISK="$(gcloud compute instances describe "$VM_NAME" --zone "$VM_ZONE" \
    --format='value(disks[0].source.basename())')"
  echo "VM $VM_NAME in $VM_ZONE, boot disk $BOOT_DISK"
  if ! gcloud compute resource-policies describe trippr-daily --region "$REGION" >/dev/null 2>&1; then
    gcloud compute resource-policies create snapshot-schedule trippr-daily \
      --region "$REGION" --daily-schedule --start-time 04:00 \
      --max-retention-days 14 --on-source-disk-delete keep-auto-snapshots
  fi
  if gcloud compute disks describe "$BOOT_DISK" --zone "$VM_ZONE" --format='value(resourcePolicies)' | grep -q trippr-daily; then
    echo "Snapshot schedule already attached"
  else
    gcloud compute disks add-resource-policies "$BOOT_DISK" --zone "$VM_ZONE" --resource-policies trippr-daily
  fi
fi

echo "== 6. First backup, with its restore drill (a few minutes)"
gcloud run jobs execute trippr-backup --region "$REGION" --wait
echo
echo "Backups in gs://$BUCKET/graph:"
gcloud storage ls "gs://$BUCKET/graph/"
echo
echo "Done. Backups run daily at 03:17 UTC, reminders at 22:41 UTC and flight price snapshots at 09:05 UTC; deploys keep the jobs on the latest image."
