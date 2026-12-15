import type { PoolClient } from "pg";
import { pool } from "../../shared/db/pool.js";
import { getMailer } from "../../shared/email/mailer.js";
import { eventBus } from "../../shared/events/bus.js";
import { badInput, notFound, assertIsoDate } from "../../shared/errors.js";
import type { UserRow } from "../identity/identity.repository.js";
import { insertWeightEntry } from "../tracking/tracking.repository.js";
import {
  CYCLE_DAYS, CYCLE_WEEKS, addDaysIso, adaptations, latestPause, localDateIn, resumedEndDate, buildWeek, computeProjection, computeTargets, dayRange, generatePlan, isScreenedOut,
  restSuggestion, suggestLoadKg, validateIntake,
  type DietInput, type GeneratedPlan, type HealthScreening, type TrainingInput,
} from "./engine/index.js";
import {
  archiveActiveProgram, deactivateProgramTemplates, deletePauses, insertPause, listPauses, getActiveProgram, getIntake, insertGeneratedTemplates, insertProgram,
  emailTakenByOther, listActiveSessions, markOnboarded, setReminderTime, updateIntakeForCheckIn, updateProgramSchedule,
  upsertHealthScreening, upsertIntake, type IntakeExtras, type PauseRow, type StoredSession,
} from "./planning.repository.js";
import {
  archiveActiveNutritionPlan, getActiveNutritionPlan, getDietaryProfile, insertNutritionPlan,
  updateActiveNutritionTargets, upsertDietaryProfile, type DietExtras,
} from "../nutrition/nutrition.repository.js";
import { welcomeEmail } from "./welcome-email.js";

/** Today in the user's own time zone (UTC until their device has reported one). */
export const todayFor = (timeZone: string | null) => localDateIn(timeZone);

/** Start dates: from yesterday (slack for a stale or unknown time zone) up to 4 weeks out (onboarding-flow.md). */
function checkStartDate(startIso: string, timeZone: string | null) {
  assertIsoDate(startIso, "startDate");
  const t = todayFor(timeZone);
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
  const screenedOut = isScreenedOut(input.screening);
  if (screenedOut) {
    await upsertHealthScreening(pool, user.id, input.screening, true);
    return {
      screenedOut: true, plan: null,
      message: "Based on your answers, please speak with a doctor or qualified trainer before starting a generated program. You can still use TrackFit's logging tools.",
    };
  }
  const issues = validateIntake(input.training, input.diet);
  if (issues.length) throw badInput("Some answers need another look.", issues);
  checkStartDate(input.startDate, user.timeZone);
  if (!user.email && input.email && (await emailTakenByOther(user.id, input.email))) {
    throw badInput("That email already has a TrackFit account. Sign in instead.", [{ field: "email", message: "Already registered." }]);
  }

  const plan = generatePlan(input.training, input.diet, input.startDate);
  await inTransaction(async (client) => {
    await upsertHealthScreening(client, user.id, input.screening, false);
    await upsertIntake(client, user.id, input.training, input.trainingExtras);
    await upsertDietaryProfile(client, user.id, input.diet, input.dietExtras);
    await saveNewCycle(client, user.id, plan, input.startDate, input.training.daysPerWeek);
    await markOnboarded(client, user.id, input.displayName, input.email);
  });

  const active = (await getActivePlan(user.id))!;
  eventBus.publish({ type: "PlanGenerated", userId: user.id, programId: active.programId, cycleNumber: active.cycleNumber, daysPerWeek: active.daysPerWeek });
  const to = user.email ?? input.email;
  if (to) {
    try {
      await getMailer().send(welcomeEmail({
        to, firstName: (input.displayName ?? user.displayName ?? "").trim().split(/\s+/)[0] ?? "",
        todayIso: todayFor(user.timeZone), startIso: input.startDate, sessions: plan.week.sessions,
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

type Client = PoolClient;

async function inTransaction<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const out = await fn(client);
    await client.query("COMMIT");
    return out;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** Archives the active cycle (program + nutrition plan) and saves the generated plan as the next one. */
async function saveNewCycle(client: Client, userId: string, plan: GeneratedPlan, startDate: string, onboardingDays: number) {
  const previousCycle = await archiveActiveProgram(client, userId);
  await archiveActiveNutritionPlan(client, userId);
  const cycleNumber = previousCycle + 1;
  const program = await insertProgram(client, {
    userId, cycleNumber, startDate, endDate: addDaysIso(startDate, CYCLE_DAYS - 1),
    onboardingDays, daysPerWeek: plan.week.daysPerWeek, splitLabel: plan.week.splitLabel,
  });
  await insertGeneratedTemplates(client, userId, program.id, plan.week);
  await insertNutritionPlan(client, userId, cycleNumber, plan.targets);
}

export interface CheckInAnswers {
  weightKg: number;
  /** Omitted or null keeps the current goal weight. */
  targetWeightKg?: number | null;
  daysPerWeek: number;
  startDate: string;
}

/**
 * End-of-cycle check-in: saves today's weigh-in and the answers, then builds the next
 * 6-week cycle from them. Opens on the cycle's last day (a day early for time-zone slack).
 */
export async function startNextCycle(userId: string, timeZone: string | null, a: CheckInAnswers): Promise<ActivePlan> {
  const program = await getActiveProgram(userId);
  const [intake, diet] = await Promise.all([getIntake(userId), getDietaryProfile(userId)]);
  if (!program || !intake || !diet) throw notFound("No active plan.");
  if (todayFor(timeZone) < addDaysIso(program.endDate, -1)) {
    throw badInput(`Your check-in opens on ${program.endDate}, the last day of cycle ${program.cycleNumber}.`);
  }
  checkStartDate(a.startDate, timeZone);
  const range = dayRange(program.onboardingDays);
  if (!Number.isInteger(a.daysPerWeek) || a.daysPerWeek < range.min || a.daysPerWeek > range.max) {
    throw badInput(`You can train ${range.min} to ${range.max} days a week, based on the ${program.onboardingDays} you chose.`, [{ field: "daysPerWeek", message: "Out of range." }]);
  }
  const training: TrainingInput = {
    ...intake.training,
    weightKg: a.weightKg,
    targetWeightKg: a.targetWeightKg ?? intake.training.targetWeightKg,
    daysPerWeek: a.daysPerWeek,
  };
  const issues = validateIntake(training, diet);
  if (issues.length) throw badInput(issues[0].message, issues);

  const plan = generatePlan(training, diet, a.startDate);
  await inTransaction(async (client) => {
    await insertWeightEntry({ userId, weightKg: a.weightKg }, client);
    await updateIntakeForCheckIn(client, userId, { weightKg: training.weightKg, targetWeightKg: training.targetWeightKg, daysPerWeek: a.daysPerWeek });
    await saveNewCycle(client, userId, plan, a.startDate, program.onboardingDays);
  });
  const active = (await getActivePlan(userId))!;
  eventBus.publish({ type: "PlanGenerated", userId, programId: active.programId, cycleNumber: active.cycleNumber, daysPerWeek: active.daysPerWeek });
  return active;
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
  /** Breaks in this cycle, oldest first. */
  pauses: PauseRow[];
  sessions: (StoredSession & { exercises: (StoredSession["exercises"][number] & { suggestedLoadKg: number | null })[] })[];
  restDays: { weekday: number; suggestion: string }[];
  adaptations: ReturnType<typeof adaptations>;
  profile: TrainingInput & { reminderTime: string | null; diet: DietInput };
}

export async function getActivePlan(userId: string): Promise<ActivePlan | null> {
  const program = await getActiveProgram(userId);
  if (!program) return null;
  const [intake, diet, nplan, sessions, pauses] = await Promise.all([
    getIntake(userId), getDietaryProfile(userId), getActiveNutritionPlan(userId), listActiveSessions(program.id), listPauses(program.id),
  ]);
  if (!intake || !diet || !nplan) throw notFound("Plan data is incomplete. Please redo onboarding.");
  const t = intake.training;
  const computed = computeTargets(t, program.daysPerWeek);
  const used = new Set(sessions.map((s) => s.weekday));
  const restDays = [0, 1, 2, 3, 4, 5, 6].filter((d) => !used.has(d)).map((weekday) => ({ weekday, suggestion: restSuggestion(weekday, t.cardioLikes) }));
  const week = { daysPerWeek: program.daysPerWeek, splitLabel: program.splitLabel, sessions, restDays };
  return {
    programId: program.id, cycleNumber: program.cycleNumber, startDate: program.startDate, endDate: program.endDate,
    onboardingDays: program.onboardingDays, daysPerWeek: program.daysPerWeek, dayRange: dayRange(program.onboardingDays),
    splitLabel: program.splitLabel,
    pauses,
    targets: { bmr: computed.bmr, tdee: computed.tdee, kcal: nplan.dailyKcal, proteinG: nplan.proteinG, carbsG: nplan.carbsG, fatG: nplan.fatG },
    projection: computeProjection(t, program.startDate),
    sessions: sessions.map((s) => ({ ...s, exercises: s.exercises.map((e) => ({ ...e, suggestedLoadKg: suggestLoadKg(e.name, t) })) })),
    restDays,
    adaptations: adaptations(t, diet, week),
    profile: { ...t, reminderTime: intake.reminderTime, diet },
  };
}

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
    const week = buildWeek(intake.training, days);
    const targets = computeTargets(intake.training, days);
    await inTransaction(async (client) => {
      await deactivateProgramTemplates(client, program.id);
      await insertGeneratedTemplates(client, userId, program.id, week);
      await updateProgramSchedule(client, program.id, { daysPerWeek: days, splitLabel: week.splitLabel });
      await updateActiveNutritionTargets(client, userId, targets);
    });
    eventBus.publish({ type: "TrainingDaysChanged", userId, programId: program.id, from: program.daysPerWeek, to: days });
  }
  return (await getActivePlan(userId))!;
}

/** Moves the cycle's start (also "start over at week 1" after a break, which clears earlier breaks). */
export async function setStartDate(userId: string, timeZone: string | null, startIso: string): Promise<ActivePlan> {
  checkStartDate(startIso, timeZone);
  const program = await getActiveProgram(userId);
  if (!program) throw notFound("No active plan.");
  await inTransaction(async (client) => {
    await updateProgramSchedule(client, program.id, { startDate: startIso, endDate: addDaysIso(startIso, CYCLE_DAYS - 1) });
    await deletePauses(client, program.id);
  });
  return (await getActivePlan(userId))!;
}

export interface ResumeAnswers {
  /** The week to carry on from (the one the user had reached). */
  week: number;
  /** First day of the break: the day after the last workout. */
  pausedFrom: string;
  /** The day training resumes: today. */
  date: string;
}

/**
 * Back from a break: carry on at the week the user had reached instead of where the
 * calendar got to. Records the break and moves the end date so weeks week…6 still run in full.
 * Works after the cycle's end date too (stopped in week 3, back in calendar week 7).
 */
export async function resumePlan(userId: string, timeZone: string | null, a: ResumeAnswers): Promise<ActivePlan> {
  assertIsoDate(a.date, "date");
  assertIsoDate(a.pausedFrom, "pausedFrom");
  const program = await getActiveProgram(userId);
  if (!program) throw notFound("No active plan.");
  const t = todayFor(timeZone);
  if (a.date < addDaysIso(t, -1) || a.date > addDaysIso(t, 1)) {
    throw badInput("Resume from today.", [{ field: "date", message: "Must be today." }]);
  }
  if (!Number.isInteger(a.week) || a.week < 1 || a.week > CYCLE_WEEKS) {
    throw badInput(`Pick a week from 1 to ${CYCLE_WEEKS}.`, [{ field: "week", message: "Out of range." }]);
  }
  const floor = latestPause(await listPauses(program.id))?.resumedOn ?? program.startDate;
  if (a.pausedFrom < floor || a.pausedFrom > a.date) {
    throw badInput("The break has to fall inside this cycle.", [{ field: "pausedFrom", message: "Out of range." }]);
  }
  await inTransaction(async (client) => {
    await insertPause(client, program.id, { pausedFrom: a.pausedFrom, resumedOn: a.date, resumeWeek: a.week });
    await updateProgramSchedule(client, program.id, { endDate: resumedEndDate(a.date, a.week) });
  });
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
