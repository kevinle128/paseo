// Ported from t3code (MIT), packages/shared/src/notebookOutput.test.ts, packages/shared/src/terminalOutput.test.ts @ 5769aab5. See ../LICENSE.t3code
import { expect, it } from "vitest";
import { notebookStreamText, terminalOutputCollapseRedraws } from "./terminal-text";

it.each([
  ["Processing…\r\u001b[2KDone", "Done"],
  ["Status: waiting\r\u001b[9G\u001b[Kdone", "Status: done"],
  ["10%\b\b\b20%\b\b\b30%", "30%"],
  ["10%\u001b[3D20%", "20%"],
  ["\u001b[1mbold\u001b(B\u001b[m text\n", "bold text\n"],
  ["\u001b8\ra\n", "a\n"],
  ["\u001b[20Gx", `${" ".repeat(19)}x`],
])(
  "applies horizontal cursor movement and line erases in a notebook stream (%#)",
  (input, expected) => {
    expect(notebookStreamText(input)).toBe(expected);
  },
);

it("bounds cursor padding across many short notebook lines", () => {
  const input = "\u001b[999999999C\u001b[Kb\n\u009b999999999G\u009bKc\n".repeat(200);
  const output = notebookStreamText(input);
  // At most the minimum replay width of padding per line.
  expect(output.length).toBeLessThanOrEqual(input.length + 400 * 80);
  expect(
    output
      .trim()
      .split("\n")
      .map((line) => line.trimStart()),
  ).toEqual(Array.from({ length: 200 }, () => ["b", "c"]).flat());
});

it("uses terminal columns for a saved redraw", () => {
  expect(terminalOutputCollapseRedraws("12345\r进度")).toBe("进度5");
});

it.each([
  ["\u009b31mred\u009b0m done\n", "red done\n"],
  ["a\u001bPq#0;2;0;0;0\u001b\\b\n", "ab\n"],
  ["a\u0090q#0\u009cb\n", "ab\n"],
])("removes controls from a notebook stream with no cursor edit (%#)", (input, expected) => {
  expect(notebookStreamText(input)).toBe(expected);
});

it("erases a full line after a move to column 80", () => {
  expect(notebookStreamText("\u001b[80Gx\u001b[2K\n")).toBe("\n");
});

it.each([
  ["a\u001b]0;ti\ntle\u0007b\nc\n", "ab\nc\n"],
  ["a\u009d0;ti\ntle\u009cb\nc\n", "ab\nc\n"],
  ["a\u001bPq#0\n#1\u001b\\b\nc\n", "ab\nc\n"],
  ["a\u0090q#0\n#1\u009cb\u001b[Dc\n", "ac\n"],
  ["a\u001b]0;ti\ntle\u001b\0\\b\nc\n", "ab\nc\n"],
  ["a\u001b]0;ti\ntle\u0018b\nc\n", "ab\nc\n"],
  ["a\u001bPq#0\n#1\u001ab\nc\n", "ab\nc\n"],
])("removes a control string that spans lines (%#)", (input, expected) => {
  expect(notebookStreamText(input)).toBe(expected);
});

it("keeps a control string as the interruption of an unfinished escape", () => {
  expect(notebookStreamText("ab\u001b[\u001b]0;ti\ntle\u0007K\n")).toBe("abK\n");
});

it("replays several short redraws at column 80 on one saved line", () => {
  expect(notebookStreamText("\u001b[80Gx\u001b[2K".repeat(8) + "\rdone\n")).toBe("done\n");
});
