import type { EnvironmentThreadState } from "@t3tools/client-runtime/state/threads";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  canOfferDecision,
  createDecisionReader,
  decisionTurn,
  hasOpenDecision,
  readOpenDecision,
  useOpenDecisionStore,
} from "./openDecisions";

type State = Pick<EnvironmentThreadState, "data" | "status">;
type Thread = Parameters<typeof hasOpenDecision>[0];

const DECISION = `**Decisões que aguardam você:**\n1. "Pode publicar" (recomendada)\n2. "Deixa para depois"`;
const environmentId = EnvironmentId.make("local");

const thread = (id: string, turn = 1) =>
  ({
    environmentId,
    id: ThreadId.make(id),
    latestRun: { runId: `run-${turn}`, completedAt: `2026-12-27T10:0${turn}:00.000Z` },
    latestUserMessageAt: `2026-12-27T09:0${turn}:00.000Z`,
    runtime: null,
  }) as unknown as Thread;

const detail = (
  input: {
    text?: string;
    streaming?: boolean;
    turn?: number;
    finished?: boolean;
    status?: string;
  } = {},
) =>
  ({
    status: input.status ?? "live",
    data: Option.some({
      runs: [{ id: `run-${input.turn ?? 1}`, completedAt: input.finished === false ? null : {} }],
      visibleTurnItems: [
        { item: { type: "user_message", messageId: "ask" } },
        {
          item: {
            type: "assistant_message",
            messageId: "reply",
            text: input.text ?? DECISION,
            streaming: input.streaming ?? false,
          },
        },
      ],
    }),
  }) as unknown as State;

describe("readOpenDecision", () => {
  const { latestRun } = thread("a");

  it("finds the reply that asks", () => {
    expect(readOpenDecision(detail(), latestRun)).toBe("reply");
    expect(readOpenDecision(detail({ text: "Pronto." }), latestRun)).toBeNull();
  });

  it("waits until the detail holds the turn the list reports", () => {
    expect(readOpenDecision(detail({ status: "cached" }), latestRun)).toBeUndefined();
    expect(readOpenDecision(detail({ streaming: true }), latestRun)).toBeUndefined();
    expect(readOpenDecision(detail({ finished: false }), latestRun)).toBeUndefined();
    expect(readOpenDecision(detail({ turn: 2 }), latestRun)).toBeUndefined();
  });
});

describe("canOfferDecision", () => {
  it("covers a stopped thread, also with background work pending", () => {
    const idle = { runtime: { status: "idle" } } as unknown as Thread;
    const running = { runtime: { status: "running" } } as unknown as Thread;
    expect(canOfferDecision(thread("a"), "ready")).toBe(true);
    expect(canOfferDecision(idle, "waiting")).toBe(true);
    expect(canOfferDecision(running, "waiting")).toBe(false);
    expect(canOfferDecision(running, "working")).toBe(false);
    expect(canOfferDecision(idle, "input")).toBe(false);
  });
});

describe("hasOpenDecision", () => {
  const readings = { "local:a": { turn: decisionTurn(thread("a")), messageId: "reply" } };

  it("ends with an answer, a new turn or a dismissal", () => {
    expect(hasOpenDecision(thread("a"), "ready", readings, [])).toBe(true);
    expect(hasOpenDecision(thread("a"), "working", readings, [])).toBe(false);
    expect(hasOpenDecision(thread("a", 2), "ready", readings, [])).toBe(false);
    expect(hasOpenDecision(thread("a"), "ready", readings, ["reply"])).toBe(false);
    expect(hasOpenDecision(thread("b"), "ready", readings, [])).toBe(false);
  });
});

describe("createDecisionReader", () => {
  const open = new Map<string, (state: State) => void>();
  const order: string[] = [];
  const read = () =>
    createDecisionReader((ref, listener) => {
      order.push(ref.threadId);
      open.set(ref.threadId, listener);
      return () => open.delete(ref.threadId);
    });
  const reading = (id: string) => useOpenDecisionStore.getState().readings[`local:${id}`];

  beforeEach(() => {
    vi.useFakeTimers();
    useOpenDecisionStore.setState({ readings: {} });
    open.clear();
    order.length = 0;
  });
  afterEach(() => vi.useRealTimers());

  it("reads two threads at a time and lets each go", async () => {
    const request = read();
    for (const id of ["a", "b", "c"]) request(thread(id));
    expect([...open.keys()]).toEqual(["a", "b"]);
    open.get("a")!(detail({ status: "cached" }));
    expect(open.has("a")).toBe(true);
    open.get("a")!(detail());
    await Promise.resolve();
    expect([...open.keys()]).toEqual(["b", "c"]);
    expect(reading("a")?.messageId).toBe("reply");
  });

  it("reads a turn once, and again after the next", async () => {
    const request = read();
    request(thread("a"));
    request(thread("a"));
    open.get("a")!(detail());
    await Promise.resolve();
    request(thread("a"));
    expect(order).toEqual(["a"]);
    request(thread("a", 2));
    expect(order).toEqual(["a", "a"]);
  });

  it("releases a thread whose detail was already there", async () => {
    const release = vi.fn();
    const request = createDecisionReader((_ref, listener) => {
      listener(detail());
      return release;
    });
    for (const id of ["a", "b", "c"]) request(thread(id));
    await vi.advanceTimersByTimeAsync(0);
    expect(release).toHaveBeenCalledTimes(3);
    expect(reading("c")?.messageId).toBe("reply");
  });

  it("drops a thread no row wants anymore", () => {
    const request = read();
    const first = request(thread("a"));
    const second = request(thread("a"));
    first();
    first();
    expect(open.has("a")).toBe(true);
    second();
    expect(open.has("a")).toBe(false);
  });

  it("moves past a thread that does not load, and tries it again later", async () => {
    const request = read();
    for (const id of ["a", "b", "c"]) request(thread(id));
    await vi.advanceTimersByTimeAsync(15_000);
    expect([...open.keys()]).toEqual(["c"]);
    open.get("c")!(detail());
    await vi.advanceTimersByTimeAsync(60_000);
    expect([...open.keys()]).toEqual(["a", "b"]);
    open.get("a")!(detail());
    expect(reading("a")?.messageId).toBe("reply");
  });
});
