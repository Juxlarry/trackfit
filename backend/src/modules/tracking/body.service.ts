import { pool } from "../../shared/db/pool.js";
import { assertIsoDate, badInput, notFound } from "../../shared/errors.js";
import {
  VISUAL_RANGE, addDaysIso, bodyChange, bodyCheckIssue, navyBodyFat, slotFor, toIsoDate, type BodyMeasure, type BodySlot,
} from "../planning/engine/index.js";
import { getIntake, listCycles } from "../planning/planning.repository.js";

/**
 * Body checks (README "Weekly check-ins, quick edits and body checks",
 * section 3; rules: engine/body.ts). Measurements are health data: they're
 * never part of club posts or shares.
 */

export type BodyFatMethod = "VISUAL" | "NAVY";

export interface BodyCheckRow {
  id: string;
  checkedOn: string;
  cycleNumber: number | null;
  slot: BodySlot | null;
  bodyFatPct: number | null;
  method: BodyFatMethod | null;
  waistCm: number | null;
  neckCm: number | null;
  hipCm: number | null;
  chestCm: number | null;
  armCm: number | null;
  thighCm: number | null;
}

export interface BodyCheckInput {
  checkedOn: string;
  method?: BodyFatMethod | null;
  /** For VISUAL: the slider's value. For NAVY it's worked out here from the tape measurements. */
  bodyFatPct?: number | null;
  waistCm?: number | null;
  neckCm?: number | null;
  hipCm?: number | null;
  chestCm?: number | null;
  armCm?: number | null;
  thighCm?: number | null;
}

const COLS = `id, to_char(checked_on, 'YYYY-MM-DD') AS checked_on, cycle_number, slot, body_fat_pct, method,
  waist_cm, neck_cm, hip_cm, chest_cm, arm_cm, thigh_cm`;
const num = (v: unknown) => (v == null ? null : Number(v));
const toRow = (r: Record<string, unknown>): BodyCheckRow => ({
  id: r.id as string, checkedOn: r.checked_on as string, cycleNumber: r.cycle_number as number | null, slot: r.slot as BodySlot | null,
  bodyFatPct: num(r.body_fat_pct), method: r.method as BodyFatMethod | null, waistCm: num(r.waist_cm), neckCm: num(r.neck_cm),
  hipCm: num(r.hip_cm), chestCm: num(r.chest_cm), armCm: num(r.arm_cm), thighCm: num(r.thigh_cm),
});
const round1 = (n: number | null | undefined) => (n == null ? null : Math.round(n * 10) / 10);

export async function listBodyChecks(userId: string, from?: string | null, to?: string | null): Promise<BodyCheckRow[]> {
  if (from) assertIsoDate(from, "from");
  if (to) assertIsoDate(to, "to");
  const { rows } = await pool.query(
    `SELECT ${COLS} FROM tracking.body_checks
      WHERE user_id = $1 AND ($2::date IS NULL OR checked_on >= $2) AND ($3::date IS NULL OR checked_on <= $3)
      ORDER BY checked_on DESC LIMIT 400`,
    [userId, from ?? null, to ?? null],
  );
  return rows.map(toRow);
}

/** The cycle a date belongs to (latest one starting by 3 days after it), and the slot it fills there. */
async function placeOf(userId: string, date: string): Promise<{ cycleNumber: number | null; slot: BodySlot | null }> {
  const cycles = (await listCycles(userId)).filter((c) => c.startDate <= addDaysIso(date, 3));
  const c = cycles.sort((a, b) => a.startDate.localeCompare(b.startDate) || Number(a.active) - Number(b.active)).at(-1);
  if (!c) return { cycleNumber: null, slot: null };
  return { cycleNumber: c.cycleNumber, slot: date <= addDaysIso(c.endDate, 3) ? slotFor(c.startDate, date) : null };
}

/** Saves the day's body check (one per day: saving again replaces it). */
export async function saveBodyCheck(userId: string, input: BodyCheckInput, today = toIsoDate(new Date())): Promise<BodyCheckRow> {
  assertIsoDate(input.checkedOn, "checkedOn");
  if (input.checkedOn > addDaysIso(today, 1)) throw badInput("A body check can't be in the future.");
  if (input.checkedOn < addDaysIso(today, -730)) throw badInput("A body check can go back up to 2 years.");
  const m: Partial<Record<BodyMeasure, number | null>> = {
    waistCm: round1(input.waistCm), neckCm: round1(input.neckCm), hipCm: round1(input.hipCm),
    chestCm: round1(input.chestCm), armCm: round1(input.armCm), thighCm: round1(input.thighCm),
  };
  let bodyFatPct: number | null = null;
  const method = input.method ?? null;
  if (method === "NAVY") {
    const intake = await getIntake(userId);
    if (!intake) throw notFound("Finish onboarding first: the tape method needs your height.");
    const sex = intake.training.sex;
    bodyFatPct = navyBodyFat({ sex, heightCm: intake.training.heightCm, waistCm: m.waistCm, neckCm: m.neckCm, hipCm: m.hipCm });
    if (bodyFatPct == null) {
      throw badInput(sex === "FEMALE" ? "The tape method needs waist, neck and hips, with the waist plus hips above the neck." : "The tape method needs waist and neck, with the waist above the neck.");
    }
  } else if (method === "VISUAL") {
    const intake = await getIntake(userId);
    const range = VISUAL_RANGE[intake?.training.sex ?? "MALE"];
    const v = input.bodyFatPct;
    if (v == null || v < range.min || v > range.max) throw badInput(`Pick a body fat estimate from ${range.min} to ${range.max}%.`);
    bodyFatPct = Math.round(v);
  } else if (input.bodyFatPct != null) {
    throw badInput("Say how body fat was estimated: VISUAL or NAVY.");
  }
  const issue = bodyCheckIssue({ ...m, bodyFatPct });
  if (issue) throw badInput(issue);
  const place = await placeOf(userId, input.checkedOn);
  const { rows } = await pool.query(
    `INSERT INTO tracking.body_checks (user_id, checked_on, cycle_number, slot, body_fat_pct, method, waist_cm, neck_cm, hip_cm, chest_cm, arm_cm, thigh_cm)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (user_id, checked_on) DO UPDATE SET cycle_number = EXCLUDED.cycle_number, slot = EXCLUDED.slot,
       body_fat_pct = EXCLUDED.body_fat_pct, method = EXCLUDED.method, waist_cm = EXCLUDED.waist_cm, neck_cm = EXCLUDED.neck_cm,
       hip_cm = EXCLUDED.hip_cm, chest_cm = EXCLUDED.chest_cm, arm_cm = EXCLUDED.arm_cm, thigh_cm = EXCLUDED.thigh_cm, updated_at = now()
     RETURNING ${COLS}`,
    [userId, input.checkedOn, place.cycleNumber, place.slot, bodyFatPct, bodyFatPct == null ? null : method,
      m.waistCm, m.neckCm, m.hipCm, m.chestCm, m.armCm, m.thighCm],
  );
  return toRow(rows[0]);
}

export async function deleteBodyCheck(userId: string, id: string): Promise<boolean> {
  const { rowCount } = await pool.query(`DELETE FROM tracking.body_checks WHERE id = $1 AND user_id = $2`, [id, userId]);
  if (!rowCount) throw notFound("That body check doesn't exist.");
  return true;
}

/** Waist and body-fat change across a span (the week-6 check-in's cycle). */
export async function bodyChangeBetween(userId: string, from: string, to: string) {
  const rows = await listBodyChecks(userId, from, to);
  return bodyChange(rows.map((r) => ({ date: r.checkedOn, waistCm: r.waistCm, bodyFatPct: r.bodyFatPct })));
}
