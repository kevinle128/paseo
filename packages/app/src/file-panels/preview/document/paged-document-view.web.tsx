// Ported from t3code (MIT), apps/web/src/components/files/OfficeViewer.tsx (ExtendedOfficeViewer, document branch with slide labels) @ 5769aab5. See ../LICENSE.t3code
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import { useCallback, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { formatFileSize } from "@/utils/format-file-size";
import { PreviewNotice } from "../preview-chrome";
import { ThemedDocumentPageFrame } from "./document-pages.web";
import type { PagedDocument } from "./paged-document";

export function PagedDocumentView(props: {
  readonly document: PagedDocument;
  /** The file name; the frame title is "<name>: <page title>". */
  readonly name: string;
  /** The parsed byte count, shown after the page count. */
  readonly sizeBytes: number;
}): ReactElement {
  const { t } = useTranslation();
  const [page, setPage] = useState(0);
  const [shownDocument, setShownDocument] = useState(props.document);
  // A new document starts at its first page again.
  if (props.document !== shownDocument) {
    setShownDocument(props.document);
    setPage(0);
  }
  const pages = props.document.pages;
  const count = pages.length;
  const slides = props.document.navigation === "slide";
  const handlePrevious = useCallback(() => setPage((value) => value - 1), []);
  const handleNext = useCallback(() => setPage((value) => value + 1), []);
  // A stale page index for one render, while the reset above applies.
  const current = pages[Math.min(page, count - 1)];
  const index = Math.min(page, count - 1);
  const pageTitle =
    current?.title ?? t("panels.file.preview.document.pageTitle", { number: index + 1 });
  const details = `${
    slides
      ? t("panels.file.office.slideCount", { count })
      : t("panels.file.preview.document.pages", { count })
  } · ${formatFileSize(props.sizeBytes)}`;
  return (
    <View style={styles.container}>
      {count > 1 ? (
        <View style={styles.pageBar}>
          <Button
            variant="ghost"
            size="sm"
            leftIcon={ChevronLeft}
            accessibilityLabel={
              slides
                ? t("panels.file.office.previousSlide")
                : t("panels.file.preview.document.previousPage")
            }
            disabled={index === 0}
            onPress={handlePrevious}
          />
          <Text
            style={styles.position}
            accessibilityLiveRegion="polite"
            testID="paged-document-position"
          >
            {slides
              ? t("panels.file.office.slidePosition", { page: index + 1, count })
              : t("panels.file.preview.document.pagePosition", { page: index + 1, count })}
          </Text>
          <Button
            variant="ghost"
            size="sm"
            leftIcon={ChevronRight}
            accessibilityLabel={
              slides
                ? t("panels.file.office.nextSlide")
                : t("panels.file.preview.document.nextPage")
            }
            disabled={index + 1 === count}
            onPress={handleNext}
          />
        </View>
      ) : null}
      <PreviewNotice>{t("panels.file.preview.document.notice")}</PreviewNotice>
      <ThemedDocumentPageFrame
        html={current?.html ?? ""}
        name={`${props.name}: ${pageTitle}`}
        details={details}
      />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, minHeight: 0 },
  pageBar: {
    flexDirection: "row",
    alignItems: "center",
    height: 40,
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  position: {
    flex: 1,
    textAlign: "center",
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
