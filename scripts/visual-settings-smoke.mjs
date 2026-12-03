import assert from "node:assert/strict";
import { closeToolWindow, openOptionsWindow } from "./tool-window-smoke.mjs";

const bars = [".topbar", ".terminal-card[data-compact]:not([hidden])", ".actionbar-row"];
const otherSurfaces = [".statusbar", ".terminal-card[data-compact] .xterm", ".pane-heading", ".pane-footer"];
const barKeys = ["titlebar-bg", "command-strip-bg", "file-actions-bg"];
const overrides = ["#193752", "#3b221a", "#19412f"];
const rgb = (hex) => `rgb(${[1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16)).join(", ")})`;

export async function testVisualSettings({ page, startDesktop, exitDesktop }) {
  const start = () => page.evaluate(() => window.__TAURI_INTERNALS__.invoke("start_mcp"));
  let connection = await start();
  let request = 0;
  async function rpc(method, params) {
    const result = await fetch(connection.endpoint, { method: "POST",
      headers: { Authorization: `Bearer ${connection.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++request, method, params }),
    });
    return result.json();
  }
  const call = (name, args) => rpc("tools/call", { name, arguments: args ?? {} });
  async function data(name, args) {
    const response = await call(name, args);
    assert.equal(response.error, undefined, name);
    assert.equal(response.result.isError, undefined, response.result.content[0].text);
    return JSON.parse(response.result.content[0].text);
  }
  const list = async (prefix) => (await data("list_visual_settings", prefix ? { prefix } : {})).settings;
  const set = (changes) => data("set_visual_settings", { changes });
  const colors = (selectors) => page.evaluate((selectors) => selectors.map((selector) => {
    const element = document.querySelector(selector);
    return element && getComputedStyle(element).backgroundColor;
  }), selectors);
  const stored = () => page.evaluate(async () => (await window.__TAURI_INTERNALS__.invoke("read_windows_settings")).preferences);
  const shown = await rpc("tools/list");
  assert.equal(shown.result.tools.find(({ name }) => name === "list_visual_settings").annotations.readOnlyHint, true);
  assert.equal(shown.result.tools.find(({ name }) => name === "set_visual_settings").annotations.readOnlyHint, false);

  const initial = new Map((await list()).map((setting) => [setting.id, setting]));
  const scheme = await data("create_color_scheme", { name: "Visual settings fixture", base: "dark", colors: {} });
  const prefix = `schemes.${scheme.id}.`;
  const catalog = await list();
  const byId = new Map(catalog.map((setting) => [setting.id, setting]));
  const ids = ["colorScheme", "systemLightScheme", "systemDarkScheme", "keepCurrentFonts", "mainMenuAlignment", "showMainMenu", "showTitlebarScheme",
    "showStatusBar", "hideActionButtonIcons", "layout", "actionButtonWidth", "hidden", "selectedPanelModes", "sortSettings.groups", "panelModes.full",
    "gitStatusColors.enabled", "gitStatusColors.colors.M", "viewerContentWidth", "viewerMarkdownContentWidth", "textTabWidth", "showTextWhitespace",
    "mermaidScale", "viewFontSizes.hex", prefix + "fonts.ui.family", prefix + "fileTypes", prefix + "colors.main-toolbar-icon", prefix + "colors.drive-place-hover",
    ...barKeys.map((key) => prefix + "colors." + key)];
  for (const id of ids) assert.ok(byId.get(id)?.schema && byId.get(id).path[0] === "Options", id);

  for (const label of ["Main title bar background", "Main toolbar icon color", "Compact terminal strip background", "File actions bar background"]) {
    assert.ok((await data("search_settings", { query: label })).matches.some((match) => match.path.join("/") === "Options/Appearance/Window"));
  }
  assert.ok((await data("search_settings", { query: "Drive and place button hover color" })).matches
    .some((match) => match.path.join("/") === "Options/Appearance/Panels"));
  await set({ colorScheme: `custom:${scheme.id}`, layout: "standard", showStatusBar: true });
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark" && document.querySelector(".app").dataset.layout === "standard");
  const originalBars = await colors(bars);
  const originalOther = await colors(otherSurfaces);
  assert.ok(originalOther.every((value) => typeof value === "string"));
  await data("tune_color_scheme", { schemeId: scheme.id, colors: Object.fromEntries(barKeys.map((key, index) => [key, overrides[index]])) });

  for (const layout of ["standard", "twin", "classic"]) {
    await set({ layout });
    await page.waitForFunction(({ layout, bars, colors }) => document.querySelector(".app").dataset.layout === layout &&
      bars.every((selector, index) => getComputedStyle(document.querySelector(selector)).backgroundColor === colors[index]),
    { layout, bars, colors: overrides.map(rgb) });
    assert.deepEqual(await colors(otherSurfaces), originalOther);
    await page.getByRole("button", { name: "Toggle terminal", exact: true }).waitFor();
    await page.getByRole("navigation", { name: "File actions" }).waitFor();
  }

  const optionsWindow = await openOptionsWindow(page);
  const options = optionsWindow.getByRole("dialog", { name: "Options", exact: true });
  await options.getByRole("button", { name: "Main File Panels", exact: true }).click();
  const checkbox = options.getByRole("checkbox", { name: "Hide action button icons" });
  await checkbox.waitFor();
  const fonts = prefix + "fonts.ui.size";
  const textGroup = byId.get(prefix + "fileTypes").schema.default.find((group) => group.id === "file-text");
  const changes = { layout: "twin", hideActionButtonIcons: true, showStatusBar: false,
    systemDarkScheme: `custom:${scheme.id}`, [prefix + "colors.titlebar-bg"]: null,
    [prefix + "colors.main-toolbar-icon"]: "#baff35", [prefix + "colors.drive-place-hover"]: "#c2f95b", [fonts]: 17,
    [prefix + "fileTypes"]: [{ ...textGroup, color: "#aabbcc" }], "gitStatusColors.enabled": true,
    "gitStatusColors.colors.M": "#c0a040", viewerContentWidth: 900, showTextWhitespace: true };
  await set(changes);
  await optionsWindow.waitForFunction(() => [...document.querySelectorAll("label")].some((label) =>
    label.textContent.includes("Hide action button icons") && label.querySelector("input")?.checked));
  await closeToolWindow(optionsWindow);
  await page.waitForFunction(({ bars, colors }) =>
    bars.every((selector, index) => getComputedStyle(document.querySelector(selector)).backgroundColor === colors[index]) &&
    document.querySelector(".app").dataset.statusBar === "hidden",
  { bars, colors: [originalBars[0], rgb(overrides[1]), rgb(overrides[2])] });
  assert.equal(await page.locator(".actionbar button[data-command] svg").count(), 0);
  const full = byId.get("panelModes.full").value;
  const columns = { ...full, list: [{ field: "name", width: "0" }, { field: "size", width: "14" }] };
  await set({ "panelModes.full": columns });
  await set({ "viewFontSizes.hex": 19 });
  const saved = await stored();
  assert.equal(saved.viewFontSizes.hex, 19);
  assert.deepEqual(saved.panelModes.full.list, columns.list);
  for (const invalid of [{ layout: "missing" }, { provider: "server" }, { "panelModes.full": { ...columns, list: [{ field: "size", width: "101%" }] } },
    { [fonts]: "17" }, { viewerContentWidth: 19 }, { [prefix + "colors.command-strip-bg"]: "url(file:///invalid)" }]) {
    const response = await call("set_visual_settings", { changes: { showStatusBar: true, ...invalid } });
    assert.ok(response.error || response.result.isError, JSON.stringify(invalid));
  }
  assert.deepEqual(await stored(), saved);

  await exitDesktop(page);
  page = await startDesktop();
  connection = await start();
  const restarted = new Map((await list()).map((setting) => [setting.id, setting.value]));
  for (const [key, value] of Object.entries(changes)) assert.deepEqual(restarted.get(key), value, key);
  assert.equal(restarted.get("viewFontSizes.hex"), 19);
  assert.deepEqual(restarted.get("panelModes.full"), columns);
  const restore = Object.fromEntries([...Object.keys(changes), "viewFontSizes.hex", "panelModes.full"].filter((id) => initial.has(id))
    .map((id) => [id, initial.get(id).value]));
  await set(restore);
  await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("stop_mcp"));
  console.log("Verified live and persisted MCP visual settings, independent bars, Options synchronization, and atomic validation.");
  return page;
}
