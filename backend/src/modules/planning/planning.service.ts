import { pool } from "../../shared/db/pool.js";
import { getMailer } from "../../shared/email/mailer.js";
import { eventBus } from "../../shared/events/bus.js";
import { badInput, notFound, assertIsoDate } from "../../shared/errors.js";
import type { UserRow } from "../identity/identity.repository.js";
import {
  addDaysIso, adaptations, buildWeek, computeProjection, computeTargets, dayRange, generatePlan, isScreenedOut, mondayOf,
  restSuggestion, suggestLoadKg, swapIssue, swappedOrder, toIsoDate, validateDiet, validateIntake, validateTraining, weekTypes, weekdayOf,
  PLACEHOLDER_DIET, quickTraining, progressionOffer, type ProgressionOffer, exerciseSwapOptions, swapFilters, type SwapFilter,
  type DaySwap, type DietInput, type FuelLifestyle, type GeneratedPlan, type HealthScreening, type IntakeSection, type TrainingBasics,
  type TrainingDetails, type TrainingInput, CYCLE_WEEKS, latestPause, resumedEndDate,
  EQUIPMENT_TAGS, addableExercises, patternOf, swapEquipment, withoutEquipment, type EquipmentTag,
} from "./engine/index.js";
import {
  archiveActiveProgram, deactivateProgramTemplates, deletePauses, deleteScheduleSwaps, insertPause, listPauses, getActiveProgram, getIntake, insertGeneratedTemplates,
  insertProgram, insertScheduleSwap, emailTakenByOther, listActiveSessions, listScheduleSwaps, lockProgram, markOnboarded,
  exerciseIdsByName, exerciseLogHistory, userUnits, resetTemplateExercise, saveFuelLifestyle, saveTrainingDetails, swapTemplateExercise, setReminderTime, templateLoggedNear, updateProgramSchedule, upsertHealthScreening, upsertIntake,
  type IntakeExtras, type PauseRow, type ScheduleSwapRow, type StoredSession,
} from "./planning.repository.js";
import {
  archiveActiveNutritionPlan, getActiveNutritionPlan, getDietaryProfile, insertNutritionPlan,
  updateActiveNutritionTargets, upsertDietaryProfile, type DietExtras,
} from "../nutrition/nutrition.repository.js";
import { welcomeEmail } from "./welcome-email.js";

export const CYCLE_DAYS = 42; // 6-week cycle (spec §4.8.7, §9.4)
export const todayIso = () => toIsoDate(new Date());

/** Start dates: from yesterday (time-zone slack) up to 4 weeks out (onboarding-flow.md). */
function checkStartDate(startIso: string) {
  assertIsoDate(startIso, "startDate");
  const t = todayIso();
  if (startIso < addDaysIso(t, -1) || startIso > addDaysIso(t, 28)) {
    throw badInput("Pick a start date between today and 4 weeks from now.", [{ field: "startDate", message: "Out of range." }]);
  }
}

export function previewPlan(training: TrainingInput, diet: DietInput, startIso: string): GeneratedPlan {
  assertIsoDate(startIso, "startDate");
  const issues = validateIntake(training, diet);
  if (issues.length) throw badInput("Some answers need another look.", issues);
  return generatePlan(training, diet, startIso);
}

export interface OnboardingSubmission {
  displayName: string | null;
  email: string | null;
  screening: HealthScreening;
  training: TrainingInput;
  trainingExtras: IntakeExtras;
  diet: DietInput;
  dietExtras: DietExtras;
  startDate: string;
}

export type OnboardingResult =
  | { screenedOut: true; message: string; plan: null }
  | { screenedOut: false; message: null; plan: ActivePlan };

/**
 * spec §4.8: gate → save intake → generate program + nutrition plan in one step → welcome email.
 * Re-running it (e.g. "Change my answers") archives the current cycle and starts a fresh one.
 */
export async function completeOnboarding(
  user: UserRow,
  input: OnboardingSubmission,
  auth: { emailVerified: boolean; signInProvider: string | null } | null,
): Promise<OnboardingResult> {
  return onboard(user, { ...input, trainingExtras: { ...input.trainingExtras, onboardingPath: "FULL", pendingSections: [] } }, auth);
}

type Auth = { emailVerified: boolean; signInProvider: string | null } | null;

export interface QuickOnboardingSubmission {
  displayName: string | null;
  email: string | null;
  screening: HealthScreening;
  basics: TrainingBasics;
  /** Sent when the user answered them anyway (e.g. switched paths partway). */
  details: TrainingDetails | null;
  fuel: { diet: DietInput; dietExtras: DietExtras; lifestyle: FuelLifestyle } | null;
  trainingExtras: Omit<IntakeExtras, "onboardingPath" | "pendingSections">;
  startDate: string;
}

/**
 * Quick start (README "Quick start onboarding"): only the basics are required.
 * Anything not answered gets the engine's defaults and is remembered as owed.
 * Answers from an earlier cycle are kept rather than reset to defaults.
 */
export async function completeQuickOnboarding(user: UserRow, input: QuickOnboardingSubmission, auth: Auth): Promise<OnboardingResult> {
  const [prior, priorDiet] = await Promise.all([getIntake(user.id), getDietaryProfile(user.id)]);
  const knownDetails = prior && !prior.pendingSections.includes("TRAINING_DETAILS") ? prior.training : null;
  const knownLifestyle = prior && !prior.pendingSections.includes("FUEL") ? prior.training : null;
  const details = input.details ?? knownDetails;
  const lifestyle = input.fuel?.lifestyle ?? knownLifestyle;
  const diet = input.fuel?.diet ?? priorDiet;
  const pending: IntakeSection[] = [...(diet ? [] : ["FUEL" as const]), ...(details ? [] : ["TRAINING_DETAILS" as const])];
  return onboard(user, {
    displayName: input.displayName, email: input.email, screening: input.screening, startDate: input.startDate,
    training: quickTraining(input.basics, details && pick(details), lifestyle && { activityLevel: lifestyle.activityLevel, trainTime: lifestyle.trainTime, busyness: lifestyle.busyness }),
    trainingExtras: { ...input.trainingExtras, onboardingPath: "QUICK", pendingSections: pending },
    diet, dietExtras: input.fuel?.dietExtras ?? { calorieAwareness: null, proteinAwareness: null },
  }, auth);
}

const pick = (t: TrainingDetails): TrainingDetails => ({
  liftComfort: t.liftComfort, split: t.split, fullBodyDay: t.fullBodyDay, priorityMuscles: t.priorityMuscles,
  lowPriorityMuscles: t.lowPriorityMuscles, cardioLikes: t.cardioLikes, warmup: t.warmup, sleepHours: t.sleepHours, sleepQuality: t.sleepQuality,
});

/** Both paths: gate, save, generate the program and nutrition targets, then the welcome email. */
async function onboard(
  user: UserRow,
  input: Omit<OnboardingSubmission, "diet"> & { diet: DietInput | null },
  auth: Auth,
): Promise<OnboardingResult> {
  const screenedOut = isScreenedOut(input.screening);
  if (screenedOut) {
    await upsertHealthScreening(pool, user.id, input.screening, true);
    return {
      screenedOut: true, plan: null,
      message: "Based on your answers, please speak with a doctor or qualified trainer before starting a generated program. You can still use TrackFit's logging tools.",
    };
  }
  const issues = [...validateTraining(input.training), ...(input.diet ? validateDiet(input.diet) : [])];
  if (issues.length) throw badInput("Some answers need another look.", issues);
  checkStartDate(input.startDate);
  if (!user.email && input.email && (await emailTakenByOther(user.id, input.email))) {
    throw badInput("That email already has a TrackFit account. Sign in instead.", [{ field: "email", message: "Already registered." }]);
  }

  // Calories and the week don't depend on the diet; without one, no menu is kept.
  const plan = generatePlan(input.training, input.diet ?? PLACEHOLDER_DIET, input.startDate);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await upsertHealthScreening(client, user.id, input.screening, false);
    await upsertIntake(client, user.id, input.training, input.trainingExtras);
    if (input.diet) await upsertDietaryProfile(client, user.id, input.diet, input.dietExtras);
    const previousCycle = await archiveActiveProgram(client, user.id);
    await archiveActiveNutritionPlan(client, user.id);
    const cycleNumber = previousCycle + 1;
    const program = await insertProgram(client, {
      userId: user.id, cycleNumber, startDate: input.startDate, endDate: addDaysIso(input.startDate, CYCLE_DAYS - 1),
      onboardingDays: input.training.daysPerWeek, daysPerWeek: input.training.daysPerWeek, splitLabel: plan.week.splitLabel,
    });
    await insertGeneratedTemplates(client, user.id, program.id, plan.week);
    await insertNutritionPlan(client, user.id, cycleNumber, plan.targets);
    await markOnboarded(client, user.id, input.displayName, input.email);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  const active = (await getActivePlan(user.id))!;
  eventBus.publish({ type: "PlanGenerated", userId: user.id, programId: active.programId, cycleNumber: active.cycleNumber, daysPerWeek: active.daysPerWeek });
  const to = user.email ?? input.email;
  if (to) {
    try {
      await getMailer().send(welcomeEmail({
        to, firstName: (input.displayName ?? user.displayName ?? "").trim().split(/\s+/)[0] ?? "",
        todayIso: todayIso(), startIso: input.startDate, sessions: plan.week.sessions,
        daysPerWeek: plan.week.daysPerWeek, sessionMinutes: input.training.sessionMinutes, targets: plan.targets,
        projection: plan.projection, targetWeightKg: input.training.targetWeightKg,
        planUrl: `${process.env.APP_URL ?? "http://localhost:5173"}/today`,
        needsVerification: auth?.signInProvider === "password" && !auth.emailVerified,
      }));
    } catch (err) {
      // The plan is saved; a failed welcome email must not fail onboarding.
      // eslint-disable-next-line no-console
      console.error("Welcome email failed", err);
    }
  }
  return { screenedOut: false, message: null, plan: active };
}

export interface ActivePlan {
  programId: string;
  cycleNumber: number;
  startDate: string;
  endDate: string;
  onboardingDays: number;
  daysPerWeek: number;
  dayRange: { min: number; max: number };
  splitLabel: string;
  targets: ReturnType<typeof computeTargets>;
  projection: ReturnType<typeof computeProjection>;
  sessions: (StoredSession & { exercises: (StoredSession["exercises"][number] & { suggestedLoadKg: number | null; startLoadKg: number | null; offer: ProgressionOffer | null })[] })[];
  restDays: { weekday: number; suggestion: string }[];
  adaptations: ReturnType<typeof adaptations>;
  /** Day swaps the user made, per week, in order. The plan's week (sessions) is unchanged by them. */
  scheduleSwaps: ScheduleSwapRow[];
  /** Breaks in this cycle, oldest first (engine/cycle.ts). Days inside one aren't missed sessions. */
  pauses: PauseRow[];
  /** diet is null until a quick start user sets up Fuel. */
  profile: TrainingInput & { reminderTime: string | null; diet: DietInput | null };
  onboardingPath: "FULL" | "QUICK";
  /** Question blocks still owed (quick start). */
  pendingSections: IntakeSection[];
}

export async function getActivePlan(userId: string): Promise<ActivePlan | null> {
  const program = await getActiveProgram(userId);
  if (!program) return null;
  const [intake, diet, nplan, sessions, scheduleSwaps, pauses] = await Promise.all([
    getIntake(userId), getDietaryProfile(userId), getActiveNutritionPlan(userId), listActiveSessions(program.id), listScheduleSwaps(program.id),
    listPauses(program.id),
  ]);
  if (!intake || !nplan) throw notFound("Plan data is incomplete. Please redo onboarding.");
  const t = intake.training;
  const computed = computeTargets(t, program.daysPerWeek);
  // Progression offers for the next time each exercise comes up (README "Exercise ease").
  const ids = [...new Set(sessions.flatMap((s) => s.exercises.map((e) => e.exerciseId).filter((x): x is string => !!x)))];
  const [history, units] = await Promise.all([exerciseLogHistory(userId, ids), userUnits(userId)]);
  const used = new Set(sessions.map((s) => s.weekday));
  const restDays = [0, 1, 2, 3, 4, 5, 6].filter((d) => !used.has(d)).map((weekday) => ({ weekday, suggestion: restSuggestion(weekday, t.cardioLikes) }));
  const week = { daysPerWeek: program.daysPerWeek, splitLabel: program.splitLabel, sessions, restDays };
  return {
    programId: program.id, cycleNumber: program.cycleNumber, startDate: program.startDate, endDate: program.endDate,
    onboardingDays: program.onboardingDays, daysPerWeek: program.daysPerWeek, dayRange: dayRange(program.onboardingDays),
    splitLabel: program.splitLabel,
    targets: { bmr: computed.bmr, tdee: computed.tdee, kcal: nplan.dailyKcal, proteinG: nplan.proteinG, carbsG: nplan.carbsG, fatG: nplan.fatG },
    projection: computeProjection(t, program.startDate),
    sessions: sessions.map((s) => ({
      ...s,
      exercises: s.exercises.map((e) => ({
        ...e, suggestedLoadKg: suggestLoadKg(e.name, t), startLoadKg: program.startLoads[e.name] ?? null,
        offer: e.exerciseId ? progressionOffer(e.name, e, history.get(e.exerciseId) ?? [], units) : null,
      })),
    })),
    restDays,
    adaptations: adaptations(t, diet, week),
    scheduleSwaps,
    pauses,
    profile: { ...t, reminderTime: intake.reminderTime, diet },
    onboardingPath: intake.onboardingPath,
    pendingSections: intake.pendingSections,
  };
}

// ── Questions asked later (quick start) ─────────────────────────────────

/**
 * "Set up Fuel": the diet and the two lifestyle answers that change calories
 * and meal timing. Recalculates the targets, keeping any check-in correction.
 */
export async function completeFuelSetup(
  userId: string, input: { diet: DietInput; dietExtras: DietExtras; lifestyle: FuelLifestyle },
): Promise<ActivePlan> {
  const program = await getActiveProgram(userId);
  const intake = await getIntake(userId);
  if (!program || !intake) throw notFound("No active plan.");
  const issues = validateDiet(input.diet);
  if (issues.length) throw badInput("Some answers need another look.", issues);
  const training = { ...intake.training, ...input.lifestyle };
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await upsertDietaryProfile(client, userId, input.diet, input.dietExtras);
    await saveFuelLifestyle(client, userId, input.lifestyle);
    await updateActiveNutritionTargets(client, userId, computeTargets(training, program.daysPerWeek, program.kcalOffset));
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
  return (await getActivePlan(userId))!;
}

/**
 * "Fine-tune your training". Rebuilds the weekly plan the way ±1 training
 * days does: check-in adjustments stay, logged workouts keep their history,
 * and this week's day swaps are cleared.
 */
export async function fineTuneTraining(userId: string, details: TrainingDetails): Promise<ActivePlan> {
  const program = await getActiveProgram(userId);
  const intake = await getIntake(userId);
  if (!program || !intake) throw notFound("No active plan.");
  const training = { ...intake.training, ...pick(details) };
  const issues = validateTraining(training);
  if (issues.length) throw badInput("Some answers need another look.", issues);
  const week = buildWeek(training, program.daysPerWeek, program.buildOptions);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockProgram(client, program.id);
    await saveTrainingDetails(client, userId, pick(details));
    await deactivateProgramTemplates(client, program.id);
    await deleteScheduleSwaps(client, program.id);
    await insertGeneratedTemplates(client, userId, program.id, week);
    await updateProgramSchedule(client, program.id, { splitLabel: week.splitLabel });
    await updateActiveNutritionTargets(client, userId, computeTargets(training, program.daysPerWeek, program.kcalOffset));
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
  return (await getActivePlan(userId))!;
}

export { pick as pickTrainingDetails };

/** The ±1 rule: regenerate the week and calorie target for a new day count. */
export async function setTrainingDays(userId: string, days: number): Promise<ActivePlan> {
  const program = await getActiveProgram(userId);
  const intake = await getIntake(userId);
  if (!program || !intake) throw notFound("No active plan.");
  const range = dayRange(program.onboardingDays);
  if (!Number.isInteger(days) || days < range.min || days > range.max) {
    throw badInput(`You can train ${range.min} to ${range.max} days a week, based on the ${program.onboardingDays} you chose.`, [{ field: "days", message: "Out of range." }]);
  }
  if (days !== program.daysPerWeek) {
    // Keep what the week-6 check-in decided (rotation, set changes, calorie correction).
    const week = buildWeek(intake.training, days, program.buildOptions);
    const targets = computeTargets(intake.training, days, program.kcalOffset);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await deactivateProgramTemplates(client, program.id);
      // Swaps point at weekdays of the old week, which no longer exists.
      await deleteScheduleSwaps(client, program.id);
      await insertGeneratedTemplates(client, userId, program.id, week);
      await updateProgramSchedule(client, program.id, { daysPerWeek: days, splitLabel: week.splitLabel });
      await updateActiveNutritionTargets(client, userId, targets);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
    eventBus.publish({ type: "TrainingDaysChanged", userId, programId: program.id, from: program.daysPerWeek, to: days });
  }
  return (await getActivePlan(userId))!;
}

export async function setStartDate(userId: string, startIso: string): Promise<ActivePlan> {
  checkStartDate(startIso);
  const program = await getActiveProgram(userId);
  if (!program) throw notFound("No active plan.");
  // Also "start over at week 1" after a break: the cycle's old breaks no longer apply.
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await deletePauses(client, program.id);
    await updateProgramSchedule(client, program.id, { startDate: startIso, endDate: addDaysIso(startIso, CYCLE_DAYS - 1) });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
  return (await getActivePlan(userId))!;
}

/**
 * Back from a break: carry on at `week` from `date` (today). The break runs
 * from `pausedFrom` (the day after the last workout) to `date`, and endDate
 * moves so weeks `week`..6 still run in full (engine/cycle.ts).
 */
export async function resumePlan(userId: string, a: { week: number; pausedFrom: string; date: string }): Promise<ActivePlan> {
  assertIsoDate(a.date, "date");
  assertIsoDate(a.pausedFrom, "pausedFrom");
  const program = await getActiveProgram(userId);
  if (!program) throw notFound("No active plan.");
  // Server "today" is UTC; allow a day either side for the user's time zone.
  const t = todayIso();
  if (a.date < addDaysIso(t, -1) || a.date > addDaysIso(t, 1)) throw badInput("Resume from today.", [{ field: "date", message: "Must be today." }]);
  if (!Number.isInteger(a.week) || a.week < 1 || a.week > CYCLE_WEEKS) {
    throw badInput(`Pick a week from 1 to ${CYCLE_WEEKS}.`, [{ field: "week", message: "Out of range." }]);
  }
  const floor = latestPause(await listPauses(program.id))?.resumedOn ?? program.startDate;
  if (a.pausedFrom < floor || a.pausedFrom > a.date) {
    throw badInput("The break has to fall inside this cycle.", [{ field: "pausedFrom", message: "Out of range." }]);
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await insertPause(client, program.id, { pausedFrom: a.pausedFrom, resumedOn: a.date, resumeWeek: a.week });
    await updateProgramSchedule(client, program.id, { endDate: resumedEndDate(a.date, a.week) });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
  return (await getActivePlan(userId))!;
}

/**
 * Swap the sessions on two training days for one week. Limits: both days in
 * the current week, inside the cycle, not in the past, not already logged,
 * and whatever swapIssue() rules out (rest days, the weekly cap, 48h recovery).
 */
export async function swapSessionDays(userId: string, dateA: string, dateB: string): Promise<ActivePlan> {
  assertIsoDate(dateA, "dateA");
  assertIsoDate(dateB, "dateB");
  const program = await getActiveProgram(userId);
  if (!program) throw notFound("No active plan.");
  const weekStart = mondayOf(dateA);
  if (mondayOf(dateB) !== weekStart) throw badInput("Both days need to be in the same week.");
  // Server "today" is UTC; allow a day either side for the user's time zone.
  const t = todayIso();
  if (weekStart > mondayOf(addDaysIso(t, 1)) || weekStart < mondayOf(addDaysIso(t, -1))) throw badInput("You can only rearrange this week.");
  for (const d of [dateA, dateB]) {
    if (d < addDaysIso(t, -1)) throw badInput("That day has already passed.");
    if (d < program.startDate || d > program.endDate) throw badInput("Both days need to be inside your current cycle.");
  }

  const sessions = await listActiveSessions(program.id);
  const plan = weekTypes(sessions);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockProgram(client, program.id);
    const swaps = (await listScheduleSwaps(program.id, weekStart, client)).map((s): DaySwap => [s.dayA, s.dayB]);
    const a = weekdayOf(dateA), b = weekdayOf(dateB);
    const issue = swapIssue(plan, swaps, a, b);
    if (issue) throw badInput(issue);
    const order = swappedOrder(swaps);
    for (const [d, iso] of [[a, dateA], [b, dateB]] as const) {
      const s = sessions.find((x) => x.weekday === order[d]);
      if (s && (await templateLoggedNear(userId, s.templateId, iso, client))) throw badInput(`You've already logged ${s.name}, so it stays where it is.`);
    }
    await insertScheduleSwap(client, program.id, { weekStart, dayA: a, dayB: b });
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
  return (await getActivePlan(userId))!;
}

/** Put a week back to the plan. Refused once a moved day is behind you or logged, so history stays true. */
export async function resetWeekSchedule(userId: string, date: string): Promise<ActivePlan> {
  assertIsoDate(date, "date");
  const program = await getActiveProgram(userId);
  if (!program) throw notFound("No active plan.");
  const weekStart = mondayOf(date);
  const swaps = await listScheduleSwaps(program.id, weekStart);
  if (swaps.length) {
    const sessions = await listActiveSessions(program.id);
    const order = swappedOrder(swaps.map((s): DaySwap => [s.dayA, s.dayB]));
    const t = todayIso();
    for (let d = 0; d < 7; d++) {
      if (order[d] === d) continue;
      const iso = addDaysIso(weekStart, d);
      const s = sessions.find((x) => x.weekday === order[d]);
      if (iso < addDaysIso(t, -1) || (s && (await templateLoggedNear(userId, s.templateId, iso)))) {
        throw badInput("Part of this week's changes is already behind you, so the week can't be reset.");
      }
    }
    await deleteScheduleSwaps(pool, program.id, weekStart);
  }
  return (await getActivePlan(userId))!;
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export async function setWorkoutReminder(userId: string, time: string | null): Promise<ActivePlan> {
  if (time !== null && !TIME.test(time)) throw badInput("Use a 24-hour time like 17:30.");
  await setReminderTime(userId, time);
  const plan = await getActivePlan(userId);
  if (!plan) throw notFound("No active plan.");
  return plan;
}

// ── Exercise swaps (README "Exercise swaps") ────────────────────────────

/** The active plan's template and the exercise in it, or not found. */
async function swapTarget(userId: string, templateId: string, exerciseId: string) {
  const program = await getActiveProgram(userId);
  const intake = await getIntake(userId);
  if (!program || !intake) throw notFound("No active plan.");
  const sessions = await listActiveSessions(program.id);
  const session = sessions.find((s) => s.templateId === templateId);
  const exercise = session?.exercises.find((e) => e.exerciseId === exerciseId);
  if (!session || !exercise) throw notFound("That exercise isn't in your current plan.");
  return { program, intake, sessions, session, exercise };
}

export interface SwapChoice { exerciseId: string; name: string; equipment: string; sameMovement: boolean; reason: string; suggestedLoadKg: number | null }

/** What this exercise can be swapped for: same family, the member's equipment, safe for them, not already in the session. */
export async function exerciseSwapChoices(userId: string, templateId: string, exerciseId: string, only: SwapFilter = "ANY") {
  const { intake, sessions, session, exercise } = await swapTarget(userId, templateId, exerciseId);
  const t = intake.training;
  const filters = swapFilters(t.equipment);
  const options = exerciseSwapOptions(exercise.name, {
    equipment: t.equipment, injuries: t.injuries, liftComfort: t.liftComfort,
    sessionExercises: session.exercises.map((e) => e.name),
    planExercises: sessions.flatMap((s) => s.exercises.flatMap((e) => [e.name, ...(e.swappedFrom ? [e.swappedFrom.name] : [])])),
    only: filters.includes(only) ? only : "ANY",
  });
  const ids = await exerciseIdsByName(pool, options.map((o) => o.name));
  return {
    filters,
    options: options.map((o): SwapChoice => ({ ...o, exerciseId: ids.get(o.name.toLowerCase())!, suggestedLoadKg: suggestLoadKg(o.name, t) })),
  };
}

export interface EquipmentSwapChoice { exerciseId: string; name: string; to: SwapChoice | null; options: SwapChoice[] }

/**
 * Quick edits, "Equipment unavailable": for each planned exercise in this
 * workout that needs missing kit, the best swap without it (engine
 * withoutEquipment). locked: planned exercise ids with ticked sets.
 * inSession: other exercises in today's workout (added, or swapped in today),
 * so picks don't repeat them. Nothing is saved; the app logs one-off swaps.
 */
export async function equipmentSwapChoices(
  userId: string, templateId: string, missing: string[], locked: string[] = [], inSession: string[] = [],
): Promise<EquipmentSwapChoice[]> {
  const bad = missing.filter((m) => !(EQUIPMENT_TAGS as string[]).includes(m));
  if (bad.length || !missing.length) throw badInput(`Pick the missing equipment: ${EQUIPMENT_TAGS.join(", ")}.`);
  const program = await getActiveProgram(userId);
  const intake = await getIntake(userId);
  if (!program || !intake) throw notFound("No active plan.");
  const sessions = await listActiveSessions(program.id);
  const session = sessions.find((s) => s.templateId === templateId);
  if (!session) throw notFound("That workout isn't in your current plan.");
  const t = intake.training;
  const lockedNames = new Set([...session.exercises.filter((e) => locked.includes(e.exerciseId)).map((e) => e.name), ...inSession]);
  const changes = withoutEquipment(
    [...session.exercises, ...inSession.map((name) => ({ name }))], missing as EquipmentTag[],
    {
      equipment: t.equipment, injuries: t.injuries, liftComfort: t.liftComfort,
      planExercises: sessions.flatMap((s) => s.exercises.flatMap((e) => [e.name, ...(e.swappedFrom ? [e.swappedFrom.name] : [])])),
    },
    lockedNames,
  );
  const ids = await exerciseIdsByName(pool, changes.flatMap((c) => c.options));
  const without = `No ${missing.map((m) => m.toLowerCase()).join(" or ")} needed`;
  return changes.map((c) => {
    const planned = session.exercises.find((e) => e.name === c.name)!;
    const choice = (name: string): SwapChoice => {
      const same = patternOf(name) === patternOf(c.name);
      return {
        exerciseId: ids.get(name.toLowerCase())!, name, equipment: swapEquipment(name), sameMovement: same,
        reason: `${same ? "Same movement" : "Same muscles"}. ${without}.`, suggestedLoadKg: suggestLoadKg(name, t),
      };
    };
    return { exerciseId: planned.exerciseId, name: c.name, to: c.to ? choice(c.to) : null, options: c.options.map(choice) };
  });
}

/** Quick edits, "Add exercise": the library this member can add to this workout. */
export async function addExerciseChoices(userId: string, templateId: string, inSession: string[] = []) {
  const program = await getActiveProgram(userId);
  const intake = await getIntake(userId);
  if (!program || !intake) throw notFound("No active plan.");
  const sessions = await listActiveSessions(program.id);
  const session = sessions.find((s) => s.templateId === templateId);
  if (!session) throw notFound("That workout isn't in your current plan.");
  const t = intake.training;
  const list = addableExercises({
    equipment: t.equipment, injuries: t.injuries, liftComfort: t.liftComfort,
    sessionExercises: [...session.exercises.map((e) => e.name), ...inSession],
    planExercises: sessions.flatMap((s) => s.exercises.map((e) => e.name)),
  });
  const ids = await exerciseIdsByName(pool, list.map((x) => x.name));
  return list.filter((x) => ids.has(x.name.toLowerCase())).map((x) => ({
    exerciseId: ids.get(x.name.toLowerCase())!, name: x.name, equipment: x.equipment, family: x.family,
    pattern: patternOf(x.name), suggestedLoadKg: suggestLoadKg(x.name, t),
  }));
}

/** For the rest of this cycle. Only an option the app would offer is accepted. */
export async function swapPlanExercise(userId: string, templateId: string, exerciseId: string, toExerciseId: string): Promise<ActivePlan> {
  const { program } = await swapTarget(userId, templateId, exerciseId);
  const { options } = await exerciseSwapChoices(userId, templateId, exerciseId);
  if (!options.some((o) => o.exerciseId === toExerciseId)) throw badInput("That exercise isn't a swap option for this one.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockProgram(client, program.id);
    if (!(await swapTemplateExercise(client, templateId, exerciseId, toExerciseId))) throw badInput("Your plan changed. Reload and try again.");
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
  return (await getActivePlan(userId))!;
}

/** "Back to …": the planned exercise again. */
export async function resetPlanExercise(userId: string, templateId: string, exerciseId: string): Promise<ActivePlan> {
  const { exercise } = await swapTarget(userId, templateId, exerciseId);
  if (!exercise.swappedFrom) throw badInput("That exercise isn't swapped.");
  await resetTemplateExercise(pool, templateId, exerciseId);
  return (await getActivePlan(userId))!;
}
