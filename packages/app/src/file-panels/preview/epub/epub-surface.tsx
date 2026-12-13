import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { withUnistyles } from "react-native-unistyles";
import type { EpubSurfaceLabels, EpubSurfacePalette } from "./surface/surface-types";

/** The strings the reading surface shows but cannot translate itself. */
export function useEpubLabels(): EpubSurfaceLabels {
  const { t } = useTranslation();
  return useMemo(
    () => ({
      readAloud: t("panels.file.epub.readAloud"),
      pauseNarration: t("panels.file.epub.pauseNarration"),
      narrationFailed: t("panels.file.epub.narrationFailed"),
      audioPreview: t("panels.file.epub.audioPreview"),
      videoPreview: t("panels.file.epub.videoPreview"),
      closeMedia: t("panels.file.epub.closeMedia"),
    }),
    [t],
  );
}

function PaletteSource(props: {
  readonly palette?: EpubSurfacePalette;
  readonly onPalette: (palette: EpubSurfacePalette) => void;
}) {
  const { palette, onPalette } = props;
  const dark = palette?.dark;
  const foreground = palette?.foreground;
  const muted = palette?.muted;
  const border = palette?.border;
  const background = palette?.background;
  useEffect(() => {
    if (
      dark === undefined ||
      foreground === undefined ||
      muted === undefined ||
      border === undefined ||
      background === undefined
    ) {
      return;
    }
    onPalette({ dark, foreground, muted, border, background });
  }, [dark, foreground, muted, border, background, onPalette]);
  return null;
}

/**
 * Reports the theme's colours to `onPalette` now and on every theme change. The reading surface
 * lives in a frame and a WebView, so it takes its colours as plain values.
 */
export const EpubPaletteSource = withUnistyles(PaletteSource, (theme) => ({
  palette: {
    dark: theme.colorScheme === "dark",
    foreground: theme.colors.foreground,
    muted: theme.colors.foregroundMuted,
    border: theme.colors.border,
    background: theme.colors.surface1,
  },
}));
