import { memo, useMemo } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import type { AgentLatestRecap } from "@getpaseo/protocol/messages";
import { formatMessageTimestamp } from "@/utils/time";

/**
 * One note at the end of the chat: what the session works on and the next step. It is not a
 * timeline row, so it has no fork, rewind or copy actions.
 */
export const SessionRecapRow = memo(function SessionRecapRow({
  recap,
}: {
  recap: AgentLatestRecap;
}) {
  const { t } = useTranslation();
  const meta = useMemo(() => {
    const time = formatMessageTimestamp(new Date(recap.createdAt));
    const model = recap.modelLabel ?? recap.model;
    return model ? `${model} · ${time}` : time;
  }, [recap.createdAt, recap.model, recap.modelLabel]);
  const label = t("agentStream.recap.label");

  return (
    <View
      style={styles.container}
      accessibilityRole="summary"
      accessibilityLabel={t("agentStream.recap.accessibilityLabel")}
      testID="session-recap-row"
    >
      <Text style={styles.mark} accessible={false}>
        ※
      </Text>
      <View style={styles.content}>
        <Text style={styles.body}>
          <Text style={styles.label}>{label}</Text>
          {"  "}
          {recap.text}
        </Text>
        <Text style={styles.meta}>{meta}</Text>
      </View>
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  container: {
    flexDirection: "row",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    borderLeftWidth: 2,
    borderLeftColor: theme.colors.accent,
    borderTopRightRadius: theme.borderRadius.md,
    borderBottomRightRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.interactionHighlight,
  },
  mark: {
    color: theme.colors.accentBright,
    fontSize: theme.fontSize.base,
  },
  content: {
    flex: 1,
    gap: theme.spacing[1],
  },
  body: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontStyle: "italic",
  },
  label: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontStyle: "normal",
    fontWeight: theme.fontWeight.medium,
    textTransform: "uppercase",
  },
  meta: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
