import { addDaysIso, daysBetween } from "./engine.js";
import type { Sex } from "./types.js";

/**
 * Body checks (README "Weekly check-ins, quick edits and body checks",
 * section 3): photos, measurements and a body-fat estimate on one date. Pure,
 * shared by the API and the app. Body fat never changes calorie targets
 * (decision 9).
 */

/** The photo slots: Day 1, Week 3 and Week 6 of a cycle (web/src/lib/media.ts MEDIA_SLOTS). */
export const BODY_SLOTS = [
  { label: "Day 1", dayOffset: 0 },
  { label: "Week 3", dayOffset: 14 },
  { label: "Week 6", dayOffset: 35 },
] as const;
export type BodySlot = (typeof BODY_SLOTS)[number]["label"];
/** A body check this close to a slot's day fills that slot. */
export const SLOT_WINDOW_DAYS = 3;

/** The slot a body check on `date` fills in a cycle starting `startDate`, if any. */
export function slotFor(startDate: string, date: string): BodySlot | null {
  for (const s of BODY_SLOTS) {
    if (Math.abs(daysBetween(addDaysIso(startDate, s.dayOffset), date)) <= SLOT_WINDOW_DAYS) return s.label;
  }
  return null;
}

/**
 * US Navy circumference method (Hodgdon and Beckett, 1984), in cm. Women need
 * hips too. Null when a measurement is missing or the numbers can't be right
 * (waist not above neck, or a result outside 3-60%).
 */
export function navyBodyFat(p: { sex: Sex; heightCm: number; waistCm?: number | null; neckCm?: number | null; hipCm?: number | null }): number | null {
  const { sex, heightCm: h, waistCm: w, neckCm: n, hipCm: hip } = p;
  if (!h || !w || !n) return null;
  let pct: number;
  if (sex === "MALE") {
    if (w <= n) return null;
    pct = 495 / (1.0324 - 0.19077 * Math.log10(w - n) + 0.15456 * Math.log10(h)) - 450;
  } else {
    if (!hip || w + hip <= n) return null;
    pct = 495 / (1.29579 - 0.35004 * Math.log10(w + hip - n) + 0.221 * Math.log10(h)) - 450;
  }
  if (!Number.isFinite(pct) || pct < 3 || pct > 60) return null;
  return Math.round(pct * 10) / 10;
}

/** The visual slider: the range it covers, and the five illustrated body types it steps through (as in onboarding). */
export const VISUAL_RANGE: Record<Sex, { min: number; max: number; firstLevel: number }> = {
  MALE: { min: 8, max: 40, firstLevel: 10 },
  FEMALE: { min: 15, max: 48, firstLevel: 18 },
};

/** Which of the five illustrated body types (0-4) a percentage looks like. Bands are 5 points wide. */
export function visualLevel(sex: Sex, pct: number): number {
  return Math.max(0, Math.min(4, Math.floor((pct - VISUAL_RANGE[sex].firstLevel) / 5)));
}

/** Measurements accepted, in cm, and body fat in %. Outside these the entry is refused. */
export const BODY_LIMITS = {
  waistCm: [40, 250], neckCm: [20, 70], hipCm: [50, 250], chestCm: [50, 200], armCm: [15, 70], thighCm: [25, 120], bodyFatPct: [3, 60],
} as const;
export type BodyMeasure = keyof typeof BODY_LIMITS;

/** The first problem with an entry, or null. */
export function bodyCheckIssue(m: Partial<Record<BodyMeasure, number | null>>): string | null {
  for (const [k, [lo, hi]] of Object.entries(BODY_LIMITS) as [BodyMeasure, readonly [number, number]][]) {
    const v = m[k];
    if (v == null) continue;
    if (!Number.isFinite(v) || v < lo || v > hi) return `${LABEL[k]} must be between ${lo} and ${hi}${k === "bodyFatPct" ? "%" : " cm"}.`;
  }
  return null;
}
const LABEL: Record<BodyMeasure, string> = {
  waistCm: "Waist", neckCm: "Neck", hipCm: "Hips", chestCm: "Chest", armCm: "Arm", thighCm: "Thigh", bodyFatPct: "Body fat",
};

export interface BodyPoint { date: string; waistCm: number | null; bodyFatPct: number | null }

/** Change across a span: first and last entries that have each value. Null when fewer than two. */
export function bodyChange(points: BodyPoint[]): { waistCm: number | null; bodyFatPct: number | null } {
  const sorted = [...points].sort((a, b) => a.date.localeCompare(b.date));
  const diff = (k: "waistCm" | "bodyFatPct") => {
    const xs = sorted.filter((p) => p[k] != null);
    return xs.length >= 2 ? Math.round((xs.at(-1)![k]! - xs[0][k]!) * 10) / 10 : null;
  };
  return { waistCm: diff("waistCm"), bodyFatPct: diff("bodyFatPct") };
}
