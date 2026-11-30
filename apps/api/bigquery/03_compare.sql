-- Every method scored on the same held-out (latest 20%) opinions, and the AUC of each: the in-app learned model, its
-- starting weights, the catalogue's ranking, and the two BQML models. AUC is the chance a random yes is scored above a
-- random no (ties count half), computed here from average ranks.

CREATE OR REPLACE TABLE `${DATASET}.holdout_scores` AS
WITH
  lr AS (
    SELECT row_id, (SELECT prob FROM UNNEST(predicted_label_probs) WHERE label = 1) AS p
    FROM ML.PREDICT(MODEL `${DATASET}.pref_logistic`, (SELECT * FROM `${DATASET}.opinions_holdout`))
  ),
  bt AS (
    SELECT row_id, (SELECT prob FROM UNNEST(predicted_label_probs) WHERE label = 1) AS p
    FROM ML.PREDICT(MODEL `${DATASET}.pref_boosted`, (SELECT * FROM `${DATASET}.opinions_holdout`))
  )
SELECT h.row_id, h.trip, h.member, h.at, h.label, h.model_p, h.prior_p, h.f_rank, lr.p AS bqml_logistic_p, bt.p AS bqml_boosted_p
FROM `${DATASET}.opinions_holdout` AS h
LEFT JOIN lr USING (row_id)
LEFT JOIN bt USING (row_id);

CREATE OR REPLACE TABLE `${DATASET}.model_comparison` AS
WITH
  long AS (
    SELECT label, method, score
    FROM `${DATASET}.holdout_scores`
    UNPIVOT (score FOR method IN (
      model_p AS 'in-app learned model',
      prior_p AS 'starting weights (no learning)',
      f_rank AS 'catalogue rank',
      bqml_logistic_p AS 'BQML logistic regression',
      bqml_boosted_p AS 'BQML boosted trees'
    ))
  ),
  ranked AS (
    SELECT
      method,
      label,
      (RANK() OVER (PARTITION BY method ORDER BY score) + RANK() OVER (PARTITION BY method ORDER BY score)
        + COUNT(*) OVER (PARTITION BY method, score) - 1) / 2 AS r
    FROM long
  )
SELECT
  method,
  COUNT(*) AS n,
  COUNTIF(label = 1) AS yes,
  SAFE_DIVIDE(SUM(IF(label = 1, r, 0)) - COUNTIF(label = 1) * (COUNTIF(label = 1) + 1) / 2, COUNTIF(label = 1) * COUNTIF(label = 0)) AS auc,
  CURRENT_TIMESTAMP() AS computed_at
FROM ranked
GROUP BY method
ORDER BY auc DESC;
