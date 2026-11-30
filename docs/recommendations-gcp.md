# Recommendations on Google Cloud

The learned ranking ([data-platform.md, "Learned ranking"](data-platform.md#learned-ranking)) is served by the API from memory, at no cost per request. Google Cloud does the heavy offline work that feeds it and tests it. That work runs in three jobs, all started by hand from **Actions → Recommendations on Google Cloud → Run workflow** (`.github/workflows/recommend-gcp.yml`):

| Step | What it does | Where its result goes | Typical cost |
|---|---|---|---|
| `photos` | Every swipe card's photos (the Wikidata and Wikimedia Commons pictures and clip posters the card shows, up to 3) go through Vertex AI's multimodal embedding model. Each activity gets one vector, the average of its photos. | `gs://DATA_BUCKET/photo-vectors/<date>/`. The API loads the latest run when `PHOTO_VECTORS_LOCATION` points there, and the model gains photo features: "this card looks like the ones you said yes to". | About $0.0001 per image: a few dollars for a whole trip's catalogue |
| `personas` | Gemini on Vertex AI invents groups of travelling friends (food lovers, museum people, hikers, a group that disagrees…). Each member then swipes real catalogue cards, a session per city, seeing the group's running tally as the app shows it. The swipes are replayed in time order through the learned model, its starting weights, the old rules and the catalogue rank. | `gs://DATA_BUCKET/persona-sims/<date>/`: `report.md` (also in the run's summary), `report.json`, `swipes.json` (re-usable without paying again: `--from-swipes`) and `prior.json` (the weights fitted on every group: a candidate set of starting weights) | With `gemini-2.5-flash`: small ≈ $1–3, medium ≈ $4–10, large ≈ $10–25. A Pro-class model costs several times more |
| `bigquery` | Exports every trip's opinions with the model's features as they stood **before** each one, the in-app model's score at that moment, every swipe (direction, deck position, why the card was there, which ranker) and every suggestion shown. Trip and member ids are pseudonymised. It then loads them into BigQuery, trains BQML logistic regression and boosted trees on the earliest 80%, and scores every method on the latest 20%. | Dataset `BQ_DATASET` (default `trippr_recs`): tables `opinions`, `swipes`, `shown`, `holdout_scores`, `model_comparison`; models `pref_logistic`, `pref_boosted` (and `pref_mf`); dashboard views. The AUC table goes in the run's summary. | Cents. The optional matrix factorisation needs slot capacity (below): a few dollars per run |

Every paid step takes a **spend cap** (`max_usd`, per step, default $25). It counts the list prices it is given and stops before crossing the cap. It is an estimate: check the current Vertex AI prices for your model and set `PHOTO_EMBED_USD_PER_IMAGE`, `GEMINI_USD_PER_M_INPUT` and `GEMINI_USD_PER_M_OUTPUT` if they differ from the defaults (0.0001, 0.30 and 2.50). Nothing here runs while idle: no endpoint, no reserved GPU.

## What the numbers can and cannot say

- **Only real trips settle it.** The Data page compares the swipe yes-rate by ranker and by deck position (run with `RECOMMEND_RANKER=ab` to give half the members each). The `bigquery` step's held-out AUC on real opinions is the offline version. A trip's replay from a database export works too: `pnpm eval:recommend --replay export.json.gz --embeddings …`.
- **Personas are a language model reading card text.** They are a richer test than the geometric simulation, whose hidden taste is built from the same vectors the model reads, but they are not people, and they never see the photos. Use `prior.json` as a candidate starting point. Don't adopt it as truth: real trips' data overrides the starting weights anyway.
- **More spend is not more accuracy.** A trip has a handful of members and a few thousand swipes. Larger simulations mostly narrow the error bars on the same conclusions.

## One-time setup

1. **APIs** (in the project that holds the bucket):

   ```bash
   gcloud services enable aiplatform.googleapis.com bigquery.googleapis.com run.googleapis.com
   ```

2. **Roles for the workflow's service account** (`GCP_SERVICE_ACCOUNT`, the one deploy and the data pipeline already use):

   ```bash
   SA=serviceAccount:GCP_SERVICE_ACCOUNT
   gcloud projects add-iam-policy-binding PROJECT --member "$SA" --role roles/aiplatform.user      # Gemini and embeddings
   gcloud projects add-iam-policy-binding PROJECT --member "$SA" --role roles/bigquery.jobUser     # run queries and BQML
   gcloud projects add-iam-policy-binding PROJECT --member "$SA" --role roles/bigquery.dataEditor  # create the dataset and tables
   gcloud storage buckets add-iam-policy-binding gs://DATA_BUCKET --member "$SA" --role roles/storage.objectAdmin
   ```

   The API's runtime service account needs `roles/storage.objectViewer` on the bucket to read the photo vectors.

3. **Repository settings.**
   - Secret `EXPORT_SALT`: a long random string, e.g. `openssl rand -hex 32`. Keep it, so pseudonyms stay the same from one run to the next.
   - Optional variables: `BQ_DATASET` (default `trippr_recs`), plus `PHOTO_VECTORS_LOCATION=gs://DATA_BUCKET/photo-vectors` once a photo run exists (the next deploy passes it to the API).
   - Optional variable `RECOMMEND_RANKER` (`model`, `rules` or `ab`).

4. **Where the database is reachable.** The `photos` and `bigquery` steps read the graph.
   - If GitHub can reach the database (AuraDB, a public FalkorDB), they run in the workflow with the same secrets as the daily backup.
   - If production's FalkorDB is only reachable inside the VPC, set the variable `RECOMMEND_JOBS_ON_CLOUD_RUN=true` and create the two jobs once, like the backup job ([operations.md](operations.md)). Deploys keep their image current.

   ```bash
   for job in photo-embeddings recommend-export; do
     gcloud run jobs create trippr-$job \
       --image us-central1-docker.pkg.dev/PROJECT/trippr/api:latest --region us-central1 \
       --command node --args dist/$job.js \
       --network default --subnet default --vpc-egress private-ranges-only \
       --set-env-vars NODE_ENV=production,GCP_PROJECT_ID=PROJECT,VERTEX_LOCATION=us-central1,PHOTO_VECTORS_LOCATION=gs://DATA_BUCKET/photo-vectors,GEOCODER_USER_AGENT="trippr (CONTACT)" \
       --set-secrets FALKORDB_URL=trippr-falkordb-url:latest,EXPORT_SALT=trippr-export-salt:latest \
       --service-account JOB_SA --memory 2Gi --task-timeout 14400 --max-retries 0
   done
   ```

   The jobs' service account (`JOB_SA`) needs `roles/aiplatform.user` and `roles/storage.objectAdmin` on the bucket. On Cloud Run the jobs take their token from the metadata server, so they need no key.

5. **Optional: matrix factorisation.** BQML trains `MATRIX_FACTORIZATION` only with slot capacity. Create an Enterprise edition reservation with 0 baseline slots and autoscaling, and assign it to the project; it bills only while a query runs. Then tick `with_matrix_factorization`. Without one, that file fails and the rest of the run is unaffected.

## Running it

- **A first, nearly free run:** `step: photos` with `photos_dry_run` ticked. It finds the photos and prints how many there are and what embedding them would cost. Then `step: all` with the defaults (photos, small persona run, BigQuery), about $5–10 in all.
- **Spending more on purpose:**
  - `persona_scale: large` with a Pro-class `gemini_model` and `max_usd` 60–100.
  - The same with another model, or rerun with another seed. Comparing the reports shows how much the conclusions depend on who the "people" are.
- **By hand**, with gcloud signed in:

  ```bash
  pnpm --filter @trippr/api photo-embeddings --dry-run
  pnpm --filter @trippr/api persona-sims --bundle gs://DATA_BUCKET/bundles --embeddings gs://DATA_BUCKET/embeddings --out ./sims --max-usd 5
  EXPORT_SALT=… pnpm --filter @trippr/api recommend-export --out ./recommend-export
  ```

## Status

Unit and integration tests run every job's logic with fakes in place of Vertex AI, and the export against FalkorDB, plus a plumbing run of the persona report on the golden bundle. **What has not run yet:** the calls to the real Vertex AI endpoints, the workflow itself, `bq load` and the BQML SQL (`apps/api/bigquery/*.sql`). None of them can be reached from where this was written. The first workflow run is their first run; start with the dry run.
