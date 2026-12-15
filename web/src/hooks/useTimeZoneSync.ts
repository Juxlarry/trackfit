import { useEffect } from "react";
import { useMutation } from "@apollo/client/react";
import { UPDATE_TIME_ZONE } from "../graphql/operations";
import { usePlan } from "./usePlan";

/** The device's IANA time zone, e.g. "Africa/Accra". */
export const deviceTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * Keeps the server's copy of the user's time zone in step with this device, so its
 * "today" (start dates, check-ins, which day a workout lands on) matches the user's.
 * Runs once per sign-in, and again after travel.
 */
export function useTimeZoneSync() {
  const { me } = usePlan();
  const [save] = useMutation(UPDATE_TIME_ZONE);
  const tz = deviceTimeZone();
  useEffect(() => {
    if (!me || !tz || me.timeZone === tz) return;
    void save({ variables: { timeZone: tz } }).catch(() => { /* retried on the next load */ });
  }, [me, tz, save]);
}
