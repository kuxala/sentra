# Leakage and harness-bug checklist

Each item: what goes wrong, then the cheapest check. Work top to bottom; stop when time runs out and list the rest under "Not checked".

## Contents
1. Target leakage (features that know the answer)
2. Split leakage (the same thing on both sides)
3. Preprocessing and selection leakage
4. Test-set reuse
5. Metric and baseline traps
6. Harness bugs
7. LLM-specific contamination

## 1. Target leakage
- **Feature recorded after the outcome** (status flags, "resolved_at", retention offers, refund amounts, diagnosis codes entered after the visit). Check: for every top feature ask "is this value known at the moment the prediction would be made?" and answer from the data dictionary, ETL code or the person who owns the table. A name is not evidence.
- **Backfilled or overwritten columns**: a later value copied onto earlier rows. Check: does the column vary over time within an entity? Constant per entity in a snapshot table is a warning.
- **Proxy for the label**: IDs issued in outcome order, file names, row order, a "source" column that differs by class. Check: `leakage_scan.py` single-column predictiveness; train on the suspect column alone.
- **Aggregates that include the target row** (mean target per category computed on all rows). Check: recompute with the current row and all future rows excluded.

## 2. Split leakage
- **Group leakage**: several rows per user, patient, document, session, repo or conversation, split at row level. Check: count entities on both sides; fix with a group split.
- **Temporal leakage**: random split on data that will be used to predict the future. Check: is every test timestamp later than every train timestamp? Fix with a time-ordered split plus a gap if labels mature late.
- **Duplicates and near-duplicates** across the split (re-posts, augmented copies, templated text). Check: exact hash first, then normalised text or embedding similarity on a sample.
- **Overlapping windows** in time series: adjacent windows share samples. Fix: split by time block before windowing.

## 3. Preprocessing and selection leakage
- Scaler, imputer, vocabulary, PCA, target encoder or feature selection fit on all data. Fix: fit inside the training fold only; in cross-validation that means inside each fold.
- Oversampling or augmentation before the split, so copies of a test row sit in train. Fix: split first.
- Early stopping or checkpoint selection on the test set. Fix: a separate validation split.

## 4. Test-set reuse
- Threshold, hyperparameters, prompt wording or model choice picked by test score. The reported number is then the max of several noisy draws. Fix: choose on validation; touch test once. If it already happened, say the number is optimistic and re-measure on fresh data if any exists.
- Many variants, one winner: report how many were tried.
- Train/test chosen by baseline score ("the hard cases") buys regression to the mean: a healthy gain on that set and a flat held-out set.

## 5. Metric and baseline traps
- Accuracy on imbalanced data: compare to the majority-class rate, and prefer PR-AUC, recall at fixed precision, F1 or cost-weighted error.
- Metric does not match the decision (offline AUC for a top-k product, BLEU for factual answers, mean latency when the SLO is p99).
- Averages hiding a slice regression: break results down by the 2-3 slices the user cares about.
- Baseline given less tuning, data, compute or prompt effort than the candidate. Equalise the budget or say that it was not equal.

## 6. Harness bugs
- Shuffle-label test: train on permuted labels; the score should fall to the floor. If it does not, the harness leaks.
- Oracle test: feed the reference answer as the prediction; the score should be about 100%. If not, the grader is broken.
- Null test: empty or constant prediction should score at the floor.
- Silent failures counted as wrong answers (timeouts, rate limits, parse errors). Report infrastructure errors separately from model errors.
- Non-determinism: unseeded shuffles, sampling temperature, dataloader workers, GPU nondeterminism. Run the identical config twice; the gap is the noise floor.
- Eval config differs from production (different prompt template, truncation, tools, model snapshot).

## 7. LLM-specific contamination
- Benchmark items present in pretraining data: prefer fresh, private or post-cutoff items for a headline number.
- Few-shot examples drawn from the test set.
- Gold answers reachable by the system under test (in the retrieved corpus, the tool sandbox, the prompt, or a file the agent can read).
- Model A's outputs used as the reference when comparing A against B.
- The served model is not the requested one (aliases, fallbacks, routers): log the model id returned by the API.
