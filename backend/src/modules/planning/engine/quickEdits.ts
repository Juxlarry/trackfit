import { isCoreExercise, isMainLift } from "./catalog.js";
import { exerciseSwapOptions, familyOf, swapEquipment, type SwapContext } from "./swaps.js";
import type { PlannedExercise, WarmupItem } from "./types.js";

/**
 * Quick edits for today's workout (README "Weekly check-ins, quick edits and
 * body checks", section 2): the time estimate, Save time, Equipment
 * unavailable, and the superset pairing the plan generator also uses for 30
 * and 45-minute sessions. Pure, shared by the API and the app. Nothing here
 * changes the plan: the app keeps the result for this workout only.
 */

export interface QuickExercise extends PlannedExercise {
  /** Rest after each set (after each round in a superset). Defaults to restSeconds(). */
  restSeconds?: number;
  /** Superset group within the session (1, 2, …); partners share it. Absent when not in one. */
  superset?: number | null;
}

export interface QuickSession {
  warmup: WarmupItem[];
  exercises: QuickExercise[];
  /** The 3-minute warm-up: its first move and the light set of the first lift. */
  shortWarmup?: boolean;
}

/** Seconds of work per set: the top of a timed hold ("30-45 s"), else about 40 s. */
const WORK_S = 40;
const SETUP_S = 60;
/** Moving between the two exercises of a superset. */
const SWITCH_S = 15;
export const MAIN_REST_S = 90;
export const ACCESSORY_REST_S = 60;
/** Save time's shorter accessory rest. */
export const SHORT_REST_S = 45;
const WARMUP_MIN = 5;
const SHORT_WARMUP_MIN = 3;
export const SAVE_TIME_CHOICES = [20, 30, 45] as const;

const workSeconds = (reps: string) => {
  const timed = /(\d+)\s*s$/.exec(reps.trim());
  return timed ? Number(timed[1]) : WORK_S;
};
/** The rest the workout timer uses: 90 s after main lifts, 60 s otherwise. */
export const restSeconds = (e: Pick<QuickExercise, "name" | "restSeconds">) => e.restSeconds ?? (isMainLift(e.name) ? MAIN_REST_S : ACCESSORY_REST_S);
/** Accessory work: not a main lift and not core. */
export const isAccessory = (name: string) => !isMainLift(name) && !isCoreExercise(name);

// ── Equipment ─────────────────────────────────────────────────────────────

export type EquipmentTag = "Barbell" | "Bench" | "Cable" | "Machine" | "Dumbbell" | "Band";
export const EQUIPMENT_TAGS: EquipmentTag[] = ["Barbell", "Bench", "Cable", "Machine", "Dumbbell", "Band"];

/** Exercises done on a bench. The library's equipment labels don't record it. */
const BENCH = new Set([
  "bench press", "box squat to bench", "hip thrust", "db hip thrust", "seated db shoulder press", "incline db press", "db bench press",
  "one-arm db row", "db skull crusher", "chest-supported db row", "db pullover", "high-incline db press", "neutral-grip db press",
  "seated db calf raise", "db fly", "bulgarian split squat",
].map((n) => n.toLowerCase()));
export const needsBench = (name: string) => BENCH.has(name.trim().toLowerCase());

/** Everything an exercise needs, Bodyweight left out. */
export function equipmentTags(name: string): EquipmentTag[] {
  const eq = swapEquipment(name);
  const tags: EquipmentTag[] = eq === "Bodyweight" ? [] : [eq as EquipmentTag];
  if (needsBench(name)) tags.push("Bench");
  return tags;
}

/** The equipment a session uses, in a fixed order: what "Equipment unavailable" lists. */
export function sessionEquipment(exercises: { name: string }[]): EquipmentTag[] {
  const used = new Set(exercises.flatMap((e) => equipmentTags(e.name)));
  return EQUIPMENT_TAGS.filter((t) => used.has(t));
}

/** A machine, cable or bench: two of these can't be supersetted without holding two stations. */
const isStation = (name: string) => equipmentTags(name).some((t) => t === "Machine" || t === "Cable" || t === "Bench");

// ── Time estimate ─────────────────────────────────────────────────────────

/** Minutes the session takes: sets of work and rest, 1 minute to set up each exercise, and the warm-up. */
export function estimateMinutes(s: QuickSession): number {
  let seconds = 0;
  const groups = new Map<number, QuickExercise[]>();
  for (const e of s.exercises) {
    if (e.superset) groups.set(e.superset, [...(groups.get(e.superset) ?? []), e]);
    else seconds += e.sets * (workSeconds(e.reps) + restSeconds(e)) + SETUP_S;
  }
  for (const pair of groups.values()) {
    const rounds = Math.max(...pair.map((e) => e.sets));
    const rest = Math.max(...pair.map(restSeconds));
    seconds += pair.reduce((t, e) => t + e.sets * workSeconds(e.reps) + SETUP_S, 0) + rounds * (rest + (pair.length > 1 ? SWITCH_S : 0));
  }
  const warm = s.warmup.length ? (s.shortWarmup ? SHORT_WARMUP_MIN : WARMUP_MIN) : 0;
  return Math.round(seconds / 60) + warm;
}

// ── Supersets ─────────────────────────────────────────────────────────────

const PUSH = new Set(["chestPress", "shoulderPress"]);
const PULL = new Set(["row", "verticalPull"]);

/** A push and a pull main lift (bench with rows, overhead press with pulldowns): they work opposite muscles, so each rests while the other works. */
export function isPushPullPair(a: string, b: string): boolean {
  const fa = familyOf(a), fb = familyOf(b);
  if (!fa || !fb || !isMainLift(a) || !isMainLift(b)) return false;
  return (PUSH.has(fa) && PULL.has(fb)) || (PULL.has(fa) && PUSH.has(fb));
}

/**
 * Two exercises that can share a superset (README "Supersets: main lifts
 * too", decided December 2026):
 *  - two main lifts only as a push and a pull. Their stations don't matter:
 *    the pair is the point of the session.
 *  - a main lift with a core move, not two stations.
 *  - accessory and core work in different families, not two core moves and
 *    not two stations.
 * A main lift never pairs with an accessory, which often trains the same
 * muscles (bench press with a triceps move).
 */
export function canSuperset(a: string, b: string): boolean {
  const fa = familyOf(a), fb = familyOf(b);
  if (fa != null && fa === fb) return false;
  if (isCoreExercise(a) && isCoreExercise(b)) return false;
  const ma = isMainLift(a), mb = isMainLift(b);
  if (ma && mb) return isPushPullPair(a, b);
  if (ma || mb) {
    const other = ma ? b : a;
    if (!isCoreExercise(other)) return false;
  }
  return !(isStation(a) && isStation(b));
}

/**
 * Pairs the session into supersets and moves each partner straight after the
 * exercise it pairs with, in three passes so the best pairs come first: main
 * push/pull lifts, then accessory and core work, then a main lift with core
 * left over. Existing groups and `locked` exercises (sets already ticked) are
 * left alone. Returns the new list and the pairs made.
 */
export function pairSupersets<T extends QuickExercise>(exercises: T[], locked: ReadonlySet<string> = new Set()): { exercises: T[]; pairs: [string, string][] } {
  const list = exercises.map((e) => ({ ...e }));
  let next = Math.max(0, ...list.map((e) => e.superset ?? 0)) + 1;
  const free = (e: T) => !e.superset && !locked.has(e.name);
  const pairs: [string, string][] = [];
  const passes: ((a: string, b: string) => boolean)[] = [
    (a, b) => isMainLift(a) && isMainLift(b),
    (a, b) => !isMainLift(a) && !isMainLift(b),
    () => true,
  ];
  for (const kind of passes) {
    for (let i = 0; i < list.length; i++) {
      if (!free(list[i])) continue;
      const j = list.findIndex((e, k) => k > i && free(e) && kind(list[i].name, e.name) && canSuperset(list[i].name, e.name));
      if (j < 0) continue;
      list[i].superset = next;
      const [partner] = list.splice(j, 1);
      partner.superset = next++;
      list.splice(i + 1, 0, partner);
      pairs.push([list[i].name, partner.name]);
    }
  }
  return { exercises: list, pairs };
}

// ── Save time ─────────────────────────────────────────────────────────────

export type QuickChange =
  | { kind: "SUPERSET"; names: [string, string] }
  | { kind: "REST"; seconds: number }
  | { kind: "SETS"; name: string; from: number; to: number }
  | { kind: "DROP"; name: string }
  | { kind: "WARMUP" };

export interface SaveTimeResult {
  session: QuickSession;
  before: number;
  after: number;
  /** Whether it got down to the time chosen. Main lifts and core never shrink, so it may not. */
  fits: boolean;
  changes: QuickChange[];
  summary: string;
}

export interface SaveTimeChoice {
  minutes: number;
  /** Where trimming actually lands; above `minutes` when main lifts and core alone take longer. */
  after: number;
  fits: boolean;
}

/**
 * The Save time lengths worth offering: shorter than the session's estimate,
 * and each landing somewhere new (two that trim to the same result show once,
 * as the longer one).
 */
export function saveTimeChoices(s: QuickSession, locked: ReadonlySet<string> = new Set()): SaveTimeChoice[] {
  const est = estimateMinutes(s);
  const out: SaveTimeChoice[] = [];
  for (const minutes of [...SAVE_TIME_CHOICES].reverse()) {
    if (minutes >= est) continue;
    const r = saveTime(s, minutes, locked);
    if (r.after >= est || out.some((c) => c.after === r.after)) continue;
    out.push({ minutes, after: r.after, fits: r.fits });
  }
  return out.reverse();
}

/**
 * Trims the session to `minutes`, in this order, stopping once it fits:
 * supersets for accessory and core work, 45 s rest on accessories, 1 set off
 * accessories (never below 2, from the end), accessories dropped from the end,
 * then the short warm-up. Main lifts and core keep their sets. Exercises in
 * `locked` (sets already ticked) aren't touched.
 */
export function saveTime(s: QuickSession, minutes: number, locked: ReadonlySet<string> = new Set()): SaveTimeResult {
  const before = estimateMinutes(s);
  const changes: QuickChange[] = [];
  let cur: QuickSession = { ...s, exercises: s.exercises.map((e) => ({ ...e })) };
  const fits = () => estimateMinutes(cur) <= minutes;
  const open = (e: QuickExercise) => !locked.has(e.name);

  if (!fits()) {
    const paired = pairSupersets(cur.exercises, locked);
    cur = { ...cur, exercises: paired.exercises };
    for (const names of paired.pairs) changes.push({ kind: "SUPERSET", names });
  }
  if (!fits() && cur.exercises.some((e) => open(e) && isAccessory(e.name) && restSeconds(e) > SHORT_REST_S)) {
    cur = { ...cur, exercises: cur.exercises.map((e) => (open(e) && isAccessory(e.name) ? { ...e, restSeconds: Math.min(restSeconds(e), SHORT_REST_S) } : e)) };
    changes.push({ kind: "REST", seconds: SHORT_REST_S });
  }
  for (let k = cur.exercises.length - 1; k >= 0 && !fits(); k--) {
    const e = cur.exercises[k];
    if (!open(e) || !isAccessory(e.name) || e.sets <= 2) continue;
    cur.exercises[k] = { ...e, sets: e.sets - 1 };
    changes.push({ kind: "SETS", name: e.name, from: e.sets, to: e.sets - 1 });
  }
  for (let k = cur.exercises.length - 1; k >= 0 && !fits(); k--) {
    const e = cur.exercises[k];
    if (!open(e) || !isAccessory(e.name)) continue;
    const gone = cur.exercises.splice(k, 1)[0];
    // A dropped exercise's partner goes back to straight sets.
    if (gone.superset) cur.exercises = cur.exercises.map((x) => (x.superset === gone.superset ? { ...x, superset: null } : x));
    changes.push({ kind: "DROP", name: gone.name });
  }
  if (!fits() && cur.warmup.length && !cur.shortWarmup) {
    cur = { ...cur, shortWarmup: true };
    changes.push({ kind: "WARMUP" });
  }
  // Pairs broken up by a drop aren't worth reporting as supersets, nor sets taken off an exercise later dropped.
  const live = new Set(cur.exercises.filter((e) => e.superset).map((e) => e.name));
  const kept = new Set(cur.exercises.map((e) => e.name));
  const shown = changes.filter((c) => (c.kind !== "SUPERSET" || c.names.every((n) => live.has(n))) && (c.kind !== "SETS" || kept.has(c.name)));
  const after = estimateMinutes(cur);
  return { session: cur, before, after, fits: after <= minutes, changes: shown, summary: saveTimeSummary(before, after, shown) };
}

const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/** "45 → 30 min: Leg extension and Calf raise as a superset, 1 set less on 2 exercises, Lying leg curl dropped." */
export function saveTimeSummary(before: number, after: number, changes: QuickChange[]): string {
  const parts: string[] = [];
  for (const c of changes) if (c.kind === "SUPERSET") parts.push(`${c.names[0]} and ${c.names[1]} as a superset`);
  const rest = changes.find((c) => c.kind === "REST");
  if (rest && rest.kind === "REST") parts.push(`${rest.seconds} s rest on accessories`);
  const sets = changes.filter((c) => c.kind === "SETS").length;
  if (sets) parts.push(`1 set less on ${sets === 1 ? "1 exercise" : `${sets} exercises`}`);
  const dropped = changes.flatMap((c) => (c.kind === "DROP" ? [c.name] : []));
  if (dropped.length) parts.push(`${list(dropped)} dropped`);
  if (changes.some((c) => c.kind === "WARMUP")) parts.push("a 3-minute warm-up");
  if (!parts.length) return `About ${before} min already.`;
  const text = list(parts);
  return `${before} → ${after} min: ${text[0].toUpperCase()}${text.slice(1)}.`;
}

// ── Equipment unavailable ─────────────────────────────────────────────────

export interface EquipmentChange {
  name: string;
  /** The top option without the missing equipment, or null: skip it today. */
  to: string | null;
  /** Every option without it, best first, for picking another. */
  options: string[];
}

/**
 * For each exercise that needs any of `missing`, the best swap that doesn't
 * (exerciseSwapOptions' order). Picks don't repeat within the session.
 * Exercises in `locked` (sets already ticked) are left alone.
 */
export function withoutEquipment(
  exercises: { name: string }[], missing: EquipmentTag[], ctx: Omit<SwapContext, "sessionExercises">, locked: ReadonlySet<string> = new Set(),
): EquipmentChange[] {
  const gone = new Set(missing);
  const avoids = (n: string) => !equipmentTags(n).some((t) => gone.has(t));
  const session = exercises.map((e) => e.name);
  const out: EquipmentChange[] = [];
  for (const e of exercises) {
    if (locked.has(e.name) || avoids(e.name)) continue;
    const options = exerciseSwapOptions(e.name, { ...ctx, sessionExercises: session }, 100).map((o) => o.name).filter(avoids);
    const to = options[0] ?? null;
    if (to) session.push(to);
    out.push({ name: e.name, to, options });
  }
  return out;
}
