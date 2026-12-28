import Lock from "lucide-react-native/icons/lock";
import { useTranslation } from "react-i18next";
import { forwardRef, useCallback, type ComponentProps } from "react";
import { Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { ComboboxTrigger } from "@/components/ui/combobox-trigger";
import { toolbarContentSlot, toolbarSlot } from "@/components/ui/control-geometry";
import { useComposerControlLayout } from "@/composer/agent-controls/layout-context";
import { ComposerToolbarGlyph } from "@/composer/agent-controls/glyph";
import type { AgentControlIcon } from "@/agent-controls/icons";

type AgentControlTriggerProps = Omit<
  ComponentProps<typeof ComboboxTrigger>,
  "accessibilityLabel" | "block" | "children" | "chevron" | "onPress" | "style"
> & {
  icon: AgentControlIcon;
  iconColor?: string;
  surface: "toolbar" | "sheet";
  label: string;
  value?: string;
  showToolbarLabel?: boolean;
  showCaret?: boolean;
  open?: boolean;
  onPress: () => void;
  accessibilityLabel: string;
};

export const AgentControlTrigger = forwardRef<View, AgentControlTriggerProps>(
  function AgentControlTrigger(
    {
      icon: Icon,
      iconColor,
      surface,
      label,
      value,
      showToolbarLabel = true,
      showCaret = false,
      open = false,
      disabled = false,
      onPress,
      accessibilityLabel,
      testID,
      ...triggerProps
    },
    ref,
  ) {
    const { glyphs } = useComposerControlLayout();
    const glyphRole = showToolbarLabel ? "label" : "icon";
    const glyph = glyphs[glyphRole];
    const isSheet = surface === "sheet";
    const toolbarIconColor =
      glyph.tone === "foreground" ? styles.iconColorForeground.color : styles.iconColor.color;
    const resolvedIconColor = iconColor ?? (isSheet ? styles.iconColor.color : toolbarIconColor);
    const showValue = isSheet || showToolbarLabel;
    const triggerStyle = useCallback(
      ({ pressed, hovered }: PressableStateCallbackType) => [
        isSheet ? styles.sheetRow : styles.toolbarControl,
        !isSheet && !showToolbarLabel && styles.toolbarIconOnly,
        hovered && (isSheet ? styles.sheetRowInteractive : styles.hovered),
        (pressed || open) && (isSheet ? styles.sheetRowInteractive : styles.pressed),
        disabled && styles.disabled,
      ],
      [disabled, isSheet, open, showToolbarLabel],
    );

    return (
      <ComboboxTrigger
        {...triggerProps}
        ref={ref}
        collapsable={false}
        disabled={disabled}
        onPress={onPress}
        style={triggerStyle}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        testID={testID}
        chevron={showCaret ? undefined : null}
        block={isSheet}
      >
        {isSheet ? (
          <View style={styles.sheetGlyph}>
            <Icon size={16} color={resolvedIconColor} />
          </View>
        ) : (
          <ComposerToolbarGlyph role={glyphRole}>
            <Icon size={glyph.size} strokeWidth={glyph.strokeWidth} color={resolvedIconColor} />
          </ComposerToolbarGlyph>
        )}
        {isSheet ? (
          <Text style={styles.sheetLabel} numberOfLines={1}>
            {label}
          </Text>
        ) : null}
        {showValue ? (
          <Text style={isSheet ? styles.sheetValue : styles.toolbarValue} numberOfLines={1}>
            {value ?? label}
          </Text>
        ) : null}
      </ComboboxTrigger>
    );
  },
);

/** Stands where the mode picker stands on an agent whose mode is fixed. It is not pressable. */
export function ReadOnlyModeLabel({ surface }: { surface: "toolbar" | "sheet" }) {
  const { t } = useTranslation();
  const { glyphs, presentation } = useComposerControlLayout();
  const value = t("agentControls.mode.readOnly");
  const isSheet = surface === "sheet";
  const showValue = isSheet || presentation.showModeLabel;
  const glyphRole = showValue ? "label" : "icon";
  const glyph = glyphs[glyphRole];
  const iconColor =
    !isSheet && glyph.tone === "foreground"
      ? styles.iconColorForeground.color
      : styles.iconColor.color;
  return (
    <View
      style={[
        isSheet ? styles.sheetRow : styles.toolbarControl,
        !showValue && styles.toolbarIconOnly,
      ]}
      accessible
      accessibilityRole="text"
      accessibilityLabel={value}
      testID="mode-read-only"
    >
      {isSheet ? (
        <>
          <View style={styles.sheetGlyph}>
            <Lock size={16} color={iconColor} />
          </View>
          <Text style={styles.sheetLabel} numberOfLines={1}>
            {t("agentControls.mode.title")}
          </Text>
        </>
      ) : (
        <ComposerToolbarGlyph role={glyphRole}>
          <Lock size={glyph.size} strokeWidth={glyph.strokeWidth} color={iconColor} />
        </ComposerToolbarGlyph>
      )}
      {showValue ? (
        <Text style={isSheet ? styles.sheetValue : styles.toolbarValue} numberOfLines={1}>
          {value}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  toolbarControl: {
    minWidth: 0,
    flexShrink: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    ...toolbarContentSlot(),
    borderRadius: theme.borderRadius.full,
    backgroundColor: "transparent",
  },
  toolbarIconOnly: {
    ...toolbarSlot(),
    flexShrink: 0,
    paddingHorizontal: 0,
    justifyContent: "center",
  },
  toolbarValue: {
    minWidth: 0,
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
  },
  sheetRow: {
    minHeight: 44,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    marginHorizontal: -theme.spacing[1],
    paddingHorizontal: theme.spacing[4],
    borderRadius: theme.borderRadius["2xl"],
    backgroundColor: theme.colors.surface1,
  },
  sheetRowInteractive: {
    backgroundColor: theme.colors.surface2,
  },
  sheetGlyph: {
    width: 20,
    height: 20,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  sheetLabel: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
  },
  sheetValue: {
    maxWidth: "45%",
    minWidth: 0,
    flexShrink: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
  },
  hovered: {
    backgroundColor: theme.colors.surface2,
  },
  pressed: {
    backgroundColor: theme.colors.surface2,
  },
  disabled: {
    opacity: 0.5,
  },
  iconColor: {
    color: theme.colors.foregroundMuted,
  },
  iconColorForeground: {
    color: theme.colors.foreground,
  },
}));
