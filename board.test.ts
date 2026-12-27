import { describe, expect, it } from "vitest";
import { addItems, closeItems, closeSchema, emptyBoard, formatBoard, renderSections } from "./board";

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

describe("renderSections", () => {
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
    const sections = renderSections(board);
    expect(sections.map(({ title, count, initiallyOpen }) => [title, count, initiallyOpen])).toEqual([
      ["Questions", 1, true],
      ["Todos", 1, true],
      ["Bugs", 1, true],
      ["Closed", 1, false],
    ]);
    const [questions, todos, bugs, closed] = sections;
    expect(questions.markdown).toContain("### ⬜🔒 Q1 · Auth provider");
    expect(questions.markdown).toContain("`Blocking` **Clerk or Lucia?**");
    expect(questions.markdown).toContain("<details><summary>why this came up · context</summary>");
    expect(questions.markdown).toContain("- 🟢 **Recommend:** Clerk");
    expect(closed.markdown).toContain("`Answered` **Postgres or SQLite?**");
    expect(closed.markdown).toContain("🟢 **Answered: Postgres**");
    expect(bugs.markdown).toContain("- 🔴 **B1** 500 on second click — `src/cb.ts:31`");
    expect(todos.markdown).toContain("- ☐ **T1** Backfill deleted_at · ~10 min");
  });

  it("opens Closed by default when it is the only section", () => {
    const { board } = addItems(emptyBoard(), [{ kind: "question", title: "Ready?" }], NOW);
    expect(renderSections(board)[0].markdown).toContain("`Open` **Ready?**");
    const closed = closeItems(board, [{ id: "Q1", resolution: "Yes" }], NOW).board;
    expect(renderSections(closed)).toEqual([
      expect.objectContaining({ title: "Closed", count: 1, initiallyOpen: true }),
    ]);
  });

  it("keeps agent text from opening raw HTML", () => {
    const { board } = addItems(emptyBoard(), [{ kind: "bug", title: "<script>x</script>" }], NOW);
    expect(renderSections(board)[0].markdown).not.toContain("<script>");
  });
});
