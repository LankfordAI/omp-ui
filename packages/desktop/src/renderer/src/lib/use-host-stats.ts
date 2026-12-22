import { useEffect, useState } from "react";
import type { HostStats } from "@omp-ui/core/types";
import { backendFor } from "../backend";
import { projectKey } from "./project-key";

const POLL_MS = 5_000;
const RETRY_MS = 30_000;

/**
 * The load of the host that owns a session, read while `active` and the window
 * is visible. Null until the first answer; "unavailable" from the first
 * failure (an unreachable or older host) until a read succeeds again. A null
 * `cwd` reads the home directory's drive.
 */
export function useHostStats(
  instanceId: string | null,
  cwd: string | null,
  active: boolean,
): HostStats | "unavailable" | null {
  const key = projectKey(instanceId, cwd ?? "");
  const [sample, setSample] = useState<{ key: string; value: HostStats | "unavailable" } | null>(null);

  useEffect(() => {
    if (!active) return;
    let live = true;
    let reading = false;
    let timer: number | undefined;
    const read = async (): Promise<void> => {
      timer = undefined;
      // A hidden window reads nothing; the visibility listener picks up again.
      if (reading || document.visibilityState !== "visible") return;
      reading = true;
      let value: HostStats | "unavailable";
      try {
        value = await backendFor(instanceId).hostStats(cwd);
      } catch {
        value = "unavailable";
      }
      reading = false;
      if (!live) return;
      setSample({ key, value });
      timer = window.setTimeout(() => void read(), value === "unavailable" ? RETRY_MS : POLL_MS);
    };
    const onVisibility = (): void => {
      if (timer === undefined) void read();
    };
    void read();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      live = false;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [instanceId, cwd, key, active]);

  return sample?.key === key ? sample.value : null;
}
