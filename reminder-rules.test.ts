import { expect, it } from "vitest";
import {
  findReasons,
  isOnlyNothingToRecord,
  PLAN_OR_DENIAL,
  reminderText,
  type BoardView,
} from "./reminder-rules";

const board: BoardView = {
  touchedAt: null,
  items: [
    { id: "T6", kind: "todo", status: "open" },
    { id: "T5", kind: "todo", status: "open" },
    { id: "B1", kind: "bug", status: "open" },
    { id: "B2", kind: "bug", status: "done" },
    { id: "Q3", kind: "question", status: "open" },
  ],
};

it.each([
  "The review is done",
  "all nine findings are fixed",
  "its first part is done",
  "Done and tested, waiting for the next release",
  "Starts when the review is done",
  "The folder label borders are fixed",
  "Folder colours … are finished",
  "it's being fixed now",
  "Tell me when it's done",
])("ignores an unnamed finish in %s", (reply) =>
  expect(findReasons(reply, board)).toEqual([]),
);

it.each(PLAN_OR_DENIAL)(
  "ignores planned or denied work containing %s",
  (word) => expect(findReasons(`T5 is ${word} done.`, board)).toEqual([]),
);

it.each([
  "# Something new?",
  "> Can I install?",
  "```md\nCan I install?\n```",
  "`Can I install?`",
  "[Docs](https://x.invalid/?q=yes)",
  "See https://x.invalid/path?",
  "Q3 Is this ready?",
  "👉 Reply `Q44 yes` or `Q44 no`.",
  "👉 Reply `Q3` with your choice.",
  "Can you answer `Q3`?",
  "Is B1 fixed when we ship?",
  "B2 is done.",
  "Q3 is resolved.",
  "T50 is done.",
  "| --- | --- |",
  "She wrote “Is this ready?”",
])("ignores %s", (reply) => expect(findReasons(reply, board)).toEqual([]));

it("reports the first question and the named open items", () => {
  const reasons = findReasons(
    "We have a build. May I install it? I can wait.\n| Release (T5) | Done |\nB1 is fixed.",
    board,
  );
  expect(reasons).toEqual([
    { kind: "question", quote: "May I install it?" },
    { kind: "finished", ids: ["T5", "B1"] },
  ]);
  expect(reminderText(reasons)).toContain("board_add");
  expect(reminderText(reasons)).toContain("board_close");
});
it("quotes a decision and caps its length", () => {
  expect(findReasons("👉 Pick a venue.", board)).toEqual([
    { kind: "question", quote: "👉 Pick a venue." },
  ]);
  expect(findReasons("a".repeat(170) + "?", board)).toEqual([
    { kind: "question", quote: "a".repeat(160) },
  ]);
});
it("recognizes the agreed reply only on its own", () => {
  expect(isOnlyNothingToRecord(" board: nothing to record\n")).toBe(true);
  expect(isOnlyNothingToRecord("board: nothing to record. What next?")).toBe(
    false,
  );
});

it.each([
  ["T5 is done; T6 is open.", ["T5"]],
  ["T5 is done, T6 is open", ["T5"]],
  ["T5 and T6 are done", ["T5", "T6"]],
  ["Closed T5.", ["T5"]],
  ["| Child threads under their parents (B1) | Done |", ["B1"]],
  ["**T5** — done", ["T5"]],
  ["Q3 answered; T5 done", ["T5"]],
  ["T5 (Jetty) has been closed.", ["T5"]],
  ["T5 was fixed. T6 was finished.", ["T5", "T6"]],
  ["I need T5 fixed.", []],
  ["I would like T5 done.", []],
  ["Get T5 done", []],
  ["To get T5 done, I need a yes.", []],
  ["Unless T5 is fixed, nothing ships.", []],
  ["Maybe T5 is done.", []],
  ["T5 is done, except the docs.", []],
  ["| T5 | Done | T6 is open |", ["T5"]],
  ["| T5 | Done | T6 |", ["T5"]],
  ["Closed B2, opened T5.", []],
  ["Finished the review; T5 starts now.", []],
  ["B1 blocks the live install.", []],
  ["T5: rehearse on the live bb", []],
  ["I added B1: the fixed header jumps.", []],
  ["T5 depends on the finished Desks release", []],
  ["T5 is no longer done", []],
  ["T5 never got finished.", []],
  ["Nothing is done on T5.", []],
  ["T5 is almost done", []],
  ["T5: first part done", []],
  ["T5 needs to be fixed", []],
  ["T5 should be closed", []],
  ["T5 to be done tomorrow", []],
  ["See docs/T5/done.md", []],
  ["| docs/T5-done.md | Done |", []],
  ["| T5 | Done with the review |", []],
  ["plans/T5-done.md", []],
  ["Is T5 done?", []],
  ["when T5 is done", []],
  ["const a = b ? c : d;", []],
  ["x ? y : z", []],
] as const)("finds exactly the finished ids in %s", (text, ids) => {
  expect(findReasons(text, board)).toEqual(
    ids.length ? [{ kind: "finished", ids }] : [],
  );
});

it.each([
  ["- [ ] **Should I run `npm test`?**", "Should I run `npm test`?"],
  ['May I install "Desks" now?', 'May I install "Desks" now?'],
  ["1. **Should I install?**", "Should I install?"],
  ["[is it ok?](https://a.b)", "is it ok?"],
  ["| **Should I install?** |", "Should I install?"],
  ["Should I run `npm test`?", "Should I run `npm test`?"],
  ["Should I run `git log Q3`?", "Should I run `git log Q3`?"],
  ["👉 Reply `Q3 yes`.\nMay I install it?", "May I install it?"],
  ["The build passed. May I install? It is ready.", "May I install?"],
])("quotes the source question in %s", (text, quote) => {
  expect(findReasons(text, board)).toEqual([{ kind: "question", quote }]);
});

it("checks long malformed lines and many short sentences promptly", () => {
  const text = [
    "[".repeat(60_000),
    "“".repeat(60_000),
    "It is ready. ".repeat(30_000),
  ].join("\n");
  const start = performance.now();
  expect(findReasons(text, board)).toEqual([]);
  expect(performance.now() - start).toBeLessThan(500);
});

it("uses the question and single-item instructions from the product plan", () => {
  expect(
    reminderText([{ kind: "question", quote: "May I install it on your bb?" }]),
  ).toBe(
    '[side-board] Your last reply asks the user: "May I install it on your bb?" This is not on the side board. Add it with `board_add`. If it is not a question for the user, reply only `board: nothing to record`. Do not repeat your previous answer.',
  );
  expect(reminderText([{ kind: "finished", ids: ["T5"] }])).toBe(
    "[side-board] Your last reply says T5 is done, but T5 is still open on the side board. Close it with `board_close`. If it is not done, reply only `board: nothing to record`. Do not repeat your previous answer.",
  );
});
