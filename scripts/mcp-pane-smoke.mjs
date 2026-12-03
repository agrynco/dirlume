import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { openMainMenu } from "./menu-header-smoke.mjs";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1050, height: 710 },
    userAgent: "Mozilla/5.0 (X11; Linux x86_64)" });
  page.setDefaultTimeout(10000);
  await page.route("http://dirlume.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
  });
  await page.addInitScript(() => {
    const file = { name: "note.txt", directory: false, hidden: false, link: false, size: 14, modified: null };
    const callbacks = new Map();
    const events = new Map();
    let next = 0;
    let connection = null;
    let token = "fixture-before-reset";
    window.isTauri = true;
    window.mcpFixture = {
      results: {}, decisions: {}, writes: [], starts: [],
      emit(event, payload) {
        for (const { event: name, handler } of events.values()) if (event === name) callbacks.get(handler)({ event, payload });
      },
      ready() { return [...events.values()].some(({ event }) => event === "mcp-action"); },
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
      transformCallback(callback) { callbacks.set(++next, callback); return next; },
      invoke: async (command, args = {}) => {
        switch (command) {
          case "locations":
          case "user_folders": return [{ label: "Home", path: "/source" }, { label: "Downloads", path: "/target" }];
          case "list_directory":
            if (args.path === "/missing") throw new Error("This folder does not exist.");
            return { path: args.path, parent: null, entries: args.path === "/target" ? [] : [file], omitted: 0 };
          case "file_icons": return args.items.map(() => null);
          case "read_text": return { text: "MCP fixture contents", encoding: "utf8" };
          case "mcp_result": window.mcpFixture.results[args.id] = args.output; return;
          case "mcp_decision": window.mcpFixture.decisions[args.id] = args.approved; return;
          case "mcp_connection": return { connection, error: null };
          case "start_mcp":
            window.mcpFixture.starts.push(args.automatic);
            connection = { endpoint: "http://127.0.0.1:12345/mcp", token };
            window.mcpFixture.emit("dirlume:mcp-status", null);
            return connection;
          case "stop_mcp": connection = null; return null;
          case "reset_mcp_token":
            token = "fixture-after-reset";
            connection = { ...connection, token };
            return connection;
          case "operate": window.mcpFixture.writes.push(args); return;
          case "plugin:event|listen": events.set(++next, args); return next;
          case "plugin:event|unlisten": events.delete(args.eventId); return;
          default: return null;
        }
      },
    };
  });
  await page.goto("http://dirlume.test/");
  await page.waitForFunction(() => window.mcpFixture.ready());
  const button = (scope, name) => scope.getByRole("button", { name, exact: true });
  async function action(id, tool, args, phase = "run", plan = null) {
    await page.evaluate((payload) => window.mcpFixture.emit("mcp-action", payload),
      { id, tool, arguments: args, phase, plan });
    await page.waitForFunction((id) => window.mcpFixture.results[id], id);
    return page.evaluate((id) => window.mcpFixture.results[id], id);
  }
  async function review(id, type, targets, destinations = []) {
    await page.evaluate((payload) => window.mcpFixture.emit("mcp-approval", payload),
      { id, action: type, targets, destinations });
    const dialog = page.getByRole("dialog", { name: "Confirm MCP request", exact: true });
    await dialog.waitFor();
    return dialog;
  }

  const open = await action("navigate", "navigate_pane", { side: "left", path: "/source" });
  assert.deepEqual(open.result, { path: "/source" });
  assert.equal(await page.locator("#left-path").getAttribute("data-path"), "/source");
  assert.ok((await action("missing", "navigate_pane", { side: "left", path: "/missing" })).error);
  assert.equal(await page.locator("#left-path").getAttribute("data-path"), "/source");
  assert.deepEqual((await action("preview", "open_quick_view", { side: "left", name: "note.txt" })).result, { path: "/source/note.txt" });
  const preview = page.getByRole("region", { name: "Quick View", exact: true });
  await preview.getByText("MCP fixture contents", { exact: true }).waitFor();
  await button(page, "Quick View").click();
  await preview.waitFor({ state: "hidden" });
  await page.locator("#right-files").waitFor();
  assert.deepEqual((await action("viewer", "open_viewer", { side: "left", name: "note.txt" })).result, { path: "/source/note.txt" });
  const viewer = page.getByRole("region", { name: "note.txt", exact: true });
  await button(viewer, "Close document").click();
  await page.locator("#left-files").waitFor();

  const rename = { side: "left", name: "note.txt", newName: "renamed.txt" };
  const prepared = await action("prepare", "rename_item", rename, "prepare");
  assert.deepEqual(prepared.result, { local: true, files: [{ source: "/source/note.txt", destination: "/source/renamed.txt" }] });
  const paths = ["/source/note.txt"];
  const destinations = ["/source/renamed.txt"];
  const cancelled = await review("cancel", "rename", paths, destinations);
  await cancelled.getByText(paths[0], { exact: true }).waitFor();
  await cancelled.getByText(destinations[0], { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.mcpFixture.writes.length), 0);
  await cancelled.press("Escape");
  await cancelled.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.mcpFixture.decisions.cancel), false);
  assert.equal(await page.evaluate(() => window.mcpFixture.writes.length), 0);

  await action("approved-plan", "rename_item", rename, "prepare");
  const approved = await review("confirm", "rename", paths, destinations);
  await button(approved, "Rename").click();
  await approved.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.mcpFixture.decisions.confirm), true);
  assert.equal(await page.evaluate(() => window.mcpFixture.writes.length), 0);
  assert.deepEqual((await action("commit", "rename_item", {}, "commit", "approved-plan")).result, { ok: true });
  assert.equal(await page.evaluate(() => window.mcpFixture.writes.length), 1);
  assert.ok((await action("repeat", "rename_item", {}, "commit", "approved-plan")).error);
  assert.equal(await page.evaluate(() => window.mcpFixture.writes.length), 1);
  console.log("Verified MCP pane navigation, Viewer and Quick View, exact confirmation paths, cancellation and one-use commits.");
  const serverDialog = async () => {
    const commands = await openMainMenu(page, "Commands");
    await commands.getByRole("menuitem", { name: "MCP server", exact: true }).click();
    return page.getByRole("dialog", { name: "MCP server", exact: true });
  };
  let server = await serverDialog();
  const automatic = (server) => server.getByRole("checkbox", { name: "Start server automatically", exact: true });
  assert.equal(await automatic(server).isChecked(), false);
  await automatic(server).check();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("dirlume.preferences.v1")).mcpAutoStart);
  assert.deepEqual(await page.evaluate(() => window.mcpFixture.starts), []);
  await button(server, "Close").click();
  await page.reload();
  await page.waitForFunction(() => window.mcpFixture.starts.length === 1);
  assert.deepEqual(await page.evaluate(() => window.mcpFixture.starts), [true]);
  server = await serverDialog();
  assert.equal(await automatic(server).isChecked(), true);
  const config = server.getByRole("textbox", { name: "MCP connection configuration" });
  const before = JSON.parse(await config.inputValue());
  await button(server, "Reset access token").click();
  await server.getByRole("status").filter({ hasText: "Copy the new configuration" }).waitFor();
  const updated = JSON.parse(await config.inputValue());
  assert.equal(updated.url, before.url);
  assert.notEqual(updated.headers.Authorization, before.headers.Authorization);
  await button(server, "Stop server").click();
  await button(server, "Start server").waitFor();
  assert.equal(await automatic(server).isChecked(), true);
  console.log("Verified the opt-in MCP launch preference, automatic startup after reload, and token reset in the dialog.");
} finally {
  await browser.close();
}
