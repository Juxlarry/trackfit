-- Supersets in the plan (README "Weekly check-ins, quick edits and body checks", decision 6).
-- Mirrors prisma/schema.prisma. Apply with `npm run db:migrate`.

-- 30 and 45-minute sessions pair accessory and core work. Partners in a
-- session share a group number (1, 2, …); NULL means straight sets.
ALTER TABLE tracking.workout_template_exercises
  ADD COLUMN IF NOT EXISTS superset_group SMALLINT CHECK (superset_group BETWEEN 1 AND 20);
