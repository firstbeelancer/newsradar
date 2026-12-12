-- Migration 0020: rescale legacy 0..1 fractional default chip modifiers to 0..100 points.
--
-- Early agents created when scores used a 0..1 scale kept chip_filters.score_modifier
-- values like 0.15, 0.10, 0.08, 0.05, -0.20. On the 0..100 score scale those add
-- ~0.1 points and have no visible effect.
--
-- Scoped strictly to known legacy default keys (and filter_* entries) whose absolute
-- value is <= 0.50 so custom point-scale chips (e.g. 0.8, 1.5, -0.5, -2.0, -200)
-- remain untouched. Idempotent: once rescaled, values are >= 1 and won't match again.

UPDATE chip_filters
SET
  score_modifier = ROUND((score_modifier * 100)::numeric, 4),
  updated_at = NOW()
WHERE (
  key IN ('breaking', 'exclusive', 'trending', 'actionable', 'spam')
  OR key LIKE 'filter\_%' ESCAPE '\'
)
  AND ABS(score_modifier) > 0
  AND ABS(score_modifier) <= 0.50;
