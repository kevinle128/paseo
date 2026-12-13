import Share from "lucide-react-native/icons/share";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { useWorkspaceDirectory } from "@/stores/session-store-hooks";
import { formatFileSize } from "@/utils/format-file-size";
import type { BuiltinFilePanelProps } from "../panels";
import { useFilePreviewDownload } from "./use-file-preview-download";

/**
 * The view of a format this platform cannot show: what to do instead, the file size, and one
 * button that hands the file to the system. The panel reads no bytes before the press; the
 * download store owns the job, so closing the panel does not stop it.
 */
export function OpenElsewhereView(
  props: BuiltinFilePanelProps & { readonly message: string; readonly actionLabel: string },
) {
  const { file, host, workspaceId, params, message, actionLabel } = props;
  const workspaceRoot = useWorkspaceDirectory(host.id, workspaceId) ?? "";
  const download = useFilePreviewDownload({
    serverId: host.id,
    workspaceId,
    workspaceRoot,
    // The path as the tab opened it; `file.path` is prefixed with the root.
    path: params.path,
    fileName: file.name,
  });
  return (
    <View style={styles.center} testID="file-open-elsewhere-view">
      <Text style={styles.message}>{message}</Text>
      <Text style={styles.size}>{formatFileSize(file.size)}</Text>
      <Button
        variant="outline"
        size="sm"
        leftIcon={Share}
        onPress={download}
        testID="file-open-elsewhere"
      >
        {actionLabel}
      </Button>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[3],
    padding: theme.spacing[4],
  },
  message: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  size: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
