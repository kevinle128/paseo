import { describe, expect, it } from "vitest";
import { shouldPauseVideo, shouldStopLatePlay, type PlaybackContext } from "./playback-gate";

type Row = [PlaybackContext["panelActive"], PlaybackContext["appState"], boolean, boolean, boolean];

// panelActive, appState, fullscreen, expected shouldPauseVideo, expected shouldStopLatePlay
const ROWS: Row[] = [
  [true, "active", false, false, false],
  [true, "active", true, false, false],
  [true, "inactive", false, true, true],
  [true, "inactive", true, true, false],
  [true, "background", false, true, true],
  [true, "background", true, false, false],
  [false, "active", false, true, true],
  [false, "active", true, true, false],
  [false, "inactive", false, true, true],
  [false, "inactive", true, true, false],
  [false, "background", false, true, true],
  [false, "background", true, true, false],
];

function context(row: Row): PlaybackContext {
  return { panelActive: row[0], appState: row[1], fullscreen: row[2] };
}

describe("playback gate", () => {
  it("covers all 12 combinations", () => {
    expect(ROWS).toHaveLength(12);
  });

  it.each(ROWS)(
    "panelActive=%s appState=%s fullscreen=%s: pause=%s, stop late play=%s",
    (...row) => {
      expect(shouldPauseVideo(context(row))).toBe(row[3]);
      expect(shouldStopLatePlay(context(row))).toBe(row[4]);
    },
  );

  it("hidden tab in fullscreen pauses", () => {
    expect(shouldPauseVideo({ panelActive: false, appState: "active", fullscreen: true })).toBe(
      true,
    );
  });

  it("inactive app in fullscreen pauses", () => {
    expect(shouldPauseVideo({ panelActive: true, appState: "inactive", fullscreen: true })).toBe(
      true,
    );
  });

  it("background in fullscreen does not pause", () => {
    expect(shouldPauseVideo({ panelActive: true, appState: "background", fullscreen: true })).toBe(
      false,
    );
  });

  it("fullscreen exit while in background pauses", () => {
    expect(shouldPauseVideo({ panelActive: true, appState: "background", fullscreen: false })).toBe(
      true,
    );
  });

  it("late play in fullscreen on a hidden tab is not stopped", () => {
    expect(shouldStopLatePlay({ panelActive: false, appState: "active", fullscreen: true })).toBe(
      false,
    );
  });

  it("late play on a hidden tab is stopped", () => {
    expect(shouldStopLatePlay({ panelActive: false, appState: "active", fullscreen: false })).toBe(
      true,
    );
  });
});
