import { Text, View } from "react-native";
import type { VideoPlayerProps } from "./video-player.types";

/** GPUI has no video backend. */
export function VideoPlayer({ testID }: VideoPlayerProps) {
  return (
    <View testID={testID}>
      <Text>Video preview is not available in the GPUI build yet.</Text>
    </View>
  );
}
