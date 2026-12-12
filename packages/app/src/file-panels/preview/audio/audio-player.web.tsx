// Ported from t3code (https://github.com/pingdotgg/t3code, apps/web/src/components/files/AudioPreview.tsx).
// Copyright (c) 2026 T3 Tools Inc. MIT License; full notice in file-panels/preview/LICENSE.t3code.
import { useCallback, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { audioMimeTypeFromExtension } from "../kind";
import type { AudioPlayerProps } from "./audio-model";

/**
 * Chromium has no AIFF demuxer, so a known audio extension does not make a file playable.
 * A declared alias the browser does not recognize (`audio/wave`) falls back to the extension.
 */
export function canPlayAudio(file: { readonly name: string; readonly mimeType?: string }): boolean {
  const mime = file.mimeType?.split(";", 1)[0]?.trim().toLowerCase();
  const audio = document.createElement("audio");
  if (mime?.startsWith("audio/") && audio.canPlayType(mime) !== "") return true;
  const type = audioMimeTypeFromExtension(file.name.slice(file.name.lastIndexOf(".")));
  return type === null ? !mime?.startsWith("audio/") : audio.canPlayType(type) !== "";
}

const audioStyle = { width: "100%", maxWidth: 576 } as const;

interface Copy {
  /** The URL the panel gave, which is the file's revision. */
  readonly src: string;
  /** This player's own object URL for the same bytes. */
  readonly url: string;
}

/**
 * The player works on its own object URL of the bytes. The panel's URL is released as soon as a
 * newer version resolves, but a playing element must keep reading the old bytes (a seek in a
 * partly buffered file reads them again), so the old copy lives until the element swaps to the
 * new one. A new URL means a new file version; it loads once playback pauses, so a change on
 * disk never cuts off what the user is hearing.
 */
export function AudioPlayer({ src: nextSrc, name, onError, active = true }: AudioPlayerProps) {
  const [latest, setLatest] = useState<Copy | null>(null);
  const [shown, setShown] = useState<Copy | null>(null);
  const [playing, setPlaying] = useState(false);
  const owned = useRef(new Set<string>());
  const element = useRef<HTMLAudioElement | null>(null);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  useEffect(() => {
    const controller = new AbortController();
    const urls = owned.current;
    const copy = async () => {
      try {
        const response = await fetch(nextSrc, { signal: controller.signal });
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        const url = URL.createObjectURL(blob);
        urls.add(url);
        setLatest({ src: nextSrc, url });
      } catch {
        if (!controller.signal.aborted) onErrorRef.current();
      }
    };
    void copy();
    return () => controller.abort();
  }, [nextSrc]);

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

  // A hidden file tab stays mounted, so it pauses instead of playing behind another tab. A play
  // that starts while hidden, such as from the browser's media controls, is paused at once.
  const activeRef = useRef(active);
  activeRef.current = active;
  useEffect(() => {
    if (!active) element.current?.pause();
  }, [active]);

  const handlePlay = useCallback(() => {
    if (!activeRef.current) {
      element.current?.pause();
      return;
    }
    setPlaying(true);
  }, []);
  const handlePause = useCallback(() => setPlaying(false), []);
  const handleError = useCallback(() => {
    setPlaying(false);
    if (shown?.src === nextSrc) onErrorRef.current();
    else if (latest) setShown(latest);
  }, [shown, nextSrc, latest]);
  return (
    <View style={styles.container}>
      <audio
        ref={element}
        controls
        preload="metadata"
        src={shown?.url}
        aria-label={name}
        data-testid="audio-file-preview"
        style={audioStyle}
        onPlay={handlePlay}
        onPause={handlePause}
        onEnded={handlePause}
        onError={handleError}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    minHeight: 0,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[6],
  },
}));
