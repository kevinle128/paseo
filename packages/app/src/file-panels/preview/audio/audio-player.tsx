// Ported from t3code (https://github.com/pingdotgg/t3code, apps/mobile/src/features/files/AudioFilePreview.tsx).
// Copyright (c) 2026 T3 Tools Inc. MIT License; full notice in file-panels/preview/LICENSE.t3code.
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import {
  createPlaybackRequests,
  formatAudioTime,
  nativeAudioFailed,
  seekTarget,
  shouldRestart,
  type AudioPlayerProps,
} from "./audio-model";

/** The native player reports decode failures, so every file is tried. */
export function canPlayAudio(_file: {
  readonly name: string;
  readonly mimeType?: string;
}): boolean {
  return true;
}

const SEEK_SECONDS = 15;
const FAILURE_POLL_MS = 1000;

/**
 * The audio mode stays as it is: `playsInSilentMode` defaults to true, and a mode change can
 * break an active dictation.
 */
export function AudioPlayer({ src, name, onError, active = true }: AudioPlayerProps) {
  const { t } = useTranslation();
  const player = useAudioPlayer(src);
  const status = useAudioPlayerStatus(player);
  const [requested, setRequested] = useState(false);
  const requests = useMemo(() => createPlaybackRequests(player, setRequested), [player]);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  // A pending play never survives a source change or unmount, and a backgrounded app pauses.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") requests.cancel();
    });
    return () => {
      subscription.remove();
      requests.cancel();
    };
  }, [requests]);

  // A hidden file tab stays mounted, so it pauses instead of playing behind another tab.
  useEffect(() => {
    if (!active) requests.cancel();
  }, [active, requests]);

  const finished = status.didJustFinish;
  const failed = nativeAudioFailed(status, 0);
  useEffect(() => {
    if (finished || failed) requests.cancel();
  }, [finished, failed, requests]);

  // Android never reports a decode error, so a file that does not load in time has failed.
  const startedAt = useRef(Date.now());
  const reported = useRef(false);
  const statusRef = useRef(status);
  statusRef.current = status;
  useEffect(() => {
    startedAt.current = Date.now();
    reported.current = false;
    const timer = setInterval(() => {
      if (reported.current) return;
      if (nativeAudioFailed(statusRef.current, Date.now() - startedAt.current)) {
        reported.current = true;
        onErrorRef.current();
      }
    }, FAILURE_POLL_MS);
    return () => clearInterval(timer);
  }, [player]);

  const playing = requested || status.playing;
  const seek = useCallback(
    (delta: number) => {
      void player
        .seekTo(seekTarget({ currentTime: status.currentTime, delta, duration: status.duration }))
        .catch(() => onErrorRef.current());
    },
    [player, status.currentTime, status.duration],
  );
  const seekBack = useCallback(() => seek(-SEEK_SECONDS), [seek]);
  const seekForward = useCallback(() => seek(SEEK_SECONDS), [seek]);
  const togglePlayback = useCallback(() => {
    if (playing) {
      requests.cancel();
      return;
    }
    void requests.play(shouldRestart(status)).catch(() => onErrorRef.current());
  }, [playing, requests, status]);
  let playLabel = t("panels.file.preview.audio.play");
  if (playing) playLabel = t("panels.file.preview.audio.pause");
  else if (!status.isLoaded) playLabel = t("panels.file.preview.audio.loading");

  return (
    <View style={styles.container} testID="audio-file-preview" accessibilityLabel={name}>
      <Text style={styles.time}>
        {`${formatAudioTime(status.currentTime)} / ${formatAudioTime(status.duration)}`}
      </Text>
      <View style={styles.controls}>
        <Button
          variant="ghost"
          disabled={!status.isLoaded}
          accessibilityLabel={t("panels.file.preview.audio.back15")}
          onPress={seekBack}
        >
          −15s
        </Button>
        <Button
          variant="secondary"
          disabled={!status.isLoaded && !requested}
          onPress={togglePlayback}
        >
          {playLabel}
        </Button>
        <Button
          variant="ghost"
          disabled={!status.isLoaded}
          accessibilityLabel={t("panels.file.preview.audio.forward15")}
          onPress={seekForward}
        >
          +15s
        </Button>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[4],
    padding: theme.spacing[6],
  },
  time: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.base },
  controls: { flexDirection: "row", alignItems: "center", gap: theme.spacing[4] },
}));
