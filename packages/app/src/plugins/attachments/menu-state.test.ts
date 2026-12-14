import { describe, expect, it, vi } from "vitest";
import type { ComposerModel, ComposerState } from "@/composer/model";
import type { InstalledPlugin, PluginAttachmentSourceContribution } from "../types";
import { createMenuStateReader } from "./menu-state";

function state(prompt: string): ComposerState {
  return {
    context: "agent",
    prompt,
    attachments: [],
    provider: null,
    model: null,
    mode: null,
    thinking: null,
    options: {},
    metadata: {},
  };
}

function fakeModel() {
  let current = state("");
  const listeners = new Set<() => void>();
  const model = {
    getState: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as ComposerModel;
  return {
    model,
    type(prompt: string) {
      current = state(prompt);
      for (const listener of listeners) listener();
    },
    listenerCount: () => listeners.size,
  };
}

const pane = { workspaceId: "ws-1", agentId: "agent-1", draftId: null };

const plugin = {
  id: "tasks",
  locale: "en",
  i18n: { resolve: (text: string) => text },
} as unknown as InstalledPlugin;

describe("createMenuStateReader", () => {
  it("does not call menuItem while nothing reads it, however much the user types", () => {
    const menuItem = vi.fn(() => ({ disabled: true, hint: "Linked" }));
    const source = { id: "tasks", menuItem } as unknown as PluginAttachmentSourceContribution;
    const { model, type, listenerCount } = fakeModel();

    createMenuStateReader({ plugin, source, model, pane });
    type("a");
    type("ab");

    expect(menuItem).not.toHaveBeenCalled();
    expect(listenerCount()).toBe(0);
  });

  it("hands menuItem the pane the menu belongs to", () => {
    const menuItem = vi.fn(() => undefined);
    const source = { id: "tasks", menuItem } as unknown as PluginAttachmentSourceContribution;
    const { model } = fakeModel();

    createMenuStateReader({ plugin, source, model, pane }).read();

    expect(menuItem).toHaveBeenCalledWith(expect.anything(), { pane });
  });

  it("evaluates once per composer state and returns the same object until it changes", () => {
    const menuItem = vi.fn(() => ({ disabled: true, hint: "Linked" }));
    const source = { id: "tasks", menuItem } as unknown as PluginAttachmentSourceContribution;
    const { model, type } = fakeModel();
    const reader = createMenuStateReader({ plugin, source, model, pane });

    const first = reader.read();
    expect(reader.read()).toBe(first);
    expect(menuItem).toHaveBeenCalledTimes(1);
    expect(first).toEqual({ disabled: true, tooltip: "Linked" });

    type("changed");
    expect(reader.read()).not.toBe(first);
    expect(menuItem).toHaveBeenCalledTimes(2);
  });

  it("leaves the row enabled when menuItem throws", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const source = {
      id: "tasks",
      menuItem: () => {
        throw new Error("boom");
      },
    } as unknown as PluginAttachmentSourceContribution;
    const { model } = fakeModel();

    expect(createMenuStateReader({ plugin, source, model, pane }).read()).toEqual({
      disabled: false,
      tooltip: undefined,
    });
    warn.mockRestore();
  });
});
