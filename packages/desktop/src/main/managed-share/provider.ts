import type { ManagedShareProviderKind } from "@omp-ui/core/managed-share";

export interface ManagedShareProviderCallbacks {
  onPhase(detail: string): void;
  onReady(publicOrigin: string): void;
  onInterrupted(reason: string, recoveryHint: string): void;
  onReconnected(publicOrigin: string): void;
}

export interface ManagedShareProvider {
  readonly kind: ManagedShareProviderKind;
  start(
    guestPort: number,
    callbacks: ManagedShareProviderCallbacks,
  ): Promise<{ publicOrigin: string }>;
  stop(): Promise<void>;
}
