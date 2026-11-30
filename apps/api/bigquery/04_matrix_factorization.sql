-- OPTIONAL (the workflow's with_matrix_factorization input): a BQML matrix factorisation of members x places, the classic
-- collaborative filter. BigQuery only trains it with slot capacity: an Enterprise or Enterprise Plus edition reservation
-- assigned to the project (an autoscaling one with 0 baseline slots bills only while the training runs, usually a few
-- dollars). Without one this file fails and the rest of the run is unaffected.
--
-- It cannot score a member or place it never saw in training, so it is compared with the in-app model on the held-out
-- rows it CAN score, and the table says how many those were.

CREATE OR REPLACE MODEL `${DATASET}.pref_mf`
OPTIONS (
  model_type = 'MATRIX_FACTORIZATION',
  feedback_type = 'EXPLICIT',
  user_col = 'member',
  item_col = 'place_id',
  rating_col = 'rating',
  num_factors = 8,
  l2_reg = 1.0
) AS
SELECT member, place_id, IF(label = 1, 1.0, -1.0) AS rating
FROM `${DATASET}.opinions_train`;

CREATE OR REPLACE TABLE `${DATASET}.mf_comparison` AS
WITH
  scored AS (
    SELECT h.label, h.model_p, p.predicted_rating AS mf
    FROM ML.PREDICT(MODEL `${DATASET}.pref_mf`, (SELECT member, place_id, row_id FROM `${DATASET}.opinions_holdout`)) AS p
    JOIN `${DATASET}.opinions_holdout` AS h USING (row_id)
    WHERE p.predicted_rating IS NOT NULL
  ),
  long AS (
    SELECT label, method, score
    FROM scored
    UNPIVOT (score FOR method IN (model_p AS 'in-app learned model', mf AS 'BQML matrix factorisation'))
  ),
  ranked AS (
    SELECT method, label,
      (RANK() OVER (PARTITION BY method ORDER BY score) + RANK() OVER (PARTITION BY method ORDER BY score)
        + COUNT(*) OVER (PARTITION BY method, score) - 1) / 2 AS r
    FROM long
  )
SELECT
  method,
  COUNT(*) AS n,
  SAFE_DIVIDE(SUM(IF(label = 1, r, 0)) - COUNTIF(label = 1) * (COUNTIF(label = 1) + 1) / 2, COUNTIF(label = 1) * COUNTIF(label = 0)) AS auc,
  (SELECT COUNT(*) FROM `${DATASET}.opinions_holdout`) AS holdout_rows,
  CURRENT_TIMESTAMP() AS computed_at
FROM ranked
GROUP BY method;
