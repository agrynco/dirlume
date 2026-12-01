import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

function luminance(css) {
  const channels = css.match(/[\d.]+/g).slice(0, 3).map((part) => Number(part) / 255);
  return channels.map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    .reduce((value, channel, index) => value + channel * [0.2126, 0.7152, 0.0722][index], 0);
}

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width: 1140, height: 760 }, locale: "en-US" });
    page.setDefaultTimeout(8000);
    await page.route("http://dirlume.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
    });
    await page.addInitScript((theme) => {
      const home = /Windows/i.test(navigator.userAgent) ? "C:\\fixture" : "/fixture";
      const entries = [["Lume Projects", true], ["Straße", true], ["dirlume-settings.json", false], ["archive-lume-lume.txt", false],
        ["notes.txt", false], ["Cafe\u0301.txt", false]].map(([name, directory]) => ({
        name, directory, hidden: false, system: false, link: false, size: directory ? null : 10, modified: null,
      }));
      localStorage.setItem("dirlume.preferences.v1", JSON.stringify({ theme,
        panelModes: { full: { uppercaseFolders: theme === "dark" } },
      }));
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
        transformCallback: () => 1,
        invoke: async (command, args) => {
          if (command === "locations") return [{ label: "Home", path: home }];
          if (command === "list_directory") return { path: args.path, parent: null, entries, omitted: 0 };
          if (command === "file_icons") return args.items.map(() => null);
          return null;
        },
      };
    }, theme);
    await page.goto("http://dirlume.test/");
    await page.locator(`html[data-theme="${theme}"]`).waitFor();
    for (const side of ["left", "right"]) {
      const pane = page.locator(`#${side}-pane`);
      const files = pane.getByRole("listbox", { name: `${side} files`, exact: true });
      const inactive = page.locator(`#${side === "left" ? "right" : "left"}-pane`);
      const field = pane.getByRole("textbox", { name: "Quick search", exact: true });
      const row = (name) => files.locator(`[data-tooltip=${JSON.stringify(name)}]`).and(files.getByRole("option"));
      const marks = (scope) => scope.locator("mark.quick-search-match");
      const filename = row("dirlume-settings.json");
      const directory = row("Lume Projects");
      const repeated = row("archive-lume-lume.txt");
      await filename.click({ modifiers: [process.platform === "darwin" ? "Meta" : "Control"] });
      await files.press("Alt+l");
      await field.fill("LuME");
      assert.deepEqual(await marks(filename).allTextContents(), ["lume"]);
      assert.deepEqual(await marks(directory).allTextContents(), [theme === "dark" ? "LUME" : "Lume"]);
      assert.deepEqual(await marks(repeated).allTextContents(), ["lume", "lume"]);
      assert.equal(await marks(row("notes.txt")).count(), 0);
      assert.equal(await marks(inactive).count(), 0);
      assert.match(await filename.getAttribute("class"), /\bmarked\b/);
      await directory.and(files.locator('[data-current="true"]')).waitFor();
      for (const item of [directory, filename, repeated]) {
        const colors = await marks(item).first().evaluate((mark) => {
          const css = getComputedStyle(mark);
          return [css.color, css.backgroundColor];
        });
        const [bright, dark] = colors.map(luminance).sort((a, b) => b - a);
        assert.ok((bright + 0.05) / (dark + 0.05) >= 4.5);
      }

      await field.press("ArrowDown");
      await repeated.and(files.locator('[data-current="true"]')).waitFor();
      await pane.getByRole("button", { name: "3 matches", exact: true }).click();
      const results = page.getByRole("dialog", { name: "Quick search results", exact: true });
      assert.deepEqual(await results.locator("tbody tr").allTextContents(), ["Lume Projects", "archive-lume-lume.txt", "dirlume-settings.json"]);
      await results.getByRole("button", { name: "dirlume-settings.json", exact: true }).waitFor();
      assert.deepEqual(await marks(results).allTextContents(), ["Lume", "lume", "lume", "lume"]);
      await page.keyboard.press("Escape");
      await results.waitFor({ state: "hidden" });
      await field.fill("ße");
      assert.deepEqual(await marks(row("Straße")).allTextContents(), [theme === "dark" ? "SSE" : "ße"]);
      await field.fill("SETTINGS.JSON");
      assert.equal((await marks(filename).allTextContents()).join("").replace(".", ""), "settingsjson");
      await field.fill("CAFÉ");
      await pane.getByRole("button", { name: "1 match", exact: true }).click();
      assert.deepEqual(await marks(results).allTextContents(), ["Cafe\u0301"]);
      await page.keyboard.press("Escape");
      await results.waitFor({ state: "hidden" });
      await field.fill("no-match");
      await pane.getByRole("status").getByText("No match", { exact: true }).waitFor();
      assert.equal(await marks(files).count(), 0);
      await field.fill("");
      assert.equal(await marks(files).count(), 0);
      await field.fill("lume");
      await field.press("Escape");
      assert.equal(await marks(files).count(), 0);
      assert.match(await filename.getAttribute("class"), /\bmarked\b/);
      assert.equal(await files.evaluate((node) => node === document.activeElement), true);
    }
    await page.close();
  }
  console.log("Verified Quick search highlights, match ordering and state in both panes, themes and the results table.");
} finally {
  await browser.close();
}
