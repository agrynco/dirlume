import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openMainMenu } from "./menu-header-smoke.mjs";
import { editPaneAddress } from "./pane-address-smoke.mjs";
import { closeToolWindow, openToolWindow } from "./tool-window-smoke.mjs";

export async function testFolderComparisonWindow(main, root) {
  for (const side of ["left", "right"]) {
    const folder = join(root, `folder-comparison-${side}`);
    await mkdir(join(folder, "nested"), { recursive: true });
    await writeFile(join(folder, "nested", "fixture.txt"), `${side} file content\n`);
    const address = await editPaneAddress(main, side);
    await address.fill(folder);
    await address.press("Enter");
    await main.locator(`#${side}-files`).getByRole("option", { name: /^nested/ }).waitFor();
  }

  const menu = await openMainMenu(main, "Files");
  const folderWindow = await openToolWindow(main, () => menu.getByRole("menuitem", { name: "Compare folders", exact: true }).click(), "Compare folders");
  const dialog = folderWindow.getByRole("dialog", { name: "Compare folders", exact: true });
  assert.equal(await dialog.locator(".tool-window-resize-edge").count(), 7);
  await dialog.getByRole("button", { name: "Maximize window", exact: true }).click();
  await dialog.getByRole("button", { name: "Restore window", exact: true }).click();
  await main.locator("#left-files").getByRole("option", { name: /^nested/ }).click();
  await dialog.getByRole("button", { name: "Compare", exact: true }).click();
  await dialog.getByRole("status").getByText(/^Comparison complete/).waitFor();
  await dialog.getByLabel("Show matching files").check();
  const row = dialog.getByRole("row").filter({ has: folderWindow.getByRole("rowheader", { name: "nested/fixture.txt", exact: true }) });
  const action = row.getByRole("button", { name: "Compare file", exact: true });
  const viewer = await openToolWindow(folderWindow, () => action.press("Enter"), "Compare files");
  const difference = viewer.getByLabel("File differences", { exact: true });
  await difference.getByText("left file content", { exact: true }).waitFor();
  await difference.getByText("right file content", { exact: true }).waitFor();
  await closeToolWindow(viewer);
  assert.ok(await dialog.getByLabel("Show matching files").isChecked());
  await action.waitFor();
  await closeToolWindow(folderWindow, () => dialog.locator(".dialog-footer").getByRole("button", { name: "Close", exact: true }).click());
}
