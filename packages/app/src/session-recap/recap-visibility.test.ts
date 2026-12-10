import { describe, expect, it } from "vitest";
import type { AgentLatestRecap } from "@getpaseo/protocol/messages";
import { selectVisibleRecap, type RecapStreamRow } from "./recap-visibility";

const RECAP: AgentLatestRecap = {
  text: "Fixing the relay timeout. Next, deploy.",
  provider: "claude",
  model: "haiku",
  modelLabel: "Haiku 5.5",
  createdAt: "2026-12-10T10:00:00.000Z",
  afterSeq: 10,
  epoch: "e1",
};

function row(overrides: Partial<RecapStreamRow> = {}): RecapStreamRow {
  return { kind: "assistant_message", timelineCursor: { epoch: "e1", seq: 10 }, ...overrides };
}

function select(
  overrides: Partial<Parameters<typeof selectVisibleRecap>[0]> = {},
): AgentLatestRecap | null {
  return selectVisibleRecap({
    recap: RECAP,
    enabled: true,
    rows: [row({ kind: "user_message", timelineCursor: { epoch: "e1", seq: 8 } }), row()],
    hasPendingSubmission: false,
    ...overrides,
  });
}

describe("selectVisibleRecap", () => {
  it("shows the recap when it covers the last conversation row", () => {
    expect(select()).toBe(RECAP);
  });

  it("hides it when the switch is off", () => {
    expect(select({ enabled: false })).toBeNull();
  });

  it("hides it when there is no recap", () => {
    expect(select({ recap: undefined })).toBeNull();
  });

  it("hides it once a newer user or assistant row exists", () => {
    expect(select({ rows: [row(), row({ timelineCursor: { epoch: "e1", seq: 11 } })] })).toBeNull();
    expect(
      select({ rows: [row({ kind: "user_message", timelineCursor: { epoch: "e1", seq: 12 } })] }),
    ).toBeNull();
  });

  it("ignores newer rows that are not conversation rows", () => {
    expect(
      select({
        rows: [row(), row({ kind: "tool_call", timelineCursor: { epoch: "e1", seq: 15 } })],
      }),
    ).toBe(RECAP);
  });

  it("hides it when the history epoch differs", () => {
    expect(select({ rows: [row({ timelineCursor: { epoch: "e2", seq: 3 } })] })).toBeNull();
  });

  it("hides it while a message is waiting to be sent", () => {
    expect(select({ hasPendingSubmission: true })).toBeNull();
  });

  it("shows it when the stream has no rows to contradict it", () => {
    expect(select({ rows: [] })).toBe(RECAP);
  });
});
