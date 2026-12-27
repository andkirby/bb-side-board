import { describe, expect, it } from "vitest";
import { addItems, boardSections, closeItems, closeSchema, emptyBoard, formatBoard } from "./board";

const NOW = "2026-10-26T12:00:00.000Z";

describe("addItems", () => {
  it("numbers ids per kind, monotonically", () => {
    const first = addItems(
      emptyBoard(),
      [
        { kind: "question", title: "Clerk or Lucia?", recommendation: "Clerk" },
        { kind: "bug", title: "500 on second click", location: "src/cb.ts:31" },
        { kind: "question", title: "Postgres or SQLite?" },
      ],
      NOW,
    );
    expect(first.added.map((item) => item.id)).toEqual(["Q1", "B1", "Q2"]);
    const second = addItems(first.board, [{ kind: "question", title: "Again?" }], NOW);
    expect(second.added[0]?.id).toBe("Q3");
  });

  it("keeps only the fields that belong to the kind", () => {
    const { added } = addItems(
      emptyBoard(),
      [{ kind: "todo", title: "Backfill", recommendation: "x", blocking: true, estimate: "~10 min" }],
      NOW,
    );
    expect(added[0]).toMatchObject({ recommendation: null, blocking: false, estimate: "~10 min" });
  });
});

describe("closeItems", () => {
  it("closes known ids and reports unknown ones", () => {
    const { board } = addItems(emptyBoard(), [{ kind: "bug", title: "Broken" }], NOW);
    const result = closeItems(
      board,
      [closeSchema.parse({ id: "b1", resolution: "fixed in x.ts" }), closeSchema.parse({ id: "T9", resolution: "-" })],
      NOW,
    );
    expect(result.closed.map((item) => item.id)).toEqual(["B1"]);
    expect(result.missing).toEqual(["T9"]);
    expect(formatBoard(result.board, true)).toBe("B1 [done] Broken → fixed in x.ts");
  });
});

describe("boardSections", () => {
  it("groups open items into their own disclosures and puts closed items last", () => {
    let { board } = addItems(
      emptyBoard(),
      [
        { kind: "question", label: "Auth provider", title: "Clerk or Lucia?", detail: "Gating /dashboard.", recommendation: "Clerk", alternatives: ["Lucia — no lock-in"], blocking: true },
        { kind: "question", label: "Database", title: "Postgres or SQLite?" },
        { kind: "bug", title: "500 on second click", location: "src/cb.ts:31" },
        { kind: "todo", title: "Backfill deleted_at", estimate: "~10 min" },
      ],
      NOW,
    );
    board = closeItems(board, [closeSchema.parse({ id: "Q2", resolution: "Postgres" })], NOW).board;
    const sections = boardSections(board);
    expect(sections.map(({ title, items, initiallyOpen }) => [title, items.map((item) => item.id), initiallyOpen])).toEqual([
      ["Questions", ["Q1"], true],
      ["Todos", ["T1"], true],
      ["Bugs", ["B1"], true],
      ["Closed", ["Q2"], false],
    ]);
    expect(sections[0].items[0]).toMatchObject({
      label: "Auth provider",
      detail: "Gating /dashboard.",
      recommendation: "Clerk",
      alternatives: ["Lucia — no lock-in"],
      blocking: true,
    });
    expect(sections[3].items[0].resolution).toBe("Postgres");
  });

  it("opens Closed by default when it is the only section", () => {
    const { board } = addItems(emptyBoard(), [{ kind: "question", title: "Ready?" }], NOW);
    const closed = closeItems(board, [{ id: "Q1", resolution: "Yes" }], NOW).board;
    expect(boardSections(closed)).toEqual([
      { title: "Closed", items: closed.items, initiallyOpen: true },
    ]);
  });
});
