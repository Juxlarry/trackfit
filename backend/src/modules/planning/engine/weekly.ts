import { addDaysIso, computeTargets, weeklyRateKg, weightChangeText } from "./engine.js";
import type { EatingAdherence } from "./checkin.js";
import type { TrainingInput, Units } from "./types.js";

/**
 * The weekly nutrition check-in (README "Weekly check-ins, quick edits and body
 * checks", section 1). Pure, shared by the API and the app.
 *
 * Week n's check-in opens on plan day 7n (n = 1…5, day 0 = the start date) and
 * stays open 3 days. Like the week-6 check-in it counts back from endDate, so a
 * break moves it. It looks at the 7 days just finished (week n). Week 1 never
 * adjusts; cutting calories needs the same result two weeks running; easing off
 * when losing too fast needs one. Always offered, never applied without an OK.
 */

export const WEEKLY_WEEKS = 5;
export const WEEKLY_OPEN_DAYS = 3;
export const WEEKLY_STEP_KCAL = 100;
/** Most the weekly changes may add up to within one cycle. */
export const WEEKLY_CYCLE_CAP_KCAL = 300;
/** Same cap the week-6 check-in keeps on the running correction (checkin.ts MAX_OFFSET). */
const RUNNING_CAP_KCAL = 450;
const MIN_WEIGH_INS = 3;
const MIN_EATING_DAYS = 3;
/** A day counts as logged with at least this many meals eaten or logged. */
export const MEALS_FOR_LOGGED_DAY = 2;
/** Maintain and recomp: weekly moves smaller than this are noise. */
const MAINTAIN_BAND_KG = 0.4;
/** Over this share above target, eat to the target before any cut. */
const OVER_TARGET = 0.1;

export interface EatingDay { date: string; kcal: number; meals: number }

/** What was decided at an earlier weekly check-in this cycle. */
export interface WeeklyAnswer { week: number; deltaKcal: number; applied: boolean }

export interface WeeklyInput {
  training: TrainingInput;
  daysPerWeek: number;
  startDate: string;
  endDate: string;
  /** The check-in's week, 1…5. */
  week: number;
  weights: { date: string; kg: number }[];
  eatingDays: EatingDay[];
  currentKcal: number;
  kcalOffset: number;
  answers: WeeklyAnswer[];
  /** "How did eating go?", once answered. Hard never cuts. */
  eating?: EatingAdherence | null;
  units?: Units;
}

export type WeeklyStatus = "NOT_ENOUGH" | "HOLD" | "OFFER";

export interface WeeklyResult {
  week: number;
  opensOn: string;
  closesOn: string;
  status: WeeklyStatus;
  weighIns: number;
  eatingDays: number;
  /** What's still needed, when status is NOT_ENOUGH. */
  missingWeighIns: number;
  missingEatingDays: number;
  /** This week's average weigh-in. */
  avgKg: number | null;
  /** Change per week against the comparison week (or the start weight in week 1). */
  changeKg: number | null;
  /** Signed weekly change the plan aims for (0 for maintain, recomp, fitness). */
  plannedKg: number;
  /** Average logged intake over the logged days, or null when none. */
  intakeKcal: number | null;
  deltaKcal: number;
  currentKcal: number;
  newKcal: number;
  /** The running correction (generated_programs.kcal_offset) if the offer is applied. */
  newKcalOffset: number;
  headline: string;
  reason: string;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const kcalText = (n: number) => n.toLocaleString("en-GB");

/** The day week n's check-in opens: plan day 7n, counted back from endDate (a break moves it). */
export function weeklyCheckinOpensOn(endDate: string, week: number): string {
  return addDaysIso(endDate, 7 * week - 41);
}

/** The 7 days a week's check-in looks at: the week just finished. */
export function weeklyWindow(endDate: string, week: number): { from: string; to: string } {
  const opens = weeklyCheckinOpensOn(endDate, week);
  return { from: addDaysIso(opens, -7), to: addDaysIso(opens, -1) };
}

/** The weekly check-in open on `today`, if any. */
export function openWeeklyCheckin(endDate: string, today: string): number | null {
  for (let w = 1; w <= WEEKLY_WEEKS; w++) {
    const opens = weeklyCheckinOpensOn(endDate, w);
    if (today >= opens && today <= addDaysIso(opens, WEEKLY_OPEN_DAYS - 1)) return w;
  }
  return null;
}

/** Weigh-ins in a window, one per day (a day's weigh-ins are averaged first). */
function dayWeights(weights: WeeklyInput["weights"], from: string, to: string): number[] {
  const byDay = new Map<string, number[]>();
  for (const w of weights) if (w.date >= from && w.date <= to) byDay.set(w.date, [...(byDay.get(w.date) ?? []), w.kg]);
  return [...byDay.values()].map(avg);
}

/**
 * Which way calories should go for a weekly change: −1 cut, +1 more, 0 hold.
 * planned is the signed weekly change the plan aims for.
 */
export function weeklySignal(goal: TrainingInput["goal"], changeKg: number, planned: number): -1 | 0 | 1 {
  const pace = Math.abs(planned);
  if (goal === "LOSE_FAT" && pace > 0) {
    const lost = -changeKg;
    if (lost < pace * 0.5) return -1;
    if (lost > pace * 1.5) return 1;
    return 0;
  }
  if (goal === "BUILD_MUSCLE" && pace > 0) {
    if (changeKg < pace * 0.5) return 1;
    if (changeKg > pace * 1.5) return -1;
    return 0;
  }
  if (changeKg > MAINTAIN_BAND_KG) return -1;
  if (changeKg < -MAINTAIN_BAND_KG) return 1;
  return 0;
}

/** Weekly change in kg for week n, against the latest earlier week with enough weigh-ins. Week 1 compares with the start weight. */
function weekChange(i: WeeklyInput, week: number): { avgKg: number | null; changeKg: number | null } {
  const { from, to } = weeklyWindow(i.endDate, week);
  const mine = dayWeights(i.weights, from, to);
  if (mine.length < MIN_WEIGH_INS) return { avgKg: mine.length ? round1(avg(mine)) : null, changeKg: null };
  const now = avg(mine);
  if (week === 1) {
    const near = dayWeights(i.weights, addDaysIso(i.startDate, -3), i.startDate);
    const startKg = near.length ? avg(near) : i.training.weightKg;
    return { avgKg: round1(now), changeKg: round1(now - startKg) };
  }
  for (let m = week - 1; m >= 1; m--) {
    const w = weeklyWindow(i.endDate, m);
    const before = dayWeights(i.weights, w.from, w.to);
    if (before.length >= MIN_WEIGH_INS) return { avgKg: round1(now), changeKg: round1((now - avg(before)) / (week - m)) };
  }
  return { avgKg: round1(now), changeKg: null };
}

export function weeklyCheck(i: WeeklyInput): WeeklyResult {
  const units = i.units ?? "METRIC";
  const opensOn = weeklyCheckinOpensOn(i.endDate, i.week);
  const { from, to } = weeklyWindow(i.endDate, i.week);
  const weighIns = dayWeights(i.weights, from, to).length;
  const logged = i.eatingDays.filter((d) => d.date >= from && d.date <= to && d.meals >= MEALS_FOR_LOGGED_DAY);
  const intakeKcal = logged.length ? Math.round(avg(logged.map((d) => d.kcal))) : null;
  const sign = i.training.goal === "LOSE_FAT" ? -1 : i.training.goal === "BUILD_MUSCLE" ? 1 : 0;
  const plannedKg = round1(sign * weeklyRateKg(i.training));
  const { avgKg, changeKg } = weekChange(i, i.week);
  const base = {
    week: i.week, opensOn, closesOn: addDaysIso(opensOn, WEEKLY_OPEN_DAYS - 1),
    weighIns, eatingDays: logged.length,
    missingWeighIns: Math.max(0, MIN_WEIGH_INS - weighIns), missingEatingDays: Math.max(0, MIN_EATING_DAYS - logged.length),
    avgKg, changeKg, plannedKg, intakeKcal, currentKcal: i.currentKcal, newKcalOffset: i.kcalOffset,
  };
  const stays = `Your target stays at ${kcalText(i.currentKcal)} kcal this week.`;
  const hold = (reason: string): WeeklyResult => ({ ...base, status: "HOLD", deltaKcal: 0, newKcal: i.currentKcal, headline: stays, reason });

  if (base.missingWeighIns || base.missingEatingDays) {
    const need = [
      base.missingWeighIns ? `${base.missingWeighIns} more weigh-in${base.missingWeighIns > 1 ? "s" : ""}` : "",
      base.missingEatingDays ? `${base.missingEatingDays} more day${base.missingEatingDays > 1 ? "s" : ""} of logged meals` : "",
    ].filter(Boolean).join(" and ");
    return {
      ...base, status: "NOT_ENOUGH", deltaKcal: 0, newKcal: i.currentKcal, headline: stays,
      reason: `A change needs ${MIN_WEIGH_INS} weigh-ins and ${MIN_EATING_DAYS} days with at least ${MEALS_FOR_LOGGED_DAY} meals logged in the week. This week needed ${need}.`,
    };
  }
  if (changeKg == null) return hold("There's no earlier week with enough weigh-ins to compare with yet.");

  const pace = plannedKg ? ` against a plan of ${weightChangeText(plannedKg, units)}` : "";
  const moved = `${weightChangeText(changeKg, units)} this week${pace}.`;
  if (i.week === 1) return hold(`${moved} The first week's change is mostly water and food volume, so changes start next week.`);

  const signal = weeklySignal(i.training.goal, changeKg, plannedKg);
  if (signal === 0) return hold(`${moved} Right on track.`);

  if (signal < 0) {
    const prev = i.answers.find((a) => a.week === i.week - 1);
    const prevChange = i.week - 1 >= 2 ? weekChange(i, i.week - 1).changeKg : null;
    const twoInARow = prevChange != null && weeklySignal(i.training.goal, prevChange, plannedKg) < 0 && !(prev?.applied && prev.deltaKcal !== 0);
    if (!twoInARow) return hold(`${moved} One slow week is often water, so we'll look again next week before changing anything.`);
    if (intakeKcal != null && intakeKcal > i.currentKcal * (1 + OVER_TARGET)) {
      return hold(`${moved} You averaged ${kcalText(intakeKcal)} kcal against ${kcalText(i.currentKcal)}. Hitting the target is the next step.`);
    }
    if (i.eating === "HARD") return hold(`${moved} You said eating to plan was hard, so the target doesn't get stricter. Swap meals freely in Fuel.`);
  }

  const delta = signal * WEEKLY_STEP_KCAL;
  const used = i.answers.filter((a) => a.applied).reduce((s, a) => s + a.deltaKcal, 0);
  if (Math.abs(used + delta) > WEEKLY_CYCLE_CAP_KCAL || Math.abs(i.kcalOffset + delta) > RUNNING_CAP_KCAL) {
    return hold(`${moved} Weekly changes have reached their limit for this cycle. Your week-6 check-in looks at the whole picture.`);
  }
  const newKcal = computeTargets(i.training, i.daysPerWeek, i.kcalOffset + delta).kcal;
  if (newKcal === i.currentKcal || Math.sign(newKcal - i.currentKcal) !== signal) return hold(`${moved} Your target is already at the lowest we plan for, so it stays.`);

  const verb = newKcal < i.currentKcal ? "Lower" : "Raise";
  const why = newKcal < i.currentKcal ? "progress has been slower than planned two weeks running" : "that's faster than is sustainable";
  return {
    ...base, status: "OFFER", deltaKcal: newKcal - i.currentKcal, newKcal, newKcalOffset: i.kcalOffset + delta,
    headline: `${verb} your target to ${kcalText(newKcal)} kcal?`,
    reason: `${moved} ${why[0].toUpperCase()}${why.slice(1)}, so ${Math.abs(newKcal - i.currentKcal)} kcal ${newKcal < i.currentKcal ? "less" : "more"} a day.`,
  };
}
