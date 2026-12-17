import { pool } from "../../shared/db/pool.js";
import { assertIsoDate, badInput, notFound } from "../../shared/errors.js";
import {
  addDaysIso, computeTargets, openWeeklyCheckin, weeklyCheck,
  type EatingAdherence, type Units, type WeeklyResult,
} from "./engine/index.js";
import { getActiveNutritionPlan, updateActiveNutritionTargets } from "../nutrition/nutrition.repository.js";
import { eatingDays } from "../nutrition/nutrition.service.js";
import {
  cycleLogs, getActiveProgram, getIntake, insertWeeklyCheckin, listWeeklyCheckins, setProgramKcalOffset, type WeeklyCheckinRow,
} from "./planning.repository.js";

/**
 * Weekly nutrition check-in (rules: engine/weekly.ts). Open for 3 days from
 * plan day 7, 14, 21, 28 and 35. `today` is the caller's local date.
 */
export interface WeeklyCheckinStatus extends WeeklyResult {
  cycleNumber: number;
  /** This week's answer, once given. */
  answered: WeeklyCheckinRow | null;
  /** Every answered weekly check-in this cycle. */
  history: WeeklyCheckinRow[];
}

async function load(userId: string, today: string, eating: EatingAdherence | null, units: Units) {
  assertIsoDate(today, "today");
  const program = await getActiveProgram(userId);
  if (!program || today < program.startDate) return null;
  const week = openWeeklyCheckin(program.endDate, today);
  if (week == null) return null;
  const [intake, nplan, logs, history] = await Promise.all([
    getIntake(userId), getActiveNutritionPlan(userId), cycleLogs(userId, addDaysIso(program.startDate, -3)), listWeeklyCheckins(program.id),
  ]);
  if (!intake || !nplan) throw notFound("Plan data is incomplete. Please redo onboarding.");
  const days = await eatingDays(userId, program.startDate, addDaysIso(today, -1));
  const result = weeklyCheck({
    training: intake.training, daysPerWeek: program.daysPerWeek, startDate: program.startDate, endDate: program.endDate, week,
    weights: logs.weights, eatingDays: days, currentKcal: nplan.dailyKcal, kcalOffset: program.kcalOffset,
    answers: history.map((h) => ({ week: h.week, deltaKcal: h.deltaKcal, applied: h.applied })), eating, units,
  });
  return { program, intake, nplan, history, result };
}

export async function getWeeklyCheckin(userId: string, today: string, units: Units): Promise<WeeklyCheckinStatus | null> {
  const loaded = await load(userId, today, null, units);
  if (!loaded) return null;
  const { program, history, result } = loaded;
  return { ...result, cycleNumber: program.cycleNumber, answered: history.find((h) => h.week === result.week) ?? null, history };
}

/**
 * Apply or keep this week's offer. "Hard" eating turns a cut into a hold, so
 * nothing is applied even with apply = true. Only offers can be answered;
 * holds and "not enough data" only inform.
 */
export async function answerWeeklyCheckin(
  userId: string, today: string, week: number, apply: boolean, eating: EatingAdherence | null, units: Units,
): Promise<WeeklyCheckinStatus> {
  const offered = await load(userId, today, null, units);
  if (!offered || offered.result.week !== week) throw badInput("This weekly check-in isn't open.");
  const { program, intake, nplan, history } = offered;
  if (history.some((h) => h.week === week)) throw badInput("This weekly check-in is already done.");
  if (offered.result.status !== "OFFER") throw badInput("There's nothing to change this week.");
  const final = eating ? (await load(userId, today, eating, units))!.result : offered.result;
  const applied = apply && final.status === "OFFER";

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await insertWeeklyCheckin(client, {
      programId: program.id, userId, week, changeKg: offered.result.changeKg, deltaKcal: offered.result.deltaKcal, applied, eating,
      kcalBefore: nplan.dailyKcal, kcalAfter: applied ? final.newKcal : nplan.dailyKcal,
    });
    if (applied) {
      await setProgramKcalOffset(client, program.id, final.newKcalOffset);
      await updateActiveNutritionTargets(client, userId, computeTargets(intake.training, program.daysPerWeek, final.newKcalOffset));
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    // Two taps on Apply: the second finds the answer already saved.
    if ((err as { code?: string }).code === "23505") throw badInput("This weekly check-in is already done.");
    throw err;
  } finally {
    client.release();
  }
  return (await getWeeklyCheckin(userId, today, units))!;
}
