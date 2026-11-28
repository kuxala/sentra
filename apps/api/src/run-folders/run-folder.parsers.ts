import { BugNoteBodySchema, BugNoteFrontmatterSchema, FindingRowSchema } from "@sentra/contracts";
import type { BugNoteBody, BugNoteFrontmatter, FindingRow } from "@sentra/contracts";

export type ParseResult<Value> = { status: "ok"; value: Value } | { status: "skip"; reason: string };

interface TextParams {
  text: string;
}

export interface ParsedBugNote {
  frontmatter: BugNoteFrontmatter;
  body: BugNoteBody;
}

const BODY_COMMENT = /<!-- sentra:bug-note (\{.*\}) -->/s;
const FRONTMATTER_LINE = /^(\w[\w-]*): (.*)$/;

/** Split a markdown table row on `|` outside backticks. */
function splitRow(line: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inCode = false;
  for (const character of line.trim().replace(/^\||\|$/g, "")) {
    if (character === "`") {
      inCode = !inCode;
    }
    if (character === "|" && !inCode) {
      cells.push(current.trim());
      current = "";
    } else {
      current += character;
    }
  }
  cells.push(current.trim());
  return cells;
}

/** Parse the `## Results` table of a `findings.md` (`| ID | Status | Observed | Evidence |`). */
export function parseFindingsMarkdown({ text }: TextParams): ParseResult<FindingRow[]> {
  const marker = text.indexOf("## Results");
  if (marker < 0) {
    return { status: "skip", reason: "no '## Results' section" };
  }
  const rows: FindingRow[] = [];
  for (const line of text.slice(marker + "## Results".length).split("\n")) {
    if (line.startsWith("## ")) {
      break;
    }
    if (!line.startsWith("|") || /^\|\s*(ID|-)/.test(line)) {
      continue;
    }
    const [idCell = "", statusCell = "", observed = "", evidence = ""] = splitRow(line);
    const statusWords = statusCell.replace(/^[*_\s]+/, "").split(/\s+/);
    const parsed = FindingRowSchema.safeParse({
      scenarioKey: (idCell.split(/\s+/)[0] ?? "").replace(/\*/g, ""),
      status: (statusWords[0] ?? "").replace(/[*_:]/g, "").toUpperCase(),
      observed,
      evidence,
    });
    if (!parsed.success) {
      return { status: "skip", reason: `row '${idCell.slice(0, 40)}': ${parsed.error.issues[0]?.message ?? "invalid"}` };
    }
    rows.push(parsed.data);
  }
  return { status: "ok", value: rows };
}

/** Bug note format written by the runner: frontmatter lines plus the body as one JSON comment. */
export function parseBugNoteMarkdown({ text }: TextParams): ParseResult<ParsedBugNote | null> {
  const parts = text.split("---");
  if (parts.length < 3 || parts[0]?.trim() !== "") {
    return { status: "skip", reason: "no frontmatter" };
  }
  const fields = new Map<string, string>();
  for (const line of (parts[1] ?? "").split("\n")) {
    const match = FRONTMATTER_LINE.exec(line);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      fields.set(match[1], match[2].trim());
    }
  }
  if (fields.get("status") === "flaky") {
    return { status: "ok", value: null };
  }
  const refs = (fields.get("refs") ?? "")
    .split(",")
    .map((ref) => ref.trim())
    .filter((ref) => ref.length > 0);
  const frontmatter = BugNoteFrontmatterSchema.safeParse({
    id: fields.get("id"),
    severity: fields.get("qa-severity"),
    priority: fields.get("priority"),
    status: fields.get("status"),
    area: fields.get("area"),
    scenarioRefs: refs,
  });
  if (!frontmatter.success) {
    return { status: "skip", reason: `frontmatter: ${frontmatter.error.issues[0]?.message ?? "invalid"}` };
  }
  const comment = BODY_COMMENT.exec(parts.slice(2).join("---"));
  if (comment?.[1] === undefined) {
    return { status: "skip", reason: "missing sentra:bug-note JSON comment" };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(comment[1]);
  } catch {
    return { status: "skip", reason: "bug-note JSON comment is not valid JSON" };
  }
  const body = BugNoteBodySchema.safeParse(raw);
  if (!body.success) {
    return { status: "skip", reason: `body: ${body.error.issues[0]?.message ?? "invalid"}` };
  }
  return { status: "ok", value: { frontmatter: frontmatter.data, body: body.data } };
}
