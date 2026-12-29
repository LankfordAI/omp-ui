// Side questions (`/btw`) in a native tab (issue #775): what the composer's
// `/btw` line dispatches and what the Side questions rail pane calls. omp ≥
// 18.6.3 owns the run and the `btw-history/` files natively (upstream #14110);
// every verb here is a quiet native command whose truth arrives as the
// `btw_delta`/`btw_record` frames frame-reduction applies — never the ack — so
// the transcript gets no row and the busy sweep no strobe (the goal/tree
// precedent, issue #680). Below the version floor the pane shows itself
// unavailable and nothing is dispatched. omp has no delete command, so a
// deleted topic is hidden here first and its files are removed by the
// session's host once Undo expires. A `side: true` file slash command
// (issue #955) is rendered by the side-commands bridge through a hidden prompt,
// then asked through the same native `btw`, titled by the typed command.
import {
  BTW_QUESTION_CHAR_LIMIT,
  applyBtwRecord,
  btwSnapshotFromRecords,
  type BtwSnapshot,
  parseBtwRecord,
} from "@omp-ui/core/side-questions";
import {
  SIDE_COMMANDS_COMMAND,
  type SideCommandFailure,
  type SideCommandsSnapshot,
  sideCommandRenderMessage,
  sideCommandTitle,
} from "@omp-ui/core/side-commands";
import { backend } from "../../backend";
import { supportsNativeBtwInject } from "../../lib/btw-inject";
import { field } from "../../lib/fields";
import { NATIVE_BTW_MIN_OMP, supportsNativeBtw } from "../../lib/native-btw";
import { randomId } from "../../lib/random-id";
import {
  loadSideQuestionTitles,
  rememberSideQuestionTitle,
} from "../../lib/side-question-titles";
import { isNewerSnapshot } from "../snapshot-acceptance";
import type { SideQuestionsUi, UiStore } from "../types";
import type { GetState, SetState, StoreMachinery } from "./shared";
import { respData } from "./shared";

export const ASIDE_STALE_TURNS = 4;
export const ASIDE_STALE_MS = 2 * 60_000;

/** How long a deleted topic can be restored before its files are removed. */
export const SIDE_QUESTION_UNDO_MS = 8000;
export const EMPTY_SIDE_QUESTIONS_UI: SideQuestionsUi = { topicId: null, drafts: {}, undo: null };

export type SideQuestionsSlice = Pick<
  UiStore,
  | "runSideQuestionCommand"
  | "submitSideQuestionDraft"
  | "askSideQuestion"
  | "cancelSideQuestion"
  | "refreshSideQuestions"
  | "sideQuestionTitles"
  | "sideQuestionInjects"
  | "injectSideQuestion"
  | "runSideCommand"
  | "refreshSideCommands"
  | "settleAsideCardsOnRunEnd"
  | "toggleAsideFold"
  | "retireHeldAside"
  | "noteMainTurnEndForAsides"
  | "sendAsideSteer"
  | "sideQuestionsUi"
  | "openSideQuestion"
  | "setSideQuestionDraft"
  | "deleteSideQuestion"
  | "undoDeleteSideQuestion"
>;

/** Whole native commands ride quiet dispatch: allowed while booting, no command row. */
const QUIET = { allowDuringBoot: true, quiet: true } as const;

/** A refusal line the pane shows until the next snapshot-producing publish replaces it. */
export function refuseSideQuestion(
  tabId: string,
  busy: string,
  get: GetState,
  m: StoreMachinery,
): void {
  const current = get().rpc[tabId]?.sideQuestions;
  const next: BtwSnapshot = {
    available: current?.available ?? true,
    ...(current?.unavailableReason !== undefined
      ? { unavailableReason: current.unavailableReason }
      : {}),
    busy,
    active: current?.active ?? null,
    topics: current?.topics ?? [],
    publishedAt: current?.publishedAt ?? 0,
  };
  m.patchRpc(tabId, { sideQuestions: next });
}

/** The pane's busy line for a side command the bridge could not turn into a question. */
function sideCommandFailureText(
  reason: SideCommandFailure,
  message: string | null,
  title: string,
): string {
  switch (reason) {
    case "too-long":
      return `That side question is too long (limit ${BTW_QUESTION_CHAR_LIMIT} characters).`;
    case "empty":
      return `${title} expanded to an empty question.`;
    case "not-side":
      return `${title} is no longer a side command. Send it again to run it as a prompt.`;
    case "render-failed":
      return `${title} could not be expanded: ${message ?? ""}`;
  }
}

/**
 * The one acceptance rule for a side-commands snapshot (issue #955), under the
 * same `isNewerSnapshot` revision/processKey rule as vibe snapshots. A render
 * result addressed to this tab's pending request becomes the native `btw`
 * question, titled by the typed command, or the pane's refusal line.
 */
export function acceptSideCommandsSnapshot(
  tabId: string,
  snapshot: SideCommandsSnapshot,
  get: GetState,
  m: StoreMachinery,
): void {
  if (!isNewerSnapshot(get().rpc[tabId]?.sideCommands ?? null, snapshot))
    return;
  m.patchRpc(tabId, { sideCommands: snapshot });
  const result = snapshot.result;
  if (result === null) return;
  const requests = m.runtime(tabId).sideCommandRequests;
  const title = requests.get(result.requestId);
  if (title === undefined) return; // another client's request, or a re-arm republish
  requests.delete(result.requestId);
  if (result.ok) {
    void get().askSideQuestion(tabId, result.question, undefined, title);
    return;
  }
  refuseSideQuestion(
    tabId,
    sideCommandFailureText(result.reason, result.message, title),
    get,
    m,
  );
}

export function createSideQuestionsSlice(
  set: SetState,
  get: GetState,
  m: StoreMachinery,
): SideQuestionsSlice {
  /** Ids get_btw_history must not bring back: omp answers from a cache during a run. */
  const deleted = new Map<string, Set<string>>();
  const undoTimers = new Map<string, ReturnType<typeof setTimeout>>();

  const uiOf = (tabId: string): SideQuestionsUi =>
    get().sideQuestionsUi[tabId] ?? EMPTY_SIDE_QUESTIONS_UI;
  const patchUi = (tabId: string, patch: Partial<SideQuestionsUi>): void =>
    set({ sideQuestionsUi: { ...get().sideQuestionsUi, [tabId]: { ...uiOf(tabId), ...patch } } });

  const openSideQuestion = (tabId: string, topicId: string | null): void =>
    patchUi(tabId, { topicId });

  const setSideQuestionDraft = (tabId: string, key: string, text: string): void =>
    patchUi(tabId, { drafts: { ...uiOf(tabId).drafts, [key]: text } });

  const finishDeletion = (tabId: string): void => {
    clearTimeout(undoTimers.get(tabId));
    undoTimers.delete(tabId);
    const undo = uiOf(tabId).undo;
    if (undo === null) return;
    patchUi(tabId, { undo: null });
    const id = undo.topic.id;
    // Back in the snapshot: another client asked a follow-up, so keep it.
    if (get().rpc[tabId]?.sideQuestions?.topics.some((t) => t.id === id)) {
      deleted.get(tabId)?.delete(id);
      return;
    }
    void (async () => {
      if (await backend.deleteSideQuestion(tabId, id).catch(() => false)) return;
      deleted.get(tabId)?.delete(id);
      if (get().rpc[tabId] === undefined) return;
      await refreshSideQuestions(tabId);
      if (get().rpc[tabId]?.sideQuestions?.topics.some((t) => t.id === id))
        refuseSideQuestion(tabId, "That side question could not be deleted.", get, m);
    })();
  };

  const deleteSideQuestion = (tabId: string, topicId: string): void => {
    finishDeletion(tabId);
    const side = get().rpc[tabId]?.sideQuestions;
    const topic = side?.topics.find((t) => t.id === topicId);
    if (side == null || topic === undefined || side.active?.topicId === topicId) return;
    deleted.set(tabId, (deleted.get(tabId) ?? new Set()).add(topicId));
    m.patchRpc(tabId, {
      sideQuestions: { ...side, topics: side.topics.filter((t) => t.id !== topicId) },
    });
    const reopen = uiOf(tabId).topicId === topicId;
    patchUi(tabId, { undo: { topic, reopen }, ...(reopen ? { topicId: null } : {}) });
    undoTimers.set(
      tabId,
      setTimeout(() => {
        // The tab was dropped during Undo: nothing was removed, so if it comes
        // back its history must show the topic again.
        if (uiOf(tabId).undo === null) deleted.get(tabId)?.delete(topicId);
        finishDeletion(tabId);
      }, SIDE_QUESTION_UNDO_MS),
    );
  };

  const undoDeleteSideQuestion = (tabId: string): void => {
    const undo = uiOf(tabId).undo;
    if (undo === null) return;
    clearTimeout(undoTimers.get(tabId));
    undoTimers.delete(tabId);
    deleted.get(tabId)?.delete(undo.topic.id);
    patchUi(tabId, { undo: null, ...(undo.reopen ? { topicId: undo.topic.id } : {}) });
    const side = get().rpc[tabId]?.sideQuestions;
    if (side == null) {
      void refreshSideQuestions(tabId);
      return;
    }
    if (side.topics.some((t) => t.id === undo.topic.id)) return;
    m.patchRpc(tabId, {
      sideQuestions: {
        ...side,
        topics: [...side.topics, undo.topic].sort((a, b) => b.updatedAt - a.updatedAt),
      },
    });
  };

  const askSideQuestion = async (
    tabId: string,
    question: string,
    topicId?: string,
    title?: string,
    opts?: { aside?: boolean },
  ): Promise<boolean> => {
    const text = question.trim();
    if (text === "") return false;
    if (text.length > BTW_QUESTION_CHAR_LIMIT) {
      refuseSideQuestion(
        tabId,
        `That side question is too long (limit ${BTW_QUESTION_CHAR_LIMIT} characters).`,
        get,
        m,
      );
      return false;
    }
    // An omp below the native-command floor cannot answer: silence here, the
    // pane renders the unavailable line. Checked before the busy rule so an
    // unsupported omp never sees a false refusal.
    const ompVersion = get().rpc[tabId]?.capabilities?.ompVersion ?? null;
    if (!supportsNativeBtw(ompVersion))
      return false;
    // One at a time, no queue: refused locally for instant feedback; omp
    // enforces the same rule as the truth (its refusal surfaces as sendFailed).
    if (get().rpc[tabId]?.sideQuestions?.active != null) {
      refuseSideQuestion(tabId, "A side question is still running — wait for it or stop it.", get, m);
      return false;
    }
    // omp ≥ 19.4.3 (upstream #21389, issue #1578): pass `inject: true` so omp
    // enables steering-prompt drafting and emits the parsed prompt in the
    // completed `btw_record` frame's `inject` field. Older binaries do not
    // accept the option and stay on the client-side `splitBtwInject` path.
    const isAside = opts?.aside === true;
    const asideCardId = isAside ? `aside-${randomId()}` : null;
    if (isAside && asideCardId !== null) {
      const tab = get().rpc[tabId];
      const existing = (tab?.asideCards ?? []).map((c) =>
        !c.parked && c.status !== "running"
          ? { ...c, parked: true, folded: c.userExpanded ? c.folded : true }
          : c,
      );
      const afterItemId = tab?.items.at(-1)?.id ?? null;
      m.patchRpc(tabId, {
        asideCards: [
          ...existing,
          {
            id: asideCardId,
            recordId: topicId ?? null,
            turnIndex: 0,
            question: text,
            answer: "",
            injectText: null,
            status: "running",
            delivery: "pending",
            afterItemId,
            parked: false,
            folded: false,
            userExpanded: false,
            settledAtMs: null,
            mainTurnsSinceSettled: 0,
          },
        ],
      });
    }
    const nativeInject = supportsNativeBtwInject(ompVersion);
    const resp = await m.runCommand(
      tabId,
      {
        type: "btw",
        question: text,
        ...(topicId !== undefined ? { recordId: topicId } : {}),
        ...(nativeInject || isAside ? { inject: true } : {}),
      },
      QUIET,
    );
    if (resp === null) {
      if (asideCardId !== null) {
        const cards = get().rpc[tabId]?.asideCards ?? [];
        m.patchRpc(tabId, { asideCards: cards.filter((c) => c.id !== asideCardId) });
      }
      refuseSideQuestion(tabId, "The side question could not be sent to the session.", get, m);
      return false;
    }
    // The response record may be absent or malformed — then do nothing local;
    // the btw_record/btw_delta frames carry the truth.
    const parsed = parseBtwRecord(
      JSON.stringify(field(respData(resp), "record") ?? null),
    );
    if (parsed !== null) {
      // A side command's topic is titled by what the user typed: rpc strips
      // omp's own title (issue #955). Follow-ups keep the topic's title.
      if (title !== undefined && topicId === undefined) {
        set({ sideQuestionTitles: rememberSideQuestionTitle(parsed.id, title) });
      }
      const turnIndex = parsed.followUps?.length ?? 0;
      const cards = get().rpc[tabId]?.asideCards;
      const patchedCards =
        asideCardId !== null && cards !== undefined
          ? cards.map((card) =>
              card.id === asideCardId
                ? { ...card, recordId: parsed.id, turnIndex }
                : card,
            )
          : undefined;
      m.patchRpc(tabId, {
        sideQuestions: applyBtwRecord(
          get().rpc[tabId]?.sideQuestions ?? null,
          parsed,
        ),
        ...(patchedCards !== undefined ? { asideCards: patchedCards } : {}),
      });
      // An aside answers in the transcript; it must not move the page.
      if (!isAside) patchUi(tabId, { topicId: parsed.id });
    }
    // The ack arrived: omp owns the run (frames carry its truth from here).
    return true;
  };

  const cancelSideQuestion = async (tabId: string): Promise<void> => {
    const resp = await m.runCommand(tabId, { type: "btw_cancel" }, QUIET);
    if (resp === null) {
      refuseSideQuestion(tabId, "The side question could not be sent to the session.", get, m);
      return;
    }
    // The turn finished before the cancel landed: omp says nothing was
    // cancelled, so the final record may already exist unseen — refresh heals.
    if (field(respData(resp), "cancelled") === false)
      void refreshSideQuestions(tabId);
  };

  const refreshSideQuestions = async (tabId: string): Promise<void> => {
    if (
      !supportsNativeBtw(get().rpc[tabId]?.capabilities?.ompVersion ?? null)
    )
      return;
    const resp = await m.runCommand(tabId, { type: "get_btw_history" }, QUIET);
    if (resp === null) {
      refuseSideQuestion(tabId, "The side question could not be sent to the session.", get, m);
      return;
    }
    const records = field(respData(resp), "records");
    if (!Array.isArray(records)) return;
    const previous = get().rpc[tabId]?.sideQuestions ?? null;
    const next = btwSnapshotFromRecords(records, Date.now(), previous);
    const gone = deleted.get(tabId);
    m.patchRpc(tabId, {
      sideQuestions:
        gone === undefined || gone.size === 0
          ? next
          : {
              ...next,
              // A deleted topic that runs, or that a live frame already brought
              // back, was continued by another client.
              topics: next.topics.filter(
                (t) =>
                  !gone.has(t.id) ||
                  next.active?.topicId === t.id ||
                  previous?.topics.some((p) => p.id === t.id) === true,
              ),
            },
    });
  };
  const runSideQuestionCommand = async (
    tabId: string,
    line: string,
  ): Promise<void> => {
    const question = line.trim().replace(/^\/btw\b/, "").trim();
    // The page is the surface: no transcript row for either form, and the
    // page opens first so the answer streams into a visible card.
    get().openSessionCard(tabId, "btw");
    if (question === "") {
      openSideQuestion(tabId, null);
      await refreshSideQuestions(tabId);
      return;
    }
    await askSideQuestion(tabId, question);
  };

  /**
   * The composer's `?` draft (issue #1233): the same native `/btw` route the
   * slash command takes, reported so the composer can keep a refused draft —
   * text and attachments alike — exactly where it was. A bare `?` (empty
   * question) is no-op silence: nothing goes out, matching both omp v19 (the
   * falsy shortcut question falls through as ordinary text; here the composer
   * itself treats the bare sigil as ordinary text too) and `/btw`'s empty-question
   * rule. The one refusal this route adds over `askSideQuestion` is the version
   * racing the render: when capabilities flipped below the native floor between
   * keystroke and Enter, the composer saw the chip, so the pane says why instead
   * of eating the draft in silence.
   */
  const submitSideQuestionDraft = async (
    tabId: string,
    question: string,
  ): Promise<boolean> => {
    if (question.trim() === "") return false;
    get().openSessionCard(tabId, "btw");
    if (
      !supportsNativeBtw(get().rpc[tabId]?.capabilities?.ompVersion ?? null)
    ) {
      refuseSideQuestion(
        tabId,
        `this omp has no side questions — update omp to ${NATIVE_BTW_MIN_OMP} or later`,
        get,
        m,
      );
      return false;
    }
    return askSideQuestion(tabId, question);
  };

  const refreshSideCommands = async (tabId: string): Promise<void> => {
    await m.runBridgeCommand(tabId, SIDE_COMMANDS_COMMAND, "", QUIET);
  };

  const runSideCommand = async (
    tabId: string,
    name: string,
    args: string,
  ): Promise<void> => {
    // The page is the surface, opened first like /btw (issue #775).
    get().openSessionCard(tabId, "btw");
    if (args.length > BTW_QUESTION_CHAR_LIMIT) {
      refuseSideQuestion(
        tabId,
        `That side question is too long (limit ${BTW_QUESTION_CHAR_LIMIT} characters).`,
        get,
        m,
      );
      return;
    }
    if (
      !supportsNativeBtw(get().rpc[tabId]?.capabilities?.ompVersion ?? null)
    )
      return;
    if (get().rpc[tabId]?.sideQuestions?.active != null) {
      refuseSideQuestion(tabId, "A side question is still running — wait for it or stop it.", get, m);
      return;
    }
    const requestId = randomId();
    const requests = m.runtime(tabId).sideCommandRequests;
    requests.set(requestId, sideCommandTitle(name, args));
    const resp = await m.runCommand(
      tabId,
      {
        type: "prompt",
        message: sideCommandRenderMessage({ requestId, name, args }),
      },
      QUIET,
    );
    // The result rides the bridge's status frame, which omp sends before this ack.
    if (resp === null && requests.delete(requestId)) {
      refuseSideQuestion(tabId, "The side question could not be sent to the session.", get, m);
    }
  };

  /**
   * Send one `<inject>` block's text to the tab's main session (issue #1029).
   * Upstream BtwController `#inject` semantics: admitted = sent, and a drop
   * or refusal before the ack returns the block to pending. omp has no rpc
   * send verb (verified against v18.16.0 rpc-btw.ts), so the client composes
   * the prompt itself: steer while the tab runs, otherwise a new turn, and
   * `sendPrompt` always emits the `prompt` frame with `streamingBehavior`
   * like Composer does (omp ignores it while idle). One mark per answer is
   * omp-ui state only — the once-per-answer rule lives here.
   */
  const injectSideQuestion = async (
    tabId: string,
    turnKey: string,
    text: string,
  ): Promise<boolean> => {
    // Once per answer: a sent or in-flight block dispatches nothing more.
    if (get().sideQuestionInjects[tabId]?.[turnKey] !== undefined) return false;
    if (text.trim() === "") return false;
    const setMark = (mark: "sending" | "injected" | null): void => {
      const next: Record<string, "sending" | "injected"> = {
        ...get().sideQuestionInjects[tabId],
      };
      if (mark === null) delete next[turnKey];
      else next[turnKey] = mark;
      set({
        sideQuestionInjects: { ...get().sideQuestionInjects, [tabId]: next },
      });
    };
    setMark("sending");
    const running = get().rpc[tabId]?.status === "running";
    const ok = await get().sendPrompt(tabId, text, running ? "steer" : "prompt");
    if (ok) {
      setMark("injected");
      return true;
    }
    // Refused or rejected before the ack: back to pending, retry allowed.
    setMark(null);
    return false;
  };

  /**
   * When the main run reaches a terminal `agent_end` while an aside card is
   * still running (not yet injected), cancel the side turn and hand the
   * user's original message verbatim to main (matching upstream `#handBack`, #1828).
   */
  const toggleAsideFold = (tabId: string, cardId?: string): void => {
    const cards = get().rpc[tabId]?.asideCards;
    if (cards === undefined || cards.length === 0) return;
    let targetIdx = -1;
    if (cardId !== undefined) {
      targetIdx = cards.findIndex((c) => c.id === cardId);
    } else {
      for (let i = cards.length - 1; i >= 0; i--) {
        if (!cards[i]!.parked) {
          targetIdx = i;
          break;
        }
      }
      if (targetIdx === -1) targetIdx = cards.length - 1;
    }
    if (targetIdx === -1) return;
    m.patchRpc(tabId, {
      asideCards: cards.map((c, idx) => {
        if (idx !== targetIdx) return c;
        const nextFolded = !c.folded;
        return {
          ...c,
          folded: nextFolded,
          userExpanded: !nextFolded,
          parked: nextFolded ? true : c.parked,
        };
      }),
    });
  };

  const retireHeldAside = (tabId: string): void => {
    const cards = get().rpc[tabId]?.asideCards;
    if (cards === undefined || cards.length === 0) return;
    let changed = false;
    const next = cards.map((c) => {
      if (c.parked || c.status === "running") return c;
      changed = true;
      return { ...c, parked: true, folded: c.userExpanded ? c.folded : true };
    });
    if (changed) m.patchRpc(tabId, { asideCards: next });
  };

  const noteMainTurnEndForAsides = (
    tabId: string,
    info: { hasToolCalls: boolean; hasText: boolean; aborted: boolean },
  ): void => {
    if (info.aborted) return;
    const cards = get().rpc[tabId]?.asideCards;
    if (cards === undefined || cards.length === 0) return;
    if (!info.hasToolCalls && info.hasText) {
      retireHeldAside(tabId);
      return;
    }
    const now = Date.now();
    let changed = false;
    const next = cards.map((c) => {
      if (c.parked || c.status === "running" || c.userExpanded || c.settledAtMs === null) return c;
      const turns = c.mainTurnsSinceSettled + 1;
      changed = true;
      if (turns >= ASIDE_STALE_TURNS && now - c.settledAtMs >= ASIDE_STALE_MS) {
        return { ...c, mainTurnsSinceSettled: turns, parked: true, folded: true };
      }
      return { ...c, mainTurnsSinceSettled: turns };
    });
    if (changed) m.patchRpc(tabId, { asideCards: next });
  };

  const sendAsideSteer = async (tabId: string, cardId: string): Promise<boolean> => {
    const cards = get().rpc[tabId]?.asideCards;
    const card = cards?.find((c) => c.id === cardId);
    if (
      card === undefined ||
      card.injectText === null ||
      card.injectText.trim() === "" ||
      card.delivery === "sent" ||
      card.delivery === "sending"
    ) {
      return false;
    }
    const turnKey = `${card.recordId ?? card.id}:${card.turnIndex}`;
    m.patchRpc(tabId, {
      asideCards: (get().rpc[tabId]?.asideCards ?? []).map((c) =>
        c.id === cardId ? { ...c, delivery: "sending" } : c,
      ),
    });
    const ok = await injectSideQuestion(tabId, turnKey, card.injectText);
    m.patchRpc(tabId, {
      asideCards: (get().rpc[tabId]?.asideCards ?? []).map((c) =>
        c.id === cardId ? { ...c, delivery: ok ? "sent" : "failed" } : c,
      ),
    });
    return ok;
  };

  const settleAsideCardsOnRunEnd = async (tabId: string): Promise<void> => {
    const cards = get().rpc[tabId]?.asideCards;
    if (cards === undefined || cards.length === 0) return;
    const pending = cards.filter(
      (c) => c.status === "running" && c.delivery === "pending" && c.handBack === undefined,
    );
    const pendingIds = new Set(pending.map((c) => c.id));
    const now = Date.now();
    m.patchRpc(tabId, {
      asideCards: cards.map((c) => {
        if (pendingIds.has(c.id)) {
          return {
            ...c,
            status: "cancelled",
            delivery: "sending",
            handBack: "agent",
            settledAtMs: c.settledAtMs ?? now,
          };
        }
        if (!c.parked && c.delivery !== "sending" && c.delivery !== "failed") {
          return { ...c, parked: true, folded: c.userExpanded ? c.folded : true };
        }
        return c;
      }),
    });
    if (pending.length === 0) return;
    await cancelSideQuestion(tabId).catch(() => {});
    for (const card of pending) {
      const ok = await get().sendPrompt(tabId, card.question, "prompt");
      const current = get().rpc[tabId]?.asideCards ?? [];
      m.patchRpc(tabId, {
        asideCards: current.map((c) =>
          c.id === card.id ? { ...c, delivery: ok ? "sent" : "failed" } : c,
        ),
      });
    }
  };

  return {
    sideQuestionTitles: loadSideQuestionTitles(),
    sideQuestionInjects: {},
    sideQuestionsUi: {},
    openSideQuestion,
    setSideQuestionDraft,
    deleteSideQuestion,
    undoDeleteSideQuestion,
    runSideQuestionCommand,
    submitSideQuestionDraft,
    askSideQuestion,
    cancelSideQuestion,
    refreshSideQuestions,
    injectSideQuestion,
    runSideCommand,
    refreshSideCommands,
    settleAsideCardsOnRunEnd,
    toggleAsideFold,
    retireHeldAside,
    noteMainTurnEndForAsides,
    sendAsideSteer,
  };
}
