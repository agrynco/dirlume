import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "chrome" });
const viewport = { width: 2420, height: 720 };
const page = await browser.newPage({ viewport, locale: "en-US" });
page.setDefaultTimeout(12000);
const windows = await page.evaluate(() => navigator.userAgent.includes("Windows"));
const root = windows ? "C:/fixture/left" : "/fixture/left";
const drive = windows ? "C:" : "/";
const secondDrive = windows ? "D:" : "/mnt";
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.route("http://dirlume.test/**", (route) => {
  const path = new URL(route.request().url()).pathname;
  return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
});
await page.addInitScript(({ root, drive, secondDrive }) => {
  const place = { kind: "local", path: root, parent: root.slice(0, root.lastIndexOf("/")) };
  const pane = { place, history: [place], position: 0, marked: [], filter: "" };
  localStorage.setItem("dirlume.workspace.v1", JSON.stringify({ panels: {
    left: pane, right: { ...pane, remote: { kind: "ssh", profileId: "fixture", address: "Fixture server", segments: ["remote"] } },
  }, active: "left", split: 50, terminalHeight: 32, activeDocument: null, documents: [] }));
  const directory = (name) => ({ name, directory: true, hidden: false, link: false, size: null, modified: null });
  const file = { ...directory("regular.txt"), directory: false, size: 12 };
  const remoteFolder = { omitted: 0, entries: [directory("Server project")], elevated: false };
  window.placesCommands = [];
  window.isTauri = true;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    transformCallback: () => 1,
    invoke: async (command, args = {}) => {
      window.placesCommands.push(command);
      switch (command) {
        case "locations": return [
          { label: "Home", path: root, userFolder: true },
          { label: "Documents", path: `${root}/Documents`, userFolder: true },
          { label: drive, path: drive === "C:" ? "C:/" : "/", userFolder: false },
          { label: secondDrive, path: secondDrive === "D:" ? "D:/" : "/mnt", userFolder: false },
        ];
        case "list_directory": {
          const path = args.path.replaceAll("\\", "/");
          return { path: args.path, parent: path.slice(0, path.lastIndexOf("/")) || "/", omitted: 0,
            entries: path === root ? [directory("Documents"), directory("Local project"), file] : [] };
        }
        case "ssh_profiles": return [{ id: "fixture", label: "Fixture server", host: "fixture", port: 22 }];
        case "connect_ssh": return { kind: "connected", id: 18, address: "Fixture server", origin: "sftp://fixture", segments: args.segments, listing: remoteFolder };
        case "list_ssh": return args.segments.length === 1 ? remoteFolder : { ...remoteFolder, entries: [] };
        case "begin_netbox_request": return "places-bar-fixture";
        case "file_icons": return [];
        default: return null;
      }
    },
  };
}, { root, drive, secondDrive });

const bar = (side) => page.getByRole("navigation", { name: `Drives and places for ${side} pane`, exact: true });
const button = (side, name) => bar(side).getByRole("button", { name, exact: true });
const row = (side, name) => page.locator(`#${side}-files`).locator(`[role="option"][data-tooltip=${JSON.stringify(name)}]`);
const preview = page.locator(".folder-drag-preview");
const ready = (side, path) => page.waitForFunction(([side, expected]) => {
  const location = document.querySelector(`#${side}-path`)?.dataset.path?.replaceAll("\\", "/");
  return location === expected && document.getElementById(`${side}-files`)?.getAttribute("aria-busy") === "false";
}, [side, path]);

async function drag(side, name, target, addsFolder = true) {
  const file = row(side, name);
  await file.scrollIntoViewIfNeeded();
  const from = await file.boundingBox();
  const to = await bar(target).boundingBox();
  assert.ok(from && to);
  await page.mouse.move(from.x + 44, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + Math.min(100, to.width / 2), to.y + to.height / 2, { steps: 8 });
  if (addsFolder) {
    await preview.waitFor();
    assert.equal(await preview.innerText(), name);
    assert.equal(await preview.locator("svg.lucide-folder").count(), 1);
    await page.waitForFunction((side) => document.querySelector(`[data-places-drop="${side}"]`)?.hasAttribute("data-drop-active"), target);
  } else await preview.waitFor({ state: "hidden" });
  await page.mouse.up();
  await preview.waitFor({ state: "hidden" });
  assert.equal(await page.getByRole("dialog", { name: "Copy", exact: true }).count(), 0);
}

async function testFolderPreview() {
  const source = row("left", "Local project");
  await source.click();
  await preview.waitFor({ state: "hidden" });
  const from = await source.boundingBox();
  assert.ok(from);
  const start = async () => {
    await page.mouse.move(from.x + 44, from.y + from.height / 2);
    await page.mouse.down();
    await preview.waitFor({ state: "hidden" });
    await page.mouse.move(from.x + 60, from.y + from.height / 2);
    await preview.waitFor();
    assert.equal(await source.getAttribute("aria-selected"), "true");
    assert.equal(await preview.innerText(), "Local project");
  };
  await start();
  const first = await preview.boundingBox();
  await page.mouse.move(200, 400);
  const moved = await preview.boundingBox();
  assert.ok(first && moved && first.x !== moved.x && first.y !== moved.y);
  assert.ok(moved.x >= 200 && moved.x <= 220 && moved.y >= 400 && moved.y <= 420);
  assert.equal(await preview.evaluate((preview) => getComputedStyle(preview).pointerEvents), "none");
  await page.mouse.move(viewport.width - 2, viewport.height - 10);
  const edge = await preview.boundingBox();
  assert.ok(edge && edge.x >= 0 && edge.y >= 0 && edge.x + edge.width <= viewport.width && edge.y + edge.height <= viewport.height);
  await page.mouse.up();
  await preview.waitFor({ state: "hidden" });

  await start();
  const target = await bar("right").boundingBox();
  assert.ok(target);
  await page.mouse.move(target.x + 32, target.y + target.height / 2);
  await bar("right").locator("xpath=self::*[@data-drop-active]").waitFor();
  await page.keyboard.press("Escape");
  await preview.waitFor({ state: "hidden" });
  await page.mouse.up();
  assert.equal(await button("right", "Local project").count(), 0);
  assert.equal(await page.getByRole("dialog", { name: "Copy", exact: true }).count(), 0);
}

async function orderIs(...names) {
  for (const side of ["left", "right"]) assert.deepEqual(await bar(side).getByRole("button").allTextContents(), names);
}

async function reorder(side, name, targetName, edge, cancel) {
  const source = button(side, name);
  const target = button(side, targetName);
  await source.scrollIntoViewIfNeeded();
  await target.scrollIntoViewIfNeeded();
  const from = await source.boundingBox();
  const to = await target.boundingBox();
  assert.ok(from && to);
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + (edge === "before" ? 4 : to.width - 4), to.y + to.height / 2, { steps: 6 });
  const marker = bar(side).locator("[data-insert-place]");
  await marker.waitFor();
  await preview.waitFor();
  assert.equal(await marker.innerText(), targetName);
  assert.equal(await marker.getAttribute("data-insert-place"), edge);
  assert.equal(await preview.innerText(), name);
  if (cancel === "escape") await page.keyboard.press("Escape");
  if (cancel === "outside") {
    await page.mouse.move(200, 410);
    await marker.waitFor({ state: "hidden" });
    assert.equal(await preview.isVisible(), true);
  }
  await page.mouse.up();
  await marker.waitFor({ state: "hidden" });
  await preview.waitFor({ state: "hidden" });
}

async function remove(side, name) {
  await button(side, name).click({ button: "right" });
  await page.getByRole("menu", { name: "Folder button actions", exact: true })
    .getByRole("menuitem", { name: "Remove from bar", exact: true }).press("Enter");
  for (const pane of ["left", "right"]) await button(pane, name).waitFor({ state: "hidden" });
}

async function testOverflow() {
  const first = "Long project shortcut A";
  const second = "Long project shortcut B";
  const labels = [first, second, "Server project", "Home", drive, secondDrive, "Documents"];
  const order = (side) => bar(side).locator("[data-places-key]").allTextContents();
  await page.evaluate(({ root, first, second, windows }) => {
    const key = "dirlume.places-bar.v1";
    const saved = JSON.parse(localStorage.getItem(key));
    const newPlaces = [first, second].map((title) => ({ title, path: root + "/" + title }));
    const keys = newPlaces.map(({ path }) => JSON.stringify([null, null, null,
      windows ? path.toLowerCase().replaceAll("/", "\\") : path]));
    localStorage.setItem(key, JSON.stringify({ ...saved, shortcuts: [...saved.shortcuts, ...newPlaces], order: [...keys, ...saved.order] }));
  }, { root, first, second, windows });
  await page.reload();
  await ready("left", root);
  await orderIs(...labels);
  const divider = page.getByRole("separator", { name: "Pane divider", exact: true });
  const handle = await divider.boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(0, handle.y + handle.height / 2, { steps: 7 });
  await page.mouse.up();
  const more = (side) => bar(side).getByRole("button", { name: /^More places \(\d+\)$/ });
  await more("left").waitFor();
  assert.equal(await more("right").count(), 0);
  assert.deepEqual(await order("left"), labels);
  const popup = page.getByRole("menu", { name: "More places", exact: true });
  const entries = popup.getByRole("menuitemradio");
  const open = async () => {
    await more("left").press("ArrowDown");
    await popup.waitFor();
  };
  await open();
  const visible = await bar("left").getByRole("button").allTextContents();
  const hidden = labels.slice(visible.length - 1);
  assert.deepEqual(await entries.allTextContents(), hidden);
  assert.equal(visible.at(-1), "+" + hidden.length);
  const trigger = await more("left").boundingBox();
  const menu = await popup.boundingBox();
  assert.ok(menu.y >= trigger.y + trigger.height - 1 && menu.x >= 0 && menu.x + menu.width <= viewport.width);
  assert.equal(await bar("left").evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return getComputedStyle(element).overflowX === "clip" &&
      [...element.querySelectorAll("button:not([inert])")].every((button) => {
        const rect = button.getBoundingClientRect();
        return rect.left >= bounds.left && rect.right <= bounds.right + 0.1 && rect.top >= bounds.top && rect.bottom <= bounds.bottom + 0.1;
      });
  }), true);
  await popup.press("Escape");
  await popup.waitFor({ state: "hidden" });
  assert.equal(await more("left").evaluate((trigger) => trigger === document.activeElement), true);

  await more("left").click();
  await popup.getByRole("menuitemradio", { name: "Documents", exact: true }).press("Enter");
  await ready("left", root + "/Documents");
  await open();
  assert.equal(await popup.getByRole("menuitemradio", { name: "Documents", exact: true }).getAttribute("aria-checked"), "true");
  await popup.getByRole("menuitemradio", { name: "Documents", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move earlier", exact: true }).click();
  await open();
  await popup.getByRole("menuitemradio", { name: "Documents", exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Remove from bar", exact: true }).click();
  await page.setViewportSize({ width: 520, height: viewport.height });
  await more("left").getByText("+" + (labels.length - 1), { exact: true }).waitFor();
  assert.equal(await bar("left").getByRole("button").count(), 1);
  await page.setViewportSize(viewport);
  await divider.dblclick();
  await more("left").waitFor({ state: "hidden" });
  await orderIs(...labels.slice(0, -1));
}

try {
  await page.goto("http://dirlume.test/");
  await ready("left", root);
  await ready("right", "/remote");
  for (const side of ["left", "right"]) await button(side, drive).waitFor();
  await testFolderPreview();
  await orderIs("Home", "Documents", drive, secondDrive);
  await reorder("right", "Documents", "Home", "before");
  await orderIs("Documents", "Home", drive, secondDrive);
  await reorder("left", "Documents", secondDrive, "after", "escape");
  await orderIs("Documents", "Home", drive, secondDrive);
  await reorder("left", "Documents", secondDrive, "after", "outside");
  await orderIs("Documents", "Home", drive, secondDrive);
  await remove("right", "Documents");
  await row("left", "Documents").waitFor();
  await drag("left", "regular.txt", "right", false);
  assert.equal(await button("right", "regular.txt").count(), 0);
  await drag("left", "Local project", "left");
  await button("right", "Local project").waitFor();
  await reorder("left", "Local project", secondDrive, "before");
  await orderIs("Home", drive, "Local project", secondDrive);
  await reorder("right", "Local project", secondDrive, "after");
  await orderIs("Home", drive, secondDrive, "Local project");
  await drag("left", "Local project", "right");
  for (const side of ["left", "right"]) assert.equal(await button(side, "Local project").count(), 1);
  await drag("right", "Server project", "left");
  await button("left", "Server project").click();
  await ready("left", "/remote/Server project");
  await ready("right", "/remote");
  await button("right", "Local project").click();
  await ready("right", `${root}/Local project`);
  await remove("left", "Local project");
  await reorder("right", "Server project", "Home", "before");
  await orderIs("Server project", "Home", drive, secondDrive);
  assert.ok(await page.evaluate(() => window.placesCommands.every((command) => !/^(transfer_|delete_|move_|copy_)/.test(command))));

  await page.reload();
  await ready("left", root);
  await ready("right", "/remote");
  await orderIs("Server project", "Home", drive, secondDrive);
  for (const side of ["left", "right"]) {
    await button(side, "Server project").waitFor();
    assert.equal(await button(side, "Local project").count(), 0);
    assert.equal(await button(side, "Documents").count(), 0);
    await button(side, drive).waitFor();
  }
  await button("right", "Server project").click();
  await ready("right", "/remote/Server project");
  await drag("left", "Documents", "left");
  for (const side of ["left", "right"]) await button(side, "Documents").waitFor();
  await testOverflow();
  assert.deepEqual(errors, []);
  console.log("Verified place overflow, keyboard focus, pane-local opening, reorder and remove actions, and drag-and-drop persistence.");
} finally {
  await browser.close();
}
