ALTER TABLE question_bank ADD COLUMN IF NOT EXISTS display_order integer CHECK (display_order >= 0);
ALTER TABLE subject ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS subject_live_name_idx ON subject(name) WHERE deleted_at IS NULL;
ALTER TABLE subject DROP CONSTRAINT IF EXISTS subject_name_key;
