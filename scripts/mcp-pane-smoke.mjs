import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { installTerminalOutputFixture } from "./terminal-smoke-helpers.mjs";
import { openSourcePicker, pickSource } from "./pane-source-smoke-helpers.mjs";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1050, height: 710 },
    userAgent: "Mozilla/5.0 (X11; Linux x86_64)" });
  page.setDefaultTimeout(10000);
  await installTerminalOutputFixture(page);
  await page.route("http://dirlume.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
  });
  await page.addInitScript(() => {
    const file = { name: "note.txt", directory: false, hidden: false, link: false, size: 14, modified: null };
    const callbacks = new Map();
    const events = new Map();
    const sessions = new Map();
    const path = "/ssh-fixture";
    const encode = (text) => btoa(text);
    const print = (session, text) => session.emit({ event: "data", data: encode(text) });
    const marker = (session, value) => "\x1b]2;" + session.token + ":" + value + "\x07";
    const prompt = (session) => marker(session, "0:" + encode(path) + ":::bash::") + path + " $ ";
    let next = 0;
    window.isTauri = true;
    window.mcpFixture = {
      results: {}, decisions: {}, writes: [], terminalWrites: [],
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
          case "ftp_profiles": return [];
          case "ssh_profiles": return [{ id: "fixture", label: "MCP SSH fixture", host: "fixture", port: 22 }];
          case "begin_netbox_request": return "mcp-terminal-fixture";
          case "connect_ssh": return { kind: "connected", id: 17, address: "MCP SSH fixture", origin: "sftp://fixture",
            segments: [path.slice(1)], listing: { entries: [file], omitted: 0, elevated: false } };
          case "list_ssh": return { entries: [file], omitted: 0, elevated: false };
          case "open_terminal": {
            const { request, output } = args;
            const session = { token: request.promptToken, emit: window.terminalOutputFixture.open(request, output) };
            if (request.ssh) {
              sessions.set(request.id, session);
              print(session, Array.from({ length: 70 }, (_, index) => "SSH retained " + (index + 1) + "\r\n").join("") + prompt(session));
            } else print(session, "Local Terminal fixture\r\n");
            return Boolean(request.ssh);
          }
          case "read_ssh_terminal": return window.terminalOutputFixture.read(args.id);
          case "close_terminal": return window.terminalOutputFixture.close(args.id);
          case "write_terminal": {
            const session = sessions.get(args.id);
            const id = /:mcp-start:([\da-f-]+)\\007/i.exec(args.data)?.[1];
            if (!session || !id) return;
            window.mcpFixture.terminalWrites.push(args.id);
            print(session, "\r\n" + marker(session, "mcp-start:" + id) + "SSH command output\r\n" +
              marker(session, "mcp-exit:" + id + ":7") + prompt(session));
            return;
          }
          case "mcp_result": window.mcpFixture.results[args.id] = args.output; return;
          case "mcp_decision": window.mcpFixture.decisions[args.id] = args.approved; return;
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
  await pickSource(await openSourcePicker(page, "right"), "NetBox");
  await page.locator("#right-files").getByRole("option", { name: /^MCP SSH fixture/ }).dblclick();
  await page.locator("#right-files").getByRole("option", { name: /^note\.txt/ }).waitFor();
  assert.deepEqual((await action("switch-ssh", "switch_pane", { side: "right" })).result, { active: "right" });
  assert.equal((await action("workspace-ssh", "workspace", {})).result.active, "right");
  await page.locator("#right-files").press("F12");
  await page.waitForFunction(() => document.querySelector(".terminal-card:not([hidden]) .xterm-rows")?.textContent.includes("SSH retained 70"));
  const ssh = (await action("read-ssh", "read_terminal", {})).result;
  assert.equal(ssh.kind, "ssh");
  assert.equal(ssh.directory, "/ssh-fixture");
  assert.match(ssh.text, /SSH retained 1\n/);
  const command = "printf '%s\\n' 'SSH command output'; false";
  const terminalPlan = await action("terminal-plan", "run_terminal_command", { command }, "prepare");
  assert.equal(terminalPlan.result.sessionId, ssh.sessionId);
  await page.evaluate(({ command, terminal }) => window.mcpFixture.emit("mcp-approval",
    { id: "terminal-confirm", action: "terminal", command, terminal }), { command, terminal: terminalPlan.result });
  const terminalDialog = page.getByRole("dialog", { name: "Confirm MCP request", exact: true });
  assert.equal(await terminalDialog.getByLabel("Terminal command").textContent(), command);
  await terminalDialog.getByText("/ssh-fixture", { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.mcpFixture.terminalWrites), []);
  await button(terminalDialog, "Run command").click();
  await terminalDialog.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.mcpFixture.decisions["terminal-confirm"]), true);
  const completed = await action("terminal-run", "run_terminal_command", {}, "commit", "terminal-plan");
  assert.equal(completed.error, undefined, JSON.stringify(completed));
  assert.deepEqual(completed.result, { status: "error", output: "SSH command output\n", exitCode: 7, truncated: false });
  assert.deepEqual(await page.evaluate(() => window.mcpFixture.terminalWrites), [ssh.sessionId]);
  assert.ok((await action("terminal-repeat", "run_terminal_command", {}, "commit", "terminal-plan")).error);
  assert.deepEqual((await action("switch-local", "switch_pane", { side: "left" })).result, { active: "left" });
  const local = (await action("read-local", "read_terminal", {})).result;
  assert.equal(local.kind, "local");
  assert.notEqual(local.sessionId, ssh.sessionId);
  assert.doesNotMatch(local.text, /SSH retained/);
  console.log("Verified MCP pane navigation, Viewer and Quick View, exact confirmation paths, one-use approval, and active SSH and local terminal reads.");
} finally {
  await browser.close();
}
