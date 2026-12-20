import { describe, expect, it } from "vitest";
import { getSideChatBlock, parseSideCommandArguments, resolveSideChatTitle } from "./side-chat";

describe("getSideChatBlock", () => {
  const host = { features: { sideChat: true } };

  it("allows Codex and Claude on a host that has side chats", () => {
    expect(getSideChatBlock({ parent: { provider: "codex" }, serverInfo: host })).toBeNull();
    expect(getSideChatBlock({ parent: { provider: "claude" }, serverInfo: host })).toBeNull();
  });

  it("blocks a missing agent, an older host and a provider that cannot enforce read-only", () => {
    expect(getSideChatBlock({ parent: null, serverInfo: host })).toBe("no_agent");
    expect(getSideChatBlock({ parent: { provider: "codex" }, serverInfo: null })).toBe(
      "unsupported_host",
    );
    expect(getSideChatBlock({ parent: { provider: "codex" }, serverInfo: { features: {} } })).toBe(
      "unsupported_host",
    );
    for (const provider of ["opencode", "copilot", "pi"]) {
      expect(getSideChatBlock({ parent: { provider }, serverInfo: host })).toBe(
        "unsupported_provider",
      );
    }
  });
});

describe("resolveSideChatTitle", () => {
  const createdAt = new Date(2026, 11, 20, 9, 5);

  it("names the tab after its parent and the open time until the agent has a title", () => {
    expect(resolveSideChatTitle({ title: null, parentTitle: "Fix login", createdAt })).toBe(
      "Side · Fix login · 09:05",
    );
    expect(resolveSideChatTitle({ title: null, parentTitle: null, createdAt })).toBe(
      "Side · 09:05",
    );
  });

  it("uses the agent's own title once it has one", () => {
    expect(
      resolveSideChatTitle({
        title: "Why did the build fail",
        parentTitle: "Fix login",
        createdAt,
      }),
    ).toBe("Why did the build fail");
  });
});

describe("parseSideCommandArguments", () => {
  it("returns the question, or nothing", () => {
    expect(parseSideCommandArguments("/side what changed?")).toBe("what changed?");
    expect(parseSideCommandArguments("/side")).toBeUndefined();
    expect(parseSideCommandArguments("/side   ")).toBeUndefined();
  });
});
