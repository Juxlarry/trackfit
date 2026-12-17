import { test } from "node:test";
import assert from "node:assert/strict";
import { addDaysIso, bodyChange, bodyCheckIssue, navyBodyFat, slotFor, visualLevel } from "./index.js";

test("Navy formula: published worked examples, and nonsense refused", () => {
  // Hodgdon and Beckett metric form. 178 cm, waist 86, neck 38 → about 17%.
  assert.equal(navyBodyFat({ sex: "MALE", heightCm: 178, waistCm: 86, neckCm: 38 }), 17.2);
  assert.equal(navyBodyFat({ sex: "FEMALE", heightCm: 165, waistCm: 76, neckCm: 33, hipCm: 100 }), 29.9);
  assert.equal(navyBodyFat({ sex: "FEMALE", heightCm: 165, waistCm: 76, neckCm: 33 }), null, "women need hips");
  assert.equal(navyBodyFat({ sex: "MALE", heightCm: 178, waistCm: 38, neckCm: 40 }), null, "waist must be above neck");
  assert.equal(navyBodyFat({ sex: "MALE", heightCm: 178, waistCm: 86, neckCm: null }), null);
  // A bigger waist reads higher.
  assert.ok(navyBodyFat({ sex: "MALE", heightCm: 178, waistCm: 96, neckCm: 38 })! > 17.2);
});

test("visual slider: the five onboarding body types, 5 points apart", () => {
  assert.equal(visualLevel("MALE", 8), 0);
  assert.equal(visualLevel("MALE", 14), 0);
  assert.equal(visualLevel("MALE", 15), 1);
  assert.equal(visualLevel("MALE", 27), 3);
  assert.equal(visualLevel("MALE", 40), 4);
  assert.equal(visualLevel("FEMALE", 22), 0);
  assert.equal(visualLevel("FEMALE", 23), 1);
  assert.equal(visualLevel("FEMALE", 48), 4);
});

test("slots: within 3 days of Day 1, Week 3 or Week 6", () => {
  const start = "2026-11-02";
  assert.equal(slotFor(start, start), "Day 1");
  assert.equal(slotFor(start, addDaysIso(start, 3)), "Day 1");
  assert.equal(slotFor(start, addDaysIso(start, 4)), null);
  assert.equal(slotFor(start, addDaysIso(start, 11)), "Week 3");
  assert.equal(slotFor(start, addDaysIso(start, 17)), "Week 3");
  assert.equal(slotFor(start, addDaysIso(start, 25)), null);
  assert.equal(slotFor(start, addDaysIso(start, 38)), "Week 6");
  assert.equal(slotFor(start, addDaysIso(start, -2)), "Day 1", "a day or two before the start counts too");
});

test("limits and change over a cycle", () => {
  assert.equal(bodyCheckIssue({ waistCm: 82, bodyFatPct: 20 }), null);
  assert.match(bodyCheckIssue({ waistCm: 30 })!, /Waist must be between 40 and 250 cm/);
  assert.match(bodyCheckIssue({ bodyFatPct: 70 })!, /Body fat must be between 3 and 60%/);
  assert.deepEqual(bodyChange([
    { date: "2026-11-02", waistCm: 90, bodyFatPct: 24 },
    { date: "2026-11-20", waistCm: null, bodyFatPct: 23 },
    { date: "2026-12-10", waistCm: 87, bodyFatPct: null },
  ]), { waistCm: -3, bodyFatPct: -1 });
  assert.deepEqual(bodyChange([{ date: "2026-11-02", waistCm: 90, bodyFatPct: 24 }]), { waistCm: null, bodyFatPct: null });
});
