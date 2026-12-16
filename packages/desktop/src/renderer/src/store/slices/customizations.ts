// Customizations Store full-pane surface (issue #1641).
import type { CustomizationScope } from "@omp-ui/core/customizations-types";
import type { GetState, SetState } from "./shared";
import { bumpNavigationGeneration } from "./view";

export type CustomizationsSection = "github-mcp" | "skills" | `cat:${string}`;

export type CustomizationsRoute =
  | { kind: "discover" }
  | { kind: "installed" }
  | { kind: "section"; section: CustomizationsSection };

export interface CustomizationsReloadPending {
  kind: "mcp" | "plugin" | "skill";
  needsRestart: boolean;
  summary: string;
}

export interface CustomizationsSlice {
  customizationsOpen: boolean;
  customizationsRoute: CustomizationsRoute;
  customizationsScope: CustomizationScope;
  customizationsReloadPending: CustomizationsReloadPending | null;
  openCustomizations(opts?: {
    route?: CustomizationsRoute;
    scope?: CustomizationScope;
  }): void;
  closeCustomizations(): void;
  setCustomizationsRoute(route: CustomizationsRoute): void;
  setCustomizationsScope(scope: CustomizationScope): void;
  markCustomizationsReload(info: CustomizationsReloadPending): void;
  dismissCustomizationsReload(): void;
}

export function createCustomizationsSlice(set: SetState, get: GetState): CustomizationsSlice {
  return {
    customizationsOpen: false,
    customizationsRoute: { kind: "discover" },
    customizationsScope: { kind: "user" },
    customizationsReloadPending: null,
    openCustomizations(opts) {
      bumpNavigationGeneration();
      if (get().lab !== null) get().closeLab();
      set((s) => ({
        customizationsOpen: true,
        customizationsRoute: opts?.route ?? s.customizationsRoute,
        customizationsScope: opts?.scope ?? s.customizationsScope,
        artifacts: null,
        routinesOpen: false, agentsView: null, agentsPage: null,
        lab: null,
        stats: null,
        fleet: null,
        fleetTerminal: null,
        compactSurface: null,
      }));
    },
    closeCustomizations() {
      bumpNavigationGeneration();
      set({ customizationsOpen: false });
    },
    setCustomizationsRoute(route) {
      set({ customizationsRoute: route });
    },
    setCustomizationsScope(scope) {
      set({ customizationsScope: scope });
    },
    markCustomizationsReload(info) {
      set({ customizationsReloadPending: info });
    },
    dismissCustomizationsReload() {
      set({ customizationsReloadPending: null });
    },
  };
}
