import type { Board, Item } from "./board";

const BOARD_ID = /\b[QBT]\d+\b/;
export type BoardView = Pick<Board, "touchedAt"> & {
  items: ReadonlyArray<Pick<Item, "id" | "kind" | "status">>;
};

export const NOTHING_TO_RECORD = "board: nothing to record";
export const REMINDER_PREFIX = "[side-board]";
export const PLAN_OR_DENIAL = [
  "not",
  "being",
  "when",
  "until",
  "once",
  "next",
  "isn't",
  "aren't",
  "wasn't",
  "weren't",
  "haven't",
  "hasn't",
  "won't",
  "can't",
  "cannot",
  "yet",
  "will",
  "if",
  "after",
  "before",
  "still",
  "queued",
  "waiting",
  "no longer",
  "n't",
  "never",
  "should",
  "must",
  "almost",
  "partly",
  "need",
  "needs",
  "needed",
  "would",
  "get",
  "unless",
  "maybe",
  "except",
] as const;
const planned = new RegExp(
  `(?:\\b(?:${PLAN_OR_DENIAL.filter((word) => word !== "n't").join("|")})|n't)\\b`,
  "i",
);
const done =
  "(?:fixed|done|completed|resolved|implemented|shipped|finished|closed|installed)";
const doneCell = new RegExp(`^${done}[.!]?$`, "i");
const id = String.raw`(?<![\w./\\-])[QBT]\d+(?![\w/\\-]|\.\w)`;
const idList = `${id}(?:(?:, *(?:and +)?| +and +)${id})*`;
const prefix = new RegExp(`^(?:I +)?${done} +(${idList})(?=$|[,!.])`, "i");
const suffix = new RegExp(
  `(${idList})[)\\]]? *(?:(?:is|are|was|were|has been|have been|had been|now) +|[:–—-] *)*${done}(?=$|[,!.])`,
  "gi",
);
const boardReply = new RegExp(`^${BOARD_ID.source}(?=\\s|$)`);
const MAX_LINE = 4096;

export type Reason =
  | { kind: "question"; quote: string }
  | { kind: "finished"; ids: string[] };

function* prose(reply: string) {
  let fence: string | undefined;
  for (const raw of reply.split(/\r?\n/)) {
    const line = raw.trim();
    const marker = /^(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (
        marker[1][0] === fence[0] &&
        marker[1].length >= fence.length &&
        !marker[2].trim()
      )
        fence = undefined;
      continue;
    }
    if (
      !line ||
      line.length > MAX_LINE ||
      fence ||
      /^(?:>|#{1,6}(?:\s|$)|\|?\s*:?-{3,})/.test(line)
    )
      continue;
    const mask = (part: string) => " ".repeat(part.length);
    const display = line.replace(
      /(`+)(.*?)\1|!?\[([^\[\]]*)\]\((?:[^()]|\([^()]*\))*\)/g,
      (
        match,
        code: string | undefined,
        _body: string | undefined,
        label: string | undefined,
      ) => {
        if (code || label === undefined) return match;
        const opening = match.startsWith("!") ? 2 : 1;
        return (
          mask(match.slice(0, opening)) +
          label +
          mask(match.slice(opening + label.length))
        );
      },
    );
    let hasInlineBoardId = false;
    const clean = display
      .replace(/(`+)(.*?)\1/g, (match, _ticks, code: string) => {
        // Reply shortcuts such as `Q3 yes` start with the board ID.
        hasInlineBoardId ||= boardReply.test(code.trimStart());
        return mask(match);
      })
      .replace(/https?:\/\/[^\s<>]+/g, mask)
      .replace(/“[^“”]*”|"[^"]*"/g, mask);
    yield {
      line,
      display,
      clean,
      hasBoardId: hasInlineBoardId || BOARD_ID.test(clean),
    };
  }
}

function quoteText(line: string): string {
  return line
    .trim()
    .replace(/^(?:[-*+]\s+|\d+[.)]\s+|\|\s*)/, "")
    .replace(/^\[[ xX]\]\s*/, "")
    .replace(/\|\s*$/, "")
    .replace(/\*\*|__/g, "")
    .trim();
}

function question(
  line: string,
  display: string,
  clean: string,
): string | undefined {
  let start = 0;
  for (const match of clean.matchAll(/\||[.!?](?=[*_)\]"”]*(?:\s|$))/g)) {
    const end = match.index;
    if (match[0] === "?" && end > start && /\S/.test(line[end - 1])) {
      const quote = quoteText(display.slice(start, end + 1));
      if (quote && quote !== "?") return quote;
    }
    start = end + 1;
  }
  return clean.includes("👉") ? quoteText(display) : undefined;
}

function* finishedIds(line: string) {
  const clean = line.replace(/\*\*|__/g, "").replace(/’/g, "'");
  if (clean.trimStart().startsWith("|")) {
    if (planned.test(clean) || clean.includes("?")) return;
    const cells = clean.split("|");
    if (!cells.some((cell) => doneCell.test(cell.trim()))) return;
    const idCell = cells.find((cell) => new RegExp(id).test(cell));
    if (idCell) yield* idCell.matchAll(new RegExp(id, "g"));
    return;
  }
  // Periods inside filenames and question marks inside masked code do not
  // delimit prose clauses. Keep the question mark on its own clause.
  for (const clause of clean.split(/;|(?<=[.!?])(?=\s|$)/)) {
    if (planned.test(clause) || clause.includes("?")) continue;
    const normalized = clause
      .trim()
      .replace(/ ?\([^()]*\)| ?\[[^\[\]]*\]/g, (bracket) =>
        BOARD_ID.test(bracket) ? bracket : "",
      );
    const leading = prefix.exec(normalized);
    if (leading) yield* leading[1].matchAll(new RegExp(BOARD_ID, "g"));
    for (const match of normalized.matchAll(suffix))
      yield* match[1].matchAll(new RegExp(BOARD_ID, "g"));
  }
}

export function isOnlyNothingToRecord(reply: string): boolean {
  return reply.trim().toLowerCase() === NOTHING_TO_RECORD;
}

export function analyzeReply(reply: string): Reason[] {
  if (isOnlyNothingToRecord(reply)) return [];
  const finished = new Set<string>();
  let quote: string | undefined;
  for (const { line, display, clean, hasBoardId } of prose(reply)) {
    if (!quote && !hasBoardId) quote = question(line, display, clean);
    for (const [id] of finishedIds(clean)) finished.add(id);
  }
  const reasons: Reason[] = [];
  if (quote)
    reasons.push({
      kind: "question",
      quote: Array.from(quote).slice(0, 160).join(""),
    });
  if (finished.size) reasons.push({ kind: "finished", ids: [...finished] });
  return reasons;
}

export function selectReasons(reasons: Reason[], board: BoardView): Reason[] {
  if (!reasons.some((reason) => reason.kind === "finished")) return reasons;
  const open = new Set(
    board.items
      .filter((item) => item.status === "open" && item.kind !== "question")
      .map((item) => item.id),
  );
  const selected: Reason[] = [];
  for (const reason of reasons) {
    if (reason.kind === "question") selected.push(reason);
    else {
      const ids = reason.ids.filter((id) => open.has(id));
      if (ids.length) selected.push({ kind: "finished", ids });
    }
  }
  return selected;
}

export function findReasons(reply: string, board: BoardView): Reason[] {
  return selectReasons(analyzeReply(reply), board);
}

export function reminderText(reasons: Reason[]): string {
  const instructions = reasons.map((reason) => {
    if (reason.kind === "question")
      return `Your last reply asks the user: "${reason.quote}" This is not on the side board. Add it with \`board_add\`. If it is not a question for the user, reply only \`${NOTHING_TO_RECORD}\`.`;
    const items = reason.ids.join(", ");
    if (reason.ids.length === 1)
      return `Your last reply says ${items} is done, but ${items} is still open on the side board. Close it with \`board_close\`. If it is not done, reply only \`${NOTHING_TO_RECORD}\`.`;
    return `Your last reply says ${items} are done, but they are still open on the side board. Close them with \`board_close\`. If none are done, reply only \`${NOTHING_TO_RECORD}\`.`;
  });
  return `${REMINDER_PREFIX} ${instructions.join(" ")} Do not repeat your previous answer.`;
}
