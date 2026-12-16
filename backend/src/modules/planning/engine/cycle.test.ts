import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BREAK_DAYS, addDaysIso, checkinOpen, checkinOpensOn, cycleStatus, isPaused, localDateIn, resumedEndDate, returnLoadFactor, returningLoadKg, trainingWeek,
} from "./index.js";

// 2026-11-02 is a Monday. Sessions Mon, Wed, Fri.
const plan = { startDate: "2026-11-02", endDate: addDaysIso("2026-11-02", 41), sessionWeekdays: [0, 2, 4] };
const weekOf = (mon: string, days: number[]) => days.map((k) => addDaysIso(mon, k));

test("training week follows weeks trained, not the calendar", () => {
  const trained = new Set([...weekOf("2026-11-02", [0, 2, 4]), ...weekOf("2026-11-09", [0, 2])]);
  assert.equal(trainingWeek(plan, "2026-11-04", trained), 1, "first week");
  assert.equal(trainingWeek(plan, "2026-11-16", trained), 3, "two weeks done");
  // Three weeks away: the calendar says week 6, the user is still on week 3.
  assert.equal(trainingWeek(plan, "2026-12-07", trained), 3);
});

test("a week needs half its planned sessions; moved days count", () => {
  assert.equal(trainingWeek(plan, "2026-11-09", new Set(weekOf("2026-11-02", [0]))), 1, "1 of 3 is not enough");
  assert.equal(trainingWeek(plan, "2026-11-09", new Set(weekOf("2026-11-02", [1, 3]))), 2, "Tue + Thu instead of Mon/Wed");
});

test("a part week before a mid-week start only needs its own sessions; a sessionless one doesn't count", () => {
  const fri = { ...plan, startDate: "2026-11-06" }; // Friday: only Fri is planned that week
  assert.equal(trainingWeek(fri, "2026-11-09", new Set(["2026-11-06"])), 2);
  const sun = { ...plan, startDate: "2026-11-08" }; // Sunday: nothing planned that week
  assert.equal(trainingWeek(sun, "2026-11-09", new Set()), 1);
});

test("training week caps at 6", () => {
  const all = new Set(Array.from({ length: 70 }, (_, k) => addDaysIso(plan.startDate, k)));
  assert.equal(trainingWeek(plan, addDaysIso(plan.startDate, 69), all), 6);
});

test("cycle status: upcoming, break, check-in, ended", () => {
  assert.deepEqual(cycleStatus(plan, "2026-11-01", null), { upcoming: true, checkinOpen: false, ended: false, daysAway: 0, onBreak: false });
  const s = cycleStatus(plan, "2026-11-20", "2026-11-11");
  assert.equal(s.daysAway, 9);
  assert.equal(s.onBreak, false);
  assert.equal(cycleStatus(plan, addDaysIso("2026-11-11", BREAK_DAYS), "2026-11-11").onBreak, true);
  // Never trained: counted from the start date. A workout before the start doesn't count.
  assert.equal(cycleStatus(plan, "2026-11-20", null).daysAway, 18);
  assert.equal(cycleStatus(plan, "2026-11-20", "2026-10-01").daysAway, 18);
  assert.equal(cycleStatus(plan, plan.endDate, "2026-12-10").checkinOpen, true);
  assert.equal(cycleStatus(plan, plan.endDate, "2026-12-10").ended, false);
  assert.equal(cycleStatus(plan, addDaysIso(plan.endDate, 1), "2026-12-10").ended, true);
});

test("returning loads ease back after 3 weeks off", () => {
  assert.equal(returnLoadFactor(21), 1);
  assert.equal(returnLoadFactor(22), 0.9);
  assert.equal(returnLoadFactor(57), 0.8);
  assert.equal(returningLoadKg(100, 10), 100);
  assert.equal(returningLoadKg(100, 30), 90);
  assert.equal(returningLoadKg(62.5, 30), 55, "56.25 rounds down to 55");
  assert.equal(returningLoadKg(100, 90), 80);
  assert.equal(returningLoadKg(12, 90), 9, "dumbbells use 1 kg steps");
  assert.equal(returningLoadKg(2, 90), 1, "never below one step");
});

test("resume: stopped in week 3, back in week 7, carries on from week 3", () => {
  const trained = new Set([...weekOf("2026-11-02", [0, 2, 4]), ...weekOf("2026-11-09", [0, 2, 4]), "2026-11-16"]);
  // Week 7 of the calendar: Monday 14 December. They had reached week 3.
  assert.equal(trainingWeek(plan, "2026-12-14", trained), 3);
  const pauses = [{ pausedFrom: "2026-11-17", resumedOn: "2026-12-14", resumeWeek: 3 }];
  const resumed = { ...plan, pauses };
  assert.equal(trainingWeek(resumed, "2026-12-16", trained), 3, "resume week itself");
  const more = new Set([...trained, ...weekOf("2026-12-14", [0, 2, 4])]);
  assert.equal(trainingWeek(resumed, "2026-12-21", more), 4, "a trained week moves them on");
  assert.equal(trainingWeek(resumed, "2026-12-21", trained), 3, "an untrained week doesn't");
  assert.equal(resumedEndDate("2026-12-14", 3), "2027-01-10", "weeks 3–6 = 4 more weeks");
  assert.equal(resumedEndDate("2026-12-14", 1), addDaysIso("2026-12-14", 41));
  assert.equal(isPaused("2026-11-17", pauses), true);
  assert.equal(isPaused("2026-12-13", pauses), true);
  assert.equal(isPaused("2026-12-14", pauses), false, "the resume day is a training day again");
  assert.equal(isPaused("2026-11-16", pauses), false);
  // Away time restarts at the resume.
  assert.equal(cycleStatus({ ...resumed, endDate: "2027-01-10" }, "2026-12-20", "2026-11-16").daysAway, 6);
});

test("dates in a time zone", () => {
  const at = new Date("2026-12-15T23:30:00Z");
  assert.equal(localDateIn("UTC", at), "2026-12-15");
  assert.equal(localDateIn("Africa/Accra", at), "2026-12-15");
  assert.equal(localDateIn("Asia/Tokyo", at), "2026-12-16");
  assert.equal(localDateIn("America/New_York", at), "2026-12-15");
  assert.equal(localDateIn(null, at), "2026-12-15");
});

test("the check-in opens on day 40, counted back from endDate so a break moves it", () => {
  assert.equal(checkinOpensOn("2026-11-02"), addDaysIso("2026-11-02", 40));
  assert.equal(checkinOpen("2026-11-02", addDaysIso("2026-11-02", 39)), false);
  assert.equal(checkinOpen("2026-11-02", addDaysIso("2026-11-02", 40)), true);
  // Resumed at week 3 on 2026-12-14: weeks 3-6 run to 2027-01-10, check-in opens the day before.
  const end = resumedEndDate("2026-12-14", 3);
  assert.equal(end, "2027-01-10");
  assert.equal(checkinOpensOn("2026-11-02", end), "2027-01-09");
  assert.equal(checkinOpen("2026-11-02", "2026-12-14", end), false);
});
