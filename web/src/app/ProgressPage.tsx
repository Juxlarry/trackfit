import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useMutation, useQuery } from "@apollo/client/react";
import { Link, useSearchParams } from "react-router-dom";
import { Activity, ArrowRight, Box, Camera, CircleAlert, Columns2, HeartPulse, Lock, Plus, TrendingUp } from "lucide-react";
import { addDaysIso, bodyChange, daysBetween, mondayOf, isPaused, slotFor } from "@engine";
import { ACTIVITY_LOGS, BODY_CHECKS, LAST_SETS, MY_CYCLES, SESSIONS_BETWEEN, SYNC_PROGRESS_PHOTOS, WEIGHT_HISTORY } from "../graphql/operations";
import type { ActivePlanDto, ActivityDto, BodyCheckDto, CycleSpanDto, SessionSummaryDto } from "../graphql/types";
import { Sheet } from "../components/ui/Sheet";
import { useLength, usePlan, useUnits } from "../hooks/usePlan";
import { DAYS, dayShort, localToday } from "../lib/dates";
import { MEDIA_SLOTS, POSES, listCheckMedia, listMedia, mediaInCloud, releaseMedia, type CheckMedia, type MediaItem, type MediaLabel, type Pose } from "../lib/media";
import { BodyCheckSheet } from "./BodyCheck";
import { ViewHead } from "./AppLayout";
import { useSheets } from "./AppSheets";
import { ActivityRow } from "./TodayPage";
import { CYCLE_DAYS, checkinIsOpen, checkinText, localDateOf, sessionOn, sessionsByDate } from "./planUtil";

interface WeightRow { id: string; weightKg: number; recordedAt: string }
interface HistSet { setNumber: number; reps: number; weightKg: number; exercise: { id: string } }
interface Hist { id: string; startedAt: string; sets: HistSet[] }

function WeightChart({ plan, weights, toDisplay }: { plan: ActivePlanDto; weights: WeightRow[]; toDisplay: (kg: number) => number }) {
  const W = 600, H = 220, pl = 40, pr = 16, pt = 14, pb = 28;
  const start = plan.startDate;
  const startKg = plan.profile.startWeightKg;
  const target = plan.profile.targetWeightKg;
  const pts = weights.map((w) => ({ x: daysBetween(start, localDateOf(w.recordedAt)), y: w.weightKg })).filter((p) => p.x >= -3 && p.x <= CYCLE_DAYS).sort((a, b) => a.x - b.x);
  if (!pts.length) pts.push({ x: 0, y: startKg });
  const rate = plan.projection ? (target != null && target < startKg ? -1 : 1) * plan.projection.weeklyRateKg : 0;
  const endProj = startKg + rate * 6;
  const ys = [...pts.map((p) => p.y), startKg, endProj, ...(target != null ? [target] : [])];
  let lo = Math.min(...ys), hi = Math.max(...ys);
  const pad = Math.max(0.8, (hi - lo) * 0.15);
  lo -= pad; hi += pad;
  const X = (x: number) => pl + ((W - pl - pr) * Math.max(0, x)) / CYCLE_DAYS;
  const Y = (y: number) => pt + (H - pt - pb) * (1 - (y - lo) / (hi - lo));
  const avg = pts.map((p) => { const win = pts.filter((q) => q.x <= p.x && q.x > p.x - 7); return { x: p.x, y: win.reduce((a, q) => a + q.y, 0) / win.length }; });
  return (
    <>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Weight trend against your planned pace">
        {[hi - pad, (hi + lo) / 2, lo + pad].map((v) => (
          <g key={v}><line className="gl" x1={pl} x2={W - pr} y1={Y(v)} y2={Y(v)} /><text x={pl - 6} y={Y(v) + 4} textAnchor="end">{Math.round(toDisplay(v) * 10) / 10}</text></g>
        ))}
        {[0, 1, 2, 3, 4, 5, 6].map((w) => <text key={w} x={X(w * 7)} y={H - 8} textAnchor="middle">{w === 0 ? "Start" : `W${w}`}</text>)}
        {target != null && target > lo && target < hi && (
          <><line className="goal" x1={pl} x2={W - pr} y1={Y(target)} y2={Y(target)} /><text x={W - pr} y={Y(target) - 6} textAnchor="end">Goal</text></>
        )}
        <path className="proj" d={`M${X(0)} ${Y(startKg)} L${X(CYCLE_DAYS)} ${Y(endProj)}`} />
        {avg.length > 1 && <path className="avg draw" style={{ "--len": 900 } as CSSProperties} d={avg.map((p, k) => `${k ? "L" : "M"}${X(p.x).toFixed(1)} ${Y(p.y).toFixed(1)}`).join(" ")} />}
        {pts.map((p, k) => <circle key={k} className="pt" cx={X(p.x)} cy={Y(p.y)} r={3.5} />)}
      </svg>
      <div className="legend">
        <span><i style={{ background: "var(--ink)" }} />7-day average</span><span><i style={{ background: "var(--ink-3)" }} />Planned pace</span>
        {target != null && <span><i style={{ background: "var(--coral)" }} />Goal</span>}
      </div>
    </>
  );
}

/** Any progress photo: a slot's (in any pose) or an extra body check's. */
interface Photo { path: string; kind: "image" | "video"; src: string; date: string; pose: Pose; name: string; short: string }
const POSE_LABEL: Record<Pose, string> = { front: "Front", side: "Side", back: "Back" };
const fromSlot = (m: MediaItem): Photo => ({
  path: m.path, kind: m.kind, src: m.src, date: localDateOf(new Date(m.savedAt).toISOString()), pose: m.pose,
  name: `Cycle ${m.cycle} · ${m.label}${m.pose === "front" ? "" : ` · ${POSE_LABEL[m.pose]}`}`, short: `C${m.cycle} ${m.label.replace("Week ", "W")}`,
});
const fromCheck = (m: CheckMedia): Photo => ({
  path: m.path, kind: m.kind, src: m.src, date: m.date, pose: m.pose,
  name: `${dayShort(m.date)}${m.pose === "front" ? "" : ` · ${POSE_LABEL[m.pose]}`}`, short: dayShort(m.date),
});
const byDate = (a: Photo, b: Photo) => a.date.localeCompare(b.date) || a.path.localeCompare(b.path);

/** The weigh-in closest to a date, within 3 days either side. */
function weightNear(weights: WeightRow[], iso: string): number | null {
  let best: { gap: number; kg: number } | null = null;
  for (const w of weights) {
    const gap = Math.abs(daysBetween(localDateOf(w.recordedAt), iso));
    if (gap <= 3 && (!best || gap < best.gap)) best = { gap, kg: w.weightKg };
  }
  return best?.kg ?? null;
}

function MediaView({ m, controls }: { m: { kind: "image" | "video"; src: string; name?: string }; controls?: boolean }) {
  return m.kind === "video"
    ? <video src={m.src} muted={!controls} controls={controls} playsInline preload="metadata" />
    : <img src={m.src} alt={`${m.name ?? "Progress"} photo`} />;
}

/** Two photos side by side, each with its date and the weigh-in nearest to it. */
function PhotoPair({ a, b, weights }: { a: Photo; b: Photo; weights: WeightRow[] }) {
  const units = useUnits();
  const [ka, kb] = [weightNear(weights, a.date), weightNear(weights, b.date)];
  const days = daysBetween(a.date, b.date);
  return (
    <>
      <div className="ph-pair">
        {[a, b].map((m, k) => (
          <figure key={m.path}>
            <div className="ph filled"><MediaView m={m} controls /></div>
            <figcaption><b>{k ? "Latest" : "First"}</b>{m.name}<span>{dayShort(m.date)}{(k ? kb : ka) != null && ` · ${units.fmt((k ? kb : ka)!)}`}</span></figcaption>
          </figure>
        ))}
      </div>
      <p className="help ph-gap">
        {days > 0 ? `${days} day${days > 1 ? "s" : ""} apart` : "Taken the same day"}
        {ka != null && kb != null && `, ${kb - ka > 0 ? "+" : kb - ka < 0 ? "-" : ""}${units.fmt(Math.abs(kb - ka))}`}
      </p>
    </>
  );
}

/** Pick any two photos of one pose, from any cycle or body check, to compare. */
function CompareSheet({ all, start, weights, onClose }: { all: Photo[]; start: [Photo, Photo] | null; weights: WeightRow[]; onClose: () => void }) {
  // Keyed by `start` in the parent, so a new comparison starts fresh.
  const [pick, setPick] = useState<[Photo, Photo] | null>(start);
  const pose = pick?.[0].pose ?? "front";
  const poses = POSES.filter(({ pose: p }) => all.filter((m) => m.pose === p).length >= 2);
  const list = all.filter((m) => m.pose === pose);
  const toPose = (p: Pose) => { const xs = all.filter((m) => m.pose === p); if (xs.length >= 2) setPick([xs[0], xs[xs.length - 1]]); };
  return (
    <Sheet open={!!start} onClose={onClose} label="Compare progress photos" wide>
      {pick && (
        <>
          <h3>Compare photos</h3>
          {poses.length > 1 && (
            <div className="seg bc-seg" role="tablist" aria-label="Pose">
              {poses.map(({ pose: p, label }) => <button key={p} type="button" role="tab" aria-selected={p === pose} className={p === pose ? "on" : ""} onClick={() => toPose(p)}>{label}</button>)}
            </div>
          )}
          <PhotoPair a={pick[0]} b={pick[1]} weights={weights} />
          {([0, 1] as const).map((side) => (
            <div key={side} className="ph-pick" role="group" aria-label={side ? "Latest photo" : "First photo"}>
              <span>{side ? "Latest" : "First"}</span>
              <div>
                {list.map((m) => (
                  <button key={m.path} type="button" className={pick[side].path === m.path ? "on" : ""} aria-pressed={pick[side].path === m.path} aria-label={m.name}
                    onClick={() => setPick((p) => (p ? (side ? [p[0], m] : [m, p[1]]) : p))}>
                    <MediaView m={m} /><i>{m.short}</i>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </>
      )}
    </Sheet>
  );
}

/**
 * Body checks (README "Weekly check-ins, quick edits and body checks",
 * section 3): the latest waist and body fat, this cycle's Day 1, Week 3 and
 * Week 6 checks with their photos, extra checks, and compare.
 */
function BodyChecks({ plan, today, weights, openNow }: { plan: ActivePlanDto; today: string; weights: WeightRow[]; openNow: boolean }) {
  const len = useLength();
  const cQ = useQuery<{ myCycles: CycleSpanDto[] }>(MY_CYCLES, { fetchPolicy: "cache-and-network" });
  const bQ = useQuery<{ bodyChecks: BodyCheckDto[] }>(BODY_CHECKS, { fetchPolicy: "cache-and-network" });
  const cycles = useMemo(
    () => cQ.data?.myCycles ?? [{ cycleNumber: plan.cycleNumber, startDate: plan.startDate, endDate: plan.endDate, active: true }],
    [cQ.data, plan.cycleNumber, plan.startDate, plan.endDate],
  );
  const checks = useMemo(() => bQ.data?.bodyChecks ?? [], [bQ.data]);
  const ready = (!!cQ.data || !!cQ.error) && (!!bQ.data || !!bQ.error);
  const [media, setMedia] = useState<MediaItem[]>([]);
  const [extra, setExtra] = useState<CheckMedia[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<string | null>(null);
  const [comparing, setComparing] = useState<[Photo, Photo] | null>(null);
  useEffect(() => () => releaseMedia(media), [media]);
  useEffect(() => () => releaseMedia(extra), [extra]);
  const [sync] = useMutation(SYNC_PROGRESS_PHOTOS);
  const extraDates = checks.filter((c) => !c.slot).map((c) => c.checkedOn);
  // Loads can overlap (a save reloads, and so does the new list of checks): the latest dates are read
  // through a ref, and only the newest load's result is kept.
  const datesRef = useRef(extraDates);
  datesRef.current = extraDates;
  const loadId = useRef(0);
  // Each load also tells the API which of this cycle's slots have a Front photo, so photo reminders skip them.
  const load = async () => {
    const id = ++loadId.current;
    try {
      const [items, more] = await Promise.all([listMedia(cycles, ["front", "side", "back"]), listCheckMedia(datesRef.current)]);
      if (id !== loadId.current) { releaseMedia(items); releaseMedia(more); return; }
      setMedia(items);
      setExtra(more);
      const mine = items.filter((m) => m.cycle === plan.cycleNumber && m.pose === "front");
      sync({ variables: { photos: mine.map((m) => ({ slot: m.label, savedAt: new Date(m.savedAt).toISOString() })) } }).catch(() => {});
    } catch {
      setError("Couldn't load your photos. Check your connection and reopen Progress.");
    }
  };
  const key = cycles.map((c) => `${c.cycleNumber}:${c.startDate}`).join() + extraDates.join();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (ready) void load().finally(() => setLoading(false)); }, [ready, key]);
  // A photo-day push opens Progress with ?check=1: straight into today's body check.
  const opened = useRef(false);
  useEffect(() => { if (openNow && !opened.current) { opened.current = true; setSheet(today); } }, [openNow, today]);

  const front = (cycle: number, label: MediaLabel) => media.find((m) => m.cycle === cycle && m.label === label && m.pose === "front");
  const poseCount = (cycle: number, label: MediaLabel) => media.filter((m) => m.cycle === cycle && m.label === label).length;
  const photos = [...media.map(fromSlot), ...extra.map(fromCheck)].sort(byDate);
  const fronts = photos.filter((p) => p.pose === "front");
  const past = cycles.filter((c) => c.cycleNumber < plan.cycleNumber && media.some((m) => m.cycle === c.cycleNumber)).reverse();
  /** The date a slot's check opens on: today within its window, else its saved check, else its day. */
  const slotDate = (label: MediaLabel, dayOffset: number) =>
    slotFor(plan.startDate, today) === label ? today
      : checks.find((c) => c.cycleNumber === plan.cycleNumber && c.slot === label)?.checkedOn ?? addDaysIso(plan.startDate, dayOffset);

  const latest = (k: "waistCm" | "bodyFatPct") => checks.find((c) => c[k] != null);
  const inCycle = checks.filter((c) => c.cycleNumber === plan.cycleNumber);
  const waistNow = latest("waistCm"), fatNow = latest("bodyFatPct");
  const change = bodyChange(inCycle.map((c) => ({ date: c.checkedOn, waistCm: c.waistCm, bodyFatPct: c.bodyFatPct })));
  const signed = (n: number, text: string) => `${n > 0 ? "+" : n < 0 ? "-" : ""}${text}`;

  return (
    <>
      {(waistNow || fatNow) && (
        <div className="statrow">
          <div><b>{waistNow ? len.fmt(waistNow.waistCm!) : "-"}</b>Waist</div>
          <div><b>{fatNow ? `${fatNow.bodyFatPct}%` : "-"}</b>Body fat{fatNow?.method === "VISUAL" ? " (est.)" : ""}</div>
          <div><b>{change.waistCm != null ? signed(change.waistCm, len.fmt(Math.abs(change.waistCm))) : change.bodyFatPct != null ? signed(change.bodyFatPct, `${Math.abs(change.bodyFatPct)} pts`) : "-"}</b>This cycle</div>
        </div>
      )}
      {plan.cycleNumber > 1 && <p className="ph-h">Cycle {plan.cycleNumber}</p>}
      <div className="photos">
        {MEDIA_SLOTS.map(({ label, dayOffset }) => {
          const m = front(plan.cycleNumber, label);
          const unlock = addDaysIso(plan.startDate, dayOffset - 3);
          const open = unlock <= today;
          const go = () => setSheet(slotDate(label, dayOffset));
          if (loading && open) return <div key={label} className="ph open" aria-busy="true"><span className="pulse-mark" aria-hidden="true"><Activity /></span><b>{label}</b><span className="sr-only">Loading</span></div>;
          if (m) {
            const n = poseCount(plan.cycleNumber, label);
            return (
              <div key={label} className="ph filled open">
                <MediaView m={{ ...m, name: label }} />
                <button type="button" className="ph-hit" aria-label={`Open your ${label} check`} onClick={go} />
                <span className="lbl">{label}{n > 1 ? ` · ${n} poses` : ""}</span>
              </div>
            );
          }
          return (
            <div key={label} className={`ph${open ? " open" : ""}`} {...(open ? { role: "button", tabIndex: 0, onClick: go, onKeyDown: (e: React.KeyboardEvent) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } } } : {})}>
              {open ? <Camera /> : <Lock />}<b>{label}</b>{open ? "Add your check" : `Opens ${dayShort(unlock)}`}
            </div>
          );
        })}
      </div>
      {error && <div className="err" role="alert"><CircleAlert /><span>{error}</span></div>}
      <div className="btnrow" style={{ marginTop: 12 }}>
        <button type="button" className="ghost" onClick={() => setSheet(today)}><Plus />Add body check</button>
        {!loading && fronts.length >= 2 && <button type="button" className="ghost" onClick={() => setComparing([fronts[0], fronts[fronts.length - 1]])}><Columns2 />Compare photos</button>}
      </div>

      {checks.length > 0 && (
        <div className="bc-list">
          <p className="ph-h">Your checks</p>
          {checks.slice(0, 8).map((c) => (
            <button key={c.id} type="button" className="bc-row" onClick={() => setSheet(c.checkedOn)}>
              <span className="d">{dayShort(c.checkedOn)}{c.slot && <span className="tag">{c.slot}</span>}</span>
              <span className="v">{[c.waistCm != null && `Waist ${len.fmt(c.waistCm)}`, c.bodyFatPct != null && `${c.bodyFatPct}% fat`].filter(Boolean).join(" · ") || "Photos only"}</span>
              <ArrowRight />
            </button>
          ))}
        </div>
      )}

      {!loading && fronts.length >= 2 && (
        <div className="ph-progress">
          <p className="ph-h">Your progress so far</p>
          <PhotoPair a={fronts[0]} b={fronts[fronts.length - 1]} weights={weights} />
        </div>
      )}

      {!loading && past.map((c) => (
        <div key={c.cycleNumber} className="ph-cycle">
          <p className="ph-h">Cycle {c.cycleNumber}<span>{dayShort(c.startDate)} – {dayShort(c.endDate)}</span></p>
          <div className="photos">
            {MEDIA_SLOTS.map(({ label }) => {
              const m = front(c.cycleNumber, label);
              const latestFront = fronts[fronts.length - 1];
              return m ? (
                <button key={label} type="button" className="ph filled open" aria-label={`Compare cycle ${c.cycleNumber} ${label}`}
                  onClick={() => { const a = fromSlot(m); setComparing([a, latestFront.path === a.path ? fronts[0] : latestFront]); }}>
                  <MediaView m={{ ...m, name: label }} /><span className="lbl">{label}</span>
                </button>
              ) : <div key={label} className="ph past"><b>{label}</b>No photo</div>;
            })}
          </div>
        </div>
      ))}

      <p className="help" style={{ marginTop: 10 }}>Front, side and back photos up to 10 MB, videos up to 30 seconds. Every cycle's photos are kept. {mediaInCloud() ? "Saved to your account, so they show on any device you sign in on." : "Kept on this device (dev mode)."}</p>
      <CompareSheet key={comparing?.map((m) => m.path).join() ?? ""} all={photos} start={comparing} weights={weights} onClose={() => setComparing(null)} />
      <Sheet open={sheet !== null} onClose={() => setSheet(null)} label="Body check">
        {sheet !== null && (
          <BodyCheckSheet key={sheet} plan={plan} today={today} initialDate={sheet} checks={checks}
            slotMedia={media.filter((m) => m.cycle === plan.cycleNumber || checks.some((c) => c.cycleNumber === m.cycle))} checkMedia={extra}
            onChanged={async () => { const r = await bQ.refetch(); datesRef.current = r.data?.bodyChecks.filter((c) => !c.slot).map((c) => c.checkedOn) ?? datesRef.current; await load(); }} onDone={() => setSheet(null)} />
        )}
      </Sheet>
    </>
  );
}

export function ProgressPage() {
  const plan = usePlan().plan!;
  const [params] = useSearchParams();
  const units = useUnits();
  const sheets = useSheets();
  const today = useMemo(() => localToday(), []);
  const heatStart = mondayOf(plan.startDate);
  // 6 rows normally; more when a break moved the cycle's end date out.
  const heatRows = Math.max(6, Math.ceil((daysBetween(heatStart, plan.endDate) + 1) / 7));
  const heatEnd = addDaysIso(heatStart, heatRows * 7 - 1);
  const wkMon = mondayOf(today);
  const wQ = useQuery<{ weightHistory: WeightRow[] }>(WEIGHT_HISTORY, { variables: { limit: 90 }, fetchPolicy: "cache-and-network" });
  const sQ = useQuery<{ workoutSessionsBetween: SessionSummaryDto[] }>(SESSIONS_BETWEEN, { variables: { from: heatStart, to: heatEnd }, fetchPolicy: "cache-and-network" });
  const aQ = useQuery<{ activityLogs: ActivityDto[] }>(ACTIVITY_LOGS, { variables: { from: heatStart, to: heatEnd }, fetchPolicy: "cache-and-network" });
  const hQ = useQuery<{ workoutHistory: Hist[] }>(LAST_SETS, { fetchPolicy: "cache-and-network" });

  const weights = wQ.data?.weightHistory ?? [];
  const sorted = [...weights].sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
  const startKg = plan.profile.startWeightKg;
  const cur = sorted.length ? sorted[sorted.length - 1].weightKg : startKg;
  const ch = cur - startKg;
  const target = plan.profile.targetWeightKg;
  const done = sessionsByDate(sQ.data?.workoutSessionsBetween);
  const acts = aQ.data?.activityLogs ?? [];
  const actDays = new Set(acts.map((a) => a.performedOn));
  let planned = 0;
  // Planned days from the start to today (or the cycle's end), leaving out breaks.
  for (let d = plan.startDate; d <= today && d <= plan.endDate; d = addDaysIso(d, 1)) if (sessionOn(plan, d) && !isPaused(d, plan.pauses)) planned++;
  const doneCount = [...done.keys()].filter((d) => d >= plan.startDate && d <= plan.endDate && d <= today).length;
  const wkCardio = acts.filter((a) => a.performedOn >= wkMon && (a.kind === "CARDIO" || a.kind === "SPORT"));
  const cMin = wkCardio.reduce((a, x) => a + x.durationMinutes, 0);
  const cKm = wkCardio.reduce((a, x) => a + (x.distanceKm ?? 0), 0);
  const cK = wkCardio.reduce((a, x) => a + (x.kcal ?? 0), 0);

  // Strength: estimated 1RM (Epley) of each session's opening lift across logged workouts.
  const lifts = useMemo(() => {
    const main = [...new Map(plan.sessions.map((s) => s.exercises[0]).filter((e) => e?.exerciseId && e.suggestedLoadKg != null).map((e) => [e.exerciseId!, e.name])).entries()].slice(0, 3);
    const hist = [...(hQ.data?.workoutHistory ?? [])].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
    return main.map(([id, name]) => {
      const pts = hist.map((h) => Math.max(0, ...h.sets.filter((s) => s.exercise.id === id && s.weightKg > 0).map((s) => s.weightKg * (1 + s.reps / 30)))).filter((v) => v > 0).slice(-6);
      return { name, pts };
    }).filter((l) => l.pts.length >= 2);
  }, [plan.sessions, hQ.data]);

  return (
    <div className="view-in">
      <ViewHead kicker={`Since ${dayShort(plan.startDate)}`} title="Progress" />
      <div className="agrid">
        <div className="acol">
          <section className="card fadein">
            <div className="card-h">
              <div><h3>Body weight</h3><p>{weights.length > 2 ? "Dots are weigh-ins, the line is your 7-day average" : "Every morning, before breakfast. The 7-day average smooths out the daily swings."}</p></div>
              <button type="button" className="cta small-cta" style={{ minWidth: 0 }} onClick={sheets.weighIn}>Log weigh-in<Plus /></button>
            </div>
            <div className="statrow">
              <div><b>{units.fmt(cur)}</b>Current</div>
              <div><b>{ch > 0 ? "+" : ch < 0 ? "-" : ""}{units.fmt(Math.abs(ch))}</b>Change</div>
              <div><b>{target != null ? units.fmt(Math.abs(cur - target)) : "-"}</b>To goal</div>
            </div>
            <div className="wchart"><WeightChart plan={plan} weights={weights} toDisplay={units.toDisplay} /></div>
          </section>
          <section className="card fadein" style={{ "--d": ".08s" } as CSSProperties}>
            <div className="card-h"><div><h3>Body checks</h3><p>Photos, waist and body fat. Same spot, same light. Private to you.</p></div></div>
            <BodyChecks plan={plan} today={today} weights={sorted} openNow={params.get("check") === "1"} />
          </section>
        </div>
        <div className="acol">
          <section className="card fadein" style={{ "--d": ".05s" } as CSSProperties}>
            <div className="card-h">
              <div><h3>Consistency</h3><p>{doneCount} of {planned} planned sessions done so far</p></div>
              <Link className="linkbtn" to="/progress/board"><Box />3D view</Link>
            </div>
            <div className="heat">
              <span />{DAYS.map((d) => <span key={d} style={{ textAlign: "center" }}>{d[0]}</span>)}
              {Array.from({ length: heatRows }, (_, w) => w).map((w) => (
                <Row key={w} w={w}>
                  {[0, 1, 2, 3, 4, 5, 6].map((k) => {
                    const d = addDaysIso(heatStart, w * 7 + k);
                    const c = done.has(d) ? "d" : actDays.has(d) ? "c" : isPaused(d, plan.pauses) ? "z" : d > today && d >= plan.startDate && sessionOn(plan, d) ? "p" : d > today ? "f" : "";
                    return <i key={d} className={c} title={dayShort(d)} />;
                  })}
                </Row>
              ))}
            </div>
            <div className="legend">
              <span><i style={{ background: "var(--lime)" }} />Workout</span><span><i style={{ background: "var(--coral)" }} />Other activity</span>
              <span><i style={{ background: "color-mix(in srgb,var(--ink) 18%,var(--sunk))" }} />Planned</span>
              {plan.pauses.length > 0 && <span><i className="z" />Break</span>}
            </div>
          </section>
          <section className="card fadein" style={{ "--d": ".1s" } as CSSProperties}>
            <div className="card-h"><div><h3>Cardio this week</h3><p>From activities you log</p></div><button type="button" className="linkbtn" onClick={() => sheets.activity("CARDIO")}><Plus />Log</button></div>
            <div className="statrow"><div><b>{cMin}</b>Minutes</div><div><b>{Math.round(cKm * 10) / 10}</b>km</div><div><b>{cK.toLocaleString("en-GB")}</b>kcal</div></div>
            {wkCardio.length ? (
              <>
                <div className="list" style={{ marginTop: 8 }}>{wkCardio.slice(-3).reverse().map((a) => <ActivityRow key={a.id} a={a} />)}</div>
                <p className="fine" style={{ marginTop: 8 }}>* Estimated from your weight, time and effort when no calories were entered.</p>
              </>
            ) : <div className="empty" style={{ marginTop: 8 }}><HeartPulse /><span>No cardio logged this week yet.</span></div>}
          </section>
          <section className="card fadein" style={{ "--d": ".15s" } as CSSProperties}>
            <div className="card-h"><div><h3>Strength</h3><p>Estimated one-rep max on your main lifts</p></div></div>
            {lifts.length ? (
              <div className="lifts">
                {lifts.map((l) => {
                  const lo = Math.min(...l.pts), hi = Math.max(...l.pts), span = Math.max(hi - lo, 1);
                  const up = l.pts[l.pts.length - 1] - l.pts[0];
                  return (
                    <div className="lift" key={l.name}>
                      <span>{l.name}</span>
                      <svg className="spark" viewBox="0 0 110 36" preserveAspectRatio="none" aria-hidden="true">
                        <path d={l.pts.map((p, j) => `${j ? "L" : "M"}${(j * 106) / (l.pts.length - 1) + 2} ${(32 - ((p - lo) / span) * 28).toFixed(1)}`).join(" ")} />
                      </svg>
                      <b>{Math.round(units.toDisplay(l.pts[l.pts.length - 1]))} {up >= 0 && <span className="up">+{Math.round(units.toDisplay(up) * 10) / 10}</span>}</b>
                    </div>
                  );
                })}
              </div>
            ) : <div className="empty"><TrendingUp /><span>Log your main lift in 2 workouts and your strength trend appears here.</span></div>}
          </section>
          <section className="card fadein" style={{ "--d": ".2s" } as CSSProperties}>
            <div className="card-h"><div><h3>Cycle check-in</h3><p>{checkinText(plan, today)}</p></div></div>
            {checkinIsOpen(plan, today) && <Link className="cta" style={{ minWidth: 0 }} to="/checkin">Start my check-in<ArrowRight /></Link>}
          </section>
        </div>
      </div>
    </div>
  );
}

const Row = ({ w, children }: { w: number; children: React.ReactNode }) => <><span>W{w + 1}</span>{children}</>;
