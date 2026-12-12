import Download from "lucide-react-native/icons/download";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";

/** The Download action a preview failure view offers beside Try again. */
export function PreviewDownloadButton({ onPress }: { onPress: () => void }) {
  const { t } = useTranslation();
  return (
    <Button
      variant="outline"
      size="sm"
      leftIcon={Download}
      onPress={onPress}
      testID="file-preview-download"
    >
      {t("workspace.fileActions.download")}
    </Button>
  );
}
