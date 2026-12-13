import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { buildHostWorkspaceRoute } from "../../src/utils/host-routes";
import { metroTest as test, expect } from "../support/fixtures";
import { buildSeededHost } from "../support/helpers/daemon-registry";
import {
  expectFileTabOpen,
  openFileExplorer,
  openFileFromExplorer,
} from "../support/helpers/file-explorer";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { seedWorkspace } from "../support/helpers/seed-client";

const MIB = 1024 * 1024;

function filePane(page: Page) {
  return page.getByTestId("workspace-file-pane").filter({ visible: true });
}

function filler(bytes: number): string {
  return `${"x".repeat(127)}\n`.repeat(bytes / 128).replace(/^x/, "F");
}

async function openPublishedHost(
  page: Page,
  daemon: { serverId: string; port: number },
  workspaceId: string,
) {
  const host = buildSeededHost({
    serverId: daemon.serverId,
    endpoint: `127.0.0.1:${daemon.port}`,
    nowIso: new Date().toISOString(),
  });
  await page.addInitScript((seededHost) => {
    localStorage.setItem("@paseo:e2e", "1");
    localStorage.setItem("@paseo:daemon-registry", JSON.stringify([seededHost]));
  }, host);
  await page.goto(buildHostWorkspaceRoute(daemon.serverId, workspaceId));
}

test("a host without range reads asks for an update past the whole-read limit", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const daemon = await startIsolatedHostDaemon(`srv_text_old_${randomUUID()}`, {
    publishedVersion: "0.20.2",
  });
  try {
    const project = await seedWorkspace({ repoPrefix: "large-text-old-host-", port: daemon.port });
    try {
      await writeFile(path.join(project.repoPath, "big.log"), filler(65 * MIB), "utf8");
      await writeFile(path.join(project.repoPath, "small.log"), filler(2 * MIB), "utf8");
      await openPublishedHost(page, daemon, project.workspaceId);
      await openFileExplorer(page);

      await openFileFromExplorer(page, "big.log");
      await expectFileTabOpen(page, "big.log");
      const update = filePane(page).getByTestId("file-large-text-update-host");
      await expect(update).toContainText(
        "Update the host to preview text files larger than 64.0 MB.",
      );
      await expect(update).toContainText("65.0 MB");
      await expect(filePane(page).getByTestId("file-preview-download")).toBeVisible();
      await expect(filePane(page).getByText("Load anyway")).toHaveCount(0);
      await expect(filePane(page).getByText("Try again")).toHaveCount(0);

      await openFileFromExplorer(page, "small.log");
      await expectFileTabOpen(page, "small.log");
      await expect(filePane(page).getByLabel("Source for small.log")).toContainText("Fxxx", {
        timeout: 60_000,
      });
    } finally {
      await project.cleanup();
    }
  } finally {
    await daemon.close();
  }
});
