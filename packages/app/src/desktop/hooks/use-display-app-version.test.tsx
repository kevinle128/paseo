// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useDisplayAppVersion } from "./use-display-app-version";

const mocks = vi.hoisted(() => ({
  isElectronRuntime: vi.fn(() => false),
  getDesktopRuntimeInfo: vi.fn(),
}));

vi.mock("@/desktop/host", () => ({ isElectronRuntime: mocks.isElectronRuntime }));
vi.mock("@/utils/app-version", () => ({ resolveAppVersion: () => "0.20.2" }));
vi.mock("@/desktop/updates/desktop-updates", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/desktop/updates/desktop-updates")>();
  return { ...actual, getDesktopRuntimeInfo: mocks.getDesktopRuntimeInfo };
});

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient();
  return createElement(QueryClientProvider, { client: queryClient }, children);
}

describe("useDisplayAppVersion", () => {
  beforeEach(() => {
    mocks.isElectronRuntime.mockReset();
    mocks.getDesktopRuntimeInfo.mockReset();
  });

  it("shows the bundle version outside Electron without querying the shell", () => {
    mocks.isElectronRuntime.mockReturnValue(false);

    const { result } = renderHook(() => useDisplayAppVersion(), { wrapper });

    expect(result.current).toBe("0.20.2");
    expect(mocks.getDesktopRuntimeInfo).not.toHaveBeenCalled();
  });

  it("shows the desktop shell version in Electron", async () => {
    mocks.isElectronRuntime.mockReturnValue(true);
    mocks.getDesktopRuntimeInfo.mockResolvedValue({ appVersion: "0.20.2-mf.3" });

    const { result } = renderHook(() => useDisplayAppVersion(), { wrapper });

    await waitFor(() => expect(result.current).toBe("0.20.2-mf.3"));
  });
});
