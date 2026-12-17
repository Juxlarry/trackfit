import { estimateMinutes, isCoreExercise, patternOf, saveTime, type QuickExercise, type QuickSession } from "@engine";
import type { PlannedExerciseDto, PlannedSessionDto } from "../graphql/types";
import type { ActiveWorkout, WorkoutEdits, WorkoutRow } from "../lib/activeWorkout";

/**
 * Today-only Quick edits applied to a workout (README "Weekly check-ins, quick
 * edits and body checks", section 2). Exercises keep their index: planned
 * 0…n-1, then added n, n+1, …; edits only change order, sets, rest, supersets
 * and what's hidden. Nothing here touches the plan.
 */

const COMPOUND = new Set(["squat", "rdl", "bench", "row", "pulldown", "press", "thrust", "lunge"]);

/** Every exercise in today's workout: planned (with today-only swaps), then added ones. */
export function workoutExercises(session: PlannedSessionDto, w: Pick<ActiveWorkout, "oneOff" | "edits">): PlannedExerciseDto[] {
  const planned = session.exercises.map((e, ei) => {
    const o = w.oneOff[ei];
    return o ? { ...e, exerciseId: o.exerciseId, name: o.name, pattern: patternOf(o.name), suggestedLoadKg: o.suggestedLoadKg, startLoadKg: null, swapped: false, replaces: null, swappedFrom: null, offer: null } : e;
  });
  const added = (w.edits?.added ?? []).map((a): PlannedExerciseDto => ({
    exerciseId: a.exerciseId, name: a.name, pattern: a.pattern, sets: a.sets, reps: a.reps, isCore: isCoreExercise(a.name), swapped: false,
    replaces: null, suggestedLoadKg: a.suggestedLoadKg, startLoadKg: null, swappedFrom: null, offer: null, superset: null,
  }));
  return [...planned, ...added];
}

/** The order exercises show in today, without hidden ones. */
export function viewOrder(count: number, edits: WorkoutEdits | undefined): number[] {
  const base = edits?.order ?? [];
  const order = [...base.filter((i) => i < count), ...Array.from({ length: count }, (_, i) => i).filter((i) => !base.includes(i))];
  const removed = new Set(edits?.removed ?? []);
  return order.filter((i) => !removed.has(i));
}

export const setsOf = (e: PlannedExerciseDto, ei: number, edits?: WorkoutEdits) => edits?.sets?.[ei] ?? e.sets;
export const groupOf = (e: PlannedExerciseDto, ei: number, edits?: WorkoutEdits): number | null =>
  edits?.superset && ei in edits.superset ? edits.superset[ei] : e.superset ?? null;
/** Rest after a set: 90 s on compound lifts, 60 s otherwise, unless Save time shortened it. */
export const restOf = (e: PlannedExerciseDto, ei: number, edits?: WorkoutEdits) =>
  edits?.rest?.[ei] ?? (e.pattern && COMPOUND.has(e.pattern) ? 90 : 60);

/** Rows fitted to a set count: extra rows are added blank, untouched extra rows dropped. */
export function fitRows(rows: WorkoutRow[], sets: number): WorkoutRow[] {
  if (rows.length >= sets) return rows.slice(0, Math.max(sets, rows.findLastIndex((r) => r.done) + 1));
  return [...rows, ...Array.from({ length: sets - rows.length }, () => ({ kg: "", reps: "", done: false }))];
}

/** About how long a planned session takes (engine estimateMinutes), for Train and the preview. */
export const plannedMinutes = (s: PlannedSessionDto) =>
  estimateMinutes({ warmup: s.warmup, exercises: s.exercises.map((e) => ({ ...e, pattern: e.pattern as QuickExercise["pattern"] })) });

/** Today's workout as the engine sees it, in view order. */
export function quickSession(session: PlannedSessionDto, w: ActiveWorkout, exs: PlannedExerciseDto[]): { s: QuickSession; index: number[] } {
  const index = viewOrder(exs.length, w.edits);
  return {
    index,
    s: {
      warmup: session.warmup, shortWarmup: !!w.edits?.shortWarmup,
      exercises: index.map((ei): QuickExercise => ({
        ...exs[ei], pattern: exs[ei].pattern as QuickExercise["pattern"], sets: setsOf(exs[ei], ei, w.edits),
        restSeconds: restOf(exs[ei], ei, w.edits), superset: groupOf(exs[ei], ei, w.edits),
      })),
    },
  };
}

/** Exercises with a ticked set: quick edits leave them alone. */
export const lockedNames = (index: number[], exs: PlannedExerciseDto[], rows: WorkoutRow[][]) =>
  new Set(index.filter((ei) => rows[ei]?.some((r) => r.done)).map((ei) => exs[ei].name));

/** Applies Save time to the workout: new order, sets, rest, supersets, drops and warm-up, with Undo kept. */
export function applySaveTime(session: PlannedSessionDto, w: ActiveWorkout, exs: PlannedExerciseDto[], minutes: number): ActiveWorkout {
  const { s, index } = quickSession(session, w, exs);
  const locked = lockedNames(index, exs, w.rows);
  const r = saveTime(s, minutes, locked);
  const byName = new Map(index.map((ei) => [exs[ei].name, ei]));
  const kept = r.session.exercises.map((e) => byName.get(e.name)!);
  const dropped = index.filter((ei) => !kept.includes(ei));
  const prev = w.edits ?? {};
  const { saveTime: _old, ...before } = prev;
  const sets = { ...prev.sets }, rest = { ...prev.rest }, superset = { ...prev.superset };
  const trimmed: number[] = [];
  r.session.exercises.forEach((e, k) => {
    const ei = kept[k];
    if (e.sets !== setsOf(exs[ei], ei, prev)) { sets[ei] = e.sets; trimmed.push(ei); }
    if (e.restSeconds != null && e.restSeconds !== restOf(exs[ei], ei, prev)) rest[ei] = e.restSeconds;
    superset[ei] = e.superset ?? null;
  });
  const edits: WorkoutEdits = {
    ...prev, order: [...kept, ...(prev.order ?? []).filter((ei) => !kept.includes(ei) && !dropped.includes(ei))],
    removed: [...new Set([...(prev.removed ?? []), ...dropped])], sets, rest, superset, shortWarmup: !!r.session.shortWarmup,
    saveTime: { minutes, summary: r.summary, trimmed, dropped, before },
  };
  return { ...w, edits, rows: w.rows.map((rows, ei) => (ei in sets ? fitRows(rows, sets[ei]) : rows)) };
}

/** Undo Save time while nothing it changed has a ticked set. */
export function canUndoSaveTime(w: ActiveWorkout): boolean {
  const st = w.edits?.saveTime;
  if (!st) return false;
  return [...st.trimmed, ...st.dropped].every((ei) => !w.rows[ei]?.some((r) => r.done));
}

export function undoSaveTime(w: ActiveWorkout, exs: PlannedExerciseDto[]): ActiveWorkout {
  const before = w.edits?.saveTime?.before ?? {};
  return { ...w, edits: before, rows: w.rows.map((rows, ei) => fitRows(rows, setsOf(exs[ei], ei, before))) };
}

/** Next free superset number in today's workout. */
export function nextGroup(exs: PlannedExerciseDto[], edits?: WorkoutEdits): number {
  return Math.max(0, ...exs.map((e, ei) => groupOf(e, ei, edits) ?? 0)) + 1;
}

/** Pairs two exercises by hand ("Superset with…"): partner moves next to the first; any old pairs they were in break up. */
export function pairByHand(w: ActiveWorkout, exs: PlannedExerciseDto[], a: number, b: number): ActiveWorkout {
  const edits = w.edits ?? {};
  const superset: Record<number, number | null> = { ...edits.superset };
  for (const x of [a, b]) {
    const g = groupOf(exs[x], x, edits);
    if (g != null) exs.forEach((e, ei) => { if (groupOf(e, ei, edits) === g) superset[ei] = null; });
  }
  const g = nextGroup(exs, { ...edits, superset });
  superset[a] = g;
  superset[b] = g;
  const order = viewOrder(exs.length, edits).filter((ei) => ei !== b);
  order.splice(order.indexOf(a) + 1, 0, b);
  return { ...w, edits: { ...edits, superset, order: [...order, ...(edits.removed ?? [])] } };
}

/** Back to straight sets for both exercises in a superset. */
export function unpair(w: ActiveWorkout, exs: PlannedExerciseDto[], ei: number): ActiveWorkout {
  const edits = w.edits ?? {};
  const g = groupOf(exs[ei], ei, edits);
  const superset: Record<number, number | null> = { ...edits.superset };
  exs.forEach((e, k) => { if (groupOf(e, k, edits) === g) superset[k] = null; });
  return { ...w, edits: { ...edits, superset } };
}

/** "Remove" for today: hidden, and its partner goes back to straight sets. */
export function removeToday(w: ActiveWorkout, exs: PlannedExerciseDto[], ei: number): ActiveWorkout {
  const paired = groupOf(exs[ei], ei, w.edits) != null ? unpair(w, exs, ei) : w;
  const edits = paired.edits ?? {};
  return { ...paired, edits: { ...edits, removed: [...new Set([...(edits.removed ?? []), ei])] } };
}

/** Index in the warm-up list shown with the 3-minute warm-up: its first move and the light set of the first lift. */
export const shortWarmupItems = (count: number) => (count <= 2 ? Array.from({ length: count }, (_, i) => i) : [0, count - 1]);

/** What the log records about today's quick edits; null when nothing changed. */
export function quickEditsLog(w: ActiveWorkout, exs: PlannedExerciseDto[], planned: number) {
  const e = w.edits;
  if (!e) return null;
  const id = (ei: number) => exs[ei]?.exerciseId;
  const ids = (xs: number[]) => [...new Set(xs.map(id).filter((x): x is string => !!x))];
  const dropped = e.saveTime?.dropped ?? [];
  const log = {
    minutes: e.saveTime?.minutes ?? null,
    trimmedExerciseIds: ids(e.saveTime?.trimmed ?? []),
    droppedExerciseIds: ids(dropped),
    removedExerciseIds: ids((e.removed ?? []).filter((ei) => !dropped.includes(ei) && ei < planned)),
    addedExerciseIds: ids((e.added ?? []).map((_, k) => planned + k)),
    missingEquipment: e.missing ?? [],
  };
  const empty = !log.minutes && !log.missingEquipment.length && [log.trimmedExerciseIds, log.droppedExerciseIds, log.removedExerciseIds, log.addedExerciseIds].every((x) => !x.length);
  return empty ? null : log;
}
