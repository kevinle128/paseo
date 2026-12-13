// Shared by the text panel browser tests: a real file handle over an in-memory session, and the
// providers and host session the panel reads.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type PluginFile } from "@getpaseo/plugin/client";
import React, { createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { createPaneFocusContextValue, PaneFocusProvider } from "@/panels/pane-context";
import { useSessionStore, type DaemonServerInfo } from "@/stores/session-store";
import { FileHandle } from "../file/handle";
import { InMemoryFileSession } from "../file/testing";
import type { BuiltinFilePanelProps } from "../panels";

const PANE_FOCUS = createPaneFocusContextValue({ isWorkspaceFocused: true, isPaneFocused: true });

export const HOST_ID = "text-panel-host";

/** A session that counts the range reads it serves. */
export class CountingSession extends InMemoryFileSession {
  rangeReads = 0;

  override async readRange(input: Parameters<InMemoryFileSession["readRange"]>[0]) {
    this.rangeReads += 1;
    return super.readRange(input);
  }
}

export function openFile(
  session: InMemoryFileSession,
  path: string,
  content: string | Uint8Array,
  options?: Parameters<InMemoryFileSession["put"]>[2],
): PluginFile {
  session.put(path, content, options);
  const handle = new FileHandle(session, { cwd: "/repo", path }, `/repo/${path}`);
  handle.setObserving(true);
  return handle.file;
}

/** The host session the panel reads `fileReadRange` from. */
export function seedHostSession(fileReadRange: boolean): void {
  const store = useSessionStore.getState();
  store.initializeSession(HOST_ID, null, 0);
  const features = { fileReadRange } as NonNullable<DaemonServerInfo["features"]>;
  store.updateSessionServerInfo(HOST_ID, {
    serverId: HOST_ID,
    hostname: null,
    version: null,
    features,
  });
}

export function clearHostSession(): void {
  useSessionStore.getState().clearSession(HOST_ID);
}

export interface PanelHarness {
  render(node: ReactNode): void;
  unmount(): void;
  container: HTMLDivElement;
}

/** Mounts into a sized container, under the providers the preview hooks need. */
export function createHarness(): PanelHarness {
  vi.stubGlobal("React", React);
  // The worker updates the view on its own schedule, so tests wait for what the user sees.
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:800px;height:480px";
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    container,
    render(node) {
      root.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(
            I18nextProvider,
            { i18n },
            <PaneFocusProvider value={PANE_FOCUS}>{node}</PaneFocusProvider>,
          ),
        ),
      );
    },
    unmount() {
      root.unmount();
      container.remove();
      queryClient.clear();
      vi.unstubAllGlobals();
    },
  };
}

const TEST_LAYOUT: BuiltinFilePanelProps["layout"] = { compact: false, platform: "web" };

export const TEST_HOST = { id: HOST_ID, label: "Host" } as BuiltinFilePanelProps["host"];
export const TEST_TAB = {
  id: "tab",
  setModified: () => {},
  setTitle: () => {},
} as unknown as BuiltinFilePanelProps["tab"];

export function panelProps(file: PluginFile, path: string, lineStart?: number) {
  return {
    file,
    tab: TEST_TAB,
    params: { path, ...(lineStart ? { lineStart } : {}) },
    revision: 0,
    workspaceId: "workspace",
    host: TEST_HOST,
    layout: TEST_LAYOUT,
    theme: {} as BuiltinFilePanelProps["theme"],
  } as const;
}

/** `lines` lines of exactly 100 bytes, each `Entry N: ` and then filler. */
export function logBytes(lines: number, prefix = "Entry"): Uint8Array {
  const encoder = new TextEncoder();
  const bytes = new Uint8Array(lines * 100);
  for (let line = 0; line < lines; line++) {
    const text = `${prefix} ${line + 1}: `.padEnd(99, "x");
    bytes.set(encoder.encode(`${text}\n`), line * 100);
  }
  return bytes;
}
