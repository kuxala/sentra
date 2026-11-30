import os from "node:os";
import type { CDPSession, Page } from "playwright";
import type { ProfileInput } from "@sentra/contracts";

export interface PressKeyParams {
  page: Page;
  /** Playwright key or chord, for example `Enter`, `Control+a`, `Meta+KeyC`. */
  key: string;
  /** The profile's input axis; absent means Playwright's own dispatch, unchanged. */
  input: ProfileInput | undefined;
}

type EditingAction = keyof ProfileInput["editingCommands"];

/** Windows Ctrl chords that are editing commands. Playwright's macOS table maps Ctrl+A/C/V/X to Emacs bindings or nothing. */
const CONTROL_EDITING_KEYS: Readonly<Record<string, EditingAction>> = { a: "selectAll", c: "copy", v: "paste", x: "cut" };

/** CDP `Input.dispatchKeyEvent` modifier bits. */
const MODIFIER_BITS: Readonly<Record<string, number>> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };

interface ParsedChord {
  modifiers: string[];
  /** Lower-case letter or digit. */
  character: string;
}

/** Splits `Control+a` / `Control+KeyA` / `Meta+Digit1`. Anything else (named keys, symbols) returns null. */
function parseChord(key: string): ParsedChord | null {
  const parts = key.split("+");
  const last = parts.pop();
  if (last === undefined || parts.length === 0 || !parts.every((part) => part in MODIFIER_BITS)) {
    return null;
  }
  const match = /^(?:Key([A-Za-z])|Digit([0-9])|([A-Za-z0-9]))$/.exec(last);
  const character = match?.[1] ?? match?.[2] ?? match?.[3];
  return character === undefined ? null : { modifiers: parts, character: character.toLowerCase() };
}

interface DispatchChordParams {
  page: Page;
  chord: ParsedChord;
  commands: string[];
}

async function dispatchChord({ page, chord, commands }: DispatchChordParams): Promise<void> {
  const modifiers = chord.modifiers.reduce((bits, name) => bits | (MODIFIER_BITS[name] ?? 0), 0);
  const isDigit = /[0-9]/.test(chord.character);
  const upper = chord.character.toUpperCase();
  const base = {
    key: chord.character,
    code: isDigit ? `Digit${upper}` : `Key${upper}`,
    windowsVirtualKeyCode: upper.charCodeAt(0),
    modifiers,
  };
  const cdp = await inputSessionFor(page);
  await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...base, commands });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

/**
 * One input CDP session per page, kept for the page's lifetime. Never detached: on Chrome 158, detaching any
 * extra session resets the `navigator.platform` override set by the identity axis (P6 smoke: Win32 -> MacIntel
 * after a per-press session was detached), while the UA string survives.
 */
const inputSessions = new WeakMap<Page, Promise<CDPSession>>();

function inputSessionFor(page: Page): Promise<CDPSession> {
  let session = inputSessions.get(page);
  if (session === undefined) {
    session = page.context().newCDPSession(page);
    inputSessions.set(page, session);
  }
  return session;
}

/**
 * Presses a key the way the profile's OS would. Only a `control` primary modifier on a macOS host changes
 * anything: there, Ctrl+A/C/V/X dispatch as the profile's editing commands (E6: command-bearing CDP key events)
 * and every other Ctrl or Meta chord on a letter/digit is dispatched with no editing command, so the macOS
 * bindings (Cmd+A select all, Ctrl+A line start) do not fire. Named keys and unmodified keys use Playwright.
 * The page still sees ordinary trusted keydown/keyup events with the requested modifiers.
 */
export async function pressKey({ page, key, input }: PressKeyParams): Promise<void> {
  const chord = input?.primaryModifier === "control" && os.platform() === "darwin" ? parseChord(key) : null;
  if (input === undefined || chord === null) {
    await page.keyboard.press(key);
    return;
  }
  const onlyControl = chord.modifiers.length === 1 && chord.modifiers[0] === "Control";
  const action = onlyControl ? CONTROL_EDITING_KEYS[chord.character] : undefined;
  await dispatchChord({ page, chord, commands: action === undefined ? [] : [input.editingCommands[action]] });
}
