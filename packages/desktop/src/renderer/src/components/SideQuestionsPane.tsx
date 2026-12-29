import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import {
  formatBtwInjectText,
  splitBtwInject,
  type BtwImage,
  type BtwTopic,
  type BtwTurnStatus,
} from "@omp-ui/core/side-questions";
import { relativeTime } from "../lib/format";
import { cn } from "../lib/cn";
import { supportsBtwInject } from "../lib/btw-inject";
import { NATIVE_BTW_MIN_OMP, supportsNativeBtw } from "../lib/native-btw";
import { useStore } from "../store";
import { EMPTY_SIDE_QUESTIONS_UI } from "../store/slices/side-questions";
import { openImageViewer } from "./ImageViewer";
import { Markdown } from "./Markdown";
import { Button, Empty, IconButton, IconTrash } from "./ui";

/**
 * The Side questions page (issue #682, native since #775): the `/btw`
 * exchanges asked against this session's context, none of which enter the
 * transcript. It shows either the topic list or one topic as a conversation,
 * over one ask box that serves both (#1987). omp's native `btw` commands and
 * the `btw_delta`/`btw_record` frames build the snapshot; this page asks,
 * stops, deletes and displays. A file slash command whose frontmatter sets
 * `side: true` opens here too, titled by the command as typed (#955), and
 * turns show their attached images. Below the native-command version floor it
 * renders itself unavailable and dispatches nothing. On omp ≥ 18.16 an answer
 * may draft a steering prompt inside an `<inject>` block: the page frames it,
 * and on the topic's latest completed turn it offers one send per answer
 * (issue #1029).
 */

const STATUS_TEXT: Record<BtwTurnStatus, string> = {
  running: "Answering…",
  complete: "Answered",
  cancelled: "Stopped",
  error: "Failed",
  interrupted: "Interrupted",
};

const STATUS_CLASS: Record<BtwTurnStatus, string> = {
  running: "text-copper",
  complete: "",
  cancelled: "text-ink-dim",
  error: "text-rose",
  interrupted: "text-ink-dim",
};

const ANSWER_CLASS = "text-sm leading-relaxed text-ink-mid";
/** The ask box grows to this many px, then scrolls. */
const ASK_BOX_MAX_HEIGHT = 140;
/** Clears the card's sticky header; also how near the end still counts as at the end. */
const SCROLL_MARGIN = 40;

/** The element that scrolls the page; SessionCard owns it. */
function cardScroller(el: HTMLElement | null): HTMLElement | null {
  const body = el?.closest<HTMLElement>("[data-card-body]") ?? null;
  return body?.dataset.cardBody === "parent" ? body.parentElement : body;
}

function TurnImages({ images }: { images: readonly BtwImage[] }) {
  const viewerImages = useMemo(
    () =>
      images.map((im, n) => ({
        src: `data:${im.mimeType};base64,${im.data}`,
        mimeType: im.mimeType,
        label: `Attached image ${n + 1}`,
      })),
    [images],
  );
  return (
    <div className="flex flex-wrap gap-1.5">
      {images.map((image, i) => (
        <button
          // Index-keyed deliberately: a turn's image list is fixed once
          // recorded, and the base64 payload is far too long a key.
          key={i}
          type="button"
          className="block cursor-zoom-in rounded border-0 p-0"
          title={`${image.mimeType} — image ${i + 1} of ${images.length}`}
          aria-label={`Enlarge image ${i + 1}`}
          onClick={() => openImageViewer(viewerImages, i)}
        >
          <img
            src={`data:${image.mimeType};base64,${image.data}`}
            alt={`Attached image ${i + 1}`}
            className="max-h-24 rounded border border-line-strong bg-sunken object-contain"
          />
        </button>
      ))}
    </div>
  );
}

/**
 * The framed display of one answer's `<inject>` block (issue #1029). The
 * store mark drives the label row so remounts keep the sent state; a failed
 * send returns the block to pending with a local retry notice. Only the
 * latest completed turn is sendable (`sendable`); running/earlier turns show
 * the block alone, plus any mark it already carries.
 */
function InjectBlock({
  tabId,
  turnKey,
  text,
  sendable,
}: {
  tabId: string;
  turnKey: string | undefined;
  text: string;
  sendable: boolean;
}) {
  const mark = useStore((s) =>
    turnKey === undefined ? undefined : s.sideQuestionInjects[tabId]?.[turnKey],
  );
  const injectSideQuestion = useStore((s) => s.injectSideQuestion);
  const [failed, setFailed] = useState(false);
  const send = (): void => {
    if (turnKey === undefined) return;
    setFailed(false);
    void injectSideQuestion(tabId, turnKey, text).then((ok) => {
      if (ok) return;
      // A refusal is a failure only when no other send left its mark.
      if (useStore.getState().sideQuestionInjects[tabId]?.[turnKey] === undefined)
        setFailed(true);
    });
  };
  return (
    <div
      className={cn(
        "space-y-1.5 rounded-r-md border border-l-[3px] border-line bg-surface px-2.5 py-2",
        mark === "injected" ? "border-l-signal-dim" : "border-l-iris-dim",
      )}
    >
      <p className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-ink-mid">{text}</p>
      {mark === "injected" ? (
        <span className="block text-xs text-signal">{`\u2197 Sent to main`}</span>
      ) : mark === "sending" ? (
        <Button size="xs" variant="outline" disabled>
          Sending…
        </Button>
      ) : (
        sendable &&
        text !== "" && (
          <Button size="xs" variant="outline" onClick={send} title="Alt+I">
            Send as steer
          </Button>
        )
      )}
      {failed && (
        <p role="alert" className="text-xs text-rose">
          The steering prompt was not sent — try again.
        </p>
      )}
    </div>
  );
}

/** Where an answer renders, and whether its `<inject>` block may be sent. */
interface AnswerContext {
  tabId: string;
  /** The 18.16 gate: off, every answer is plain Markdown as before. */
  injectGate: boolean;
  /**
   * Server-parsed steering prompt from `btw_record.inject` (omp ≥ 19.4.3,
   * issue #1578). When present on a completed turn, it is authoritative for
   * both the displayed railed block text and the payload sent to the main
   * session — even if omp strips `<inject>` tags from `answer` in a future
   * version or reformats the block.
   */
  frameInject?: string;
  /** True while the turn streams: an unclosed block still shows railed. */
  running: boolean;
  turnKey: string | undefined;
  sendable: boolean;
}

/**
 * One answer as prose around its `<inject>` block (issue #1029, #1578). An
 * unclosed block is only ever a railed display while the turn runs — once the
 * answer is finished, upstream leaves it plain text, and so do we. When a
 * completed turn carries a server-parsed `frameInject` (omp ≥ 19.4.3), we
 * trust it directly: if `answer` still contains `<inject>` tags (19.4.3
 * streams `answer` verbatim), we split prose around them and render/send
 * `frameInject`; if `answer` carries no closed block (e.g. server-stripped),
 * we render `answer` as prose followed by the railed `frameInject` block.
 */
function renderAnswer(answer: string, ctx: AnswerContext): ReactNode {
  const parts = ctx.injectGate ? splitBtwInject(answer) : undefined;
  const structured = ctx.injectGate && !ctx.running ? ctx.frameInject : undefined;
  if (structured !== undefined) {
    if (parts !== undefined && parts.closed) {
      const before = parts.before.trim() !== "";
      const after = parts.after.trim() !== "";
      return (
        <>
          {before && <Markdown text={parts.before} className={ANSWER_CLASS} streaming={ctx.running} />}
          <InjectBlock tabId={ctx.tabId} turnKey={ctx.turnKey} text={structured} sendable={ctx.sendable} />
          {after && <Markdown text={parts.after} className={ANSWER_CLASS} streaming={ctx.running} />}
        </>
      );
    }
    return (
      <>
        {answer.trim() !== "" && <Markdown text={answer} className={ANSWER_CLASS} streaming={ctx.running} />}
        <InjectBlock tabId={ctx.tabId} turnKey={ctx.turnKey} text={structured} sendable={ctx.sendable} />
      </>
    );
  }
  if (parts === undefined || (!parts.closed && !ctx.running)) {
    return <Markdown text={answer} className={ANSWER_CLASS} streaming={ctx.running} />;
  }
  const before = parts.before.trim() !== "";
  const after = parts.after.trim() !== "";
  return (
    <>
      {before && <Markdown text={parts.before} className={ANSWER_CLASS} streaming={ctx.running} />}
      <InjectBlock
        tabId={ctx.tabId}
        turnKey={ctx.turnKey}
        text={formatBtwInjectText(parts.inject)}
        sendable={ctx.sendable && parts.closed}
      />
      {after && <Markdown text={parts.after} className={ANSWER_CLASS} streaming={ctx.running} />}
    </>
  );
}

/** The latest answer as one plain line for the topic list. */
function answerPreview(answer: string): string {
  const parts = splitBtwInject(answer);
  const prose = parts?.closed === true ? `${parts.before} ${parts.after}` : answer;
  return prose.slice(0, 240).replace(/`|\*\*/g, "").replace(/\s+/g, " ").trim();
}

function TopicList({
  tabId,
  topics,
  titles,
  runningId,
  onOpen,
}: {
  tabId: string;
  topics: readonly BtwTopic[];
  titles: Readonly<Record<string, string>>;
  runningId: string | undefined;
  onOpen: (topicId: string) => void;
}) {
  const deleteSideQuestion = useStore((s) => s.deleteSideQuestion);
  return (
    <div>
      {topics.map((topic) => {
        const running = topic.id === runningId;
        const preview = answerPreview(topic.answer);
        return (
          <div
            key={topic.id}
            className="group flex items-start border-b border-line-soft pr-1.5 last:border-b-0 hover:bg-hover"
          >
            <button
              type="button"
              data-side-question={topic.id}
              onClick={() => onOpen(topic.id)}
              className="flex min-w-0 flex-1 flex-col gap-0.5 px-3 py-2 text-left"
            >
              <span className="line-clamp-2 break-words text-sm font-medium text-ink">
                {titles[topic.id] ?? topic.question}
              </span>
              {preview !== "" && <span className="w-full truncate text-xs text-ink-dim">{preview}</span>}
              <span className="flex flex-wrap items-center gap-x-2 text-xs text-ink-faint">
                {topic.status !== "complete" && (
                  <span className={STATUS_CLASS[topic.status]}>{STATUS_TEXT[topic.status]}</span>
                )}
                <span>{relativeTime(new Date(topic.updatedAt).toISOString())}</span>
                {topic.turns.length > 1 && <span>{`${topic.turns.length} questions`}</span>}
              </span>
            </button>
            <IconButton
              tone="rose"
              label={running ? "Stop the answer before deleting" : "Delete side question"}
              disabled={running}
              onClick={() => deleteSideQuestion(tabId, topic.id)}
              className="mt-1.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 any-pointer-coarse:opacity-100"
            >
              <IconTrash />
            </IconButton>
          </div>
        );
      })}
    </div>
  );
}

function TopicView({
  tabId,
  topic,
  title,
  injectGate,
  askDisabled,
}: {
  tabId: string;
  topic: BtwTopic;
  title: string | undefined;
  injectGate: boolean;
  askDisabled: boolean;
}) {
  const askSideQuestion = useStore((s) => s.askSideQuestion);
  const rootRef = useRef<HTMLDivElement>(null);
  const latestRef = useRef<HTMLDivElement>(null);
  const atEnd = useRef(false);
  /** Turns already placed on screen; 0 until the first layout. */
  const placedTurns = useRef(0);
  const last = topic.turns.length - 1;

  useEffect(() => {
    const scroller = cardScroller(rootRef.current);
    if (scroller === null) return;
    let top = scroller.scrollTop;
    const track = (): void => {
      const near = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < SCROLL_MARGIN;
      // Content that grew since our own scroll also leaves the end far away;
      // only moving up means the reader left it.
      if (near) atEnd.current = true;
      else if (scroller.scrollTop < top) atEnd.current = false;
      top = scroller.scrollTop;
    };
    track();
    scroller.addEventListener("scroll", track, { passive: true });
    return () => scroller.removeEventListener("scroll", track);
  }, []);

  useLayoutEffect(() => {
    const scroller = cardScroller(rootRef.current);
    const placed = placedTurns.current;
    placedTurns.current = topic.turns.length;
    if (scroller === null) return;
    if (placed === 0 && topic.status !== "running") {
      // Open on the latest question, just under the card's sticky header.
      scroller.scrollTop +=
        latestRef.current!.getBoundingClientRect().top - scroller.getBoundingClientRect().top - SCROLL_MARGIN;
      return;
    }
    // A new turn always shows; a growing answer follows only a reader at the end.
    if (placed < topic.turns.length || atEnd.current) {
      scroller.scrollTop = scroller.scrollHeight;
      // The scroll event lands a frame later, when more text may have arrived.
      atEnd.current = true;
    }
  }, [topic]);

  return (
    <div ref={rootRef} className="relative space-y-4 px-3 py-2.5">
      <p aria-live="polite" className="sr-only">
        {STATUS_TEXT[topic.status]}
      </p>
      {topic.turns.map((turn, index) => (
        <div key={index} ref={index === last ? latestRef : undefined} className="space-y-1.5">
          <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-sm font-semibold text-ink">
            {title !== undefined && turn.question === topic.question ? title : turn.question}
          </p>
          {turn.images !== undefined && turn.images.length > 0 && <TurnImages images={turn.images} />}
          {(turn.answer !== "" || (injectGate && turn.inject !== undefined)) &&
            renderAnswer(turn.answer, {
              tabId,
              injectGate,
              frameInject: turn.inject,
              running: turn.status === "running",
              // Matches upstream getBtwTurnKey; only the latest completed
              // turn gets the send (issue #1029).
              turnKey: `${topic.id}:${index}`,
              sendable: index === last && turn.status === "complete",
            })}
          {turn.status === "running" && turn.answer === "" && (
            <p className="text-sm text-ink-faint">Answering…</p>
          )}
          {turn.error !== undefined && (
            <p role="alert" className="break-words text-xs text-rose">
              {turn.error}
            </p>
          )}
          {turn.status !== "running" && turn.status !== "complete" && (
            <div className="flex items-center gap-2 text-xs">
              {turn.error === undefined && (
                <span className={STATUS_CLASS[turn.status]}>{STATUS_TEXT[turn.status]}</span>
              )}
              {/* omp has no retry command: the question goes out again as a follow-up. */}
              {index === last && (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={askDisabled}
                  onClick={() => void askSideQuestion(tabId, turn.question, topic.id)}
                >
                  Ask again
                </Button>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function UndoRow({ onUndo, focused }: { onUndo: () => void; focused: RefObject<boolean> }) {
  return (
    <div
      role="status"
      data-side-question-undo=""
      onFocus={() => {
        focused.current = true;
      }}
      onBlur={(event) => {
        // Switching windows blurs the button but keeps it the active element.
        focused.current = document.activeElement === event.target;
      }}
      className="flex items-center gap-2 border-b border-line-soft px-3 py-1.5 text-xs text-ink-mid"
    >
      <span className="min-w-0 flex-1">Side question deleted</span>
      <Button size="xs" variant="outline" onClick={onUndo}>
        Undo
      </Button>
    </div>
  );
}

function AskBox({
  tabId,
  topicId,
  running,
  disabled,
  inputRef,
}: {
  tabId: string;
  topicId: string | null;
  running: boolean;
  disabled: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const key = topicId ?? "";
  const draft = useStore((s) => s.sideQuestionsUi[tabId]?.drafts[key] ?? "");
  const setDraft = useStore((s) => s.setSideQuestionDraft);
  const askSideQuestion = useStore((s) => s.askSideQuestion);
  const cancelSideQuestion = useStore((s) => s.cancelSideQuestion);
  const sending = useRef(false);
  const label = topicId === null ? "Ask a side question…" : "Ask a follow-up…";

  useLayoutEffect(() => {
    const input = inputRef.current;
    if (input === null) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, ASK_BOX_MAX_HEIGHT)}px`;
  }, [draft, inputRef]);

  const submit = async (): Promise<void> => {
    if (disabled || sending.current || draft.trim() === "") return;
    sending.current = true;
    try {
      const sent = await askSideQuestion(tabId, draft, topicId ?? undefined);
      // A refused question stays, and so does anything typed since.
      if (sent && useStore.getState().sideQuestionsUi[tabId]?.drafts[key] === draft)
        setDraft(tabId, key, "");
    } finally {
      sending.current = false;
    }
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      className="flex items-end gap-1.5 px-3 py-2"
    >
      <div className="flex min-w-0 flex-1 rounded-md border border-line bg-surface focus-within:border-ink-mid">
        <textarea
          ref={inputRef}
          rows={1}
          value={draft}
          onChange={(event) => setDraft(tabId, key, event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void submit();
          }}
          placeholder={label}
          aria-label={label}
          disabled={disabled}
          data-focus-ring="none"
          className="min-w-0 flex-1 resize-none bg-transparent px-2 py-1 text-sm text-ink placeholder:text-ink-faint disabled:opacity-50"
        />
      </div>
      {running ? (
        <Button variant="outline" tone="rose" onClick={() => void cancelSideQuestion(tabId)}>
          Stop
        </Button>
      ) : (
        <Button type="submit" variant="outline" disabled={disabled || draft.trim() === ""}>
          Ask
        </Button>
      )}
    </form>
  );
}

export function SideQuestionsPane({ tabId }: { tabId: string }) {
  const snapshot = useStore((s) => s.rpc[tabId]?.sideQuestions) ?? null;
  const ui = useStore((s) => s.sideQuestionsUi[tabId]) ?? EMPTY_SIDE_QUESTIONS_UI;
  const native = useStore((s) =>
    supportsNativeBtw(s.rpc[tabId]?.capabilities?.ompVersion ?? null),
  );
  const injectGate = useStore((s) =>
    supportsBtwInject(s.rpc[tabId]?.capabilities?.ompVersion ?? null),
  );
  const refreshSideQuestions = useStore((s) => s.refreshSideQuestions);
  const openSideQuestion = useStore((s) => s.openSideQuestion);
  const undoDeleteSideQuestion = useStore((s) => s.undoDeleteSideQuestion);
  const titles = useStore((s) => s.sideQuestionTitles);
  const rootRef = useRef<HTMLDivElement>(null);
  const askRef = useRef<HTMLTextAreaElement>(null);

  // Opening the pane re-reads the history files: topics from before a
  // hibernation, or written by omp's own TUI, appear without a new question.
  useEffect(() => {
    if (native) void refreshSideQuestions(tabId);
  }, [tabId, native, refreshSideQuestions]);

  const topics = snapshot?.topics ?? [];
  const active = snapshot?.active ?? null;
  const unavailable = !native || (snapshot !== null && !snapshot.available);
  const open = topics.find((topic) => topic.id === ui.topicId);
  const openId = open?.id;

  // Only actions taken on this page move focus: a topic opened from the
  // composer, or an Undo already pending on mount, leaves it where it is.
  const focusBack = useRef(false);
  useLayoutEffect(() => {
    if (!focusBack.current) return;
    focusBack.current = false;
    rootRef.current
      ?.closest("[data-card-body]")
      ?.querySelector<HTMLElement>("[data-card-back]")
      ?.focus({ preventScroll: true });
  }, [openId]);

  const shownUndo = useRef(ui.undo);
  /** The topic whose Undo was just pressed. */
  const restored = useRef<string | null>(null);
  /** Undo holds focus; still true just after its row was removed, as React mutes that blur. */
  const undoFocused = useRef(false);
  useLayoutEffect(() => {
    const previous = shownUndo.current;
    shownUndo.current = ui.undo;
    if (ui.undo === previous) return;
    if (ui.undo !== null) {
      rootRef.current
        ?.querySelector<HTMLElement>("[data-side-question-undo] button")
        ?.focus({ preventScroll: true });
      return;
    }
    const id = restored.current;
    const hadFocus = undoFocused.current;
    restored.current = null;
    undoFocused.current = false;
    if (id === null) {
      if (hadFocus) askRef.current?.focus({ preventScroll: true });
      return;
    }
    const row = [...(rootRef.current?.querySelectorAll<HTMLElement>("[data-side-question]") ?? [])].find(
      (el) => el.dataset.sideQuestion === id,
    );
    (row ?? askRef.current)?.focus();
  }, [ui.undo]);

  return (
    <div ref={rootRef}>
      {unavailable && (
        <div className="px-3 pt-2.5">
          <p role="status" className="rounded-md border border-line bg-raised px-2 py-1.5 text-xs text-ink-mid">
            {/* A runtime-reported reason outranks everything; with the version
                gate closed the message names the required version, otherwise
                the generic line. */}
            {snapshot?.unavailableReason ??
              (native
                ? "This omp cannot answer side questions natively."
                : `this omp has no side questions — update omp to ${NATIVE_BTW_MIN_OMP} or later`)}
          </p>
        </div>
      )}
      {open !== undefined ? (
        <TopicView
          key={open.id}
          tabId={tabId}
          topic={open}
          title={titles[open.id]}
          injectGate={injectGate}
          askDisabled={active !== null || unavailable}
        />
      ) : topics.length > 0 ? (
        <TopicList
          tabId={tabId}
          topics={topics}
          titles={titles}
          runningId={active?.topicId}
          onOpen={(topicId) => {
            focusBack.current = true;
            openSideQuestion(tabId, topicId);
          }}
        />
      ) : (
        !unavailable && (
          <Empty
            title="No side questions yet"
            hint="Ask one below or type /btw followed by your question. Answers never enter the transcript."
          />
        )
      )}
      <div className="sticky bottom-0 z-10 border-t border-line bg-raised">
        {ui.undo !== null && (
          <UndoRow
            onUndo={() => {
              restored.current = ui.undo?.topic.id ?? null;
              undoDeleteSideQuestion(tabId);
            }}
            focused={undoFocused}
          />
        )}
        {snapshot?.busy !== undefined && (
          <p role="status" className="px-3 pt-2 text-xs text-copper">
            {snapshot.busy}
          </p>
        )}
        <AskBox
          tabId={tabId}
          topicId={openId ?? null}
          running={active !== null}
          disabled={unavailable}
          inputRef={askRef}
        />
      </div>
    </div>
  );
}
