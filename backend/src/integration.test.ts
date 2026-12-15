/**
 * API integration tests against a real Postgres database.
 *
 *   TEST_DATABASE_URL=postgresql://.../trackfit_test npm run test:integration
 *
 * The database is dropped and rebuilt from sql/*.sql (via scripts/migrate.ts)
 * so this also proves a fresh install migrates cleanly.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import pg from "pg";

const TEST_DB = process.env.TEST_DATABASE_URL;
if (!TEST_DB) throw new Error("Set TEST_DATABASE_URL to run integration tests.");
process.env.DATABASE_URL = TEST_DB;
process.env.DEV_AUTH_BYPASS = "true";

// Recreate the database before any module opens a pool.
{
  const url = new URL(TEST_DB);
  const dbName = url.pathname.slice(1);
  url.pathname = "/postgres";
  const admin = new pg.Client({ connectionString: url.toString() });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  await admin.query(`CREATE DATABASE "${dbName}"`);
  await admin.end();
  // Run the migrator with this Node and tsx directly: "npx" is npx.cmd on Windows and can't be spawned by name.
  execFileSync(process.execPath, ["--import", "tsx", "scripts/migrate.ts"], { env: { ...process.env, DATABASE_URL: TEST_DB }, stdio: "pipe" });
}

const { ApolloServer } = await import("@apollo/server");
const { typeDefs, resolvers } = await import("./graphql/schema.js");
const { pool } = await import("./shared/db/pool.js");
const { ConsoleMailer, setMailer } = await import("./shared/email/mailer.js");
const { findUserById } = await import("./modules/identity/identity.repository.js");
const { addDaysIso, localDateIn, toIsoDate } = await import("./modules/planning/engine/index.js");

const mailer = new ConsoleMailer();
setMailer(mailer);
const server = new ApolloServer({ typeDefs, resolvers });
before(async () => { await server.start(); });
after(async () => { await server.stop(); await pool.end(); });

const today = toIsoDate(new Date());
const tomorrow = addDaysIso(today, 1);

async function gql<T = any>(query: string, variables: Record<string, unknown> = {}, userId?: string, auth: unknown = null): Promise<{ data: T; errors?: any[] }> {
  const user = userId ? await findUserById(userId) : null;
  const res = await server.executeOperation({ query, variables }, { contextValue: { user, auth } });
  assert.equal(res.body.kind, "single");
  const single = (res.body as any).singleResult;
  // GraphQL results use null-prototype objects; normalise so deepEqual compares values only.
  return { data: single.data ? JSON.parse(JSON.stringify(single.data)) : single.data, errors: single.errors };
}
async function ok<T = any>(query: string, variables: Record<string, unknown> = {}, userId?: string, auth: unknown = null): Promise<T> {
  const r = await gql<T>(query, variables, userId, auth);
  assert.equal(r.errors, undefined, JSON.stringify(r.errors));
  return r.data;
}
async function newUser(name = "Jay"): Promise<string> {
  const d = await ok(`mutation($n:String!){ devCreateUser(displayName:$n){ id } }`, { n: name });
  return d.devCreateUser.id;
}

const screeningClear = { heartCondition: false, highBloodPressure: false, diabetes: false, pregnant: false, recentSurgeryOrInjury: false, chestPainOrDizziness: false, under18: false };
const training = {
  sex: "MALE", age: 30, heightCm: 168, weightKg: 81.2, bodyFatLevel: 2, goal: "LOSE_FAT", targetWeightKg: 71, pace: "MODERATE",
  experience: "SOME", liftComfort: "LEARNING", equipment: "FULL_GYM", availableDays: [0, 1, 2, 3, 4], daysPerWeek: 4, sessionMinutes: 60,
  split: "AUTO", fullBodyDay: true, priorityMuscles: ["CORE"], injuries: ["KNEE"], activityLevel: "DESK", sleepHours: 6.5,
  sleepQuality: "VARIES", trainTime: "EVENING", busyness: "PACKED", warmup: true, cardioLikes: ["football", "walk"], blockers: ["TIME"],
  motivations: ["health"], injuryNote: "old ACL", cardioFrequency: "some", energy: "depends",
};
const diet = {
  pattern: "OMNIVORE", allergies: [], dislikes: "okro", favouriteDishes: ["jollof", "waakye", "banku", "oats"], mealPattern: "TWO_PLUS_SNACK",
  prep: "BATCH_FEW_DAYS", fasting: "NO", struggles: ["WEEKENDS"], calorieAwareness: "noidea", proteinAwareness: "noidea",
};
const PLAN_FIELDS = `programId cycleNumber startDate endDate onboardingDays daysPerWeek splitLabel dayRange{min max}
  targets{kcal proteinG} projection{weeks endDate}
  sessions{ templateId weekday name warmup{name} exercises{ exerciseId name pattern sets reps isCore swapped replaces suggestedLoadKg } }
  restDays{weekday suggestion} adaptations{icon text} profile{ goal startWeightKg reminderTime mealPattern favouriteDishes }`;
const ONBOARD = `mutation($i:OnboardingInput!){ completeOnboarding(input:$i){ screenedOut message plan{ ${PLAN_FIELDS} } } }`;

test("previewPlan works without signing in and validates answers", async () => {
  const d = await ok(`query($t:TrainingIntakeInput!,$d:DietIntakeInput!,$s:String!){ previewPlan(training:$t,diet:$d,startDate:$s){ splitLabel daysPerWeek sessions{name weekday} sampleMenu{items{name kcal}} dayRange{min max} } }`,
    { t: training, d: diet, s: today });
  assert.equal(d.previewPlan.daysPerWeek, 4);
  assert.equal(d.previewPlan.splitLabel, "Upper / Lower / Full body");
  assert.equal(d.previewPlan.sampleMenu.items.length, 3);
  const bad = await gql(`query($t:TrainingIntakeInput!,$d:DietIntakeInput!,$s:String!){ previewPlan(training:$t,diet:$d,startDate:$s){ daysPerWeek } }`,
    { t: { ...training, age: 16 }, d: diet, s: today });
  assert.equal(bad.errors?.[0].extensions.code, "BAD_USER_INPUT");
  assert.ok(bad.errors?.[0].extensions.issues.some((x: any) => x.field === "age"));
});

test("health gate blocks generation", async () => {
  const id = await newUser("Gated");
  const d = await ok(ONBOARD, { i: { screening: { ...screeningClear, diabetes: true }, training, diet, startDate: today } }, id);
  assert.equal(d.completeOnboarding.screenedOut, true);
  assert.equal(d.completeOnboarding.plan, null);
  const mine = await ok(`{ myPlan { programId } }`, {}, id);
  assert.equal(mine.myPlan, null);
  const { rows } = await pool.query(`SELECT screened_out FROM identity.health_screenings WHERE user_id = $1`, [id]);
  assert.equal(rows[0].screened_out, true);
});

let jay = "";
test("completeOnboarding generates and saves the plan, then emails", async () => {
  jay = await newUser("TrackFit User");
  mailer.sent.length = 0;
  const d = await ok(ONBOARD, { i: { displayName: "Jay Danso", email: "jay@example.com", screening: screeningClear, training, diet, mindset: { likertConsistency: 4, support: "both" }, startDate: tomorrow } }, jay,
    { emailVerified: false, signInProvider: "password" });
  const plan = d.completeOnboarding.plan;
  assert.equal(plan.cycleNumber, 1);
  assert.equal(plan.startDate, tomorrow);
  assert.deepEqual(plan.dayRange, { min: 3, max: 5 });
  assert.equal(plan.sessions.length, 4);
  assert.equal(plan.sessions[3].name, "Full body", "full-body-day toggle applied");
  for (const s of plan.sessions) {
    assert.ok(s.templateId);
    assert.equal(s.warmup.length, 4);
    assert.ok(s.exercises.every((e: any) => e.exerciseId), "every exercise is linked to the library");
    assert.ok(s.exercises.filter((e: any) => e.isCore).length >= 2, "core priority adds a second core move");
  }
  assert.ok(plan.sessions.some((s: any) => s.exercises.some((e: any) => e.replaces === "Back squat" && e.name === "Box squat to bench")));
  assert.equal(plan.restDays.length, 3);
  assert.equal(plan.profile.mealPattern, "TWO_PLUS_SNACK");
  const me = await ok(`{ me { displayName email } }`, {}, jay);
  assert.equal(me.me.displayName, "Jay Danso");
  assert.equal(me.me.email, "jay@example.com");
  assert.equal(mailer.sent.length, 1);
  assert.match(mailer.sent[0].subject, /Jay, your TrackFit plan is ready/);
  assert.match(mailer.sent[0].text, /You start tomorrow/);
  assert.match(mailer.sent[0].text, /Confirm and open my plan/);
});

test("±1 training days: regenerates the week and calories, rejects out of range", async () => {
  const before = await ok(`{ myPlan { daysPerWeek targets { kcal } sessions { templateId } } }`, {}, jay);
  const up = await ok(`mutation{ setTrainingDays(days:5){ daysPerWeek splitLabel targets{kcal} sessions{ name templateId } } }`, {}, jay);
  assert.equal(up.setTrainingDays.daysPerWeek, 5);
  assert.equal(up.setTrainingDays.sessions.length, 5);
  assert.ok(up.setTrainingDays.targets.kcal > before.myPlan.targets.kcal);
  assert.ok(!up.setTrainingDays.sessions.some((s: any) => before.myPlan.sessions.some((b: any) => b.templateId === s.templateId)), "new templates");
  const tooMany = await gql(`mutation{ setTrainingDays(days:6){ daysPerWeek } }`, {}, jay);
  assert.equal(tooMany.errors?.[0].extensions.code, "BAD_USER_INPUT");
  assert.match(tooMany.errors?.[0].message, /3 to 5 days/);
  const down = await ok(`mutation{ setTrainingDays(days:3){ daysPerWeek sessions{ name } } }`, {}, jay);
  assert.equal(down.setTrainingDays.sessions.length, 3);
  const { rows } = await pool.query(`SELECT count(*)::int AS n FROM tracking.workout_templates WHERE user_id = $1 AND is_generated AND is_active`, [jay]);
  assert.equal(rows[0].n, 3, "old templates deactivated, not deleted");
});

test("start date and reminder", async () => {
  const d = await ok(`mutation($d:String!){ setStartDate(date:$d){ startDate endDate } }`, { d: today }, jay);
  assert.equal(d.setStartDate.startDate, today);
  assert.equal(d.setStartDate.endDate, addDaysIso(today, 41));
  const far = await gql(`mutation($d:String!){ setStartDate(date:$d){ startDate } }`, { d: addDaysIso(today, 60) }, jay);
  assert.equal(far.errors?.[0].extensions.code, "BAD_USER_INPUT");
  const r = await ok(`mutation{ setWorkoutReminder(time:"17:30"){ profile{ reminderTime } } }`, {}, jay);
  assert.equal(r.setWorkoutReminder.profile.reminderTime, "17:30");
  const badTime = await gql(`mutation{ setWorkoutReminder(time:"5pm"){ programId } }`, {}, jay);
  assert.ok(badTime.errors);
});

test("logging a planned session links it to the template and computes volume", async () => {
  const plan = (await ok(`{ myPlan { sessions { templateId name exercises { exerciseId } } } }`, {}, jay)).myPlan;
  const s = plan.sessions[0];
  const yesterdayNoon = new Date(Date.now() - 86_400_000);
  yesterdayNoon.setUTCHours(12, 0, 0, 0);
  const logged = await ok(`mutation($i:LogWorkoutSessionInput!){ logWorkoutSession(input:$i){ id templateId templateName setCount volumeKg startedAt } }`, {
    i: { templateId: s.templateId, durationMinutes: 52, startedAt: yesterdayNoon.toISOString(), sets: [
      { exerciseId: s.exercises[0].exerciseId, setNumber: 1, reps: 8, weightKg: 40 },
      { exerciseId: s.exercises[0].exerciseId, setNumber: 2, reps: 8, weightKg: 42.5 },
    ] },
  }, jay);
  assert.equal(logged.logWorkoutSession.templateName, s.name);
  assert.equal(logged.logWorkoutSession.setCount, 2);
  assert.equal(logged.logWorkoutSession.volumeKg, 660);
  const between = await ok(`query($f:String!,$t:String!){ workoutSessionsBetween(from:$f,to:$t){ id templateId } }`, { f: addDaysIso(today, -1), t: today }, jay);
  assert.equal(between.workoutSessionsBetween.length, 1);
  const other = await newUser("Stranger");
  const steal = await gql(`mutation($i:LogWorkoutSessionInput!){ logWorkoutSession(input:$i){ id } }`, { i: { templateId: s.templateId, sets: [] } }, other);
  assert.equal(steal.errors?.[0].extensions.code, "BAD_USER_INPUT");
});

test("meals: menu, eaten ticks, swaps", async () => {
  const day = (await ok(`query($d:String!){ mealDay(date:$d){ date proteinShortfallG targets{kcal} items{ slotIndex slot recipeKey kcal eaten } } }`, { d: today }, jay)).mealDay;
  assert.deepEqual(day.items.map((i: any) => i.slot), ["LUNCH", "SNACK", "DINNER"]);
  const total = day.items.reduce((a: number, i: any) => a + i.kcal, 0);
  assert.ok(Math.abs(total - day.targets.kcal) <= 30);
  const eaten = await ok(`mutation($d:String!){ setMealEaten(date:$d, slotIndex:0, eaten:true){ items{ slotIndex eaten } } }`, { d: today }, jay);
  assert.equal(eaten.setMealEaten.items[0].eaten, true);
  const opts = (await ok(`query($d:String!){ mealSwapOptions(date:$d, slotIndex:2){ key slot } }`, { d: today }, jay)).mealSwapOptions;
  assert.ok(opts.length > 1 && opts.every((o: any) => o.slot === "DINNER"));
  const target = opts.find((o: any) => o.key !== day.items[2].recipeKey).key;
  const swapped = await ok(`mutation($d:String!,$k:String!){ swapMeal(date:$d, slotIndex:2, recipeKey:$k){ items{ slotIndex recipeKey eaten } } }`, { d: today, k: target }, jay);
  assert.equal(swapped.swapMeal.items[2].recipeKey, target);
  assert.equal(swapped.swapMeal.items[0].eaten, true, "earlier tick kept");
  const wrongSlot = await gql(`mutation($d:String!){ swapMeal(date:$d, slotIndex:2, recipeKey:"hausa-koko-koose"){ date } }`, { d: today }, jay);
  assert.equal(wrongSlot.errors?.[0].extensions.code, "BAD_USER_INPUT");
});

test("activities: estimated vs entered calories and validation", async () => {
  const est = await ok(`mutation($i:LogActivityInput!){ logActivity(input:$i){ id kind kcal kcalEstimated distanceKm } }`,
    { i: { performedOn: today, activityType: "WALK", durationMinutes: 30, distanceKm: 2.5, effort: "MODERATE" } }, jay);
  assert.equal(est.logActivity.kind, "CARDIO");
  assert.equal(est.logActivity.kcalEstimated, true);
  assert.equal(est.logActivity.kcal, Math.round((3.5 * 81.2 * 30) / 60));
  const watch = await ok(`mutation($i:LogActivityInput!){ logActivity(input:$i){ kcal kcalEstimated kind } }`,
    { i: { performedOn: today, activityType: "FOOTBALL", durationMinutes: 60, kcal: 640, avgHeartRate: 148 } }, jay);
  assert.deepEqual(watch.logActivity, { kcal: 640, kcalEstimated: false, kind: "SPORT" });
  const bad = await gql(`mutation($i:LogActivityInput!){ logActivity(input:$i){ id } }`,
    { i: { performedOn: today, activityType: "FOOTBALL", durationMinutes: 60, distanceKm: 5 } }, jay);
  assert.equal(bad.errors?.[0].extensions.code, "BAD_USER_INPUT");
  const list = await ok(`query($d:String!){ activityLogs(from:$d,to:$d){ id activityType } }`, { d: today }, jay);
  assert.equal(list.activityLogs.length, 2);
  const del = await ok(`mutation($id:ID!){ deleteActivity(id:$id) }`, { id: est.logActivity.id }, jay);
  assert.equal(del.deleteActivity, true);
});

test("redoing onboarding starts cycle 2 and archives cycle 1", async () => {
  const d = await ok(ONBOARD, { i: { screening: screeningClear, training: { ...training, daysPerWeek: 3, fullBodyDay: false }, diet, startDate: today } }, jay);
  assert.equal(d.completeOnboarding.plan.cycleNumber, 2);
  assert.equal(d.completeOnboarding.plan.sessions.length, 3);
  const { rows } = await pool.query(`SELECT status, count(*)::int AS n FROM tracking.generated_programs WHERE user_id = $1 GROUP BY status ORDER BY status`, [jay]);
  assert.deepEqual(rows, [{ status: "ACTIVE", n: 1 }, { status: "ARCHIVED", n: 1 }]);
});

const CHECKIN = `mutation($i:CheckInInput!){ startNextCycle(input:$i){ cycleNumber startDate endDate onboardingDays daysPerWeek sessions{ name } profile{ startWeightKg } } }`;
test("check-in: closed mid-cycle, then builds the next cycle from the answers", async () => {
  const early = await gql(CHECKIN, { i: { weightKg: 79.5, daysPerWeek: 3, startDate: today } }, jay);
  assert.equal(early.errors?.[0].extensions.code, "BAD_USER_INPUT");
  assert.match(early.errors?.[0].message, /check-in opens/);
  // Move the active cycle into the past: the user stopped training and came back after it ended.
  await pool.query(`UPDATE tracking.generated_programs SET start_date = $2::date, end_date = $3::date WHERE user_id = $1 AND status = 'ACTIVE'`,
    [jay, addDaysIso(today, -60), addDaysIso(today, -19)]);
  const badDays = await gql(CHECKIN, { i: { weightKg: 79.5, daysPerWeek: 9, startDate: today } }, jay);
  assert.equal(badDays.errors?.[0].extensions.code, "BAD_USER_INPUT");
  const badTarget = await gql(CHECKIN, { i: { weightKg: 79.5, targetWeightKg: 95, daysPerWeek: 3, startDate: today } }, jay);
  assert.equal(badTarget.errors?.[0].extensions.code, "BAD_USER_INPUT", "a fat-loss goal can't be above the current weight");

  const d = await ok(CHECKIN, { i: { weightKg: 79.5, targetWeightKg: 72, daysPerWeek: 4, startDate: today } }, jay);
  const p = d.startNextCycle;
  assert.equal(p.cycleNumber, 3);
  assert.equal(p.startDate, today);
  assert.equal(p.endDate, addDaysIso(today, 41));
  assert.equal(p.onboardingDays, 3, "the ±1 rule stays anchored to onboarding");
  assert.equal(p.daysPerWeek, 4);
  assert.equal(p.sessions.length, 4);
  assert.equal(p.profile.startWeightKg, 79.5, "the new cycle starts from the check-in weight");
  const w = await ok(`{ weightHistory(limit:1){ weightKg } }`, {}, jay);
  assert.equal(w.weightHistory[0].weightKg, 79.5, "the check-in weight is logged as a weigh-in");
  const { rows } = await pool.query(`SELECT status, count(*)::int AS n FROM tracking.generated_programs WHERE user_id = $1 GROUP BY status ORDER BY status`, [jay]);
  assert.deepEqual(rows, [{ status: "ACTIVE", n: 1 }, { status: "ARCHIVED", n: 2 }]);
});

test("resume after a break: carry on at the week reached, end date moves, restart clears breaks", async () => {
  // The cycle began 30 days ago; the user reached week 3, then stopped 14 days ago.
  await pool.query(`UPDATE tracking.generated_programs SET start_date = $2::date, end_date = $3::date WHERE user_id = $1 AND status = 'ACTIVE'`,
    [jay, addDaysIso(today, -30), addDaysIso(today, 11)]);
  const R = `mutation($w:Int!,$p:String!,$d:String!){ resumePlan(week:$w,pausedFrom:$p,date:$d){ startDate endDate pauses{ pausedFrom resumedOn resumeWeek } } }`;
  const badWeek = await gql(R, { w: 7, p: addDaysIso(today, -14), d: today }, jay);
  assert.equal(badWeek.errors?.[0].extensions.code, "BAD_USER_INPUT");
  const beforeStart = await gql(R, { w: 3, p: addDaysIso(today, -40), d: today }, jay);
  assert.equal(beforeStart.errors?.[0].extensions.code, "BAD_USER_INPUT");
  const notToday = await gql(R, { w: 3, p: addDaysIso(today, -14), d: addDaysIso(today, -5) }, jay);
  assert.equal(notToday.errors?.[0].extensions.code, "BAD_USER_INPUT");

  const d = await ok(R, { w: 3, p: addDaysIso(today, -14), d: today }, jay);
  assert.equal(d.resumePlan.startDate, addDaysIso(today, -30), "the cycle keeps its start");
  assert.equal(d.resumePlan.endDate, addDaysIso(today, 27), "weeks 3 to 6 run in full from today");
  assert.deepEqual(d.resumePlan.pauses, [{ pausedFrom: addDaysIso(today, -14), resumedOn: today, resumeWeek: 3 }]);
  const overlap = await gql(R, { w: 3, p: addDaysIso(today, -20), d: today }, jay);
  assert.equal(overlap.errors?.[0].extensions.code, "BAD_USER_INPUT", "a new break can't start before the last resume");

  const restart = await ok(`mutation($d:String!){ setStartDate(date:$d){ startDate endDate pauses{ resumedOn } } }`, { d: today }, jay);
  assert.equal(restart.setStartDate.endDate, addDaysIso(today, 41));
  assert.deepEqual(restart.setStartDate.pauses, [], "starting over at week 1 clears the breaks");
});

test("time zone: saved from the device, validated, and used for the user's today", async () => {
  const bad = await gql(`mutation{ updateProfile(input:{ timeZone:"Mars/Olympus" }){ id } }`, {}, jay);
  assert.equal(bad.errors?.[0].extensions.code, "BAD_USER_INPUT");
  // UTC+14: for most of the UTC day it is already tomorrow there.
  const r = await ok(`mutation{ updateProfile(input:{ timeZone:"Pacific/Kiritimati" }){ timeZone } }`, {}, jay);
  assert.equal(r.updateProfile.timeZone, "Pacific/Kiritimati");
  const localToday = localDateIn("Pacific/Kiritimati");
  const far = await ok(`mutation($d:String!){ setStartDate(date:$d){ startDate } }`, { d: addDaysIso(localToday, 28) }, jay);
  assert.equal(far.setStartDate.startDate, addDaysIso(localToday, 28), "4 weeks out is measured from the user's today");
  const me = await ok(`{ me { timeZone } }`, {}, jay);
  assert.equal(me.me.timeZone, "Pacific/Kiritimati");
  await ok(`mutation{ updateProfile(input:{ timeZone:"UTC" }){ id } }`, {}, jay);
});

test("an email already owned by another account is rejected cleanly", async () => {
  const other = await newUser("Someone Else");
  const r = await gql(ONBOARD, { i: { email: "JAY@example.com", screening: screeningClear, training, diet, startDate: today } }, other);
  assert.equal(r.errors?.[0].extensions.code, "BAD_USER_INPUT");
  assert.match(r.errors?.[0].message, /already has a TrackFit account/);
  const { rows } = await pool.query(`SELECT count(*)::int AS n FROM tracking.generated_programs WHERE user_id = $1`, [other]);
  assert.equal(rows[0].n, 0, "nothing is saved");
});

test("progress board: one scored record per day, goal pace, lifts and muscles", async () => {
  const ama = await newUser("Ama");
  await ok(`mutation{ updateProfile(input:{ timeZone:"UTC" }){ id } }`, {}, ama);
  const onboard = await ok(ONBOARD, { i: { screening: screeningClear, training, diet, startDate: today } }, ama);
  const plan = onboard.completeOnboarding.plan;
  const todays = plan.sessions.find((s: any) => s.weekday === (new Date().getUTCDay() + 6) % 7);
  const s = todays ?? plan.sessions[0];
  await ok(`mutation($i:LogWorkoutSessionInput!){ logWorkoutSession(input:$i){ id } }`, {
    i: { templateId: s.templateId, durationMinutes: 50, sets: [
      { exerciseId: s.exercises[0].exerciseId, setNumber: 1, reps: 8, weightKg: 40 },
      { exerciseId: s.exercises[0].exerciseId, setNumber: 2, reps: 8, weightKg: 45 },
    ] },
  }, ama);
  await ok(`mutation{ logWeight(input:{ weightKg: 80.6 }){ id } }`, {}, ama);
  await ok(`mutation($d:String!){ setMealEaten(date:$d, slotIndex:0, eaten:true){ date } }`, { d: today }, ama);
  await ok(`mutation($i:LogActivityInput!){ logActivity(input:$i){ id } }`, { i: { performedOn: today, activityType: "WALK", durationMinutes: 15 } }, ama);

  const B = `query($f:String,$t:String){ progressBoard(from:$f,to:$t){ from to today timeZone
    days{ date cycleNumber future paused planned training{ sessions sets plannedSets volumeKg minutes prs hours } movement{ minutes kinds }
      nutrition{ slots eaten kcalEaten kcalTarget meals{ status } } body{ weightKg avg7Kg expectedKg } score{ total training nutrition movement body } markers }
    cycles{ cycleNumber startDate endDate sessionWeekdays kcalTarget startKg }
    lifts{ name weeks{ weekStart e1rmKg } } muscles{ muscle sets }
    goal{ goal targetKg currentKg attainment weights{ training nutrition movement body } } } }`;
  const b = (await ok(B, {}, ama)).progressBoard;
  assert.equal(b.today, today);
  assert.equal(b.timeZone, "UTC");
  assert.equal(b.cycles.length, 1);
  assert.equal(b.cycles[0].endDate, addDaysIso(today, 41));
  assert.equal(b.to, addDaysIso(today, 41), "defaults to the end of the active cycle");
  assert.equal(b.days.length, 1 + (Date.parse(b.to) - Date.parse(b.from)) / 86_400_000);
  assert.deepEqual(b.goal.weights, { training: 35, nutrition: 35, movement: 20, body: 10 }, "fat-loss weights");

  const d = b.days.find((x: any) => x.date === today);
  assert.equal(d.cycleNumber, 1);
  assert.equal(d.training.sessions, 1);
  assert.equal(d.training.sets, 2);
  assert.equal(d.training.volumeKg, 680);
  assert.equal(d.movement.minutes, 15);
  assert.equal(d.nutrition.eaten, 1);
  assert.equal(d.nutrition.slots, 3);
  assert.equal(d.nutrition.meals[0].status, "EATEN");
  assert.equal(d.body.weightKg, 80.6);
  assert.ok(d.markers.includes("WEIGH_IN") && d.markers.includes("CYCLE_START"));
  assert.ok(d.score.total > 0 && d.score.total < 100);
  assert.equal(d.score.movement, 10, "15 of 30 minutes = half of 20 points");
  const later = b.days.find((x: any) => x.date === addDaysIso(today, 3));
  assert.equal(later.future, true);
  assert.equal(later.score, null);
  assert.equal(later.nutrition, null);
  const before = b.days.find((x: any) => x.date < today);
  if (before) assert.equal(before.cycleNumber, null, "the week's days before the start aren't in the cycle");

  assert.equal(b.lifts.length, 1);
  assert.equal(b.lifts[0].weeks[0].e1rmKg, 57, "45 x (1 + 8/30)");
  assert.equal(b.muscles.reduce((a: number, m: any) => a + m.sets, 0), 2);

  const narrow = (await ok(B, { f: today, t: today }, ama)).progressBoard;
  assert.equal(narrow.days.length, 1);
  const bad = await gql(B, { f: today, t: addDaysIso(today, -1) }, ama);
  assert.equal(bad.errors?.[0].extensions.code, "BAD_USER_INPUT");
  const none = await gql(B, {}, await newUser("No Plan"));
  assert.equal(none.errors?.[0].extensions.code, "NOT_FOUND");
});

test("everything requires sign-in except previewPlan", async () => {
  const r = await gql(`{ myPlan { programId } }`);
  assert.equal(r.errors?.[0].extensions.code, "UNAUTHENTICATED");
});
