import { useCallback, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useAppSettings } from "@/hooks/use-settings";
import type { SessionRecapSwitch } from "@/hooks/use-settings/storage";
import { daemonConfigQueryKey } from "@/data/daemon-config";
import {
  getHostRuntimeStore,
  isHostRuntimeConnected,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";
import { hostSupportsFeature } from "@/runtime/host-features";
import { useSessionStore } from "@/stores/session-store";
import {
  applyRecapSwitchToHosts,
  syncRecapSwitchWithHost,
  type RecapSwitchHostPort,
} from "./switch-sync";

function hostPortFor(client: DaemonClient): RecapSwitchHostPort {
  return {
    async readSwitch() {
      const { config } = await client.getDaemonConfig();
      return config.sessionRecap;
    },
    async writeSwitch(value) {
      await client.patchDaemonConfig({ sessionRecap: value });
    },
  };
}

/** Switch state for the General settings row. Writing it reaches every connected host. */
export function useSessionRecapSwitch(): {
  value: SessionRecapSwitch;
  apply: (enabled: boolean) => Promise<{ failedServerIds: string[] }>;
} {
  const { settings, updateSettings } = useAppSettings();
  const queryClient = useQueryClient();
  const apply = useCallback(
    async (enabled: boolean) => {
      const store = getHostRuntimeStore();
      const hosts = store.getHosts().flatMap((host) => {
        const client = store.getClient(host.serverId);
        const serverInfo = useSessionStore.getState().sessions[host.serverId]?.serverInfo;
        if (
          !client ||
          !isHostRuntimeConnected(store.getSnapshot(host.serverId)) ||
          !hostSupportsFeature(serverInfo, "sessionRecap")
        ) {
          return [];
        }
        const port = hostPortFor(client);
        return [
          {
            serverId: host.serverId,
            port: {
              ...port,
              writeSwitch: async (value: { enabled: boolean; changedAt: string }) => {
                await port.writeSwitch(value);
                await queryClient.invalidateQueries({
                  queryKey: daemonConfigQueryKey(host.serverId),
                });
              },
            },
          },
        ];
      });
      return applyRecapSwitchToHosts({
        enabled,
        now: () => new Date(),
        setClientSwitch: (sessionRecap) => updateSettings({ sessionRecap }),
        hosts,
      });
    },
    [queryClient, updateSettings],
  );
  return { value: settings.sessionRecap, apply };
}

/**
 * Mount once per host. Syncs the switch each time the host connects and each time the client value
 * changes, so a value that one host brought to the client also reaches the other hosts.
 */
export function useSessionRecapSwitchSync(serverId: string, client: DaemonClient): void {
  const { settings, updateSettings } = useAppSettings();
  const isConnected = useHostRuntimeIsConnected(serverId);
  const supported = useSessionStore((state) =>
    hostSupportsFeature(state.sessions[serverId]?.serverInfo, "sessionRecap"),
  );
  const queryClient = useQueryClient();
  const { enabled, changedAt } = settings.sessionRecap;
  const latestUpdateSettings = useRef(updateSettings);
  latestUpdateSettings.current = updateSettings;

  useEffect(() => {
    if (!isConnected || !supported) return;
    void syncRecapSwitchWithHost({
      getClientSwitch: () => ({ enabled, changedAt }),
      setClientSwitch: (sessionRecap) => latestUpdateSettings.current({ sessionRecap }),
      host: hostPortFor(client),
    })
      .then((action) => {
        if (action.kind === "patch-host") {
          return queryClient.invalidateQueries({ queryKey: daemonConfigQueryKey(serverId) });
        }
        return undefined;
      })
      .catch((error) => {
        console.warn("[SessionRecap] Failed to sync the recap switch", error);
      });
  }, [changedAt, client, enabled, isConnected, queryClient, serverId, supported]);
}
