// Ported from t3code (MIT), apps/mobile/src/lib/useMediaVideoPlayback.ts and apps/web/src/components/media/MediaVideoPlayer.tsx @ 5769aab5. See ../LICENSE.t3code

export interface PlaybackContext {
  /** The file tab is shown. */
  readonly panelActive: boolean;
  /** Native: AppState. Web: "background" while `document.hidden`, else "active". */
  readonly appState: "active" | "inactive" | "background";
  /**
   * Web: `document.fullscreenElement` contains the video, or WebKit `webkitDisplayingFullscreen`.
   * Native: between `onFullscreenEnter` and `onFullscreenExit`.
   */
  readonly fullscreen: boolean;
}

/**
 * Pause now? Never resumes. A hidden tab and an inactive app pause even in fullscreen; a
 * backgrounded app pauses only outside fullscreen (Android reports its fullscreen activity as
 * background).
 */
export function shouldPauseVideo(context: PlaybackContext): boolean {
  if (!context.panelActive) return true;
  if (context.appState === "inactive") return true;
  if (context.appState === "background") return !context.fullscreen;
  return false;
}

/** Playback just started: stop it? Fullscreen playback is never stopped here. */
export function shouldStopLatePlay(context: PlaybackContext): boolean {
  return !context.fullscreen && (!context.panelActive || context.appState !== "active");
}
