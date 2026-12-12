import type { ReactElement } from "react";
import type { AudioPlayerProps } from "./audio-model";

/** GPUI has no audio backend; the panel shows "can't be played here" with Download instead. */
export function canPlayAudio(_file: {
  readonly name: string;
  readonly mimeType?: string;
}): boolean {
  return false;
}

export function AudioPlayer(_props: AudioPlayerProps): ReactElement | null {
  return null;
}
