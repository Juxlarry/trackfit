import { badInput, notFound, assertIsoDate } from "../../shared/errors.js";
import type { UserRow } from "../identity/identity.repository.js";
import {
  SCORE_WEIGHTS, addDaysIso, attainment, avg7Kg, daysBetween, expectedWeightKg, isPaused, localDateIn, menuFor, mondayOf,
  scoreDay, weekdayOf, weeklyRateKg, type DayScore, type GoalType, type PlanPause,
} from "../planning/engine/index.js";
import { getIntake } from "../planning/planning.repository.js";
import { getDietaryProfile, listRecipes } from "../nutrition/nutrition.repository.js";
import {
  listActivities, listFoodTotals, listMeals, listNutritionTargets, listPausesFor, listProgramWeeks, listPrograms, listSessions, listSets, listWeighIns,
} from "./progress.repository.js";

/** Longest range one request returns (a little over a year). */
export const MAX_BOARD_DAYS = 400;

export interface BoardCycle {
  cycleNumber: number;
  startDate: string;
  /** The last day this cycle was the plan: its end date, or the day before the next cycle started. */
  endDate: string;
  status: string;
  daysPerWeek: number;
  splitLabel: string;
  sessionWeekdays: number[];
  pauses: PlanPause[];
  kcalTarget: number | null;
  proteinTarget: number | null;
  startKg: number | null;
  endKg: number | null;
}

export interface BoardMeal { slot: string; name: string; status: "EATEN" | "SWAPPED" | "MISSED" | "OPEN" }

export interface BoardDay {
  date: string;
  cycleNumber: number | null;
  future: boolean;
  paused: boolean;
  planned: boolean;
  plannedName: string | null;
  training: { sessions: number; sets: number; plannedSets: number; volumeKg: number; minutes: number; prs: number; avgRpe: number | null; hours: number[]; names: string[] };
  movement: { minutes: number; distanceKm: number; kcal: number; kinds: string[] };
  nutrition: { slots: number; eaten: number; swapped: number; kcalEaten: number; proteinEaten: number; kcalTarget: number; proteinTarget: number; meals: BoardMeal[] } | null;
  body: { weightKg: number | null; avg7Kg: number | null; expectedKg: number | null };
  score: DayScore | null;
  markers: string[];
}

export interface ProgressBoard {
  from: string;
  to: string;
  today: string;
  timeZone: string | null;
  days: BoardDay[];
  cycles: BoardCycle[];
  lifts: { exerciseId: string; name: string; weeks: { weekStart: string; e1rmKg: number }[] }[];
  muscles: { weekStart: string; muscle: string; sets: number }[];
  goal: {
    goal: GoalType;
    targetKg: number | null;
    /** Where the user began (first cycle's start weight). */
    journeyStartKg: number | null;
    cycleStartKg: number | null;
    currentKg: number | null;
    weeklyRateKg: number;
    /** Share of the way from journey start to target, 0–1. */
    attainment: number | null;
    weights: Record<"training" | "nutrition" | "movement" | "body", number>;
  };
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/**
 * Everything the progress board shows, one record per day, scored with the goal's
 * weights. Defaults to the whole history (first cycle's week to the active cycle's end).
 */
export async function getProgressBoard(user: UserRow, args: { from?: string | null; to?: string | null }): Promise<ProgressBoard> {
  const tz = user.timeZone;
  const today = localDateIn(tz);
  const [programs, intake, diet] = await Promise.all([listPrograms(user.id), getIntake(user.id), getDietaryProfile(user.id)]);
  if (!programs.length || !intake || !diet) throw notFound("No plan yet. Finish onboarding first.");

  // Each cycle is the plan from its start until the next one began.
  const ordered = [...programs].sort((a, b) => a.startDate.localeCompare(b.startDate) || a.cycleNumber - b.cycleNumber);
  const spans = ordered
    .map((p, i) => {
      const next = ordered[i + 1];
      const end = next && next.startDate <= p.endDate ? addDaysIso(next.startDate, -1) : p.endDate;
      return { p, end };
    })
    .filter((s) => s.end >= s.p.startDate);

  const lastEnd = spans.reduce((m, s) => (s.end > m ? s.end : m), today);
  const to = args.to ? assertIsoDate(args.to, "to") : lastEnd;
  let from = args.from ? assertIsoDate(args.from, "from") : mondayOf(spans[0]?.p.startDate ?? today);
  if (from > to) throw badInput("from must be on or before to.");
  if (daysBetween(from, to) >= MAX_BOARD_DAYS) from = addDaysIso(to, -(MAX_BOARD_DAYS - 1));

  // Weigh-ins reach back far enough for every cycle's starting average.
  const weighFrom = addDaysIso([from, ...spans.map((s) => s.p.startDate)].sort()[0], -7);
  const ids = spans.map((s) => s.p.id);
  const [weeks, pauses, targets, sessions, sets, acts, meals, foods, weighIns, recipes] = await Promise.all([
    listProgramWeeks(ids), listPausesFor(ids), listNutritionTargets(user.id),
    listSessions(user.id, from, to, tz), listSets(user.id, from, to, tz), listActivities(user.id, from, to),
    listMeals(user.id, from, to), listFoodTotals(user.id, from, to), listWeighIns(user.id, weighFrom, to, tz), listRecipes(),
  ]);

  const t = intake.training;
  const firstWeighIn = (start: string, end: string) => {
    for (let d = start; d <= end && d <= addDaysIso(start, 7); d = addDaysIso(d, 1)) { const v = weighIns.get(d); if (v != null) return v; }
    return null;
  };

  const cycles = spans.map(({ p, end }) => {
    const wk = weeks.filter((w) => w.programId === p.id);
    const nt = targets.get(p.cycleNumber) ?? null;
    const startKg = avg7Kg(weighIns, p.startDate) ?? firstWeighIn(p.startDate, end) ?? (p.status === "ACTIVE" ? t.weightKg : null);
    const lastDay = end < today ? end : today;
    const endKg = lastDay >= p.startDate ? avg7Kg(weighIns, lastDay) : null;
    return {
      cycle: {
        cycleNumber: p.cycleNumber, startDate: p.startDate, endDate: end, status: p.status, daysPerWeek: p.daysPerWeek, splitLabel: p.splitLabel,
        sessionWeekdays: wk.map((w) => w.weekday).sort(), pauses: pauses.filter((x) => x.programId === p.id).map(({ programId: _, ...x }) => x),
        kcalTarget: nt?.kcal ?? null, proteinTarget: nt?.proteinG ?? null, startKg, endKg,
      } satisfies BoardCycle,
      week: new Map(wk.map((w) => [w.weekday, w])),
      rate: startKg != null ? weeklyRateKg({ goal: t.goal, pace: t.pace, weightKg: startKg }) : 0,
    };
  });
  const cycleOn = (d: string) => cycles.find((c) => d >= c.cycle.startDate && d <= c.cycle.endDate) ?? null;

  const group = <T extends { date: string }>(rows: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of rows) m.set(r.date, [...(m.get(r.date) ?? []), r]);
    return m;
  };
  const sessionsBy = group(sessions);
  const actsBy = group(acts);
  const mealsBy = group(meals);

  const days: BoardDay[] = [];
  for (let d = from; d <= to; d = addDaysIso(d, 1)) {
    const c = cycleOn(d);
    const future = d > today;
    const paused = !!c && isPaused(d, c.cycle.pauses);
    const plan = c && !paused ? c.week.get(weekdayOf(d)) : undefined;

    const ss = sessionsBy.get(d) ?? [];
    const training = {
      sessions: ss.length, sets: ss.reduce((a, s) => a + s.sets, 0), plannedSets: plan?.sets ?? 0,
      volumeKg: Math.round(ss.reduce((a, s) => a + s.volumeKg, 0)), minutes: ss.reduce((a, s) => a + (s.minutes ?? 0), 0),
      prs: ss.reduce((a, s) => a + s.prs, 0),
      avgRpe: ss.some((s) => s.avgRpe != null) ? r1(ss.filter((s) => s.avgRpe != null).reduce((a, s) => a + s.avgRpe!, 0) / ss.filter((s) => s.avgRpe != null).length) : null,
      hours: ss.map((s) => s.hour), names: ss.map((s) => s.name ?? "Workout"),
    };
    const aa = actsBy.get(d) ?? [];
    const movement = {
      minutes: aa.reduce((a, x) => a + x.minutes, 0), distanceKm: r1(aa.reduce((a, x) => a + x.distanceKm, 0)),
      kcal: aa.reduce((a, x) => a + x.kcal, 0), kinds: [...new Set(aa.map((x) => x.kind))],
    };

    // Meals: what the plan served that day (with swaps), and which were ticked as eaten.
    let nutrition: BoardDay["nutrition"] = null;
    if (c && !future && c.cycle.kcalTarget != null && c.cycle.proteinTarget != null) {
      const entries = mealsBy.get(d) ?? [];
      const overrides: Record<number, string> = {};
      for (const e of entries) if (e.recipeKey) overrides[e.slotIndex] = e.recipeKey;
      const menu = menuFor(d, diet, { kcal: c.cycle.kcalTarget, proteinG: c.cycle.proteinTarget }, overrides, recipes);
      // A planned meal counts when ticked, or when a logged food replaced it (counted as a swap).
      const food = foods.get(d);
      const eaten = new Set(entries.filter((e) => e.eaten && !e.skipped).map((e) => e.slotIndex));
      const replaced = new Set(food?.replaced ?? []);
      const items = menu.items;
      const ate = items.filter((i) => eaten.has(i.slotIndex));
      const filled = (i: { slotIndex: number }) => eaten.has(i.slotIndex) || replaced.has(i.slotIndex);
      nutrition = {
        slots: items.length, eaten: items.filter(filled).length,
        swapped: items.filter((i) => (eaten.has(i.slotIndex) && overrides[i.slotIndex]) || (!eaten.has(i.slotIndex) && replaced.has(i.slotIndex))).length,
        kcalEaten: ate.reduce((a, i) => a + i.kcal, 0) + (food?.kcal ?? 0),
        proteinEaten: ate.reduce((a, i) => a + i.proteinG, 0) + (food?.proteinG ?? 0),
        kcalTarget: c.cycle.kcalTarget, proteinTarget: c.cycle.proteinTarget,
        meals: items.map((i) => ({
          slot: i.slot, name: i.name,
          status: eaten.has(i.slotIndex) ? (overrides[i.slotIndex] ? "SWAPPED" : "EATEN") : replaced.has(i.slotIndex) ? "SWAPPED" : d < today ? "MISSED" : "OPEN",
        })),
      };
    }

    // Body: the projection runs on training time, so breaks push it back.
    const weightKg = weighIns.get(d) ?? null;
    const avg = future ? null : avg7Kg(weighIns, d);
    let expectedKg: number | null = null;
    let direction: -1 | 0 | 1 = 0;
    if (c && c.cycle.startKg != null && c.rate > 0 && t.targetWeightKg != null) {
      let pausedDays = 0;
      for (const p of c.cycle.pauses) if (p.pausedFrom < d) pausedDays += Math.max(0, daysBetween(p.pausedFrom, p.resumedOn < d ? p.resumedOn : d));
      expectedKg = expectedWeightKg({ startKg: c.cycle.startKg, targetKg: t.targetWeightKg, weeklyRateKg: c.rate, startDate: addDaysIso(c.cycle.startDate, pausedDays) }, d);
      direction = Math.sign(t.targetWeightKg - c.cycle.startKg) as -1 | 0 | 1;
    }

    const score = c && !future && !paused
      ? scoreDay(t.goal, {
        planned: !!plan, plannedSets: training.plannedSets, sessions: training.sessions, sets: training.sets,
        mealSlots: nutrition?.slots ?? 0, mealsEaten: nutrition?.eaten ?? 0, kcalEaten: nutrition?.kcalEaten ?? 0,
        kcalTarget: nutrition?.kcalTarget ?? 0, proteinEaten: nutrition?.proteinEaten ?? 0, proteinTarget: nutrition?.proteinTarget ?? 0,
        activityMinutes: movement.minutes, weighedIn: weightKg != null, avg7Kg: avg, expectedKg, startKg: c.cycle.startKg, direction,
      })
      : null;

    const markers: string[] = [];
    if (training.prs) markers.push("PR");
    if (weightKg != null) markers.push("WEIGH_IN");
    if (c && d === c.cycle.startDate) markers.push("CYCLE_START");
    if (c && d === c.cycle.endDate) markers.push("CYCLE_END");
    if (c?.cycle.pauses.some((p) => p.resumedOn === d)) markers.push("RESUMED");

    days.push({
      date: d, cycleNumber: c?.cycle.cycleNumber ?? null, future, paused, planned: !!plan, plannedName: plan?.name ?? null,
      training, movement, nutrition, body: { weightKg, avg7Kg: avg, expectedKg }, score, markers,
    });
  }

  // Strength: best estimated 1-rep max (Epley) per week for the 6 most-trained lifts.
  const setCount = new Map<string, { name: string; n: number }>();
  for (const s of sets) if (s.weightKg > 0) setCount.set(s.exerciseId, { name: s.name, n: (setCount.get(s.exerciseId)?.n ?? 0) + 1 });
  const top = [...setCount.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 6);
  const lifts = top.map(([exerciseId, { name }]) => {
    const best = new Map<string, number>();
    for (const s of sets) {
      if (s.exerciseId !== exerciseId || s.weightKg <= 0) continue;
      const wk = mondayOf(s.date);
      best.set(wk, Math.max(best.get(wk) ?? 0, s.weightKg * (1 + s.reps / 30)));
    }
    return { exerciseId, name, weeks: [...best.entries()].sort().map(([weekStart, v]) => ({ weekStart, e1rmKg: r1(v) })) };
  });

  // Muscles: sets per muscle group per week.
  const mus = new Map<string, number>();
  for (const s of sets) { const k = `${mondayOf(s.date)}|${s.muscle}`; mus.set(k, (mus.get(k) ?? 0) + 1); }
  const muscles = [...mus.entries()].map(([k, n]) => { const [weekStart, muscle] = k.split("|"); return { weekStart, muscle, sets: n }; })
    .sort((a, b) => a.weekStart.localeCompare(b.weekStart) || a.muscle.localeCompare(b.muscle));

  const active = cycles.find((c) => c.cycle.status === "ACTIVE") ?? cycles.at(-1) ?? null;
  const journeyStartKg = cycles.find((c) => c.cycle.startKg != null)?.cycle.startKg ?? t.weightKg;
  const currentKg = avg7Kg(weighIns, today) ?? [...weighIns.entries()].filter(([d]) => d <= today).sort().at(-1)?.[1] ?? null;
  return {
    from, to, today, timeZone: tz, days, cycles: cycles.map((c) => c.cycle), lifts, muscles,
    goal: {
      goal: t.goal, targetKg: t.targetWeightKg, journeyStartKg, cycleStartKg: active?.cycle.startKg ?? null, currentKg,
      weeklyRateKg: Math.round((active?.rate ?? 0) * 100) / 100,
      attainment: currentKg != null && journeyStartKg != null ? attainment(journeyStartKg, currentKg, t.targetWeightKg) : null,
      weights: SCORE_WEIGHTS[t.goal],
    },
  };
}
