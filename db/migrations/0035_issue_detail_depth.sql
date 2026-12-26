ALTER TABLE user_preferences
  ADD COLUMN IF NOT EXISTS issue_detail_depth text NOT NULL DEFAULT 'standard';

ALTER TABLE user_preferences
  DROP CONSTRAINT IF EXISTS user_preferences_issue_detail_depth_check;

ALTER TABLE user_preferences
  ADD CONSTRAINT user_preferences_issue_detail_depth_check
  CHECK (issue_detail_depth IN ('compact', 'standard', 'full'));
