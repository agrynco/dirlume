import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { openSourcePicker, openSourceSubmenu, selectSourceRow } from "./pane-source-smoke-helpers.mjs";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1250, height: 780 } });
  page.setDefaultTimeout(8000);
  await page.route("http://dirlume.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
  });
  await page.addInitScript(() => {
    const root = /Windows/i.test(navigator.userAgent) ? "C:\\fixture" : "/fixture";
    const folder = { reference: "opaque/folder", name: "Projects", kind: "folder", capabilities: [], size: null, modified: null };
    const writable = { reference: "opaque/write", name: "note.txt", kind: "file", capabilities: ["read", "write"], size: 7, modified: null, revision: "one" };
    const readonly = { ...writable, reference: "opaque/read", capabilities: ["read"] };
    const source = { id: "files", name: "Example files", canAddConnection: true, help: "overview" };
    const plugin = { id: "example", name: "Example extension", version: "1.0.0", sources: [source], viewers: [],
      help: [{ id: "overview", title: "Example overview", documents: { en: "help/en.md" } }] };
    window.extensionFixture = { opened: [], listings: [], read: [], writes: [], copied: [], setup: 0, help: 0 };
    const state = window.extensionFixture;
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (command, args) => {
        if (command === "locations") return [{ label: "Home", path: root }, { label: "Downloads", path: root + "/other" }];
        if (command === "list_directory") return { path: args.path, parent: null,
          entries: [{ name: "local.txt", directory: false, link: false, hidden: false, size: 7, modified: null }], omitted: 0 };
        if (command === "list_extensions") return { plugins: [plugin], problems: [] };
        if (command === "read_extension_help") { state.help++; return "**Verified** example instructions for an offline source."; }
        if (command === "extension_connection_setup") { state.setup++; return [{ id: "label", label: "Account", required: true, secret: false }]; }
        if (command === "add_extension_connection") return { id: "saved-profile", label: args.values.label };
        if (command === "open_extension_source") { state.opened.push(args); return { session: 71, root: { ...folder, reference: "opaque/root" } }; }
        if (command === "list_extension_folder") {
          state.listings.push(args);
          if (args.folder === "opaque/root") return { nodes: [folder], cursor: null };
          return args.cursor ? { nodes: [readonly], cursor: null } : { nodes: [writable], cursor: "opaque/page-2" };
        }
        if (command === "read_extension_text") {
          state.read.push(args.reference);
          return { text: args.reference === "opaque/write" ? "Editable note" : "Read-only note", encoding: "utf8", revision: "one" };
        }
        if (command === "write_extension_text") { state.writes.push(args); return "two"; }
        if (command === "copy_extension_file") { state.copied.push(args.request); return { kind: "completed" }; }
        if (command === "file_icons") return [];
        return null;
      },
    };
  });
  await page.goto("http://dirlume.test/");
  const left = page.locator("#left-files");
  await left.getByText("local", { exact: true }).or(left.locator('[data-tooltip="local.txt"]')).first().waitFor();
  const source = await openSourceSubmenu(await openSourcePicker(page, "left"), "Extensions");
  await source.getByRole("button", { name: "Example files", exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.extensionFixture.opened), []);
  await source.getByRole("button", { name: "Example files", exact: true }).press("F1");
  const help = page.getByRole("dialog", { name: "Help", exact: true });
  await help.getByText("example instructions for an offline source.", { exact: false }).waitFor();
  await help.getByRole("searchbox").fill("offline source");
  await help.getByRole("link", { name: /Example overview/ }).waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await page.evaluate(() => window.extensionFixture.setup), 0);
  await selectSourceRow(source, "Example files");
  const connections = page.getByRole("dialog", { name: "Example files", exact: true });
  await connections.getByRole("button", { name: "Add connection…", exact: true }).click();
  await connections.getByRole("textbox", { name: "Account", exact: true }).fill("My account");
  await connections.getByRole("button", { name: "Save connection", exact: true }).click();
  await left.locator('[data-tooltip="Projects"]').dblclick();
  const files = left.locator('[data-tooltip="note.txt"]');
  await files.last().waitFor();
  assert.equal(await files.count(), 2);
  assert.deepEqual(await page.evaluate(() => window.extensionFixture.listings.at(-1).cursor), "opaque/page-2");
  assert.deepEqual(await page.evaluate(() => window.extensionFixture.opened[0].profile), "saved-profile");
  await files.first().click();
  await left.press("F3");
  await page.getByText(/(?:Editable|Read-only) note/, { exact: true }).first().waitFor();
  const reads = await page.evaluate(() => window.extensionFixture.read);
  assert.equal(reads.length, 1);
  await page.keyboard.press("F10");
  const editable = reads[0] === "opaque/write" ? files.first() : files.last();
  await editable.click();
  await left.press("F4");
  const editor = page.locator(".text-window[data-editing=true] .cm-content");
  const modifier = await page.evaluate(() => /Macintosh/.test(navigator.userAgent) ? "Meta" : "Control");
  await editor.fill("Updated permissioned file");
  await editor.press(`${modifier}+s`);
  await page.waitForFunction(() => window.extensionFixture.writes.length === 1);
  assert.deepEqual(await page.evaluate(() => window.extensionFixture.writes[0]), {
    session: 71, reference: "opaque/write", revision: "one", encoding: "utf8", text: "Updated permissioned file",
  });
  await page.keyboard.press("F10");
  await editable.click();
  await left.press("F5");
  const copy = page.getByRole("dialog", { name: /^(Copy|Download)$/ });
  await copy.getByRole("button", { name: /^(Copy|Download)$/ }).click();
  await page.waitForFunction(() => window.extensionFixture.copied.length === 1);
  const copied = await page.evaluate(() => window.extensionFixture.copied[0]);
  assert.equal(copied.reference, "opaque/write");
  assert.match(copied.destination, /[/\\]other$/);
  console.log("Extension metadata, contextual Help, saved connections, opaque nodes, pagination, Viewer, Editor, and Copy passed.");
} finally {
  await browser.close();
}
