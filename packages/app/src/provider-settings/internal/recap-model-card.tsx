import { useCallback, useMemo, useState } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import type { AgentProvider } from "@getpaseo/protocol/agent-types";
import { isSessionRecapProviderSupported } from "@getpaseo/protocol/session-recap-providers";
import { CombinedModelSelector } from "@/components/combined-model-selector";
import { SettingsCard, SettingsRow } from "@/components/settings";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useToast } from "@/contexts/toast-api-context";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { buildSelectableProviderSelectorProviders } from "@/provider-selection/provider-selection";
import { useHostFeature } from "@/runtime/host-features";
import { settingsStyles } from "@/styles/settings";
import type { ProviderEntry } from "./provider-config";
import { resolveRecapThinkingOptionId } from "./recap-thinking";

type RecapModelMode = "notUsed" | "model";

/**
 * Picks the model this provider uses to write session recaps. "Not used" keeps the provider out
 * of recaps and is stored as a null model so the host never fills a default back in.
 */
export function RecapModelCard({ serverId, entry }: { serverId: string; entry: ProviderEntry }) {
  const { t } = useTranslation();
  const toast = useToast();
  const supported = useHostFeature(serverId, "sessionRecap");
  const { config, patchConfig } = useDaemonConfig(serverId);
  const snapshot = useProvidersSnapshot(serverId);
  const [draftMode, setDraftMode] = useState<RecapModelMode | null>(null);
  const [saving, setSaving] = useState(false);

  const providerId = entry.provider;
  // A provider without a known safe mode never writes recaps, so its card is read-only.
  const providerSupported = isSessionRecapProviderSupported(providerId);
  const storedChoice = config?.sessionRecap?.providers?.[providerId];
  const storedModel = storedChoice?.model ?? null;
  const storedThinkingOptionId = storedChoice?.thinkingOptionId;
  const snapshotEntries = snapshot.entries;
  const mode: RecapModelMode = providerSupported
    ? (draftMode ?? (storedModel ? "model" : "notUsed"))
    : "notUsed";
  const providers = useMemo(
    () =>
      buildSelectableProviderSelectorProviders(snapshot.entries, {
        selectedProvider: providerId,
      }).filter((provider) => provider.id === providerId),
    [providerId, snapshot.entries],
  );
  const modeOptions = useMemo(
    () => [
      {
        value: "notUsed" as const,
        label: t("settings.providers.recapModel.notUsed"),
        disabled: saving || !providerSupported,
      },
      {
        value: "model" as const,
        label: t("settings.providers.recapModel.useModel"),
        disabled: saving || !providerSupported,
      },
    ],
    [providerSupported, saving, t],
  );

  const save = useCallback(
    async (model: string | null) => {
      setSaving(true);
      try {
        const thinkingOptionId = model
          ? resolveRecapThinkingOptionId({
              entries: snapshotEntries,
              provider: providerId,
              model,
              storedThinkingOptionId,
            })
          : undefined;
        await patchConfig({
          sessionRecap: {
            providers: {
              [providerId]: { model, ...(thinkingOptionId ? { thinkingOptionId } : {}) },
            },
          },
        });
        setDraftMode(null);
      } catch {
        setDraftMode(null);
        toast.error(t("settings.providers.recapModel.saveError"));
      } finally {
        setSaving(false);
      }
    },
    [patchConfig, providerId, snapshotEntries, storedThinkingOptionId, t, toast],
  );

  const handleModeChange = useCallback(
    (next: RecapModelMode) => {
      setDraftMode(next);
      if (next === "notUsed") {
        void save(null);
      }
    },
    [save],
  );
  const handleModelSelect = useCallback(
    (_provider: AgentProvider, model: string) => {
      void save(model || null);
    },
    [save],
  );
  const handleOpen = useCallback(() => {
    snapshot.refetchIfStale(providerId);
  }, [providerId, snapshot]);
  const handleRetryProvider = useCallback(
    (provider: AgentProvider) => snapshot.refresh([provider]),
    [snapshot],
  );

  if (!entry.enabled || !supported || !config) return null;

  return (
    <View style={settingsStyles.section} testID="provider-recap-model">
      <SettingsCard>
        <SettingsRow
          label={t("settings.providers.recapModel.label")}
          hint={
            providerSupported
              ? t("settings.providers.recapModel.hint")
              : t("settings.providers.recapModel.unsupported")
          }
        >
          <SegmentedControl
            options={modeOptions}
            value={mode}
            onValueChange={handleModeChange}
            testID="provider-recap-model-mode"
          />
        </SettingsRow>
        {mode === "model" ? (
          <View style={settingsStyles.rowBorder}>
            <SettingsRow label={t("settings.providers.recapModel.model")}>
              <CombinedModelSelector
                providers={providers}
                selectedProvider={providerId}
                selectedModel={storedModel ?? ""}
                onSelect={handleModelSelect}
                isLoading={snapshot.isLoading || snapshot.isFetching}
                onOpen={handleOpen}
                onRetryProvider={handleRetryProvider}
                isRetryingProvider={snapshot.isRefreshing}
                disabled={saving}
                serverId={serverId}
                desktopPlacement="bottom-start"
              />
            </SettingsRow>
          </View>
        ) : null}
      </SettingsCard>
    </View>
  );
}
