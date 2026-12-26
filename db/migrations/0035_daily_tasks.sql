-- Personal daily tasks. A row belongs to one member, not the workspace.
-- Open rows have no closed_on and show on the member's current day (they roll forward).
-- Done and dropped rows keep closed_on, the calendar day they were closed, and stay there.
-- task_id is an optional pointer at an existing project issue. It does not create or edit that issue.

CREATE TABLE daily_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id text NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  title text NOT NULL,
  task_id uuid REFERENCES tasks(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'open',
  closed_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT daily_tasks_title_len CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  CONSTRAINT daily_tasks_status_check CHECK (status IN ('open', 'done', 'dropped')),
  CONSTRAINT daily_tasks_closed_ok CHECK (
    (status = 'open' AND closed_on IS NULL)
    OR (status IN ('done', 'dropped') AND closed_on IS NOT NULL)
  )
);

CREATE INDEX daily_tasks_owner_open_idx ON daily_tasks (user_id, workspace_id) WHERE status = 'open';
CREATE INDEX daily_tasks_owner_closed_idx ON daily_tasks (user_id, workspace_id, closed_on);

CREATE TRIGGER daily_tasks_touch BEFORE UPDATE ON daily_tasks
  FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- Runs as the signed-in role so the tasks lookup still obeys row-level security.
CREATE FUNCTION daily_tasks_guard() RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'user_id is immutable';
    END IF;
    IF NEW.workspace_id IS DISTINCT FROM OLD.workspace_id THEN
      RAISE EXCEPTION 'workspace_id is immutable';
    END IF;
  END IF;
  IF NEW.task_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.task_id IS DISTINCT FROM OLD.task_id) THEN
    PERFORM 1 FROM tasks t
    WHERE t.id = NEW.task_id
      AND t.workspace_id = NEW.workspace_id
      AND t.deleted_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'issue is not in this workspace';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER daily_tasks_guard
  BEFORE INSERT OR UPDATE ON daily_tasks
  FOR EACH ROW EXECUTE FUNCTION daily_tasks_guard();

ALTER TABLE daily_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE daily_tasks FORCE ROW LEVEL SECURITY;

CREATE POLICY daily_tasks_select ON daily_tasks FOR SELECT
  USING (user_id = app_user_id() AND is_workspace_member(workspace_id));
CREATE POLICY daily_tasks_insert ON daily_tasks FOR INSERT
  WITH CHECK (user_id = app_user_id() AND is_workspace_member(workspace_id));
CREATE POLICY daily_tasks_update ON daily_tasks FOR UPDATE
  USING (user_id = app_user_id() AND is_workspace_member(workspace_id))
  WITH CHECK (user_id = app_user_id() AND is_workspace_member(workspace_id));

GRANT SELECT, INSERT, UPDATE ON daily_tasks TO atrium_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON daily_tasks TO atrium_worker;
