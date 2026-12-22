import { describe, expect, it } from "vitest";
import { getSideChatBlock, parseSideCommandArguments, resolveSideChatTitle } from "./side-chat";

describe("getSideChatBlock", () => {
  const host = { features: { sideChat: true, sideChatEphemeral: true } };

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
    expect(
      getSideChatBlock({
        parent: { provider: "codex" },
        serverInfo: { features: { sideChat: true } },
      }),
    ).toBe("unsupported_host");
    for (const provider of ["opencode", "copilot", "pi"]) {
      expect(getSideChatBlock({ parent: { provider }, serverInfo: host })).toBe(
        "unsupported_provider",
      );
    }
  });
});

describe("getSideChatBlock with custom providers", () => {
  const host = { features: { sideChat: true, sideChatEphemeral: true } };
  const providerEntries = [
    { provider: "slp-claude-lead", extends: "claude" },
    { provider: "slp-codex-peer", extends: "codex" },
    { provider: "slp-claude-nested", extends: "slp-claude-lead" },
    { provider: "slp-pi-lead", extends: "pi" },
    { provider: "slp-devin-peer", extends: "acp" },
    { provider: "claude" },
  ];

  it("allows a provider that extends Codex or Claude, also through another custom provider", () => {
    for (const provider of ["slp-claude-lead", "slp-codex-peer", "slp-claude-nested"]) {
      expect(
        getSideChatBlock({ parent: { provider }, serverInfo: host, providerEntries }),
      ).toBeNull();
    }
  });

  it("blocks a custom provider that extends pi or acp, and one the host does not list", () => {
    for (const provider of ["slp-pi-lead", "slp-devin-peer", "unlisted"]) {
      expect(getSideChatBlock({ parent: { provider }, serverInfo: host, providerEntries })).toBe(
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
