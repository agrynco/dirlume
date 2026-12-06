import assert from "node:assert/strict";
import { mkdir, rename, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function checkResizeMarker(marker) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await marker.waitFor();
    const aligned = await marker.evaluate((element) => {
      if (!element.parentElement) return null;
      const corner = element.getBoundingClientRect();
      const surface = element.parentElement.getBoundingClientRect();
      return element.tabIndex < 0 && element.getAttribute("aria-hidden") === "true" &&
        Math.abs(surface.right - corner.right) <= 2 && Math.abs(surface.bottom - corner.bottom) <= 2;
    });
    if (aligned === null) continue;
    assert.equal(aligned, true, "The decorative resize marker must be flush with its surface and outside the tab sequence.");
    return;
  }
  assert.fail("The resize marker detached before its geometry could be verified.");
}

export async function checkToolTitlebar(tool, title) {
  const frame = tool.locator(".dialog-window-titlebar");
  await frame.waitFor();
  assert.equal(await frame.count(), 1);
  assert.equal(await frame.locator(".window-title-text").textContent(), title);
  assert.equal(await tool.evaluate(() => window.__TAURI_INTERNALS__.invoke("plugin:window|is_decorated")), false);
  const buttons = frame.locator(".window-controls button");
  await buttons.nth(2).waitFor();
  assert.equal(await buttons.count(), 3);
  assert.ok(await buttons.evaluateAll((items) => items.every((item) => item.getAttribute("aria-label")?.trim())));
  return frame;
}

export async function openToolWindow(main, trigger, title) {
  const [tool] = await Promise.all([main.context().waitForEvent("page", { timeout: 20000 }), trigger()]);
  tool.setDefaultTimeout(8000);
  await tool.getByRole("dialog", { name: title, exact: true }).waitFor();
  const label = await tool.evaluate(() => window.__TAURI_INTERNALS__.metadata.currentWindow.label);
  await main.waitForFunction((label) => window.__TAURI_INTERNALS__.invoke("plugin:window|is_visible", { label }), label);
  if (!await tool.evaluate(() => window.__TAURI_INTERNALS__.invoke("plugin:window|is_maximized"))) {
    await checkResizeMarker(tool.locator(".dialog-window > .window-resize-marker"));
  }
  await checkToolTitlebar(tool, title);
  return tool;
}

export function openOptionsWindow(main, trigger = () => main.getByRole("button", { name: "Options", exact: true }).click(), title = "Options") {
  return openToolWindow(main, trigger, title);
}

export async function settingsArchiveAction(options, name) {
  const trigger = options.getByRole("button", { name: "Settings archive", exact: true });
  await trigger.press("ArrowDown");
  await options.getByRole("menu", { name: "Settings archive", exact: true }).getByRole("menuitem", { name, exact: true }).click();
}

export async function showComparisonOptions(dialog) {
  const trigger = dialog.getByRole("button", { name: "Options", exact: true });
  if (await trigger.getAttribute("aria-expanded") === "false") await trigger.click();
  return trigger;
}

export async function hideComparisonOptions(dialog) {
  const trigger = dialog.getByRole("button", { name: "Options", exact: true });
  if (await trigger.getAttribute("aria-expanded") === "true") await trigger.press("Escape");
}

export async function checkComparisonOptionsIcon(tool, activation) {
  const dialog = tool.getByRole("dialog", { name: "Compare files", exact: true });
  const trigger = dialog.getByRole("button", { name: "Options", exact: true });
  assert.equal(await trigger.textContent(), "");
  assert.equal(await trigger.locator("svg").count(), 1);
  const hint = tool.getByRole("tooltip", { name: "Options", exact: true });
  await trigger.hover();
  await hint.waitFor();
  await tool.mouse.move(0, 0);
  await trigger.focus();
  await hint.waitFor();
  if (activation === "keyboard") await trigger.press("Enter");
  else await trigger.click();
  await dialog.getByLabel("Layout", { exact: true }).waitFor();
  assert.equal(await trigger.getAttribute("aria-expanded"), "true");
  await tool.keyboard.press("Escape");
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  assert.ok(await trigger.evaluate((element) => document.activeElement === element));
}

export async function checkComparisonOptionToggles(tool) {
  const dialog = tool.getByRole("dialog", { name: "Compare files", exact: true });
  const trigger = await showComparisonOptions(dialog);
  const options = dialog.getByRole("group", { name: "Options", exact: true });
  const layout = options.getByLabel("Layout", { exact: true });
  const previousLayout = await layout.inputValue();
  await layout.selectOption("side-by-side");
  for (const name of ["Edit files", "Show change connectors", "Show whitespace changes", "Wrap long lines", "Collapse unchanged sections"]) {
    const checkbox = options.getByRole("checkbox", { name, exact: true });
    await checkbox.evaluate((input) => {
      input.dataset.testChanges = "0";
      input.addEventListener("change", () => { input.dataset.testChanges = String(Number(input.dataset.testChanges) + 1); });
    });
    const previous = await checkbox.isChecked();
    let changes = 0;
    for (const target of [options.getByText(name, { exact: true }), checkbox]) {
      for (const expected of [!previous, previous]) {
        await target.click();
        assert.equal(await trigger.getAttribute("aria-expanded"), "true", `${name} keeps Options open.`);
        assert.equal(await checkbox.isChecked(), expected, `${name} toggles from both starting states.`);
        assert.equal(await checkbox.getAttribute("data-test-changes"), String(++changes));
      }
    }
  }
  const edit = options.getByRole("checkbox", { name: "Edit files", exact: true });
  await edit.press("Space");
  assert.ok(await edit.isChecked());
  assert.ok(await edit.evaluate((element) => document.activeElement === element));
  await edit.press("Space");
  assert.equal(await edit.isChecked(), false);
  await edit.press("Tab");
  const connectors = options.getByRole("checkbox", { name: "Show change connectors", exact: true });
  assert.ok(await connectors.evaluate((element) => document.activeElement === element));
  const connectionsShown = await connectors.isChecked();
  await connectors.press("Space");
  assert.equal(await connectors.isChecked(), !connectionsShown);
  await connectors.press("Space");
  assert.equal(await connectors.isChecked(), connectionsShown);
  await layout.selectOption(previousLayout);
  await edit.press("Escape");
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
  assert.ok(await trigger.evaluate((element) => document.activeElement === element));
  await trigger.click();
  await dialog.locator(".comparison-toolbar > .dialog-action-group > span").click();
  assert.equal(await trigger.getAttribute("aria-expanded"), "false");
}

export async function closeToolWindow(tool, trigger = () => tool.keyboard.press("Escape")) {
  const closed = tool.waitForEvent("close", { timeout: 8000 });
  await Promise.all([closed, trigger().catch(async (error) => {
    if (!String(error).includes("Target page, context or browser has been closed")) throw error;
    // Escape can destroy the Options WebView before Playwright sends its key-up.
    await closed;
    if (!tool.context().pages().some((page) => !page.isClosed())) throw error;
  })]);
}

export async function keepSuggestedColorSchemeName(page) {
  const naming = page.getByRole("dialog", { name: "Name color scheme", exact: true });
  const visible = await naming.isVisible().catch((error) => {
    if (page.isClosed()) return false;
    throw error;
  });
  if (visible) await naming.getByRole("button", { name: "Save scheme", exact: true }).click();
}

export async function testOptionsTitlebar(page) {
  const tool = await openOptionsWindow(page);
  const options = tool.getByRole("dialog", { name: "Options", exact: true });
  const titlebar = options.locator(".dialog-window-titlebar");
  const controls = titlebar.getByRole("group", { name: "Window controls", exact: true });
  const button = (scope, name) => scope.getByRole("button", { name, exact: true });
  const search = options.getByRole("searchbox", { name: "Search settings" });
  const maximize = button(controls, "Maximize window");
  const restore = button(controls, "Restore window");
  const close = button(controls, "Close window");
  const heading = titlebar.getByRole("heading", { name: "Options", exact: true });
  await heading.waitFor();
  assert.equal(await tool.evaluate(() => window.__TAURI_INTERNALS__.invoke("plugin:window|is_decorated")), false);
  assert.ok(await titlebar.locator("img").evaluate((image) => image.complete && image.naturalWidth > 0));
  assert.equal(await titlebar.getAttribute("data-tauri-drag-region"), "deep");
  await close.press("Shift+Tab");
  assert.ok(await maximize.evaluate((element) => element.matches(":focus-visible") && getComputedStyle(element).outlineStyle !== "none"));
  await maximize.press("Enter");
  await restore.waitFor();
  await restore.click();
  await maximize.waitFor();
  await heading.dispatchEvent("mousedown", { button: 0, detail: 2, bubbles: true, composed: true });
  await restore.waitFor();
  await restore.click();
  await maximize.waitFor();
  await button(controls, "Minimize window").click();
  await tool.waitForFunction(() => window.__TAURI_INTERNALS__.invoke("plugin:window|is_minimized"), null, { polling: 100 });
  await button(page, "Options").click();
  await tool.waitForFunction(async () => !await window.__TAURI_INTERNALS__.invoke("plugin:window|is_minimized"), null, { polling: 100 });

  await search.fill("Color scheme");
  await search.press("Enter");
  const scheme = options.getByRole("combobox", { name: "Color scheme", exact: true });
  const apply = button(options, "Apply");
  const background = () => titlebar.evaluate((element) => getComputedStyle(element).backgroundColor);
  await scheme.selectOption("light");
  if (await apply.isEnabled()) await apply.click();
  await tool.locator('html[data-theme="light"]').waitFor();
  const light = await background();
  await scheme.selectOption("dark");
  assert.equal(await background(), light);
  await apply.click();
  await tool.locator('html[data-theme="dark"]').waitFor();
  assert.notEqual(await background(), light);

  await search.fill("");
  await button(options, "New scheme").click();
  await options.getByLabel("Scheme name", { exact: true }).fill("Options title bar fixture");
  await options.getByLabel("Main title bar background hex", { exact: true }).fill("#263d4a");
  await apply.click();
  await tool.waitForFunction(() => getComputedStyle(document.querySelector(".dialog-window-titlebar")).backgroundColor === "rgb(38, 61, 74)");
  assert.equal(await titlebar.evaluate((element) => getComputedStyle(element).color),
    await maximize.evaluate((element) => getComputedStyle(element).color));
  const applied = await scheme.inputValue();
  await scheme.selectOption("light");
  await closeToolWindow(tool, () => close.click());

  const reopened = await openOptionsWindow(page);
  assert.equal(await reopened.getByRole("combobox", { name: "Color scheme", exact: true }).inputValue(), applied);
  await closeToolWindow(reopened, () => button(reopened, "Close window").click());
  console.log("Verified the Options title bar palette, icon, keyboard focus, window controls, live Apply, and unapplied close.");
}

export async function testMarkdownOptionsDismissal(page, source, settingsDirectory) {
  const name = "options-reader.md";
  await writeFile(join(source, name), "# Options dismissal fixture\n\nOriginal Markdown document.\n");
  await page.locator(`#left-files [role="option"][data-tooltip="${name}"]`).click();
  await page.keyboard.press("F3");
  const viewer = page.getByRole("region", { name, exact: true });
  await viewer.getByRole("heading", { name: "Options dismissal fixture", exact: true }).waitFor();
  const button = (scope, label) => scope.getByRole("button", { name: label, exact: true });
  const width = (tool) => tool.getByRole("spinbutton", { name: "Max width (px)", exact: true });
  const open = () => openOptionsWindow(page, () => button(viewer, "Viewer options").click());
  const nativeClose = async (tool) => {
    await tool.evaluate(() => {
      const tauri = window.__TAURI_INTERNALS__;
      return tauri.invoke("plugin:window|close", { label: tauri.metadata.currentWindow.label });
    }).catch((error) => { if (!tool.isClosed()) throw error; });
  };
  const dismiss = async (tool, action) => {
    await closeToolWindow(tool, () => action === "native" ? nativeClose(tool) : button(tool, action).click());
    await page.waitForFunction(() => document.hasFocus());
    await button(viewer, "Search").click();
    const search = viewer.getByRole("searchbox", { name: "Search rendered Markdown" });
    await search.fill("Original");
    await viewer.getByText("1 of 1", { exact: true }).waitFor();
    await search.press("Escape");
  };
  const savedWidth = () => page.evaluate(() =>
    JSON.parse(localStorage.getItem("dirlume.preferences.v1")).viewerContentWidth);
  const setup = await open();
  await width(setup).fill("1600");
  await dismiss(setup, "Done");

  for (const action of ["Done", "Cancel", "native"]) {
    const clean = await open();
    assert.equal(await width(clean).inputValue(), "1600");
    assert.ok(await button(clean, "Apply").isDisabled());
    await dismiss(clean, action);
  }
  for (const action of ["Cancel", "native", "Done"]) {
    const changed = await open();
    await width(changed).fill("1400");
    await dismiss(changed, action);
    assert.equal(await savedWidth(), action === "Done" ? 1400 : 1600);
  }
  for (const [index, action] of ["Cancel", "native", "Done"].entries()) {
    const applied = await open();
    await width(applied).fill(String(1500 + index));
    await button(applied, "Apply").click();
    await width(applied).fill("1650");
    await dismiss(applied, action);
    assert.equal(await savedWidth(), action === "Done" ? 1650 : 1500 + index);
  }
  for (const action of ["Cancel", "native"]) {
    const invalid = await open();
    const search = invalid.getByRole("searchbox", { name: "Search settings" });
    await search.fill("Sort groups");
    await search.press("Enter");
    await button(invalid, "Add sort group").click();
    await invalid.getByText("Enter a filename mask.", { exact: true }).waitFor();
    assert.ok(await button(invalid, "Done").isDisabled());
    await dismiss(invalid, action);
  }

  const settingsPath = join(settingsDirectory, "dirlume-settings.json");
  const backupPath = join(settingsDirectory, "dirlume-settings.backup.json");
  for (const [save, action] of [["Done", "Cancel"], ["Apply", "native"], ["Done", "Done"]]) {
    const unavailable = await open();
    assert.equal(await width(unavailable).inputValue(), "1650");
    await width(unavailable).fill("1300");
    // Windows saves beside the executable. Put a directory at the file path to reject the native write.
    await rename(settingsPath, backupPath);
    try {
      await mkdir(settingsPath);
      try {
        await button(unavailable, save).click();
        await unavailable.getByRole("alert").filter({ hasText: "Could not save settings." }).waitFor();
        assert.equal(await width(unavailable).inputValue(), "1300");
        assert.equal(await savedWidth(), 1650);
      } finally {
        await rmdir(settingsPath);
      }
    } finally {
      await rename(backupPath, settingsPath);
    }
    await dismiss(unavailable, action);
    assert.equal(await savedWidth(), action === "Done" ? 1300 : 1650);
  }
  await button(viewer, "Close document").click();
  await viewer.waitFor({ state: "hidden" });
  const files = page.getByRole("listbox", { name: "left files", exact: true });
  if (!await files.isVisible()) {
    const tabs = page.getByRole("navigation", { name: "Open documents", exact: true });
    await button(tabs, "Files").click();
  }
  await files.waitFor();
  console.log("Verified clean, edited, applied, invalid, and failed Options dismissal from rendered Markdown on Windows.");
}
