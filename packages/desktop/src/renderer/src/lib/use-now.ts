import { useEffect, useState } from "react";
import { startVisibleInterval } from "./visible-interval";

/** The current time, re-read once a second while `active`, so elapsed times move. */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    return startVisibleInterval(() => setNow(Date.now()), 1000);
  }, [active]);
  return now;
}
