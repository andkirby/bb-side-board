// bb-plugin-side-board — frontend.
//
// Two surfaces over one board:
//   - a thread side-panel tab with collapsible questions, todos and bugs
//   - a thread-header badge with the open count, which opens the panel by
//     itself when a new item lands
// The panel is read-only by design: the user answers in chat by id ("Q3
// clerk") and the agent closes the item.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent } from "react";
import { definePluginApp, useBbNavigate, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { PluginThreadHeaderActionProps, PluginThreadPanelProps } from "@get-bb/plugin-sdk/app";
import { boardSections, counts, type Item } from "./board";
import type { Board, rpcContract } from "./server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

/** Must match the threadPanelAction id below — openThreadPanel names it. */
const PANEL_ACTION_ID = "board";
const PANEL_TITLE = "Side board";
/** Must match BOARD_CHANGED in server.ts (a type-only import cannot carry it). */
const BOARD_CHANGED = "board-changed";

// Match the original board palette with local text badges.
const QUESTION_STATUS = {
  answered: { label: "Answered", marker: "✅", fill: "bg-[#30a46c]" },
  blocking: { label: "Blocking", marker: "⬜🔒", fill: "bg-[#e5484d]" },
  open: { label: "Open", marker: "⬜", fill: "bg-[#f5a524]" },
};

/** One thread's board, refetched when the server announces a change to it. */
function useBoard(threadId: string) {
  const rpc = useRpc<typeof rpcContract>();
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refetch = useCallback(() => {
    rpc.call("board_get", { threadId }).then(
      (result) => {
        setBoard(result);
        setError(null);
      },
      (cause: unknown) => setError(cause instanceof Error ? cause.message : String(cause)),
    );
  }, [rpc, threadId]);

  useEffect(() => {
    // A split layout mounts one of these per visible thread: everything is
    // keyed by threadId and nothing lives at module scope.
    setBoard(null);
    refetch();
  }, [refetch]);

  useRealtime(BOARD_CHANGED, (payload) => {
    const changed = (payload as { threadId?: unknown } | null)?.threadId;
    if (changed === threadId) refetch();
  });

  return { board, error };
}

function formatTime(iso: string | null): string | null {
  if (iso === null) return null;
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return null;
  return when.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

// Render board fields as text nodes so item content cannot create subresources.
function QuestionItem({ item }: { item: Item }) {
  const done = item.status === "done";
  const status = done ? QUESTION_STATUS.answered : item.blocking ? QUESTION_STATUS.blocking : QUESTION_STATUS.open;
  return (
    <li className="space-y-1.5">
      <h3 className="text-xs font-semibold">
        <span aria-hidden="true">{status.marker} </span>
        {item.id}{item.label ? ` · ${item.label}` : ""}
      </h3>
      <div className="flex items-start gap-2">
        <span className={cn("shrink-0 rounded-sm px-1.5 py-0.5 text-xs font-medium text-black", status.fill)}>
          {status.label}
        </span>
        <p className="min-w-0 font-medium">{item.title}</p>
      </div>
      {done ? (
        <p><span aria-hidden="true">🟢 </span><strong>Answered:</strong> {item.resolution}</p>
      ) : (
        <>
          {item.detail ? (
            <details className="text-muted-foreground">
              <summary className="cursor-pointer text-xs">Context</summary>
              <p className="mt-1 whitespace-pre-wrap">{item.detail}</p>
            </details>
          ) : null}
          {item.recommendation ? <p><span aria-hidden="true">🟢 </span><strong>Recommend:</strong> {item.recommendation}</p> : null}
          {item.alternatives.length > 0 ? (
            <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
              {item.alternatives.map((alternative, index) => <li key={index}>Alt: {alternative}</li>)}
            </ul>
          ) : null}
        </>
      )}
    </li>
  );
}

function WorkItem({ item }: { item: Item }) {
  const done = item.status === "done";
  const marker = item.kind === "bug" ? (done ? "🟢" : "🔴") : (done ? "☑" : "☐");
  return (
    <li>
      <span aria-hidden="true">{marker} </span>
      <span className={cn(done && "line-through text-muted-foreground")}>
        <strong>{item.id}</strong> {item.title}
      </span>
      {done && item.kind === "bug" && item.resolution ? <> {item.resolution}</> : null}
      {!done && item.location ? <> · <code>{item.location}</code></> : null}
      {!done && item.estimate ? <> · {item.estimate}</> : null}
    </li>
  );
}

function toggleSectionFromBody(event: MouseEvent<HTMLDetailsElement>) {
  const { currentTarget: section, target } = event;
  // The headings and nested Context disclosure keep their native click behavior.
  if (!(target instanceof Element) || target.closest("summary") || target.closest("details") !== section) return;
  const selection = section.ownerDocument.getSelection();
  if (selection && !selection.isCollapsed && selection.containsNode(section, true)) return;
  section.open = !section.open;
}

function BoardPanel({ threadId }: PluginThreadPanelProps) {
  const { board, error } = useBoard(threadId);
  const sections = useMemo(() => (board === null ? [] : boardSections(board)), [board]);
  if (error !== null) {
    return (
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
    );
  }
  if (board === null) return <p className="text-sm text-muted-foreground">Loading the board…</p>;
  if (board.items.length === 0) {
    return (
      <div
        role="status"
        className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground"
      >
        Nothing on the board yet.
        <br />
        Questions, bugs and todos the agent raises appear here.
      </div>
    );
  }
  const overview = counts(board);
  const updated = formatTime(board.touchedAt);
  return (
    <div key={threadId} className="flex min-w-0 flex-col gap-3">
      <p className="text-xs text-muted-foreground">
        {overview.questions} open {overview.questions === 1 ? "question" : "questions"}
        {overview.blocking > 0 ? ` (${overview.blocking} blocking)` : ""}
        {` · ${overview.bugs} ${overview.bugs === 1 ? "bug" : "bugs"} · ${overview.todos} ${overview.todos === 1 ? "todo" : "todos"}`}
        {updated !== null ? ` · Updated ${updated}` : ""}
      </p>
      {sections.map(({ title, items, initiallyOpen }) => (
        <details
          key={title}
          open={initiallyOpen}
          onClick={toggleSectionFromBody}
          className="group cursor-pointer rounded-md border border-border"
        >
          <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-md px-3 py-2 text-sm font-medium hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            <Icon name="ChevronRight" aria-hidden="true" className="size-4 shrink-0 text-muted-foreground group-open:rotate-90" />
            {title === "Closed" ? <Icon name="CircleCheck" aria-hidden="true" className="size-4 shrink-0 text-[#30a46c]" /> : null}
            {title} <span className="text-xs tabular-nums text-muted-foreground">({items.length})</span>
          </summary>
          <ul className="select-text space-y-2 border-t border-border px-3 py-2 text-sm [overflow-wrap:anywhere]">
            {items.map((item) => item.kind === "question"
              ? <QuestionItem key={item.id} item={item} />
              : <WorkItem key={item.id} item={item} />)}
          </ul>
        </details>
      ))}
      {overview.questions > 0 ? (
        <p className="border-t border-border pt-3 text-xs text-muted-foreground">
          Answer in chat by id, e.g. <code>Q2 soft, Q3 clerk</code>, or <code>go</code> to take every
          recommendation.
        </p>
      ) : null}
    </div>
  );
}

/** Always mounted while a thread is open, which lets it open the panel. */
function BoardBadge({ threadId, isCompactViewport }: PluginThreadHeaderActionProps) {
  const { board } = useBoard(threadId);
  const navigate = useBbNavigate();
  const openItems = board?.items.filter((item) => item.status === "open") ?? [];
  const open = openItems.length;
  const blocking = openItems.some((item) => item.blocking);
  const newest = board?.items.at(-1)?.id ?? null;

  const openPanel = useCallback(() => {
    navigate.openThreadPanel({ actionId: PANEL_ACTION_ID, title: PANEL_TITLE });
  }, [navigate]);

  // Open the panel once per newly added item, so closing the tab sticks until
  // the agent records something new.
  const seenRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    seenRef.current = undefined;
  }, [threadId]);
  useEffect(() => {
    if (board === null) return;
    if (seenRef.current === undefined) {
      // First load of this thread: remember what is there, do not pop open.
      seenRef.current = newest;
      return;
    }
    if (newest === seenRef.current) return;
    seenRef.current = newest;
    if (newest !== null) openPanel();
  }, [board, newest, openPanel]);

  const allClosed = open === 0 && newest !== null;
  const status = blocking ? QUESTION_STATUS.blocking : open > 0 ? QUESTION_STATUS.open : allClosed ? QUESTION_STATUS.answered : null;
  const label = open > 0
    ? `${PANEL_TITLE}, ${open} open${blocking ? ", blocking" : ""}`
    : allClosed ? `${PANEL_TITLE}, all items closed` : PANEL_TITLE;
  return (
    <Button
      asChild
      variant="ghost"
      size={isCompactViewport ? "icon" : "sm"}
      className={cn(blocking && "text-destructive")}
    >
      <button type="button" onClick={openPanel} aria-label={label} title={label}>
        <span className="relative inline-flex" aria-hidden="true">
          <Icon name="ListTodo" className="size-4" />
          {status ? <span className={cn("absolute -right-0.5 -top-0.5 size-2 rounded-full ring-1 ring-background", status.fill)} /> : null}
        </span>
        {!isCompactViewport ? <span>{PANEL_TITLE}</span> : null}
        {!isCompactViewport && open > 0 ? <span className="tabular-nums">{open}</span> : null}
      </button>
    </Button>
  );
}

export default definePluginApp((app) => {
  app.slots.threadPanelAction({
    id: PANEL_ACTION_ID,
    title: PANEL_TITLE,
    icon: "ListTodo",
    component: BoardPanel,
  });
  app.slots.experimental_threadHeaderAction({
    id: "board-badge",
    title: PANEL_TITLE,
    component: BoardBadge,
  });
});
