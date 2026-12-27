import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@t3tools/client-runtime/state/threads";
import type { EnvironmentThreadState } from "@t3tools/client-runtime/state/threads";
import type { ThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect } from "react";
import { create } from "zustand";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadStateAtom } from "~/state/threads";
import type { SidebarThreadSummary } from "~/types";

import { openDecisionPrompt } from "../chat/decisionOptions";
import { useDecisionSendStore } from "../chat/decisionSend";

/**
 * Which threads end in a decision the user has not answered. The thread list carries no message
 * text, so each listed thread that stopped is opened once, read and let go. Holding them all open
 * would multiply heap and server load.
 */

/** Threads read at the same time. */
const MAX_READS = 2;
const READ_TIMEOUT_MS = 15_000;
/** A thread that did not load is left alone this long before the next try. */
const RETRY_DELAY_MS = 60_000;

type DecisionThread = Pick<
  SidebarThreadSummary,
  "environmentId" | "id" | "latestUserMessageAt" | "runtime"
> & {
  readonly latestRun: Pick<
    NonNullable<SidebarThreadSummary["latestRun"]>,
    "runId" | "completedAt"
  > | null;
};

interface DecisionReading {
  /** The turn it was read at. A later turn makes it stale. */
  readonly turn: string;
  /** The reply that asks. Null when nothing is open. */
  readonly messageId: string | null;
}

export const useOpenDecisionStore = create<{
  readonly readings: Readonly<Record<string, DecisionReading>>;
}>(() => ({ readings: {} }));

export function decisionTurn(
  thread: Pick<DecisionThread, "latestRun" | "latestUserMessageAt">,
): string {
  const { latestRun } = thread;
  return [latestRun?.runId, latestRun?.completedAt, thread.latestUserMessageAt].join("|");
}

/** Matches when the composer offers the buttons: the thread stopped and nothing else is asked. */
export function canOfferDecision(
  thread: Pick<DecisionThread, "runtime">,
  status: ThreadListStatus,
): boolean {
  return status === "ready" || (status === "waiting" && thread.runtime?.status === "idle");
}

/** The open decision's reply, null for none, or undefined while the detail lags the list. */
export function readOpenDecision(
  state: Pick<EnvironmentThreadState, "data" | "status">,
  latestRun: DecisionThread["latestRun"],
): string | null | undefined {
  if (state.status === "deleted") return null;
  if (state.status !== "live" || Option.isNone(state.data)) return undefined;
  const { runs, visibleTurnItems } = state.data.value;
  if (latestRun !== null) {
    const run = runs.find((candidate) => candidate.id === latestRun.runId);
    if (run === undefined || (latestRun.completedAt !== null && run.completedAt === null)) {
      return undefined;
    }
  }
  const last = visibleTurnItems.findLast(({ item }) => item.type === "assistant_message")?.item;
  if (last?.type === "assistant_message" && last.streaming) return undefined;
  return openDecisionPrompt(visibleTurnItems)?.messageId ?? null;
}

interface DecisionRequest {
  readonly key: string;
  readonly turn: string;
  readonly ref: ScopedThreadRef;
  readonly latestRun: DecisionThread["latestRun"];
  /** Rows on screen that want the answer. */
  holders: number;
  /** Ends the read under way. */
  stop: (() => void) | null;
  retry: ReturnType<typeof setTimeout> | undefined;
}

type WatchThread = (
  ref: ScopedThreadRef,
  listener: (state: Pick<EnvironmentThreadState, "data" | "status">) => void,
) => () => void;

const watchThread: WatchThread = (ref, listener) =>
  appAtomRegistry.subscribe(
    environmentThreadStateAtom(ref.environmentId, ref.threadId),
    (result) => listener(AsyncResult.getOrElse(result, () => EMPTY_ENVIRONMENT_THREAD_STATE)),
    { immediate: true },
  );

/** Reads requested threads a few at a time, in the order the rows asked. */
export function createDecisionReader(watch: WatchThread) {
  const requests = new Map<string, DecisionRequest>();

  const pump = () => {
    let reading = 0;
    for (const request of requests.values()) if (request.stop !== null) reading += 1;
    for (const request of requests.values()) {
      if (reading >= MAX_READS) return;
      if (request.stop !== null || request.retry !== undefined) continue;
      reading += 1;
      start(request);
    }
  };

  const start = (request: DecisionRequest) => {
    const id = `${request.key}|${request.turn}`;
    let release: (() => void) | null = null;
    let stopped = false;
    const stop = () => {
      stopped = true;
      clearTimeout(timer);
      release?.();
      request.stop = null;
    };
    const timer = setTimeout(() => {
      stop();
      request.retry = setTimeout(() => {
        request.retry = undefined;
        pump();
      }, RETRY_DELAY_MS);
      pump();
    }, READ_TIMEOUT_MS);
    request.stop = stop;
    release = watch(request.ref, (state) => {
      if (stopped) return;
      const messageId = readOpenDecision(state, request.latestRun);
      if (messageId === undefined) return;
      requests.delete(id);
      stop();
      useOpenDecisionStore.setState(({ readings }) => ({
        readings: { ...readings, [request.key]: { turn: request.turn, messageId } },
      }));
      // The answer can arrive inside `watch`, before there is anything to release.
      queueMicrotask(pump);
    });
    if (stopped) release();
  };

  /** Asks for a thread's decision until released. */
  return (thread: Omit<DecisionThread, "runtime">): (() => void) => {
    const ref = { environmentId: thread.environmentId, threadId: thread.id };
    const key = scopedThreadKey(ref);
    const turn = decisionTurn(thread);
    if (useOpenDecisionStore.getState().readings[key]?.turn === turn) return () => {};
    const id = `${key}|${turn}`;
    const request = requests.get(id) ?? {
      key,
      turn,
      ref,
      latestRun: thread.latestRun,
      holders: 0,
      stop: null,
      retry: undefined,
    };
    request.holders += 1;
    requests.set(id, request);
    pump();
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      request.holders -= 1;
      if (request.holders > 0 || requests.get(id) !== request) return;
      requests.delete(id);
      clearTimeout(request.retry);
      request.stop?.();
      pump();
    };
  };
}

const requestDecision = createDecisionReader(watchThread);

/** Whether the thread waits on the user's decision, as last read. */
export function hasOpenDecision(
  thread: DecisionThread,
  status: ThreadListStatus,
  readings: Readonly<Record<string, DecisionReading>>,
  dismissedMessageIds: ReadonlyArray<string>,
): boolean {
  if (!canOfferDecision(thread, status)) return false;
  const reading =
    readings[scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id })];
  return (
    reading !== undefined &&
    reading.messageId !== null &&
    reading.turn === decisionTurn(thread) &&
    !dismissedMessageIds.includes(reading.messageId)
  );
}

/** Keeps the thread's decision read while mounted. Rendered for the threads of a folded group. */
export function OpenDecisionWatch(props: { thread: DecisionThread; status: ThreadListStatus }) {
  useDecisionWatch(props.thread, canOfferDecision(props.thread, props.status));
  return null;
}

function useDecisionWatch(thread: DecisionThread, wanted: boolean) {
  const { environmentId, id, latestUserMessageAt } = thread;
  const runId = thread.latestRun?.runId ?? null;
  const completedAt = thread.latestRun?.completedAt ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds a place in the shared reading queue while the thread is listed
  useEffect(
    () =>
      wanted
        ? requestDecision({
            environmentId,
            id,
            latestRun: runId === null ? null : { runId, completedAt },
            latestUserMessageAt,
          })
        : undefined,
    [wanted, environmentId, id, runId, completedAt, latestUserMessageAt],
  );
}

/** Whether the thread waits on the user's decision. Reads it when `watch` is set. */
export function useOpenDecision(
  thread: DecisionThread,
  status: ThreadListStatus,
  watch: boolean,
): boolean {
  useDecisionWatch(thread, watch && canOfferDecision(thread, status));
  const dismissedMessageIds = useDecisionSendStore((state) => state.dismissedMessageIds);
  return useOpenDecisionStore((state) =>
    hasOpenDecision(thread, status, state.readings, dismissedMessageIds),
  );
}
