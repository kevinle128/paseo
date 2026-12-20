import { expect } from "@playwright/test";

/**
 * Opens the Side panel of the visible workspace and returns it. A closed Side panel that holds
 * tabs asks which one to reveal, so this picks the first when that menu appears.
 */
export async function openSidePanel(page) {
  const toggle = page.getByTestId("workspace-explorer-toggle").filter({ visible: true }).first();
  await expect(toggle).toBeVisible({ timeout: 30_000 });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.click();
    const openTabsMenu = page.getByTestId("side-panel-open-tabs-menu").filter({ visible: true });
    await expect(async () => {
      const expanded = (await toggle.getAttribute("aria-expanded")) === "true";
      expect(expanded || (await openTabsMenu.count()) > 0).toBe(true);
    }).toPass({ timeout: 10_000 });
    if ((await toggle.getAttribute("aria-expanded")) !== "true") {
      await openTabsMenu.locator('[data-testid^="side-panel-open-tab-"]').first().click();
    }
  }
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const sidebar = page.getByTestId("workspace-explorer-sidebar").filter({ visible: true }).first();
  await expect(sidebar).toBeVisible({ timeout: 30_000 });
  return sidebar;
}
