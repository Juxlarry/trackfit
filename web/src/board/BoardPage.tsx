import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@apollo/client/react";
import { ArrowLeft, ChevronLeft, ChevronRight, ClipboardCheck, Layers, Pause, Play, X } from "lucide-react";
import { addDaysIso, cellPosition, mondayOf } from "@engine";
import { useUnits } from "../hooks/usePlan";
import { useSheets } from "../app/AppSheets";
import { localToday } from "../lib/dates";
import { PARTS, PROGRESS_BOARD, useBoardPhotos, type BoardDay, type Part, type ProgressBoardData } from "./data";
import {
  DIVERGE_CSS, MAPS, MARKER_COLOR, MARKER_LABEL, MEAL_COLOR, METRICS, METRIC_IDS, PART_COLOR, PART_LABEL, PRESETS, RAMP_CSS, VIEWS,
  buildBoard, layoutFor, weekSummary, weightOnPace, type Bar, type BoardState, type MapKind, type MarkerKind, type MetricId, type Preset, type ViewKind,
} from "./model";
import { Board2D } from "./Board2D";
import { hasWebGL } from "./webgl";

const BoardScene = lazy(() => import("./BoardScene"));
const ALL_MARKERS: MarkerKind[] = ["PR", "PHOTO", "WEIGH_IN", "CYCLE_START", "CYCLE_END", "RESUMED"];
const fmtDay = (iso: string) => new Date(iso + "T12:00:00").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long" });
const shortDay = (iso: string) => new Date(iso + "T12:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const monthName = (m: string) => new Date(`${m}-15T12:00:00`).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
const shiftMonth = (m: string, n: number) => {
  const [y, mo] = m.split("-").map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};

/** View, map, metrics, layers and selection live in the URL so back/forward and shared links work. */
function useBoardParams(data: ProgressBoardData | undefined) {
  const [sp, setSp] = useSearchParams();
  const today = data?.today ?? localToday();
  const active = data?.cycles.find((c) => c.status === "ACTIVE") ?? data?.cycles.at(-1);
  const list = (k: string) => (sp.get(k) ? sp.get(k)!.split(",").filter(Boolean) : null);
  // Unknown values (an old or hand-edited link) fall back to the defaults.
  const pick = <T extends string>(k: string, ok: readonly T[], dflt: T): T => (ok.includes(sp.get(k) as T) ? (sp.get(k) as T) : dflt);
  const state: BoardState = {
    view: pick<ViewKind>("v", VIEWS.map((v) => v.id), "cycle"),
    map: pick<MapKind>("m", MAPS.map((m) => m.id), "days"),
    height: pick<MetricId>("h", METRIC_IDS, "score"),
    colour: pick<MetricId>("c", METRIC_IDS, "score"),
    hidden: new Set((list("hide") ?? []) as Part[]),
    markers: new Set((list("mk") ?? ALL_MARKERS) as MarkerKind[]),
    week: sp.get("wk") || mondayOf(today),
    month: sp.get("mo") || today.slice(0, 7),
    cycle: Number(sp.get("cy")) || active?.cycleNumber || 1,
    compare: sp.get("cmp") ? Number(sp.get("cmp")) : null,
    selected: sp.get("d"),
    until: null,
  };
  const set = useCallback((patch: Record<string, string | null>, replace = false) => {
    setSp((prev) => {
      const n = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) { if (v == null || v === "") n.delete(k); else n.set(k, v); }
      return n;
    }, { replace });
  }, [setSp]);
  return { state, set, sp, today };
}

export function BoardPage() {
  const q = useQuery<{ progressBoard: ProgressBoardData }>(PROGRESS_BOARD, { fetchPolicy: "cache-and-network" });
  const data = q.data?.progressBoard;
  const { state, set, sp } = useBoardParams(data);
  const photos = useBoardPhotos();
  const units = useUnits();
  const sheets = useSheets();
  const navigate = useNavigate();

  // 3D unless WebGL is missing; "reduce motion" starts flat but can opt in.
  const webgl = useMemo(() => hasWebGL(), []);
  const reduced = useMemo(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches, []);
  const flat = !webgl || sp.get("flat") === "1" || (reduced && sp.get("flat") !== "0");
  const preset = (sp.get("p") as Preset) || "iso";

  // Replay grows the board day by day up to today.
  const [until, setUntil] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const fromCheckin = sp.get("from") === "checkin";
  const viewSpan = useMemo(() => {
    if (!data) return null;
    const lay = layoutFor(state, data);
    if (!lay) return null;
    const days = data.days.filter((d) => !d.future && cellPosition(lay, d.date)).map((d) => d.date);
    return days.length ? { start: days[0], end: days.at(-1)!, count: days.length } : null;
  }, [data, state.view, state.week, state.month, state.cycle]); // eslint-disable-line react-hooks/exhaustive-deps
  const startedReplay = useRef(false);
  useEffect(() => {
    if (sp.get("replay") === "1" && viewSpan && !startedReplay.current) {
      startedReplay.current = true;
      setUntil(addDaysIso(viewSpan.start, -1));
      setPlaying(true);
    }
  }, [sp, viewSpan]);
  useEffect(() => {
    if (!playing || !viewSpan) return;
    const step = Math.max(1, Math.ceil(viewSpan.count / 90));
    const id = window.setInterval(() => {
      setUntil((u) => {
        const next = addDaysIso(u ?? viewSpan.start, step);
        if (next >= viewSpan.end) { setPlaying(false); return null; }
        return next;
      });
    }, reduced ? 120 : 70);
    return () => window.clearInterval(id);
  }, [playing, viewSpan, reduced]);

  const hideKey = sp.get("hide");
  const markerKey = sp.get("mk");
  const board = useMemo(() => (data ? buildBoard(data, { ...state, until }, photos) : null),
    [data, state.view, state.map, state.height, state.colour, hideKey, markerKey, state.week, state.month, state.cycle, state.compare, until, photos]); // eslint-disable-line react-hooks/exhaustive-deps

  const [hover, setHover] = useState<string | null>(null);
  const [announce, setAnnounce] = useState("");
  const select = useCallback((key: string | null) => set({ d: key }, true), [set]);
  const bars = board?.bars.filter((b) => !b.key.startsWith("cmp:")) ?? [];
  const selBar = bars.find((b) => b.key === state.selected) ?? null;
  const hovBar = board?.bars.find((b) => b.key === hover) ?? null;
  const dayOf = (key: string | null) => (key ? data?.days.find((d) => d.date === key) ?? null : null);

  const goView = (v: ViewKind, extra: Record<string, string | null> = {}) => { setUntil(null); setPlaying(false); set({ v, d: null, ...extra }); };
  const onRow = (monday: string) => goView("week", { wk: monday, m: state.map === "meals" ? "meals" : "days" });
  const onPlate = (cycle: number) => goView("cycle", { cy: String(cycle) });

  // Keyboard: arrows move between blocks, Enter opens, Esc closes, 1–4 switch views.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("select,input,button")) return;
    const v = VIEWS.find((x) => x.key === e.key);
    if (v) { e.preventDefault(); goView(v.id); return; }
    if (e.key === "Escape") { select(null); return; }
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!dir || !bars.length) return;
    e.preventDefault();
    const from = selBar ?? bars[0];
    const ahead = bars.filter((b) => (dir[0] ? Math.sign(b.x - from.x) === dir[0] && b.z === from.z : Math.sign(b.z - from.z) === dir[1] && b.x === from.x));
    const next = selBar ? ahead.sort((a, b) => Math.abs(a.x - from.x) + Math.abs(a.z - from.z) - (Math.abs(b.x - from.x) + Math.abs(b.z - from.z)))[0] : from;
    if (next) { select(next.key); setAnnounce(`${next.title}. ${next.lines.join(". ")}`); }
  };

  if (q.error && !data) return <div className="view-in"><p className="boot">Couldn't load your progress board. {q.error.message}</p></div>;
  if (!data || !board) return <div className="view-in"><p className="boot">Building your board…</p></div>;

  const cycle = data.cycles.find((c) => c.cycleNumber === state.cycle) ?? data.cycles.at(-1)!;
  const isDays = state.map === "days" || state.map === "meals";
  const goal = data.goal;
  const nav = (dir: -1 | 1) => {
    if (state.view === "week") set({ wk: addDaysIso(state.week, dir * 7), d: null });
    else if (state.view === "month") set({ mo: shiftMonth(state.month, dir), d: null });
    else if (state.view === "cycle") {
      const i = data.cycles.findIndex((c) => c.cycleNumber === cycle.cycleNumber);
      const n = data.cycles[i + dir];
      if (n) set({ cy: String(n.cycleNumber), d: null, cmp: null });
    }
  };
  const where = state.view === "week" ? `Week of ${shortDay(state.week)}` : state.view === "month" ? monthName(state.month)
    : state.view === "cycle" ? `Cycle ${cycle.cycleNumber} · ${shortDay(cycle.startDate)} to ${shortDay(cycle.endDate)}` : `All ${data.cycles.length} cycle${data.cycles.length === 1 ? "" : "s"}`;
  const toggle = (k: "hide" | "mk", v: string, current: Set<string>) => {
    const n = new Set(current);
    if (n.has(v)) n.delete(v); else n.add(v);
    set({ [k]: [...n].join(",") || (k === "mk" ? "none" : null) });
  };
  const weekDays = state.view === "week" ? data.days.filter((d) => d.date >= state.week && d.date <= addDaysIso(state.week, 6)) : [];

  return (
    <div className="b3-page">
      <header className="b3-head">
        <div>
          <Link className="back-link" to="/progress"><ArrowLeft />Progress</Link>
          <h1>Your progress in 3D</h1>
          <p className="b3-where">{where}</p>
        </div>
        {goal.attainment != null && goal.targetKg != null && goal.journeyStartKg != null && (
          <div className="b3-goal-card" aria-label="Goal attainment">
            <div className="b3-goal-top"><b>{Math.round(goal.attainment * 100)}%</b> of the way to {units.fmt(goal.targetKg)}</div>
            <div className="ess-bar" style={{ margin: "6px 0 4px" }}><i style={{ width: `${Math.max(3, goal.attainment * 100)}%` }} /></div>
            <small>From {units.fmt(goal.journeyStartKg)}{goal.currentKg != null ? `, now ${units.fmt(goal.currentKg)} (7-day average)` : ""}</small>
          </div>
        )}
      </header>

      <div className="b3-controls" role="toolbar" aria-label="Board controls">
        <div className="seg" role="group" aria-label="View">
          {VIEWS.map((v) => (
            <button key={v.id} type="button" className={state.view === v.id ? "on" : ""} aria-pressed={state.view === v.id} onClick={() => goView(v.id)} title={`Shortcut: ${v.key}`}>{v.label}</button>
          ))}
        </div>
        {state.view !== "all" && (
          <span className="b3-nav">
            <button type="button" className="stepbtn" aria-label="Previous" onClick={() => nav(-1)}><ChevronLeft /></button>
            <button type="button" className="stepbtn" aria-label="Next" onClick={() => nav(1)}><ChevronRight /></button>
          </span>
        )}
        <label className="b3-field">Map
          <select value={state.map} onChange={(e) => set({ m: e.target.value, d: null })}>
            {MAPS.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        </label>
        {state.map === "days" && (
          <>
            <label className="b3-field">Height
              <select value={state.height} onChange={(e) => set({ h: e.target.value })}>{METRIC_IDS.map((m) => <option key={m} value={m}>{METRICS[m].label}</option>)}</select>
            </label>
            <label className="b3-field">Colour
              <select value={state.colour} onChange={(e) => set({ c: e.target.value })}>{METRIC_IDS.map((m) => <option key={m} value={m}>{METRICS[m].label}</option>)}</select>
            </label>
          </>
        )}
        {state.view === "cycle" && isDays && data.cycles.length > 1 && (
          <label className="b3-field">Compare
            <select value={state.compare ?? ""} onChange={(e) => set({ cmp: e.target.value || null })}>
              <option value="">None</option>
              {data.cycles.filter((c) => c.cycleNumber !== cycle.cycleNumber).map((c) => <option key={c.cycleNumber} value={c.cycleNumber}>Cycle {c.cycleNumber}</option>)}
            </select>
          </label>
        )}
        {!flat && (
          <div className="seg" role="group" aria-label="Camera">
            {PRESETS.map((p) => <button key={p.id} type="button" className={preset === p.id ? "on" : ""} aria-pressed={preset === p.id} onClick={() => set({ p: p.id, d: null }, true)}>{p.label}</button>)}
          </div>
        )}
        {webgl && <button type="button" className="ghost b3-small" onClick={() => set({ flat: flat ? "0" : "1" }, true)}><Layers />{flat ? "Show in 3D" : "Flat view"}</button>}
      </div>

      {isDays && (
        <div className="b3-layers" role="group" aria-label="Layers">
          {state.map === "days" && PARTS.map((p) => (
            <button key={p} type="button" className={`b3-chip${state.hidden.has(p) ? "" : " on"}`} aria-pressed={!state.hidden.has(p)} onClick={() => toggle("hide", p, state.hidden)}>
              <i style={{ background: PART_COLOR[p] }} />{PART_LABEL[p]}
            </button>
          ))}
          {ALL_MARKERS.map((m) => (
            <button key={m} type="button" className={`b3-chip${state.markers.has(m) ? " on" : ""}`} aria-pressed={state.markers.has(m)} onClick={() => toggle("mk", m, state.markers)}>
              <i className="gem" style={{ background: MARKER_COLOR[m] }} />{MARKER_LABEL[m]}
            </button>
          ))}
        </div>
      )}

      <div className="b3-main">
        <div className="b3-stage" tabIndex={0} onKeyDown={onKey} aria-label="Progress board. Arrow keys move between days, Escape closes the detail, 1 to 4 switch views." aria-describedby="b3-help">
          {flat
            ? <Board2D board={board} selected={state.selected} onSelect={select} onRow={onRow} />
            : (
              <Suspense fallback={<p className="boot">Loading 3D…</p>}>
                <BoardScene board={board} preset={preset} selected={state.selected} instant={reduced} onHover={setHover} onSelect={select} onRow={onRow} onPlate={onPlate} />
              </Suspense>
            )}
          {hovBar && !flat && (
            <div className="b3-tip" role="status"><b>{hovBar.title}</b>{hovBar.lines.slice(0, 3).map((l) => <span key={l}>{l}</span>)}</div>
          )}
          {board.empty && <div className="b3-empty">{board.empty}</div>}
          {isDays && viewSpan && (
            <div className="b3-replay">
              <button type="button" className="stepbtn" aria-label={playing ? "Pause replay" : "Replay"} onClick={() => {
                if (playing) { setPlaying(false); return; }
                setUntil((u) => (u && u < viewSpan.end ? u : addDaysIso(viewSpan.start, -1)));
                setPlaying(true);
              }}>{playing ? <Pause /> : <Play />}</button>
              <input
                type="range" aria-label="Replay to date" min={0} max={viewSpan.count - 1}
                value={until ? Math.max(0, Math.min(viewSpan.count - 1, Math.round((new Date(until).getTime() - new Date(viewSpan.start).getTime()) / 86_400_000))) : viewSpan.count - 1}
                onChange={(e) => { setPlaying(false); const n = Number(e.target.value); setUntil(n >= viewSpan.count - 1 ? null : addDaysIso(viewSpan.start, n)); }}
              />
              <span className="b3-replay-d">{until ? shortDay(until < viewSpan.start ? viewSpan.start : until) : "Today"}</span>
            </div>
          )}
          {fromCheckin && !playing && (
            <div className="b3-checkin">
              <p>That's your cycle. Ready to plan the next one?</p>
              <button type="button" className="cta small-cta" onClick={() => { navigate("/today"); sheets.checkin(); }}>Continue to your check-in<ClipboardCheck /></button>
            </div>
          )}
        </div>

        <aside className="b3-side" aria-live="polite">
          {selBar ? <Detail bar={selBar} day={dayOf(selBar.date ?? null)} data={data} photos={photos} onClose={() => select(null)} onWeek={state.view !== "week" && selBar.date ? () => onRow(mondayOf(selBar.date!)) : undefined} hidden={state.hidden} />
            : (
              <div className="card b3-help">
                {state.view === "week" && isDays && <p className="b3-sum"><b>This week:</b> {weekSummary(weekDays)}.</p>}
                <h3>{MAPS.find((m) => m.id === state.map)!.label}</h3>
                <p>{MAPS.find((m) => m.id === state.map)!.help}.{isDays && state.map === "days" ? ` Height shows ${METRICS[state.height].label.toLowerCase()}, colour shows ${METRICS[state.colour].label.toLowerCase()}.` : ""}</p>
                <Legend board={board} state={state} />
                <p className="fine" id="b3-help">Drag to turn the board, pinch or scroll to zoom. Click a day for its details, or a week label to open that week. Keys: arrows move, Esc closes, 1 to 4 switch views.</p>
                {isDays && state.map === "days" && <p className="fine">Day score weights for your goal: {PARTS.map((p) => `${PART_LABEL[p].toLowerCase()} ${goal.weights[p]}`).join(", ")}. Nutrition counts meals eaten from your plan, not everything you ate.</p>}
              </div>
            )}
        </aside>
      </div>

      <div className="sr-only" aria-live="polite">{announce}</div>
      <SrTable board={board} data={data} state={state} />
    </div>
  );
}

function Legend({ board, state }: { board: ReturnType<typeof buildBoard>; state: BoardState }) {
  const c = board.colour;
  return (
    <div className="b3-legend">
      {c?.kind === "ramp" && <div><span className="b3-grad" style={{ background: RAMP_CSS }} /><small>{c.min}</small><small>{c.max}</small></div>}
      {c?.kind === "diverge" && <div><span className="b3-grad" style={{ background: DIVERGE_CSS }} /><small>{c.min}</small><small>{c.max}</small></div>}
      {c?.kind === "parts" && <ul>{PARTS.filter((p) => !state.hidden.has(p)).map((p) => <li key={p}><i style={{ background: PART_COLOR[p] }} />{PART_LABEL[p]}</li>)}</ul>}
      {c?.kind === "meals" && <ul>{(Object.keys(MEAL_COLOR) as (keyof typeof MEAL_COLOR)[]).map((k) => <li key={k}><i style={{ background: MEAL_COLOR[k] }} />{k.charAt(0) + k.slice(1).toLowerCase()}</li>)}</ul>}
      {state.map !== "hours" && state.map !== "strength" && state.map !== "muscles" && (
        <ul><li><i className="ghost-i" />Planned</li><li><i className="ghost-i hatch" />Break</li>{state.compare != null && <li><i style={{ background: "#56B4E9", opacity: 0.4 }} />Cycle {state.compare}</li>}</ul>
      )}
    </div>
  );
}

function Detail({ bar, day, data, photos, onClose, onWeek, hidden }: {
  bar: Bar; day: BoardDay | null; data: ProgressBoardData; photos: ReturnType<typeof useBoardPhotos>; onClose: () => void; onWeek?: () => void; hidden: Set<Part>;
}) {
  const units = useUnits();
  const photo = day ? photos.get(day.date) : undefined;
  const pace = day ? weightOnPace(day, { cycles: data.cycles, hidden, goal: data.goal }) : null;
  return (
    <div className="card b3-detail fadein">
      <div className="card-h">
        <div><h3>{day ? fmtDay(day.date) : bar.title}</h3>{day?.cycleNumber != null && <p>Cycle {day.cycleNumber}{day.paused ? ", on a break" : ""}</p>}</div>
        <button type="button" className="linkbtn" onClick={onClose} aria-label="Close details"><X /></button>
      </div>
      {!day && <ul className="b3-lines">{bar.lines.map((l) => <li key={l}>{l}</li>)}</ul>}
      {day && (
        <>
          {day.score && (
            <section>
              <p className="b3-score"><b>{PARTS.filter((p) => !hidden.has(p)).reduce((a, p) => a + day.score![p], 0)}</b> / 100 day score</p>
              {PARTS.map((p) => (
                <div className="b3-part" key={p}>
                  <span>{PART_LABEL[p]}</span>
                  <span className="b3-pbar"><i style={{ width: `${(day.score![p] / Math.max(1, data.goal.weights[p])) * 100}%`, background: PART_COLOR[p] }} /></span>
                  <small>{day.score![p]} / {data.goal.weights[p]}</small>
                </div>
              ))}
            </section>
          )}
          <section>
            <h4>Training</h4>
            {day.training.sessions
              ? <p>{day.training.names.join(", ")}: {day.training.sets}{day.training.plannedSets ? ` of ${day.training.plannedSets}` : ""} sets, {units.fmt(day.training.volumeKg)} lifted{day.training.minutes ? `, ${day.training.minutes} min` : ""}{day.training.avgRpe != null ? `, average effort ${day.training.avgRpe}/10` : ""}.{day.training.prs ? ` ${day.training.prs} personal record${day.training.prs > 1 ? "s" : ""}.` : ""}</p>
              : <p>{day.paused ? "Break day." : day.planned ? (day.future ? `${day.plannedName} planned.` : `${day.plannedName} was planned, not logged.`) : "Rest day."}</p>}
          </section>
          {(day.movement.minutes > 0) && (
            <section>
              <h4>Movement</h4>
              <p>{day.movement.minutes} min ({day.movement.kinds.map((k) => k.toLowerCase()).join(", ")}){day.movement.distanceKm ? `, ${day.movement.distanceKm} km` : ""}{day.movement.kcal ? `, about ${day.movement.kcal} kcal` : ""}.</p>
            </section>
          )}
          {day.nutrition && (
            <section>
              <h4>Meals from your plan</h4>
              <p>{day.nutrition.eaten} of {day.nutrition.slots} eaten: {day.nutrition.kcalEaten.toLocaleString("en-GB")} of {day.nutrition.kcalTarget.toLocaleString("en-GB")} kcal, {day.nutrition.proteinEaten} of {day.nutrition.proteinTarget} g protein.</p>
              <ul className="b3-meals">
                {day.nutrition.meals.map((m, i) => <li key={i}><i style={{ background: MEAL_COLOR[m.status] }} /><span>{m.name}</span><small>{m.status.toLowerCase()}</small></li>)}
              </ul>
            </section>
          )}
          {(day.body.weightKg != null || day.body.avg7Kg != null) && (
            <section>
              <h4>Body</h4>
              <p>
                {day.body.weightKg != null ? `Weighed in at ${units.fmt(day.body.weightKg)}. ` : ""}
                {day.body.avg7Kg != null ? `7-day average ${units.fmt(day.body.avg7Kg)}` : ""}
                {day.body.expectedKg != null ? `, pace says ${units.fmt(day.body.expectedKg)}` : ""}
                {pace != null ? ` (${pace === 0 ? "on pace" : `${units.fmt(Math.abs(pace))} ${pace > 0 ? "ahead" : "behind"}`})` : ""}.
              </p>
            </section>
          )}
          {day.markers.length > 0 && <p className="b3-marks">{day.markers.map((m) => <span key={m}><i className="gem" style={{ background: MARKER_COLOR[m as MarkerKind] }} />{MARKER_LABEL[m as MarkerKind]}</span>)}</p>}
          {photo && (
            <section>
              <h4>{photo.label} photo</h4>
              {photo.kind === "video" ? <video className="b3-photo" src={photo.url} controls muted playsInline /> : <img className="b3-photo" src={photo.url} alt={`${photo.label} progress photo`} />}
              <p className="fine">Stored on this device only.</p>
            </section>
          )}
          {onWeek && <button type="button" className="ghost b3-small" onClick={onWeek}>Open this week</button>}
        </>
      )}
    </div>
  );
}

/** The same data as a table, for screen readers. */
function SrTable({ board, data, state }: { board: ReturnType<typeof buildBoard>; data: ProgressBoardData; state: BoardState }) {
  const isDays = state.map === "days" || state.map === "meals";
  const byDate = new Map(data.days.map((d) => [d.date, d]));
  const rows = board.bars.filter((b) => !b.key.startsWith("cmp:"));
  return (
    <table className="sr-only">
      <caption>Progress board, {MAPS.find((m) => m.id === state.map)!.label}</caption>
      <thead><tr><th>Item</th>{isDays ? <><th>Score</th><th>Training</th><th>Meals eaten</th><th>Weight</th></> : <th>Details</th>}</tr></thead>
      <tbody>
        {rows.map((b) => {
          const d = b.date ? byDate.get(b.date) : undefined;
          return (
            <tr key={b.key}>
              <th scope="row">{b.title}</th>
              {isDays && d ? (
                <>
                  <td>{d.paused ? "Break" : d.score ? `${d.score.total} of 100` : "Not scored"}</td>
                  <td>{d.training.sessions ? `${d.training.sets} sets` : d.planned ? (d.future ? "Planned" : "Missed") : "Rest"}</td>
                  <td>{d.nutrition ? `${d.nutrition.eaten} of ${d.nutrition.slots}` : "-"}</td>
                  <td>{d.body.avg7Kg != null ? `${d.body.avg7Kg} kg average` : "-"}</td>
                </>
              ) : <td>{b.lines.join(". ")}</td>}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export default BoardPage;
