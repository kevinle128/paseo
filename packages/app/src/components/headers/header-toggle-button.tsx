import { type ReactElement, type ReactNode } from "react";
import { Text, View, type PressableProps, type StyleProp, type ViewStyle } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { DropdownMenu } from "@/components/ui/dropdown-menu";
import { useMenuContext } from "@/components/ui/menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Shortcut } from "@/components/ui/shortcut";
import type { ShortcutKey } from "@/utils/format-shortcut";
import { isWeb } from "@/constants/platform";
import {
  iconButtonChromeFrameStyle,
  useIconButtonChromeStyle,
} from "@/components/ui/icon-button-chrome";

interface HeaderToggleButtonState {
  hovered: boolean;
  pressed: boolean;
}

interface HeaderToggleButtonProps extends Omit<PressableProps, "style" | "onPress" | "children"> {
  onPress: NonNullable<PressableProps["onPress"]>;
  tooltipLabel: string;
  /** One combo; use `tooltipChord` for what a binding registry returns. */
  tooltipKeys?: ShortcutKey[];
  tooltipChord?: ShortcutKey[][] | null;
  /**
   * Turns the button into the trigger of a menu the caller controls. Pressing the button asks
   * `onOpenChange(true)`; the caller decides whether that opens the menu or does something else.
   */
  menu?: { open: boolean; onOpenChange: (open: boolean) => void; content: ReactNode };
  tooltipSide: "left" | "right" | "top" | "bottom";
  tooltipDelayDuration?: number;
  style?: StyleProp<ViewStyle>;
  children: ReactNode | ((state: HeaderToggleButtonState) => ReactNode);
}

/** Anchors the enclosing menu on the button without making the button a menu trigger. */
function MenuAnchor({ children }: { children: ReactNode }): ReactElement {
  const { triggerRef } = useMenuContext("HeaderToggleButton");
  return (
    <View ref={triggerRef} collapsable={false}>
      {children}
    </View>
  );
}

export function HeaderToggleButton({
  onPress,
  tooltipLabel,
  tooltipKeys,
  tooltipChord,
  menu,
  tooltipSide,
  tooltipDelayDuration = 0,
  style,
  disabled,
  children,
  ...props
}: HeaderToggleButtonProps): ReactElement {
  const tooltipTestID =
    typeof props.testID === "string" && props.testID.length > 0
      ? `${props.testID}-tooltip`
      : undefined;
  const expandedState = (props.accessibilityState as { expanded?: boolean } | undefined)?.expanded;
  const ariaExpandedProps =
    isWeb && typeof expandedState === "boolean"
      ? ({ "aria-expanded": expandedState } as Record<string, boolean>)
      : null;

  const combinedStyle = useIconButtonChromeStyle({
    size: "large",
    disabled: Boolean(disabled),
    style,
  });

  const tooltip = (
    <Tooltip delayDuration={tooltipDelayDuration} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger
        {...props}
        {...ariaExpandedProps}
        disabled={disabled}
        onPress={onPress}
        style={combinedStyle}
      >
        {typeof children === "function"
          ? (state: { pressed: boolean; hovered?: boolean }) =>
              children({ hovered: Boolean(state.hovered), pressed: state.pressed })
          : children}
      </TooltipTrigger>
      <TooltipContent testID={tooltipTestID} side={tooltipSide} align="center" offset={8}>
        <View style={styles.tooltipRow}>
          <Text style={styles.tooltipText}>{tooltipLabel}</Text>
          <Shortcut keys={tooltipKeys} chord={tooltipChord ?? undefined} style={styles.shortcut} />
        </View>
      </TooltipContent>
    </Tooltip>
  );

  if (!menu) return tooltip;
  return (
    <DropdownMenu open={menu.open} onOpenChange={menu.onOpenChange}>
      <MenuAnchor>{tooltip}</MenuAnchor>
      {menu.content}
    </DropdownMenu>
  );
}

const styles = StyleSheet.create((theme) => ({
  tooltipRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  tooltipText: {
    fontSize: theme.fontSize.base,
    color: theme.colors.popoverForeground,
  },
  shortcut: {},
}));

export const headerIconSlotStyle = {
  slot: iconButtonChromeFrameStyle("large"),
};
