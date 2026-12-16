import { useEffect, useState } from "react";
import { gql } from "@apollo/client";
import { listMedia, releaseMedia, type CycleSpan, type MediaItem, type MediaLabel } from "../lib/media";
import { localDateOf } from "../app/planUtil";

export const PROGRESS_BOARD = gql`
  query ProgressBoard($from: String, $to: String) {
    progressBoard(from: $from, to: $to) {
      from to today timeZone
      days {
        date cycleNumber future paused planned plannedName
        training { sessions sets plannedSets volumeKg minutes prs avgRpe hours names }
        movement { minutes distanceKm kcal kinds }
        nutrition { slots eaten swapped kcalEaten proteinEaten kcalTarget proteinTarget meals { slot name status } }
        body { weightKg avg7Kg expectedKg }
        score { total training nutrition movement body }
        markers
      }
      cycles {
        cycleNumber startDate endDate status daysPerWeek splitLabel sessionWeekdays
        pauses { pausedFrom resumedOn resumeWeek } kcalTarget proteinTarget startKg endKg
      }
      lifts { exerciseId name weeks { weekStart e1rmKg } }
      muscles { weekStart muscle sets }
      goal { goal targetKg journeyStartKg cycleStartKg currentKg weeklyRateKg attainment weights { training nutrition movement body } }
    }
  }
`;

export type Part = "training" | "nutrition" | "movement" | "body";
export const PARTS: Part[] = ["training", "nutrition", "movement", "body"];

export interface BoardDay {
  date: string;
  cycleNumber: number | null;
  future: boolean;
  paused: boolean;
  planned: boolean;
  plannedName: string | null;
  training: { sessions: number; sets: number; plannedSets: number; volumeKg: number; minutes: number; prs: number; avgRpe: number | null; hours: number[]; names: string[] };
  movement: { minutes: number; distanceKm: number; kcal: number; kinds: string[] };
  nutrition: {
    slots: number; eaten: number; swapped: number; kcalEaten: number; proteinEaten: number; kcalTarget: number; proteinTarget: number;
    meals: { slot: string; name: string; status: "EATEN" | "SWAPPED" | "MISSED" | "OPEN" }[];
  } | null;
  body: { weightKg: number | null; avg7Kg: number | null; expectedKg: number | null };
  score: ({ total: number } & Record<Part, number>) | null;
  markers: string[];
}

export interface BoardCycle {
  cycleNumber: number;
  startDate: string;
  endDate: string;
  status: string;
  daysPerWeek: number;
  splitLabel: string;
  sessionWeekdays: number[];
  pauses: { pausedFrom: string; resumedOn: string; resumeWeek: number }[];
  kcalTarget: number | null;
  proteinTarget: number | null;
  startKg: number | null;
  endKg: number | null;
}

export interface ProgressBoardData {
  from: string;
  to: string;
  today: string;
  timeZone: string | null;
  days: BoardDay[];
  cycles: BoardCycle[];
  lifts: { exerciseId: string; name: string; weeks: { weekStart: string; e1rmKg: number }[] }[];
  muscles: { weekStart: string; muscle: string; sets: number }[];
  goal: {
    goal: string; targetKg: number | null; journeyStartKg: number | null; cycleStartKg: number | null; currentKg: number | null;
    weeklyRateKg: number; attainment: number | null; weights: Record<Part, number>;
  };
}

export interface BoardPhoto { label: MediaLabel; kind: "image" | "video"; url: string }

/**
 * Progress photos come from lib/media.ts (this device, or Firebase Storage once
 * signed in), so the board adds them here, keyed by the local date they were saved.
 */
export function useBoardPhotos(cycles: CycleSpan[] | undefined): Map<string, BoardPhoto> {
  const [photos, setPhotos] = useState<Map<string, BoardPhoto>>(new Map());
  const key = (cycles ?? []).map((c) => `${c.cycleNumber}:${c.startDate}`).join(",");
  useEffect(() => {
    if (!cycles?.length) return;
    let items: MediaItem[] = [];
    let live = true;
    void listMedia(cycles).then((list) => {
      if (!live) { releaseMedia(list); return; }
      items = list;
      const m = new Map<string, BoardPhoto>();
      for (const p of list) m.set(localDateOf(new Date(p.savedAt).toISOString()), { label: p.label, kind: p.kind, url: p.src });
      setPhotos(m);
    }).catch(() => { /* no storage: no photo markers */ });
    return () => { live = false; releaseMedia(items); items = []; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return photos;
}
