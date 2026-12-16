import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SCORE_WEIGHTS, attainment, avg7Kg, cellPosition, expectedWeightKg, scoreDay, scoreShares, viewRows, type DayInputs,
} from "./index.js";

const day: DayInputs = {
  planned: true, plannedSets: 16, sessions: 1, sets: 16, mealSlots: 3, mealsEaten: 3, kcalEaten: 2000, kcalTarget: 2000,
  proteinEaten: 150, proteinTarget: 150, activityMinutes: 30, weighedIn: true, avg7Kg: 80, expectedKg: 80, startKg: 81, direction: -1,
};

test("weights add up to 100 for every goal", () => {
  for (const w of Object.values(SCORE_WEIGHTS)) assert.equal(w.training + w.nutrition + w.movement + w.body, 100);
});

test("a perfect day scores 100 whatever the goal", () => {
  for (const g of Object.keys(SCORE_WEIGHTS) as (keyof typeof SCORE_WEIGHTS)[]) assert.equal(scoreDay(g, day).total, 100, g);
});

test("training: missed planned session, partial session, rest day kept", () => {
  assert.equal(scoreShares("LOSE_FAT", { ...day, sessions: 0, sets: 0 }).training, 0);
  assert.equal(scoreShares("LOSE_FAT", { ...day, sets: 8 }).training, 0.5);
  assert.equal(scoreShares("LOSE_FAT", { ...day, sets: 1 }).training, 0.25, "showing up earns a floor");
  assert.equal(scoreShares("LOSE_FAT", { ...day, planned: false, sessions: 0, sets: 0 }).training, 1);
});

test("nutrition: calories for fat loss, protein for muscle goals", () => {
  const over = { ...day, kcalEaten: 2600, proteinEaten: 150 }; // 30% over
  assert.equal(scoreShares("LOSE_FAT", over).nutrition, 0.7);
  assert.equal(scoreShares("BUILD_MUSCLE", over).nutrition, 1, "protein hit, calories don't matter");
  const lowProtein = { ...day, proteinEaten: 67.5 }; // half of 90% target
  assert.equal(scoreShares("BUILD_MUSCLE", lowProtein).nutrition, 0.85);
  assert.equal(scoreShares("LOSE_FAT", { ...day, mealsEaten: 0, kcalEaten: 0 }).nutrition, 0);
  assert.equal(scoreShares("LOSE_FAT", { ...day, kcalEaten: 2400 }).nutrition, 0.85, "20% over earns half the bonus");
});

test("movement and body", () => {
  assert.equal(scoreShares("FITNESS", { ...day, activityMinutes: 15 }).movement, 0.5);
  assert.equal(scoreShares("LOSE_FAT", { ...day, weighedIn: false }).body, 0.5);
  assert.equal(scoreShares("LOSE_FAT", { ...day, avg7Kg: 80.5 }).body, 0.5, "0.5 kg behind pace");
  assert.equal(scoreShares("LOSE_FAT", { ...day, avg7Kg: 80.2 }).body, 1, "within 0.3 kg counts");
  assert.equal(scoreShares("MAINTAIN", { ...day, expectedKg: null, direction: 0, avg7Kg: 82 }).body, 1, "within 1.5 kg of start");
  assert.equal(scoreShares("MAINTAIN", { ...day, expectedKg: null, direction: 0, avg7Kg: 83 }).body, 0.5);
});

test("goal weights change the same day's score", () => {
  const cardioOnly = { ...day, planned: true, sessions: 0, sets: 0, activityMinutes: 60 };
  assert.ok(scoreDay("FITNESS", cardioOnly).total > scoreDay("BUILD_MUSCLE", cardioOnly).total);
});

test("goal pace: expected weight, attainment, 7-day average", () => {
  const p = { startKg: 81, targetKg: 71, weeklyRateKg: 0.6, startDate: "2026-11-02" };
  assert.equal(expectedWeightKg(p, "2026-11-02"), 81);
  assert.equal(expectedWeightKg(p, "2026-11-30"), Math.round((81 - (0.6 * 4) / 1.08) * 100) / 100);
  assert.equal(expectedWeightKg(p, "2028-01-01"), 71, "stops at the target");
  assert.equal(expectedWeightKg({ ...p, targetKg: null }, "2026-11-30"), null);
  assert.equal(attainment(81, 76, 71), 0.5);
  assert.equal(attainment(81, 83, 71), 0);
  assert.equal(attainment(70, 72, 75), 0.4, "gaining goals too");
  const w = new Map([["2026-11-01", 81], ["2026-11-05", 80], ["2026-11-08", 79]]);
  assert.equal(avg7Kg(w, "2026-11-07"), 80.5);
  assert.equal(avg7Kg(w, "2026-11-08"), 79.5, "the 1st is now 8 days back");
  assert.equal(avg7Kg(w, "2026-10-20"), null);
});

test("layouts: week, month, cycle, all-time", () => {
  assert.deepEqual(cellPosition({ kind: "week", monday: "2026-11-02" }, "2026-11-05"), { x: 3, z: 0 });
  assert.equal(cellPosition({ kind: "week", monday: "2026-11-02" }, "2026-11-09"), null);
  // December 2026 starts on a Tuesday.
  assert.deepEqual(cellPosition({ kind: "month", month: "2026-12" }, "2026-12-01"), { x: 1, z: 0 });
  assert.deepEqual(cellPosition({ kind: "month", month: "2026-12" }, "2026-12-31"), { x: 3, z: 4 });
  assert.equal(viewRows({ kind: "month", month: "2026-12" }), 5);
  assert.equal(viewRows({ kind: "month", month: "2021-02" }), 4, "Feb 2021 starts on a Monday: exactly 4 rows");
  assert.equal(viewRows({ kind: "month", month: "2026-02" }), 5, "Feb 2026 starts on a Sunday");
  const c1 = { startDate: "2026-11-05", endDate: "2026-12-16" }; // Thursday start: 7 rows
  assert.equal(viewRows({ kind: "cycle", ...c1 }), 7);
  assert.deepEqual(cellPosition({ kind: "cycle", ...c1 }, "2026-11-05"), { x: 3, z: 0 });
  assert.deepEqual(cellPosition({ kind: "cycle", ...c1 }, "2026-12-16"), { x: 2, z: 6 });
  const c2 = { startDate: "2026-12-21", endDate: "2027-01-31" }; // Monday start: 6 rows
  const all = { kind: "all" as const, cycles: [c1, c2] };
  assert.deepEqual(cellPosition(all, "2026-12-21"), { x: 0, z: 7 + 2 });
  assert.equal(cellPosition(all, "2026-12-18"), null, "between cycles");
  assert.equal(viewRows(all), 7 + 2 + 6);
});
