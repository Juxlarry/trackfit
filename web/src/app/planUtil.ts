import { CYCLE_DAYS, addDaysIso, daysBetween, mondayOf, weekdayOf } from "@engine";
import type { ActivePlanDto, PlannedSessionDto, SessionSummaryDto } from "../graphql/types";
import { readJson, writeJson } from "../lib/storage";

export { CYCLE_DAYS };

/** Local calendar date (YYYY-MM-DD) of an ISO timestamp. */
export function localDateOf(ts: string): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export const sessionOn = (plan: ActivePlanDto, iso: string): PlannedSessionDto | undefined =>
  plan.sessions.find((s) => s.weekday === weekdayOf(iso));

/** First planned session on or after a date. */
export function firstSessionFrom(plan: ActivePlanDto, iso: string): { session: PlannedSessionDto; date: string; offset: number } {
  for (let k = 0; k < 7; k++) {
    const date = addDaysIso(iso, k);
    const session = sessionOn(plan, date);
    if (session) return { session, date, offset: k };
  }
  return { session: plan.sessions[0], date: iso, offset: 0 };
}

/** Calendar week of the cycle. Prefer useCycle().week, which follows the weeks actually trained. */
export function cycleWeek(plan: ActivePlanDto, today: string): number {
  const n = Math.floor(daysBetween(mondayOf(plan.startDate), today) / 7) + 1;
  return Math.min(6, Math.max(1, n));
}

export const weekDates = (today: string) => [0, 1, 2, 3, 4, 5, 6].map((k) => addDaysIso(mondayOf(today), k));

/** Logged workouts keyed by local date. */
export function sessionsByDate(list: SessionSummaryDto[] | undefined): Map<string, SessionSummaryDto> {
  const m = new Map<string, SessionSummaryDto>();
  for (const s of list ?? []) m.set(localDateOf(s.startedAt), s);
  return m;
}

/** Day 1 essentials the server doesn't track (preview, meal audit), per program. */
export interface LocalFlags {
  previewed?: boolean;
  audit?: { pick: string; size: string };
  /** "Pick up where I left off" was chosen for the break that began after this date. */
  backDismissed?: string;
}
const flagsKey = (programId: string) => `trackfit.flags.${programId}`;
export const readFlags = (programId: string) => readJson<LocalFlags>(flagsKey(programId), {});
export const writeFlags = (programId: string, f: LocalFlags) => writeJson(flagsKey(programId), { ...readFlags(programId), ...f });

export function checkinText(plan: ActivePlanDto, today: string): string {
  const n = daysBetween(today, plan.endDate);
  if (n < 0) return `Cycle ${plan.cycleNumber} ended on ${new Date(plan.endDate + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" })}. Your check-in builds cycle ${plan.cycleNumber + 1}.`;
  if (n === 0) return "Your check-in is ready. It takes 2 minutes.";
  const d = new Date(plan.endDate + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  return `In ${n} days, on ${d}. Three quick questions, then cycle 2 is built from your results.`;
}

export const MUSCLES: Record<string, string[]> = {
  UPPER: ["Chest", "Back", "Shoulders", "Arms"], LOWER: ["Quads", "Glutes", "Hamstrings"], PUSH: ["Chest", "Shoulders", "Triceps"],
  PULL: ["Back", "Biceps", "Rear delts"], LEGS: ["Quads", "Glutes", "Hamstrings"], FULL: ["Full body"],
};
export const musclesFor = (type: string) => [...(MUSCLES[type] ?? ["Full body"]), "Abs & core"];

export const REFETCH_LOGS = ["SessionsBetween", "CycleSessions", "ActivityLogs", "WeightHistory", "LastSets"];

/** "3 weeks", "10 days" */
export function awayText(days: number): string {
  return days < 21 ? `${days} days` : `${Math.round(days / 7)} weeks`;
}
