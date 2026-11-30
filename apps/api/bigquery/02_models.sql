-- Two BQML models on the same features as the in-app model (plus the category, which the trees can split on), trained on
-- the earliest 80% of the opinions. Each costs a few cents on data this size.

CREATE OR REPLACE MODEL `${DATASET}.pref_logistic`
OPTIONS (
  model_type = 'LOGISTIC_REG',
  input_label_cols = ['label'],
  data_split_method = 'NO_SPLIT',
  l2_reg = 1.0,
  max_iterations = 50
) AS
SELECT label, * EXCEPT (trip, member, place_id, city, at, label, weight, must, model_p, prior_p, model_fitted, catalogue, f_bias)
FROM `${DATASET}.opinions_train`;

CREATE OR REPLACE MODEL `${DATASET}.pref_boosted`
OPTIONS (
  model_type = 'BOOSTED_TREE_CLASSIFIER',
  input_label_cols = ['label'],
  data_split_method = 'NO_SPLIT',
  max_iterations = 60,
  learn_rate = 0.1,
  subsample = 0.8,
  max_tree_depth = 4
) AS
SELECT label, * EXCEPT (trip, member, place_id, city, at, label, weight, must, model_p, prior_p, model_fitted, catalogue, f_bias)
FROM `${DATASET}.opinions_train`;

-- What the logistic regression learned, to set beside the in-app model's weights.
CREATE OR REPLACE VIEW `${DATASET}.pref_logistic_weights` AS
SELECT processed_input AS feature, weight
FROM ML.WEIGHTS(MODEL `${DATASET}.pref_logistic`)
ORDER BY ABS(weight) DESC;
