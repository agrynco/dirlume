import { editPaneAddress } from "./pane-address-smoke.mjs";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { close, withServer } from "./server-smoke.mjs";
import { closeToolWindow, openOptionsWindow } from "./tool-window-smoke.mjs";
import { openMainMenu } from "./menu-header-smoke.mjs";
import { openSourcePicker, pickSource } from "./pane-source-smoke-helpers.mjs";

const collectionRows = (page, side) => page.locator(`#${side}-files`);
const reviewCollection = (page, side) => collectionRows(page, side).getByRole("option", { name: "MCP change review", exact: true });

export async function testMcpCollection({ page, root, tools, data, call }) {
  const repository = join(root, "review-repository");
  const subfolder = join(repository, "nested");
  const outside = join(root, "review-outside");
  await mkdir(subfolder, { recursive: true });
  await mkdir(outside);
  execFileSync("git", ["-c", "init.templateDir=", "init", "-q", repository], { windowsHide: true });
  // Mask the repository containing .smoke when the desktop suite runs from a checkout.
  execFileSync("git", ["-c", "init.templateDir=", "init", "--bare", "-q", outside], { windowsHide: true });
  const first = join(repository, "same.txt");
  const second = join(subfolder, "same.txt");
  await writeFile(first, "first original");
  await writeFile(second, "second original");
  const collectionTool = tools.find(({ name }) => name === "create_collection");
  assert.deepEqual(collectionTool.annotations, { readOnlyHint: false, destructiveHint: false });
  assert.deepEqual(collectionTool.inputSchema.required, ["name", "paths"]);

  for (const side of ["left", "right"]) await pickSource(await openSourcePicker(page, side), "Collections");
  const created = await data("create_collection", { name: " MCP change review ", paths: [first, second, first, repository] });
  assert.ok(created.id);
  assert.equal(created.name, "MCP change review");
  assert.deepEqual(created.location, ["Collections", "MCP change review"]);
  assert.equal(created.referenceCount, 3);
  await reviewCollection(page, "left").waitFor();
  await reviewCollection(page, "right").waitFor();
  const badPath = join(root, "missing-original");
  for (const [name, paths, message] of [
    [" ", [first], /valid name/],
    ["mcp change review", [first], /already exists/],
    ["Rejected collection", [first, badPath], /Could not reference/],
    ["Relative collection", ["same.txt"], /absolute path/],
  ]) {
    const rejected = await call("create_collection", { name, paths });
    assert.equal(rejected.result.isError, true);
    assert.match(rejected.result.content[0].text, message);
  }
  await data("create_collection", { name: "Additional folders", paths: [subfolder, outside] });
  const left = collectionRows(page, "left");
  const right = collectionRows(page, "right");
  assert.equal(await left.getByRole("option", { name: /Rejected collection|Relative collection/ }).count(), 0);
  await reviewCollection(page, "left").dblclick();
  await right.getByRole("option", { name: "Additional folders", exact: true }).dblclick();
  await left.getByRole("option", { name: /^review-repository/ }).click();
  const review = page.getByRole("region", { name: "Git Changes", exact: true });
  const file = review.getByRole("treeitem", { name: /^same\.txt/ });
  const close = () => review.getByRole("button", { name: "Close Git Changes", exact: true }).click();
  await left.press("Control+k");
  await file.first().waitFor();
  assert.equal(await review.getAttribute("data-pane-side"), "right");
  await close();
  await page.waitForFunction(() => document.activeElement?.id === "left-files");
  const direct = right.getByRole("option", { name: /^nested/ });
  await direct.click({ button: "right" });
  const menu = page.getByRole("menu", { name: "File actions", exact: true });
  await menu.getByRole("menuitem", { name: "Git", exact: true }).press("ArrowRight");
  await menu.getByRole("menuitem", { name: "Git Changes", exact: true }).press("Enter");
  await file.first().waitFor();
  assert.equal(await review.getAttribute("data-pane-side"), "left");
  await close();
  await page.waitForFunction(() => document.activeElement?.id === "right-files");
  await right.getByRole("option", { name: /^review-outside/ }).click();
  await right.press("Control+k");
  await review.getByRole("alert").filter({ hasText: "outside a Git working tree" }).waitFor();
  assert.equal(await file.count(), 0);
  await close();

  const originals = left.getByRole("option", { name: /^same\.txt/ });
  assert.equal(await originals.count(), 2);
  const paths = await originals.evaluateAll((rows) => rows.map((row) => row.dataset.tooltip));
  for (const original of [first, second]) assert.ok(paths.some((row) => row?.endsWith(original)));
  for (const [original, parent] of [[first, repository], [second, subfolder]]) {
    await originals.and(left.locator(`[data-tooltip$=${JSON.stringify(original)}]`)).click({ button: "right" });
    await menu.getByRole("menuitem", { name: "Open original location", exact: true }).click();
    await page.waitForFunction((path) => document.querySelector("#left-path")?.dataset.path?.replaceAll("\\", "/") === path, parent.replaceAll("\\", "/"));
    await left.locator('[data-current="true"][data-tooltip="same.txt"]').waitFor();
    await pickSource(await openSourcePicker(page, "left"), "Collections");
    await reviewCollection(page, "left").dblclick();
    await originals.first().waitFor();
  }
  await left.getByRole("option", { name: /^review-repository/ }).dblclick();
  await page.waitForFunction((path) => document.querySelector("#left-path")?.dataset.path?.replaceAll("\\", "/") === path, repository.replaceAll("\\", "/"));
  assert.equal(await readFile(first, "utf8"), "first original");
  assert.equal(await readFile(second, "utf8"), "second original");
  console.log("Verified MCP collection creation, atomic validation, distinct originals, and repository-wide Git Changes from both pane positions.");
}

export async function testMcp({ page, root, startDesktop, exitDesktop, launchMcpPeer, pid }) {
  const source = join(root, "mcp-source");
  const target = join(root, "mcp-target");
  await mkdir(source);
  await mkdir(target);
  for (const [side, path] of [["left", source], ["right", target]]) {
    const address = await editPaneAddress(page, side);
    await address.fill(path);
    await address.press("Enter");
    await page.getByRole("heading", { name: `mcp-${side === "left" ? "source" : "target"}`, exact: true }).waitFor({ state: "attached" });
  }
  const dialog = (name) => page.getByRole("dialog", { name, exact: true });
  const button = (parent, name) => parent.getByRole("button", { name, exact: true });
  async function serverDialog() {
    const menu = await openMainMenu(page, "Commands");
    await menu.getByRole("menuitem", { name: "MCP server", exact: true }).click();
    return dialog("MCP server");
  }
  const server = await serverDialog();
  assert.equal(await server.getByRole("checkbox", { name: "Start server automatically", exact: true }).isChecked(), false);
  await button(server, "Start server").click();
  let configuration = JSON.parse(await server.getByLabel("MCP connection configuration").inputValue());
  await button(server, "Close").click();
  const invoke = (target, command) => target.evaluate((command) => window.__TAURI_INTERNALS__.invoke(command), command);
  const peer = await launchMcpPeer();
  try {
    assert.equal((await invoke(peer.page, "mcp_connection")).error, "Another Dirlume instance is serving MCP.");
    await assert.rejects(() => invoke(peer.page, "start_mcp"), /Another Dirlume instance is serving MCP/);
    await invoke(page, "stop_mcp");
    const peerConnection = await invoke(peer.page, "start_mcp");
    assert.equal(peerConnection.endpoint, configuration.url);
    assert.ok(`Bearer ${peerConnection.token}` === configuration.headers.Authorization);
    await invoke(peer.page, "stop_mcp");
    const resumed = await invoke(page, "start_mcp");
    assert.equal(resumed.endpoint, configuration.url);
    assert.ok(`Bearer ${resumed.token}` === configuration.headers.Authorization);
  } finally {
    await peer.close();
  }

  let id = 0;
  const http = (method, params, headers = configuration.headers) => fetch(configuration.url, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
  });
  const rpc = async (method, params) => (await http(method, params)).json();
  const call = async (name, args = {}) => rpc("tools/call", { name, arguments: args });
  const data = async (name, args) => {
    const response = await call(name, args);
    assert.equal(response.error, undefined, name);
    assert.equal(response.result.isError, undefined, response.result.content[0].text);
    return JSON.parse(response.result.content[0].text);
  };
  assert.equal((await http("initialize", {}, {})).status, 401);
  assert.equal((await http("initialize", {}, { ...configuration.headers, Origin: "https://example.invalid" })).status, 403);
  const initialized = await rpc("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "Dirlume verification", version: "1" } });
  assert.equal(initialized.result.protocolVersion, "2025-11-25");
  const tools = (await rpc("tools/list")).result.tools;
  assert.ok(tools.some((tool) => tool.name === "delete_items" && tool.annotations.destructiveHint));
  assert.ok(tools.some((tool) => tool.name === "search_settings" && tool.annotations.readOnlyHint));
  const settingsState = () => page.evaluate(async () => ({
    preferences: (await window.__TAURI_INTERNALS__.invoke("read_windows_settings"))?.preferences ?? null,
    optionsLocation: localStorage.getItem("dirlume.options-location"),
  }));
  const beforeSearch = await settingsState();
  const hiddenFiles = (await data("search_settings", { query: " HIDDEN  Files " })).matches;
  assert.deepEqual(hiddenFiles[0], { label: "Show hidden files", path: ["Options", "Main File Panels"] });
  assert.ok(hiddenFiles.every(({ label, path, ...other }) => label && path[0] === "Options" && Object.keys(other).length === 0));
  assert.ok((await data("search_settings", { query: "maximum content width" })).matches.some(({ label, path }) =>
    label === "Max width (px)" && path.join("/") === "Options/Viewer"));
  assert.ok((await data("search_settings", { query: "refresh environment variables" })).matches.some(({ label, path }) =>
    label === "Automatically refresh environment variables" && path.join("/") === "Options/Terminal"));
  assert.deepEqual(await data("search_settings", { query: "unknown-control-117" }), { matches: [] });
  const invalidSearch = await call("search_settings", { query: "  " });
  assert.match(invalidSearch.result.content[0].text, /Enter a settings search query/);
  assert.deepEqual(await settingsState(), beforeSearch);
  const navigatedLocal = await data("navigate_pane", { side: "left", path: source });
  assert.equal(navigatedLocal.path, (await data("workspace")).panes.left.path);
  const absent = await call("navigate_pane", { side: "left", path: join(source, "missing-child") });
  assert.equal(absent.result.isError, true);
  assert.equal((await data("workspace")).panes.left.path, navigatedLocal.path);
  const confirmation = dialog("Confirm MCP request");
  function waitForApproval(request, target) {
    return Promise.race([
      confirmation.getByText(target, { exact: typeof target === "string" }).waitFor().catch(async (error) => {
        if (await confirmation.isVisible()) throw new Error(`Unexpected approval targets: ${await confirmation.locator("li").allTextContents()}`);
        throw error;
      }),
      request.then((response) => { throw new Error(response.error?.message ?? response.result.content[0].text); }),
    ]);
  }
  await data("create_entry", { side: "left", kind: "file", name: "new-file.txt" });
  const original = await data("read_text", { side: "left", name: "new-file.txt" });
  await data("save_text", { side: "left", name: "new-file.txt", text: "Saved by MCP", revision: original.revision });
  const renameArgs = { side: "left", name: "new-file.txt", newName: "example.txt" };
  const originalPath = join(source, "new-file.txt");
  const renamedPath = join(source, "example.txt");
  assert.ok((await call("rename_item", { ...renameArgs, approved: true })).error);
  const dismissedRename = call("rename_item", renameArgs);
  await waitForApproval(dismissedRename, originalPath);
  await confirmation.getByText(renamedPath, { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  assert.equal((await dismissedRename).result.isError, true);
  await confirmation.waitFor({ state: "hidden" });
  assert.equal(await readFile(originalPath, "utf8"), "Saved by MCP");
  await assert.rejects(stat(renamedPath), { code: "ENOENT" });

  const changedRename = call("rename_item", renameArgs);
  await waitForApproval(changedRename, originalPath);
  const displaced = join(source, "before-rename.txt");
  await rename(originalPath, displaced);
  await writeFile(originalPath, "replaced while waiting");
  await button(confirmation, "Rename").click();
  assert.match((await changedRename).result.content[0].text, /file operation target changed/);
  await confirmation.waitFor({ state: "hidden" });
  assert.equal(await readFile(originalPath, "utf8"), "replaced while waiting");
  await assert.rejects(stat(renamedPath), { code: "ENOENT" });
  await writeFile(originalPath, "Saved by MCP");

  const approvedRename = call("rename_item", renameArgs);
  await waitForApproval(approvedRename, originalPath);
  await button(confirmation, "Rename").click();
  assert.equal((await approvedRename).result.isError, undefined);
  await confirmation.waitFor({ state: "hidden" });
  await assert.rejects(stat(originalPath), { code: "ENOENT" });
  assert.equal(await readFile(renamedPath, "utf8"), "Saved by MCP");

  await page.locator("#left-files").getByRole("option", { name: /^example\.txt/ }).waitFor();
  await data("open_viewer", { side: "left", name: "example.txt" });
  const viewer = page.getByRole("region", { name: "example.txt", exact: true });
  await button(viewer, "Close document").click();
  await page.locator("#left-files").waitFor();
  await data("open_quick_view", { side: "left", name: "example.txt" });
  const preview = page.locator(".quick-view-right");
  await preview.getByText("Saved by MCP", { exact: true }).waitFor();
  await button(page, "Quick View").click();
  await preview.waitFor({ state: "hidden" });
  await page.locator("#right-files").waitFor();

  const moving = { side: "left", destination: "right", operation: "move", names: ["move-first.txt", "move-second.txt"] };
  for (const name of moving.names) await writeFile(join(source, name), name);
  assert.ok((await call("transfer_items", { ...moving, approved: true })).error);
  const declinedMove = call("transfer_items", moving);
  await waitForApproval(declinedMove, join(source, moving.names[0]));
  for (const name of moving.names) {
    await confirmation.getByText(join(source, name), { exact: true }).waitFor();
    await confirmation.getByText(join(target, name), { exact: true }).waitFor();
  }
  await button(confirmation, "Cancel").click();
  assert.equal((await declinedMove).result.isError, true);
  await confirmation.waitFor({ state: "hidden" });
  for (const name of moving.names) {
    assert.equal(await readFile(join(source, name), "utf8"), name);
    await assert.rejects(stat(join(target, name)), { code: "ENOENT" });
  }
  const approvedMove = call("transfer_items", moving);
  await waitForApproval(approvedMove, join(source, moving.names[0]));
  await button(confirmation, "Move").click();
  assert.equal((await approvedMove).result.isError, undefined);
  await confirmation.waitFor({ state: "hidden" });
  for (const name of moving.names) {
    assert.equal(await readFile(join(target, name), "utf8"), name);
    await assert.rejects(stat(join(source, name)), { code: "ENOENT" });
  }
  await data("select_items", { side: "left", names: ["example.txt"] });
  assert.deepEqual((await data("workspace")).panes.left.marked, ["example.txt"]);
  assert.ok((await data("search_files", { side: "left", mask: "*.txt" })).matches.some(({ path }) => path === "example.txt"));
  await data("transfer_items", { side: "left", destination: "right", operation: "copy", names: ["example.txt"] });
  const path = join(target, "example.txt");
  assert.equal(await readFile(path, "utf8"), "Saved by MCP");
  assert.ok((await call("delete_items", { paths: [path], permanent: true, approved: true })).error);
  assert.ok((await stat(path)).isFile());

  const decline = call("delete_items", { paths: [path], permanent: true });
  await waitForApproval(decline, path);
  await button(confirmation, "Cancel").click();
  assert.equal((await decline).result.isError, true);
  await confirmation.waitFor({ state: "hidden" });
  assert.ok((await stat(path)).isFile());

  const trashPath = join(target, "mcp-trash-fixture.txt");
  await writeFile(trashPath, "Trash fixture");
  const dismissedTrash = call("delete_items", { paths: [trashPath] });
  await waitForApproval(dismissedTrash, trashPath);
  await page.keyboard.press("Escape");
  assert.equal((await dismissedTrash).result.isError, true);
  await confirmation.waitFor({ state: "hidden" });
  assert.equal(await readFile(trashPath, "utf8"), "Trash fixture");
  const trash = call("delete_items", { paths: [trashPath] });
  await waitForApproval(trash, trashPath);
  await button(confirmation, "Move to Trash").click();
  assert.equal((await trash).result.isError, undefined);
  await confirmation.waitFor({ state: "hidden" });
  await assert.rejects(stat(trashPath), { code: "ENOENT" });

  const fixtureHandle = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `(Get-Process -Id ${pid()}).MainWindowHandle.ToInt64()`], { encoding: "utf8", windowsHide: true, timeout: 10_000 }).trim();
  assert.match(fixtureHandle, /^[1-9][0-9]*$/);
  function windowState(state) {
    const program = `
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class McpFixtureWindow { [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int command); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window); }'
$fixture = [IntPtr]${fixtureHandle}
[void][McpFixtureWindow]::ShowWindow($fixture, ${state})
if ([McpFixtureWindow]::IsIconic($fixture) -ne (${state} -eq 6)) { throw 'Test window did not change state' }
`;
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", program], { windowsHide: true, timeout: 10_000 });
  }
  windowState(6);
  try {
    for (const [tool, args] of [
      ["delete_items", { paths: [path], permanent: true }],
      ["delete_items", { paths: [path] }],
      ["rename_item", { side: "left", name: "example.txt", newName: "blocked-rename.txt" }],
      ["transfer_items", { side: "left", destination: "right", operation: "move", names: ["before-rename.txt"] }],
    ]) {
      const unavailable = await call(tool, args);
      assert.equal(unavailable.result.content[0].text, "Open the Dirlume window to handle the MCP request.");
    }
    assert.ok((await stat(path)).isFile());
    assert.ok((await stat(renamedPath)).isFile());
    assert.ok((await stat(displaced)).isFile());
    await assert.rejects(stat(join(source, "blocked-rename.txt")), { code: "ENOENT" });
    await assert.rejects(stat(join(target, "before-rename.txt")), { code: "ENOENT" });
  } finally { windowState(9); }

  const timedOut = call("rename_item", { side: "left", name: "example.txt", newName: "expired-rename.txt" });
  await waitForApproval(timedOut, renamedPath);
  assert.match((await timedOut).result.content[0].text, /did not respond in time/);
  await confirmation.waitFor({ state: "hidden" });
  assert.ok((await stat(renamedPath)).isFile());
  await assert.rejects(stat(join(source, "expired-rename.txt")), { code: "ENOENT" });

  const approve = call("delete_items", { paths: [path], permanent: true });
  await waitForApproval(approve, path);
  await button(confirmation, "Delete permanently").click();
  assert.equal((await approve).result.isError, undefined);
  await assert.rejects(stat(path), { code: "ENOENT" });

  const process = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Start-Sleep -Seconds 60"], { windowsHide: true });
  try {
    assert.ok((await data("list_processes")).some(({ pid }) => pid === process.pid));
    const refusal = call("terminate_processes", { pids: [process.pid] });
    await waitForApproval(refusal, new RegExp(`PID ${process.pid}\\)`));
    await button(confirmation, "Cancel").click();
    assert.equal((await refusal).result.isError, true);
    assert.equal(process.exitCode, null);
    const ended = call("terminate_processes", { pids: [process.pid] });
    await waitForApproval(ended, new RegExp(`PID ${process.pid}\\)`));
    await button(confirmation, "End processes").click();
    assert.equal((await ended).result.isError, undefined);
  } finally { await close(process); }

  await withServer(async ({ invitation, bytes }) => {
    await data("connect_dirlume_server", { side: "left", invitation });
    const navigated = await data("navigate_pane", { side: "left", path: "/folder" });
    assert.equal((await data("workspace")).panes.left.path, navigated.path);
    assert.ok((await data("list_directory", { side: "left" })).entries.some(({ name }) => name === "файл.bin"));
    await page.locator("#left-files").getByRole("option", { name: /^remote\.md/ }).waitFor();
    await data("open_quick_view", { side: "left", name: "remote.md" });
    await preview.getByRole("heading", { name: "Remote Markdown" }).waitFor();
    await button(page, "Quick View").click();
    await preview.waitFor({ state: "hidden" });
    await data("transfer_items", { side: "left", destination: "right", operation: "copy", names: ["файл.bin"] });
    assert.deepEqual(await readFile(join(target, "файл.bin")), bytes);
  });
  const scheme = await data("create_color_scheme", { name: "MCP smoke scheme", base: "dark",
    colors: { "panel-bg": "#13263a", accent: "#6699bb" } });
  assert.equal(scheme.colors["panel-bg"], "#13263a");
  const tune = (colors, name) => data("tune_color_scheme", { schemeId: scheme.id, colors, ...(name ? { name } : {}) });
  await tune({ "panel-bg": "#264457" });
  await tune({ "panel-muted": "#b8c9d4" });
  const refined = await tune({ accent: null });
  assert.equal(refined.id, scheme.id);
  assert.equal(refined.name, scheme.name);
  assert.equal(refined.base, scheme.base);
  assert.deepEqual(refined.colors, { "panel-bg": "#264457", "panel-muted": "#b8c9d4" });
  const copy = await tune({ "panel-muted": null }, "MCP copy");
  assert.notEqual(copy.id, scheme.id);
  assert.equal(copy.base, scheme.base);
  assert.deepEqual(copy.colors, { "panel-bg": "#264457" });
  const based = await data("tune_color_scheme", { schemeId: "light", colors: { "panel-bg": "#eef1f7" }, name: "MCP light copy" });
  assert.equal(based.base, "light");
  const saved = await data("list_appearance_schemes");
  for (const invalid of [
    { schemeId: "missing-scheme", colors: {} },
    { schemeId: "dark", colors: {} },
    { schemeId: scheme.id, colors: { "panel-bg": "#ffffff", unknown: "#000000" } },
    { schemeId: scheme.id, colors: { "panel-bg": "none" } },
    { schemeId: scheme.id, colors: {}, name: "mcp copy" },
  ]) {
    const result = await call("tune_color_scheme", invalid);
    assert.ok(result.error || result.result.isError);
  }
  assert.deepEqual(await data("list_appearance_schemes"), saved);
  await writeFile(join(target, "keep.txt"), "not touched");
  await testMcpCollection({ page, root, tools, data, call });
  const controls = await serverDialog();
  await controls.getByRole("checkbox", { name: "Start server automatically", exact: true }).click();
  await controls.getByRole("checkbox", { name: "Start server automatically", exact: true, checked: true }).waitFor();
  await button(controls, "Stop server").click();
  await button(controls, "Start server").waitFor();
  const originalConfiguration = configuration;
  await assert.rejects(() => http("initialize"));
  const occupied = createServer();
  await new Promise((resolve, reject) => {
    occupied.once("error", reject);
    occupied.listen(Number(new URL(configuration.url).port), "127.0.0.1", resolve);
  });
  try {
    await button(controls, "Start server").click();
    await controls.getByRole("alert").filter({ hasText: "The saved MCP port is in use by another application." }).waitFor();
  } finally {
    await new Promise((resolve) => occupied.close(resolve));
  }
  await button(controls, "Start server").click();
  const reused = JSON.parse(await controls.getByLabel("MCP connection configuration").inputValue());
  assert.equal(reused.url, configuration.url);
  assert.ok(reused.headers.Authorization === configuration.headers.Authorization);
  await button(controls, "Stop server").click();
  await button(controls, "Start server").waitFor();
  await button(controls, "Close").click();
  await page.evaluate(async (schemeId) => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const { preferences } = await invoke("read_windows_settings");
    await invoke("save_windows_preferences", { onlyIfMissing: false, preferences: { ...preferences,
      activeScheme: schemeId, systemDarkScheme: "custom:" + schemeId,
      schemes: preferences.schemes.map((scheme) => scheme.id === schemeId ? { ...scheme, fonts: { ui: { size: 17 } } } : scheme),
    } });
  }, scheme.id);
  await exitDesktop(page);
  page = await startDesktop();
  await page.waitForFunction(async () => {
    const status = await window.__TAURI_INTERNALS__.invoke("mcp_connection");
    return Boolean(status.connection);
  });
  assert.equal((await http("initialize")).status, 200);
  await pickSource(await openSourcePicker(page, "left"), "Collections");
  await reviewCollection(page, "left").waitFor();
  const optionsWindow = await openOptionsWindow(page);
  const options = optionsWindow.getByRole("dialog", { name: "Options", exact: true });
  if (!await options.getByRole("button", { name: "Window", exact: true }).isVisible()) {
    await options.getByRole("button", { name: "Appearance", exact: true }).click();
  }
  await options.getByRole("button", { name: "Window", exact: true }).click();
  const selector = options.getByLabel("Color scheme", { exact: true });
  await selector.getByRole("option", { name: "MCP smoke scheme", exact: true }).waitFor({ state: "attached" });
  assert.equal(await selector.locator("option:checked").textContent(), "MCP smoke scheme");
  await closeToolWindow(optionsWindow);
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue("--panel-bg") === "#264457");
  const restarted = await serverDialog();
  await button(restarted, "Reset access token").click();
  await restarted.getByRole("status").filter({ hasText: "Copy the new configuration" }).waitFor();
  configuration = JSON.parse(await restarted.getByLabel("MCP connection configuration").inputValue());
  assert.equal(configuration.url, originalConfiguration.url);
  assert.ok(configuration.headers.Authorization !== originalConfiguration.headers.Authorization);
  assert.equal((await http("initialize", {}, originalConfiguration.headers)).status, 401);
  await button(restarted, "Close").click();
  const active = await tune({ "panel-bg": "#24445c" });
  assert.equal(active.fonts.ui.size, 17);
  const fontCopy = await tune({ "panel-bg": "#19436b" }, "MCP font copy");
  assert.deepEqual(fontCopy.fonts, active.fonts);
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue("--panel-bg") === "#24445c");
  const final = await page.evaluate(async () => (await window.__TAURI_INTERNALS__.invoke("read_windows_settings")).preferences);
  assert.equal(final.activeScheme, scheme.id);
  assert.equal(final.systemDarkScheme, "custom:" + scheme.id);
  const finalControls = await serverDialog();
  await finalControls.getByRole("checkbox", { name: "Start server automatically", exact: true }).click();
  await finalControls.getByRole("checkbox", { name: "Start server automatically", exact: true, checked: false }).waitFor();
  await button(finalControls, "Stop server").click();
  await button(finalControls, "Start server").waitFor();
  await button(finalControls, "Close").click();
  const setFixtureLanguage = (language) => page.evaluate(async (language) => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const { preferences } = await invoke("read_windows_settings");
    await invoke("save_windows_preferences", { onlyIfMissing: false, preferences: { ...preferences, language } });
  }, language);
  await setFixtureLanguage("uk");
  await exitDesktop(page);
  page = await startDesktop();
  await page.locator('html[lang="uk"]').waitFor();
  assert.equal(await page.evaluate(async () => (await window.__TAURI_INTERNALS__.invoke("mcp_connection")).connection === null), true);
  const localizedConnection = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("start_mcp"));
  const rotatedConfiguration = configuration;
  configuration = { url: localizedConnection.endpoint, headers: { Authorization: "Bearer " + localizedConnection.token } };
  assert.equal(configuration.url, rotatedConfiguration.url);
  assert.ok(configuration.headers.Authorization === rotatedConfiguration.headers.Authorization);
  const localized = { label: "Показувати приховані файли", path: ["Налаштування", "Основні файлові панелі"] };
  assert.deepEqual((await data("search_settings", { query: "ПриХовані файли" })).matches[0], localized);
  assert.deepEqual((await data("search_settings", { query: "HIDDEN FILES" })).matches[0], localized);
  await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("stop_mcp"));
  await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("clear_mcp_fixture"));
  await setFixtureLanguage("en");
  await exitDesktop(page);
  page = await startDesktop();
  // The next desktop scenarios start from local folders, even when Collections is restored.
  for (const side of ["left", "right"]) await pickSource(await openSourcePicker(page, side), "Home");
  console.log("Verified local MCP connection, file and remote operations, approval, refusal, unavailable confirmation, and saved color schemes.");
  return page;
}
