import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { testDocumentHeaders } from "./appearance-picker-smoke.mjs";
import { openMainMenu } from "./menu-header-smoke.mjs";
import { openSourcePicker, pickSource } from "./pane-source-smoke-helpers.mjs";
import { installTerminalOutputFixture } from "./terminal-smoke-helpers.mjs";

async function checkDropdown(page, select) {
  if (!await page.evaluate(() => CSS.supports("appearance: base-select") && CSS.supports("selector(select::picker(select))"))) return;
  await select.click();
  const chosen = select.locator("option:checked");
  const other = select.locator("option:not(:checked):enabled").first();
  await chosen.waitFor();
  await page.mouse.move(2, 2);
  const style = (option) => option.evaluate((row) => {
    const css = getComputedStyle(row);
    const probe = document.createElement("span");
    probe.style.color = css.getPropertyValue("--accent");
    document.body.append(probe);
    const accent = getComputedStyle(probe).color;
    probe.remove();
    return { bg: css.backgroundColor, weight: css.fontWeight, outline: css.outlineStyle === "none" ? "none" : css.outlineWidth,
      mark: getComputedStyle(row, "::checkmark").color, accent };
  });
  const initial = await style(chosen);
  assert.equal(initial.bg, (await style(other)).bg);
  assert.equal(initial.weight, "400");
  assert.equal(initial.outline, "none");
  assert.equal(initial.mark, initial.accent);
  await chosen.hover();
  assert.notEqual((await style(chosen)).bg, initial.bg);
  await other.hover();
  assert.equal((await style(chosen)).bg, initial.bg);
  await page.mouse.move(2, 2);
  await page.keyboard.press(await chosen.evaluate(row => row.index === 0) ? "End" : "Home");
  const focused = select.locator("option:focus-visible");
  await focused.waitFor();
  assert.equal((await style(focused)).outline, "1px");
  assert.equal((await style(chosen)).outline, "none");
  await page.keyboard.press("Escape");
  await chosen.waitFor({ state: "hidden" });
}

const legacy = {
  id: "legacy", base: "light", name: "Legacy light",
  colors: { "viewer-bg": "#ddeeff", "text-bg": "#f0ede8", accent: "#416083", "panel-selection": "#591d70" },
  fonts: { viewer: { size: 16 }, terminal: { size: 17 } },
};

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 770 }, colorScheme: "light" });
  page.setDefaultTimeout(8000);
  await page.route("http://dirlume.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
  });
  await installTerminalOutputFixture(page);
  await page.addInitScript((legacy) => {
    const key = "dirlume.preferences.v1";
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({
      theme: "system", systemLightScheme: "custom:legacy", systemDarkScheme: "dark", schemes: [legacy],
      viewFontSizes: { viewer: 27, editor: 25, markdown: 26 },
    }));
    const path = /Windows/i.test(navigator.userAgent) ? "C:\\fixture" : "/fixture";
    const files = {
      "sample.rs": "fn main() { let value = 42; }",
      "other.rs": "fn main() { let value = 117; }",
      "guide.md": "# View settings\n\n[Home](https://example.com)",
      "large.txt": "Expected the paged reader to open this file.",
    };
    const entries = Object.keys(files).map((name) => ({ name, directory: false, link: false, hidden: false, size: files[name].length, modified: null }));
    const pages = ["Beginning\r\n", "Middle\r\n", "End\r\n"];
    const info = { id: 71, encoding: "utf8", length: 9 * 1024 * 1024, pageCount: pages.length };
    const edits = new Map();
    window.openedTerminals = [];
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (command, args) => {
        if (command === "locations" || command === "user_folders") return [{ label: "Home", userFolder: true, path }];
        if (command === "list_directory") return { path, parent: null, entries, omitted: 0 };
        if (command === "file_icons") return args.items.map(() => null);
        if (command === "open_local_text_pages") return args.name === "large.txt" ? info : null;
        if (command === "open_ssh_text_pages") return args.id === 17 && args.segments.at(-1) === "large.txt" ? info : null;
        if (command === "read_text_window") return pages.slice(args.start, args.start + args.count).map((text, offset) => {
          const index = args.start + offset;
          return { text: edits.get(index) ?? text, firstLine: index + 1,
            original: { start: index * 131072, end: (index + 1) * 131072 } };
        });
        if (command === "find_text_in_pages") {
          for (let index = args.from.page; index < pages.length; index++) {
            const offset = pages[index].toLowerCase().indexOf(args.query.toLowerCase(), index === args.from.page ? args.from.offset : 0);
            if (offset >= 0) return { from: { page: index, offset }, to: { page: index, offset: offset + args.query.length } };
          }
          return null;
        }
        if (command === "edit_text_page") {
          edits.set(args.index, args.text);
          return true;
        }
        if (command === "save_text_pages") {
          for (const [index, text] of edits) pages[index] = text;
          edits.clear();
          return info;
        }
        if (command === "close_text_pages") { edits.clear(); return null; }
        if (command === "read_text") return { text: files[args.name], encoding: "utf8" };
        if (command === "read_bytes") return { length: files[args.name].length, data: [...new TextEncoder().encode(files[args.name])] };
        if (command === "installed_fonts") return ["Fixture Sans"];
        if (command === "ftp_profiles") return [{ id: "ftp", label: "FTP fixture", host: "fixture", port: 21 }];
        if (command === "connect_ftp" || command === "list_ftp") return { id: 19, address: "fixture", origin: "ftp://fixture",
          segments: [], listing: { entries, omitted: 0 } };
        if (command === "ssh_profiles") return [{ id: "ssh", label: "SSH fixture", host: "fixture", port: 22 }];
        if (command === "connect_ssh") return { kind: "connected", id: 17, address: "fixture", origin: "sftp://fixture",
          segments: ["home"], listing: { entries, omitted: 0, elevated: false } };
        if (command === "open_terminal") {
          window.openedTerminals.push(args.request);
          window.terminalOutputFixture.open(args.request, args.output);
          return false;
        }
        if (command === "read_ssh_terminal") return window.terminalOutputFixture.read(args.id);
        if (command === "close_terminal") return window.terminalOutputFixture.close(args.id);
        return null;
      },
    };
  }, legacy);
  await page.goto("http://dirlume.test/");
  const left = page.getByRole("listbox", { name: "left files", exact: true });
  const right = page.getByRole("listbox", { name: "right files", exact: true });
  const file = (pane, name) => pane.getByRole("option", { name: new RegExp("^" + name.replace(".", "\\.")) });
  const documentWindow = page.locator(".text-window:not([hidden])");
  const showDocument = async (name, key) => { await file(left, name).click(); await left.press(key); };
  const closeDocument = () => documentWindow.getByRole("button", { name: "Close document", exact: true }).click();
  const compactTerminal = page.locator(".terminal-card[data-compact]:not([hidden])");
  const command = compactTerminal.locator(".xterm-rows");
  const options = page.getByRole("dialog", { name: "Options", exact: true });
  const exactButton = (scope, name) => scope.getByRole("button", { name, exact: true });
  const openOptions = () => exactButton(page, "Options").click();
  const openPage = (name) => exactButton(options, name).click();
  const field = (name) => options.getByLabel(name + " hex", { exact: true });
  const font = (name) => options.getByRole("spinbutton", { name: name + " font size", exact: true });
  const done = () => exactButton(options, "Done").click();
  const style = (element, name, pseudo) => element.evaluate((node, [name, pseudo]) => getComputedStyle(node, pseudo).getPropertyValue(name), [name, pseudo]);
  const preferences = () => page.evaluate(() => JSON.parse(localStorage.getItem("dirlume.preferences.v1")));
  const waitForTerminalStyle = (element, color) => page.waitForFunction(({ css, color }) =>
    [...document.querySelectorAll(css + " style")].some((node) => node.textContent.includes(color)),
  { css: element, color });
  const documentShortcuts = documentWindow.locator(".document-shortcuts");
  const invokeDocumentMenu = async (group, action) => {
    const menu = documentWindow.getByRole("menubar", { name: "Document menu" });
    await menu.getByRole("menuitem", { name: group, exact: true }).press("ArrowDown");
    const item = menu.getByRole("menu", { name: group, exact: true }).getByRole("menuitem", { name: action });
    await item.press("Enter");
  };
  const verifyReadingArea = async (surface) => {
    assert.equal(await documentShortcuts.count(), 0);
    const bottom = await surface.evaluate((node) => node.closest(".text-window").getBoundingClientRect().bottom -
      node.getBoundingClientRect().bottom - parseFloat(getComputedStyle(node).marginBottom));
    assert.ok(bottom <= 2, "The Viewer reading area should fill the space below the toolbar");
  };

  await showDocument("sample.rs", "F3");
  const viewerActions = documentWindow.getByRole("group", { name: "Viewer toolbar", exact: true });
  const viewerOptions = exactButton(documentWindow, "Viewer options");
  const toolbarSetting = options.getByRole("checkbox", { name: "Show Viewer toolbar", exact: true });
  for (const [colorScheme, width] of [["light", 1100], ["dark", 425]]) {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width, height: 670 });
    await viewerActions.waitFor();
    for (const name of ["Search", "Hex", "File bookmarks"]) await exactButton(viewerActions, name).waitFor();
    assert.equal(await viewerActions.getByRole("button", { name: /^Encoding/ }).count(), 0);
    const encoding = exactButton(documentWindow, "Encoding · UTF-8");
    await encoding.waitFor();
    assert.equal(await encoding.textContent(), "UTF-8");
    assert.equal(await style(viewerActions, "border-top-style"), "solid");
    assert.ok(await viewerActions.evaluate((group) => {
      const bounds = group.getBoundingClientRect();
      return bounds.right <= innerWidth && [...group.querySelectorAll("button")].every((button) =>
        button.getBoundingClientRect().right <= bounds.right && button.getBoundingClientRect().left >= bounds.left &&
        getComputedStyle(button).borderTopColor === "rgba(0, 0, 0, 0)");
    }));
    await exactButton(viewerActions, "Search").press("Tab");
    assert.ok(await exactButton(viewerActions, "Hex").evaluate((button) => button.matches(":focus-visible")));
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1100, height: 770 });
  await viewerOptions.click();
  assert.equal(await toolbarSetting.isChecked(), true);
  await toolbarSetting.uncheck();
  await done();
  await viewerActions.waitFor({ state: "hidden" });
  assert.equal(await documentWindow.locator(".text-toolbar:visible").count(), 0);
  await exactButton(documentWindow, "Encoding · UTF-8").waitFor();
  await invokeDocumentMenu("Navigate", "Search");
  await documentWindow.getByRole("searchbox", { name: "Search text" }).waitFor();
  await exactButton(documentWindow, "Close search").click();
  await invokeDocumentMenu("Navigate", "Encoding");
  const encodingDialog = page.getByRole("dialog", { name: "Encoding", exact: true });
  await exactButton(encodingDialog, "Cancel").click();
  await invokeDocumentMenu("Navigate", "File bookmarks");
  await exactButton(page.getByRole("dialog", { name: "File bookmarks", exact: true }), "Close").last().click();
  await invokeDocumentMenu("Navigate", "Hex");
  await documentWindow.locator(".hex-view").waitFor();
  await documentWindow.press("F4");
  await documentWindow.locator(".hex-view").waitFor({ state: "hidden" });
  await page.reload();
  await documentWindow.waitFor();
  assert.equal((await preferences()).showViewerToolbar, false);
  assert.equal(await viewerActions.count(), 0);
  await closeDocument();

  await showDocument("large.txt", "F3");
  const largeSurface = documentWindow.locator(".cm-content");
  await largeSurface.getByText("Beginning", { exact: true }).waitFor();
  await largeSurface.getByText("Middle", { exact: true }).waitFor();
  assert.equal(await viewerActions.count(), 0);
  await exactButton(documentWindow, "Encoding · UTF-8").click();
  await exactButton(encodingDialog, "Cancel").click();
  await invokeDocumentMenu("Navigate", "Search");
  await documentWindow.getByRole("searchbox", { name: "Search text" }).waitFor();
  await exactButton(documentWindow, "Close search").click();
  await invokeDocumentMenu("Navigate", "Encoding");
  await exactButton(encodingDialog, "Cancel").click();
  await exactButton(documentWindow, "Options").click();
  await toolbarSetting.check();
  await done();
  await viewerActions.waitFor();
  console.log("Verified the shared Viewer toolbar, persistent visibility, keyboard focus, and menu access in whole-file and paged text.");
  const mount = documentWindow.locator(".cm-scroller");
  const key = await page.evaluate(() => navigator.userAgent.includes("Macintosh")) ? "Meta" : "Control";
  await mount.press(`${key}+f`);
  const query = documentWindow.getByRole("searchbox", { name: "Search text" });
  await query.fill("middle");
  await query.press("Enter");
  await documentWindow.locator(".cm-selectionBackground").first().waitFor();
  await exactButton(documentWindow, "Close search").click();
  await mount.press(key === "Control" ? "Control+End" : "Meta+ArrowDown");
  await largeSurface.getByText("End", { exact: true }).waitFor();
  await closeDocument();
  await showDocument("large.txt", "F4");
  await largeSurface.getByText("Beginning", { exact: true }).waitFor();
  await largeSurface.press("Home");
  await page.keyboard.insertText("Edited ");
  await largeSurface.press(key === "Control" ? "Control+End" : "Meta+ArrowDown");
  await largeSurface.getByText("End", { exact: true }).waitFor();
  await largeSurface.getByText("End", { exact: true }).click();
  await largeSurface.press("Home");
  await page.keyboard.insertText("Edited ");
  const largeId = await documentWindow.evaluate((surface) => surface.closest("[data-document-id]").dataset.documentId);
  await largeSurface.press("F6");
  await largeSurface.and(page.locator('[contenteditable="false"]')).waitFor();
  await largeSurface.getByText("Edited End", { exact: true }).waitFor();
  assert.equal(await documentWindow.evaluate((surface) => surface.closest("[data-document-id]").dataset.documentId), largeId);
  await mount.press("F6");
  await largeSurface.and(page.locator('[contenteditable="true"]')).waitFor();
  await exactButton(documentWindow, "Save").click();
  await largeSurface.getByText("Edited End", { exact: true }).waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll(".text-window button")].some((button) =>
    button.textContent === "Save" && button.disabled));
  await closeDocument();
  await showDocument("large.txt", "F3");
  await largeSurface.getByText("Edited Beginning", { exact: true }).waitFor();
  await largeSurface.getByText("Edited End", { exact: true }).waitFor();
  await closeDocument();
  console.log("Verified continuous text, search, same-tab F6 switching, edits in both ends of a large document, and reopening.");

  await showDocument("guide.md", "F3");
  const markdown = documentWindow.locator(".markdown");
  assert.equal(await style(markdown, "background-color"), "rgb(221, 238, 255)");
  assert.equal(await style(markdown, "font-size"), "26px");
  await verifyReadingArea(markdown);
  await page.setViewportSize({ width: 1100, height: 420 });
  await verifyReadingArea(markdown);
  const toolbarSearch = exactButton(documentWindow, "Search");
  await toolbarSearch.click();
  await documentWindow.locator(".markdown-search").waitFor({ state: "visible" });
  await exactButton(documentWindow, "Close search").click();
  await documentWindow.locator(".markdown-search").waitFor({ state: "hidden" });
  await invokeDocumentMenu("Navigate", "Search");
  await documentWindow.locator(".markdown-search").waitFor({ state: "visible" });
  await exactButton(documentWindow, "Source").click();
  await verifyReadingArea(documentWindow.locator(".source-surface:not([hidden])"));
  await invokeDocumentMenu("Navigate", "Hex");
  await verifyReadingArea(documentWindow.locator(".hex-view"));
  await invokeDocumentMenu("Navigate", "Hex");
  const documentId = await documentWindow.evaluate((surface) => surface.closest("[data-document-id]").dataset.documentId);
  await invokeDocumentMenu("File", "Open in Editor");
  await documentShortcuts.getByRole("button", { name: /Save/ }).waitFor({ state: "visible" });
  await invokeDocumentMenu("File", "Open in Viewer");
  await verifyReadingArea(markdown);
  assert.equal(await documentWindow.evaluate((surface) => surface.closest("[data-document-id]").dataset.documentId), documentId);
  await invokeDocumentMenu("File", "Close");
  await page.setViewportSize({ width: 1100, height: 770 });
  await showDocument("sample.rs", "F3");
  await documentWindow.getByRole("button", { name: "Hex", exact: true }).click();
  assert.equal(await style(documentWindow.locator(".hex-view"), "font-size"), "27px");
  await closeDocument();
  assert.equal(await style(command, "font-size"), "17px");
  await left.press("F12");
  await waitForTerminalStyle(".terminal-card:not([hidden])", "#416083");
  await waitForTerminalStyle(".terminal-card:not([hidden])", "#591d70");

  await openOptions();
  await openPage("Viewer");
  await field("Viewer text background").fill("#122639");
  assert.ok(await exactButton(options, "Apply").isEnabled());
  assert.notEqual(await style(exactButton(options, "Apply"), "box-shadow"), "none");
  await field("Hex Viewer background").fill("#293257");
  await field("Markdown background").fill("#f1e8db");
  await field("Markdown links").fill("#1b5063");
  await font("Viewer").fill("19");
  await font("Hex Viewer").fill("20");
  await font("Markdown preview").fill("21");
  await options.getByRole("combobox", { name: "Markdown preview font family", exact: true }).fill("Missing Dirlume Font");
  await options.getByText("Unavailable. Using System font.", { exact: true }).waitFor();
  await openPage("Editor");
  await field("Editor background").fill("#192232");
  await field("Editor caret").fill("#e79d67");
  await field("Editor active line").fill("#293646");
  await field("Editor selection").fill("#fae493");
  await field("Syntax keywords").fill("#ffae72");
  await font("Editor").fill("22");
  const search = options.getByRole("searchbox", { name: "Search settings" });
  await search.fill("Terminal cursor");
  await search.press("Enter");
  await options.getByRole("heading", { name: "Terminal", exact: true }).waitFor();
  await field("Terminal cursor").fill("#123456");
  await field("Terminal selection").fill("#345678");
  await field("Terminal background").fill("#dee4ed");
  await font("Terminal").fill("23");
  await font("Compact terminal").fill("24");
  await field("Compact terminal background").fill("#edf3fc");
  await search.fill("Compare files added lines");
  await search.press("Enter");
  await options.getByRole("heading", { name: "Diff", exact: true }).waitFor();
  const previewDiff = options.locator(".preview-frame .comparison");
  const layout = options.getByLabel("Layout", { exact: true });
  await layout.selectOption("unified");
  assert.equal(await previewDiff.getAttribute("data-layout"), "unified");
  assert.ok(await options.getByLabel("Show change connectors").isDisabled());
  await layout.selectOption("side-by-side");
  await options.getByLabel("Collapse unchanged sections").check();
  await previewDiff.locator(".diff-unchanged").waitFor();
  await options.getByLabel("Wrap long lines").uncheck();
  assert.equal(await previewDiff.getAttribute("data-wrap"), "false");
  assert.equal(await page.evaluate(() => localStorage.getItem("dirlume.compare-wrap")), null);
  await font("Compare files").fill("15");
  await field("Compare files background").fill("#263949");
  await field("Compare files added lines").fill("#185533");
  await field("Compare files removed lines").fill("#943323");
  await search.fill("");
  await done();

  await waitForTerminalStyle(".terminal-card:not([hidden])", "#123456");
  await waitForTerminalStyle(".terminal-card:not([hidden])", "#345678");
  assert.equal(await page.evaluate(() => window.openedTerminals.length), 1);
  assert.equal(await style(page.locator("html"), "--panel-selection"), "#591d70");
  const terminal = page.getByRole("region", { name: "Terminal", exact: true });
  assert.equal(await style(terminal.locator(".xterm-rows"), "font-size"), "23px");
  await left.press("F12");
  await waitForTerminalStyle(".terminal-card[data-compact]:not([hidden])", "#edf3fc");
  assert.equal(await style(command, "font-size"), "24px");

  await showDocument("sample.rs", "F3");
  const code = documentWindow.locator(".code-surface");
  assert.equal(await style(code, "background-color"), "rgb(18, 38, 57)");
  assert.equal(await style(code, "font-size"), "19px");
  await documentWindow.getByRole("button", { name: "Hex", exact: true }).click();
  const hex = documentWindow.locator(".hex-view");
  assert.equal(await style(hex, "background-color"), "rgb(41, 50, 87)");
  assert.equal(await style(hex, "font-size"), "20px");
  await closeDocument();
  await showDocument("sample.rs", "F4");
  assert.equal(await style(code, "background-color"), "rgb(25, 34, 50)");
  assert.equal(await style(code, "font-size"), "22px");
  assert.equal(await style(code.locator(".cm-content"), "caret-color"), "rgb(231, 157, 103)");
  assert.equal(await style(code.locator(".cm-activeLine").first(), "background-color"), "rgb(41, 54, 70)");
  assert.equal(await style(code.locator(".cm-line").first(), "background-color", "::selection"), "rgb(250, 228, 147)");
  assert.equal(await style(code.locator(".syntax-keyword").first(), "color"), "rgb(255, 174, 114)");
  await closeDocument();
  await showDocument("guide.md", "F3");
  assert.equal(await style(markdown, "background-color"), "rgb(241, 232, 219)");
  assert.equal(await style(markdown, "font-size"), "21px");
  assert.equal(await style(markdown.getByRole("link", { name: "Home", exact: true }), "color"), "rgb(27, 80, 99)");
  await closeDocument();
  await file(left, "sample.rs").click();
  await file(right, "other.rs").click();
  await exactButton(page.getByRole("navigation", { name: "File actions", exact: true }), "Compare").click();
  const compare = page.getByRole("dialog", { name: "Compare files", exact: true });
  const differences = compare.getByLabel("File differences", { exact: true });
  assert.equal(await differences.getAttribute("data-wrap"), "false");
  await exactButton(compare, "Options").click();
  await compare.getByLabel("Wrap long lines").check();
  assert.equal(await differences.getAttribute("data-wrap"), "true");
  assert.equal(await page.evaluate(() => localStorage.getItem("dirlume.compare-wrap")), "true");
  await page.keyboard.press("Escape");
  assert.equal(await style(differences, "background-color"), "rgb(38, 57, 73)");
  assert.equal(await style(differences, "font-size"), "15px");
  assert.equal(await style(differences.locator(".diff-row .added").first(), "background-color"), "rgb(24, 85, 51)");
  await page.keyboard.press("Escape");
  await compare.waitFor({ state: "hidden" });

  await right.press("Alt+F2");
  await exactButton(page.locator("#right-pane .location-popup"), "NetBox").click();
  await file(right, "SSH fixture").click();
  await right.press("Enter");
  await file(right, "sample.rs").waitFor();
  await right.press("F12");
  await page.getByRole("heading", { name: "SSH terminal", exact: true }).waitFor();
  await waitForTerminalStyle(".terminal-card:not([hidden])", "#123456");
  await openOptions();
  await openPage("Terminal");
  await exactButton(options, "Reset terminal cursor").click();
  await field("Terminal selection").fill("#456789");
  await done();
  await waitForTerminalStyle(".terminal-card:not([hidden])", "#416083");
  await waitForTerminalStyle(".terminal-card:not([hidden])", "#456789");
  assert.deepEqual((await page.evaluate(() => window.openedTerminals)).map((session) => session.ssh?.connection ?? null), [null, 17]);

  await openOptions();
  await openPage("Viewer");
  const hexZoom = font("Hexadecimal view");
  await hexZoom.fill("29");
  await font("Text viewer").fill("28");
  await options.getByRole("combobox", { name: "Viewer font family", exact: true }).fill("Fixture Sans");
  assert.equal(await hexZoom.inputValue(), "29");
  assert.equal(await font("Text viewer").inputValue(), "28");
  await font("Viewer").fill("18");
  assert.equal(await font("Text viewer").inputValue(), "18");
  assert.equal(await hexZoom.inputValue(), "29");
  await exactButton(options, "Reset markdown preview font family").click();
  assert.equal(await font("Markdown preview").inputValue(), "21");
  await done();
  assert.deepEqual((await preferences()).viewFontSizes, { hex: 29 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.locator('html[data-theme="dark"]').waitFor();
  assert.notEqual(await style(page.locator("html"), "--terminal-selection"), "#456789");
  await page.emulateMedia({ colorScheme: "light" });
  await page.locator('html[data-theme="light"]').waitFor();
  assert.equal(await style(page.locator("html"), "--terminal-selection"), "#456789");
  await page.reload();
  await page.locator('html[data-theme="light"]').waitFor();
  assert.equal(await style(page.locator("html"), "--terminal-selection"), "#456789");

  await showDocument("guide.md", "F3");
  const markdownColumn = markdown.locator(".markdown-content");
  await markdownColumn.waitFor();
  await exactButton(documentWindow, "Viewer options").click();
  const sharedWidth = options.getByRole("spinbutton", { name: "Max width (px)", exact: true });
  await sharedWidth.fill("620");
  await field("Outside reading area background").fill("#8d2878");
  const mode = options.getByRole("combobox", { name: "Markdown reading width" });
  assert.equal(await mode.inputValue(), "inherit");
  await exactButton(options, "Apply").click();
  assert.equal((await markdownColumn.boundingBox()).width, 620);
  await mode.selectOption("custom");
  await options.getByRole("spinbutton", { name: "Markdown max width (px)", exact: true }).fill("510");
  await done();
  assert.equal((await markdownColumn.boundingBox()).width, 510);
  assert.equal(await style(markdown, "background-color"), "rgb(141, 40, 120)");
  await page.setViewportSize({ width: 460, height: 670 });
  assert.ok((await markdownColumn.boundingBox()).width < 460);
  await page.setViewportSize({ width: 1100, height: 770 });
  await exactButton(documentWindow, "Source").click();
  const sourceViewport = code.locator(".cm-scroller");
  await sourceViewport.waitFor();
  const [viewBounds, sourceBounds] = await Promise.all([documentWindow.boundingBox(), sourceViewport.boundingBox()]);
  assert.ok(Math.abs(viewBounds.x + viewBounds.width - sourceBounds.x - sourceBounds.width) <= 2);
  assert.match(await style(sourceViewport, "background-size"), /620px/);
  await exactButton(documentWindow, "Preview").click();
  await exactButton(documentWindow, "Viewer options").click();
  await mode.selectOption("full");
  await done();
  assert.equal(await style(markdown, "background-image"), "none");
  assert.equal(await style(markdown, "background-color"), "rgb(241, 232, 219)");
  await page.reload();
  assert.equal((await preferences()).viewerMarkdownContentWidth, "full");
  assert.equal((await preferences()).schemes.find(({ id }) => id === legacy.id).colors["viewer-outside-bg"], "#8d2878");

  const typography = (scope) => scope.evaluate((element) => {
    const style = getComputedStyle(element);
    return Object.fromEntries([
      "--panel-font", "--panel-size", "--viewer-font", "--viewer-size", "--markdown-font", "--markdown-code-font",
      "--markdown-size", "--compare-editor-font", "--compare-editor-size", "--dialog-font", "--dialog-size",
      "--terminal-font", "--terminal-size", "--command-font",
    ].map((property) => [property, style.getPropertyValue(property).trim()]));
  });
  const root = page.locator("html");
  const originalFonts = await typography(root);
  const originalSettings = await preferences();
  await openOptions();
  await search.fill("Keep current fonts");
  await search.press("Enter");
  const keepFonts = options.getByRole("checkbox", { name: "Keep current fonts", exact: true });
  const scheme = options.getByRole("combobox", { name: "Color scheme", exact: true });
  assert.equal(await keepFonts.isChecked(), false);
  await keepFonts.check();
  await checkDropdown(page, scheme);
  await scheme.selectOption("lavender");
  const preview = options.locator(".preview-frame");
  assert.equal(await preview.getAttribute("data-theme"), "lavender");
  assert.deepEqual(await typography(preview), originalFonts);
  await options.getByRole("checkbox", { name: "Show color scheme switcher in the title bar", exact: true }).check();
  await exactButton(options, "Apply").click();
  await page.locator('html[data-theme="lavender"]').waitFor();
  assert.deepEqual(await typography(root), originalFonts);
  await done();
  const titlebar = page.locator(".topbar-scheme");
  await checkDropdown(page, titlebar);
  await titlebar.selectOption("midnight");
  await page.locator('html[data-theme="midnight"]').waitFor();
  await checkDropdown(page, titlebar);
  assert.deepEqual(await typography(root), originalFonts);
  await exactButton(page, "Switch to favorite light scheme").click();
  await page.locator('html[data-theme="light"]').waitFor();
  assert.deepEqual(await typography(root), originalFonts);
  await titlebar.selectOption("system");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.locator('html[data-theme="dark"]').waitFor();
  assert.deepEqual(await typography(root), originalFonts);
  await page.reload();
  await page.locator('html[data-theme="dark"]').waitFor();
  assert.deepEqual(await typography(root), originalFonts);
  assert.deepEqual((await preferences()).viewFontSizes, originalSettings.viewFontSizes);
  assert.deepEqual((await preferences()).schemes, originalSettings.schemes);

  await openOptions();
  await search.fill("Keep current fonts");
  await search.press("Enter");
  assert.equal(await keepFonts.isChecked(), true);
  await keepFonts.uncheck();
  assert.notDeepEqual(await typography(preview), originalFonts);
  assert.deepEqual(await typography(root), originalFonts);
  await page.keyboard.press("Escape");
  assert.deepEqual(await typography(root), originalFonts);
  await openOptions();
  assert.equal(await keepFonts.isChecked(), true);
  await keepFonts.uncheck();
  await done();
  assert.equal((await preferences()).retainedFonts, undefined);
  assert.notDeepEqual(await typography(root), originalFonts);
  console.log("Verified seven text surfaces, live local and SSH terminal themes, inherited colors, font fallback, independent zoom, system schemes, and restart.");

  await testDocumentHeaders(browser);
  console.log("Verified Classic blue document headers, controls, legacy scheme overrides, and appearance picking.");

  await openOptions();
  await search.fill("Alternating row backgrounds");
  await search.press("Enter");
  const stripes = options.getByRole("checkbox", { name: "Alternating row backgrounds", exact: true });
  const previewBand = options.locator(".preview-files [data-alternate-row]").first();
  const background = (locator) => style(locator, "background-color");
  assert.equal(await stripes.isChecked(), true);
  assert.notEqual(await background(previewBand), "rgba(0, 0, 0, 0)");
  await stripes.uncheck();
  assert.equal(await background(previewBand), "rgba(0, 0, 0, 0)");
  await done();
  await page.reload();
  const alternateFile = page.locator("#left-pane .file-row[data-alternate-row]:not([data-current=true])").last();
  assert.equal(await background(alternateFile), "rgba(0, 0, 0, 0)");
  await titlebar.selectOption("custom:legacy");
  await openOptions();
  await search.fill("Alternating row backgrounds");
  await search.press("Enter");
  assert.equal(await stripes.isChecked(), false);
  await stripes.check();
  await search.fill("Alternate file row background");
  await search.press("Enter");
  const fileColor = field("Alternate file row background");
  const inheritedFileColor = await fileColor.inputValue();
  await fileColor.fill("#e1ede6");
  assert.equal(await background(previewBand), "rgb(225, 237, 230)");
  await search.fill("Alternate dialog row background");
  await search.press("Enter");
  const dialogColor = field("Alternate dialog row background");
  const inheritedDialogColor = await dialogColor.inputValue();
  await dialogColor.fill("#dce5df");
  const dialogBand = options.locator(".preview-dialog-rows [data-alternate-row]");
  assert.equal(await background(dialogBand), "rgb(220, 229, 223)");
  await done();
  await options.waitFor({ state: "hidden" });
  assert.equal((await preferences()).alternatingRows, true);
  await page.reload();
  await page.waitForFunction(() => document.documentElement.dataset.alternatingRows === "true");
  assert.equal(await background(alternateFile), "rgb(225, 237, 230)");
  assert.equal(await background(page.locator("#right-pane .file-row[data-alternate-row]:not([data-current=true])").last()),
    "rgb(225, 237, 230)");

  await page.evaluate(() => {
    const base = /Windows/i.test(navigator.userAgent) ? "C:\\fixture\\" : "/fixture/";
    const locations = ["Alpha", "Bravo", "Alpine"].map((name) => ({ kind: "local", name, source: "", path: base + name }));
    localStorage.setItem("dirlume.recent-locations.v1", JSON.stringify(locations));
    localStorage.setItem("dirlume.file-bookmarks.v1", JSON.stringify(locations.map(({ name }, index) => ({
      path: base + "sample.rs", name, line: index + 1, fingerprint: "2:42",
    }))));
    const groups = Array.from({ length: 10 }, () => []);
    groups[9] = locations.map(({ name, path }) => ({ title: name, path }));
    localStorage.setItem("dirlume.folder-shortcuts.v1", JSON.stringify(groups));
  });
  await page.reload();
  while (await documentWindow.count()) await closeDocument();
  const openCommand = async (command) =>
    (await openMainMenu(page, "Commands")).getByRole("menuitem", { name: command, exact: true }).click();
  await openCommand("Folder shortcuts");
  const folderShortcuts = page.getByRole("dialog", { name: "Folder shortcuts", exact: true });
  await folderShortcuts.getByRole("button", { name: /^Group 9\b/ }).click();
  const shortcutBand = folderShortcuts.locator(".folder-shortcut-row[data-alternate-row]");
  assert.equal(await shortcutBand.locator("small").count(), 1);
  assert.equal(await background(shortcutBand), "rgb(220, 229, 223)");
  await folderShortcuts.getByRole("listbox").press("ArrowDown");
  assert.notEqual(await background(shortcutBand), "rgb(220, 229, 223)");
  await page.keyboard.press("Escape");
  await openCommand("File bookmarks");
  const bookmarks = page.getByRole("dialog", { name: "File bookmarks", exact: true });
  assert.equal(await background(bookmarks.locator(".file-bookmark-row[data-alternate-row]")), "rgb(220, 229, 223)");
  await exactButton(bookmarks, "Close").last().click();
  await pickSource(await openSourcePicker(page, "left"), "Recent");
  const recent = page.getByRole("listbox", { name: "Recent locations", exact: true });
  await page.getByRole("searchbox", { name: "Filter recent locations", exact: true }).fill("Alp");
  await page.mouse.move(2, 2);
  const recentRows = recent.getByRole("option");
  assert.equal(await recentRows.count(), 2);
  assert.equal(await recentRows.first().getAttribute("data-alternate-row"), null);
  assert.equal(await background(recentRows.last()), "rgb(225, 237, 230)");
  await exactButton(page, "Back to files").click();

  await openOptions();
  for (const [name, inherited] of [["Alternate file row background", inheritedFileColor], ["Alternate dialog row background", inheritedDialogColor]]) {
    await search.fill(name);
    await search.press("Enter");
    await exactButton(options, "Reset " + name.toLowerCase()).click();
    await page.waitForFunction(({ label, inherited }) =>
      document.querySelector(`input[aria-label="${label} hex"]`)?.value === inherited, { label: name, inherited });
  }
  await done();
  console.log("Verified independent row colors, live preview, global switch, persistence, and inherited reset.");

  const longName = "Night shift color scheme";
  await page.evaluate((name) => {
    const key = "dirlume.preferences.v1";
    const value = JSON.parse(localStorage.getItem(key));
    value.language = "uk";
    value.schemes[0].name = name;
    value.theme = "midnight";
    value.activeScheme = null;
    localStorage.setItem(key, JSON.stringify(value));
  }, longName);
  await page.setViewportSize({ width: 900, height: 770 });
  await page.reload();
  const label = page.locator(".topbar-scheme-label");
  const tooltip = page.getByRole("tooltip");
  const isTruncated = () => label.evaluate((element) =>
    element.scrollWidth > element.clientWidth && getComputedStyle(element).textOverflow === "ellipsis");
  for (const [option, name] of [["midnight", "Опівнічна синя"], ["custom:legacy", longName]]) {
    await titlebar.selectOption(option);
    assert.equal(await label.textContent(), name);
    assert.equal(await titlebar.locator("option:checked").textContent(), name);
    assert.equal(await isTruncated(), true);
    await page.mouse.move(2, 2);
    await titlebar.hover();
    await tooltip.waitFor();
    assert.equal(await tooltip.textContent(), name);
  }
  await page.setViewportSize({ width: 1600, height: 770 });
  await page.waitForFunction(() => !document.querySelector(".topbar-scheme").hasAttribute("data-tooltip"));
  assert.equal(await isTruncated(), false);
  assert.equal(await label.textContent(), longName);
  await checkDropdown(page, titlebar);
  await titlebar.click();
  await page.waitForFunction(() => document.querySelector(".topbar-scheme").matches(":open"));
  await titlebar.locator('option[value="light"]').click();
  assert.equal(await titlebar.inputValue(), "light");
  await page.setViewportSize({ width: 900, height: 770 });
  assert.equal(await isTruncated(), false);
  await titlebar.focus();
  await page.keyboard.press("Space");
  await page.waitForFunction(() => document.querySelector(".topbar-scheme").matches(":open"));
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  assert.equal(await titlebar.inputValue(), "system");
  assert.equal(await label.textContent(), await titlebar.locator("option:checked").textContent());
  console.log("Verified localized and custom scheme labels, hover tooltips, resizing, and mouse and keyboard selection.");

  await page.setViewportSize({ width: 1100, height: 770 });
  await page.evaluate(() => {
    const key = "dirlume.preferences.v1";
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), language: "en" }));
  });
  await page.reload();
  await titlebar.selectOption("custom:legacy");
  await page.emulateMedia({ colorScheme: "light" });
  await page.locator('html[data-theme="light"]').waitFor();
  const emptyMessage = "Choose a local or SSH folder to open a terminal.";
  const emptyTerminal = terminal.getByRole("status").filter({ hasText: emptyMessage });
  const terminalRows = terminal.locator(".xterm-rows");
  async function showEmptyTerminal() {
    if (await documentWindow.isVisible()) await closeDocument();
    await pickSource(await openSourcePicker(page, "left"), "Home");
    await file(left, "sample.rs").click();
    if (!await terminal.isVisible()) await left.press("F12");
    await terminalRows.waitFor();
    const shell = await Promise.all([style(terminalRows, "font-family"), style(terminalRows, "color")]);
    const sources = await openSourcePicker(page, "right");
    await pickSource(sources, "NetBox");
    await file(right, "FTP fixture").click();
    await right.press("Enter");
    await emptyTerminal.waitFor();
    return shell;
  }
  const shell = await showEmptyTerminal();
  const defaultColor = await style(emptyTerminal, "color");
  const defaultFamily = await style(emptyTerminal, "font-family");
  await openOptions();
  await search.fill("");
  await openPage("Terminal");
  const emptyFont = options.getByRole("combobox", { name: "Terminal empty state font family", exact: true });
  await emptyFont.fill("GoMono Nerd Font Mono");
  await field("Empty-state text").fill("#2e5783");
  const sample = options.getByRole("region", { name: "Settings preview", exact: true }).getByText(emptyMessage, { exact: true });
  assert.equal(await style(sample, "color"), "rgb(46, 87, 131)");
  assert.match(await style(sample, "font-family"), /GoMono Nerd Font Mono/);
  await exactButton(options, "Apply").click();
  await done();
  assert.equal(await style(emptyTerminal, "color"), "rgb(46, 87, 131)");
  assert.match(await style(emptyTerminal, "font-family"), /GoMono Nerd Font Mono/);
  await file(left, "sample.rs").click();
  await terminalRows.waitFor();
  assert.deepEqual(await Promise.all([style(terminalRows, "font-family"), style(terminalRows, "color")]), shell);
  await page.reload();
  await showEmptyTerminal();
  assert.equal(await style(emptyTerminal, "color"), "rgb(46, 87, 131)");
  assert.match(await style(emptyTerminal, "font-family"), /GoMono Nerd Font Mono/);
  await openOptions();
  await openPage("Terminal");
  await exactButton(options, "Reset empty-state text").click();
  await done();
  assert.equal(await style(emptyTerminal, "color"), defaultColor);
  assert.match(await style(emptyTerminal, "font-family"), /GoMono Nerd Font Mono/);
  await openOptions();
  await openPage("Terminal");
  await field("Empty-state text").fill("#2e5783");
  await exactButton(options, "Reset terminal empty state font family").click();
  await done();
  assert.equal(await style(emptyTerminal, "color"), "rgb(46, 87, 131)");
  assert.equal(await style(emptyTerminal, "font-family"), defaultFamily);
  console.log("Verified Terminal empty-state preview, independent scheme overrides, reset, reload, and separate shell appearance.");

  await showDocument("sample.rs", "F4");
  const recentButton = exactButton(documentWindow, "Recent searches");
  const recentSearches = page.getByRole("listbox", { name: "Recent searches", exact: true });
  const historyEntries = () => recentSearches.getByRole("option").allTextContents();
  const findNext = exactButton(documentWindow, "Find next");
  const closeSearch = exactButton(documentWindow, "Close search");
  await invokeDocumentMenu("Navigate", "Search");
  await query.press("Alt+ArrowDown");
  await recentSearches.getByText("No previous entries.", { exact: true }).waitFor();
  await query.press("Escape");
  await recentSearches.waitFor({ state: "hidden" });
  await query.fill("value");
  await findNext.click();
  await documentWindow.locator(".cm-selectionBackground").first().waitFor();
  await query.fill(" missing text ");
  await query.press("Enter");
  await documentWindow.getByText("No match", { exact: true }).waitFor();
  await query.fill("a draft");
  await closeSearch.click();
  await invokeDocumentMenu("Navigate", "Search");
  await recentButton.click();
  await recentSearches.waitFor();
  assert.deepEqual(await historyEntries(), [" missing text ", "value"]);
  await recentSearches.getByRole("option", { name: "value", exact: true }).click();
  assert.equal(await query.inputValue(), "value");
  await recentButton.click();
  await recentSearches.waitFor();
  assert.deepEqual(await historyEntries(), [" missing text ", "value"]);
  await query.press("Enter");
  await recentSearches.waitFor({ state: "hidden" });
  await closeDocument();
  await documentWindow.waitFor({ state: "hidden" });
  await right.waitFor();

  await pickSource(await openSourcePicker(page, "right"), "NetBox");
  await file(right, "SSH fixture").click();
  await right.press("Enter");
  await file(right, "large.txt").click();
  await right.press("F4");
  await largeSurface.getByText("Middle", { exact: true }).waitFor();
  await invokeDocumentMenu("Navigate", "Search");
  await query.press("Alt+ArrowDown");
  await recentSearches.waitFor();
  assert.deepEqual(await historyEntries(), ["value", " missing text "]);
  await query.press("ArrowDown");
  await query.press("ArrowDown");
  await query.press("Enter");
  assert.equal(await query.inputValue(), " missing text ");
  await recentSearches.waitFor({ state: "hidden" });
  await query.fill("Middle");
  await query.press("Enter");
  await documentWindow.locator(".cm-selectionBackground").first().waitFor();
  await closeDocument();
  await page.reload();
  await showDocument("other.rs", "F4");
  await invokeDocumentMenu("Navigate", "Search");
  await recentButton.click();
  await recentSearches.waitFor();
  assert.deepEqual(await historyEntries(), ["Middle", "value", " missing text "]);
  console.log("Verified Editor search history with mouse and keyboard, submitted queries only, duplicate order, and persistence across local and SSH paged documents and reload.");
  await page.route("http://dirlume.test/blank.html", route => route.fulfill({ contentType: "text/html", body: "<html></html>" }));
  for (const [theme, width, size, language, title, applyLabel, doneLabel] of [
    ["light", 1640, 14, "en", "Options", "Apply", "Done"],
    ["lavender", 1180, 16, "uk", "Налаштування", "Застосувати", "Готово"],
    ["dark", 780, 20, "ru", "Настройки", "Применить", "Готово"],
  ]) {
    await page.setViewportSize({ width, height: 820 });
    // Start from the file panes, independent of previously restored Editor tabs.
    await page.goto("http://dirlume.test/blank.html");
    await page.evaluate(({ theme, size, language }) => {
      localStorage.clear();
      localStorage.setItem("dirlume.preferences.v1", JSON.stringify({ theme, language, viewFontSizes: { ui: size }, layout: "twin" }));
    }, { theme, size, language });
    await page.goto("http://dirlume.test/");
    await page.locator('html[data-theme="' + theme + '"]').waitFor();
    const bar = page.locator(".actionbar");
    const copy = bar.locator('[data-command="copy"]');
    await copy.waitFor();
    assert.equal(await style(copy, "border-radius"), "6px");
    assert.equal(await style(copy, "border-top-width"), "0px");
    assert.notEqual(await style(copy, "box-shadow"), "none");
    assert.deepEqual(await bar.evaluate(node => [...node.querySelectorAll("button > span")]
      .filter(label => label.scrollWidth > label.clientWidth + 1).map(label => label.textContent)), [], theme);
    if (await copy.locator("kbd").isVisible()) assert.equal(await style(copy.locator("kbd"), "order"), "1");
    await exactButton(page, title).click();
    const settings = page.getByRole("dialog", { name: title, exact: true });
    const apply = exactButton(settings, applyLabel);
    const confirm = exactButton(settings, doneLabel);
    assert.notEqual(await style(settings.locator(".settings-archive-actions > button"), "box-shadow"), "none");
    await confirm.waitFor();
    assert.ok(await apply.isDisabled());
    assert.equal(await style(apply, "box-shadow"), "none");
    assert.notEqual(await style(confirm, "background-color"), await style(apply, "background-color"));
    assert.equal(await style(confirm, "height"), await style(apply, "height"));
    assert.equal(await style(confirm, "border-radius"), "6px");
    await confirm.press("Shift+Tab");
    await page.keyboard.press("Tab");
    assert.ok(await settings.locator("button:focus-visible").evaluate(b => getComputedStyle(b).outlineStyle !== "none"));
    await confirm.click();
  }
  console.log("Verified command buttons, focus, label fit and dialog actions in light, Lavender and dark themes.");
} finally {
  await browser.close();
}
