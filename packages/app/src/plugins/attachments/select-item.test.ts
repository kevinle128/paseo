import { describe, expect, it, vi } from "vitest";
import type { ComposerModel, ComposerState } from "@/composer/model";
import type { InstalledPlugin, PluginAttachmentSourceContribution } from "../types";
import { selectAttachmentItem } from "./picker";

const state: ComposerState = {
  context: "agent",
  prompt: "",
  attachments: [],
  provider: null,
  model: null,
  mode: null,
  thinking: null,
  options: {},
  metadata: {},
};
const model = { getState: () => state } as unknown as ComposerModel;
const plugin = { id: "tasks", locale: "en" } as unknown as InstalledPlugin;

function select(pane: { workspaceId: string; agentId: string | null; draftId: string | null }) {
  const onSelect = vi.fn(async () => undefined);
  const source = { id: "tasks", onSelect } as unknown as PluginAttachmentSourceContribution;
  const actions: Promise<void>[] = [];
  const done = selectAttachmentItem({
    entry: { plugin, source, key: "tasks/tasks" },
    item: {
      id: "t-1",
      identifier: "T-1",
      title: "Task",
      url: "https://example.com/t-1",
      text: "Task T-1",
      resourceType: "task",
    },
    model,
    pane,
    attachments: [],
    onChangeAttachments: () => undefined,
    onPluginAction: (action) => actions.push(action),
  });
  return { done, onSelect, actions };
}

describe("selectAttachmentItem", () => {
  it("gives onSelect the running agent's pane", async () => {
    const pane = { workspaceId: "ws-1", agentId: "agent-1", draftId: null };
    const { done, onSelect, actions } = select(pane);
    await Promise.all(actions);

    expect(done).toBe(true);
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ pane }));
  });

  it("gives onSelect the draft pane", async () => {
    const pane = { workspaceId: "ws-1", agentId: null, draftId: "draft_a" };
    const { onSelect, actions } = select(pane);
    await Promise.all(actions);

    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ pane }));
  });

  it("does not call onSelect for a composer that names no pane", () => {
    const { done, onSelect, actions } = select({
      workspaceId: "ws-1",
      agentId: null,
      draftId: null,
    });

    expect(done).toBe(false);
    expect(actions).toHaveLength(0);
    expect(onSelect).not.toHaveBeenCalled();
  });
});
