import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1200, height: 720 }, locale: "en-US" });
page.setDefaultTimeout(12000);
const windows = await page.evaluate(() => navigator.userAgent.includes("Windows"));
const root = windows ? "C:/fixture/left" : "/fixture/left";
const drive = windows ? "C:" : "/";
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
await page.route("http://dirlume.test/**", (route) => {
  const path = new URL(route.request().url()).pathname;
  return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
});
await page.addInitScript(({ root, drive }) => {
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
}, { root, drive });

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
  await page.mouse.move(1198, 710);
  const edge = await preview.boundingBox();
  assert.ok(edge && edge.x >= 0 && edge.y >= 0 && edge.x + edge.width <= 1200 && edge.y + edge.height <= 720);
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

async function remove(side, name) {
  await button(side, name).click({ button: "right" });
  await page.getByRole("menu", { name: "Folder button actions", exact: true })
    .getByRole("menuitem", { name: "Remove from bar", exact: true }).press("Enter");
  for (const pane of ["left", "right"]) await button(pane, name).waitFor({ state: "hidden" });
}

try {
  await page.goto("http://dirlume.test/");
  await ready("left", root);
  await ready("right", "/remote");
  for (const side of ["left", "right"]) await button(side, drive).waitFor();
  await testFolderPreview();
  await remove("right", "Documents");
  await row("left", "Documents").waitFor();
  await drag("left", "regular.txt", "right", false);
  assert.equal(await button("right", "regular.txt").count(), 0);
  await drag("left", "Local project", "left");
  await button("right", "Local project").waitFor();
  await drag("left", "Local project", "right");
  for (const side of ["left", "right"]) assert.equal(await button(side, "Local project").count(), 1);
  await drag("right", "Server project", "left");
  await button("left", "Server project").click();
  await ready("left", "/remote/Server project");
  await ready("right", "/remote");
  await button("right", "Local project").click();
  await ready("right", `${root}/Local project`);
  await remove("left", "Local project");
  assert.ok(await page.evaluate(() => window.placesCommands.every((command) => !/^(transfer_|delete_|move_|copy_)/.test(command))));

  await page.reload();
  await ready("left", root);
  await ready("right", "/remote");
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
  assert.deepEqual(errors, []);
  console.log("Verified folder drag previews, pointer tracking, cancellation, and local and SFTP shortcuts in both panes.");
} finally {
  await browser.close();
}
