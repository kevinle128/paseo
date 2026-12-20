import { describe, expect, test } from "vitest";
import {
  buildSideChatContextText,
  isSideChatClaudeToolAllowed,
  isSideChatPermissionAllowed,
} from "./side-chat-policy.js";

describe("side chat policy", () => {
  test("allows only reads, web reads and MCP tools for Claude", () => {
    for (const tool of [
      "Read",
      "Grep",
      "Glob",
      "LS",
      "WebSearch",
      "WebFetch",
      "mcp__docs__search",
    ]) {
      expect(isSideChatClaudeToolAllowed(tool)).toBe(true);
    }
    for (const tool of [
      "Bash",
      "Edit",
      "Write",
      "MultiEdit",
      "NotebookEdit",
      "Task",
      "Skill",
      "Future",
    ]) {
      expect(isSideChatClaudeToolAllowed(tool)).toBe(false);
    }
  });

  test("denies Paseo's own MCP tools, which start and steer agents", () => {
    expect(isSideChatClaudeToolAllowed("mcp__paseo__create_agent")).toBe(false);
  });

  test("lets MCP approvals and questions reach the person but not shell or file requests", () => {
    const request = (provider: string, name: string, kind: "tool" | "question") => ({
      id: "request-1",
      provider,
      name,
      kind,
    });

    expect(isSideChatPermissionAllowed(request("codex", "CodexMcpElicitation", "tool"))).toBe(true);
    expect(isSideChatPermissionAllowed(request("codex", "request_user_input", "question"))).toBe(
      true,
    );
    expect(isSideChatPermissionAllowed(request("claude", "mcp__docs__search", "tool"))).toBe(true);
    expect(isSideChatPermissionAllowed(request("codex", "CodexBash", "tool"))).toBe(false);
    expect(isSideChatPermissionAllowed(request("codex", "CodexFileChange", "tool"))).toBe(false);
    expect(isSideChatPermissionAllowed(request("claude", "Bash", "tool"))).toBe(false);
  });

  test("puts the boundary after the inherited snapshot", () => {
    const text = buildSideChatContextText("[User] hello");

    expect(text.startsWith("[User] hello")).toBe(true);
    expect(text.indexOf("Side conversation boundary.")).toBeGreaterThan(
      text.indexOf("[User] hello"),
    );
  });
});
