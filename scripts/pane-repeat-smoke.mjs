import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const mode of ["full", "brief", "tree"]) {
    const page = await browser.newPage({ viewport: { width: 1120, height: 720 }, locale: "en-US",
      userAgent: process.env.DIRLUME_TEST_PLATFORM });
    page.setDefaultTimeout(10000);
    await page.route("http://dirlume.test/**", route => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
    });
    await page.addInitScript((mode) => {
      localStorage.setItem("dirlume.preferences.v1", JSON.stringify({
        hidden: mode === "brief", paneViews: { left: mode === "tree" ? "tree" : "list" },
        selectedPanelModes: { left: mode === "brief" ? "brief" : "full" },
        bindingDefaults: 14, activeShortcutScheme: "custom", shortcutSchemes: [
          { id: "custom", name: "Custom", bindings: { downRow: ["ArrowDown", "Alt+J"], upRow: sessionStorage.disableUp ? [] : ["ArrowUp"], mark: ["Insert"] } },
        ],
      }));
      const home = /Windows/.test(navigator.userAgent) ? "C:\\fixture" : "/fixture";
      const entries = Array.from({ length: 10000 }, (_, index) => ({
        name: String(10000 - index).padStart(5, "0") + ".txt", directory: false,
        hidden: index === 9999, link: false, modified: 1700000000 + index,
        // This row is well outside the scrolling test. Sizing the entire list would touch it.
        get size() { if (index === 5000) window.stats.offscreenReads++; return index; },
      }));
      window.stats = { sorts: 0, writes: 0, offscreenReads: 0 };
      const sort = Array.prototype.sort;
      Array.prototype.sort = function (...args) {
        if (this.length >= 9000) window.stats.sorts++;
        return sort.apply(this, args);
      };
      const save = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === "dirlume.workspace.v1") window.stats.writes++;
        return save.call(this, key, value);
      };
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 1,
        invoke: async (command, args) => {
          if (command === "read_text") return { text: args.name, encoding: "utf8" };
          if (command === "locations") return [{ label: "Home", path: home }];
          if (command === "list_directory") return { path: args.path, parent: null, entries, omitted: 0 };
          if (command === "file_icons" || command === "installed_fonts") return [];
          if (command === "open_terminal") return false;
          return null;
        },
      };
    }, mode);
    await page.goto("http://dirlume.test/");
    const list = page.locator("#left-files");
    const current = list.locator(".file-row[data-current=true]");
    await list.locator(".file-row").first().click();
    await page.waitForTimeout(400);
    const first = mode === "brief" ? 1 : 2;
    const check = async n => {
      assert.equal(await current.getAttribute("data-tooltip"), String(n).padStart(5, "0") + ".txt");
      assert.ok(await current.evaluate(row => {
        const box = row.getBoundingClientRect();
        const pane = document.querySelector("#left-files").getBoundingClientRect();
        return box.top >= pane.top - 1 && box.bottom <= pane.bottom + 1;
      }));
    };
    await check(first);
    assert.equal(await list.getAttribute("role"), mode === "tree" ? "tree" : "listbox");
    await page.evaluate(() => { window.stats = { sorts: 0, writes: 0, offscreenReads: 0 }; });
    const times = [];
    for (const key of ["ArrowDown", "ArrowUp"]) {
      for (let i = 0; i < 40; i++) {
        const start = performance.now();
        await page.keyboard.down(key);
        times.push(performance.now() - start);
      }
      await page.keyboard.up(key);
      await check(first + (key === "ArrowDown" ? 40 : 0));
    }
    times.sort((a, b) => a - b);
    const stats = await page.evaluate(() => window.stats);
    console.log(mode, stats, { medianMs: times[40], p95Ms: times[75] });
    assert.equal(stats.sorts, 0);
    assert.equal(stats.offscreenReads, 0);
    assert.ok(stats.writes < 10);
    await page.keyboard.press("Alt+j");
    await check(first + 1);
    if (mode === "full") {
      await page.reload();
      await current.waitFor();
      await check(first + 1);
      await list.focus();
      await page.keyboard.press("Control+q");
      await page.locator(".quick-view-right").waitFor();
      await page.keyboard.press("ArrowDown");
      await check(first + 2);
      await page.keyboard.press("Control+q");
      await page.evaluate(() => { sessionStorage.disableUp = "1"; });
      await page.reload();
      await current.waitFor();
      await list.focus();
      await page.keyboard.press("ArrowUp");
      await check(first + 2);
      await page.keyboard.press("Shift+F12");
      await page.keyboard.press("Insert");
      assert.equal(await list.locator(".file-row").first().getAttribute("data-tooltip"), "00004.txt");
    }
    await page.close();
  }
} finally {
  await browser.close();
}
