// Every wait of the open path has a deadline, so a stage that never answers cannot leave the
// reader on Loading. The web document and the native host session both arm their waits here and
// start no timer of their own.
export type EpubDeadlinePhase = "startup" | "transfer" | "open" | "unlock" | "page";

/** Starts a timer and returns the function that cancels it. */
export interface EpubTimer {
  start(ms: number, fire: () => void): () => void;
}

export interface EpubDeadlines {
  /** Replaces the running deadline; the new one counts from now. */
  arm(phase: EpubDeadlinePhase): void;
  /** A reply arrived. */
  clear(): void;
  /** The app is in the background: cancel the timer and remember the phase. */
  pause(): void;
  /** Starts a new full deadline for the remembered phase. */
  resume(): void;
  /** After this every call does nothing. */
  dispose(): void;
}

const EPUB_DEADLINE_MS = 30_000;

const defaultTimer: EpubTimer = {
  start(ms, fire) {
    const id = setTimeout(fire, ms);
    return () => clearTimeout(id);
  },
};

export function createEpubDeadlines(input: {
  onTimeout: (phase: EpubDeadlinePhase) => void;
  timer?: EpubTimer;
  ms?: number;
}): EpubDeadlines {
  const timer = input.timer ?? defaultTimer;
  const ms = input.ms ?? EPUB_DEADLINE_MS;
  let phase: EpubDeadlinePhase | null = null;
  let cancel: (() => void) | null = null;
  let disposed = false;

  const stop = () => {
    cancel?.();
    cancel = null;
  };
  const start = (next: EpubDeadlinePhase) => {
    stop();
    phase = next;
    cancel = timer.start(ms, () => {
      cancel = null;
      phase = null;
      input.onTimeout(next);
    });
  };

  return {
    arm(next) {
      if (!disposed) start(next);
    },
    clear() {
      stop();
      phase = null;
    },
    pause() {
      if (!disposed) stop();
    },
    resume() {
      if (!disposed && phase !== null && cancel === null) start(phase);
    },
    dispose() {
      disposed = true;
      stop();
      phase = null;
    },
  };
}
