// The states every preview viewer shares: a failure with Try again or Load anyway, a notice above
// the content, and the password form of an encrypted file. Ported from t3code (MIT, see LICENSE.t3code)
// fileSurfaceChrome, built on Paseo's own components. Loading is `FilePanelLoading`.
import { useCallback, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { formatFileSize } from "@/utils/format-file-size";
import { previewFailureKey, type PreviewFailure } from "./preview-failure";

/** A failure's text: the translated string of its code, or the library's own message. */
export function usePreviewFailureText(): (failure: PreviewFailure) => string {
  const { t } = useTranslation();
  return useCallback(
    (failure) => (failure.code ? t(previewFailureKey(failure.code)) : failure.message),
    [t],
  );
}

/** A warning above the viewer that keeps the content below it visible. */
export function PreviewNotice({ children }: { children: ReactNode }) {
  return (
    <View style={styles.notice} accessibilityRole="alert">
      <Alert variant="warning" size="sm" description={children} />
    </View>
  );
}

export interface PreviewFailureViewProps {
  readonly failure: PreviewFailure;
  readonly onRetry?: () => void;
  /** Set for a "too large" failure: the user may read the file past its cap. */
  readonly onLoadAnyway?: () => void;
  readonly testID?: string;
  /** Extra actions after the main one, such as Download. */
  readonly children?: ReactNode;
}

/**
 * The viewer's failure state. With `onLoadAnyway` it offers that action in place of Try again and
 * shows the file's size, so the user can judge what loading it costs.
 */
export function PreviewFailureView({
  failure,
  onRetry,
  onLoadAnyway,
  testID = "file-preview-failure",
  children,
}: PreviewFailureViewProps) {
  const { t } = useTranslation();
  const text = usePreviewFailureText();
  const action = onLoadAnyway ?? onRetry;
  return (
    <View style={styles.center} accessibilityRole="alert" testID={testID}>
      <Text style={styles.message}>{text(failure)}</Text>
      {onLoadAnyway && failure.sizeBytes ? (
        <Text style={styles.size}>{formatFileSize(failure.sizeBytes)}</Text>
      ) : null}
      {action ? (
        <Button variant="outline" size="sm" onPress={action} testID={`${testID}-action`}>
          {onLoadAnyway ? t("panels.file.preview.loadAnyway") : t("panels.file.preview.tryAgain")}
        </Button>
      ) : null}
      {children}
    </View>
  );
}

export interface PreviewPasswordPromptProps {
  /** The last password was wrong. */
  readonly incorrect: boolean;
  readonly onSubmit: (password: string) => void;
  readonly testID?: string;
}

/** Asks for the password of an encrypted file. The input stays in the worker; only the text moves. */
export function PreviewPasswordPrompt({
  incorrect,
  onSubmit,
  testID = "file-preview-password",
}: PreviewPasswordPromptProps) {
  const { t } = useTranslation();
  const password = useRef("");
  const handleChange = useCallback((value: string) => {
    password.current = value;
  }, []);
  const handleSubmit = useCallback(() => {
    if (password.current.length > 0) onSubmit(password.current);
  }, [onSubmit]);
  return (
    <View style={styles.center} testID={testID}>
      <Text style={styles.prompt}>{t("panels.file.preview.passwordPrompt")}</Text>
      <View style={styles.form}>
        <Field
          label={t("panels.file.preview.passwordLabel")}
          error={incorrect ? t(previewFailureKey("passwordIncorrect")) : null}
        >
          <FormTextInput
            testID={`${testID}-input`}
            accessibilityLabel={t("panels.file.preview.passwordLabel")}
            initialValue=""
            onChangeText={handleChange}
            secureTextEntry
            revealable
            autoFocus
            autoCapitalize="none"
            autoCorrect={false}
            invalid={incorrect}
            returnKeyType="done"
            onSubmitEditing={handleSubmit}
          />
        </Field>
        <Button variant="default" size="sm" onPress={handleSubmit} testID={`${testID}-submit`}>
          {t("panels.file.preview.unlock")}
        </Button>
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  notice: { padding: theme.spacing[2] },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[3],
    padding: theme.spacing[4],
  },
  message: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  prompt: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
  size: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  form: { width: "100%", maxWidth: 320, gap: theme.spacing[3] },
}));
