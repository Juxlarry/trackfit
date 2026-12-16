import { addDaysIso, daysBetween, mondayOf, weekdayOf } from "./engine.js";
import type { GoalType } from "./types.js";

// ── Progress board: day score, goal pace, and grid layouts ─────────────
// Shared by the server (progressBoard query) and the web app's 3D board.

export type ScorePart = "training" | "nutrition" | "movement" | "body";
export const SCORE_PARTS: readonly ScorePart[] = ["training", "nutrition", "movement", "body"];

/** Points each part is worth (they add up to 100), by goal: what drives results differs. */
export const SCORE_WEIGHTS: Record<GoalType, Record<ScorePart, number>> = {
  LOSE_FAT: { training: 35, nutrition: 35, movement: 20, body: 10 },
  BUILD_MUSCLE: { training: 45, nutrition: 30, movement: 10, body: 15 },
  RECOMP: { training: 40, nutrition: 35, movement: 10, body: 15 },
  FITNESS: { training: 40, nutrition: 20, movement: 30, body: 10 },
  MAINTAIN: { training: 35, nutrition: 30, movement: 25, body: 10 },
};

export interface DayInputs {
  /** A session was planned for this weekday. */
  planned: boolean;
  /** Sets in the planned session (0 when unknown). */
  plannedSets: number;
  sessions: number;
  sets: number;
  mealSlots: number;
  mealsEaten: number;
  kcalEaten: number;
  kcalTarget: number;
  proteinEaten: number;
  proteinTarget: number;
  activityMinutes: number;
  weighedIn: boolean;
  avg7Kg: number | null;
  /** Projected weight for the day, when the goal has a pace. */
  expectedKg: number | null;
  /** Where the cycle started, for goals without a pace (stay near it). */
  startKg: number | null;
  /** -1 losing, +1 gaining, 0 holding. */
  direction: -1 | 0 | 1;
}

export interface DayScore { total: number; training: number; nutrition: number; movement: number; body: number }

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** Each part as a share from 0 to 1, before weighting. */
export function scoreShares(goal: GoalType, d: DayInputs): Record<ScorePart, number> {
  // Training: a planned session done (partial sets = partial credit), or a rest day kept.
  let training = 1;
  if (d.planned) {
    if (d.sessions === 0) training = 0;
    else training = d.plannedSets > 0 ? Math.max(0.25, clamp01(d.sets / d.plannedSets)) : 1;
  }

  // Nutrition: 70% for planned meals ticked, 30% for landing the day's number.
  // Muscle goals are judged on protein; everyone else on calories within ±10%.
  let nutrition = 0;
  if (d.mealSlots > 0) {
    const share = clamp01(d.mealsEaten / d.mealSlots);
    let bonus: number;
    if (goal === "BUILD_MUSCLE" || goal === "RECOMP") {
      bonus = d.proteinTarget > 0 ? clamp01(d.proteinEaten / (d.proteinTarget * 0.9)) : 0;
    } else {
      const dev = d.kcalTarget > 0 ? Math.abs(d.kcalEaten - d.kcalTarget) / d.kcalTarget : 1;
      bonus = dev <= 0.1 ? 1 : dev >= 0.3 ? 0 : 1 - (dev - 0.1) / 0.2;
    }
    nutrition = 0.7 * share + 0.3 * bonus;
  }

  const movement = clamp01(d.activityMinutes / 30);

  // Body: half for weighing in, half for the 7-day average being on pace.
  let onPace = 0;
  if (d.avg7Kg != null) {
    if (d.expectedKg != null && d.direction !== 0) onPace = (d.avg7Kg - d.expectedKg) * d.direction >= -0.3 ? 1 : 0;
    else if (d.startKg != null) onPace = Math.abs(d.avg7Kg - d.startKg) <= 1.5 ? 1 : 0;
  }
  const body = 0.5 * (d.weighedIn ? 1 : 0) + 0.5 * onPace;

  return { training, nutrition, movement, body };
}

export function scoreDay(goal: GoalType, d: DayInputs): DayScore {
  const s = scoreShares(goal, d);
  const w = SCORE_WEIGHTS[goal];
  const pts = (p: ScorePart) => Math.round(s[p] * w[p] * 10) / 10;
  const out = { training: pts("training"), nutrition: pts("nutrition"), movement: pts("movement"), body: pts("body") };
  return {
    total: Math.round(out.training + out.nutrition + out.movement + out.body),
    training: Math.round(out.training), nutrition: Math.round(out.nutrition), movement: Math.round(out.movement), body: Math.round(out.body),
  };
}

// ── Goal pace ──────────────────────────────────────────────────────────

/**
 * Projected weight on a date: straight line from the cycle's start weight at the goal's
 * weekly rate, slowed by the same ×1.08 the projection uses, stopping at the target.
 */
export function expectedWeightKg(
  p: { startKg: number; targetKg: number | null; weeklyRateKg: number; startDate: string },
  iso: string,
): number | null {
  if (p.targetKg == null || !p.weeklyRateKg) return null;
  const dir = Math.sign(p.targetKg - p.startKg);
  if (dir === 0) return p.targetKg;
  const weeks = Math.max(0, daysBetween(p.startDate, iso)) / 7;
  const v = p.startKg + (dir * p.weeklyRateKg * weeks) / 1.08;
  return Math.round((dir < 0 ? Math.max(p.targetKg, v) : Math.min(p.targetKg, v)) * 100) / 100;
}

/** Share of the way from start to target (0–1), or null without a target. */
export function attainment(startKg: number, currentKg: number, targetKg: number | null): number | null {
  if (targetKg == null || Math.abs(targetKg - startKg) < 0.1) return null;
  return Math.max(0, Math.min(1, (currentKg - startKg) / (targetKg - startKg)));
}

/** Average of the weigh-ins in the 7 days ending on `iso`, or null. `byDate` holds each day's last weigh-in. */
export function avg7Kg(byDate: ReadonlyMap<string, number>, iso: string): number | null {
  let sum = 0;
  let n = 0;
  for (let k = 0; k < 7; k++) {
    const v = byDate.get(addDaysIso(iso, -k));
    if (v != null) { sum += v; n++; }
  }
  return n ? Math.round((sum / n) * 100) / 100 : null;
}

// ── Layouts: where each day sits on the board ──────────────────────────
// Grid units: x is the column (weekday), z is the row (week). The 3D view
// centres and spaces them; these only decide the arrangement.

export type BoardView =
  | { kind: "week"; monday: string }
  | { kind: "month"; month: string } // YYYY-MM
  | { kind: "cycle"; startDate: string; endDate: string }
  | { kind: "all"; cycles: readonly { startDate: string; endDate: string }[] };

export interface CellPos { x: number; z: number }

/** Weeks (rows) from the Monday of `start` through `end`. */
export function weekRows(start: string, end: string): number {
  return Math.max(1, Math.ceil((daysBetween(mondayOf(start), end) + 1) / 7));
}

/** Gap, in rows, between cycle boards in the all-time view. */
export const ALL_TIME_GAP = 2;

/** Position of a date in a view, or null when the view doesn't show it. */
export function cellPosition(view: BoardView, iso: string): CellPos | null {
  const x = weekdayOf(iso);
  switch (view.kind) {
    case "week":
      return iso >= view.monday && iso <= addDaysIso(view.monday, 6) ? { x, z: 0 } : null;
    case "month": {
      if (iso.slice(0, 7) !== view.month) return null;
      const first = `${view.month}-01`;
      return { x, z: Math.floor(daysBetween(mondayOf(first), iso) / 7) };
    }
    case "cycle": {
      const top = mondayOf(view.startDate);
      if (iso < top || iso > addDaysIso(mondayOf(view.endDate), 6)) return null;
      return { x, z: Math.floor(daysBetween(top, iso) / 7) };
    }
    case "all": {
      let offset = 0;
      for (const c of view.cycles) {
        const pos = cellPosition({ kind: "cycle", ...c }, iso);
        if (pos && iso >= c.startDate && iso <= c.endDate) return { x: pos.x, z: pos.z + offset };
        offset += weekRows(c.startDate, c.endDate) + ALL_TIME_GAP;
      }
      return null;
    }
  }
}

/** Rows a view spans (for centring the board). */
export function viewRows(view: BoardView): number {
  switch (view.kind) {
    case "week": return 1;
    case "month": {
      const first = `${view.month}-01`;
      const [y, m] = view.month.split("-").map(Number);
      const last = addDaysIso(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}-01`, -1);
      return weekRows(first, last);
    }
    case "cycle": return weekRows(view.startDate, view.endDate);
    case "all": return view.cycles.reduce((a, c) => a + weekRows(c.startDate, c.endDate) + ALL_TIME_GAP, 0) - (view.cycles.length ? ALL_TIME_GAP : 0);
  }
}
