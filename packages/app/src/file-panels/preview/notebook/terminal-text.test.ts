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
])(
  "applies horizontal cursor movement and line erases in a notebook stream (%#)",
  (input, expected) => {
    expect(notebookStreamText(input)).toBe(expected);
  },
);

it("bounds cursor padding across many short notebook lines", () => {
  const input = "\u001b[999999999C\u001b[Kb\n\u009b999999999G\u009bKc\n".repeat(200);
  const output = notebookStreamText(input);
  expect(output.length).toBeLessThanOrEqual(input.length + 400);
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
