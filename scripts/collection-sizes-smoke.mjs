import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { openSourcePicker, pickSource } from "./pane-source-smoke-helpers.mjs";

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const platform of ["Windows NT 10.0", "X11; Linux x86_64"]) {
    const page = await browser.newPage({ viewport: { width: 1400, height: 780 }, userAgent: `Mozilla/5.0 (${platform})`, locale: "en-US" });
    page.setDefaultTimeout(8000);
    try {
      await page.route("http://dirlume.test/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
      });
      await page.addInitScript(() => {
        const windows = navigator.userAgent.includes("Windows");
        const home = windows ? "C:\\fixture" : "/fixture";
        const subfolder = home + (windows ? "\\" : "/") + "Original folder";
        const inaccessible = home + (windows ? "\\" : "/") + "Unavailable";
        const reference = (name, id, directory = false, path = home) => ({
          kind: "reference", name, id, directory, origin: { kind: "local", path },
        });
        const folder = (name, id, children) => ({ kind: "folder", name, id, children });
        localStorage.setItem("dirlume.collections.v1", JSON.stringify([folder("Review", "review", [
          reference("z-zero.txt", "zero"), reference("m-small.txt", "small"), reference("a-large.txt", "large"),
          reference("missing.txt", "missing"), reference("denied.txt", "denied", false, inaccessible),
          reference("Original folder", "original", true),
          folder("Virtual folder", "virtual", [reference("m-small.txt", "inside-small"),
            reference("Original folder", "inside-original", true), reference("missing.txt", "inside-missing")]),
          folder("Empty folder", "empty", []),
        ])]));
        const entry = (name, size, directory = false) => ({ name, size, directory, modified: null, hidden: false, link: false });
        window.collectionSizesFixture = { large: 4096, removeSmall: false, releaseScan: null, delayScan: false };
        const fixture = window.collectionSizesFixture;
        window.__TAURI_INTERNALS__ = {
          metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
          transformCallback: () => 1,
          invoke: async (command, args = {}) => {
            switch (command) {
              case "locations": return [{ label: "Home", path: home }];
              case "list_directory": {
                if (args.path === inaccessible) throw "Permission denied.";
                const entries = args.path === subfolder ? [entry("contents.txt", 2048)] : [
                  entry("z-zero.txt", 0), ...(!fixture.removeSmall ? [entry("m-small.txt", 512)] : []),
                  entry("a-large.txt", fixture.large), entry("Original folder", null, true),
                ];
                return { path: args.path, parent: null, entries, omitted: 0 };
              }
              case "scan_local_space":
                assertPath(args.root, subfolder);
                args.output.onmessage({ kind: "start", strategy: "walk" });
                if (fixture.delayScan) await new Promise((done) => { fixture.releaseScan = done; });
                args.output.onmessage({ kind: "batch", changes: [
                  { parent: 0, name: "contents.txt", directory: false, size: 2048, allocated: 4096, shared: false },
                  { closed: 0, partial: false, error: null },
                ] });
                args.output.onmessage({ kind: "finished" });
                return;
              case "file_icons": return args.items.map(() => null);
              default: return null;
            }
          },
        };
        function assertPath(actual, expected) {
          if (actual !== expected) throw new Error(`Expected a scan of ${expected}, received ${actual}`);
        }
      });
      await page.goto("http://dirlume.test/");
      const left = page.locator("#left-files");
      const right = page.locator("#right-files");
      await left.getByRole("option", { name: /^z-zero\.txt/ }).waitFor();
      await pickSource(await openSourcePicker(page, "right"), "Collections");
      await right.getByRole("option", { name: "Review", exact: true }).dblclick();
      const row = (scope, name) => scope.locator(`.file-row:is([data-tooltip="${name}"], [data-tooltip^="${name} · "])`);
      const size = (scope, name, value) => row(scope, name).locator(".file-size")
        .and(page.getByText(value, { exact: true })).waitFor();
      const folders = page.getByRole("region", { name: "right pane", exact: true });
      const toggle = folders.getByRole("button", { name: "Folder sizes", exact: true });
      const refresh = (side) => page.getByRole("region", { name: side + " pane", exact: true })
        .getByRole("button", { name: "Refresh folder", exact: true }).click();
      for (const [name, value] of [["z-zero.txt", "0 B"], ["m-small.txt", "512 B"], ["a-large.txt", "4 KiB"]]) {
        await size(left, name, value);
        await size(right, name, value);
      }
      assert.equal(await toggle.getAttribute("aria-pressed"), "false");
      await size(right, "Original folder", "—");
      await size(right, "missing.txt", "—");
      await size(right, "denied.txt", "—");
      await right.press("Control+F12");
      const sort = page.getByRole("dialog", { name: "Sort by", exact: true });
      const sizeSort = sort.locator('[data-sort-mode="size"]');
      await sizeSort.click();
      await right.press("Control+F12");
      await sizeSort.press("+");
      await page.keyboard.press("Escape");
      const knownFiles = new Set(["z-zero.txt", "m-small.txt", "a-large.txt"]);
      const sorted = (await right.locator(".file-row").evaluateAll((rows) => rows.map((item) => item.dataset.tooltip.split(" · ")[0])))
        .filter((name) => knownFiles.has(name));
      assert.deepEqual(sorted, ["z-zero.txt", "m-small.txt", "a-large.txt"]);

      await page.evaluate(() => { window.collectionSizesFixture.delayScan = true; });
      await toggle.click();
      await size(right, "Original folder", "…");
      await size(right, "Empty folder", "0 B");
      await size(right, "a-large.txt", "4 KiB");
      await page.waitForFunction(() => !!window.collectionSizesFixture.releaseScan);
      await page.evaluate(() => {
        const fixture = window.collectionSizesFixture;
        fixture.delayScan = false;
        fixture.releaseScan();
      });
      await size(right, "Original folder", "2 KiB");
      await size(right, "Virtual folder", "≥ 2.5 KiB");
      await toggle.click();
      await size(right, "Original folder", "—");
      await size(right, "Virtual folder", "—");
      await size(right, "a-large.txt", "4 KiB");
      await page.evaluate(() => {
        window.collectionSizesFixture.large = 8192;
        window.collectionSizesFixture.removeSmall = true;
      });
      await refresh("right");
      await size(right, "a-large.txt", "8 KiB");
      await size(right, "m-small.txt", "—");
      await size(right, "z-zero.txt", "0 B");
      await refresh("left");
      await size(left, "a-large.txt", "8 KiB");
      console.log(`Verified collection file sizes, numeric sorting, refresh, missing sources, and folder totals for ${platform}.`);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
}
