import React, { useMemo, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { SIDE_CHAT_PARENT_LABEL } from "@getpaseo/protocol/agent-labels";
import type { AgentMode } from "@getpaseo/protocol/agent-types";
import { ComposerKeyboardScopeProvider } from "@/composer/keyboard-scope";
import { ActionRegistryProvider } from "@/actions";
import { createCoreRegistries, type CoreRegistries } from "@/core-actions";
import { useAgentModeCycleShortcut, type AgentModeControlValue } from "./mode-control";
import { CommandCenterProvider, useCommandCenterContributions } from "@/command-center/provider";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import type { ToastApi } from "@/components/toast-host";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { AgentControls } from ".";
import { KeybindingRegistryProvider } from "@/keyboard";

beforeEach(() => vi.stubGlobal("React", React));
afterEach(cleanup);

const MODES: AgentMode[] = [
  { id: "default", label: "Default" },
  { id: "plan", label: "Plan" },
  { id: "bypass", label: "Bypass" },
];

let core: CoreRegistries | null = null;

// A composer's controls with no Mode control mounted, as a compact composer renders them while
// its settings drawer is closed.
function ComposerControlsProbe({
  selectedModeId,
  onSelectMode,
}: {
  selectedModeId: string;
  onSelectMode: (modeId: string) => void;
}) {
  const modeControl = useMemo<AgentModeControlValue>(
    () => ({
      provider: "claude",
      providerDefinitions: [],
      modeOptions: MODES,
      selectedModeId,
      onSelectMode,
    }),
    [onSelectMode, selectedModeId],
  );
  useAgentModeCycleShortcut(modeControl);
  return null;
}

function renderComposer(input: { selectedModeId: string; isActiveComposer?: boolean }) {
  const onSelectMode = vi.fn();
  core = createCoreRegistries();
  render(
    <ActionRegistryProvider actions={core.actions} scopes={core.scopes}>
      <ComposerKeyboardScopeProvider
        isPaneFocused
        isActiveComposer={input.isActiveComposer ?? true}
        isCommandCenterTarget
      >
        <ComposerControlsProbe selectedModeId={input.selectedModeId} onSelectMode={onSelectMode} />
      </ComposerKeyboardScopeProvider>
    </ActionRegistryProvider>,
  );
  return onSelectMode;
}

function cycleMode(): boolean {
  const registries = core;
  if (!registries) throw new Error("The composer is not rendered");
  let handled = false;
  act(() => {
    handled = registries.actions.dispatch("paseo/message-input.mode-cycle");
  });
  return handled;
}

describe("useAgentModeCycleShortcut", () => {
  it("cycles to the next mode without a Mode control on screen", () => {
    const onSelectMode = renderComposer({ selectedModeId: "plan" });
    expect(cycleMode()).toBe(true);
    expect(onSelectMode).toHaveBeenCalledWith("bypass");
  });

  it("leaves the shortcut to the composer that takes input", () => {
    const onSelectMode = renderComposer({ selectedModeId: "plan", isActiveComposer: false });
    expect(cycleMode()).toBe(false);
    expect(onSelectMode).not.toHaveBeenCalled();
  });
});

const SERVER_ID = "srv-side-chat-mode";
const AGENT_ID = "agent-1";
const FRAME_STYLE = { width: 900, height: 600, display: "flex" as const };
const GESTURE_ROOT_STYLE = { flex: 1 } as const;
const TOAST = { error: vi.fn(), info: vi.fn(), show: vi.fn() } as unknown as ToastApi;

function createAgent(labels: Record<string, string>): Agent {
  const now = new Date("2026-12-01T12:00:00.000Z");
  return {
    serverId: SERVER_ID,
    id: AGENT_ID,
    provider: "claude",
    status: "idle",
    turn: { phase: "idle" },
    createdAt: now,
    updatedAt: now,
    lastUserMessageAt: now,
    lastActivityAt: now,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: false,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: "default",
    availableModes: MODES,
    pendingPermissions: [],
    persistence: null,
    title: "Agent",
    cwd: "/repo",
    workspaceId: "ws-1",
    model: "claude-sonnet-4",
    parentAgentId: null,
    labels,
  } as unknown as Agent;
}

let commandCenterText = "";

function CommandCenterProbe() {
  commandCenterText = JSON.stringify(useCommandCenterContributions().contributions);
  return null;
}

function ComposerProviders({ children }: { children: ReactNode }) {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <ToastApiProvider api={TOAST}>
        <CommandCenterProvider>
          <ComposerKeyboardScopeProvider isPaneFocused isActiveComposer isCommandCenterTarget>
            {children}
          </ComposerKeyboardScopeProvider>
        </CommandCenterProvider>
      </ToastApiProvider>
    </QueryClientProvider>
  );
}

function renderAgentControls(input: { labels: Record<string, string>; isCompactLayout?: boolean }) {
  const setAgentMode = vi.fn(async () => null);
  const client = { setAgentMode } as unknown as DaemonClient;
  const store = useSessionStore.getState();
  store.initializeSession(SERVER_ID, client);
  store.setAgents(SERVER_ID, new Map([[AGENT_ID, createAgent(input.labels)]]));
  core = createCoreRegistries();
  const controls = (
    <div style={FRAME_STYLE}>
      <AgentControls
        showToolbar
        serverId={SERVER_ID}
        agentId={AGENT_ID}
        isCompactLayout={input.isCompactLayout}
      />
    </div>
  );
  render(
    <GestureHandlerRootView style={GESTURE_ROOT_STYLE}>
      <ActionRegistryProvider actions={core.actions} scopes={core.scopes}>
        <KeybindingRegistryProvider keybindings={core.keybindings}>
          <ComposerProviders>
            {controls}
            <CommandCenterProbe />
          </ComposerProviders>
        </KeybindingRegistryProvider>
      </ActionRegistryProvider>
    </GestureHandlerRootView>,
  );
  return setAgentMode;
}

const SIDE_CHAT = { [SIDE_CHAT_PARENT_LABEL]: "parent-1" };

async function openFoldedSheet() {
  await act(async () => {
    fireEvent.click(screen.getByTestId("combined-model-selector"));
  });
  await vi.waitFor(() => screen.getByTestId("agent-controls-settings-list"));
}

describe("a side chat composer's mode", () => {
  beforeEach(async () => {
    await page.viewport(1200, 800);
  });
  afterEach(() => {
    cleanup();
    useSessionStore.getState().clearSession(SERVER_ID);
  });

  it("shows a read-only label that is not a button in the wide toolbar", async () => {
    renderAgentControls({ labels: SIDE_CHAT });

    const label = await vi.waitFor(() => screen.getByTestId("mode-read-only"));
    expect(label.getAttribute("role")).not.toBe("button");
    expect(label.getAttribute("aria-label")).toBeTruthy();
    expect(label.textContent).toBeTruthy();
    expect(screen.queryByTestId("mode-control")).toBeNull();
  });

  it.each([
    ["the dialog of a narrow pane", 1200, 800],
    ["the sheet of a phone", 390, 800],
  ])("shows the label and no mode picker in %s", async (_name, width, height) => {
    await page.viewport(width, height);
    renderAgentControls({ labels: SIDE_CHAT, isCompactLayout: true });

    await openFoldedSheet();

    screen.getByTestId("mode-read-only");
    expect(screen.queryByTestId("mode-control")).toBeNull();
    expect(screen.queryByTestId("mode-option-plan")).toBeNull();
  });

  it("does not handle the mode shortcut and lists no modes in the Command Center", async () => {
    const setAgentMode = renderAgentControls({ labels: SIDE_CHAT });
    await vi.waitFor(() => screen.getByTestId("mode-read-only"));

    expect(cycleMode()).toBe(false);
    expect(setAgentMode).not.toHaveBeenCalled();
    expect(commandCenterText).not.toContain("command-center-mode-");
  });

  it("keeps the picker, the shortcut and the Command Center modes for any other agent", async () => {
    const setAgentMode = renderAgentControls({ labels: {} });
    await vi.waitFor(() => screen.getByTestId("mode-control"));

    expect(screen.queryByTestId("mode-read-only")).toBeNull();
    await vi.waitFor(() => expect(commandCenterText).toContain("command-center-mode-"));
    expect(cycleMode()).toBe(true);
    await vi.waitFor(() =>
      expect(setAgentMode).toHaveBeenCalledWith(AGENT_ID, "plan", expect.anything()),
    );
  });

  it("keeps the picker in the folded sheet of any other agent", async () => {
    renderAgentControls({ labels: {}, isCompactLayout: true });

    await openFoldedSheet();

    screen.getByTestId("mode-control");
    expect(screen.queryByTestId("mode-read-only")).toBeNull();
  });
});
