import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import type { SessionRecapSwitch } from "@/hooks/use-settings/storage";

/** What a host stores for the recap switch. Both fields are optional on older daemons. */
export type HostRecapSwitch = Pick<
  NonNullable<MutableDaemonConfig["sessionRecap"]>,
  "enabled" | "changedAt"
>;

export type RecapSwitchSyncAction =
  | { kind: "none" }
  | { kind: "patch-host"; value: { enabled: boolean; changedAt: string } }
  | { kind: "update-client"; value: SessionRecapSwitch };

function changeTime(value: string | null | undefined): number {
  if (!value) return Number.NEGATIVE_INFINITY;
  const time = Date.parse(value);
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
}

/**
 * The side with the newer `changedAt` wins. A missing or invalid time is the oldest. Equal
 * times never write, so two clients cannot flip a value back and forth.
 */
export function decideRecapSwitchSync(
  client: SessionRecapSwitch,
  host: HostRecapSwitch | undefined,
): RecapSwitchSyncAction {
  const clientTime = changeTime(client.changedAt);
  const hostTime = changeTime(host?.changedAt);
  if (clientTime > hostTime && client.changedAt) {
    return { kind: "patch-host", value: { enabled: client.enabled, changedAt: client.changedAt } };
  }
  if (hostTime > clientTime && host?.changedAt) {
    return {
      kind: "update-client",
      value: { enabled: host.enabled ?? true, changedAt: host.changedAt },
    };
  }
  return { kind: "none" };
}

/** One host as the sync sees it. The app wires this to a daemon client. */
export interface RecapSwitchHostPort {
  readSwitch(): Promise<HostRecapSwitch | undefined>;
  writeSwitch(value: { enabled: boolean; changedAt: string }): Promise<void>;
}

/** Brings one host and the client setting to the same value. Returns the action taken. */
export async function syncRecapSwitchWithHost(input: {
  getClientSwitch: () => SessionRecapSwitch;
  setClientSwitch: (value: SessionRecapSwitch) => Promise<void>;
  host: RecapSwitchHostPort;
}): Promise<RecapSwitchSyncAction> {
  const action = decideRecapSwitchSync(input.getClientSwitch(), await input.host.readSwitch());
  if (action.kind === "patch-host") {
    await input.host.writeSwitch(action.value);
  } else if (action.kind === "update-client") {
    await input.setClientSwitch(action.value);
  }
  return action;
}

/**
 * Stores the new value on the client, then writes it to every host that is connected now.
 * A host that fails is reported; it syncs by `changedAt` when it connects again.
 */
export async function applyRecapSwitchToHosts(input: {
  enabled: boolean;
  now: () => Date;
  setClientSwitch: (value: SessionRecapSwitch) => Promise<void>;
  hosts: ReadonlyArray<{ serverId: string; port: RecapSwitchHostPort }>;
}): Promise<{ failedServerIds: string[] }> {
  const value = { enabled: input.enabled, changedAt: input.now().toISOString() };
  await input.setClientSwitch(value);
  const results = await Promise.allSettled(input.hosts.map((host) => host.port.writeSwitch(value)));
  const failedServerIds = results.flatMap((result, index) =>
    result.status === "rejected" ? [input.hosts[index].serverId] : [],
  );
  return { failedServerIds };
}
