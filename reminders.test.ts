import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BoardView } from "./reminder-rules";
import { registerReminders } from "./reminders";

beforeEach(() => vi.setSystemTime(new Date("2026-01-02T00:00:00Z")));
afterEach(() => vi.useRealTimers());

const thread = {
  id: "thr_fixture",
  archivedAt: null,
  parentThreadId: "thr_parent",
};
const reply = "T1 is done.\nCan I install now?";
const board: BoardView = {
  touchedAt: null,
  items: [{ id: "T1", kind: "todo", status: "open" }],
};
function turn(
  status = "completed",
  input = "Please look at Jetty.",
  originPluginId?: string,
  seq = 1,
) {
  const scope = { kind: "turn", turnId: `turn-${seq}` };
  const time = Date.now();
  return [
    {
      seq: seq + 4,
      type: "turn/completed" as const,
      scope,
      createdAt: time,
      data: { status },
    },
    {
      seq: seq + 3,
      type: "item/completed" as const,
      scope,
      data: { item: { type: "agentMessage", text: reply } },
    },
    {
      seq: seq + 2,
      type: "turn/input/accepted" as const,
      scope,
      data: { clientRequestId: `request-${seq}` },
    },
    {
      seq: seq + 1,
      type: "turn/started" as const,
      scope,
      createdAt: time,
      data: {},
    },
    {
      seq,
      createdAt: time,
      type: "client/turn/requested" as const,
      scope: { kind: "thread" },
      data: {
        requestId: `request-${seq}`,
        originPluginId,
        input: [{ type: "text", text: input }],
      },
    },
  ];
}
async function host() {
  const events = new Map<
    string,
    (payload: {
      thread: typeof thread;
      lastAssistantText?: string;
    }) => Promise<void>
  >();
  const history = vi.fn(async () => turn());
  const list = vi.fn(
    async (query: {
      types: string[];
      limit: string;
      afterSeq?: string;
      beforeSeq?: string;
    }) =>
      (await history())
        .filter(
          (row) =>
            query.types.includes(row.type) &&
            row.seq > Number(query.afterSeq ?? 0) &&
            row.seq < Number(query.beforeSeq ?? Infinity),
        )
        .sort((a, b) => b.seq - a.seq)
        .slice(0, Number(query.limit)),
  );
  const send = vi.fn(async () => {});
  const read = vi.fn(async () => board);
  const warn = vi.fn();
  const bb = {
    events: { on: (name: string, handler: never) => events.set(name, handler) },
    sdk: { threads: { events: { list }, send } },
    log: { warn },
  } as unknown as BbPluginApi;
  const reload = () => registerReminders(bb, read);
  reload();
  const active = (value = thread) =>
    events.get("thread.active")?.({ thread: value });
  const idle = (value = thread, text = reply) =>
    events.get("thread.idle")?.({ thread: value, lastAssistantText: text });
  return { list, history, send, read, warn, reload, active, idle };
}

it("claims one idle before any await, for a completed subthread", async () => {
  const p = await host();
  await p.active();
  await Promise.all([p.idle(), p.idle()]);
  expect(p.send).toHaveBeenCalledTimes(1);
  await p.active();
  await p.idle();
  expect(p.send).toHaveBeenCalledTimes(1);
});
it("works after reload without mistaking a reminder answer for another reply", async () => {
  const p = await host();
  p.reload();
  await p.active();
  p.history.mockResolvedValue(
    turn("completed", "[board reminder] Finish?", "bbi-board-reminder"),
  );
  await p.idle();
  await p.active();
  await p.idle(thread, "board: nothing to record");
  expect(p.send).not.toHaveBeenCalled();
});
it.each(["failed", "interrupted"])("ignores a %s turn", async (status) => {
  const p = await host();
  await p.active();
  p.history.mockResolvedValue(turn(status));
  await p.idle();
  expect(p.send).not.toHaveBeenCalled();
});
it("ignores archived threads, missing starts and incomplete history", async () => {
  const p = await host();
  await p.idle();
  await p.active({ ...thread, archivedAt: 1 } as unknown as typeof thread);
  await p.idle({ ...thread, archivedAt: 1 } as unknown as typeof thread);
  await p.active();
  p.history.mockResolvedValue(turn().slice(0, 4));
  await p.idle();
  expect(p.send).not.toHaveBeenCalled();
});
it("skips a board touched in the turn", async () => {
  const p = await host();
  await p.active();
  p.read.mockResolvedValue({ ...board, touchedAt: new Date().toISOString() });
  await p.idle();
  expect(p.send).not.toHaveBeenCalled();
});
it("logs board read failures once until a successful read", async () => {
  const p = await host();
  let seq = 0;
  async function next() {
    p.history.mockResolvedValue(
      turn("completed", "Review Jetty", undefined, (seq += 10)),
    );
    await p.active();
    await p.idle();
  }
  p.read.mockRejectedValue(new Error("Board unavailable"));
  for (let i = 0; i < 3; i++) await next();
  expect(p.send).not.toHaveBeenCalled();
  expect(p.warn).toHaveBeenCalledTimes(1);
  p.read.mockResolvedValueOnce(board);
  await next();
  expect(p.send).toHaveBeenCalledTimes(1);
  await next();
  expect(p.warn).toHaveBeenCalledTimes(2);
});
it("does not retry a failed send even if it might have landed", async () => {
  const p = await host();
  p.send.mockRejectedValueOnce(new Error("Lost response"));
  await p.active();
  await p.idle();
  await p.idle();
  expect(p.send).toHaveBeenCalledTimes(1);
  await p.active();
  p.history.mockResolvedValue(
    turn("completed", "Another reply", undefined, 21),
  );
  await p.idle();
  expect(p.send).toHaveBeenCalledTimes(2);
});

it("stops a back-and-forth after a Side Board reminder, including after reload", async () => {
  const p = await host();
  for (let index = 0; index < 8; index++) {
    p.reload();
    await p.active();
    p.history.mockResolvedValue(
      turn(
        "completed",
        index % 2 ? "[side-board] Open work." : "Old reminder with no prefix",
        index % 2 ? undefined : "side-board",
        index * 10 + 1,
      ),
    );
    await p.idle();
  }
  expect(p.send).not.toHaveBeenCalled();
});
it("handles an autonomous turn after an accepted reminder, but not a pending one", async () => {
  const p = await host();
  const earlier = turn("completed", "[side-board] Open work.", "side-board");
  const auto = turn("completed", "", undefined, 21).filter(
    (row) =>
      row.type !== "client/turn/requested" &&
      row.type !== "turn/input/accepted",
  );
  p.history.mockResolvedValue([
    ...auto,
    ...earlier.filter((row) => row.type !== "turn/input/accepted"),
  ]);
  await p.active();
  await p.idle();
  expect(p.send).not.toHaveBeenCalled();
  p.history.mockResolvedValue([...auto, ...earlier]);
  await p.active();
  await p.idle();
  expect(p.send).toHaveBeenCalledTimes(1);
});
it("pages past 150 completed tools and 100 older control events", async () => {
  const p = await host();
  const tips = turn("completed", "Review Jetty", undefined, 201);
  const completed = tips[0];
  const tools = Array.from({ length: 150 }, (_, ix) => ({
    ...tips[1],
    seq: 205 + ix,
    data: { item: { type: "toolCall" } },
  }));
  p.history.mockResolvedValue([
    { ...completed, seq: 355 },
    ...tools,
    ...tips.slice(1),
    ...Array.from({ length: 28 }, (_, ix) =>
      turn("completed", "Review Jetty", undefined, 1 + ix * 6),
    ).flat(),
  ] as ReturnType<typeof turn>);
  await p.active();
  await p.idle();
  expect(p.send).toHaveBeenCalledTimes(1);
  expect(
    p.list.mock.calls.filter(([query]) =>
      query.types.includes("item/completed"),
    ),
  ).toHaveLength(2);
  expect(
    p.list.mock.calls.filter(([query]) => query.types.includes("turn/started")),
  ).toHaveLength(2);
});
it("stays silent when reading a history page fails", async () => {
  const p = await host();
  p.list.mockRejectedValueOnce(new Error("broken page"));
  await p.active();
  await p.idle();
  expect(p.send).not.toHaveBeenCalled();
  expect(p.warn).toHaveBeenCalledWith("Could not verify the completed turn");
});
it("limits attempts to three per thread in a rolling ten-minute window", async () => {
  const p = await host();
  const at = Date.now();
  for (let index = 0; index < 6; index++) {
    vi.setSystemTime(at + index * 1000);
    await p.active();
    p.history.mockResolvedValue(
      turn("completed", "Review Jetty", undefined, index * 10 + 1),
    );
    await p.idle();
  }
  expect(p.send).toHaveBeenCalledTimes(3);
  expect(p.warn).toHaveBeenCalledExactlyOnceWith(
    "Board reminder limit reached for this thread",
  );
  vi.setSystemTime(at + 600_001);
  p.history.mockResolvedValue(turn("completed", "Review Jetty", undefined, 71));
  await p.active();
  await p.idle();
  expect(p.send).toHaveBeenCalledTimes(4);
});
it("counts persisted sends against the fuse on reload", async () => {
  const p = await host();
  const reminders = [1, 11, 21].flatMap((seq) =>
    turn("completed", "[side-board] Open work.", "side-board", seq),
  );
  p.history.mockResolvedValue([
    ...turn("completed", "Review Jetty", undefined, 31),
    ...reminders,
  ]);
  await p.active();
  await p.idle();
  expect(p.send).not.toHaveBeenCalled();
  expect(p.warn).toHaveBeenCalledExactlyOnceWith(
    "Board reminder limit reached for this thread",
  );
});

it("does not read history or a board for a reply with no possible reason", async () => {
  const p = await host();
  await p.active();
  await p.idle(thread, "The review is done.");
  expect(p.list).not.toHaveBeenCalled();
  expect(p.read).not.toHaveBeenCalled();
});

it("reads only recent control pages in a thread with 5,000 older events", async () => {
  const p = await host();
  const now = Date.now();
  vi.setSystemTime(now - 11 * 60 * 1000);
  const old = Array.from({ length: 1_000 }, (_, index) =>
    turn("completed", "Routine update.", undefined, 1 + index * 6),
  ).flat();
  vi.setSystemTime(now);
  const current = turn("completed", "Review Jetty", undefined, 6121);
  const previous = turn("completed", "Previous review", undefined, 6111);
  p.history.mockResolvedValue([...current, ...previous, ...old]);
  await p.active();
  await p.idle();
  expect(p.send).toHaveBeenCalledTimes(1);
  expect(p.list).toHaveBeenCalledTimes(2);

  const pending = turn(
    "completed",
    "[side-board] Open work.",
    "side-board",
    6131,
  ).at(-1)!;
  const autonomous = turn("completed", "", undefined, 6141).filter(
    (row) =>
      row.type !== "client/turn/requested" &&
      row.type !== "turn/input/accepted",
  );
  p.history.mockResolvedValue([
    ...autonomous,
    pending,
    ...current,
    ...previous,
    ...old,
  ]);
  await p.active();
  await p.idle();
  expect(p.send).toHaveBeenCalledTimes(1);
  expect(p.list).toHaveBeenCalledTimes(3);
});

it("follows accepted input back to an older reminder request beyond the first page", async () => {
  const p = await host();
  const now = Date.now();
  vi.setSystemTime(now - 11 * 60 * 1000);
  const oldReminder = turn(
    "completed",
    "[side-board] Open work.",
    "side-board",
  ).at(-1)!;
  const old = Array.from({ length: 60 }, (_, index) =>
    turn("completed", "Routine update.", undefined, 11 + index * 6),
  ).flat();
  vi.setSystemTime(now);
  const current = turn("completed", "Review Jetty", undefined, 521)
    .filter((row) => row.type !== "client/turn/requested")
    .map((row) =>
      row.type === "turn/input/accepted"
        ? { ...row, data: { clientRequestId: "request-1" } }
        : row,
    );
  p.history.mockResolvedValue([...current, ...old, oldReminder]);
  await p.active();
  await p.idle();
  expect(p.list.mock.calls.length).toBeGreaterThan(1);
  expect(p.read).not.toHaveBeenCalled();
  expect(p.send).not.toHaveBeenCalled();
});
