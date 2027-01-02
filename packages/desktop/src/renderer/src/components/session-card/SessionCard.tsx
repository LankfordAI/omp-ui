import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { supportsRpc1992 } from "@omp-ui/core/session-command";
import { cn } from "../../lib/cn";
import {
  SESSION_CARD_DEFAULT_WIDTH,
  SESSION_CARD_MAX_WIDTH,
  SESSION_CARD_MIN_WIDTH,
  type SessionCardLayout,
  type SessionCardPage,
} from "../../lib/panel-layout";
import { IS_ELECTRON } from "../../lib/platform";
import { agentRoster } from "../../lib/subagent-roster";
import { useDismissal } from "../../lib/use-dismissal";
import { findOwner, findRecord, useStore } from "../../store";
import { JobsPane } from "../JobsPane";
import { NativeSharePanel } from "../NativeShareDialog";
import { SideQuestionsPane } from "../SideQuestionsPane";
import { SwarmPane } from "../swarm/SwarmPane";
import { TodoPanel } from "../TodoPanel";
import { IconButton, IconClose, IconTrash, MenuItem, ResizeHandle, Sheet } from "../ui";
import { AgentsPage } from "./AgentsPage";
import { CardHome } from "./CardHome";
import { CardMenu } from "./CardRow";
import { CardIcon } from "./icons";
import { LocalFilesPage } from "./LocalFilesPage";
import { PlansPage } from "./PlansPage";
import { SESSION_CARD_BUTTON } from "./SessionCardButton";
import { SessionDetailsPage } from "./SessionDetailsPage";

const PAGE_TITLE: Record<SessionCardPage, string> = {
  todos: "Todos",
  agents: "Agents",
  jobs: "Jobs",
  plans: "Plans",
  localFiles: "Local files",
  swarm: "Swarm",
  btw: "Side questions",
  multiplayer: "Multiplayer",
  session: "Session details",
};
const PAGES = Object.keys(PAGE_TITLE) as SessionCardPage[];

const LAYER = "[data-session-card-layer]";

/**
 * A native tab's session card: the main card, or one page inside it, docked
 * beside the transcript, floating over it as a popover, or in the compact
 * shell's right-side sheet. RpcTab decides whether it can dock; this component
 * stays mounted while hidden so what the user already looked at is remembered.
 */
export function SessionCard({
  tabId,
  active,
  compact,
  layout,
  docked,
  onPreviewWidth,
}: {
  tabId: string;
  /** This tab is the one on screen. */
  active: boolean;
  compact: boolean;
  layout: SessionCardLayout;
  docked: boolean;
  onPreviewWidth: (width: number | null) => void;
}) {
  const storedPage = useStore((s) => s.sessionCardPage[tabId] ?? null);
  const popover = useStore((s) => !layout.room && !compact && s.sessionCardPopover === tabId);
  const sheet = useStore((s) => compact && active && s.compactSurface === "session-card");
  const setPage = useStore((s) => s.setSessionCardPage);
  const setWidth = useStore((s) => s.setSessionCardWidth);
  const toggleSessionCard = useStore((s) => s.toggleSessionCard);
  const closePopover = useStore((s) => s.closeSessionCardPopover);
  const closeCompactSurface = useStore((s) => s.closeCompactSurface);
  const openDiffPane = useStore((s) => s.openDiffPane);
  const chat = useStore((s) => findRecord(s.state, tabId)?.chat === true);
  const isPrivate = useStore((s) => findRecord(s.state, tabId)?.private === true);
  const nativeSharingEnabled = useStore((s) => s.state?.nativeSharingEnabled === true);
  const hasSwarm = useStore((s) => {
    const owner = findOwner(s.state, tabId);
    if (owner?.record.swarm == null) return false;
    return owner.instanceId === null
      ? s.state?.swarmEnabled === true
      : s.state?.remoteInstances.find((i) => i.id === owner.instanceId)?.swarmEnabled === true;
  });
  const isGuest = useStore((s) => s.state?.guestSession != null);
  const ompVersion = useStore((s) => s.rpc[tabId]?.capabilities?.ompVersion ?? null);
  const canLocalFiles = !isGuest && supportsRpc1992(ompVersion);
  const canMultiplayer = IS_ELECTRON && !isGuest && !chat && nativeSharingEnabled && !isPrivate;
  const pages = isGuest
    ? PAGES.filter((page) => page === "todos" || page === "agents")
    : PAGES.filter(
        (page) =>
          (page !== "plans" || !chat) &&
          (page !== "localFiles" || canLocalFiles) &&
          (page !== "swarm" || hasSwarm) &&
          (page !== "multiplayer" || canMultiplayer),
      );
  const page = storedPage !== null && pages.includes(storedPage) ? storedPage : null;
  const onScreen = active && (docked || popover || sheet);
  /** The side question open on its page, which the header then speaks for. */
  const openTopic = useStore((s) => {
    const id = page === "btw" ? (s.sideQuestionsUi[tabId]?.topicId ?? null) : null;
    return s.rpc[tabId]?.sideQuestions?.topics.some((topic) => topic.id === id) === true ? id : null;
  });
  const openTopicRunning = useStore(
    (s) => openTopic !== null && s.rpc[tabId]?.sideQuestions?.active?.topicId === openTopic,
  );
  const openSideQuestion = useStore((s) => s.openSideQuestion);
  const deleteSideQuestion = useStore((s) => s.deleteSideQuestion);

  // Buffer keys, not buffers: a streaming agent must not re-render the card.
  const subagents = useStore((s) => s.rpc[tabId]?.subagents);
  const subagentRuns = useStore((s) => s.rpc[tabId]?.subagentRuns);
  const bufferKeys = useStore((s) => Object.keys(s.rpc[tabId]?.subagentItems ?? {}).join("\0"));
  const roster = useMemo(() => {
    const tab = useStore.getState().rpc[tabId];
    return tab === undefined ? [] : agentRoster(tab);
  }, [tabId, subagents, subagentRuns, bufferKeys]);

  // A failure counts as looked at once its view opened, or once the Agents
  // page showed it.
  const [seenFailures, setSeenFailures] = useState<ReadonlySet<string>>(new Set());
  const selected = useStore((s) => s.rpc[tabId]?.selectedSubagent ?? null);
  const agentsShown = onScreen && page === "agents";
  useEffect(() => {
    const seen = roster.filter(
      (agent) => agent.phase === "failed" && (agentsShown || agent.id === selected) && !seenFailures.has(agent.id),
    );
    if (seen.length > 0) setSeenFailures(new Set([...seenFailures, ...seen.map((agent) => agent.id)]));
  }, [roster, agentsShown, selected, seenFailures]);

  const rootRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  /** The row that opened the current page, by `data-card-row` name. */
  const openedFrom = useRef<string | null>(null);
  /** Where focus goes once the clicked page change has rendered. */
  const focusNext = useRef<"back" | "row" | null>(null);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body === null) return;
    // The sheet scrolls its own container around the body. An open side
    // question already placed its own scroll: child effects run first.
    if (openTopic === null) (sheet ? body.parentElement : body)!.scrollTop = 0;
    // Only a click inside the card moves focus; a page another surface opened
    // leaves it where the user is typing.
    const next = focusNext.current;
    focusNext.current = null;
    if (next === "back") body.querySelector<HTMLElement>("[data-card-back]")?.focus();
    if (next === "row") {
      const row = (name: string | null) =>
        name === null ? null : body.querySelector<HTMLElement>(`button[data-card-row="${name}"]`);
      (row(openedFrom.current) ?? body.querySelector<HTMLElement>("button"))?.focus();
    }
  }, [page, sheet, openTopic]);

  const openPage = (next: SessionCardPage, row: string): void => {
    if (next === page) return;
    openedFrom.current = row;
    focusNext.current = "back";
    setPage(tabId, next);
  };
  const goBack = (): void => {
    if (openTopic !== null) {
      openSideQuestion(tabId, null);
      return;
    }
    openedFrom.current ??= page;
    focusNext.current = "row";
    setPage(tabId, null);
  };
  const closeOverlay = sheet ? closeCompactSurface : popover ? closePopover : undefined;
  const openChanges = (): void => {
    // A popover would sit on top of the pane it just opened.
    closeOverlay?.();
    openDiffPane(tabId, { scope: "branch" });
  };
  const focusButton = (): void => document.querySelector<HTMLElement>(SESSION_CARD_BUTTON)?.focus();

  /** One Escape closes one layer: an open menu or branch list goes before the card. */
  const layerOpen = (): boolean =>
    document.querySelector(LAYER) !== null ||
    rootRef.current?.querySelector('[data-card-row="branch"] [aria-expanded="true"]') != null;

  useDismissal({
    open: popover && active && page === null,
    refs: rootRef,
    onClose: closePopover,
    onEscape: () => {
      if (!layerOpen()) closePopover();
    },
    restoreFocus: () => {
      if (!layerOpen()) focusButton();
    },
    exemptSelector: `${LAYER}, ${SESSION_CARD_BUTTON}, [role="alertdialog"]`,
  });

  if (!docked && !popover && !sheet) return null;

  const pageBody: Record<SessionCardPage, () => ReactNode> = {
    todos: () => <TodoPanel tabId={tabId} />,
    agents: () => <AgentsPage tabId={tabId} />,
    jobs: () => <JobsPane tabId={tabId} />,
    plans: () => <PlansPage tabId={tabId} />,
    localFiles: () => <LocalFilesPage tabId={tabId} onOpened={closeOverlay} />,
    btw: () => <SideQuestionsPane tabId={tabId} />,
    multiplayer: () => <NativeSharePanel target={{ kind: "tab", tabId }} surface="card" onJump={closeOverlay} />,
    session: () => <SessionDetailsPage tabId={tabId} onJump={closeOverlay} />,
    swarm: () => <SwarmPane tabId={tabId} onJump={closeOverlay} />,
  };

  const body =
    page === null ? (
      <CardHome
        tabId={tabId}
        onScreen={onScreen}
        compact={compact}
        pages={pages}
        roster={roster}
        seenFailures={seenFailures}
        onPage={openPage}
        onChanges={openChanges}
        onHide={() => {
          if (closeOverlay !== undefined) closeOverlay();
          else toggleSessionCard(tabId);
          focusButton();
        }}
        onJump={closeOverlay}
      />
    ) : (
      <>
        <header className="sticky top-0 z-10 flex items-center gap-1 border-b border-line bg-raised px-1.5 py-1">
          <button
            type="button"
            data-card-back=""
            aria-label={openTopic !== null ? "Back to all side questions" : "Back to the session card"}
            onClick={goBack}
            className="grid size-7 shrink-0 place-items-center rounded-md text-ink-dim transition-colors hover:bg-hover hover:text-ink"
          >
            <CardIcon name="back" />
          </button>
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">
            {openTopic !== null ? "Side question" : PAGE_TITLE[page]}
          </h2>
          {openTopic !== null && (
            <IconButton
              tone="rose"
              label={openTopicRunning ? "Stop the answer before deleting" : "Delete side question"}
              disabled={openTopicRunning}
              onClick={() => deleteSideQuestion(tabId, openTopic)}
            >
              <IconTrash />
            </IconButton>
          )}
          {!compact && layout.allowedMax > SESSION_CARD_MIN_WIDTH && (
            <IconButton
              label={layout.width >= layout.allowedMax ? "Narrow the session card" : "Widen the session card"}
              onClick={() =>
                setWidth(layout.width >= layout.allowedMax ? SESSION_CARD_MIN_WIDTH : SESSION_CARD_MAX_WIDTH)
              }
            >
              <CardIcon name="widen" />
            </IconButton>
          )}
          <CardMenu label="Go to page">
            {(pick) => (
              <>
                {pages.map((other) => (
                  <MenuItem
                    key={other}
                    glyph={<CardIcon name={other} />}
                    checked={other === page}
                    role="menuitemradio"
                    onSelect={() => pick(() => openPage(other, other))}
                  >
                    {PAGE_TITLE[other]}
                  </MenuItem>
                ))}
                {!chat && (
                  <MenuItem
                    glyph={<CardIcon name="changes" />}
                    onSelect={() => pick(openChanges)}
                  >
                    Changes
                  </MenuItem>
                )}
              </>
            )}
          </CardMenu>
          {popover && (
            <IconButton
              label="Close session card"
              onClick={() => {
                closePopover();
                focusButton();
              }}
            >
              <IconClose />
            </IconButton>
          )}
        </header>
        {pageBody[page]()}
      </>
    );

  if (compact) {
    return (
      <Sheet open placement="right" label="Session card" onClose={closeCompactSurface}>
        <div ref={bodyRef} data-card-body="parent">{body}</div>
      </Sheet>
    );
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    // The popover's main card dismisses through useDismissal. A page takes only
    // an Escape pressed inside it: portaled menus bubble here through React.
    if (event.key !== "Escape" || !popover || page === null || event.defaultPrevented) return;
    if (!event.currentTarget.contains(event.target as Node) || layerOpen()) return;
    event.preventDefault();
    closePopover();
    focusButton();
  };

  return (
    <section
      ref={rootRef}
      aria-label="Session card"
      data-session-card={popover ? "popover" : "docked"}
      onKeyDown={onKeyDown}
      style={{ width: layout.width }}
      className={cn(
        "absolute right-3 top-3 z-20 flex flex-col rounded-lg border",
        popover
          ? "animate-pop-down max-h-[calc(100%-1.5rem-var(--transcript-bottom-inset,0px))] border-line-strong bg-raised shadow-float"
          : "edge-lit max-h-[calc(100%-1.5rem)] border-line bg-raised",
      )}
    >
      <ResizeHandle
        label="Resize session card"
        edge="left"
        value={layout.width}
        min={Math.min(SESSION_CARD_MIN_WIDTH, layout.allowedMax)}
        max={layout.allowedMax}
        defaultValue={SESSION_CARD_DEFAULT_WIDTH}
        onPreview={onPreviewWidth}
        onCommit={(width) => {
          setWidth(width);
          onPreviewWidth(null);
        }}
      />
      <div
        ref={bodyRef}
        data-card-body="self"
        className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain rounded-lg"
      >
        {body}
      </div>
    </section>
  );
}
