-- Progress board (all-time view) joins PRs by session; the other tables it scans
-- are already indexed by (user, date): workout_sessions, activity_logs,
-- weight_entries, and meal_entries' primary key.
CREATE INDEX IF NOT EXISTS idx_milestones_session ON tracking.milestones(session_id);
