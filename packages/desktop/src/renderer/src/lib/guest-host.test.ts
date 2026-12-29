import type { NativeShareGuestView } from "@omp-ui/core/native-share";
import type { ProjectGroup } from "@omp-ui/core/types";
import { describe, expect, it } from "vitest";
import { backendState } from "../test/fixtures";
import { guestHostLabel } from "./guest-host";

const guest = (patch: Partial<NativeShareGuestView> = {}): NativeShareGuestView => ({
  guestId: "g",
  shareId: "s",
  tabId: "tab-a",
  role: "viewer",
  displayName: "Alex",
  hostLabel: "devbox",
  ...patch,
});

const group = (tabId: string) => ({ sessions: [{ tabId }] }) as unknown as ProjectGroup;

const access = (hostLabel: string) => ({
  projectHandle: hostLabel,
  projectName: "P",
  hostLabel,
  hostStatus: "online" as const,
  capabilities: [],
});

describe("guestHostLabel", () => {
  it("is null for an owner and before the first state", () => {
    expect(guestHostLabel(null, "tab-a")).toBeNull();
    expect(guestHostLabel(backendState(), "tab-a")).toBeNull();
  });

  it("names the host of a tab guest and of a project guest", () => {
    expect(guestHostLabel(backendState({ guestSession: guest() }), "tab-a")).toBe("devbox");
    expect(
      guestHostLabel(
        backendState({ guestSession: guest({ scopeKind: "project", projectHostLabel: "buildbox" }) }),
        "tab-a",
      ),
    ).toBe("buildbox");
  });

  it("names each project's own host for a member", () => {
    const state = backendState({
      projects: [group("tab-a"), group("tab-b")],
      guestSession: guest({
        scopeKind: "member",
        memberAccess: { projects: [access("devbox"), access("gpu-box")], sessions: {} },
      }),
    });
    expect(guestHostLabel(state, "tab-a")).toBe("devbox");
    expect(guestHostLabel(state, "tab-b")).toBe("gpu-box");
    expect(guestHostLabel(state, "gone")).toBe("devbox");
  });
});
