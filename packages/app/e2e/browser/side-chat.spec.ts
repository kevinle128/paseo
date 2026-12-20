import { expect } from "@playwright/test";
import { buildHostAgentDetailRoute } from "@/utils/host-routes";
import { test } from "../support/fixtures";
import { composerLocator, expectComposerVisible } from "../support/helpers/composer";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { openSidePanelNewTab } from "../support/helpers/workspace-tabs";

// The e2e daemon runs the mock provider, which cannot enforce a read-only side chat, so these
// specs cover the refusal. Opening a side chat from Codex or Claude is covered by the daemon
// e2e `side-chat.e2e.test.ts` and the app unit tests.
const UNSUPPORTED = "This provider does not support a read-only side chat yet.";

let workspace: SeededWorkspace;
let agentId: string;

test.beforeAll(async () => {
  workspace = await seedWorkspace({ repoPrefix: "side-chat-e2e-" });
  const agent = await workspace.client.createAgent({
    provider: "mock",
    cwd: workspace.repoPath,
    workspaceId: workspace.workspaceId,
    title: "Side chat parent",
  });
  agentId = agent.id;
});

test.afterAll(async () => {
  await workspace?.cleanup();
});

test("the Side chat card is disabled for a provider that cannot enforce read-only", async ({
  page,
}) => {
  await page.goto(buildHostAgentDetailRoute(getServerId(), agentId, workspace.workspaceId));
  await expectComposerVisible(page);

  const launcher = await openSidePanelNewTab(page);
  const card = launcher.getByTestId("workspace-new-tab-side-chat");

  await expect(card).toContainText(UNSUPPORTED);
  await expect(card).toBeDisabled();
  await expect(page.getByTestId("side-chat-panel")).toHaveCount(0);
});

test("/side reports the same refusal in the composer", async ({ page }) => {
  await page.goto(buildHostAgentDetailRoute(getServerId(), agentId, workspace.workspaceId));
  await expectComposerVisible(page);

  const composer = composerLocator(page);
  await composer.fill("/side what changed?");
  await composer.press("Enter");

  await expect(page.getByText(UNSUPPORTED).first()).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("side-chat-panel")).toHaveCount(0);
});
