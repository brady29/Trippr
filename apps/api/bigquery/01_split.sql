-- A time split of the exported opinions: the earliest 80% to train the BQML models on, the latest 20% to compare every
-- method on. The in-app model's score on a held-out row (model_p) was computed from the opinions before that row only, so
-- the comparison is fair to both sides. ${DATASET} is filled in by the recommend-gcp workflow.

CREATE OR REPLACE VIEW `${DATASET}.opinions_cutoff` AS
SELECT APPROX_QUANTILES(at, 10)[OFFSET(8)] AS cutoff
FROM `${DATASET}.opinions`;

CREATE OR REPLACE VIEW `${DATASET}.opinions_train` AS
SELECT o.*
FROM `${DATASET}.opinions` AS o, `${DATASET}.opinions_cutoff` AS c
WHERE o.at < c.cutoff;

CREATE OR REPLACE VIEW `${DATASET}.opinions_holdout` AS
SELECT o.*, FARM_FINGERPRINT(CONCAT(o.trip, '|', o.member, '|', o.place_id)) AS row_id
FROM `${DATASET}.opinions` AS o, `${DATASET}.opinions_cutoff` AS c
WHERE o.at >= c.cutoff;
