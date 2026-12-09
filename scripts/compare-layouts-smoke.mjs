import { editPaneAddress } from "./pane-address-smoke.mjs";
import { checkComparisonOptionsIcon, checkComparisonOptionToggles, closeToolWindow, hideComparisonOptions, openOptionsWindow, openToolWindow, showComparisonOptions } from "./tool-window-smoke.mjs";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openCommandTools, openMainMenu } from "./menu-header-smoke.mjs";

export async function checkChangeOutlines(block, sides) {
  const outlines = block.locator(".diff-change-outline");
  await outlines.first().waitFor();
  assert.deepEqual(await block.locator("[data-outline-side]").evaluateAll((nodes) => nodes.map((node) => node.dataset.outlineSide)), sides);
  await block.evaluate((node) => {
    const close = (a, b) => Math.abs(a - b) < 1.1;
    const marker = node.querySelector(".diff-connector svg").getBoundingClientRect();
    for (const overlay of node.querySelectorAll("[data-outline-side]")) {
      const side = overlay.dataset.outlineSide;
      const left = side === "left";
      const code = [...node.querySelectorAll(`.diff-half.${left ? "removed" : "added"} .diff-text`)];
      const first = code[0].getBoundingClientRect();
      const last = code.at(-1).getBoundingClientRect();
      const outline = overlay.querySelector(".diff-change-outline");
      const leader = overlay.querySelector(".diff-change-leader");
      const border = outline.getBoundingClientRect();
      const line = leader.getBoundingClientRect();
      const style = getComputedStyle(outline);
      const stroke = parseFloat(style.borderTopWidth);
      if (!close(border.top, first.top) || !close(border.bottom, last.bottom) ||
          border.left < first.left || border.right > first.right || border.width <= 0 ||
          !close(line.bottom, border.bottom) || !close(left ? line.right : line.left, left ? marker.left : marker.right) ||
          !close(left ? line.left + 1 : line.right - 1, left ? border.right : border.left) ||
          !(stroke > 0 && stroke <= 1.1) || style.backgroundColor !== "rgba(0, 0, 0, 0)" ||
          style.borderTopColor !== getComputedStyle(leader).backgroundColor) {
        throw new Error(`The ${side} outline or leader is misaligned: ${JSON.stringify({
          first, last, marker, border, line, stroke: style.borderTopWidth, fill: style.backgroundColor,
          color: style.borderTopColor, leaderColor: getComputedStyle(leader).backgroundColor,
        })}`);
      }
    }
  });
}

export async function testCompareLayouts(page, root) {
  const left = join(root, "compare-original");
  const right = join(root, "compare-revised");
  await mkdir(left);
  await mkdir(right);
  const context = Array.from({ length: 55 }, (_, index) => `unchanged context ${index + 1}`).join("\n");
  const longLine = "wrapped original content ".repeat(32);
  const original = ["First", "switch = 100;", longLine, "Keep A", "Remove only", "Keep B", context, "Last"].join("\n");
  const revised = ["First", "switch = 999;", "Keep A", "Keep B", "Insert only", context, "Last"].join("\n");
  await writeFile(join(left, "original.txt"), original);
  await writeFile(join(left, "identical.txt"), original);
  await writeFile(join(right, "revised.txt"), revised);
  for (const [side, path] of [["left", left], ["right", right]]) {
    const address = await editPaneAddress(page, side);
    await address.fill(path);
    await address.press("Enter");
  }
  const row = (side, name) => page.locator(`#${side}-files`).locator(`[role="option"][data-tooltip=${JSON.stringify(name)}]`);
  await row("left", "original.txt").click();
  await row("right", "revised.txt").click();

  async function checkAction(trigger) {
    const comparison = await openToolWindow(page, trigger, "Compare files");
    const differences = comparison.getByLabel("File differences", { exact: true });
    await differences.getByText("switch = 100;", { exact: true }).waitFor();
    await differences.getByText("switch = 999;", { exact: true }).waitFor();
    await closeToolWindow(comparison);
  }
  const actions = page.getByRole("navigation", { name: "File actions", exact: true });
  await checkAction(() => actions.getByRole("button", { name: "Compare", exact: true }).click());
  for (const [openMenu, label] of [
    [() => openMainMenu(page, "Files"), "Compare"],
    [() => openCommandTools(page), "Compare files"],
  ]) {
    const menu = await openMenu();
    const entry = menu.getByRole("menuitem", { name: label, exact: true });
    assert.match(await entry.getAttribute("data-tooltip"), /Shift\+F11/);
    await checkAction(() => entry.click());
  }
  await row("right", "revised.txt").focus();
  const compare = () => openToolWindow(page, () => page.keyboard.press("Shift+F11"), "Compare files");
  let window = await compare();
  await window.waitForFunction(() => document.activeElement?.classList.contains("comparison"));
  await checkComparisonOptionsIcon(window, "keyboard");
  await checkComparisonOptionToggles(window);
  const currentDialog = () => window.getByRole("dialog", { name: "Compare files", exact: true });
  let dialog = currentDialog();
  const layout = () => currentDialog().getByLabel("Layout", { exact: true });
  const whitespace = dialog.getByLabel("Show whitespace changes", { exact: true });
  const connectors = dialog.getByLabel("Show change connectors", { exact: true });
  const differences = () => currentDialog().getByLabel("File differences", { exact: true });
  let list = differences();
  const active = list.locator(".diff-block.current");
  const comparisonPaths = async () => (await list.locator(".comparison-path-label").allTextContents()).map((path) => path.replaceAll("\\", "/"));
  const originalPath = join(left, "original.txt").replaceAll("\\", "/");
  const revisedPath = join(right, "revised.txt").replaceAll("\\", "/");

  await list.waitFor();
  const comparisonOptions = await showComparisonOptions(dialog);
  await layout().press("F1");
  const help = window.getByRole("dialog", { name: "Help", exact: true });
  await help.locator('.help-contents [aria-current="location"][href="#help-compare"]').waitFor();
  await window.keyboard.press("Escape");
  await help.waitFor({ state: "hidden" });
  await window.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Layout");
  await layout().press("Escape");
  assert.ok(await comparisonOptions.evaluate((element) => element === document.activeElement));
  const options = await openOptionsWindow(page);
  const settings = options.getByRole("dialog", { name: "Options", exact: true });
  await settings.getByRole("button", { name: "Pick an element", exact: true }).click();
  await window.locator(".appearance-picker").waitFor();
  await list.getByText("switch = 100;", { exact: true }).click();
  await settings.getByRole("heading", { name: "Compare files", exact: true }).waitFor();
  await settings.getByLabel("Compare files text hex", { exact: true }).waitFor();
  await closeToolWindow(options);
  await showComparisonOptions(dialog);
  await layout().selectOption("side-by-side");
  await connectors.check();
  await whitespace.check();
  await hideComparisonOptions(dialog);
  await list.locator('[data-change="3"]').waitFor();
  assert.equal(await list.locator(".diff-connector path").count(), 3);
  assert.equal(await list.locator(".diff-connector path.added").getAttribute("data-ends"), "0,100");
  assert.equal(await list.locator(".diff-connector path.removed").getAttribute("data-ends"), "100,0");
  await checkChangeOutlines(list.locator('[data-change="1"]'), ["left", "right"]);
  await checkChangeOutlines(list.locator('[data-change="2"]'), ["left"]);
  await checkChangeOutlines(list.locator('[data-change="3"]'), ["right"]);
  assert.equal(await list.locator(".diff-block:not([data-change]) .diff-change-outline").count(), 0);
  assert.deepEqual(await list.locator('[data-change="1"] mark').allTextContents(), ["100", "999"]);
  await list.press("F8");
  assert.equal(await active.getAttribute("data-change"), "1");

  async function assertAlignment() {
    const block = list.locator('[data-change="1"]');
    await checkChangeOutlines(block, ["left", "right"]);
    await block.evaluate((node) => {
      const first = node.querySelector(".diff-row");
      const left = first.querySelector('[data-diff-side="left"]').getBoundingClientRect();
      const right = first.querySelector('[data-diff-side="right"]').getBoundingClientRect();
      const region = node.getBoundingClientRect();
      const path = node.querySelector("svg path");
      const ribbon = path.ownerSVGElement.getBoundingClientRect();
      const ends = path.dataset.ends.split(",").map(Number);
      const close = (first, second) => Math.abs(first - second) < 1;
      if (!close(left.top, right.top) || !close(left.bottom, right.bottom) || !close(left.right, ribbon.left) ||
          !close(right.left, ribbon.right) || !close(ribbon.height, region.height) ||
          !close(ribbon.top + ribbon.height * ends[1] / 100, right.bottom) || ends[0] !== 100) {
        throw new Error(`The change ribbon is misaligned: ${JSON.stringify({ left, right, ribbon, region, ends })}`);
      }
    });
  }
  await assertAlignment();
  const divider = dialog.getByRole("separator", { name: "Comparison divider", exact: true });
  const before = await divider.boundingBox();
  await window.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await window.mouse.down();
  await window.mouse.move(before.x - 65, before.y + before.height / 2, { steps: 6 });
  await window.mouse.up();
  assert.ok(Number(await divider.getAttribute("aria-valuenow")) < 50);
  await assertAlignment();
  for (const width of ["620px", "1000px"]) {
    await dialog.evaluate((node, width) => {
      node.style.width = width;
      node.style.setProperty("--mono-size", width === "620px" ? "24px" : "16px");
    }, width);
    await list.evaluate((node) => new Promise((resolve) => {
      node.scrollTop = 35;
      requestAnimationFrame(() => requestAnimationFrame(resolve));
    }));
    await assertAlignment();
  }
  await showComparisonOptions(dialog);
  await connectors.uncheck();
  assert.equal(await list.locator(".diff-connector").count(), 0);
  assert.equal(await list.locator(".diff-change-outline, .diff-change-leader").count(), 0);
  await connectors.check();

  await layout().selectOption("unified");
  assert.equal(await list.locator(".diff-change-outline, .diff-change-leader").count(), 0);
  assert.equal(await active.getAttribute("data-change"), "1");
  assert.equal(await whitespace.isChecked(), true);
  const first = list.locator(".diff-unified.same").filter({ hasText: "First" });
  assert.equal(await first.count(), 1);
  assert.deepEqual(await first.locator(".diff-number").allTextContents(), ["1", "1"]);
  assert.deepEqual(await active.locator(".diff-text").allTextContents(), ["switch = 100;", longLine, "switch = 999;"]);
  await hideComparisonOptions(dialog);
  await list.press("Control+u");
  assert.deepEqual(await comparisonPaths(), [originalPath, revisedPath]);
  await list.press("F8");
  assert.equal(await active.getAttribute("data-change"), "2");
  await list.press("F7");
  assert.equal(await active.getAttribute("data-change"), "1");
  const collapse = dialog.getByRole("checkbox", { name: "Collapse unchanged sections" });
  await showComparisonOptions(dialog);
  await collapse.check();
  const folded = dialog.getByRole("button", { name: /^Show \d+ unchanged lines/ });
  await folded.first().click();
  await showComparisonOptions(dialog);
  await collapse.uncheck();
  await layout().selectOption("side-by-side");
  assert.equal(await active.getAttribute("data-change"), "1");
  if (process.env.DIRLUME_COMPARE_SCREENSHOT) await dialog.screenshot({ path: process.env.DIRLUME_COMPARE_SCREENSHOT });
  await layout().selectOption("unified");
  await hideComparisonOptions(dialog);
  await closeToolWindow(window);

  await row("left", "original.txt").click();
  await row("left", "original.txt").click({ modifiers: ["Control"] });
  await row("left", "identical.txt").click({ modifiers: ["Control"] });
  window = await compare();
  dialog = currentDialog();
  list = differences();
  await list.waitFor();
  await showComparisonOptions(dialog);
  assert.equal(await layout().inputValue(), "unified");
  assert.equal(await list.locator("[data-change]").count(), 0);
  assert.equal(await dialog.getByRole("button", { name: "Next", exact: true }).isEnabled(), false);
  await hideComparisonOptions(dialog);
  await closeToolWindow(window);
  console.log("Verified both comparison layouts, original line numbers, intraline marks, ribbons, resizing, scrolling, and navigation.");

  await row("left", "original.txt").click();
  await row("right", "revised.txt").click();
  window = await compare();
  dialog = currentDialog();
  list = differences();
  await showComparisonOptions(dialog);
  await layout().selectOption("side-by-side");
  await list.press("Control+u");
  assert.deepEqual(await comparisonPaths(), [revisedPath, originalPath]);
  assert.deepEqual(await list.locator('[data-change="1"] mark').allTextContents(), ["999", "100"]);
  await dialog.evaluate((node) => { node.style.width = "620px"; });
  const applyLeft = dialog.getByRole("button", { name: "Apply to left", exact: true });
  const applyRight = dialog.getByRole("button", { name: "Apply to right", exact: true });
  await applyLeft.waitFor();
  await applyRight.waitFor();
  assert.equal(await applyLeft.textContent(), "");
  assert.equal(await applyRight.textContent(), "");
  assert.notEqual(await applyLeft.locator("svg").innerHTML(), await applyRight.locator("svg").innerHTML());
  await applyLeft.press("Enter");
  await showComparisonOptions(dialog);
  await dialog.getByRole("checkbox", { name: "Edit files", exact: true }).check();
  for (const [side, text] of [["Left", "right edit"], ["Right", "left edit"]]) {
    await dialog.getByRole("region", { name: `${side} file` }).locator(".cm-content").press("Control+End");
    await window.keyboard.insertText("\n" + text);
  }
  await window.keyboard.press("Control+u");
  const leftEditor = dialog.getByRole("region", { name: "Left file" });
  const rightEditor = dialog.getByRole("region", { name: "Right file" });
  await leftEditor.getByText("original.txt *", { exact: true }).waitFor();
  await leftEditor.getByText("left edit", { exact: true }).waitFor();
  await rightEditor.getByText("revised.txt *", { exact: true }).waitFor();
  await rightEditor.getByText("right edit", { exact: true }).waitFor();
  await window.waitForFunction(() => document.activeElement?.closest(".comparison-editor")?.getAttribute("aria-label") === "Left file");
  await window.keyboard.press("Escape");
  const save = window.getByRole("dialog", { name: "Unsaved changes", exact: true });
  const rightSave = save.getByRole("group", { name: /^Right file/ });
  await rightSave.getByRole("combobox", { name: "Save changes" }).selectOption("copy");
  const copy = join(root, "comparison-copy.txt");
  await rightSave.getByRole("combobox", { name: "Save as" }).fill(copy);
  await closeToolWindow(window, () => save.getByRole("button", { name: "Save and close" }).click());
  assert.equal(await readFile(join(left, "original.txt"), "utf8"), original + "\nleft edit");
  assert.equal(await readFile(join(right, "revised.txt"), "utf8"), revised);
  assert.equal(await readFile(copy, "utf8"), revised.replace("switch = 999;", "switch = 100;\n" + longLine) + "\nright edit");
  console.log("Verified comparison pane swaps, merge direction, unsaved edit and focus preservation, and correct save targets.");
}
