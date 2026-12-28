import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { createMemoryStorage, resolveStorage } from "~/lib/storage";

import type { DecisionChoice } from "./decisionOptions";

const MAX_REMEMBERED_MESSAGES = 100;
/** Forgetting one brings its thread's mark back in the sidebar, so these last longer. */
const MAX_DISMISSED_MESSAGES = 1_000;

interface DecisionSendState {
  readonly choicesByMessageId: Readonly<Record<string, Readonly<Record<number, DecisionChoice>>>>;
  readonly dismissedMessageIds: ReadonlyArray<string>;
}

export const useDecisionSendStore = create<DecisionSendState>()(
  persist(
    (): DecisionSendState => ({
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
