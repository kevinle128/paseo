/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "@/stores/session-store";
import { collectAllTabs, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { usePendingSideChats } from "./pending-side-chats";
import { useStartSideChat } from "./side-chat";

const SERVER_ID = "server-1";
const WORKSPACE_KEY = `${SERVER_ID}:workspace-1`;
const PARENT = { agentId: "parent-1", provider: "codex", workspaceId: "workspace-1" };

const runtime = vi.hoisted(() => ({
  client: null as {
    createSideChat: ReturnType<typeof vi.fn>;
    deleteAgent: ReturnType<typeof vi.fn>;
  } | null,
}));

vi.mock("@/runtime/host-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/runtime/host-runtime")>()),
  useHostRuntimeClient: () => runtime.client,
}));

function sideChatTabs() {
  const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[WORKSPACE_KEY];
  return layout ? collectAllTabs(layout.root).filter((tab) => tab.target.kind === "side_chat") : [];
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  useWorkspaceLayoutStore.setState({ layoutByWorkspace: {}, explorerSidebarPaneIdByWorkspace: {} });
  usePendingSideChats.setState({ agentIds: new Set() });
  useSessionStore.setState({
    sessions: {
      [SERVER_ID]: { serverInfo: { features: { sideChat: true, sideChatEphemeral: true } } },
    } as never,
  });
  runtime.client = { createSideChat: vi.fn(), deleteAgent: vi.fn(async () => undefined) };
});

describe("useStartSideChat", () => {
  it("opens the tab with the id it sends, before the daemon answers", async () => {
    const created = deferred<{ agentId: string }>();
    runtime.client!.createSideChat.mockReturnValue(created.promise);
    const { result } = renderHook(() => useStartSideChat(SERVER_ID));

    const started = result.current({ parent: PARENT, initialPrompt: "why?" });

    const [tab] = sideChatTabs();
    expect(tab?.target.kind === "side_chat" && tab.target.workspaceId).toBe("workspace-1");
    const agentId = tab?.target.kind === "side_chat" ? tab.target.agentId : "";
    expect(runtime.client!.createSideChat).toHaveBeenCalledWith("parent-1", {
      initialPrompt: "why?",
      agentId,
    });
    expect(usePendingSideChats.getState().agentIds.has(agentId)).toBe(true);

    created.resolve({ agentId });
    await started;
    expect(usePendingSideChats.getState().agentIds.has(agentId)).toBe(false);
    expect(sideChatTabs()).toHaveLength(1);
  });

  it("closes the tab and reports the error when the daemon refuses", async () => {
    runtime.client!.createSideChat.mockRejectedValue(new Error("boom"));
    const { result } = renderHook(() => useStartSideChat(SERVER_ID));

    await expect(result.current({ parent: PARENT })).rejects.toThrow("boom");

    expect(sideChatTabs()).toHaveLength(0);
    expect(usePendingSideChats.getState().agentIds.size).toBe(0);
  });

  it("opens no tab when the host cannot run side chats", async () => {
    useSessionStore.setState({
      sessions: { [SERVER_ID]: { serverInfo: { features: { sideChat: true } } } } as never,
    });
    const { result } = renderHook(() => useStartSideChat(SERVER_ID));

    await expect(result.current({ parent: PARENT })).rejects.toThrow(/Update the host/);

    expect(sideChatTabs()).toHaveLength(0);
    expect(runtime.client!.createSideChat).not.toHaveBeenCalled();
  });

  it("deletes the side chat when its tab was closed while it was being created", async () => {
    const created = deferred<{ agentId: string }>();
    runtime.client!.createSideChat.mockReturnValue(created.promise);
    const { result } = renderHook(() => useStartSideChat(SERVER_ID));
    const started = result.current({ parent: PARENT });
    const [tab] = sideChatTabs();
    useWorkspaceLayoutStore.getState().closeTab(WORKSPACE_KEY, tab!.tabId);

    created.resolve({ agentId: "x" });
    await started;

    expect(runtime.client!.deleteAgent).toHaveBeenCalledOnce();
  });
});
