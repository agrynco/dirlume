import { editPaneAddress } from "./pane-address-smoke.mjs";
import { closeToolWindow, hideComparisonOptions, openToolWindow, showComparisonOptions } from "./tool-window-smoke.mjs";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function testCompareWorker(page, root) {
  const sameLeft = join(root, "compare-worker-original");
  const sameRight = join(root, "compare-worker-revised");
  for (const [directory, prefix] of [[sameLeft, "before"], [sameRight, "after"]]) {
    await mkdir(directory);
    await writeFile(join(directory, "large-diff.txt"),
      Array.from({ length: 5500 }, (_, index) => `${prefix} ${index}\n`).join(""));
    await writeFile(join(directory, "line-limit.txt"), "line\n".repeat(20_001));
    await writeFile(join(directory, "spaces.txt"), prefix === "before" ? " alpha\nbeta\n" : "alpha\nbeta\n");
    await writeFile(join(directory, "syntax.ts"), `const changed = "${prefix}";\nconst unchanged = 23;\n`);
  }

  let window, dialog, busy, whitespace, tooDifferent;
  for (const [side, path] of [["left", sameLeft], ["right", sameRight]]) {
    const address = await editPaneAddress(page, side);
    await address.fill(path);
    await address.press("Enter");
    await page.locator(`#${side}-files`).getByRole("option", { name: /^large-diff.txt/ }).waitFor();
  }

  const compareAction = page.getByRole("navigation", { name: "File actions", exact: true })
    .getByRole("button", { name: "Compare", exact: true });
  async function compare(name) {
    for (const side of ["left", "right"]) {
      const row = page.locator(`#${side}-files`).locator(`[role="option"][data-tooltip=${JSON.stringify(name)}]`);
      await row.click();
      await row.and(page.locator('[data-current="true"]')).waitFor();
    }
    window = await openToolWindow(page, () => compareAction.click(), "Compare files");
    dialog = window.getByRole("dialog", { name: "Compare files", exact: true });
    busy = dialog.getByRole("status").filter({ hasText: "Comparing…" });
    whitespace = dialog.getByRole("checkbox", { name: "Show whitespace changes" });
    tooDifferent = dialog.getByRole("alert").filter({ hasText: "These files contain too many differences to compare." });
  }

  await compare("large-diff.txt");
  await busy.waitFor();
  await showComparisonOptions(dialog);
  await whitespace.check();
  await busy.waitFor();
  assert.equal(await tooDifferent.count(), 0, "Changing settings while the worker is busy must respond immediately.");
  await hideComparisonOptions(dialog);
  await closeToolWindow(window);

  await compare("large-diff.txt");
  await tooDifferent.waitFor();
  await closeToolWindow(window);
  await compare("line-limit.txt");
  await dialog.getByRole("alert").filter({ hasText: "Choose files shorter than 20,000 lines." }).waitFor();
  await closeToolWindow(window);

  await compare("spaces.txt");
  const next = dialog.getByRole("button", { name: "Next", exact: true });
  await dialog.getByLabel("File differences").waitFor();
  // The earlier worker comparison enabled whitespace changes for subsequent windows.
  await showComparisonOptions(dialog);
  assert.equal(await whitespace.isChecked(), true);
  await dialog.getByText("1 change", { exact: true }).waitFor();
  await whitespace.uncheck();
  await dialog.getByText("0 changes", { exact: true }).waitFor();
  assert.equal(await next.isEnabled(), false);
  await whitespace.check();
  await dialog.getByText("1 change", { exact: true }).waitFor();
  assert.equal(await next.isEnabled(), true);
  await hideComparisonOptions(dialog);
  await next.click();
  await dialog.getByText("1 / 1", { exact: true }).waitFor();
  assert.equal(await dialog.locator(".diff-text [class^=syntax-]").count(), 0);
  await closeToolWindow(window);

  await compare("syntax.ts");
  const differences = dialog.getByLabel("File differences", { exact: true });
  const layout = dialog.getByLabel("Layout", { exact: true });
  for (const mode of ["side-by-side", "unified"]) {
    await showComparisonOptions(dialog);
    await layout.selectOption(mode);
    await hideComparisonOptions(dialog);
    await differences.locator(".diff-text .syntax-keyword").first().waitFor();
    await differences.locator(".diff-text .syntax-number").first().waitFor();
    await differences.locator(".diff-text mark .syntax-string").first().waitFor();
  }
  await closeToolWindow(window);
  console.log("Verified comparison responsiveness, limits, whitespace navigation, and syntax in both layouts.");
}
