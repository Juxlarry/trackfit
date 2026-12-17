import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildWeek, canSuperset, equipmentTags, estimateMinutes, needsBench, pairSupersets, saveTime, saveTimeChoices, saveTimeSummary,
  sessionEquipment, withoutEquipment,
} from "./index.js";
import type { PlannedExercise, QuickSession, TrainingInput } from "./index.js";

const t: TrainingInput = {
  sex: "MALE", age: 30, heightCm: 168, weightKg: 81, bodyFatLevel: 2, goal: "LOSE_FAT", targetWeightKg: 71, pace: "MODERATE",
  experience: "SOME", liftComfort: "LEARNING", equipment: "FULL_GYM", availableDays: [0, 1, 2, 3, 4], daysPerWeek: 4, sessionMinutes: 60,
  split: "AUTO", fullBodyDay: false, priorityMuscles: [], lowPriorityMuscles: [], injuries: [], activityLevel: "DESK", sleepHours: 7,
  sleepQuality: null, trainTime: null, busyness: null, warmup: true, cardioLikes: [], blockers: [],
};
const ex = (name: string, sets = 3, reps = "10-15"): PlannedExercise => ({ name, pattern: null, sets, reps, isCore: false, swapped: false, replaces: null });
const warmup = [{ name: "Arm circles", dose: "30 s" }, { name: "Light set of your first lift", dose: "1 x 10" }];

test("estimate: matches the plan's session lengths", () => {
  // Short sessions include supersets, push/pull main lifts too, so they come in under their length.
  for (const [mins, lo, hi] of [[30, 22, 34], [45, 30, 48], [60, 52, 62]] as const) {
    for (const equipment of ["FULL_GYM", "DUMBBELLS", "BODYWEIGHT"] as const) {
      for (const s of buildWeek({ ...t, sessionMinutes: mins, equipment }).sessions) {
        const m = estimateMinutes(s);
        assert.ok(m >= lo && m <= hi, `${equipment} ${mins} min ${s.name}: ${m}`);
      }
    }
  }
});

test("estimate: work, rest, setup and warm-up add up", () => {
  // 3 × (40 s + 90 s) + 60 s = 450 s; 3 × (40 + 60) + 60 = 360 s → 810 s = 14 min, + 5 warm-up.
  const s: QuickSession = { warmup, exercises: [ex("Back squat", 3, "6-10"), ex("DB curl")] };
  assert.equal(estimateMinutes(s), 19);
  assert.equal(estimateMinutes({ ...s, shortWarmup: true }), 17);
  assert.equal(estimateMinutes({ ...s, warmup: [] }), 14);
  // A timed hold counts its top time: 3 × (45 + 60) + 60 = 375 s.
  assert.equal(estimateMinutes({ warmup: [], exercises: [ex("Plank", 3, "30-45 s")] }), 6);
  // A superset shares the rest: 3 × 40 × 2 + 120 setup + 3 × (60 + 15) = 585 s ≈ 10 min, against 12 straight.
  const pair: QuickSession = { warmup: [], exercises: [{ ...ex("DB curl"), superset: 1 }, { ...ex("Rope pushdown"), superset: 1 }] };
  assert.equal(estimateMinutes(pair), 10);
  assert.equal(estimateMinutes({ warmup: [], exercises: [ex("DB curl"), ex("Rope pushdown")] }), 12);
});

test("supersets: push/pull main lifts, main with core, accessories apart; never same family, two core or two stations", () => {
  assert.equal(canSuperset("DB curl", "Rope pushdown"), true);
  assert.equal(canSuperset("Walking lunge", "Hanging knee raise"), true);
  assert.equal(canSuperset("Bench press", "Lat pulldown"), true, "push/pull, stations don't matter");
  assert.equal(canSuperset("Seated DB shoulder press", "Chest-supported row"), true);
  assert.equal(canSuperset("Bench press", "Overhead press"), false, "two pushes");
  assert.equal(canSuperset("Back squat", "Romanian deadlift"), false, "two lower main lifts");
  assert.equal(canSuperset("Back squat", "Hanging knee raise"), true, "main lift with core");
  assert.equal(canSuperset("Lat pulldown", "Cable crunch"), false, "main with core, but two cable stations");
  assert.equal(canSuperset("Bench press", "DB curl"), false, "main lift with an accessory");
  assert.equal(canSuperset("DB curl", "Hammer curl"), false, "same family");
  assert.equal(canSuperset("Plank", "Dead bug"), false, "two core");
  assert.equal(canSuperset("Cable lateral raise", "Rope pushdown"), false, "two cable stations");
  assert.equal(canSuperset("Leg extension", "Seated DB calf raise"), false, "a machine and a bench");
});

test("supersets: partners move next to each other; locked and grouped ones stay", () => {
  const list = [ex("Bench press", 4, "6-10"), ex("DB curl"), ex("Lat pulldown", 4, "6-10"), ex("Rope pushdown"), ex("Cable crunch")];
  const { exercises, pairs } = pairSupersets(list);
  assert.deepEqual(pairs, [["Bench press", "Lat pulldown"], ["DB curl", "Rope pushdown"]], "main push/pull first");
  assert.deepEqual(exercises.map((e) => [e.name, e.superset ?? null]), [
    ["Bench press", 1], ["Lat pulldown", 1], ["DB curl", 2], ["Rope pushdown", 2], ["Cable crunch", null],
  ]);
  assert.deepEqual(pairSupersets(list, new Set(["DB curl"])).pairs, [["Bench press", "Lat pulldown"]], "with DB curl ticked, the pushdown and crunch are both cable: no second pair");
  const lower = [ex("Back squat", 4, "6-10"), ex("Romanian deadlift", 4, "6-10"), ex("Hanging knee raise")];
  assert.deepEqual(pairSupersets(lower).pairs, [["Back squat", "Hanging knee raise"]], "main with core comes last");
});

test("plan: 30 and 45-minute sessions get supersets, longer ones don't", () => {
  const groups = (mins: 30 | 45 | 60 | 75) => buildWeek({ ...t, sessionMinutes: mins, equipment: "DUMBBELLS", warmup: false }).sessions.flatMap((s) => s.exercises.filter((e) => e.superset));
  assert.ok(groups(45).length > 0);
  assert.equal(groups(60).length, 0);
  for (const s of buildWeek({ ...t, sessionMinutes: 45, warmup: false }).sessions) {
    for (const g of new Set(s.exercises.map((e) => e.superset).filter(Boolean))) {
      const pair = s.exercises.filter((e) => e.superset === g);
      assert.equal(pair.length, 2);
      assert.equal(s.exercises.indexOf(pair[1]), s.exercises.indexOf(pair[0]) + 1, "partners sit together");
      assert.ok(canSuperset(pair[0].name, pair[1].name));
    }
  }
});

test("save time: supersets, rest, sets, drops, then warm-up, stopping once it fits", () => {
  const s: QuickSession = {
    warmup, exercises: [ex("Back squat", 4, "6-10"), ex("Romanian deadlift", 4, "6-10"), ex("DB curl", 4), ex("Rope pushdown", 4), ex("DB lateral raise", 4), ex("Plank", 4, "30-45 s")],
  };
  const before = estimateMinutes(s);
  const light = saveTime(s, before - 3);
  assert.deepEqual(light.changes.map((c) => c.kind), ["SUPERSET", "SUPERSET"], "pairing alone was enough");
  assert.ok(light.fits);

  const hard = saveTime(s, 20);
  const kinds = hard.changes.map((c) => c.kind);
  assert.deepEqual([...new Set(kinds)], ["SUPERSET", "REST", "SETS", "DROP", "WARMUP"].filter((k) => kinds.includes(k as any)), "in order");
  const main = hard.session.exercises.filter((e) => /squat|deadlift/i.test(e.name));
  assert.deepEqual(main.map((e) => e.sets), [4, 4], "main lifts keep their sets");
  assert.equal(hard.session.exercises.find((e) => e.name === "Plank")?.sets, 4, "core keeps its sets");
  assert.ok(hard.session.exercises.every((e) => !e.superset || hard.session.exercises.filter((x) => x.superset === e.superset).length === 2), "no half pairs");
  assert.equal(hard.fits, hard.after <= 20);
  assert.match(hard.summary, new RegExp(`^${hard.before} → ${hard.after} min: `));
});

test("save time: an exercise dropped isn't also reported as trimmed", () => {
  const s: QuickSession = { warmup, exercises: [ex("Bench press", 4, "6-10"), ex("Lat pulldown", 4, "6-10"), ex("Cable lateral raise", 4), ex("Cable crunch", 4)] };
  const r = saveTime(s, 20);
  const dropped = r.changes.flatMap((c) => (c.kind === "DROP" ? [c.name] : []));
  assert.ok(dropped.length > 0);
  assert.ok(!r.changes.some((c) => c.kind === "SETS" && dropped.includes(c.name)), r.summary);
});

test("save time: never below 2 sets, never touches locked exercises", () => {
  const s: QuickSession = { warmup: [], exercises: [ex("Bench press", 4, "6-10"), ex("DB curl", 2), ex("Rope pushdown", 3)] };
  const r = saveTime(s, 5, new Set(["Rope pushdown"]));
  assert.equal(r.session.exercises.find((e) => e.name === "Rope pushdown")?.sets, 3);
  assert.ok(!r.changes.some((c) => c.kind === "SETS" && c.name === "DB curl"), "already at 2");
  assert.ok(r.changes.some((c) => c.kind === "DROP" && c.name === "DB curl"));
});

test("save time: choices only show lengths that land somewhere new", () => {
  const lower = buildWeek(t).sessions.find((s) => /Lower/.test(s.name))!;
  const choices = saveTimeChoices(lower);
  assert.ok(choices.length >= 1);
  const afters = choices.map((c) => c.after);
  assert.equal(new Set(afters).size, afters.length);
  assert.ok(choices.every((c) => c.after < estimateMinutes(lower)));
  assert.deepEqual(saveTimeChoices({ warmup: [], exercises: [ex("DB curl", 2)] }), [], "already short");
});

test("save time summary", () => {
  assert.equal(
    saveTimeSummary(45, 30, [{ kind: "SUPERSET", names: ["Leg extension", "Calf raise"] }, { kind: "SETS", name: "a", from: 3, to: 2 }, { kind: "SETS", name: "b", from: 3, to: 2 }, { kind: "DROP", name: "Lying leg curl" }]),
    "45 → 30 min: Leg extension and Calf raise as a superset, 1 set less on 2 exercises and Lying leg curl dropped.",
  );
});

test("equipment: tags include the bench, and a session lists what it uses", () => {
  assert.deepEqual(equipmentTags("Bench press"), ["Barbell", "Bench"]);
  assert.deepEqual(equipmentTags("Incline DB press"), ["Dumbbell", "Bench"]);
  assert.deepEqual(equipmentTags("Push-up"), []);
  assert.equal(needsBench("Bulgarian split squat"), true);
  assert.deepEqual(sessionEquipment([ex("Bench press"), ex("Lat pulldown"), ex("Push-up")]), ["Barbell", "Bench", "Cable"]);
});

test("equipment unavailable: swaps avoid every missing piece, don't repeat, and skip when nothing fits", () => {
  const ctx = { equipment: "FULL_GYM" as const, injuries: [], liftComfort: "LEARNING" as const, planExercises: [] };
  const r = withoutEquipment([ex("Bench press"), ex("Incline DB press"), ex("Lat pulldown"), ex("Push-up")], ["Bench", "Barbell"], ctx);
  assert.deepEqual(r.map((c) => c.name), ["Bench press", "Incline DB press"], "only what needs them");
  for (const c of r) {
    assert.ok(c.to && !equipmentTags(c.to).some((x) => x === "Bench" || x === "Barbell"), `${c.name} → ${c.to}`);
    assert.ok(c.options.every((o) => !equipmentTags(o).includes("Bench")));
  }
  assert.notEqual(r[0].to, r[1].to, "no repeats");
  assert.ok(!r.some((c) => c.to === "Push-up"), "already in the session");
  const bw = withoutEquipment([ex("Hip thrust")], ["Barbell", "Bench", "Dumbbell", "Machine", "Cable", "Band"], { ...ctx, equipment: "BANDS" });
  assert.ok(bw[0].to === null || equipmentTags(bw[0].to).length === 0);
  const locked = withoutEquipment([ex("Bench press")], ["Barbell"], ctx, new Set(["Bench press"]));
  assert.deepEqual(locked, []);
});
