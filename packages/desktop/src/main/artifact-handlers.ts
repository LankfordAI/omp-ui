import { CH, type RequestHandlers } from "@omp-ui/core";
import type { ArtifactService } from "./artifact-service";

type ArtifactHandlerChannels = typeof CH.artifactList | typeof CH.artifactDescribe | typeof CH.artifactReadPart
  | typeof CH.artifactReadDraftData
  | typeof CH.artifactResolveSource | typeof CH.artifactKeep | typeof CH.artifactAcceptRevision
  | typeof CH.artifactReference | typeof CH.artifactPrepareRefresh | typeof CH.artifactApplyCapture
  | typeof CH.artifactDiscardDraft | typeof CH.artifactDelete | typeof CH.artifactRename
  | typeof CH.artifactPin | typeof CH.artifactReadThumbnail
  | typeof CH.artifactDiscardCapture | typeof CH.artifactDismissRefresh | typeof CH.artifactPrune
  | typeof CH.artifactRestoreSnapshot | typeof CH.artifactPatchUserState | typeof CH.artifactPatchDraftState;
/** Human backend only. Host tools deliberately receive neither these handlers nor publication authority. */
export function registerArtifactHandlers(
  service: ArtifactService,
  hooks?: { onRefreshPrepared?: (tabId: string) => Promise<void> },
): Pick<RequestHandlers, ArtifactHandlerChannels> {
  return {
    [CH.artifactList]: async request => service.list(request),
    [CH.artifactDescribe]: async request => service.describe(request),
    [CH.artifactReadPart]: async request => service.readPart(request),
    [CH.artifactReadDraftData]: request => service.readDraftData(request),
    [CH.artifactResolveSource]: request => service.resolveSource(request),
    [CH.artifactKeep]: async request => service.keep(request),
    [CH.artifactAcceptRevision]: async request => service.acceptRevision(request),
    [CH.artifactReference]: async request => service.reference(request),
    [CH.artifactPrepareRefresh]: async request => {
      const result = service.prepareRefresh(request);
      await hooks?.onRefreshPrepared?.(request.targetTabId);
      return result;
    },
    [CH.artifactApplyCapture]: async request => service.applyCapture(request),
    [CH.artifactDiscardDraft]: async request => service.discardDraft(request),
    [CH.artifactDelete]: async request => service.delete(request),
    [CH.artifactRename]: async request => service.rename(request),
    [CH.artifactPin]: async request => service.pin(request),
    [CH.artifactReadThumbnail]: async request => service.readThumbnail(request),
    [CH.artifactDiscardCapture]: async request => service.discardCapture(request),
    [CH.artifactDismissRefresh]: async request => service.dismissRefreshRequest(request),
    [CH.artifactPrune]: async request => service.prune(request),
    [CH.artifactRestoreSnapshot]: async request => service.restoreSnapshot(request),
    [CH.artifactPatchUserState]: async request => service.patchUserState(request),
    [CH.artifactPatchDraftState]: async request => service.patchDraftState(request),
  };
}
