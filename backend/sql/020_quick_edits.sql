-- Quick edits in a logged workout (README "Weekly check-ins, quick edits and body checks", section 2).
-- Mirrors prisma/schema.prisma. Apply with `npm run db:migrate`.

-- What was changed for that workout only: the time chosen, exercises trimmed
-- or dropped by Save time, removed or added by hand, and equipment marked
-- missing. trimmedExerciseIds keeps those exercises out of progression
-- (neither steady nor a reset). {} for an unedited workout.
ALTER TABLE tracking.workout_sessions
  ADD COLUMN IF NOT EXISTS quick_edits JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Sets done as a superset share a group number within the workout.
ALTER TABLE tracking.set_logs
  ADD COLUMN IF NOT EXISTS superset_group SMALLINT CHECK (superset_group BETWEEN 1 AND 20);
