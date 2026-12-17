-- Weekly nutrition check-ins (README "Weekly check-ins, quick edits and body checks").
-- Mirrors prisma/schema.prisma. Apply with `npm run db:migrate`.

-- One answered weekly check-in per week of a cycle (weeks 1-5). Holds and
-- "not enough data" aren't stored: only offers the member applied or kept.
-- kcal_offset on generated_programs carries the applied changes.
CREATE TABLE IF NOT EXISTS tracking.weekly_checkins (
  program_id   UUID NOT NULL REFERENCES tracking.generated_programs(id) ON DELETE CASCADE,
  week_no      SMALLINT NOT NULL CHECK (week_no BETWEEN 1 AND 5),
  user_id      UUID NOT NULL REFERENCES identity.users(id) ON DELETE CASCADE,
  change_kg    DOUBLE PRECISION,
  -- What was offered; applied says whether the member took it.
  delta_kcal   INTEGER NOT NULL,
  applied      BOOLEAN NOT NULL,
  eating       TEXT CHECK (eating IN ('MOST_DAYS','SOME_DAYS','HARD')),
  kcal_before  INTEGER NOT NULL,
  kcal_after   INTEGER NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (program_id, week_no)
);

ALTER TABLE notifications.reminder_log DROP CONSTRAINT IF EXISTS reminder_log_kind_check;
ALTER TABLE notifications.reminder_log ADD CONSTRAINT reminder_log_kind_check
  CHECK (kind IN ('TRAINING_DAY','PLAN_START_EVE','WEIGH_IN','PROGRESS_PHOTO','MISSED_SESSION','CHECKIN_READY','WEEKLY_CHECKIN'));
