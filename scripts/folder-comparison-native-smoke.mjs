import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openMainMenu } from "./menu-header-smoke.mjs";
import { editPaneAddress } from "./pane-address-smoke.mjs";
import { checkComparisonOptionToggles, closeToolWindow, hideComparisonOptions, openToolWindow, showComparisonOptions } from "./tool-window-smoke.mjs";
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
  async function selectPair(name, reversed = false) {
    const sides = ["left", "right"];
    for (const [index, side] of sides.entries()) {
      const folder = sides[reversed ? 1 - index : index];
      const item = new RegExp(`^${name}\\.txt`);
      await navigate(side, join(root, `folder-comparison-${folder}`, "nested"), item);
      await main.locator(`#${side}-files`).getByRole("option", { name: item }).click();
    }
  }
  async function openFromPanes() {
    await selectPair("initial");
    const files = await openMainMenu(main, "Files");
    return openToolWindow(main, () => files.getByRole("menuitem", { name: "Compare", exact: true }).click(), title);
  }
  async function restore(tool, action) {
    const count = tool.context().pages().length;
    await action();
    await tool.waitForFunction(async () => !await window.__TAURI_INTERNALS__.invoke("plugin:window|is_minimized"), null, { polling: 100 });
    assert.equal(tool.context().pages().length, count, "Reopening the same pair reuses its native window.");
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
  const comparison = viewer.getByRole("dialog", { name: "Compare files", exact: true });
  await showComparisonOptions(comparison);
  await comparison.getByLabel("Layout", { exact: true }).selectOption("side-by-side");
  await hideComparisonOptions(comparison);
  windowAction("resize");
  const updated = windowBounds();
  assert.equal(updated.owned, false, "Windows can list the comparison independently of the main window.");
  const headings = await difference.locator(".comparison-head > span[data-tooltip]").evaluateAll((items) => items.map((item) => item.dataset.tooltip));
  await viewer.getByRole("button", { name: "Apply to left", exact: true }).click();
  const edited = difference.locator('[data-diff-side="left"]').getByText("right file content", { exact: true });
  await edited.waitFor();
  windowAction("minimize");
  assert.equal(String(windowAction("state")).trim(), "Minimized");
  await main.locator("#left-files").getByRole("option", { name: /^nested/ }).click();
  windowAction("restore");
  assert.equal(windowBounds().state, "Normal");
  await edited.waitFor();
  windowAction("minimize");
  await restore(viewer, () => action.press("Enter"));
  assert.equal(windowBounds().state, "Normal");
  await edited.waitFor();
  windowAction("maximize");
  windowAction("minimize");
  await selectPair("fixture", true);
  const files = await openMainMenu(main, "Files");
  await restore(viewer, () => files.getByRole("menuitem", { name: "Compare", exact: true }).click());
  assert.equal(windowBounds().state, "Maximized");
  assert.deepEqual(await difference.locator(".comparison-head > span[data-tooltip]").evaluateAll((items) => items.map((item) => item.dataset.tooltip)), headings);
  await edited.waitFor();
  const separate = await openFromPanes();
  assert.notEqual(separate, viewer);
  await closeToolWindow(separate);
  windowAction("restore");
  await closeToolWindow(viewer, async () => {
    await viewer.keyboard.press("Escape");
    await viewer.getByRole("dialog", { name: "Unsaved changes", exact: true }).getByRole("button", { name: "Discard changes", exact: true }).click();
  });
  assert.ok(await dialog.getByLabel("Show matching files").isChecked());
  await action.waitFor();
  nativeToolWindowAction(pid(), "Compare folders", "minimize");
  for (const [side, folder] of [["left", "right"], ["right", "left"]]) await navigate(side, join(root, `folder-comparison-${folder}`), /^nested/);
  const folders = await openMainMenu(main, "Files");
  await restore(folderWindow, () => folders.getByRole("menuitem", { name: "Compare folders", exact: true }).click());
  assert.ok(await dialog.getByLabel("Show matching files").isChecked());
  await action.waitFor();

  await selectPair("fixture", true);
  const distinct = await openMainMenu(main, "Files");
  const secondFolder = await openToolWindow(main, () => distinct.getByRole("menuitem", { name: "Compare folders", exact: true }).click(), "Compare folders");
  await secondFolder.getByRole("button", { name: "Compare", exact: true }).click();
  await secondFolder.getByLabel("Show matching files").check();
  const secondRow = secondFolder.getByRole("row").filter({ has: secondFolder.getByRole("rowheader", { name: "fixture.txt", exact: true }) });
  const secondViewer = await openToolWindow(secondFolder, () => secondRow.getByRole("button", { name: "Compare file", exact: true }).click(), title);
  await secondViewer.getByLabel("File differences", { exact: true }).locator('[data-diff-side="left"]')
    .getByText("right file content", { exact: true }).waitFor();
  await closeToolWindow(secondViewer);
  await closeToolWindow(secondFolder, () => secondFolder.locator(".dialog-footer").getByRole("button", { name: "Close", exact: true }).click());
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
  console.log("Verified Compare files placement, independent taskbar windows, reuse across launch contexts and reversed pairs, multiple folder results, unsaved edits, and restart.");
  return main;
}
