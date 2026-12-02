import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { openMainMenu } from "./menu-header-smoke.mjs";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 735 }, locale: "en-US" });
  page.setDefaultTimeout(8000);
  await page.route("http://dirlume.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
  });
  await page.addInitScript(() => {
    const windows = /Windows/i.test(navigator.userAgent);
    const separator = windows ? "\\" : "/";
    const home = windows ? "C:\\fixture" : "/fixture";
    const local = (title, folder) => ({ title, path: home + separator + folder });
    const host = { title: "Remote", path: "/shared/build", remote: { kind: "ssh", id: "fixture-host", name: "Build Host" } };
    window.folderSearchPaths = { single: local("", "solo").path, logs: local("", "audit-logs").path };
    const groups = [[], [local("Solo 7", "solo")], [local("Documents", "documents"), local("Export", "purchases")],
      [local("Alpha Main", "source"), host, local("Alpha Logs", "audit-logs"), local("Beta", "beta")]];
    localStorage.setItem("dirlume.folder-shortcuts.v1", JSON.stringify(groups));
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      transformCallback: () => 1,
      invoke: async (command, args) => {
        if (command === "clipboard_text") return window.folderSearchClipboard ?? "";
        if (command === "locations") return [{ label: "Home", path: home }];
        if (command === "list_directory") return { path: args.path, parent: null, entries: [], omitted: 0 };
        if (command === "file_icons") return args.items.map(() => null);
        return null;
      },
    };
  });
  await page.goto("http://dirlume.test/");
  const left = page.locator("#left-files");
  await left.waitFor();
  const dialog = page.getByRole("dialog", { name: "Folder shortcuts", exact: true });
  const search = dialog.getByRole("searchbox", { name: "Search shortcuts", exact: true });
  const rows = (list) => list.getByRole("option");
  const titles = (list) => rows(list).locator("span").allTextContents();
  const saved = (group) => page.evaluate((digit) => JSON.parse(localStorage.getItem("dirlume.folder-shortcuts.v1"))[digit], group);
  const focused = (target) => target.evaluate((node) => document.activeElement === node);

  async function openGroup(group, side = "left") {
    await page.locator(`#${side}-files`).focus();
    const menu = await openMainMenu(page, "Commands");
    await menu.getByRole("menuitem", { name: "Folder shortcuts", exact: true }).click();
    await dialog.getByRole("button", { name: new RegExp(`^Group ${group}\\b`) }).click();
    const list = dialog.getByRole("listbox", { name: `Folder shortcuts in group ${group}`, exact: true });
    await list.waitFor();
    assert.equal(await search.count(), 0);
    assert.equal(await focused(list), true);
    return list;
  }
  async function begin(list, key) {
    const bounds = await list.boundingBox();
    await list.press(key);
    await search.waitFor();
    assert.equal(await search.inputValue(), key);
    assert.equal(await focused(search), true);
    assert.deepEqual(await list.boundingBox(), bounds);
  }

  const single = await openGroup(1);
  const untouchedSingle = await saved(1);
  await begin(single, "7");
  assert.deepEqual(await titles(single), ["Solo 7"]);
  await search.press("Backspace");
  assert.equal(await search.count(), 0);
  assert.equal(await focused(single), true);
  await single.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(await saved(1), untouchedSingle);
  await left.focus();
  await page.keyboard.down("ControlRight");
  await page.keyboard.press("Digit1");
  await page.keyboard.up("ControlRight");
  await page.waitForFunction(() => document.querySelector("#left-path")?.dataset.path === window.folderSearchPaths.single);
  assert.equal(await dialog.count(), 0);

  const pair = await openGroup(2);
  await begin(pair, "u");
  await search.fill("CHAS");
  assert.deepEqual(await titles(pair), ["Export"]);
  await search.press("Escape");
  assert.equal(await focused(pair), true);
  assert.deepEqual(await titles(pair), ["Documents", "Export"]);
  await pair.press("Escape");
  await dialog.waitFor({ state: "hidden" });

  const list = await openGroup(3, "right");
  const untouchedGroup = await saved(3);
  const pasteKey = process.platform === "darwin" ? "Meta+V" : "Control+V";
  await list.press(pasteKey);
  assert.equal(await search.count(), 0);
  assert.equal(await focused(list), true);
  const copiedPath = await page.evaluate(() => {
    window.folderSearchClipboard = window.folderSearchPaths.logs;
    return window.folderSearchClipboard;
  });
  await list.press(pasteKey);
  await search.waitFor();
  assert.equal(await search.inputValue(), copiedPath);
  assert.equal(await focused(search), true);
  assert.deepEqual(await titles(list), ["Alpha Logs"]);
  await search.press("Escape");
  assert.equal(await focused(list), true);
  await begin(list, "b");
  await search.fill("uILD HoS");
  assert.deepEqual(await titles(list), ["Remote"]);
  await search.fill("no-match");
  await list.getByRole("status").getByText("No matching shortcuts.", { exact: true }).waitFor();
  await search.press("Enter");
  assert.equal(await search.isVisible(), true);
  await search.press("Escape");
  assert.equal(await focused(list), true);
  assert.deepEqual(await titles(list), ["Alpha Main", "Remote", "Alpha Logs", "Beta"]);
  assert.deepEqual(await saved(3), untouchedGroup);

  await begin(list, "a");
  await search.fill("ALPHA");
  await search.press("ArrowDown");
  await list.getByRole("option", { name: /^Alpha Logs/, selected: true }).waitFor();
  await search.press("ArrowUp");
  await list.getByRole("option", { name: /^Alpha Main/, selected: true }).waitFor();
  await search.press("ArrowDown");
  await search.press("Enter");
  await dialog.waitFor({ state: "hidden" });
  await page.waitForFunction(() => document.querySelector("#right-path")?.dataset.path === window.folderSearchPaths.logs);
  assert.deepEqual(await saved(3), untouchedGroup);

  await openGroup(3, "right");
  await begin(list, "a");
  await search.fill("alpha");
  await list.getByRole("option", { name: /^Alpha Main/ }).click();
  await list.press("Control+ArrowDown");
  assert.deepEqual(await titles(list), ["Alpha Logs", "Alpha Main"]);
  assert.deepEqual((await saved(3)).map(({ title }) => title), ["Alpha Logs", "Remote", "Alpha Main", "Beta"]);
  await list.press("F4");
  const name = dialog.getByRole("textbox", { name: "Title (optional)", exact: true });
  assert.equal(await name.inputValue(), "Alpha Main");
  await name.fill("Alpha Edited");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await list.getByRole("option", { name: /^Alpha Edited/, selected: true }).waitFor();
  await begin(list, "e");
  await search.fill("edited");
  await list.getByRole("option", { name: /^Alpha Edited/, selected: true }).click();
  await list.press("Delete");
  await list.getByText("No matching shortcuts.", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  assert.deepEqual(await titles(list), ["Alpha Logs", "Remote", "Beta"]);
  assert.deepEqual((await saved(3)).map(({ title }) => title), ["Alpha Logs", "Remote", "Beta"]);
  await list.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  console.log("Verified Folder shortcuts search by title, path and host, clipboard paste, focus and no-match handling, and filtered actions.");
} finally {
  await browser.close();
}
