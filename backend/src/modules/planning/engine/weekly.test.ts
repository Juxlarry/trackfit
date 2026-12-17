import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addDaysIso, computeTargets, openWeeklyCheckin, weeklyCheck, weeklyCheckinOpensOn, weeklyRateKg, weeklySignal, weeklyWindow,
} from "./index.js";
import type { EatingDay, TrainingInput, WeeklyInput } from "./index.js";

// 81 kg, losing at a steady pace (a faster pace starts at the 75%-of-TDEE floor, leaving no room to cut). 2026-11-02 is a Monday.
const t: TrainingInput = {
  sex: "MALE", age: 30, heightCm: 168, weightKg: 81, bodyFatLevel: 2, goal: "LOSE_FAT", targetWeightKg: 71, pace: "STEADY",
  experience: "SOME", liftComfort: "LEARNING", equipment: "FULL_GYM", availableDays: [0, 1, 2, 3, 4], daysPerWeek: 4, sessionMinutes: 60,
  split: "AUTO", fullBodyDay: false, priorityMuscles: [], lowPriorityMuscles: [], injuries: [], activityLevel: "DESK", sleepHours: 7,
  sleepQuality: null, trainTime: null, busyness: null, warmup: true, cardioLikes: [], blockers: [],
};
const start = "2026-11-02", end = addDaysIso(start, 41);
const pace = weeklyRateKg(t); // kg a week
const kcal = computeTargets(t, 4).kcal;

/** Three weigh-ins in each listed week (1-based), at the given average. */
const weighIns = (byWeek: Record<number, number>) =>
  Object.entries(byWeek).flatMap(([w, kg]) => [0, 2, 4].map((k) => ({ date: addDaysIso(start, 7 * (Number(w) - 1) + k), kg })));
/** Every day of weeks 1-5 logged with 3 meals at `kcalPerDay`. */
const eating = (kcalPerDay = kcal): EatingDay[] => Array.from({ length: 35 }, (_, k) => ({ date: addDaysIso(start, k), kcal: kcalPerDay, meals: 3 }));

const input = (o: Partial<WeeklyInput> = {}): WeeklyInput => ({
  training: t, daysPerWeek: 4, startDate: start, endDate: end, week: 3,
  weights: [], eatingDays: eating(), currentKcal: kcal, kcalOffset: 0, answers: [], ...o,
});

test("week n opens on plan day 7n for 3 days, and looks at the week just finished", () => {
  assert.equal(weeklyCheckinOpensOn(end, 1), addDaysIso(start, 7));
  assert.equal(weeklyCheckinOpensOn(end, 5), addDaysIso(start, 35));
  assert.deepEqual(weeklyWindow(end, 2), { from: addDaysIso(start, 7), to: addDaysIso(start, 13) });
  assert.equal(openWeeklyCheckin(end, addDaysIso(start, 6)), null);
  assert.equal(openWeeklyCheckin(end, addDaysIso(start, 14)), 2);
  assert.equal(openWeeklyCheckin(end, addDaysIso(start, 16)), 2);
  assert.equal(openWeeklyCheckin(end, addDaysIso(start, 17)), null);
  // Days 40+ belong to the week-6 check-in.
  assert.equal(openWeeklyCheckin(end, addDaysIso(start, 40)), null);
});

test("a break moves the check-ins with endDate", () => {
  const moved = addDaysIso(end, 10);
  assert.equal(weeklyCheckinOpensOn(moved, 3), addDaysIso(start, 31));
});

test("not enough data: says what's missing and changes nothing", () => {
  const r = weeklyCheck(input({
    weights: [{ date: addDaysIso(start, 14), kg: 80 }],
    eatingDays: [{ date: addDaysIso(start, 14), kcal, meals: 3 }, { date: addDaysIso(start, 15), kcal, meals: 1 }],
  }));
  assert.equal(r.status, "NOT_ENOUGH");
  assert.equal(r.missingWeighIns, 2);
  // One meal doesn't make a logged day.
  assert.equal(r.missingEatingDays, 2);
  assert.equal(r.deltaKcal, 0);
  assert.match(r.reason, /2 more weigh-ins and 2 more days of logged meals/);
});

test("several weigh-ins on one day count once", () => {
  const d = addDaysIso(start, 14);
  const r = weeklyCheck(input({ weights: [{ date: d, kg: 80 }, { date: d, kg: 80.2 }, { date: d, kg: 79.8 }] }));
  assert.equal(r.weighIns, 1);
});

test("week 1 never adjusts", () => {
  const r = weeklyCheck(input({ week: 1, weights: [{ date: start, kg: 81 }, ...weighIns({ 1: 81 })] }));
  assert.equal(r.status, "HOLD");
  assert.match(r.reason, /mostly water/);
});

test("on pace: hold", () => {
  const r = weeklyCheck(input({ weights: weighIns({ 2: 80, 3: 80 - pace }) }));
  assert.equal(r.status, "HOLD");
  assert.match(r.reason, /on track/);
});

test("losing slowly: cut only after two slow weeks in a row", () => {
  // Week 2 → 3 slow, but week 1 → 2 was fine: wait a week.
  const once = weeklyCheck(input({ weights: weighIns({ 1: 81, 2: 80, 3: 80 }) }));
  assert.equal(once.status, "HOLD");
  assert.match(once.reason, /One slow week/);
  // Weeks 2 and 3 both slow (week 1 doesn't count as a signal): offer a cut at week 4.
  const twice = weeklyCheck(input({ week: 4, weights: weighIns({ 1: 81, 2: 80.5, 3: 80.5, 4: 80.5 }) }));
  assert.equal(twice.status, "OFFER");
  assert.equal(twice.deltaKcal, -100);
  assert.equal(twice.newKcal, kcal - 100);
  assert.match(twice.headline, /Lower your target/);
});

test("after a cut is applied, the next cut needs two slow weeks again", () => {
  const r = weeklyCheck(input({
    week: 4, weights: weighIns({ 2: 80.5, 3: 80.5, 4: 80.5 }), answers: [{ week: 3, deltaKcal: -100, applied: true }], kcalOffset: -100,
    currentKcal: kcal - 100,
  }));
  assert.equal(r.status, "HOLD");
});

test("a kept offer doesn't reset the count", () => {
  const r = weeklyCheck(input({ week: 4, weights: weighIns({ 2: 80.5, 3: 80.5, 4: 80.5 }), answers: [{ week: 3, deltaKcal: -100, applied: false }] }));
  assert.equal(r.status, "OFFER");
});

test("losing too fast: more food after one week", () => {
  const r = weeklyCheck(input({ weights: weighIns({ 2: 80, 3: 80 - pace * 2 }) }));
  assert.equal(r.status, "OFFER");
  assert.equal(r.deltaKcal, 100);
  assert.match(r.headline, /Raise your target/);
});

test("eat to the target first: no cut when intake ran over 10% above it", () => {
  const r = weeklyCheck(input({ week: 4, weights: weighIns({ 2: 80.5, 3: 80.5, 4: 80.5 }), eatingDays: eating(Math.round(kcal * 1.2)) }));
  assert.equal(r.status, "HOLD");
  assert.match(r.reason, /Hitting the target is the next step/);
});

test("hard to follow never cuts, but still eases off", () => {
  const cut = weeklyCheck(input({ week: 4, weights: weighIns({ 2: 80.5, 3: 80.5, 4: 80.5 }), eating: "HARD" }));
  assert.equal(cut.status, "HOLD");
  const ease = weeklyCheck(input({ weights: weighIns({ 2: 80, 3: 80 - pace * 2 }), eating: "HARD" }));
  assert.equal(ease.status, "OFFER");
});

test("compares with the latest week that had enough weigh-ins, per week", () => {
  // Week 3 had no weigh-ins: week 4 compares with week 2 over two weeks.
  const r = weeklyCheck(input({ week: 4, weights: weighIns({ 2: 80, 4: 80 - 2 * pace }) }));
  assert.equal(r.changeKg, Math.round(-pace * 10) / 10);
  assert.equal(r.status, "HOLD");
  const none = weeklyCheck(input({ week: 2, weights: weighIns({ 2: 80 }) }));
  assert.match(none.reason, /no earlier week/);
});

test("weekly changes stop at ±300 kcal a cycle, and at the ±450 running cap", () => {
  const slow = { week: 5, weights: weighIns({ 3: 80.5, 4: 80.5, 5: 80.5 }) };
  const cycle = weeklyCheck(input({ ...slow, kcalOffset: -300, currentKcal: kcal - 300, eatingDays: eating(kcal - 300), answers: [{ week: 2, deltaKcal: -300, applied: true }] }));
  assert.equal(cycle.status, "HOLD");
  assert.match(cycle.reason, /limit/);
  const running = weeklyCheck(input({ ...slow, kcalOffset: -400, currentKcal: kcal - 400, eatingDays: eating(kcal - 400) }));
  assert.equal(running.status, "HOLD");
  assert.match(running.reason, /limit/);
});

test("the calorie floor still applies", () => {
  // A small, light woman already near the 1,250 kcal floor.
  const small: TrainingInput = { ...t, sex: "FEMALE", heightCm: 150, weightKg: 48, targetWeightKg: 45, age: 60 };
  const floor = computeTargets(small, 4).kcal;
  const r = weeklyCheck(input({ training: small, week: 4, currentKcal: floor, weights: weighIns({ 2: 48, 3: 48, 4: 48 }), eatingDays: eating(floor) }));
  assert.equal(r.status, "HOLD");
  assert.equal(r.newKcal, floor);
});

test("signals for every goal", () => {
  assert.equal(weeklySignal("LOSE_FAT", -0.1, -0.6), -1);
  assert.equal(weeklySignal("LOSE_FAT", 0.2, -0.6), -1);
  assert.equal(weeklySignal("LOSE_FAT", -0.6, -0.6), 0);
  assert.equal(weeklySignal("LOSE_FAT", -1, -0.6), 1);
  assert.equal(weeklySignal("BUILD_MUSCLE", 0.05, 0.25), 1);
  assert.equal(weeklySignal("BUILD_MUSCLE", -0.2, 0.25), 1);
  assert.equal(weeklySignal("BUILD_MUSCLE", 0.25, 0.25), 0);
  assert.equal(weeklySignal("BUILD_MUSCLE", 0.5, 0.25), -1);
  assert.equal(weeklySignal("MAINTAIN", 0.5, 0), -1);
  assert.equal(weeklySignal("RECOMP", -0.5, 0), 1);
  assert.equal(weeklySignal("MAINTAIN", 0.3, 0), 0);
});
