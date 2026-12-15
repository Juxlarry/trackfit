-- MVP 2.1: each user's time zone, and breaks within a cycle.

-- IANA name from the user's device (e.g. 'Africa/Accra'). The server uses it for
-- "today" and for which day a workout falls on. NULL until the app first reports it.
ALTER TABLE identity.users ADD COLUMN IF NOT EXISTS time_zone TEXT;

-- A break: no training from paused_from, then the user resumed on resumed_on at
-- resume_week instead of where the calendar had got to. The program's end_date
-- moves so the remaining weeks still run in full.
CREATE TABLE IF NOT EXISTS tracking.program_pauses (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  program_id   UUID NOT NULL REFERENCES tracking.generated_programs(id) ON DELETE CASCADE,
  paused_from  DATE NOT NULL,
  resumed_on   DATE NOT NULL,
  resume_week  SMALLINT NOT NULL CHECK (resume_week BETWEEN 1 AND 6),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (paused_from <= resumed_on)
);
CREATE INDEX IF NOT EXISTS idx_program_pauses_program ON tracking.program_pauses(program_id, resumed_on);
