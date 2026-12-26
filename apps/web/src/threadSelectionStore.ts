import { create } from "zustand";

export interface ThreadSelectionState {
  selectedThreadKeys: ReadonlySet<string>;
  anchorThreadKey: string | null;
}

interface ThreadSelectionStore extends ThreadSelectionState {
  /** The open thread looks selected, so a new selection starts from it. */
  toggleThread: (threadKey: string, openThreadKey?: string | null) => void;
  /** Requires ordered scoped thread keys from the same project. */
  rangeSelectTo: (
    threadKey: string,
    orderedThreadKeys: readonly string[],
    openThreadKey?: string | null,
  ) => void;
  /** Selects all of a group's threads, or deselects them when all are selected. */
  toggleThreadGroup: (groupThreadKeys: readonly string[]) => void;
  /** Extends the selection from its anchor over all of a group's threads. */
  rangeSelectToThreadGroup: (
    groupThreadKeys: readonly string[],
    orderedThreadKeys: readonly string[],
    openThreadKey?: string | null,
  ) => void;
  clearSelection: () => void;
  removeFromSelection: (threadKeys: readonly string[]) => void;
  hasSelection: () => boolean;
}

const EMPTY_SET = new Set<string>();

export function getThreadKeysToDeselectAfterDelete(
  selectedThreadKeys: readonly string[],
  deletedThreadKeys: ReadonlySet<string>,
  hasThread: (threadKey: string) => boolean,
): string[] {
  return selectedThreadKeys.filter((key) => deletedThreadKeys.has(key) || !hasThread(key));
}

export const useThreadSelectionStore = create<ThreadSelectionStore>((set, get) => ({
  selectedThreadKeys: EMPTY_SET,
  anchorThreadKey: null,

  toggleThread: (threadKey, openThreadKey = null) => {
    set((state) => {
      const next = new Set(state.selectedThreadKeys);
      if (next.size === 0 && openThreadKey !== null && openThreadKey !== threadKey) {
        next.add(openThreadKey);
        next.add(threadKey);
      } else if (next.has(threadKey)) {
        next.delete(threadKey);
      } else {
        next.add(threadKey);
      }
      const keptAnchor = state.anchorThreadKey === threadKey ? null : state.anchorThreadKey;
      return {
        selectedThreadKeys: next,
        anchorThreadKey: next.has(threadKey) ? threadKey : keptAnchor,
      };
    });
  },

  rangeSelectTo: (threadKey, orderedThreadKeys, openThreadKey = null) => {
    set((state) => {
      const anchor = state.selectedThreadKeys.size === 0 ? openThreadKey : state.anchorThreadKey;
      if (anchor === null) {
        const next = new Set(state.selectedThreadKeys);
        next.add(threadKey);
        return { selectedThreadKeys: next, anchorThreadKey: threadKey };
      }

      const anchorIndex = orderedThreadKeys.indexOf(anchor);
      const targetIndex = orderedThreadKeys.indexOf(threadKey);
      if (anchorIndex === -1 || targetIndex === -1) {
        const next = new Set(state.selectedThreadKeys);
        next.add(threadKey);
        return { selectedThreadKeys: next, anchorThreadKey: threadKey };
      }

      const start = Math.min(anchorIndex, targetIndex);
      const end = Math.max(anchorIndex, targetIndex);
      const next = new Set(state.selectedThreadKeys);
      for (let i = start; i <= end; i++) {
        const key = orderedThreadKeys[i];
        if (key !== undefined) {
          next.add(key);
        }
      }
      return { selectedThreadKeys: next, anchorThreadKey: anchor };
    });
  },

  toggleThreadGroup: (groupThreadKeys) => {
    set((state) => {
      const next = new Set(state.selectedThreadKeys);
      if (groupThreadKeys.every((key) => next.has(key))) {
        for (const key of groupThreadKeys) next.delete(key);
        const anchorLeft =
          state.anchorThreadKey !== null && groupThreadKeys.includes(state.anchorThreadKey);
        return {
          selectedThreadKeys: next,
          anchorThreadKey: anchorLeft ? null : state.anchorThreadKey,
        };
      }
      for (const key of groupThreadKeys) next.add(key);
      return { selectedThreadKeys: next, anchorThreadKey: groupThreadKeys[0] ?? null };
    });
  },

  rangeSelectToThreadGroup: (groupThreadKeys, orderedThreadKeys, openThreadKey = null) => {
    set((state) => {
      const next = new Set([...state.selectedThreadKeys, ...groupThreadKeys]);
      const anchor = state.selectedThreadKeys.size === 0 ? openThreadKey : state.anchorThreadKey;
      const anchorIndex = anchor === null ? -1 : orderedThreadKeys.indexOf(anchor);
      const groupIndexes = groupThreadKeys
        .map((key) => orderedThreadKeys.indexOf(key))
        .filter((index) => index !== -1);
      if (anchorIndex === -1 || groupIndexes.length === 0) {
        return { selectedThreadKeys: next, anchorThreadKey: groupThreadKeys[0] ?? null };
      }
      const start = Math.min(anchorIndex, ...groupIndexes);
      const end = Math.max(anchorIndex, ...groupIndexes);
      for (const key of orderedThreadKeys.slice(start, end + 1)) next.add(key);
      return { selectedThreadKeys: next, anchorThreadKey: anchor };
    });
  },

  clearSelection: () => {
    const state = get();
    if (state.selectedThreadKeys.size === 0 && state.anchorThreadKey === null) return;
    set({ selectedThreadKeys: EMPTY_SET, anchorThreadKey: null });
  },

  removeFromSelection: (threadKeys) => {
    set((state) => {
      const toRemove = new Set(threadKeys);
      let changed = false;
      const next = new Set<string>();
      for (const key of state.selectedThreadKeys) {
        if (toRemove.has(key)) {
          changed = true;
        } else {
          next.add(key);
        }
      }
      if (!changed) return state;
      const newAnchor =
        state.anchorThreadKey !== null && toRemove.has(state.anchorThreadKey)
          ? null
          : state.anchorThreadKey;
      return { selectedThreadKeys: next, anchorThreadKey: newAnchor };
    });
  },

  hasSelection: () => get().selectedThreadKeys.size > 0,
}));
