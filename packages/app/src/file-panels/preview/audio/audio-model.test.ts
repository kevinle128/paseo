import { FileBytesUnavailableError } from "@getpaseo/client/internal/daemon-client";
import { describe, expect, it } from "vitest";
import {
  createPlaybackRequests,
  formatAudioTime,
  nativeAudioFailed,
  readFailure,
  seekTarget,
  shouldRestart,
  type PlaybackTarget,
} from "./audio-model";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: Error): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A typed in-memory player: each seek waits on its own deferred promise. */
class FakePlayer implements PlaybackTarget {
  readonly calls: string[] = [];
  readonly seeks: Deferred<void>[] = [];
  pauseError: Error | null = null;

  play(): void {
    this.calls.push("play");
  }

  pause(): void {
    this.calls.push("pause");
    if (this.pauseError) throw this.pauseError;
  }

  seekTo(seconds: number): Promise<void> {
    this.calls.push(`seek:${seconds}`);
    const seek = deferred<void>();
    this.seeks.push(seek);
    return seek.promise;
  }
}

function openRequests() {
  const player = new FakePlayer();
  const reported: boolean[] = [];
  const requests = createPlaybackRequests(player, (requested) => reported.push(requested));
  return { player, reported, requests };
}

describe("formatAudioTime", () => {
  it("formats minutes and seconds and reads invalid values as zero", () => {
    expect(formatAudioTime(0)).toBe("0:00");
    expect(formatAudioTime(65.9)).toBe("1:05");
    expect(formatAudioTime(600)).toBe("10:00");
    expect(formatAudioTime(Number.NaN)).toBe("0:00");
    expect(formatAudioTime(Number.POSITIVE_INFINITY)).toBe("0:00");
    expect(formatAudioTime(-3)).toBe("0:00");
  });
});

describe("seek, restart and failure rules", () => {
  it("clamps a seek to the start and the end", () => {
    expect(seekTarget({ currentTime: 5, delta: -15, duration: 60 })).toBe(0);
    expect(seekTarget({ currentTime: 50, delta: 15, duration: 60 })).toBe(60);
    expect(seekTarget({ currentTime: 20, delta: 15, duration: 60 })).toBe(35);
  });

  it("restarts after the end only", () => {
    expect(shouldRestart({ didJustFinish: true, currentTime: 0, duration: 0 })).toBe(true);
    expect(shouldRestart({ didJustFinish: false, currentTime: 60, duration: 60 })).toBe(true);
    expect(shouldRestart({ didJustFinish: false, currentTime: 10, duration: 60 })).toBe(false);
    expect(shouldRestart({ didJustFinish: false, currentTime: 0, duration: 0 })).toBe(false);
  });

  it("reports a native failure on error, on failed and on a load timeout", () => {
    expect(nativeAudioFailed({ playbackState: "error", isLoaded: false }, 0)).toBe(true);
    expect(nativeAudioFailed({ playbackState: "failed", isLoaded: true }, 0)).toBe(true);
    expect(nativeAudioFailed({ playbackState: "idle", isLoaded: false }, 15_000)).toBe(true);
    expect(nativeAudioFailed({ playbackState: "idle", isLoaded: false }, 14_999)).toBe(false);
    expect(nativeAudioFailed({ playbackState: "idle", isLoaded: true }, 60_000)).toBe(false);
  });
});

describe("createPlaybackRequests", () => {
  it("drops a pending play when it is cancelled during the restart seek", async () => {
    const { player, reported, requests } = openRequests();

    const play = requests.play(true);
    requests.cancel();
    player.seeks[0]?.resolve();
    await play;

    expect(player.calls).toEqual(["seek:0", "pause"]);
    expect(reported).toEqual([true, false]);
    expect(requests.requested).toBe(false);
  });

  it("plays once when a second request replaces a pending one", async () => {
    const { player, requests } = openRequests();

    const first = requests.play(true);
    const second = requests.play(true);
    player.seeks[1]?.resolve();
    await second;
    player.seeks[0]?.resolve();
    await first;

    expect(player.calls.filter((call) => call === "play")).toHaveLength(1);
  });

  it("clears the request and rejects when the restart seek fails", async () => {
    const { player, requests } = openRequests();

    const play = requests.play(true);
    player.seeks[0]?.reject(new Error("seek failed"));

    await expect(play).rejects.toThrow("seek failed");
    expect(requests.requested).toBe(false);
    expect(player.calls).not.toContain("play");
  });

  it("does not throw when the player is already released", () => {
    const { player, requests } = openRequests();
    player.pauseError = new Error("released");

    expect(() => requests.cancel()).not.toThrow();
  });

  it("ends a cancelled request quietly when its seek then fails", async () => {
    const { player, requests } = openRequests();

    const play = requests.play(true);
    requests.cancel();
    player.seeks[0]?.reject(new Error("seek failed after cancel"));

    await expect(play).resolves.toBeUndefined();
  });

  it("plays at once without a restart", async () => {
    const { player, reported, requests } = openRequests();

    await requests.play(false);

    expect(player.calls).toEqual(["play"]);
    expect(reported).toEqual([true]);
  });
});

describe("readFailure", () => {
  it("shows the load failure text for a read error", () => {
    expect(readFailure(new Error("disk went away"))).toEqual({
      code: "audioLoadFailed",
      message: "audioLoadFailed",
    });
  });

  it("keeps the host update message when the host sent no bytes", () => {
    const error = new FileBytesUnavailableError("/repo/tone.wav");

    expect(readFailure(error)).toEqual({ message: error.message });
    expect(error.message).toContain("Update the host");
  });
});
