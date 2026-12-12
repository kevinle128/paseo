// Ported from t3code (MIT), apps/mobile/src/components/MediaVideoPlayer.tsx @ 5769aab5. See ../LICENSE.t3code
import { useEvent } from "expo";
import { useVideoPlayer, VideoView } from "expo-video";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { FilePanelLoading } from "../../loading";
import { shouldPauseVideo, shouldStopLatePlay, type PlaybackContext } from "./playback-gate";
import type { VideoPlayerProps } from "./video-player.types";

const FULLSCREEN_OPTIONS = { enable: true } as const;

function appStateOf(state: string): PlaybackContext["appState"] {
  return state === "active" || state === "inactive" ? state : "background";
}

/**
 * A new `uri` is a new file version and mounts a new native player: `useVideoPlayer` does not
 * document a re-create when its source changes.
 */
export function VideoPlayer(props: VideoPlayerProps) {
  return <NativeVideo key={props.uri} {...props} />;
}

function NativeVideo({ uri, panelActive, onError, testID }: VideoPlayerProps) {
  const player = useVideoPlayer({ uri }, (created) => {
    created.staysActiveInBackground = false;
  });
  const [appState, setAppState] = useState(() => appStateOf(AppState.currentState));
  const fullscreen = useRef(false);
  const contextRef = useRef<PlaybackContext>({ panelActive, appState, fullscreen: false });
  contextRef.current = { panelActive, appState, fullscreen: fullscreen.current };

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) =>
      setAppState(appStateOf(next)),
    );
    return () => subscription.remove();
  }, []);

  const enforce = useCallback(() => {
    if (shouldPauseVideo(contextRef.current)) player.pause();
  }, [player]);

  useEffect(() => {
    enforce();
  }, [enforce, panelActive, appState]);

  // Playback that starts after a pause condition began is stopped, not left running. The SDK has
  // no playback-requested event, so a change of the playing state is the only hook.
  useEffect(() => {
    const subscription = player.addListener("playingChange", ({ isPlaying }) => {
      if (isPlaying && shouldStopLatePlay(contextRef.current)) player.pause();
    });
    return () => subscription.remove();
  }, [player]);

  const { status } = useEvent(player, "statusChange", { status: player.status });
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  useEffect(() => {
    if (status === "error") onErrorRef.current(uri);
  }, [status, uri]);

  const handleFullscreenEnter = useCallback(() => {
    fullscreen.current = true;
    contextRef.current = { ...contextRef.current, fullscreen: true };
  }, []);
  const handleFullscreenExit = useCallback(() => {
    fullscreen.current = false;
    contextRef.current = { ...contextRef.current, fullscreen: false };
    enforce();
  }, [enforce]);

  return (
    <View style={styles.container}>
      <VideoView
        player={player}
        nativeControls
        contentFit="contain"
        fullscreenOptions={FULLSCREEN_OPTIONS}
        allowsPictureInPicture={false}
        surfaceType="textureView"
        onFullscreenEnter={handleFullscreenEnter}
        onFullscreenExit={handleFullscreenExit}
        testID={testID}
        style={styles.video}
      />
      {status === "loading" ? (
        <View style={styles.loading} pointerEvents="none">
          <FilePanelLoading />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, alignSelf: "stretch" },
  video: { flex: 1, alignSelf: "stretch" },
  loading: { ...StyleSheet.absoluteFillObject },
});
