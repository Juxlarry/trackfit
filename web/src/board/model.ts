import { addDaysIso, cellPosition, daysBetween, mondayOf, viewRows, weekRows, type BoardView } from "@engine";
import type { BoardCycle, BoardDay, BoardPhoto, Part, ProgressBoardData } from "./data";
import { PARTS } from "./data";

// ── What the board can show ────────────────────────────────────────────

export type ViewKind = "week" | "month" | "cycle" | "all";
export type MapKind = "days" | "meals" | "hours" | "strength" | "muscles";
export type MetricId = "score" | "volume" | "sets" | "cardio" | "kcal" | "protein" | "weight";
export type MarkerKind = "PR" | "PHOTO" | "WEIGH_IN" | "CYCLE_START" | "CYCLE_END" | "RESUMED";
export type Preset = "top" | "iso" | "skyline";

export const VIEWS: { id: ViewKind; label: string; key: string }[] = [
  { id: "week", label: "Week", key: "1" }, { id: "month", label: "Month", key: "2" },
  { id: "cycle", label: "Cycle", key: "3" }, { id: "all", label: "All time", key: "4" },
];
export const MAPS: { id: MapKind; label: string; help: string }[] = [
  { id: "days", label: "Days", help: "Each block is a day" },
  { id: "meals", label: "Meals", help: "Each block stacks that day's planned meals: eaten, swapped or missed" },
  { id: "hours", label: "When you train", help: "Weekday by time of day. Taller = more sessions started then" },
  { id: "strength", label: "Strength", help: "Each row is a lift, each column a week. Height = best estimated 1-rep max that week" },
  { id: "muscles", label: "Muscles", help: "Each row is a muscle group, each column a week. Height = sets done" },
];
export const PRESETS: { id: Preset; label: string }[] = [{ id: "top", label: "Top" }, { id: "iso", label: "3D" }, { id: "skyline", label: "Skyline" }];
export const PART_LABEL: Record<Part, string> = { training: "Training", nutrition: "Nutrition", movement: "Movement", body: "Body" };
export const MARKER_LABEL: Record<MarkerKind, string> = {
  PR: "Personal record", PHOTO: "Progress photo", WEIGH_IN: "Weigh-in", CYCLE_START: "Cycle start", CYCLE_END: "Cycle end", RESUMED: "Resumed after a break",
};

// ── Colour (colour-blind safe; reads on light and dark) ────────────────

/** Okabe-Ito hues for the four parts of a day. */
export const PART_COLOR: Record<Part, string> = { training: "#0072B2", nutrition: "#E69F00", movement: "#009E73", body: "#CC79A7" };
export const MARKER_COLOR: Record<MarkerKind, string> = {
  PR: "#F0E442", PHOTO: "#FFFFFF", WEIGH_IN: "#56B4E9", CYCLE_START: "#9AA59F", CYCLE_END: "#9AA59F", RESUMED: "#009E73",
};
export const MEAL_COLOR = { EATEN: "#009E73", SWAPPED: "#56B4E9", MISSED: "#D55E00", OPEN: "#9AA59F" } as const;
export const GHOST_COLOR = { planned: "#9AA59F", paused: "#8A7FB0", compare: "#56B4E9" } as const;

/** Viridis-like ramp, low → high. */
const RAMP = ["#46327E", "#365C8D", "#277F8E", "#1FA187", "#4AC16D", "#A0DA39", "#FDE725"];
/** Behind → on pace → ahead (vermillion → grey → bluish green). */
const DIVERGE = ["#D55E00", "#E8A17A", "#B9C2BC", "#7CC4A8", "#009E73"];

function mix(a: string, b: string, t: number): string {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, "0")).join("")}`;
}
function sample(stops: string[], t: number): string {
  const c = Math.max(0, Math.min(1, t)) * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(c));
  return mix(stops[i], stops[i + 1], c - i);
}
export const rampColor = (t: number) => sample(RAMP, t);
export const divergeColor = (t: number) => sample(DIVERGE, t);
export const RAMP_CSS = `linear-gradient(90deg,${RAMP.join(",")})`;
export const DIVERGE_CSS = `linear-gradient(90deg,${DIVERGE.join(",")})`;

// ── Metrics: a number per day, how to scale it, how to say it ─────────

export interface MetricCtx { cycles: BoardCycle[]; hidden: ReadonlySet<Part>; goal: ProgressBoardData["goal"] }

interface Metric {
  label: string;
  /** null = nothing to show for the day. */
  value: (d: BoardDay, c: MetricCtx) => number | null;
  /** Fixed scale, or "auto" (the largest visible value). */
  max: number | "auto";
  /** Diverging metrics run from -max to +max. */
  diverging?: boolean;
  fmt: (v: number) => string;
}

const cycleOf = (c: MetricCtx, d: BoardDay) => c.cycles.find((x) => x.cycleNumber === d.cycleNumber) ?? null;

/** Kilograms ahead of (+) or behind (-) where the goal says the user should be. */
export function weightOnPace(d: BoardDay, c: MetricCtx): number | null {
  const avg = d.body.avg7Kg;
  if (avg == null) return null;
  const cy = cycleOf(c, d);
  const ref = d.body.expectedKg ?? cy?.startKg ?? null;
  if (ref == null) return null;
  const t = c.goal.targetKg;
  const start = cy?.startKg ?? ref;
  if (t == null || Math.abs(t - start) < 0.1) return Math.round(-Math.abs(avg - start) * 10) / 10; // holding: any drift is "behind"
  return Math.round((t < start ? ref - avg : avg - ref) * 10) / 10;
}

export const METRICS: Record<MetricId, Metric> = {
  score: {
    label: "Day score", max: 100, fmt: (v) => `${Math.round(v)} / 100`,
    value: (d, c) => (d.score ? PARTS.filter((p) => !c.hidden.has(p)).reduce((a, p) => a + d.score![p], 0) : null),
  },
  volume: { label: "Training volume", max: "auto", fmt: (v) => `${Math.round(v).toLocaleString("en-GB")} kg`, value: (d) => (d.training.sessions ? d.training.volumeKg : 0) },
  sets: { label: "Sets", max: "auto", fmt: (v) => `${v} sets`, value: (d) => d.training.sets },
  cardio: { label: "Activity minutes", max: "auto", fmt: (v) => `${v} min`, value: (d) => d.movement.minutes },
  kcal: {
    label: "Calories from plan", max: 120, fmt: (v) => `${Math.round(v)}% of target`,
    value: (d) => (d.nutrition ? (d.nutrition.kcalEaten / d.nutrition.kcalTarget) * 100 : null),
  },
  protein: {
    label: "Protein from plan", max: 120, fmt: (v) => `${Math.round(v)}% of target`,
    value: (d) => (d.nutrition ? (d.nutrition.proteinEaten / d.nutrition.proteinTarget) * 100 : null),
  },
  weight: {
    label: "Weight vs pace", max: 2, diverging: true,
    fmt: (v) => (v === 0 ? "On pace" : `${Math.abs(v)} kg ${v > 0 ? "ahead of" : "behind"} pace`),
    value: weightOnPace,
  },
};
export const METRIC_IDS = Object.keys(METRICS) as MetricId[];

// ── The board: bars on a grid ──────────────────────────────────────────

export const MAX_H = 3;
const FLOOR_H = 0.05;

export interface Seg { h: number; color: string }
export interface Bar {
  key: string;
  x: number;
  z: number;
  segs: Seg[];
  /** A see-through block: a planned future day, a break day, or a compared cycle's day. */
  ghost?: { kind: keyof typeof GHOST_COLOR; h: number } | null;
  markers: MarkerKind[];
  /** Archived cycle in the all-time view. */
  dim?: boolean;
  date?: string;
  title: string;
  lines: string[];
}
export interface Plate { z0: number; z1: number; label: string; dim: boolean; cycle: number }
export interface RowLabel { z: number; text: string; monday?: string }
export interface Board {
  bars: Bar[];
  cols: number;
  rows: number;
  colLabels: string[];
  rowLabels: RowLabel[];
  plates: Plate[];
  /** Goal ribbon beside a cycle: share of the way to the target per week row, expected vs actual. */
  ribbon: { expected: [number, number][]; actual: [number, number][] } | null;
  /** Bars are split into the four parts (or meal slots), not one colour. */
  split: boolean;
  colour: { kind: "ramp" | "diverge" | "parts" | "meals"; min: string; max: string } | null;
  empty: string | null;
}

export interface BoardState {
  view: ViewKind;
  map: MapKind;
  height: MetricId;
  colour: MetricId;
  hidden: Set<Part>;
  markers: Set<MarkerKind>;
  week: string;
  month: string;
  cycle: number;
  compare: number | null;
  selected: string | null;
  /** Replay: show days up to and including this date. */
  until: string | null;
}

const DAY_LETTERS = ["M", "T", "W", "T", "F", "S", "S"];
const PHASES = ["Find your weights", "Add reps", "Add load", "Extra set", "Hardest week", "Lighter week"];
const fmtDay = (iso: string) => new Date(iso + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

/** The calendar layout a day view uses. */
export function layoutFor(s: BoardState, data: ProgressBoardData): BoardView | null {
  const cyc = data.cycles.find((c) => c.cycleNumber === s.cycle) ?? data.cycles.at(-1);
  switch (s.view) {
    case "week": return { kind: "week", monday: s.week };
    case "month": return { kind: "month", month: s.month };
    case "cycle": return cyc ? { kind: "cycle", startDate: cyc.startDate, endDate: cyc.endDate } : null;
    case "all": return { kind: "all", cycles: data.cycles.map((c) => ({ startDate: c.startDate, endDate: c.endDate })) };
  }
}

function dayLines(d: BoardDay, c: MetricCtx): string[] {
  const out: string[] = [];
  if (d.paused) return ["On a break"];
  if (d.score) out.push(`Score ${PARTS.filter((p) => !c.hidden.has(p)).reduce((a, p) => a + d.score![p], 0)} / 100`);
  if (d.training.sessions) out.push(`${d.training.names.join(", ")}: ${d.training.sets} sets`);
  else if (d.planned && !d.future) out.push(`${d.plannedName ?? "Session"} missed`);
  else if (d.planned) out.push(`${d.plannedName ?? "Session"} planned`);
  if (d.movement.minutes) out.push(`${d.movement.minutes} min activity`);
  if (d.nutrition) out.push(`${d.nutrition.eaten} of ${d.nutrition.slots} meals eaten`);
  if (d.body.weightKg != null) out.push(`Weighed ${d.body.weightKg} kg`);
  return out;
}

/** Builds the bars for the current view or map. Pure: same input, same board. */
export function buildBoard(data: ProgressBoardData, s: BoardState, photos: ReadonlyMap<string, BoardPhoto>): Board {
  const ctx: MetricCtx = { cycles: data.cycles, hidden: s.hidden, goal: data.goal };
  switch (s.map) {
    case "hours": return hoursBoard(data, s, ctx);
    case "strength": return strengthBoard(data);
    case "muscles": return musclesBoard(data);
    default: return dayBoard(data, s, ctx, photos);
  }
}

function dayBoard(data: ProgressBoardData, s: BoardState, ctx: MetricCtx, photos: ReadonlyMap<string, BoardPhoto>): Board {
  const view = layoutFor(s, data);
  const base: Board = { bars: [], cols: 7, rows: 1, colLabels: DAY_LETTERS, rowLabels: [], plates: [], ribbon: null, split: false, colour: null, empty: null };
  if (!view) return { ...base, empty: "No cycle to show yet." };
  const rows = viewRows(view);
  const meals = s.map === "meals";
  const split = !meals && s.view === "week";
  const hm = METRICS[s.height];
  const cm = METRICS[s.colour];

  const shown = data.days.filter((d) => cellPosition(view, d.date) && !(s.until && d.date > s.until && !d.future));
  const scale = (m: Metric) => (m.max === "auto" ? Math.max(1, ...shown.map((d) => m.value(d, ctx) ?? 0)) : m.max);
  const hMax = scale(hm);
  const cMax = scale(cm);
  const cycleByNo = new Map(data.cycles.map((c) => [c.cycleNumber, c]));

  const bars: Bar[] = [];
  for (const d of data.days) {
    const pos = cellPosition(view, d.date);
    if (!pos) continue;
    const hiddenByReplay = !!s.until && d.date > s.until;
    const markers = ([...d.markers, ...(photos.has(d.date) ? ["PHOTO"] : [])] as MarkerKind[]).filter((m) => s.markers.has(m));
    const cyc = d.cycleNumber != null ? cycleByNo.get(d.cycleNumber) : undefined;
    const bar: Bar = {
      key: d.date, date: d.date, x: pos.x, z: pos.z, segs: [], markers: hiddenByReplay ? [] : markers,
      dim: s.view === "all" && cyc?.status !== "ACTIVE", title: fmtDay(d.date), lines: dayLines(d, ctx),
    };
    if (d.paused) bar.ghost = { kind: "paused", h: FLOOR_H * 2 };
    else if (d.future || hiddenByReplay) bar.ghost = d.planned ? { kind: "planned", h: 0.35 } : null;
    else if (meals) {
      bar.segs = (d.nutrition?.meals ?? []).map((m) => ({ h: 0.42, color: MEAL_COLOR[m.status] }));
    } else if (split) {
      bar.segs = d.score ? PARTS.filter((p) => !s.hidden.has(p)).map((p) => ({ h: (d.score![p] / 100) * MAX_H * 1.3, color: PART_COLOR[p] })) : [];
    } else {
      const hv = hm.value(d, ctx);
      const cv = cm.value(d, ctx);
      if (hv != null || d.cycleNumber != null) {
        const ht = hv == null ? 0 : hm.diverging ? (Math.max(-1, Math.min(1, hv / hMax)) + 1) / 2 : Math.max(0, Math.min(1, hv / hMax));
        const ct = cv == null ? null : cm.diverging ? (Math.max(-1, Math.min(1, cv / cMax)) + 1) / 2 : Math.max(0, Math.min(1, cv / cMax));
        bar.segs = [{ h: Math.max(FLOOR_H, ht * MAX_H), color: ct == null ? "#9AA59F" : cm.diverging ? divergeColor(ct) : rampColor(ct) }];
      }
    }
    if (!bar.segs.length && !bar.ghost && d.cycleNumber == null && !d.training.sessions) continue;
    if (!bar.segs.length && !bar.ghost) bar.segs = [{ h: FLOOR_H, color: "#9AA59F" }];
    bars.push(bar);
  }

  // A compared cycle's days sit as see-through blocks in the same week/weekday slots.
  if (s.view === "cycle" && s.compare != null && view.kind === "cycle") {
    const other = cycleByNo.get(s.compare);
    if (other) {
      const shift = daysBetween(mondayOf(other.startDate), mondayOf(view.startDate));
      for (const d of data.days) {
        if (d.cycleNumber !== other.cycleNumber || d.future) continue;
        const pos = cellPosition(view, addDaysIso(d.date, shift));
        const v = hm.value(d, ctx);
        if (!pos || v == null) continue;
        const t = hm.diverging ? (Math.max(-1, Math.min(1, v / hMax)) + 1) / 2 : Math.max(0, Math.min(1, v / hMax));
        bars.push({ key: `cmp:${d.date}`, x: pos.x, z: pos.z, segs: [], ghost: { kind: "compare", h: Math.max(FLOOR_H, t * MAX_H) }, markers: [], title: `Cycle ${other.cycleNumber}, ${fmtDay(d.date)}`, lines: dayLines(d, ctx) });
      }
    }
  }

  // Row labels, plates and the goal ribbon.
  const rowLabels: RowLabel[] = [];
  const plates: Plate[] = [];
  let ribbon: Board["ribbon"] = null;
  if (view.kind === "cycle") {
    const cyc = data.cycles.find((c) => c.startDate === view.startDate)!;
    const top = mondayOf(view.startDate);
    for (let z = 0; z < rows; z++) rowLabels.push({ z, text: `W${z + 1}${z < 6 ? ` · ${PHASES[z]}` : ""}`, monday: addDaysIso(top, z * 7) });
    plates.push({ z0: 0, z1: rows - 1, label: `Cycle ${cyc.cycleNumber}`, dim: false, cycle: cyc.cycleNumber });
    ribbon = goalRibbon(data, cyc, rows);
  } else if (view.kind === "all") {
    let offset = 0;
    for (const c of data.cycles) {
      const r = weekRows(c.startDate, c.endDate);
      plates.push({ z0: offset, z1: offset + r - 1, label: `Cycle ${c.cycleNumber}`, dim: c.status !== "ACTIVE", cycle: c.cycleNumber });
      rowLabels.push({ z: offset, text: `Cycle ${c.cycleNumber}`, monday: mondayOf(c.startDate) });
      offset += r + 2;
    }
  } else if (view.kind === "month") {
    const top = mondayOf(`${view.month}-01`);
    for (let z = 0; z < rows; z++) rowLabels.push({ z, text: fmtDay(addDaysIso(top, z * 7)).replace(/^\w+ /, ""), monday: addDaysIso(top, z * 7) });
  }

  const colour: Board["colour"] = meals ? { kind: "meals", min: "", max: "" }
    : split ? { kind: "parts", min: "", max: "" }
    : cm.diverging ? { kind: "diverge", min: "Behind pace", max: "Ahead" }
    : { kind: "ramp", min: cm.fmt(0), max: cm.fmt(cMax) };
  const hasData = bars.some((b) => b.segs.some((x) => x.h > FLOOR_H));
  return {
    bars, cols: 7, rows, colLabels: DAY_LETTERS, rowLabels, plates, ribbon, split: split || meals, colour,
    empty: hasData ? null : "Nothing logged here yet. Faint blocks are your planned days: this is where your blocks will grow.",
  };
}

/** Per week row: how far toward the target the user should be, and is (0 = start, 1 = target). */
function goalRibbon(data: ProgressBoardData, cyc: BoardCycle, rows: number): Board["ribbon"] {
  const t = data.goal.targetKg;
  if (t == null || cyc.startKg == null || Math.abs(t - cyc.startKg) < 0.1) return null;
  const share = (kg: number) => Math.max(0, Math.min(1.2, (kg - cyc.startKg!) / (t - cyc.startKg!)));
  const byDate = new Map(data.days.map((d) => [d.date, d]));
  const top = mondayOf(cyc.startDate);
  const expected: [number, number][] = [];
  const actual: [number, number][] = [];
  for (let z = 0; z < rows; z++) {
    let end = addDaysIso(top, z * 7 + 6);
    if (end > cyc.endDate) end = cyc.endDate;
    const day = byDate.get(end);
    if (day?.body.expectedKg != null) expected.push([z, share(day.body.expectedKg)]);
    const last = end > data.today ? data.today : end;
    const seen = byDate.get(last);
    if (last >= cyc.startDate && seen?.body.avg7Kg != null) actual.push([z, share(seen.body.avg7Kg)]);
  }
  return expected.length > 1 ? { expected, actual } : null;
}

function hoursBoard(data: ProgressBoardData, s: BoardState, ctx: MetricCtx): Board {
  const counts = new Map<string, number>();
  const days = s.view === "all" ? data.days : data.days.filter((d) => d.cycleNumber === (s.cycle ?? d.cycleNumber));
  void ctx;
  for (const d of days) for (const h of d.training.hours) {
    const k = `${(new Date(d.date + "T12:00:00").getDay() + 6) % 7}:${Math.floor(h / 2)}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const max = Math.max(1, ...counts.values());
  const bars: Bar[] = [];
  for (const [k, n] of counts) {
    const [x, band] = k.split(":").map(Number);
    bars.push({
      key: `h:${k}`, x, z: band, segs: [{ h: Math.max(FLOOR_H, (n / max) * MAX_H), color: rampColor(n / max) }], markers: [],
      title: `${["Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"][x]}, ${String(band * 2).padStart(2, "0")}:00 to ${String(band * 2 + 2).padStart(2, "0")}:00`,
      lines: [`${n} session${n === 1 ? "" : "s"} started`],
    });
  }
  return {
    bars, cols: 7, rows: 12, colLabels: DAY_LETTERS,
    rowLabels: Array.from({ length: 12 }, (_, z) => ({ z, text: `${String(z * 2).padStart(2, "0")}:00` })),
    plates: [], ribbon: null, split: false, colour: { kind: "ramp", min: "Fewer", max: `${max} sessions` },
    empty: bars.length ? null : "Log a few workouts and your usual training times show up here.",
  };
}

function weekColumns(weeks: string[]): Map<string, number> {
  return new Map([...new Set(weeks)].sort().map((w, i) => [w, i]));
}

function strengthBoard(data: ProgressBoardData): Board {
  const cols = weekColumns(data.lifts.flatMap((l) => l.weeks.map((w) => w.weekStart)));
  const bars: Bar[] = [];
  data.lifts.forEach((l, z) => {
    const max = Math.max(...l.weeks.map((w) => w.e1rmKg));
    const first = l.weeks[0]?.e1rmKg ?? 0;
    for (const w of l.weeks) {
      const change = first ? (w.e1rmKg - first) / first : 0;
      bars.push({
        key: `s:${l.exerciseId}:${w.weekStart}`, x: cols.get(w.weekStart)!, z,
        segs: [{ h: Math.max(FLOOR_H, (w.e1rmKg / max) * MAX_H), color: divergeColor(0.5 + Math.max(-0.5, Math.min(0.5, change * 2.5))) }],
        markers: [], title: `${l.name}, week of ${fmtDay(w.weekStart)}`,
        lines: [`Best estimated 1-rep max ${w.e1rmKg} kg`, change ? `${change > 0 ? "+" : ""}${Math.round(change * 100)}% since your first week` : "Your first week"],
      });
    }
  });
  return {
    bars, cols: Math.max(1, cols.size), rows: Math.max(1, data.lifts.length),
    colLabels: [...cols.keys()].map((w) => fmtDay(w).replace(/^\w+ /, "")),
    rowLabels: data.lifts.map((l, z) => ({ z, text: l.name })), plates: [], ribbon: null, split: false,
    colour: { kind: "diverge", min: "Weaker than week 1", max: "Stronger" },
    empty: bars.length ? null : "Log weights on your main lifts and their strength trend appears here.",
  };
}

function musclesBoard(data: ProgressBoardData): Board {
  const cols = weekColumns(data.muscles.map((m) => m.weekStart));
  const names = [...new Set(data.muscles.map((m) => m.muscle))].sort();
  const max = Math.max(1, ...data.muscles.map((m) => m.sets));
  const nice = (m: string) => m.charAt(0) + m.slice(1).toLowerCase().replace("_", " ");
  const bars: Bar[] = data.muscles.map((m) => ({
    key: `m:${m.muscle}:${m.weekStart}`, x: cols.get(m.weekStart)!, z: names.indexOf(m.muscle),
    segs: [{ h: Math.max(FLOOR_H, (m.sets / max) * MAX_H), color: rampColor(m.sets / max) }], markers: [],
    title: `${nice(m.muscle)}, week of ${fmtDay(m.weekStart)}`, lines: [`${m.sets} sets`],
  }));
  return {
    bars, cols: Math.max(1, cols.size), rows: Math.max(1, names.length),
    colLabels: [...cols.keys()].map((w) => fmtDay(w).replace(/^\w+ /, "")),
    rowLabels: names.map((n, z) => ({ z, text: nice(n) })), plates: [], ribbon: null, split: false,
    colour: { kind: "ramp", min: "0 sets", max: `${max} sets` },
    empty: bars.length ? null : "Log a few workouts and you'll see which muscles get the most work.",
  };
}

/** One-line summary of a week of days, for the week view and screen readers. */
export function weekSummary(days: BoardDay[]): string {
  const planned = days.filter((d) => d.planned && !d.future).length;
  const done = days.filter((d) => d.planned && d.training.sessions > 0).length;
  const slots = days.reduce((a, d) => a + (d.nutrition?.slots ?? 0), 0);
  const eaten = days.reduce((a, d) => a + (d.nutrition?.eaten ?? 0), 0);
  const scored = days.filter((d) => d.score);
  const avg = scored.length ? Math.round(scored.reduce((a, d) => a + d.score!.total, 0) / scored.length) : null;
  const parts = [`${done} of ${planned} sessions`];
  if (slots) parts.push(`nutrition ${Math.round((eaten / slots) * 100)}%`);
  if (avg != null) parts.push(`average score ${avg}`);
  return parts.join(", ");
}
