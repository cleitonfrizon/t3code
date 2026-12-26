import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  cancelDecisionSend,
  DECISION_SEND_DELAY_MS,
  scheduleDecisionSend,
  toggleDecisionChoice,
  useDecisionSendStore,
} from "./decisionSend";

function harness(targetKey = "thread") {
  let draft: string | null = "Pode seguir";
  const listeners = new Set<() => void>();
  const send = vi.fn();
  scheduleDecisionSend({
    targetKey,
    text: "Pode seguir",
    readDraftText: () => draft,
    subscribeToDraft: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send,
  });
  return {
    send,
    listeners,
    edit: (next: string | null) => {
      draft = next;
      for (const listener of listeners) listener();
    },
  };
}

const pending = (targetKey = "thread") =>
  useDecisionSendStore.getState().pendingByTargetKey[targetKey];

describe("scheduleDecisionSend", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cancelDecisionSend("thread");
    vi.useRealTimers();
  });

  it("sends once after the countdown", () => {
    const { send, listeners } = harness();
    expect(pending()?.text).toBe("Pode seguir");
    vi.advanceTimersByTime(DECISION_SEND_DELAY_MS - 1);
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(send).toHaveBeenCalledOnce();
    expect(pending()).toBeUndefined();
    expect(listeners.size).toBe(0);
  });

  it("does not send once undone", () => {
    const { send } = harness();
    expect(cancelDecisionSend("thread")).toBe(true);
    expect(cancelDecisionSend("thread")).toBe(false);
    vi.advanceTimersByTime(DECISION_SEND_DELAY_MS);
    expect(send).not.toHaveBeenCalled();
  });

  it("does not send a draft the user changed or already sent", () => {
    const { send, edit } = harness();
    edit("Pode seguir, mas só amanhã");
    expect(pending()).toBeUndefined();
    edit("Pode seguir");
    vi.advanceTimersByTime(DECISION_SEND_DELAY_MS);
    expect(send).not.toHaveBeenCalled();
  });

  it("replaces a countdown on the same thread and keeps other threads apart", () => {
    const first = harness();
    const other = harness("other");
    const second = harness();
    vi.advanceTimersByTime(DECISION_SEND_DELAY_MS);
    expect(first.send).not.toHaveBeenCalled();
    expect(second.send).toHaveBeenCalledOnce();
    expect(other.send).toHaveBeenCalledOnce();
  });
});

it("toggles an answer", () => {
  toggleDecisionChoice("message", 0, 1);
  toggleDecisionChoice("message", 1, "declined");
  toggleDecisionChoice("message", 0, 1);
  expect(useDecisionSendStore.getState().choicesByMessageId.message).toEqual({ 1: "declined" });
});
