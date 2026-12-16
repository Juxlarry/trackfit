import { addDaysIso, daysBetween, mondayOf, weekdayOf } from "./engine.js";
import { checkinOpen } from "./checkin.js";

// ── Cycle timeline: breaks, training week, returning loads ─────────────
// Shared by the server and the web app (imported there as @engine).

export const CYCLE_DAYS = 42; // 6-week cycle (spec §4.8.7, §9.4)
export const CYCLE_WEEKS = 6;
/** Days without a logged workout before the app treats the user as coming back from a break. */
export const BREAK_DAYS = 14;

/** A break in a cycle: no training from pausedFrom, then picked up on resumedOn at resumeWeek. */
export interface PlanPause {
  pausedFrom: string;
  resumedOn: string;
  resumeWeek: number;
}

/** Days inside a break don't count as missed sessions. */
export function isPaused(iso: string, pauses: readonly PlanPause[] | undefined): boolean {
  return !!pauses?.some((p) => iso >= p.pausedFrom && iso < p.resumedOn);
}

export function latestPause(pauses: readonly PlanPause[] | undefined): PlanPause | null {
  if (!pauses?.length) return null;
  return [...pauses].sort((a, b) => a.resumedOn.localeCompare(b.resumedOn)).at(-1)!;
}

/** Resuming at `week` on `resumedOn`: the weeks left (week … 6) run from that day. */
export function resumedEndDate(resumedOn: string, week: number): string {
  return addDaysIso(resumedOn, (CYCLE_WEEKS - week + 1) * 7 - 1);
}

/**
 * The week of the cycle (1–6) the user has actually reached, counted from weeks
 * trained rather than the calendar. A past week counts once at least half of its
 * planned sessions were logged (any logged workout that week counts, so moved
 * days are fine). A break doesn't push someone into the hardest weeks untrained.
 * After a resume, counting restarts from the resume day at the week resumed.
 */
export function trainingWeek(
  plan: { startDate: string; sessionWeekdays: readonly number[]; pauses?: readonly PlanPause[] },
  today: string,
  trainedDates: ReadonlySet<string>,
): number {
  const resume = latestPause(plan.pauses);
  const from = resume?.resumedOn ?? plan.startDate;
  let completed = resume ? resume.resumeWeek - 1 : 0;
  const thisMonday = mondayOf(today);
  for (let mon = mondayOf(from); mon < thisMonday && completed < CYCLE_WEEKS; mon = addDaysIso(mon, 7)) {
    let planned = 0;
    let done = 0;
    for (let k = 0; k < 7; k++) {
      const d = addDaysIso(mon, k);
      if (d < from) continue;
      if (plan.sessionWeekdays.includes(weekdayOf(d))) planned++;
      if (trainedDates.has(d)) done++;
    }
    if (planned > 0 && done * 2 >= planned) completed++;
  }
  return Math.min(CYCLE_WEEKS, completed + 1);
}

export interface CycleStatus {
  /** Today is before the plan's start date. */
  upcoming: boolean;
  /** The check-in can be done (from day 40, counted back from endDate: engine/checkin.ts). */
  checkinOpen: boolean;
  /** The cycle's last day has passed. */
  ended: boolean;
  /** Days since the last workout, or since the start date if none was logged since. */
  daysAway: number;
  /** Away for BREAK_DAYS or more while the plan was running. */
  onBreak: boolean;
}

export function cycleStatus(
  plan: { startDate: string; endDate: string; pauses?: readonly PlanPause[] },
  today: string,
  lastTrained: string | null,
): CycleStatus {
  const upcoming = today < plan.startDate;
  // Time away counts from the last workout, the start date or the last resume, whichever is latest.
  const from = latestPause(plan.pauses)?.resumedOn ?? plan.startDate;
  const since = lastTrained && lastTrained > from ? lastTrained : from;
  const daysAway = upcoming ? 0 : Math.max(0, daysBetween(since, today));
  return {
    upcoming,
    checkinOpen: checkinOpen(plan.startDate, today, plan.endDate),
    ended: today > plan.endDate,
    daysAway,
    onBreak: !upcoming && daysAway >= BREAK_DAYS,
  };
}

/** Share of the last logged load to suggest after time off: full for 3 weeks, then eased back. */
export function returnLoadFactor(daysSinceLastTime: number): number {
  if (daysSinceLastTime <= 21) return 1;
  if (daysSinceLastTime <= 56) return 0.9;
  return 0.8;
}

/** The last logged load, eased for time off and rounded down to a loadable step (2.5 kg, or 1 kg under 20 kg). */
export function returningLoadKg(lastKg: number, daysSinceLastTime: number): number {
  const f = returnLoadFactor(daysSinceLastTime);
  if (f === 1 || lastKg <= 0) return lastKg;
  const step = lastKg >= 20 ? 2.5 : 1;
  return Math.max(step, Math.floor((lastKg * f) / step) * step);
}
