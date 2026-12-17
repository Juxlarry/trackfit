import { useMemo, useState } from "react";
import { useLazyQuery, useQuery } from "@apollo/client/react";
import { ArrowRight, Check, Clock, Dumbbell, Link2, Link2Off, Search, Trash2, Undo2 } from "lucide-react";
import { estimateMinutes, saveTime, saveTimeChoices, sessionEquipment, type EquipmentTag } from "@engine";
import { ADDABLE_EXERCISES, EQUIPMENT_SWAPS } from "../graphql/operations";
import type { AddableExerciseDto, EquipmentSwapDto, PlannedExerciseDto, PlannedSessionDto } from "../graphql/types";
import type { ActiveWorkout, OneOffSwap } from "../lib/activeWorkout";
import {
  applySaveTime, canUndoSaveTime, fitRows, groupOf, lockedNames, pairByHand, quickSession, removeToday, undoSaveTime, unpair, viewOrder,
} from "./quickWorkout";

/**
 * Quick edits for today's workout (README "Weekly check-ins, quick edits and
 * body checks", section 2). Every change is for this workout only and leaves
 * exercises with a ticked set alone.
 */

interface Props {
  session: PlannedSessionDto;
  w: ActiveWorkout;
  exs: PlannedExerciseDto[];
  onApply: (next: ActiveWorkout, message: string) => void;
  onDone: () => void;
}

export function QuickEditsSheet({ session, w, exs, onApply, onDone }: Props) {
  const [tab, setTab] = useState<"time" | "kit">("time");
  return (
    <>
      <p className="sh-k">This workout only</p>
      <h3>Quick edits</h3>
      <div className="seg qe-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "time"} className={tab === "time" ? "on" : ""} onClick={() => setTab("time")}><Clock />Save time</button>
        <button type="button" role="tab" aria-selected={tab === "kit"} className={tab === "kit" ? "on" : ""} onClick={() => setTab("kit")}><Dumbbell />Equipment</button>
      </div>
      {tab === "time"
        ? <SaveTime session={session} w={w} exs={exs} onApply={onApply} onDone={onDone} />
        : <Equipment session={session} w={w} exs={exs} onApply={onApply} onDone={onDone} />}
    </>
  );
}

function SaveTime({ session, w, exs, onApply, onDone }: Props) {
  const { s, index } = useMemo(() => quickSession(session, w, exs), [session, w, exs]);
  const locked = useMemo(() => lockedNames(index, exs, w.rows), [index, exs, w.rows]);
  const est = estimateMinutes(s);
  const choices = useMemo(() => saveTimeChoices(s, locked), [s, locked]);
  const [pick, setPick] = useState<number | null>(choices[0]?.minutes ?? null);
  const preview = pick != null ? saveTime(s, pick, locked) : null;
  const st = w.edits?.saveTime;
  return (
    <div className="qe-body">
      <p className="help">About {est} min as it stands. Pick the time you have. Main lifts and core keep every set, so the shortest option may be longer than you'd like.</p>
      {choices.length ? (
        <div className="opts chips" role="radiogroup" aria-label="Time you have">
          {choices.map((c) => (
            <button key={c.minutes} type="button" role="radio" aria-checked={pick === c.minutes} className={`chip${pick === c.minutes ? " on" : ""}`} onClick={() => setPick(c.minutes)}>
              {c.fits ? `${c.minutes} min` : `About ${c.after} min`}
            </button>
          ))}
        </div>
      ) : <p className="help">This workout is already about as short as it gets without cutting main lifts.</p>}
      {preview && (
        <div className="qe-preview">
          <p>{preview.summary}</p>
          {!preview.fits && <p className="help">Your main lifts and core take about {preview.after} min on their own, so this is as short as it goes.</p>}
          <button type="button" className="cta" onClick={() => { onApply(applySaveTime(session, w, exs, pick!), `Trimmed to about ${preview.after} min.`); onDone(); }}>Apply<Check /></button>
        </div>
      )}
      {st && canUndoSaveTime(w) && (
        <button type="button" className="ghost qe-undo" onClick={() => { onApply(undoSaveTime(w, exs), "Back to the full workout."); onDone(); }}><Undo2 />Undo Save time ({st.minutes} min)</button>
      )}
    </div>
  );
}

function Equipment({ session, w, exs, onApply, onDone }: Props) {
  const index = viewOrder(exs.length, w.edits);
  const planned = session.exercises.length;
  const kit = sessionEquipment(index.map((ei) => exs[ei]));
  const [missing, setMissing] = useState<EquipmentTag[]>((w.edits?.missing ?? []).filter((m): m is EquipmentTag => (kit as string[]).includes(m)));
  const [picks, setPicks] = useState<Record<string, string | null>>({});
  const locked = index.filter((ei) => ei < planned && w.rows[ei]?.some((r) => r.done)).map((ei) => session.exercises[ei].exerciseId!).filter(Boolean);
  const inSession = index.filter((ei) => ei >= planned || w.oneOff[ei]).map((ei) => exs[ei].name);
  const [find, q] = useLazyQuery<{ equipmentSwaps: EquipmentSwapDto[] }>(EQUIPMENT_SWAPS, { fetchPolicy: "network-only" });
  const list = (q.data?.equipmentSwaps ?? []).filter((c) => {
    const ei = session.exercises.findIndex((e) => e.exerciseId === c.exerciseId);
    return ei >= 0 && index.includes(ei);
  });
  const toggle = (t: EquipmentTag) => { setMissing((m) => (m.includes(t) ? m.filter((x) => x !== t) : [...m, t])); setPicks({}); };
  const chosen = (c: EquipmentSwapDto) => (c.exerciseId in picks ? picks[c.exerciseId] : c.to?.exerciseId ?? null);

  const apply = () => {
    const oneOff = { ...w.oneOff };
    let next: ActiveWorkout = w;
    let swapped = 0, skipped = 0;
    for (const c of list) {
      const ei = session.exercises.findIndex((e) => e.exerciseId === c.exerciseId);
      const id = chosen(c);
      const opt = c.options.find((o) => o.exerciseId === id);
      if (opt) {
        oneOff[ei] = { ...opt, replaces: { exerciseId: c.exerciseId, name: c.name } } as OneOffSwap;
        swapped++;
      } else {
        next = removeToday(next, exs, ei);
        skipped++;
      }
    }
    next = { ...next, oneOff, edits: { ...next.edits, missing } };
    const parts = [swapped && `${swapped} swapped`, skipped && `${skipped} skipped today`].filter(Boolean).join(", ");
    onApply(next, parts ? `Without ${missing.join(" or ").toLowerCase()}: ${parts}.` : "Nothing needed changing.");
    onDone();
  };

  if (!kit.length) return <p className="help qe-body">Today's workout doesn't need any equipment.</p>;
  return (
    <div className="qe-body">
      <p className="help">Tick what's taken or missing today.</p>
      <div className="opts chips" role="group" aria-label="Missing equipment">
        {kit.map((t) => (
          <button key={t} type="button" aria-pressed={missing.includes(t)} className={`chip${missing.includes(t) ? " on" : ""}`} onClick={() => toggle(t)}>{t}</button>
        ))}
      </div>
      {missing.length > 0 && !q.data && (
        <button type="button" className="cta" disabled={q.loading} onClick={() => void find({ variables: { templateId: session.templateId, missing, locked, inSession } })}>Find swaps<ArrowRight /></button>
      )}
      {q.error && <p className="help">{q.error.message}</p>}
      {q.data && (
        <>
          {list.length ? (
            <div className="qe-list">
              {list.map((c) => (
                <label key={c.exerciseId} className="qe-row">
                  <span className="from">{c.name}</span>
                  <select value={chosen(c) ?? ""} onChange={(e) => setPicks((p) => ({ ...p, [c.exerciseId]: e.target.value || null }))} aria-label={`Instead of ${c.name}`}>
                    {c.options.map((o) => <option key={o.exerciseId} value={o.exerciseId}>{o.name}</option>)}
                    <option value="">Skip it today</option>
                  </select>
                </label>
              ))}
            </div>
          ) : <p className="help">Nothing left to change: the exercises that need it are done or already swapped.</p>}
          <button type="button" className="cta" onClick={apply}>Apply<Check /></button>
        </>
      )}
    </div>
  );
}

/** The ⋯ menu on an exercise: superset with another, back to straight sets, or remove for today. */
export function ExerciseMenuSheet({ w, exs, ei, onApply, onDone }: Omit<Props, "session"> & { ei: number }) {
  const index = viewOrder(exs.length, w.edits);
  const untouched = (k: number) => !w.rows[k]?.some((r) => r.done);
  const g = groupOf(exs[ei], ei, w.edits);
  const partners = index.filter((k) => k !== ei && untouched(k) && groupOf(exs[k], k, w.edits) == null);
  const name = exs[ei].name;
  return (
    <>
      <p className="sh-k">This workout only</p>
      <h3>{name}</h3>
      {g != null ? (
        <button type="button" className="opt noico" onClick={() => { onApply(unpair(w, exs, ei), "Back to straight sets."); onDone(); }}>
          <span className="t">Back to straight sets</span><span className="tick"><Link2Off /></span>
        </button>
      ) : untouched(ei) && partners.length > 0 && (
        <>
          <p className="help">Superset with… You'll alternate sets and rest after each round.</p>
          <div className="opts">
            {partners.map((k) => (
              <button key={k} type="button" className="opt noico" onClick={() => { onApply(pairByHand(w, exs, ei, k), `${name} and ${exs[k].name} as a superset.`); onDone(); }}>
                <span className="t">{exs[k].name}</span><span className="tick"><Link2 /></span>
              </button>
            ))}
          </div>
        </>
      )}
      {untouched(ei) && (
        <div className="opts qe-remove">
          <button type="button" className="opt noico" onClick={() => { onApply(removeToday(w, exs, ei), `${name} removed for today.`); onDone(); }}>
            <span className="t">Remove for today</span><span className="tick"><Trash2 /></span>
          </button>
        </div>
      )}
      {!untouched(ei) && <p className="help">This exercise has a ticked set, so it stays as it is. Untick its sets to change it.</p>}
    </>
  );
}

const FAMILY_LABEL: Record<string, string> = {
  squat: "Quads", hinge: "Hamstrings", glutes: "Glutes", calves: "Calves", chestPress: "Chest", chestFly: "Chest", row: "Back",
  verticalPull: "Back", shoulderPress: "Shoulders", sideDelts: "Shoulders", rearDelts: "Shoulders", backExtension: "Back",
  biceps: "Biceps", triceps: "Triceps", core: "Core",
};
const GROUPS = ["Chest", "Back", "Shoulders", "Biceps", "Triceps", "Quads", "Hamstrings", "Glutes", "Calves", "Core"];

/** "Add exercise": the library this member can do, by muscle or by search. Added with 3 sets of 8-12. */
export function AddExerciseSheet({ session, w, exs, onApply, onDone }: Props) {
  const inSession = viewOrder(exs.length, w.edits).map((ei) => exs[ei].name);
  const q = useQuery<{ addableExercises: AddableExerciseDto[] }>(ADDABLE_EXERCISES, { variables: { templateId: session.templateId, inSession } });
  const [term, setTerm] = useState("");
  const [group, setGroup] = useState<string | null>(null);
  const all = q.data?.addableExercises ?? [];
  const shown = all.filter((x) => (!term || x.name.toLowerCase().includes(term.trim().toLowerCase())) && (!group || FAMILY_LABEL[x.family] === group));
  const add = (x: AddableExerciseDto) => {
    const added = [...(w.edits?.added ?? []), { exerciseId: x.exerciseId, name: x.name, pattern: x.pattern, suggestedLoadKg: x.suggestedLoadKg, sets: 3, reps: "8-12" }];
    onApply({ ...w, edits: { ...w.edits, added }, rows: [...w.rows, fitRows([], 3)] }, `${x.name} added: 3 sets of 8-12.`);
    onDone();
  };
  return (
    <>
      <p className="sh-k">This workout only</p>
      <h3>Add an exercise</h3>
      <label className="qe-search"><Search /><input type="search" placeholder="Search exercises" value={term} onChange={(e) => setTerm(e.target.value)} aria-label="Search exercises" /></label>
      <div className="opts chips qe-groups" role="group" aria-label="Muscle">
        {GROUPS.filter((g) => all.some((x) => FAMILY_LABEL[x.family] === g)).map((g) => (
          <button key={g} type="button" aria-pressed={group === g} className={`chip${group === g ? " on" : ""}`} onClick={() => setGroup(group === g ? null : g)}>{g}</button>
        ))}
      </div>
      {q.loading && <p className="help">Loading the library…</p>}
      <div className="opts qe-add">
        {shown.slice(0, 40).map((x) => (
          <button key={x.exerciseId} type="button" className="opt noico" onClick={() => add(x)}>
            <span className="t">{x.name}<small>{FAMILY_LABEL[x.family]} · {x.equipment}</small></span><span className="tick"><ArrowRight /></span>
          </button>
        ))}
        {!q.loading && !shown.length && <p className="help">Nothing matches. Try another word or muscle.</p>}
      </div>
    </>
  );
}
