import { describe, expect, it, vi } from "vitest";
import { killOrphanedTerminals, queueOrphanedTerminals } from "./orphaned-terminals";

describe("orphaned terminals", () => {
  it("kills each queued terminal of a host once and leaves other hosts queued", async () => {
    queueOrphanedTerminals("host-a:ws1", ["t1", "t2"]);
    queueOrphanedTerminals("host-a:ws2", ["t2", "t3"]);
    queueOrphanedTerminals("host-b:ws1", ["t9"]);
    const killTerminal = vi.fn().mockResolvedValue({ success: true });

    await killOrphanedTerminals("host-a", { killTerminal });
    await killOrphanedTerminals("host-a", { killTerminal });

    expect(killTerminal.mock.calls.map(([id]) => id).sort()).toEqual(["t1", "t2", "t3"]);
    const otherHostKill = vi.fn().mockResolvedValue({ success: true });
    await killOrphanedTerminals("host-b", { killTerminal: otherHostKill });
    expect(otherHostKill).toHaveBeenCalledWith("t9");
  });

  it("ignores a terminal the daemon no longer has", async () => {
    queueOrphanedTerminals("host-c:ws1", ["gone", "alive"]);
    const killTerminal = vi.fn(async (id: string) => {
      if (id === "gone") throw new Error("Terminal not found");
      return { success: true };
    });

    await expect(killOrphanedTerminals("host-c", { killTerminal })).resolves.toBeUndefined();
    expect(killTerminal).toHaveBeenCalledTimes(2);
  });

  it("keeps a terminal queued when the request fails so the next connect retries it", async () => {
    queueOrphanedTerminals("host-d:ws1", ["flaky"]);
    const killTerminal = vi
      .fn<(id: string) => Promise<{ success: boolean }>>()
      .mockRejectedValueOnce(new Error("Request timed out"))
      .mockResolvedValue({ success: true });

    await killOrphanedTerminals("host-d", { killTerminal });
    await killOrphanedTerminals("host-d", { killTerminal });
    await killOrphanedTerminals("host-d", { killTerminal });

    expect(killTerminal).toHaveBeenCalledTimes(2);
  });

  it("does not send a second kill for a terminal that is still being killed", async () => {
    queueOrphanedTerminals("host-e:ws1", ["slow"]);
    let finish: (value: { success: boolean }) => void = () => undefined;
    const killTerminal = vi.fn(
      () =>
        new Promise<{ success: boolean }>((resolve) => {
          finish = resolve;
        }),
    );

    const first = killOrphanedTerminals("host-e", { killTerminal });
    await killOrphanedTerminals("host-e", { killTerminal });
    finish({ success: true });
    await first;

    expect(killTerminal).toHaveBeenCalledTimes(1);
  });

  it("keeps a terminal queued when the daemon answers that the kill failed", async () => {
    queueOrphanedTerminals("host-f:ws1", ["stubborn"]);
    const killTerminal = vi
      .fn<(id: string) => Promise<{ success: boolean }>>()
      .mockResolvedValueOnce({ success: false })
      .mockResolvedValue({ success: true });

    await killOrphanedTerminals("host-f", { killTerminal });
    await killOrphanedTerminals("host-f", { killTerminal });
    await killOrphanedTerminals("host-f", { killTerminal });

    expect(killTerminal).toHaveBeenCalledTimes(2);
  });
});
