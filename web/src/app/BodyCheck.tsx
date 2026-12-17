import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useMutation } from "@apollo/client/react";
import { Camera, Check, ChevronDown, CircleAlert, Trash2 } from "lucide-react";
import { VISUAL_RANGE, addDaysIso, navyBodyFat, slotFor, visualLevel } from "@engine";
import { DELETE_BODY_CHECK, SAVE_BODY_CHECK } from "../graphql/operations";
import type { ActivePlanDto, BodyCheckDto, BodyFatMethod } from "../graphql/types";
import { BodyFigure } from "../figures/Figures";
import { useLength } from "../hooks/usePlan";
import { useToast } from "../components/ui/Toast";
import { dayLabel } from "../lib/dates";
import {
  POSES, checkMediaFile, deleteMedia, mediaErrorMessage, saveCheckMedia, saveMedia, type CheckMedia, type MediaItem, type MediaLabel, type Pose,
} from "../lib/media";

/**
 * A body check (README "Weekly check-ins, quick edits and body checks",
 * section 3): Front, Side and Back photos, waist, and a body-fat estimate on
 * one date. Within 3 days of Day 1, Week 3 or Week 6 it fills that slot (its
 * photos are the slot's photos). Photos picked here upload on Save, once the
 * API has said which slot the date belongs to.
 */

const FIELDS = ["waistCm", "neckCm", "hipCm", "chestCm", "armCm", "thighCm"] as const;
type Field = (typeof FIELDS)[number];
const FIELD_LABEL: Record<Field, string> = { waistCm: "Waist", neckCm: "Neck", hipCm: "Hips", chestCm: "Chest", armCm: "Arm", thighCm: "Thigh" };
const FIELD_HINT: Partial<Record<Field, string>> = {
  waistCm: "At the navel, relaxed, after breathing out",
  neckCm: "Just below the Adam's apple",
  hipCm: "Widest point of the hips",
};

export function BodyCheckSheet({ plan, today, initialDate, checks, slotMedia, checkMedia, onChanged, onDone }: {
  plan: ActivePlanDto;
  today: string;
  initialDate: string;
  checks: BodyCheckDto[];
  /** This cycle's slot photos, every pose. */
  slotMedia: MediaItem[];
  /** Extra entries' photos. */
  checkMedia: CheckMedia[];
  onChanged: () => Promise<void>;
  onDone: () => void;
}) {
  const toast = useToast();
  const len = useLength();
  const sex = plan.profile.sex;
  const [date, setDate] = useState(initialDate);
  const saved = checks.find((c) => c.checkedOn === date) ?? null;
  // Where this date's photos live: the saved check says; otherwise this cycle's slot window.
  const inCycle = date >= addDaysIso(plan.startDate, -3) && date <= addDaysIso(plan.endDate, 3);
  const slot = (saved ? saved.slot : inCycle ? slotFor(plan.startDate, date) : null) as MediaLabel | null;
  const cycle = saved?.cycleNumber ?? plan.cycleNumber;
  const shown = (pose: Pose) => (slot
    ? slotMedia.find((m) => m.cycle === cycle && m.label === slot && m.pose === pose)
    : checkMedia.find((m) => m.date === date && m.pose === pose));

  const blank = () => Object.fromEntries(FIELDS.map((f) => [f, ""])) as Record<Field, string>;
  const fromSaved = (c: BodyCheckDto | null) => Object.fromEntries(FIELDS.map((f) => [f, c?.[f] != null ? String(len.toDisplay(c[f]!)) : ""])) as Record<Field, string>;
  const [vals, setVals] = useState<Record<Field, string>>(() => fromSaved(saved));
  const [method, setMethod] = useState<BodyFatMethod>(saved?.method ?? "VISUAL");
  const range = VISUAL_RANGE[sex];
  const [visual, setVisual] = useState<number | null>(saved?.method === "VISUAL" ? saved.bodyFatPct : null);
  const [more, setMore] = useState(FIELDS.slice(3).some((f) => saved?.[f] != null));
  const [picked, setPicked] = useState<Partial<Record<Pose, { file: File; kind: "image" | "video"; url: string }>>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState<Pose | "check" | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const [posePick, setPosePick] = useState<Pose>("front");
  const [save] = useMutation<{ saveBodyCheck: BodyCheckDto }>(SAVE_BODY_CHECK, { refetchQueries: ["BodyChecks", "CycleCheckin"] });
  const [del] = useMutation(DELETE_BODY_CHECK, { refetchQueries: ["BodyChecks", "CycleCheckin"] });

  // Another date: load what's saved for it, and drop photos picked for the old one.
  useEffect(() => {
    setVals(saved ? fromSaved(saved) : blank());
    setMethod(saved?.method ?? "VISUAL");
    setVisual(saved?.method === "VISUAL" ? saved.bodyFatPct : null);
    setPicked((p) => { Object.values(p).forEach((x) => x && URL.revokeObjectURL(x.url)); return {}; });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date]);
  useEffect(() => () => Object.values(picked).forEach((x) => x && URL.revokeObjectURL(x.url)), [picked]);

  const num = (f: Field) => { const v = Number(vals[f]); return vals[f].trim() && Number.isFinite(v) && v > 0 ? len.fromDisplay(v) : null; };
  const navy = useMemo(
    () => navyBodyFat({ sex, heightCm: plan.profile.heightCm, waistCm: num("waistCm"), neckCm: num("neckCm"), hipCm: num("hipCm") }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [vals, sex, plan.profile.heightCm],
  );
  const estimate = method === "NAVY" ? navy : visual;

  const onFile = async (f: File | undefined) => {
    if (input.current) input.current.value = "";
    if (!f) return;
    const res = await checkMediaFile(f);
    if ("error" in res) { setError(res.error); return; }
    setError(null);
    setPicked((p) => { if (p[posePick]) URL.revokeObjectURL(p[posePick]!.url); return { ...p, [posePick]: { file: f, kind: res.kind, url: URL.createObjectURL(f) } }; });
  };
  const removePhoto = async (pose: Pose) => {
    if (picked[pose]) { setPicked((p) => { URL.revokeObjectURL(p[pose]!.url); const { [pose]: _gone, ...rest } = p; return rest; }); return; }
    const m = shown(pose);
    if (!m) return;
    if (armed !== pose) { setArmed(pose); return; }
    setArmed(null);
    try { await deleteMedia(m); await onChanged(); toast(`${POSES.find((p) => p.pose === pose)!.label} photo deleted.`); } catch (err) { setError(mediaErrorMessage(err)); }
  };

  const hasData = FIELDS.some((f) => num(f) != null) || estimate != null || Object.keys(picked).length > 0;
  const submit = async () => {
    if (!hasData) { setError("Add a photo, a measurement or a body fat estimate first."); return; }
    if (method === "NAVY" && (num("neckCm") != null || num("hipCm") != null) && navy == null) {
      setError(sex === "FEMALE" ? "The tape method needs waist, neck and hips." : "The tape method needs waist and neck, with the waist bigger than the neck.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const body = Object.fromEntries(FIELDS.map((f) => [f, num(f)]));
      const useFat = method === "NAVY" ? navy != null : visual != null;
      const res = await save({ variables: { input: { checkedOn: date, ...body, ...(useFat ? { method, ...(method === "VISUAL" ? { bodyFatPct: visual } : {}) } : {}) } } });
      const row = res.data!.saveBodyCheck;
      for (const { pose } of POSES) {
        const p = picked[pose];
        if (!p) continue;
        if (row.slot) await saveMedia(row.cycleNumber ?? plan.cycleNumber, row.slot, p.kind, p.file, slotMedia.find((m) => m.cycle === row.cycleNumber && m.label === row.slot && m.pose === pose), pose);
        else await saveCheckMedia(date, pose, p.kind, p.file);
      }
      await onChanged();
      toast(`Body check saved${row.slot ? ` as your ${row.slot} check` : ""}.`);
      onDone();
    } catch (err) {
      setError(err instanceof Error && !("code" in err) ? err.message : mediaErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!saved) return;
    if (armed !== "check") { setArmed("check"); return; }
    try {
      await del({ variables: { id: saved.id } });
      // An extra entry's photos go with it. A slot's photos stay: they're the cycle's photos.
      if (!saved.slot) for (const m of checkMedia.filter((x) => x.date === date)) await deleteMedia(m);
      await onChanged();
      toast("Body check deleted.");
      onDone();
    } catch (err) { setError(err instanceof Error ? err.message : "Couldn't delete that. Try again."); }
  };

  return (
    <>
      <p className="sh-k">{slot ? `Your ${slot} check` : "Body check"}</p>
      <h3>{dayLabel(date)}</h3>
      <label className="bc-date">
        <span>Date</span>
        <input type="date" value={date} max={today} min={addDaysIso(today, -730)} onChange={(e) => e.target.value && setDate(e.target.value)} />
      </label>
      <p className="help">{slot ? `This fills your ${slot} photos. Same spot, same light as last time.` : "An extra check between your photo days."}</p>

      <div className="bc-poses">
        {POSES.map(({ pose, label }) => {
          const p = picked[pose];
          const m = shown(pose);
          const src = p?.url ?? m?.src;
          const kind = p?.kind ?? m?.kind;
          return (
            <div key={pose} className={`ph bc-ph${src ? " filled" : ""} open`}>
              {src ? (kind === "video" ? <video src={src} muted playsInline preload="metadata" /> : <img src={src} alt={`${label} photo`} />) : <Camera />}
              <button type="button" className="ph-hit" aria-label={src ? `Replace ${label} photo` : `Add ${label} photo`} onClick={() => { setPosePick(pose); input.current?.click(); }} />
              <span className="lbl">{label}{p ? " (new)" : ""}</span>
              {src && (
                <button type="button" className={`ph-del${armed === pose ? " armed" : ""}`} aria-label={armed === pose ? `Tap again to delete ${label}` : `Remove ${label} photo`} onClick={() => void removePhoto(pose)}>
                  <Trash2 />{armed === pose && <span>Delete?</span>}
                </button>
              )}
            </div>
          );
        })}
      </div>
      <input ref={input} type="file" accept="image/*,video/*" hidden onChange={(e) => void onFile(e.target.files?.[0])} />

      <div className="bc-field">
        <label htmlFor="bc-waistCm">Waist <small>{FIELD_HINT.waistCm}</small></label>
        <div className="bc-in"><input id="bc-waistCm" inputMode="decimal" value={vals.waistCm} onChange={(e) => setVals((v) => ({ ...v, waistCm: e.target.value }))} placeholder="-" /><span>{len.unit}</span></div>
      </div>

      <div className="bc-fat">
        <div className="bc-fat-h"><b>Body fat</b><span>{estimate != null ? `About ${estimate}%` : "Optional"}</span></div>
        <div className="seg bc-seg" role="tablist">
          <button type="button" role="tab" aria-selected={method === "VISUAL"} className={method === "VISUAL" ? "on" : ""} onClick={() => setMethod("VISUAL")}>Visual</button>
          <button type="button" role="tab" aria-selected={method === "NAVY"} className={method === "NAVY" ? "on" : ""} onClick={() => setMethod("NAVY")}>Tape measure</button>
        </div>
        {method === "VISUAL" ? (
          <div className="bc-visual">
            <div className="bc-figure"><BodyFigure level={visualLevel(sex, visual ?? (range.min + range.max) / 2)} sex={sex} /></div>
            <input type="range" min={range.min} max={range.max} step={1} value={visual ?? Math.round((range.min + range.max) / 2)} aria-label="Body fat estimate"
              onChange={(e) => setVisual(Number(e.target.value))} style={{ "--pct": `${(((visual ?? (range.min + range.max) / 2) - range.min) / (range.max - range.min)) * 100}%` } as CSSProperties} />
            <p className="help">{visual == null ? "Slide until the figure looks like you. It's an estimate." : "An estimate from how you look. The tape method is steadier over time."}</p>
          </div>
        ) : (
          <div className="bc-tape">
            {(["neckCm", ...(sex === "FEMALE" ? ["hipCm"] as const : [])] as Field[]).map((f) => (
              <div key={f} className="bc-field">
                <label htmlFor={`bc-${f}`}>{FIELD_LABEL[f]} <small>{FIELD_HINT[f]}</small></label>
                <div className="bc-in"><input id={`bc-${f}`} inputMode="decimal" value={vals[f]} onChange={(e) => setVals((v) => ({ ...v, [f]: e.target.value }))} placeholder="-" /><span>{len.unit}</span></div>
              </div>
            ))}
            <p className="help">US Navy method, from your waist, neck{sex === "FEMALE" ? ", hips" : ""} and height ({len.fmt(plan.profile.heightCm)}).</p>
          </div>
        )}
      </div>

      <button type="button" className="linkbtn bc-more" aria-expanded={more} onClick={() => setMore((x) => !x)}><ChevronDown style={{ transform: more ? "rotate(180deg)" : undefined }} />More measurements</button>
      {more && (
        <div className="bc-grid">
          {(["chestCm", "armCm", "thighCm"] as Field[]).map((f) => (
            <div key={f} className="bc-field">
              <label htmlFor={`bc-${f}`}>{FIELD_LABEL[f]}</label>
              <div className="bc-in"><input id={`bc-${f}`} inputMode="decimal" value={vals[f]} onChange={(e) => setVals((v) => ({ ...v, [f]: e.target.value }))} placeholder="-" /><span>{len.unit}</span></div>
            </div>
          ))}
        </div>
      )}

      {error && <div className="err" role="alert"><CircleAlert /><span>{error}</span></div>}
      <button type="button" className="cta" disabled={busy} onClick={() => void submit()}>{busy ? "Saving…" : "Save body check"}<Check /></button>
      {saved && (
        <button type="button" className={`linkbtn bc-del${armed === "check" ? " armed" : ""}`} onClick={() => void remove()} onBlur={() => setArmed((a) => (a === "check" ? null : a))}>
          <Trash2 />{armed === "check" ? "Tap again to delete this body check" : "Delete this body check"}
        </button>
      )}
      <p className="help">Private to you. Measurements never appear in clubs or shares.</p>
    </>
  );
}
