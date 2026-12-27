import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { createMemoryStorage, resolveStorage } from "~/lib/storage";

import type { DecisionChoice } from "./decisionOptions";

/** Long enough to notice a wrong click, short enough to stay out of the way. */
export const DECISION_SEND_DELAY_MS = 3_000;
const MAX_REMEMBERED_MESSAGES = 100;
/** Forgetting one brings its thread's mark back in the sidebar, so these last longer. */
const MAX_DISMISSED_MESSAGES = 1_000;

export interface PendingDecisionSend {
  readonly text: string;
  readonly sendsAt: number;
}

interface DecisionSendState {
  /** By composer target. Kept outside the composer, so leaving the thread still sends the answer. */
  readonly pendingByTargetKey: Readonly<Record<string, PendingDecisionSend>>;
  readonly choicesByMessageId: Readonly<Record<string, Readonly<Record<number, DecisionChoice>>>>;
  readonly dismissedMessageIds: ReadonlyArray<string>;
}

export const useDecisionSendStore = create<DecisionSendState>()(
  persist(
    (): DecisionSendState => ({
      pendingByTargetKey: {},
      choicesByMessageId: {},
      dismissedMessageIds: [],
    }),
    {
      name: "t3code:dismissed-decisions:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window === "undefined" ? createMemoryStorage() : window.localStorage),
      ),
      partialize: ({ dismissedMessageIds }) => ({ dismissedMessageIds }),
      merge: (persisted, current) => {
        const saved = (persisted as { dismissedMessageIds?: unknown } | null)?.dismissedMessageIds;
        return {
          ...current,
          dismissedMessageIds: Array.isArray(saved)
            ? saved.filter((id): id is string => typeof id === "string")
            : [],
        };
      },
    },
  ),
);

const cancels = new Map<string, () => void>();

/** Stops the countdown and leaves the draft alone. Returns whether one was running. */
export function cancelDecisionSend(targetKey: string): boolean {
  const cancel = cancels.get(targetKey);
  cancel?.();
  return cancel !== undefined;
}

/**
 * Sends `text`, already in the target's draft, once the countdown ends. Any change to the draft
 * stops it: the user is finishing the answer by hand, or already sent it.
 */
export function scheduleDecisionSend(input: {
  readonly targetKey: string;
  readonly text: string;
  readonly readDraftText: () => string | null;
  readonly subscribeToDraft: (listener: () => void) => () => void;
  readonly send: () => void;
}): void {
  const { targetKey, text } = input;
  cancelDecisionSend(targetKey);
  const finish = () => {
    if (cancels.get(targetKey) !== finish) return false;
    cancels.delete(targetKey);
    clearTimeout(timer);
    unsubscribe();
    useDecisionSendStore.setState((state) => {
      const pendingByTargetKey = { ...state.pendingByTargetKey };
      delete pendingByTargetKey[targetKey];
      return { pendingByTargetKey };
    });
    return true;
  };
  const timer = setTimeout(() => {
    const unchanged = input.readDraftText() === text;
    if (finish() && unchanged) input.send();
  }, DECISION_SEND_DELAY_MS);
  cancels.set(targetKey, finish);
  const unsubscribe = input.subscribeToDraft(() => {
    if (input.readDraftText() !== text) finish();
  });
  useDecisionSendStore.setState((state) => ({
    pendingByTargetKey: {
      ...state.pendingByTargetKey,
      [targetKey]: { text, sendsAt: Date.now() + DECISION_SEND_DELAY_MS },
    },
  }));
}

/** Picks an answer; picking it again clears it. */
export function toggleDecisionChoice(
  messageId: string,
  questionIndex: number,
  choice: DecisionChoice,
): void {
  useDecisionSendStore.setState((state) => {
    const choices = { ...state.choicesByMessageId[messageId] };
    if (choices[questionIndex] === choice) delete choices[questionIndex];
    else choices[questionIndex] = choice;
    const others = Object.entries(state.choicesByMessageId).filter(([id]) => id !== messageId);
    return {
      choicesByMessageId: Object.fromEntries([
        ...others.slice(1 - MAX_REMEMBERED_MESSAGES),
        [messageId, choices],
      ]),
    };
  });
}

export function dismissDecisions(messageId: string): void {
  useDecisionSendStore.setState((state) => ({
    dismissedMessageIds: [...state.dismissedMessageIds, messageId].slice(-MAX_DISMISSED_MESSAGES),
  }));
}
