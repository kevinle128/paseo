import { describe, expect, it } from "vitest";
import type { SessionRecapSwitch } from "@/hooks/use-settings/storage";
import {
  applyRecapSwitchToHosts,
  decideRecapSwitchSync,
  syncRecapSwitchWithHost,
  type HostRecapSwitch,
  type RecapSwitchHostPort,
} from "./switch-sync";

const OLD = "2026-12-10T10:00:00.000Z";
const NEW = "2026-12-10T11:00:00.000Z";

function fakeHost(initial: HostRecapSwitch | undefined) {
  const state = { value: initial, writes: [] as Array<{ enabled: boolean; changedAt: string }> };
  const port: RecapSwitchHostPort = {
    async readSwitch() {
      return state.value;
    },
    async writeSwitch(value) {
      state.writes.push(value);
      state.value = value;
    },
  };
  return { state, port };
}

function fakeClient(initial: SessionRecapSwitch) {
  const state = { value: initial };
  return {
    state,
    getClientSwitch: () => state.value,
    setClientSwitch: async (value: SessionRecapSwitch) => {
      state.value = value;
    },
  };
}

describe("decideRecapSwitchSync", () => {
  it("patches the host when the client changed last", () => {
    expect(decideRecapSwitchSync({ enabled: false, changedAt: NEW }, { changedAt: OLD })).toEqual({
      kind: "patch-host",
      value: { enabled: false, changedAt: NEW },
    });
  });

  it("updates the client when the host changed last", () => {
    expect(
      decideRecapSwitchSync({ enabled: true, changedAt: OLD }, { enabled: false, changedAt: NEW }),
    ).toEqual({ kind: "update-client", value: { enabled: false, changedAt: NEW } });
  });

  it("treats a missing host time as the oldest", () => {
    expect(decideRecapSwitchSync({ enabled: false, changedAt: OLD }, { enabled: true })).toEqual({
      kind: "patch-host",
      value: { enabled: false, changedAt: OLD },
    });
  });

  it("does nothing when neither side was ever changed", () => {
    expect(decideRecapSwitchSync({ enabled: true, changedAt: null }, { enabled: false })).toEqual({
      kind: "none",
    });
  });

  it("does nothing when the times are equal", () => {
    expect(
      decideRecapSwitchSync({ enabled: true, changedAt: NEW }, { enabled: false, changedAt: NEW }),
    ).toEqual({ kind: "none" });
  });

  it("reads a host switch without a value as enabled", () => {
    expect(decideRecapSwitchSync({ enabled: false, changedAt: null }, { changedAt: NEW })).toEqual({
      kind: "update-client",
      value: { enabled: true, changedAt: NEW },
    });
  });
});

describe("syncRecapSwitchWithHost", () => {
  it("patches an older host on connect", async () => {
    const client = fakeClient({ enabled: false, changedAt: NEW });
    const host = fakeHost({ enabled: true, changedAt: OLD });
    await syncRecapSwitchWithHost({ ...client, host: host.port });
    expect(host.state.writes).toEqual([{ enabled: false, changedAt: NEW }]);
  });

  it("takes a newer host value into the client", async () => {
    const client = fakeClient({ enabled: true, changedAt: OLD });
    const host = fakeHost({ enabled: false, changedAt: NEW });
    await syncRecapSwitchWithHost({ ...client, host: host.port });
    expect(client.state.value).toEqual({ enabled: false, changedAt: NEW });
    expect(host.state.writes).toEqual([]);
  });

  it("settles after one sync so two clients do not flip each other", async () => {
    const clientA = fakeClient({ enabled: false, changedAt: NEW });
    const clientB = fakeClient({ enabled: true, changedAt: OLD });
    const host = fakeHost({ enabled: true, changedAt: OLD });
    await syncRecapSwitchWithHost({ ...clientA, host: host.port });
    await syncRecapSwitchWithHost({ ...clientB, host: host.port });
    const second = await syncRecapSwitchWithHost({ ...clientA, host: host.port });
    expect(clientB.state.value).toEqual({ enabled: false, changedAt: NEW });
    expect(second.kind).toBe("none");
    expect(host.state.writes).toHaveLength(1);
  });

  it("carries a value one host brought to the client to the other hosts on the next sync", async () => {
    const client = fakeClient({ enabled: true, changedAt: OLD });
    const hostA = fakeHost({ enabled: false, changedAt: NEW });
    const hostB = fakeHost({ enabled: true, changedAt: OLD });
    await syncRecapSwitchWithHost({ ...client, host: hostA.port });
    await syncRecapSwitchWithHost({ ...client, host: hostB.port });
    expect(hostB.state.writes).toEqual([{ enabled: false, changedAt: NEW }]);
    expect(hostA.state.writes).toEqual([]);
  });
});

describe("applyRecapSwitchToHosts", () => {
  it("stores the value locally and writes it to every connected host", async () => {
    const client = fakeClient({ enabled: true, changedAt: null });
    const hostA = fakeHost(undefined);
    const hostB = fakeHost(undefined);
    const result = await applyRecapSwitchToHosts({
      enabled: false,
      now: () => new Date(NEW),
      setClientSwitch: client.setClientSwitch,
      hosts: [
        { serverId: "a", port: hostA.port },
        { serverId: "b", port: hostB.port },
      ],
    });
    expect(client.state.value).toEqual({ enabled: false, changedAt: NEW });
    expect(hostA.state.writes).toEqual([{ enabled: false, changedAt: NEW }]);
    expect(hostB.state.writes).toEqual([{ enabled: false, changedAt: NEW }]);
    expect(result.failedServerIds).toEqual([]);
  });

  it("reports a failing host and still writes the others", async () => {
    const client = fakeClient({ enabled: true, changedAt: null });
    const good = fakeHost(undefined);
    const failing: RecapSwitchHostPort = {
      readSwitch: async () => undefined,
      writeSwitch: async () => {
        throw new Error("offline");
      },
    };
    const result = await applyRecapSwitchToHosts({
      enabled: false,
      now: () => new Date(NEW),
      setClientSwitch: client.setClientSwitch,
      hosts: [
        { serverId: "bad", port: failing },
        { serverId: "good", port: good.port },
      ],
    });
    expect(result.failedServerIds).toEqual(["bad"]);
    expect(good.state.writes).toHaveLength(1);
  });
});
