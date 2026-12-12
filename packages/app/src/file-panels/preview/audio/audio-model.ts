// Ported from t3code (https://github.com/pingdotgg/t3code, apps/mobile/src/features/files/AudioFilePreview.tsx, apps/mobile/src/lib/audioSession.ts).
// Copyright (c) 2026 T3 Tools Inc. MIT License; full notice in file-panels/preview/LICENSE.t3code.
// The audio panel's logic with no React and no platform imports, so it runs in unit tests.
import { FileBytesUnavailableError } from "@getpaseo/client/internal/daemon-client";
import { AUDIO_FILE_LOAD_TIMEOUT_MS } from "@/audio/file-playback";
import type { PreviewFailure } from "../preview-failure";

export interface AudioPlayerProps {
  readonly src: string;
  readonly name: string;
  /** Called once when the current `src` cannot load or decode. */
  readonly onError: () => void;
  /** False while the file tab is hidden but kept mounted: playback pauses and stays paused. */
  readonly active?: boolean;
}

/** `m:ss`; a value that is not a finite, non-negative number reads `0:00`. */
export function formatAudioTime(seconds: number): string {
  const value = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")}`;
}

export function seekTarget(input: {
  currentTime: number;
  delta: number;
  duration: number;
}): number {
  return Math.min(input.duration, Math.max(0, input.currentTime + input.delta));
}

/** Play after the end starts again from the beginning. */
export function shouldRestart(status: {
  didJustFinish: boolean;
  currentTime: number;
  duration: number;
}): boolean {
  return status.didJustFinish || (status.duration > 0 && status.currentTime >= status.duration);
}

export function nativeAudioFailed(
  status: { playbackState: string; isLoaded: boolean },
  waitedMs: number,
): boolean {
  if (status.playbackState === "error" || status.playbackState === "failed") return true;
  return !status.isLoaded && waitedMs >= AUDIO_FILE_LOAD_TIMEOUT_MS;
}

export interface PlaybackTarget {
  play(): void;
  pause(): void;
  seekTo(seconds: number): Promise<void>;
}

/**
 * Tracks whether the user asked to play. A play that waits on a seek is dropped when the user
 * pauses, the app goes to the background, the source changes or the panel unmounts, so sound never
 * starts after the user left.
 */
export function createPlaybackRequests(
  player: PlaybackTarget,
  onRequestedChange: (requested: boolean) => void,
): { readonly requested: boolean; play(restart: boolean): Promise<void>; cancel(): void } {
  let generation = 0;
  let requested = false;
  const setRequested = (value: boolean) => {
    requested = value;
    onRequestedChange(value);
  };
  return {
    get requested() {
      return requested;
    },
    async play(restart) {
      const current = ++generation;
      setRequested(true);
      if (restart) {
        try {
          await player.seekTo(0);
        } catch (error) {
          // A cancelled or replaced request ends quietly; only the current one reports a failure.
          if (current !== generation) return;
          setRequested(false);
          throw error;
        }
      }
      if (current !== generation) return;
      player.play();
    },
    cancel() {
      generation += 1;
      setRequested(false);
      try {
        player.pause();
      } catch {
        // The native player can already be released when the panel unmounts.
      }
    },
  };
}

/**
 * The failure to show for a read error: "Unable to load audio", except a host that sent no bytes,
 * whose message tells the user to update it.
 */
export function readFailure(error: Error): PreviewFailure {
  if (error instanceof FileBytesUnavailableError) return { message: error.message };
  return { code: "audioLoadFailed", message: "audioLoadFailed" };
}
