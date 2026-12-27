import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  analyzeReply,
  selectReasons,
  reminderText,
  REMINDER_PREFIX,
  type BoardView,
} from "./reminder-rules";

type History = Awaited<
  ReturnType<BbPluginApi["sdk"]["threads"]["events"]["list"]>
>;
// bb caps an events page at 100 (upstream/packages/server-contract/src/common.ts:1).
const EVENT_LIMIT = 100;
const READ_TIMEOUT = 1500;

const CONTROL_TYPES = [
  "turn/started",
  "turn/completed",
  "turn/input/accepted",
  "client/turn/requested",
  "client/turn/rejected",
] as const;
const FUSE_MS = 10 * 60 * 1000;
const FUSE_COUNT = 3;

type Request = Extract<History[number], { type: "client/turn/requested" }>;

function isReminder(row: Request, pluginId: string, prefix: string) {
  return (
    ("originPluginId" in row.data && row.data.originPluginId === pluginId) ||
    row.data.input.some(
      (item) => item.type === "text" && item.text.startsWith(prefix),
    )
  );
}

async function* historyPages(
  bb: BbPluginApi,
  threadId: string,
  types: NonNullable<
    Parameters<BbPluginApi["sdk"]["threads"]["events"]["list"]>[0]["types"]
  >,
  signal: AbortSignal,
  bounds?: { afterSeq: string; beforeSeq: string },
) {
  let beforeSeq = bounds?.beforeSeq;
  while (true) {
    signal.throwIfAborted();
    const page = await bb.sdk.threads.events.list({
      threadId,
      types,
      order: "desc",
      limit: String(EVENT_LIMIT),
      afterSeq: bounds?.afterSeq,
      beforeSeq,
      signal,
    });
    signal.throwIfAborted();
    const oldest = page.at(-1);
    if (oldest && beforeSeq !== undefined && oldest.seq >= Number(beforeSeq))
      throw new Error("Thread event cursor did not advance");
    yield page;
    if (page.length < EVENT_LIMIT || !oldest) return;
    beforeSeq = String(oldest.seq);
  }
}

async function controlHistory(
  bb: BbPluginApi,
  threadId: string,
  cutoff: number,
  signal: AbortSignal,
) {
  const events: History = [];
  const roots: { id: string; seq: number }[] = [];
  const joined = new Map<string, number>();
  const inputs = new Map<string, { id: string; seq: number }[]>();
  for await (const page of historyPages(
    bb,
    threadId,
    [...CONTROL_TYPES],
    signal,
  )) {
    events.push(...page);
    for (const row of page) {
      if (
        row.type === "turn/started" &&
        !row.data.parentToolCallId &&
        row.scope.kind === "turn"
      ) {
        if (roots.length < 2)
          roots.push({ id: row.scope.turnId, seq: row.seq });
      } else if (row.type === "client/turn/requested") {
        joined.set(row.data.requestId, row.seq);
      } else if (
        row.type === "turn/input/accepted" &&
        row.scope.kind === "turn" &&
        row.data.clientRequestId
      ) {
        const accepted = inputs.get(row.scope.turnId) ?? [];
        accepted.push({ id: row.data.clientRequestId, seq: row.seq });
        inputs.set(row.scope.turnId, accepted);
      }
    }
    const oldest = page.at(-1);
    const previous = roots[1];
    // Read through the preceding turn and fuse window. A queued input can
    // be older than either, so follow its request ID through earlier pages.
    if (
      oldest &&
      previous &&
      oldest.seq < previous.seq &&
      oldest.createdAt <= cutoff &&
      roots.every((root) =>
        (inputs.get(root.id) ?? []).every(
          ({ id, seq }) => (joined.get(id) ?? Infinity) < seq,
        ),
      )
    )
      break;
  }
  return { events, joined };
}

async function completedTurn(
  bb: BbPluginApi,
  threadId: string,
  reply: string,
  activeAt: number,
  idleAt: number,
) {
  const signal = AbortSignal.timeout(READ_TIMEOUT);
  // bb joins accepted input to its request in timeline.ts:1305–1355.
  // Read only control events first. High-volume tool output is a separate read.
  const { events, joined } = await controlHistory(
    bb,
    threadId,
    idleAt - FUSE_MS,
    signal,
  );
  const start = events.find(
    (row) => row.type === "turn/started" && !row.data.parentToolCallId,
  );
  if (!start || start.scope.kind !== "turn") return;
  const { turnId } = start.scope;
  const inTurn = (row: History[number]) =>
    row.scope.kind === "turn" &&
    row.scope.turnId === turnId &&
    row.seq > start.seq;
  const end = events.find(
    (row) => row.type === "turn/completed" && inTurn(row),
  );
  if (
    !end ||
    end.type !== "turn/completed" ||
    end.data.status !== "completed" ||
    end.createdAt < activeAt ||
    end.createdAt > idleAt
  )
    return;

  const accepted = new Map<string, number>();
  for (const row of events) {
    if (row.type === "turn/input/accepted") {
      const id = row.data.clientRequestId;
      if (id && !accepted.has(id)) accepted.set(id, row.seq);
      if (inTurn(row) && (!id || (joined.get(id) ?? Infinity) >= row.seq))
        return;
    } else if (row.type === "client/turn/rejected") {
      if (!accepted.has(row.data.requestId))
        accepted.set(row.data.requestId, row.seq);
    }
  }

  const recentReminders: { at: number; seq: number }[] = [];
  for (const row of events) {
    if (row.type !== "client/turn/requested") continue;
    const ours = isReminder(row, "side-board", REMINDER_PREFIX);
    if (!ours && !isReminder(row, "bbi-board-reminder", "[board reminder]"))
      continue;
    // A pending reminder can leak into an autonomous continuation. Only a
    // request settled before this turn is safe, or a request made after it.
    if (
      row.seq < end.seq &&
      (accepted.get(row.data.requestId) ?? Infinity) >= start.seq
    )
      return;
    if (ours && row.createdAt > idleAt - FUSE_MS)
      recentReminders.push({ at: row.createdAt, seq: row.seq });
  }

  // bb uses the last root agentMessage item (db/src/data/events.ts:4550–4569).
  for await (const page of historyPages(
    bb,
    threadId,
    ["item/completed"],
    signal,
    {
      afterSeq: String(start.seq),
      beforeSeq: String(end.seq),
    },
  )) {
    const last = page.find(
      (row) =>
        inTurn(row) &&
        row.type === "item/completed" &&
        row.data.item.type === "agentMessage" &&
        !row.data.item.parentToolCallId,
    );
    if (!last) continue;
    if (
      last.type === "item/completed" &&
      last.data.item.type === "agentMessage" &&
      last.data.item.text === reply
    )
      return {
        startedAt: start.createdAt,
        completion: end.seq,
        latestSeq: events[0]?.seq ?? end.seq,
        recentReminders,
      };
    return;
  }
}

export function registerReminders(
  bb: BbPluginApi,
  readBoard: (threadId: string) => Promise<BoardView>,
): void {
  const threads = new Map<
    string,
    { startedAt: number; claimed: boolean; completion?: number }
  >();
  let boardReadFailed = false;
  const historyFailures = new Set<string>();
  const fuses = new Map<
    string,
    { checkpoint: number; attempted: number[]; warned: boolean }
  >();
  bb.events.on("thread.active", ({ thread }) => {
    if (thread.archivedAt !== null) return;
    threads.set(thread.id, {
      startedAt: Date.now(),
      claimed: false,
      completion: threads.get(thread.id)?.completion,
    });
  });
  for (const event of [
    "thread.deleted",
    "thread.archived",
    "thread.failed",
  ] as const) {
    bb.events.on(event, ({ thread }) => {
      threads.delete(thread.id);
      historyFailures.delete(thread.id);
      if (event === "thread.deleted") fuses.delete(thread.id);
    });
  }

  bb.events.on("thread.idle", async ({ thread, lastAssistantText }) => {
    const active = threads.get(thread.id);
    if (!active || active.claimed) return;
    // Claim synchronously, including when a later read or send fails.
    active.claimed = true;
    const idleAt = Date.now();
    if (thread.archivedAt !== null || !lastAssistantText) return;

    const possibleReasons = analyzeReply(lastAssistantText);
    if (!possibleReasons.length) return;

    let turn;
    try {
      turn = await completedTurn(
        bb,
        thread.id,
        lastAssistantText,
        active.startedAt,
        idleAt,
      );
      historyFailures.delete(thread.id);
    } catch {
      if (!historyFailures.has(thread.id)) {
        historyFailures.add(thread.id);
        bb.log.warn("Could not verify the completed turn");
      }
      return;
    }
    if (
      !turn ||
      (active.completion ?? -1) >= turn.completion ||
      threads.get(thread.id) !== active
    )
      return;
    active.completion = turn.completion;

    let board;
    try {
      board = await readBoard(thread.id);
      boardReadFailed = false;
    } catch {
      if (!boardReadFailed) bb.log.warn("Could not read Side Board for a reminder");
      boardReadFailed = true;
      return;
    }
    if (
      board.touchedAt !== null &&
      Date.parse(board.touchedAt) >= turn.startedAt
    )
      return;
    const reasons = selectReasons(possibleReasons, board);
    if (!reasons.length || threads.get(thread.id) !== active) return;

    const now = Date.now();
    const cutoff = now - FUSE_MS;
    // Keep attempted sends even if the RPC fails. On reload, successful sends
    // are still visible in the persisted request history.
    const fuse = fuses.get(thread.id) ?? {
      checkpoint: turn.latestSeq,
      attempted: [],
      warned: false,
    };
    const recent = turn.recentReminders.filter(
      ({ at, seq }) => at > cutoff && seq <= fuse.checkpoint,
    );
    fuse.attempted = fuse.attempted.filter((at) => at > cutoff);
    if (recent.length + fuse.attempted.length >= FUSE_COUNT) {
      if (!fuse.warned)
        bb.log.warn("Board reminder limit reached for this thread");
      fuse.warned = true;
      fuses.set(thread.id, fuse);
      return;
    }
    fuse.warned = false;
    fuse.attempted.push(now);
    fuses.set(thread.id, fuse);

    try {
      // The SDK marks originPluginId, but ordinary sends still use the chat's
      // user role. See upstream plugin-api.ts:424–426 and thread-send.ts:615–627.
      await bb.sdk.threads.send({
        threadId: thread.id,
        mode: "auto",
        input: [{ type: "text", text: reminderText(reasons), mentions: [] }],
      });
    } catch {
      bb.log.warn("Could not send the board reminder");
    }
  });
}
