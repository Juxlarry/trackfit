import { useMemo } from "react";
import { gql } from "@apollo/client";
import { useQuery } from "@apollo/client/react";
import { cycleStatus, mondayOf, trainingWeek, type CycleStatus } from "@engine";
import type { ActivePlanDto } from "../graphql/types";
import { cycleWeek, localDateOf } from "../app/planUtil";

/** Workout dates since the start of the cycle's first week. */
export const CYCLE_SESSIONS = gql`
  query CycleSessions($from: String!, $to: String!) {
    workoutSessionsBetween(from: $from, to: $to) { id startedAt }
  }
`;

export interface CycleState {
  loading: boolean;
  /** Local dates with a logged workout this cycle. */
  trainedDates: ReadonlySet<string>;
  /** Most recent of those dates, or null. */
  lastTrained: string | null;
  /** Week of the cycle the user has trained up to (1–6). */
  week: number;
  status: CycleStatus;
}

/** Where the user really is in their cycle: training week, time away, check-in due. */
export function useCycle(plan: ActivePlanDto, today: string): CycleState {
  const from = mondayOf(plan.startDate);
  const q = useQuery<{ workoutSessionsBetween: { id: string; startedAt: string }[] }>(CYCLE_SESSIONS, {
    variables: { from, to: today }, skip: today < from, fetchPolicy: "cache-and-network",
  });
  const list = q.data?.workoutSessionsBetween;
  return useMemo(() => {
    const trainedDates = new Set((list ?? []).map((s) => localDateOf(s.startedAt)));
    const lastTrained = [...trainedDates].sort().at(-1) ?? null;
    const loading = !list && today >= from;
    const sessionWeekdays = plan.sessions.map((s) => s.weekday);
    return {
      loading,
      trainedDates,
      lastTrained,
      week: loading ? cycleWeek(plan, today) : trainingWeek({ startDate: plan.startDate, sessionWeekdays, pauses: plan.pauses }, today, trainedDates),
      status: cycleStatus(plan, today, lastTrained),
    };
  }, [list, plan, today, from]);
}
