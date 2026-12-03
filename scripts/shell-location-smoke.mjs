import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const platform of ["Windows NT 10.0; Win64; x64", "X11; Linux x86_64"]) {
    const page = await browser.newPage({ userAgent: `Mozilla/5.0 (${platform})` });
    page.setDefaultTimeout(8000);
    await page.route("http://dirlume.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
    });
    const windows = platform.startsWith("Windows");
    const separator = windows ? "\\" : "/";
    const home = windows ? "C:\\Fixture" : "/fixture";
    const directory = `${home}${separator}Дані with spaces`;
    const plain = "Текст with spaces.txt";
    const archive = "Архів with spaces.zip";
    await page.addInitScript(({ home, directory, plain, archive }) => {
      let id = 0;
      let pending = { directory, selected: plain };
      const callbacks = new Map();
      const events = new Map();
      window.isTauri = true;
      window.showShellLocation = (location) => {
        pending = location;
        for (const [eventId, event] of events) {
          if (event.event === "dirlume:shell-location") callbacks.get(event.handler)?.({ event: event.event, id: eventId });
        }
      };
      const entries = [plain, archive].map((name) => ({ name, size: 16, directory: false, hidden: false, link: false, modified: null }));
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
        transformCallback(callback) { callbacks.set(++id, callback); return id; },
        invoke: async (command, args) => {
          switch (command) {
            case "locations": return [{ label: "Home", path: home }];
            case "list_directory": return { path: args.path, parent: args.path === directory ? home : null, entries, omitted: 0 };
            case "take_shell_location": {
              const target = pending;
              pending = null;
              return target;
            }
            case "plugin:event|listen": events.set(++id, args); return id;
            case "plugin:event|unlisten": events.delete(args.eventId); return null;
            case "file_icons": return [];
            default: return null;
          }
        },
      };
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    }, { home, directory, plain, archive });
    await page.goto("http://dirlume.test/");
    const pane = (side) => page.locator(`#${side}-files`);
    const assertLocation = (side, path, selected) => page.waitForFunction(({ side, path, selected }) => {
      const list = document.getElementById(`${side}-files`);
      return document.getElementById(`${side}-path`)?.dataset.path === path && document.activeElement === list &&
        (!selected || list.querySelector('[data-current="true"]')?.dataset.tooltip === selected);
    }, { side, path, selected }).catch(async (error) => {
      const actual = await page.evaluate((side) => ({
        path: document.getElementById(`${side}-path`)?.dataset.path,
        focus: document.activeElement?.id,
        selected: document.querySelector(`#${side}-files [data-current="true"]`)?.getAttribute("data-tooltip"),
        status: document.querySelector(".statusbar")?.textContent,
      }), side);
      throw new Error(`Could not focus ${selected ?? path} in the ${side} pane. ${JSON.stringify(actual)}`, { cause: error });
    });
    await assertLocation("left", directory, plain);
    await pane("right").locator(`[data-tooltip="${plain}"]`).click();
    await page.evaluate((location) => window.showShellLocation(location), { directory, selected: archive });
    await assertLocation("right", directory, archive);
    assert.equal(await page.locator(".document-tab-surface").count(), 0);
    assert.equal(await page.locator("#left-path").getAttribute("data-path"), directory);

    await page.evaluate((location) => window.showShellLocation(location), { directory: home, selected: null });
    await assertLocation("right", home, null);
    assert.equal(await page.locator("#left-path").getAttribute("data-path"), directory);
    await page.close();
    console.log(`Verified startup and warm shell navigation with Unicode file and folder names on ${platform}.`);
  }
} finally {
  await browser.close();
}
