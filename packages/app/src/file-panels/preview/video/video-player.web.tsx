// Ported from t3code (MIT), apps/web/src/components/media/MediaVideoPlayer.tsx @ 5769aab5. See ../LICENSE.t3code
import { useCallback, useEffect, useRef, useState, type SyntheticEvent } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { prepareVideoFirstFrame } from "./first-frame";
import { shouldPauseVideo, shouldStopLatePlay, type PlaybackContext } from "./playback-gate";
import type { VideoPlayerProps } from "./video-player.types";

const videoStyle = {
  maxWidth: "100%",
  maxHeight: "100%",
  objectFit: "contain",
  backgroundColor: "black",
} as const;

interface Copy {
  /** The URL the panel gave, which is the file's revision. */
  readonly src: string;
  /** This player's own object URL for the same bytes. */
  readonly url: string;
}

function isFullscreen(video: HTMLVideoElement): boolean {
  // Native fullscreen can hide the inline page while this video is still visible.
  return (
    document.fullscreenElement?.contains(video) === true ||
    ("webkitDisplayingFullscreen" in video && video.webkitDisplayingFullscreen === true)
  );
}

/**
 * The player works on its own object URL of the bytes. The panel's URL is released as soon as a
 * newer version resolves, but a playing element must keep reading the old bytes (a seek in a
 * partly buffered file reads them again), so the old copy lives until the element swaps to the
 * new one. A new URL means a new file version; it loads once playback pauses, so a change on
 * disk never cuts off what the user is watching. The player never starts playback itself.
 */
export function VideoPlayer({ uri, label, panelActive, onError, testID }: VideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [latest, setLatest] = useState<Copy | null>(null);
  const [shown, setShown] = useState<Copy | null>(null);
  const [playing, setPlaying] = useState(false);
  const owned = useRef(new Set<string>());
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const panelActiveRef = useRef(panelActive);
  panelActiveRef.current = panelActive;
  const reportedUri = useRef<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const urls = owned.current;
    const copy = async () => {
      try {
        const response = await fetch(uri, { signal: controller.signal });
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        const url = URL.createObjectURL(blob);
        urls.add(url);
        setLatest({ src: uri, url });
      } catch {
        if (!controller.signal.aborted) onErrorRef.current(uri);
      }
    };
    void copy();
    return () => controller.abort();
  }, [uri]);

  if (latest && (shown === null || (shown.src !== latest.src && !playing))) setShown(latest);

  // A copy is released once the element no longer plays it and it is no longer the newest.
  useEffect(() => {
    for (const url of owned.current) {
      if (url !== shown?.url && url !== latest?.url) {
        URL.revokeObjectURL(url);
        owned.current.delete(url);
      }
    }
  }, [shown, latest]);
  useEffect(() => {
    const urls = owned.current;
    return () => {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  const context = useCallback((video: HTMLVideoElement): PlaybackContext => {
    return {
      panelActive: panelActiveRef.current,
      appState: document.hidden ? "background" : "active",
      fullscreen: isFullscreen(video),
    };
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const enforce = () => {
      if (shouldPauseVideo(context(video))) video.pause();
    };
    document.addEventListener("visibilitychange", enforce);
    document.addEventListener("fullscreenchange", enforce);
    video.addEventListener("webkitendfullscreen", enforce);
    return () => {
      document.removeEventListener("visibilitychange", enforce);
      document.removeEventListener("fullscreenchange", enforce);
      video.removeEventListener("webkitendfullscreen", enforce);
      video.pause();
    };
  }, [context]);

  useEffect(() => {
    const video = videoRef.current;
    if (video && shouldPauseVideo(context(video))) video.pause();
  }, [context, panelActive]);

  const handleLoadedMetadata = useCallback((event: SyntheticEvent<HTMLVideoElement>) => {
    prepareVideoFirstFrame(event.currentTarget);
  }, []);
  const handlePlay = useCallback(
    (event: SyntheticEvent<HTMLVideoElement>) => {
      setPlaying(true);
      // Playback that starts after a pause condition began is stopped, not left running.
      if (shouldStopLatePlay(context(event.currentTarget))) event.currentTarget.pause();
    },
    [context],
  );
  const handlePause = useCallback(() => setPlaying(false), []);
  const handleError = useCallback(() => {
    setPlaying(false);
    if (shown?.src === uri) {
      if (reportedUri.current === uri) return;
      reportedUri.current = uri;
      onErrorRef.current(uri);
    } else if (latest) setShown(latest);
  }, [shown, uri, latest]);

  return (
    <View style={styles.container}>
      <video
        ref={videoRef}
        src={shown?.url}
        aria-label={label}
        controls
        playsInline
        preload="metadata"
        data-testid={testID}
        data-pending-version={String(latest !== null && latest.src !== shown?.src)}
        style={videoStyle}
        onLoadedMetadata={handleLoadedMetadata}
        onPlay={handlePlay}
        onPause={handlePause}
        onEnded={handlePause}
        onError={handleError}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    minHeight: 0,
    alignSelf: "stretch",
    alignItems: "center",
    justifyContent: "center",
  },
});
