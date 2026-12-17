-- Body checks (README "Weekly check-ins, quick edits and body checks", section 3).
-- Mirrors prisma/schema.prisma. Apply with `npm run db:migrate`.

-- One body check per day: measurements and a body-fat estimate. Photos live
-- in Firebase Storage. A check within 3 days of a cycle's Day 1, Week 3 or
-- Week 6 fills that slot (its photos are the slot's photos); others are
-- extra entries with their own folder (web/src/lib/media.ts).
CREATE TABLE IF NOT EXISTS tracking.body_checks (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES identity.users(id) ON DELETE CASCADE,
  checked_on    DATE NOT NULL,
  cycle_number  INTEGER,
  slot          TEXT CHECK (slot IN ('Day 1','Week 3','Week 6')),
  body_fat_pct  DOUBLE PRECISION CHECK (body_fat_pct BETWEEN 3 AND 60),
  -- How body fat was estimated: the illustrated slider or the Navy tape method.
  method        TEXT CHECK (method IN ('VISUAL','NAVY')),
  waist_cm      DOUBLE PRECISION CHECK (waist_cm BETWEEN 40 AND 250),
  neck_cm       DOUBLE PRECISION CHECK (neck_cm BETWEEN 20 AND 70),
  hip_cm        DOUBLE PRECISION CHECK (hip_cm BETWEEN 50 AND 250),
  chest_cm      DOUBLE PRECISION CHECK (chest_cm BETWEEN 50 AND 200),
  arm_cm        DOUBLE PRECISION CHECK (arm_cm BETWEEN 15 AND 70),
  thigh_cm      DOUBLE PRECISION CHECK (thigh_cm BETWEEN 25 AND 120),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((body_fat_pct IS NULL) = (method IS NULL)),
  UNIQUE (user_id, checked_on)
);
