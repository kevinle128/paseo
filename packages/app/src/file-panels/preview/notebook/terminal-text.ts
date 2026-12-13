// Ported from t3code (MIT), packages/shared/src/terminalOutput.ts, packages/shared/src/notebookOutput.ts @ 5769aab5. See ../LICENSE.t3code
/* oxlint-disable complexity, max-depth, no-nested-ternary, no-control-regex, no-shadow, no-unmodified-loop-condition, unicorn/no-array-reverse -- Ported terminal replay. Its branches and patterns carry the exact column and escape handling that the tests pin. */
import { eastAsianWidth } from "get-east-asian-width";

/** Canonical SGR parameters; empty means default style. */
interface Run {
  readonly pen: string;
  readonly text: string;
}

type Line = ReadonlyArray<Run>;

const ESC = "\u001b";

const ZERO_WIDTH = /[\p{Mark}\p{Default_Ignorable_Code_Point}]/u;

const ASCII = /^[\x00-\x7f]*$/u;

const LEADING_MARKS = /^[\p{Mark}\p{Default_Ignorable_Code_Point}]*/u;

function characterWidth(character: string): number {
  return ZERO_WIDTH.test(character) ? 0 : eastAsianWidth(character.codePointAt(0)!);
}

function textWidth(text: string): number {
  if (ASCII.test(text)) return text.length;
  let width = 0;
  for (const character of text) width += characterWidth(character);
  return width;
}

function sliceLine(
  line: Line,
  start: number,
  end: number,
  includeLeadingMarks = start === 0 && end > 0,
): Array<Run> {
  const out: Array<Run> = [];
  let col = 0;
  let base = 0;
  let baseEnd = 0;
  for (const run of line) {
    if (ASCII.test(run.text)) {
      const runEnd = col + run.text.length;
      if (runEnd > start && col < end) {
        pushRun(out, {
          pen: run.pen,
          text: run.text.slice(Math.max(0, start - col), Math.min(run.text.length, end - col)),
        });
      }
      base = runEnd - 1;
      baseEnd = runEnd;
      col = runEnd;
      continue;
    }
    let text = "";
    for (const character of run.text) {
      const width = characterWidth(character);
      if (width > 0) {
        base = col;
        baseEnd = col + width;
      }
      if (width === 0) {
        const keep =
          baseEnd === 0 ? includeLeadingMarks : base >= start && base < end && baseEnd <= end;
        if (keep) text += character;
      } else if (col < end && col + width > start) {
        // Overwriting either half of a wide glyph clears that glyph's other cell.
        text +=
          col >= start && col + width <= end
            ? character
            : " ".repeat(Math.min(end, col + width) - Math.max(start, col));
      }
      col += width;
    }
    pushRun(out, { pen: run.pen, text });
  }
  return out;
}

function pushRun(runs: Array<Run>, run: Run): void {
  if (run.text.length === 0) return;
  const last = runs.at(-1);
  if (last !== undefined && last.pen === run.pen) {
    runs[runs.length - 1] = { pen: last.pen, text: last.text + run.text };
  } else {
    runs.push(run);
  }
}

const STRING_SEQUENCE_INTRODUCERS = new Set(["]", "P", "X", "_", "^"]);

/** Length of a complete escape sequence whose introducer follows `index`, or -1 if unfinished. */
function escapeLength(input: string, index: number, next = input[index + 1]): number {
  if (next === undefined) return -1;
  // A second ESC restarts the sequence.
  if (next === ESC) return 1;
  if (next === "[") {
    for (let cursor = index + 2; cursor < input.length; cursor += 1) {
      const code = input.charCodeAt(cursor);
      // Like xterm.js, a new ESC cancels an unfinished CSI so the next sequence parses intact.
      if (code === 0x1b) return cursor - index;
      // CAN and SUB cancel the CSI and are consumed.
      if (code === 0x18 || code === 0x1a) return cursor - index + 1;
      if (code >= 0x40 && code <= 0x7e) return cursor - index + 1;
      // Like xterm.js, a non-ASCII code point aborts the CSI and is consumed, both halves of a surrogate pair.
      if (code >= 0x80) {
        if (code >= 0xd800 && code <= 0xdbff) {
          if (cursor + 1 >= input.length) return -1;
          const low = input.charCodeAt(cursor + 1);
          if (low >= 0xdc00 && low <= 0xdfff) return cursor - index + 2;
        }
        return cursor - index + 1;
      }
    }
    return -1;
  }
  if (STRING_SEQUENCE_INTRODUCERS.has(next)) {
    // ST (and BEL for OSC) ends string sequences; also stop at newlines so stray binary introducers cannot hide later output.
    for (let cursor = index + 2; cursor < input.length; cursor += 1) {
      if (next === "]" && input[cursor] === "\u0007") return cursor - index + 1;
      if ("\u0018\u001a\u009c".includes(input[cursor]!)) return cursor - index + 1;
      if (input[cursor] === "\n") return cursor - index;
      // Like xterm.js, an ESC that does not start ST ends the string and begins the next sequence.
      if (input[cursor] === ESC) {
        if (cursor + 1 >= input.length) return -1;
        return input[cursor + 1] === "\\" ? cursor - index + 2 : cursor - index;
      }
    }
    return -1;
  }
  // ECMA-35: any intermediate bytes (0x20-0x2F, e.g. charset designations, DECALN) precede one final byte.
  // NUL padding between them is skipped, as xterm.js does.
  let cursor = index + 1;
  while (cursor < input.length) {
    const code = input.charCodeAt(cursor);
    if (code !== 0x00 && (code < 0x20 || code > 0x2f)) break;
    cursor += 1;
  }
  if (cursor >= input.length) return -1;
  // After intermediates, a control or ESC is not a final byte; end before it so it is still processed.
  const final = input.charCodeAt(cursor);
  if (cursor > index + 1 && (final < 0x30 || final > 0x7e)) return cursor - index;
  if (final >= 0xd800 && final <= 0xdbff) {
    if (cursor + 1 >= input.length) return -1;
    const low = input.charCodeAt(cursor + 1);
    if (low >= 0xdc00 && low <= 0xdfff) return cursor - index + 2;
  }
  return cursor - index + 1;
}

// Colours and the cursor, erase and mode controls a saved transcript cannot replay, plus
// charset designations (`tput sgr0` emits ESC ( B) and cursor save/restore and keypad modes.
const PLAIN_TEXT_ESCAPES = new RegExp(`${ESC}(?:\\[[0-?]*[ -/]*[@-~]|[ -/]+[0-~]|[78=>])`, "gu");

export function terminalOutputPlainText(text: string): string {
  return text.replace(PLAIN_TEXT_ESCAPES, "");
}

// tqdm redraws a progress bar after a carriage return; JupyterLab shows only what the last
// redraws leave on the line. Walking the frames from the last keeps this linear.
function lastFrame(line: string): string {
  const frames = line.split("\r");
  let row = frames.pop()!;
  if (frames.length === 0) return row;
  // A tab can skip over cells left by an earlier frame.
  if (line.includes("\t")) return replaySavedLine(line, "redraw") ?? row;
  let width = textWidth(row);
  // Marks before a line's first glyph survive every later repaint, as in appendTerminalOutput.
  let leadingMarks = "";
  for (const frame of frames.reverse()) {
    leadingMarks = LEADING_MARKS.exec(frame)![0] + leadingMarks;
    const frameWidth = textWidth(frame);
    if (frameWidth <= width) continue;
    row += sliceLine([{ pen: "", text: frame }], width, frameWidth, false)[0]?.text ?? "";
    width = frameWidth;
  }
  return leadingMarks + row;
}

export function terminalOutputCollapseRedraws(text: string): string {
  return /\r(?!\n)/.test(text)
    ? text.replaceAll("\r\n", "\n").split("\n").map(lastFrame).join("\n")
    : text;
}

const SAVED_CSI = /(?:\u001b\0*\[|\u009b)([0-?\0]*)([ -/][ -/\0]*)?([@-~])/uy;

const SAVED_STRING_END = /\u001b(?:\0*\\)?|\u009c|[\u0018\u001a]/gu;

const SAVED_OSC_END = /\u001b(?:\0*\\)?|\u009c|[\u0007\u0018\u001a]/gu;

const SAVED_TAB_WIDTH = 8;

// A cursor move may reach this column on any line, as on a standard 80-column terminal.
const SAVED_MIN_COLUMNS = 80;

/** Replays saved horizontal edits in original columns, without a terminal scrollback limit.
 * Undefined when erases would revisit too many columns, so hostile input stays linear. */
export function terminalOutputReplayLineEdits(line: string): string | undefined {
  return replaySavedLine(line, "edits");
}

function replaySavedLine(line: string, mode: "edits" | "redraw"): string | undefined {
  const replayEdits = mode === "edits";
  const columnLimit = line.length + (line.split("\t").length - 1) * (SAVED_TAB_WIDTH - 1);
  // Zero is blank, one continues a wide glyph, and other values encode code points.
  let columns = new Uint32Array(0);
  const prefixes = new Map<number, string>();
  const suffixes = new Map<number, string>();
  let base: number | undefined;
  let wrotePrefix = false;
  let length = 0;
  let col = 0;
  let savedCol: number | undefined;
  // Columns in the cleared prefix are blank except for the span written since the erase.
  let clearedPrefix = 0;
  let dirtyStart = Infinity;
  let dirtyEnd = 0;
  let plainParts: string[] | undefined = replayEdits ? [] : undefined;
  let plainStart = 0;
  // Cursor moves reach SAVED_MIN_COLUMNS on any line, so erases may revisit that many columns.
  let eraseBudget = 4 * Math.max(columnLimit, SAVED_MIN_COLUMNS);

  const skipControl = (start: number, end: number) => {
    if (start > plainStart) plainParts?.push(line.slice(plainStart, start));
    plainStart = end;
  };

  const moveTo = (next: number) => {
    base = undefined;
    wrotePrefix = false;
    col = next;
  };

  const clearBoundary = (at: number) => {
    if (columns[at] !== 1) return;
    suffixes.delete(at - 1);
    columns[at - 1] = 0;
    columns[at] = 0;
  };

  const clearRange = (start: number, end: number): boolean => {
    if (start >= end) return true;
    eraseBudget -= end - start;
    if (eraseBudget < 0) return false;
    columns.fill(0, start, end);
    if (prefixes.size > 0 || suffixes.size > 0) {
      for (let at = start; at < end; at += 1) {
        prefixes.delete(at);
        suffixes.delete(at);
      }
    }
    return true;
  };

  const erase = (mode: number): boolean => {
    plainParts = undefined;
    // Each erase may clear a short line padded to SAVED_MIN_COLUMNS; the command count keeps this linear.
    eraseBudget += SAVED_MIN_COLUMNS;
    if (mode !== 0) base = undefined;
    wrotePrefix = false;
    if (mode === 2) {
      eraseBudget -= length;
      if (eraseBudget < 0) return false;
      columns.fill(0, 0, length);
      length = 0;
      clearedPrefix = 0;
      dirtyStart = Infinity;
      dirtyEnd = 0;
      prefixes.clear();
      suffixes.clear();
      return true;
    }
    const boundary = Math.min(length, mode === 0 ? col : col + 1);
    if (mode === 0) {
      prefixes.delete(length);
      clearBoundary(boundary);
      if (!clearRange(boundary, length)) return false;
      length = boundary;
      clearedPrefix = Math.min(clearedPrefix, boundary);
      dirtyEnd = Math.min(dirtyEnd, boundary);
    } else {
      clearBoundary(boundary);
      if (!clearRange(dirtyStart, Math.min(dirtyEnd, boundary))) return false;
      if (!clearRange(clearedPrefix, boundary)) return false;
      clearedPrefix = Math.max(clearedPrefix, boundary);
      dirtyStart = Math.max(dirtyStart, boundary);
    }
    if (dirtyStart >= dirtyEnd) {
      dirtyStart = Infinity;
      dirtyEnd = 0;
    }
    return true;
  };

  for (let index = 0; index < line.length; ) {
    const point = line.codePointAt(index)!;
    if (point === 0x1b || (point >= 0x80 && point <= 0x9f)) {
      const start = index;
      SAVED_CSI.lastIndex = index;
      const csi = SAVED_CSI.exec(line);
      if (csi) {
        index = SAVED_CSI.lastIndex;
        skipControl(start, index);
        if (!replayEdits) continue;
        const [, rawParams, intermediates, command] = csi;
        const params = rawParams!.replaceAll("\0", "");
        if (intermediates || !/^[\d;]*$/u.test(params)) continue;
        const [first, second] = params.split(";", 2).map(Number);
        const distance = first || 1;
        if (command === "K" && (first === 0 || first === 1 || first === 2)) {
          if (!erase(first)) return undefined;
        } else if (command === "s") savedCol = col;
        else if (command === "u" && savedCol !== undefined) moveTo(savedCol);
        else if (command === "E" || command === "F") moveTo(0);
        else if ("CDGHf".includes(command!)) {
          if ("CDG".includes(command!)) plainParts = undefined;
          const next =
            command === "C"
              ? col + distance
              : command === "D"
                ? col - distance
                : command === "G"
                  ? distance - 1
                  : (second || 1) - 1;
          // Keep existing columns addressable without expanding short lines far beyond their input.
          moveTo(
            Math.max(0, Math.min(Math.max(length, col, columnLimit, SAVED_MIN_COLUMNS), next)),
          );
        }
        continue;
      }
      const esc = point === 0x1b;
      let introducerIndex = index + 1;
      while (esc && line[introducerIndex] === "\0") introducerIndex += 1;
      const introducer = line[introducerIndex] ?? "";
      const osc = point === 0x9d || (esc && introducer === "]");
      if (
        osc ||
        point === 0x90 ||
        point === 0x98 ||
        point === 0x9e ||
        point === 0x9f ||
        (esc && STRING_SEQUENCE_INTRODUCERS.has(introducer))
      ) {
        const end = osc ? SAVED_OSC_END : SAVED_STRING_END;
        end.lastIndex = esc ? introducerIndex + 1 : index + 1;
        const terminator = end.exec(line);
        // A bare ESC interrupts the string and begins the next command.
        index =
          terminator?.[0] === ESC ? terminator.index : terminator ? end.lastIndex : line.length;
      } else if (esc) {
        if (replayEdits && introducer === "7") savedCol = col;
        else if (replayEdits && introducer === "8" && savedCol !== undefined) moveTo(savedCol);
        const escapeStart = introducerIndex - 1;
        const size = escapeLength(line, escapeStart);
        index = size === -1 ? line.length : escapeStart + size;
      } else index += 1;
      skipControl(start, index);
      continue;
    }
    index += point > 0xffff ? 2 : 1;
    if (point === 0x09) {
      moveTo(col + SAVED_TAB_WIDTH - (col % SAVED_TAB_WIDTH));
      continue;
    }
    if (point < 0x20) {
      base = undefined;
      wrotePrefix = false;
      if (point === 0x0d) col = 0;
      else if (point === 0x08) {
        plainParts = undefined;
        col = Math.max(0, col - 1);
      }
      continue;
    }
    if (point === 0x7f) continue;
    const character = String.fromCodePoint(point);
    const width = characterWidth(character);
    if (col < clearedPrefix) {
      dirtyStart = Math.min(dirtyStart, col);
      dirtyEnd = Math.max(dirtyEnd, Math.min(clearedPrefix, col + Math.max(1, width)));
    }
    if (width === 0) {
      if (base === undefined) {
        prefixes.set(col, (prefixes.get(col) ?? "") + character);
        wrotePrefix = true;
        length = Math.max(length, col);
      } else suffixes.set(base, (suffixes.get(base) ?? "") + character);
      continue;
    }
    const end = col + width;
    if (end > columns.length) {
      const grown = new Uint32Array(Math.max(end, columns.length * 2, 32));
      grown.set(columns);
      columns = grown;
    }
    clearBoundary(col);
    if (columns[end] === 1) columns[end] = 0;
    if (!wrotePrefix) prefixes.delete(col);
    suffixes.delete(col);
    columns[col] = point + 2;
    if (width === 2) {
      columns[col + 1] = 1;
      prefixes.delete(col + 1);
      suffixes.delete(col + 1);
    }
    base = col;
    wrotePrefix = false;
    col = end;
    length = Math.max(length, end);
  }

  // An apparent edit inside a control string does not activate horizontal replay.
  if (plainParts) {
    plainParts.push(line.slice(plainStart));
    return plainParts.join("");
  }

  const parts: string[] = [];
  let text = "";
  for (let at = 0; at < length; at += 1) {
    const cell = columns[at] ?? 0;
    text +=
      (prefixes.get(at) ?? "") +
      (cell === 0 ? " " : cell === 1 ? "" : String.fromCodePoint(cell - 2)) +
      (suffixes.get(at) ?? "");
    if (text.length >= 4096) {
      parts.push(text);
      text = "";
    }
  }
  parts.push(text, prefixes.get(length) ?? "");
  return parts.join("");
}

// 7- and 8-bit escapes and backspace. The replay scanner removes every control it reads, and
// replays a line only when it holds a horizontal edit.
const TERMINAL_CONTROL = /[\u001b\u0080-\u009f\u0008]/u;

// Complete OSC and device control strings, which may span lines, with the terminators the replay
// scanner accepts (NUL-padded ST, and CAN or SUB). Their line breaks are removed before the stream
// is split, so a title or DCS payload with a newline does not leak its later lines. The string
// itself stays for the replay scanner, which reads it as one token that interrupts a pending escape.
const STREAM_STRING_CONTROLS =
  /(?:\u001b\0*\]|\u009d)[^\u0007\u0018\u001a\u001b\u0090\u0098\u009c-\u009f]*(?:[\u0007\u0018\u001a\u009c]|\u001b\0*\\)|(?:\u001b\0*[PX^_]|[\u0090\u0098\u009e\u009f])[^\u0018\u001a\u001b\u0090\u0098\u009c-\u009f]*(?:[\u0018\u001a\u009c]|\u001b\0*\\)/gu;

export function notebookStreamText(
  input: string,
  stripControls: (text: string) => string = terminalOutputPlainText,
): string {
  const text = input.replace(STREAM_STRING_CONTROLS, (control) => control.replace(/[\r\n]/gu, ""));
  if (!TERMINAL_CONTROL.test(text)) return terminalOutputCollapseRedraws(stripControls(text));

  // Replay horizontal edits: erases, backspaces and column moves. Other cursor commands stay
  // out of the replay so a saved stream cannot overwrite previous rows.
  const lines = text.split(/(\r?\n)/u);
  for (let index = 0; index < lines.length; index += 2) {
    const line = lines[index]!;
    lines[index] = TERMINAL_CONTROL.test(line)
      ? (terminalOutputReplayLineEdits(line) ??
        stripControls(line.replace(STREAM_STRING_CONTROLS, "")))
      : stripControls(line);
  }
  return terminalOutputCollapseRedraws(lines.join(""));
}

function notebookStream(output: unknown) {
  if (
    !output ||
    typeof output !== "object" ||
    !("output_type" in output) ||
    output.output_type !== "stream" ||
    !("name" in output) ||
    (output.name !== "stdout" && output.name !== "stderr") ||
    !("text" in output) ||
    (typeof output.text !== "string" && !Array.isArray(output.text)) ||
    "data" in output
  ) {
    return undefined;
  }
  return { name: output.name, text: output.text };
}

export function* notebookOutputGroups(
  outputs: readonly unknown[],
  readText: (value: unknown) => string,
) {
  let streamName: string | undefined;
  let chunks: string[] = [];
  for (const output of outputs) {
    const stream = notebookStream(output);
    if (streamName !== undefined && streamName !== stream?.name) {
      yield { kind: "stream" as const, text: chunks.join("") };
      chunks = [];
    }
    streamName = stream?.name;
    if (stream) chunks.push(readText(stream.text));
    else yield { kind: "output" as const, output };
  }
  if (streamName !== undefined) yield { kind: "stream" as const, text: chunks.join("") };
}
