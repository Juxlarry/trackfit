import { useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery } from "@apollo/client/react";
import { ArrowRight, Check, Scale, Utensils } from "lucide-react";
import { ANSWER_WEEKLY_CHECKIN, WEEKLY_CHECKIN } from "../graphql/operations";
import type { EatingAdherence, WeeklyCheckinDto } from "../graphql/types";
import { ChipGroup } from "../components/ui/Options";
import { useToast } from "../components/ui/Toast";
import { dayLabel } from "../lib/dates";
import { useSheets } from "./AppSheets";
import { readFlags, writeFlags } from "./planUtil";

const EATING: { value: EatingAdherence; label: string }[] = [
  { value: "MOST_DAYS", label: "Most days" },
  { value: "SOME_DAYS", label: "Some days" },
  { value: "HARD", label: "It was hard" },
];
const kcal = (n: number) => n.toLocaleString("en-GB");

/**
 * The weekly nutrition check-in on Today (README "Weekly check-ins, quick edits
 * and body checks", section 1). Shows while a check-in is open (plan days 7,
 * 14, 21, 28 and 35, for 3 days) until it's answered or closed with "Got it".
 * Offers are never applied without a tap.
 */
export function WeeklyCheckinCard({ programId, today }: { programId: string; today: string }) {
  const sheets = useSheets();
  const toast = useToast();
  const q = useQuery<{ weeklyCheckin: WeeklyCheckinDto | null }>(WEEKLY_CHECKIN, { variables: { today }, fetchPolicy: "cache-and-network" });
  const [eating, setEating] = useState<EatingAdherence | null>(null);
  const [seen, setSeen] = useState(() => readFlags(programId).weeklySeen ?? []);
  const [answer, { loading }] = useMutation<{ answerWeeklyCheckin: WeeklyCheckinDto }>(ANSWER_WEEKLY_CHECKIN, {
    refetchQueries: ["MyPlan", "MealDay", "WeeklyCheckin"],
  });
  const w = q.data?.weeklyCheckin;
  if (!w || seen.includes(w.week)) return null;

  const gotIt = () => {
    const next = [...seen, w.week];
    writeFlags(programId, { weeklySeen: next });
    setSeen(next);
  };
  const respond = async (apply: boolean) => {
    try {
      const res = await answer({ variables: { today, week: w.week, apply, eating } });
      const a = res.data?.answerWeeklyCheckin.answered;
      if (a?.applied) toast(`Target updated to ${kcal(a.kcalAfter)} kcal a day. Fuel's portions follow it.`);
      else if (apply) toast(`Kept at ${kcal(w.currentKcal)} kcal. Eating to plan was hard, so the target doesn't get stricter.`);
      else toast(`Kept at ${kcal(w.currentKcal)} kcal a day.`);
    } catch (e) { toast(e instanceof Error ? e.message : "Couldn't save that. Try again."); }
  };

  const cut = w.status === "OFFER" && w.deltaKcal < 0;
  const done = w.answered;
  return (
    <section className="card weekly fadein" style={{ "--d": ".04s" } as CSSProperties} aria-labelledby="weekly-h">
      <p className="k">Week {w.week} check-in</p>
      {done ? (
        <>
          <h3 id="weekly-h">{done.applied ? `Your target is now ${kcal(done.kcalAfter)} kcal a day` : `Your target stays at ${kcal(done.kcalAfter)} kcal a day`}</h3>
          <p className="help">{done.applied ? "Fuel's portions have been resized to it." : "We'll look again at next week's check-in."}</p>
          <div className="btnrow"><button type="button" className="ghost" onClick={gotIt}><Check />Got it</button></div>
        </>
      ) : (
        <>
          <h3 id="weekly-h">{w.headline}</h3>
          <div className="wk-facts">
            <span className={w.missingWeighIns ? "" : "on"}><Scale />{w.missingWeighIns ? `${w.weighIns} of 3 weigh-ins` : `${w.weighIns} weigh-ins`}</span>
            <span className={w.missingEatingDays ? "" : "on"}><Utensils />{w.missingEatingDays ? `${w.eatingDays} of 3 days logged` : `${w.eatingDays} days logged`}</span>
          </div>
          <p className="help">{w.status === "NOT_ENOUGH"
            ? "A change needs 3 weigh-ins and 3 days with at least 2 meals logged in the week. Aim for that before your next check-in."
            : w.reason}</p>
          {cut && (
            <div className="wk-eat">
              <p className="help">How did eating to plan go this week? (optional)</p>
              <ChipGroup label="How did eating go" options={EATING} selected={eating ? [eating] : []} onPick={(v) => setEating(eating === v ? null : v)} />
            </div>
          )}
          {w.status === "OFFER" ? (
            <div className="row wk-actions">
              <button type="button" className="cta small-cta" disabled={loading} onClick={() => void respond(true)}>Apply {kcal(w.newKcal)} kcal<Check /></button>
              <button type="button" className="ghost" disabled={loading} onClick={() => void respond(false)}>Keep {kcal(w.currentKcal)}</button>
            </div>
          ) : (
            <div className="row wk-actions">
              {w.missingWeighIns > 0 && <button type="button" className="ghost" onClick={sheets.weighIn}><Scale />Log today's weigh-in</button>}
              {w.missingEatingDays > 0 && <Link className="ghost" to="/fuel"><Utensils />Open Fuel</Link>}
              <button type="button" className="linkbtn" onClick={gotIt}>Got it<ArrowRight /></button>
            </div>
          )}
          <p className="wk-close">Open until {dayLabel(w.closesOn)}.</p>
        </>
      )}
    </section>
  );
}
