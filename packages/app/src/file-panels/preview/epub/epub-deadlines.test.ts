import { describe, expect, it } from "vitest";
import { createEpubDeadlines, type EpubDeadlinePhase, type EpubTimer } from "./epub-deadlines";

function setup() {
  const pending = new Map<number, () => void>();
  let next = 0;
  const timer: EpubTimer = {
    start(_ms, fire) {
      const id = next++;
      pending.set(id, fire);
      return () => pending.delete(id);
    },
  };
  const timeouts: EpubDeadlinePhase[] = [];
  const deadlines = createEpubDeadlines({ timer, onTimeout: (phase) => timeouts.push(phase) });
  const fire = () => {
    const [entry] = [...pending];
    if (!entry) return;
    pending.delete(entry[0]);
    entry[1]();
  };
  return { deadlines, timeouts, pending, fire };
}

describe("createEpubDeadlines", () => {
  it("fires once with its phase", () => {
    const { deadlines, timeouts, fire } = setup();
    deadlines.arm("open");
    fire();
    fire();
    expect(timeouts).toEqual(["open"]);
  });

  it("cancels the pending deadline when cleared", () => {
    const { deadlines, pending } = setup();
    deadlines.arm("startup");
    deadlines.clear();
    expect(pending.size).toBe(0);
  });

  it("replaces the running deadline when armed again", () => {
    const { deadlines, timeouts, pending, fire } = setup();
    deadlines.arm("transfer");
    deadlines.arm("unlock");
    expect(pending.size).toBe(1);
    fire();
    expect(timeouts).toEqual(["unlock"]);
  });

  it("holds the deadline while paused and starts a full one on resume", () => {
    const { deadlines, timeouts, pending, fire } = setup();
    deadlines.arm("page");
    deadlines.pause();
    expect(pending.size).toBe(0);
    deadlines.resume();
    expect(pending.size).toBe(1);
    fire();
    expect(timeouts).toEqual(["page"]);
  });

  it("does nothing when paused with nothing armed or resumed after a clear or an expiry", () => {
    const { deadlines, pending, fire } = setup();
    deadlines.pause();
    deadlines.resume();
    expect(pending.size).toBe(0);
    deadlines.arm("open");
    deadlines.clear();
    deadlines.resume();
    expect(pending.size).toBe(0);
    deadlines.arm("open");
    fire();
    deadlines.resume();
    expect(pending.size).toBe(0);
  });

  it("ends everything on dispose", () => {
    const { deadlines, timeouts, pending, fire } = setup();
    deadlines.arm("open");
    deadlines.dispose();
    fire();
    deadlines.arm("page");
    deadlines.resume();
    expect(pending.size).toBe(0);
    expect(timeouts).toEqual([]);
  });
});
