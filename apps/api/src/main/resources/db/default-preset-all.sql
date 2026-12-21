-- Invalidate stale preference writes only for accounts whose default changes.
UPDATE user_settings s SET version = version + 1
WHERE EXISTS (SELECT 1 FROM user_practice_preset p
              WHERE p.user_id = s.user_id AND p.is_default AND p.question_count IS NOT NULL);

-- Reuse an equivalent all-questions preset without losing either named preset.
-- Demote before promoting to respect the partial unique index on the default.
WITH switched AS (
    UPDATE user_practice_preset p SET is_default = false
    FROM user_practice_preset equivalent
    WHERE p.is_default AND p.question_count IS NOT NULL AND equivalent.question_count IS NULL
      AND (p.user_id, p.mode, p.feedback, p.question_order, p.duration)
        = (equivalent.user_id, equivalent.mode, equivalent.feedback, equivalent.question_order, equivalent.duration)
    RETURNING p.user_id, equivalent.id
)
UPDATE user_practice_preset p SET is_default = true
FROM switched WHERE p.user_id = switched.user_id AND p.id = switched.id;

UPDATE user_practice_preset SET question_count = NULL WHERE is_default AND question_count IS NOT NULL;
