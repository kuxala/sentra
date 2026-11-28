import { InterpretOutputSchema } from "@sentra/contracts";
import type { BuiltInProfileId, CommentCommand } from "@sentra/contracts";
import type { ModelProvider } from "@sentra/model-provider";
import { buildInterpretMessages } from "./interpret-command-prompt";

/**
 * Turns one `@sentra` PR comment into a `CommentCommand`.
 *
 * The deterministic keyword parser decides the command kind and the customer types; it reads
 * only the first line after `@sentra`. The model is a fallback for flow words that match no
 * test name, and it may only choose from the real test names, validated after it answers.
 */

const SENTRA_TOKEN = /@sentra\b/i;
/** Punctuation is dropped, except `?` because "what did you test?" is a command. */
const PUNCTUATION = /[^\p{L}\p{N}\s?]/gu;
const EXPLAIN_MAX_CHARS = 80;
const MAX_TEST_NAMES = 20;

/** Keys are the words after punctuation is dropped (`double-click` becomes `doubleclick`). */
const PROFILE_WORDS = new Map<string, BuiltInProfileId>([
  ["desktop", "desktop-baseline"],
  ["mobile", "mobile-layout"],
  ["phone", "mobile-layout"],
  ["touch", "mobile-layout"],
  ["slow", "slow-connection"],
  ["outage", "service-failure"],
  ["error", "service-failure"],
  ["failure", "service-failure"],
  ["impatient", "impatient-user"],
  ["doubleclick", "impatient-user"],
]);

const IGNORED_WORDS = new Set(["on", "as", "the", "a", "an", "and", "with", "flow", "page"]);

export interface AvailableTest {
  name: string;
  texts: string[];
}

export interface ParsedCommand {
  command: CommentCommand | null;
  freeWords: string[];
}

export interface ParseCommandTextInput {
  body: string;
}

export interface InterpretCommandInput {
  body: string;
  availableTests: AvailableTest[];
  provider: ModelProvider | null;
}

interface MatchTestsInput {
  freeWords: string[];
  availableTests: AvailableTest[];
}

interface ScopedCandidateInput {
  text: string;
}

interface HaystackInput {
  test: AvailableTest;
}

interface NoMatchHelpInput {
  freeWords: string[];
}

interface AskProviderInput {
  freeWords: string[];
  availableTests: AvailableTest[];
  provider: ModelProvider;
}

interface SelectAvailableNamesInput {
  requested: string[];
  availableTests: AvailableTest[];
}

interface ScopedCommandInput {
  freeWords: string[];
  testNames: string[];
  profiles: BuiltInProfileId[];
  availableTests: AvailableTest[];
}

/** The command line after the first `@sentra`, lowercased and without punctuation. `null` = no token. */
function normalizeCommandText({ body }: ParseCommandTextInput): string | null {
  const match = SENTRA_TOKEN.exec(body);
  if (match === null) {
    return null;
  }
  const afterToken = body.slice(match.index + match[0].length);
  const lineEnd = afterToken.indexOf("\n");
  const line = lineEnd === -1 ? afterToken : afterToken.slice(0, lineEnd);
  return line
    .toLowerCase()
    .replace(PUNCTUATION, "")
    .replace(/\s+/g, " ")
    .trim();
}

function scopedCandidate({ text }: ScopedCandidateInput): ParsedCommand {
  const profiles: BuiltInProfileId[] = [];
  const freeWords: string[] = [];
  for (const word of text.slice("test ".length).split(" ")) {
    if (word.length === 0) {
      continue;
    }
    const profile = PROFILE_WORDS.get(word);
    if (profile !== undefined) {
      if (!profiles.includes(profile)) {
        profiles.push(profile);
      }
      continue;
    }
    if (IGNORED_WORDS.has(word) || freeWords.includes(word)) {
      continue;
    }
    freeWords.push(word);
  }
  return {
    command: { kind: "test-scoped", testNames: [], profiles, unmatchedWords: [] },
    freeWords,
  };
}

/** Deterministic parse. Never calls the model. */
export function parseCommandText({ body }: ParseCommandTextInput): ParsedCommand {
  const text = normalizeCommandText({ body });
  if (text === null) {
    return { command: null, freeWords: [] };
  }
  if (text === "review" || text === "review this" || text === "test" || text === "run") {
    return { command: { kind: "test" }, freeWords: [] };
  }
  if (text === "retest" || text === "test again") {
    return { command: { kind: "retest" }, freeWords: [] };
  }
  if (text === "explain" || text.startsWith("explain ")) {
    const problemRef = text.slice("explain".length).trim();
    if (problemRef.length === 0) {
      return {
        command: { kind: "help", reason: "explain needs a problem number or name" },
        freeWords: [],
      };
    }
    return { command: { kind: "explain", problemRef: problemRef.slice(0, EXPLAIN_MAX_CHARS) }, freeWords: [] };
  }
  if (text.includes("what did you test") || text.includes("coverage")) {
    return { command: { kind: "coverage" }, freeWords: [] };
  }
  if (text.startsWith("test ")) {
    return scopedCandidate({ text });
  }
  return { command: { kind: "help", reason: "I did not understand that command" }, freeWords: [] };
}

function haystackOf({ test }: HaystackInput): string[] {
  return [test.name, ...test.texts].map((value) => value.toLowerCase());
}

/** Test names whose name or step text contains any free word, in the available-test order. */
function matchTests({ freeWords, availableTests }: MatchTestsInput): string[] {
  const names = availableTests
    .filter((test) => {
      const haystack = haystackOf({ test });
      return freeWords.some((word) => haystack.some((value) => value.includes(word)));
    })
    .map((test) => test.name);
  return [...new Set(names)].slice(0, MAX_TEST_NAMES);
}

/** Model names that exist in the real list, in the available-test order. */
function selectAvailableNames({ requested, availableTests }: SelectAvailableNamesInput): string[] {
  const wanted = new Set(requested.map((name) => name.toLowerCase()));
  return availableTests
    .filter((test) => wanted.has(test.name.toLowerCase()))
    .map((test) => test.name)
    .slice(0, MAX_TEST_NAMES);
}

function scopedCommand({ freeWords, testNames, profiles, availableTests }: ScopedCommandInput): CommentCommand {
  const selected = availableTests.filter((test) => testNames.includes(test.name));
  const unmatchedWords = freeWords.filter((word) => {
    return !selected.some((test) => haystackOf({ test }).some((value) => value.includes(word)));
  });
  return { kind: "test-scoped", testNames, profiles, unmatchedWords };
}

function noMatchHelp({ freeWords }: NoMatchHelpInput): CommentCommand {
  return { kind: "help", reason: `no test matches '${freeWords.join(" ")}'` };
}

/** One model call; returns only names that exist in the real list, or `null` for anything unusable. */
async function askProvider({ freeWords, availableTests, provider }: AskProviderInput): Promise<string[] | null> {
  const result = await provider.chat({
    purpose: "interpret",
    messages: buildInterpretMessages({
      freeWords,
      availableNames: availableTests.map((test) => test.name),
    }),
    maxOutputTokens: 300,
    responseFormat: "json",
  });
  if (result.kind !== "ok") {
    return null;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(result.response.content) as unknown;
  } catch {
    return null;
  }
  const output = InterpretOutputSchema.safeParse(raw);
  if (!output.success) {
    return null;
  }
  const testNames = selectAvailableNames({ requested: output.data.testNames, availableTests });
  return testNames.length === 0 ? null : testNames;
}

export async function interpretCommand({
  body,
  availableTests,
  provider,
}: InterpretCommandInput): Promise<CommentCommand> {
  const parsed = parseCommandText({ body });
  const command = parsed.command;
  if (command === null) {
    return { kind: "help", reason: "I did not understand that command" };
  }
  if (command.kind !== "test-scoped" || parsed.freeWords.length === 0) {
    return command;
  }

  const deterministic = matchTests({ freeWords: parsed.freeWords, availableTests });
  if (deterministic.length > 0) {
    return scopedCommand({
      freeWords: parsed.freeWords,
      testNames: deterministic,
      profiles: command.profiles,
      availableTests,
    });
  }

  if (provider !== null) {
    const fromModel = await askProvider({ freeWords: parsed.freeWords, availableTests, provider });
    if (fromModel !== null) {
      return scopedCommand({
        freeWords: parsed.freeWords,
        testNames: fromModel,
        profiles: command.profiles,
        availableTests,
      });
    }
  }

  return noMatchHelp({ freeWords: parsed.freeWords });
}
