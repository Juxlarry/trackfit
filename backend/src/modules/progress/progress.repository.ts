import { pool } from "../../shared/db/pool.js";

// Read-only queries behind the progress board. Workout and weigh-in days are
// grouped by the user's local date ($tz; the database zone when unknown).

const TZ = (n: number) => `COALESCE($${n}::text, current_setting('TimeZone'))`;
/** started_at within local dates $2..$3 (inclusive) in zone $4. */
const IN_RANGE = (col: string) =>
  `${col} >= ($2::date::timestamp AT TIME ZONE ${TZ(4)}) AND ${col} < (($3::date + 1)::timestamp AT TIME ZONE ${TZ(4)})`;
const LOCAL_DATE = (col: string) => `to_char((${col} AT TIME ZONE ${TZ(4)})::date, 'YYYY-MM-DD')`;

export interface BoardProgramRow {
  id: string;
  cycleNumber: number;
  startDate: string;
  endDate: string;
  status: string;
  daysPerWeek: number;
  splitLabel: string;
}

export async function listPrograms(userId: string): Promise<BoardProgramRow[]> {
  const { rows } = await pool.query(
    `SELECT id, cycle_number, to_char(start_date,'YYYY-MM-DD') AS s, to_char(end_date,'YYYY-MM-DD') AS e, status, days_per_week, split_label
     FROM tracking.generated_programs WHERE user_id = $1 ORDER BY start_date, cycle_number`,
    [userId],
  );
  return rows.map((r) => ({
    id: r.id, cycleNumber: r.cycle_number, startDate: r.s, endDate: r.e, status: r.status, daysPerWeek: r.days_per_week, splitLabel: r.split_label,
  }));
}

/** Each program's latest generated week (the set saved last): weekday, session name, planned sets. */
export async function listProgramWeeks(programIds: string[]): Promise<{ programId: string; weekday: number; name: string; sets: number }[]> {
  if (!programIds.length) return [];
  const { rows } = await pool.query(
    `SELECT t.program_id, t.weekday, t.name, COALESCE(SUM(e.target_sets), 0)::int AS sets
     FROM tracking.workout_templates t
     LEFT JOIN tracking.workout_template_exercises e ON e.template_id = t.id
     WHERE t.program_id = ANY($1::uuid[]) AND t.weekday IS NOT NULL
       AND t.created_at = (SELECT max(t2.created_at) FROM tracking.workout_templates t2 WHERE t2.program_id = t.program_id)
     GROUP BY t.program_id, t.weekday, t.name`,
    [programIds],
  );
  return rows.map((r) => ({ programId: r.program_id, weekday: r.weekday, name: r.name, sets: r.sets }));
}

export async function listPausesFor(programIds: string[]): Promise<{ programId: string; pausedFrom: string; resumedOn: string; resumeWeek: number }[]> {
  if (!programIds.length) return [];
  const { rows } = await pool.query(
    `SELECT program_id, to_char(paused_from,'YYYY-MM-DD') AS f, to_char(resumed_on,'YYYY-MM-DD') AS r, resume_week
     FROM tracking.program_pauses WHERE program_id = ANY($1::uuid[]) ORDER BY resumed_on`,
    [programIds],
  );
  return rows.map((r) => ({ programId: r.program_id, pausedFrom: r.f, resumedOn: r.r, resumeWeek: r.resume_week }));
}

/** Calorie and protein targets per cycle (the last plan saved for each). */
export async function listNutritionTargets(userId: string): Promise<Map<number, { kcal: number; proteinG: number }>> {
  const { rows } = await pool.query(
    `SELECT DISTINCT ON (cycle_number) cycle_number, daily_kcal, protein_g
     FROM nutrition.nutrition_plans WHERE user_id = $1 ORDER BY cycle_number, created_at DESC`,
    [userId],
  );
  return new Map(rows.map((r) => [r.cycle_number as number, { kcal: r.daily_kcal as number, proteinG: r.protein_g as number }]));
}

export interface BoardSessionRow {
  date: string;
  hour: number;
  name: string | null;
  minutes: number | null;
  sets: number;
  volumeKg: number;
  avgRpe: number | null;
  prs: number;
}

export async function listSessions(userId: string, from: string, to: string, tz: string | null): Promise<BoardSessionRow[]> {
  const { rows } = await pool.query(
    `SELECT ${LOCAL_DATE("ws.started_at")} AS d,
            extract(hour FROM ws.started_at AT TIME ZONE ${TZ(4)})::int AS h,
            t.name, ws.duration_minutes,
            (SELECT count(*) FROM tracking.set_logs s WHERE s.session_id = ws.id)::int AS sets,
            (SELECT COALESCE(sum(s.reps * s.weight_kg), 0) FROM tracking.set_logs s WHERE s.session_id = ws.id)::float AS vol,
            (SELECT avg(s.rpe) FROM tracking.set_logs s WHERE s.session_id = ws.id)::float AS rpe,
            (SELECT count(*) FROM tracking.milestones m WHERE m.session_id = ws.id)::int AS prs
     FROM tracking.workout_sessions ws
     LEFT JOIN tracking.workout_templates t ON t.id = ws.template_id
     WHERE ws.user_id = $1 AND ${IN_RANGE("ws.started_at")}
     ORDER BY ws.started_at`,
    [userId, from, to, tz],
  );
  return rows.map((r) => ({
    date: r.d, hour: r.h, name: r.name, minutes: r.duration_minutes, sets: r.sets, volumeKg: r.vol, avgRpe: r.rpe == null ? null : r.rpe, prs: r.prs,
  }));
}

export interface BoardSetRow { date: string; exerciseId: string; name: string; muscle: string; reps: number; weightKg: number }

export async function listSets(userId: string, from: string, to: string, tz: string | null): Promise<BoardSetRow[]> {
  const { rows } = await pool.query(
    `SELECT ${LOCAL_DATE("ws.started_at")} AS d, sl.exercise_id, e.name, e.muscle_group::text AS mg, sl.reps, sl.weight_kg
     FROM tracking.set_logs sl
     JOIN tracking.workout_sessions ws ON ws.id = sl.session_id
     JOIN tracking.exercises e ON e.id = sl.exercise_id
     WHERE ws.user_id = $1 AND ${IN_RANGE("ws.started_at")}`,
    [userId, from, to, tz],
  );
  return rows.map((r) => ({ date: r.d, exerciseId: r.exercise_id, name: r.name, muscle: r.mg, reps: r.reps, weightKg: Number(r.weight_kg) }));
}

export async function listActivities(userId: string, from: string, to: string) {
  const { rows } = await pool.query(
    `SELECT to_char(performed_on,'YYYY-MM-DD') AS d, kind, duration_minutes, distance_km, kcal
     FROM tracking.activity_logs WHERE user_id = $1 AND performed_on BETWEEN $2 AND $3`,
    [userId, from, to],
  );
  return rows.map((r) => ({
    date: r.d as string, kind: r.kind as string, minutes: r.duration_minutes as number,
    distanceKm: r.distance_km == null ? 0 : Number(r.distance_km), kcal: (r.kcal as number | null) ?? 0,
  }));
}

export async function listMeals(userId: string, from: string, to: string) {
  const { rows } = await pool.query(
    `SELECT to_char(entry_date,'YYYY-MM-DD') AS d, slot_index, recipe_key, eaten, skipped
     FROM nutrition.meal_entries WHERE user_id = $1 AND entry_date BETWEEN $2 AND $3`,
    [userId, from, to],
  );
  return rows.map((r) => ({
    date: r.d as string, slotIndex: r.slot_index as number, recipeKey: r.recipe_key as string | null, eaten: r.eaten as boolean, skipped: r.skipped as boolean,
  }));
}

/** Foods logged each day (Fuel's food log): totals, and the planned meals they replaced. */
export async function listFoodTotals(userId: string, from: string, to: string): Promise<Map<string, { kcal: number; proteinG: number; replaced: number[] }>> {
  const { rows } = await pool.query(
    `SELECT to_char(entry_date,'YYYY-MM-DD') AS d, sum(kcal)::int AS kcal, sum(protein_g)::int AS p,
            array_remove(array_agg(DISTINCT replaced_slot_index), NULL) AS replaced
     FROM nutrition.food_logs WHERE user_id = $1 AND entry_date BETWEEN $2 AND $3 GROUP BY entry_date`,
    [userId, from, to],
  );
  return new Map(rows.map((r) => [r.d as string, { kcal: r.kcal as number, proteinG: r.p as number, replaced: (r.replaced as number[]).map(Number) }]));
}

/** The last weigh-in of each local day. */
export async function listWeighIns(userId: string, from: string, to: string, tz: string | null): Promise<Map<string, number>> {
  const { rows } = await pool.query(
    `SELECT DISTINCT ON (d) d, weight_kg FROM (
       SELECT ${LOCAL_DATE("recorded_at")} AS d, recorded_at, weight_kg
       FROM tracking.weight_entries WHERE user_id = $1 AND ${IN_RANGE("recorded_at")}
     ) w ORDER BY d, recorded_at DESC`,
    [userId, from, to, tz],
  );
  return new Map(rows.map((r) => [r.d as string, Number(r.weight_kg)]));
}
