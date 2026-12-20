import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import {
  contextWindowDetails,
  onWorkLogin,
  scriptAgentUsage,
  seedAgentWithContextWindow,
  usageCard,
} from "../support/helpers/context-window";
import { openAgentRoute } from "../support/helpers/mock-agent";
import { getServerId } from "../support/helpers/server-id";
import { claudeAndCodexReports } from "../support/helpers/usage-sidebar-item";
import { waitForWorkspaceInSidebar } from "../support/helpers/workspace-ui";

// The cells are narrow and short on purpose: the wide card with usage cards is wider and taller
// than either one, so it can only fit by being kept inside its cell.
const VIEWPORT = { width: 800, height: 420 };
const METER_NAME = "Context window 25% used";

function cellLocator(page: Page, serverId: string, workspaceId: string): Locator {
  return page.getByTestId(`pinned-grid-cell-${serverId}:${workspaceId}`);
}

async function expectBoxInside(inner: Locator, outer: Locator): Promise<void> {
  const innerBox = await inner.boundingBox();
  const outerBox = await outer.boundingBox();
  if (!innerBox || !outerBox) throw new Error("Both boxes must be on screen.");
  expect(innerBox.x, "left edge").toBeGreaterThanOrEqual(outerBox.x - 0.5);
  expect(innerBox.y, "top edge").toBeGreaterThanOrEqual(outerBox.y - 0.5);
  expect(innerBox.x + innerBox.width, "right edge").toBeLessThanOrEqual(
    outerBox.x + outerBox.width + 0.5,
  );
  expect(innerBox.y + innerBox.height, "bottom edge").toBeLessThanOrEqual(
    outerBox.y + outerBox.height + 0.5,
  );
}

test.describe("context window hover card in pinned grid cells", () => {
  test.describe.configure({ timeout: 240_000 });

  test("the card stays inside the cell whose meter opened it", async ({ page }) => {
    const serverId = getServerId();
    const first = await seedAgentWithContextWindow();
    const second = await seedAgentWithContextWindow();
    try {
      await page.setViewportSize(VIEWPORT);
      const usage = await scriptAgentUsage(page);
      const [claude, codex] = claudeAndCodexReports();
      // Each cell asks for its agent's usage on every mount, and how often a cell mounts while the
      // grid lays out depends on timing; the test checks the card's position, not the request count.
      for (let request = 0; request < 8; request += 1) {
        usage.answerNext([onWorkLogin(claude!), onWorkLogin(codex!)]);
      }

      for (const workspace of [first, second]) {
        await workspace.client.setWorkspacePinned(workspace.workspaceId, true);
      }
      await openAgentRoute(page, first);
      await openAgentRoute(page, second);
      for (const workspace of [first, second]) {
        await waitForWorkspaceInSidebar(page, { serverId, workspaceId: workspace.workspaceId });
      }
      await page.locator('[data-testid="sidebar-pinned-grid-mode-2"]:visible').first().click();
      const cells = [first, second].map((workspace) =>
        cellLocator(page, serverId, workspace.workspaceId),
      );
      for (const cell of cells) await expect(cell).toBeVisible({ timeout: 30_000 });

      // The meter in the right-hand cell sits at that cell's right edge, where a card centered
      // on it hangs out of the cell.
      const boxes = await Promise.all(cells.map((cell) => cell.boundingBox()));
      const rightIndex = (boxes[0]?.x ?? 0) > (boxes[1]?.x ?? 0) ? 0 : 1;
      const rightCell = cells[rightIndex]!;

      const meter = rightCell.getByRole("img", { name: METER_NAME, exact: true });
      await meter.hover({ timeout: 30_000 });
      const card = contextWindowDetails(page);
      await expect(card).toBeVisible();
      await expect(usageCard(card, "claude:work")).toBeVisible();

      await expectBoxInside(card, rightCell);
    } finally {
      await second.cleanup();
      await first.cleanup();
    }
  });
});
