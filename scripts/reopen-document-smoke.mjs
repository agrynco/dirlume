import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const files = { "first.txt": "First saved file", "second.txt": "Second saved file", "third.txt": "Third saved file" };
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(7000);
  await page.context().route("http://dirlume.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
  });
  await page.addInitScript((files) => {
    const path = /Windows/.test(navigator.userAgent) ? "C:\\fixture" : "/fixture";
    const entries = Object.entries(files).map(([name, text]) => ({
      name, size: text.length, directory: false, hidden: false, link: false, modified: null,
    }));
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (command, args) => {
        if (command === "locations") return [{ label: "Home", path }];
        if (command === "list_directory") return { path, parent: null, entries, omitted: 0 };
        if (command === "read_text") return { text: files[args.name], encoding: "utf8" };
        if (command === "file_icons") return [];
        return null;
      },
    };
  }, files);
  await page.goto("http://dirlume.test/");
  const pane = page.getByRole("listbox", { name: "left files", exact: true });
  const surface = page.locator(".text-window:not([hidden])");
  const text = surface.locator(".cm-content");
  const filesTab = page.getByRole("button", { name: "Files", exact: true });
  const tab = (mode, name) => page.getByRole("button", { name: `${mode} ${name}`, exact: true });
  const key = process.platform === "darwin" ? "Meta" : "Control";
  const shortcut = `${key}+Shift+T`;
  const replacement = `${key}+Shift+F9`;
  const open = async (name, mode) => {
    if (await surface.isVisible()) await filesTab.click();
    await pane.locator(`[data-tooltip="${name}"]`).click();
    await pane.press(mode === "Edit" ? "F4" : "F3");
    await tab(mode, name).waitFor();
    await text.waitFor();
  };
  const close = () => surface.getByRole("button", { name: "Close document", exact: true }).click();
  async function assertActive(mode, name) {
    await tab(mode, name).waitFor();
    await text.waitFor();
    assert.equal(await text.textContent(), files[name]);
    assert.equal(await surface.getAttribute("data-editing"), String(mode === "Edit"));
  }

  await pane.waitFor();
  await page.keyboard.press(shortcut);
  assert.equal(await surface.count(), 0);
  await open("first.txt", "View");
  await open("second.txt", "Edit");
  await open("third.txt", "View");
  await tab("Edit", "second.txt").click();
  await close();
  await tab("View", "third.txt").click();
  await close();
  await page.keyboard.press(shortcut);
  await assertActive("View", "third.txt");
  await page.keyboard.press(shortcut);
  await assertActive("Edit", "second.txt");

  await text.press("End");
  await text.press("x");
  await close();
  const unsaved = page.getByRole("dialog", { name: "Unsaved changes", exact: true });
  await unsaved.getByRole("button", { name: "Keep editing", exact: true }).click();
  assert.equal(await text.textContent(), "Second saved filex");
  await tab("View", "first.txt").click();
  await page.keyboard.press(shortcut);
  await assertActive("View", "first.txt");
  assert.equal(await tab("Edit", "second.txt").count(), 1);
  await tab("Edit", "second.txt").click();
  assert.equal(await text.textContent(), "Second saved filex");
  await close();
  await unsaved.getByRole("button", { name: "Discard changes", exact: true }).click();
  await tab("View", "third.txt").click();
  await close();
  await tab("View", "first.txt").click();
  await close();
  await pane.waitFor();
  await pane.press(shortcut);
  await assertActive("View", "first.txt");
  await page.keyboard.press(shortcut);
  await assertActive("View", "third.txt");
  await page.keyboard.press(shortcut);
  await assertActive("Edit", "second.txt");
  await close();
  await tab("View", "third.txt").click();
  await close();
  await tab("View", "first.txt").click();
  await close();
  await pane.waitFor();

  for (const keys of [[replacement.replace("Control", "Ctrl")], []]) {
    await page.evaluate((keys) => {
      const storageKey = "dirlume.preferences.v1";
      const preferences = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
      preferences.profileBindings = null;
      preferences.activeShortcutScheme = "reopen-test";
      preferences.shortcutSchemes = [{ id: "reopen-test", name: "Reopen test", bindings: { reopenClosedDocument: keys } }];
      localStorage.setItem(storageKey, JSON.stringify(preferences));
    }, keys);
    await page.reload();
    await pane.waitFor();
    await open("first.txt", "View");
    await close();
    await pane.waitFor();
    await pane.press(shortcut);
    assert.equal(await tab("View", "first.txt").count(), 0);
    await pane.press(replacement);
    if (keys.length) {
      await assertActive("View", "first.txt");
      await close();
      await pane.waitFor();
    } else assert.equal(await tab("View", "first.txt").count(), 0);
  }
  console.log("Verified reverse close order, Viewer and Editor modes, reopening from Files, draft discard, and shortcut customization.");
} finally {
  await browser.close();
}
