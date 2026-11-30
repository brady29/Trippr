-- Dashboard views (Looker Studio, or the BigQuery console): how the swipe deck and the suggestions do, by week, by what
-- ordered them, by why a card was there and by position. Counts only; members are pseudonyms.

CREATE OR REPLACE VIEW `${DATASET}.swipes_by_week_and_ranker` AS
SELECT
  DATE_TRUNC(DATE(at), WEEK(MONDAY)) AS week,
  IFNULL(ranker, 'not recorded') AS ranker,
  COUNT(*) AS swipes,
  COUNTIF(yes) AS yes,
  COUNTIF(dir = 'no') AS no,
  COUNTIF(dir = 'skip') AS skipped,
  SAFE_DIVIDE(COUNTIF(yes), COUNTIF(yes) + COUNTIF(dir = 'no')) AS yes_rate
FROM `${DATASET}.swipes`
GROUP BY week, ranker;

CREATE OR REPLACE VIEW `${DATASET}.swipes_by_position` AS
SELECT
  CASE WHEN position IS NULL THEN 'not recorded' WHEN position <= 5 THEN '01-05' WHEN position <= 10 THEN '06-10'
       WHEN position <= 20 THEN '11-20' ELSE '21+' END AS position_bucket,
  IFNULL(ranker, 'not recorded') AS ranker,
  COUNT(*) AS swipes,
  SAFE_DIVIDE(COUNTIF(yes), COUNTIF(yes) + COUNTIF(dir = 'no')) AS yes_rate
FROM `${DATASET}.swipes`
GROUP BY position_bucket, ranker;

CREATE OR REPLACE VIEW `${DATASET}.swipes_by_source` AS
SELECT
  IFNULL(source, 'not recorded') AS source,
  COUNT(*) AS swipes,
  SAFE_DIVIDE(COUNTIF(yes), COUNTIF(yes) + COUNTIF(dir = 'no')) AS yes_rate,
  -- Calibration: the model's average predicted chance against what happened.
  AVG(score) AS mean_predicted,
  SAFE_DIVIDE(COUNTIF(yes AND score IS NOT NULL), COUNTIF(score IS NOT NULL AND dir != 'skip')) AS actual_rate_when_scored
FROM `${DATASET}.swipes`
GROUP BY source;

CREATE OR REPLACE VIEW `${DATASET}.suggestions_by_ranker` AS
SELECT
  IFNULL(ranker, 'rules') AS ranker,
  because,
  COUNT(*) AS shown,
  COUNTIF(taken) AS taken,
  SAFE_DIVIDE(COUNTIF(taken), COUNT(*)) AS taken_rate
FROM `${DATASET}.shown`
GROUP BY ranker, because;

-- Is the in-app model's predicted chance honest? Every exported opinion (each scored by a model fitted only on the opinions
-- before it) in ten bins of predicted chance.
CREATE OR REPLACE VIEW `${DATASET}.calibration` AS
SELECT
  LEAST(9, CAST(FLOOR(model_p * 10) AS INT64)) AS bin,
  COUNT(*) AS n,
  AVG(model_p) AS mean_predicted,
  AVG(label) AS actual_yes_rate
FROM `${DATASET}.opinions`
GROUP BY bin;
