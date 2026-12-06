import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openMainMenu } from "./menu-header-smoke.mjs";
import { editPaneAddress } from "./pane-address-smoke.mjs";
import { checkComparisonOptionToggles, closeToolWindow, openToolWindow } from "./tool-window-smoke.mjs";
import { nativeToolWindowAction } from "./git-diff-native-smoke.mjs";

export async function testFolderComparisonWindow({ main, root, startDesktop, exitDesktop, pid }) {
  const title = "Compare files";
  const placementPath = join(root, "webview", "compare-files-placement.json");
  const windowAction = (action) => nativeToolWindowAction(pid(), title, action);
  const windowBounds = () => JSON.parse(windowAction("bounds"));
  const assertBounds = (expected) => {
    const actual = windowBounds();
    for (const key of ["x", "y", "width", "height"]) {
      assert.ok(Math.abs(actual[key] - expected[key]) <= 3, `Compare files ${key}: expected ${expected[key]}, got ${actual[key]}.`);
    }
  };
  async function navigate(side, path, item) {
    const address = await editPaneAddress(main, side);
    await address.fill(path);
    await address.press("Enter");
    await main.locator(`#${side}-files`).getByRole("option", { name: item }).waitFor();
  }
  async function openFromPanes() {
    for (const side of ["left", "right"]) {
      await navigate(side, join(root, `folder-comparison-${side}`, "nested"), /^initial\.txt/);
      await main.locator(`#${side}-files`).getByRole("option", { name: /^initial\.txt/ }).click();
    }
    const files = await openMainMenu(main, "Files");
    return openToolWindow(main, () => files.getByRole("menuitem", { name: "Compare", exact: true }).click(), title);
  }

  for (const side of ["left", "right"]) {
    const folder = join(root, `folder-comparison-${side}`);
    await mkdir(join(folder, "nested"), { recursive: true });
    await writeFile(join(folder, "nested", "initial.txt"), `${side} comparison opened from the panes\n`);
    await writeFile(join(folder, "nested", "fixture.txt"), `${side} file content\n`);
  }
  const original = await openFromPanes();
  await original.getByLabel("File differences", { exact: true }).waitFor();
  windowAction("resize");
  const saved = windowBounds();
  windowAction("maximize");
  await original.getByRole("button", { name: "Restore window", exact: true }).waitFor();
  await closeToolWindow(original);
  assert.equal(JSON.parse(await readFile(placementPath, "utf8")).maximized, true);
  for (const side of ["left", "right"]) await navigate(side, join(root, `folder-comparison-${side}`), /^nested/);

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
  const viewer = await openToolWindow(folderWindow, () => action.press("Enter"), title);
  const difference = viewer.getByLabel("File differences", { exact: true });
  await difference.getByText("left file content", { exact: true }).waitFor();
  await difference.getByText("right file content", { exact: true }).waitFor();
  await viewer.waitForFunction(() => document.activeElement?.classList.contains("comparison"));
  assert.equal(windowBounds().state, "Maximized");
  windowAction("restore");
  await viewer.getByRole("button", { name: "Maximize window", exact: true }).waitFor();
  assertBounds(saved);
  await checkComparisonOptionToggles(viewer);
  windowAction("resize");
  const updated = windowBounds();
  await closeToolWindow(viewer);
  assert.ok(await dialog.getByLabel("Show matching files").isChecked());
  await action.waitFor();
  await closeToolWindow(folderWindow, () => dialog.locator(".dialog-footer").getByRole("button", { name: "Close", exact: true }).click());
  await exitDesktop(main);
  main = await startDesktop();
  const reopened = await openFromPanes();
  assertBounds(updated);
  await closeToolWindow(reopened);
  const placement = JSON.parse(await readFile(placementPath, "utf8"));
  await writeFile(placementPath, JSON.stringify({ ...placement, normal: { ...placement.normal, origin: [90_000, 90_000] } }));
  const visible = await openFromPanes();
  const bounds = windowBounds();
  const { area, x, y, width, height } = bounds;
  assert.ok(x >= area.x - 3 && y >= area.y - 3, JSON.stringify(bounds));
  assert.ok(x + width <= area.x + area.width + 3 && y + height <= area.y + area.height + 3, JSON.stringify(bounds));
  await closeToolWindow(visible);
  console.log("Verified Compare files placement across both launch contexts and restart, maximized restore, and the missing-display fallback.");
  return main;
}
