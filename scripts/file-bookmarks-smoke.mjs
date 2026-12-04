import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { openMainMenu } from "./menu-header-smoke.mjs";

const browser = await chromium.launch({ channel: "chrome" });
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
try {
  const userAgent = process.env.DIRLUME_TEST_PLATFORM === "macos" ? "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" : undefined;
  const page = await browser.newPage({ viewport: { width: 1060, height: 710 }, userAgent });
  if (userAgent) await page.addInitScript(() => Object.defineProperty(navigator, "platform", { value: "MacIntel" }));
  page.setDefaultTimeout(8000);
  await page.route("http://dirlume.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
  });
  await page.addInitScript(() => {
    const root = /Windows/i.test(navigator.userAgent) ? "C:\\fixture" : "/fixture";
    const entries = ["service.log", "reader.md", "edit-bookmarks.txt"].map((name) => ({ name, directory: false, link: false, hidden: false,
      size: 45, modified: null, readOnly: true }));
    entries.push({ name: "other", directory: true, link: false, hidden: false, size: null, modified: null, readOnly: true });
    window.bookmarkFixture = {
      "service.log": Array.from({ length: 160 }, (_, i) => "Noise " + (i + 1)).join("\n"),
      "edit-bookmarks.txt": "First\nKeep me\nDelete me\nLast",
      "reader.md": "# Heading\n\nBookmarks work in Source.\n\n" +
        "First copy before [linked text](https://example.invalid) and `formatted code` first copy after.\n\n" +
        Array.from({ length: 55 }, (_, i) => `Filler paragraph ${i}.\n\n`).join("") +
        "Second copy before [linked text](https://example.invalid) and `formatted code` second copy after.",
    };
    window.bookmarkWrites = 0;
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text) => { window.bookmarkClipboard = text; } } });
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (command, args) => {
        if (command === "locations") return [{ label: "Home", path: root }];
        if (command === "list_directory") return { path: args.path, parent: null,
          entries: args.path === root ? entries : [], omitted: 0 };
        if (command === "file_icons") return [];
        if (command === "read_text") {
          if (!Object.hasOwn(window.bookmarkFixture, args.name)) throw new Error("The fixture file was moved.");
          return { text: window.bookmarkFixture[args.name], encoding: "utf8" };
        }
        if (command === "save_text") {
          window.bookmarkWrites++;
          window.bookmarkFixture[args.name] = args.text;
        }
        return null;
      },
    };
  });
  await page.goto("http://dirlume.test/");
  const store = () => page.evaluate(() => JSON.parse(localStorage.getItem("dirlume.file-bookmarks.v1")));
  const pane = page.getByRole("listbox", { name: "left files", exact: true });
  const row = (name) => pane.locator("[data-tooltip=" + JSON.stringify(name) + "]");
  const viewer = page.locator(".text-window[data-editing=false]:visible");
  const editor = page.locator(".text-window[data-editing=true]:visible");
  const scroller = viewer.locator(".cm-scroller");
  const markers = viewer.locator(".cm-file-bookmarks .cm-line-bookmarked");
  const list = page.getByRole("dialog", { name: "File bookmarks", exact: true });
  const options = list.getByRole("listbox");
  const openSelected = async () => {
    await options.press("Enter");
    assert.ok(await list.isVisible(), "Opening a bookmark leaves the window open.");
    await button(list, "Close").click();
  };
  const bookmark = (line) => options.getByRole("option").filter({ has: page.getByText("Line " + line, { exact: true }) });
  const commands = async () => {
    const menu = await openMainMenu(page, "Commands");
    await menu.getByRole("menuitem", { name: "File bookmarks", exact: true }).click();
  };
  const show = async (name, key = "F3") => { await row(name).click(); await pane.press(key); };
  const closeViewer = () => button(viewer, "Close document").click();
  const mainFiles = () => page.getByRole("navigation", { name: "Open documents" }).getByRole("button", { name: "Files", exact: true }).click();
  const defaultModifier = await page.evaluate(() => /Macintosh/.test(navigator.userAgent) ? "Meta" : "Control");
  const addKey = defaultModifier + "+Alt+b";
  const awaitLine = async (text) => {
    const viewportHandle = await scroller.elementHandle();
    try {
      // CodeMirror can render an offscreen line before completing the bookmark scroll.
      await page.waitForFunction(({ scroller, text }) => {
        const viewport = scroller.getBoundingClientRect();
        return Array.from(scroller.querySelectorAll(".cm-line")).some((line) => {
          if (line.textContent !== text) return false;
          const { top, bottom } = line.getBoundingClientRect();
          return top >= viewport.top && bottom <= viewport.bottom;
        });
      }, { scroller: viewportHandle, text });
    } finally {
      await viewportHandle.dispose();
    }
  };
  await pane.press(defaultModifier + "+Shift+b");
  await list.getByText(/Click beside a line number/).waitFor();
  await button(list, "Close").click();

  await show("service.log");
  const gutter = viewer.locator(".cm-file-bookmarks .cm-gutterElement");
  await gutter.nth(1).click();
  await markers.first().waitFor();
  await gutter.nth(1).click();
  assert.equal((await store()).length, 1);
  assert.equal((await store())[0].line, 2);
  assert.equal(await viewer.getByText("Noise 2", { exact: true }).count(), 1);

  await scroller.evaluate((node) => {
    const height = node.querySelector(".cm-line").getBoundingClientRect().height;
    node.scrollTop = height * 68 + 3;
  });
  await viewer.getByText("Noise 70", { exact: true }).waitFor();
  const visible = await scroller.evaluate((node) => {
    const viewport = node.getBoundingClientRect();
    const first = [...node.querySelectorAll(".cm-line")].find((line) => {
      const { top, bottom } = line.getBoundingClientRect();
      return top >= viewport.top && bottom <= viewport.bottom;
    });
    return Number(first.textContent.slice(6));
  });
  await scroller.press(addKey);
  await page.waitForFunction((line) => JSON.parse(localStorage.getItem("dirlume.file-bookmarks.v1")).some((item) => item.line === line), visible);

  await button(viewer, "File bookmarks").click();
  assert.deepEqual((await options.getByRole("option").allTextContents()).map((value) => Number(value.match(/Line (\d+)$/)[1])), [2, visible]);
  await button(list, "Rename").click();
  const rename = page.getByRole("dialog", { name: "Rename bookmark", exact: true });
  await rename.getByRole("textbox", { name: "Bookmark name", exact: true }).fill("First timeout");
  await button(rename, "Save").click();
  await bookmark(2).getByText("First timeout").waitFor();
  if (process.env.DIRLUME_BOOKMARKS_SCREENSHOT) await list.screenshot({ path: process.env.DIRLUME_BOOKMARKS_SCREENSHOT });
  const title = list.getByRole("heading", { name: "File bookmarks", exact: true });
  const beforeDrag = await title.boundingBox();
  await page.mouse.move(beforeDrag.x + 24, beforeDrag.y + 8);
  await page.mouse.down();
  await page.mouse.move(beforeDrag.x - 28, beforeDrag.y + 72, { steps: 5 });
  await page.mouse.up();
  const afterDrag = await title.boundingBox();
  assert.ok(afterDrag.x < beforeDrag.x && afterDrag.y > beforeDrag.y);
  await options.press("End");
  await options.press("Enter");
  await awaitLine("Noise " + visible);
  assert.equal(await page.getByRole("navigation", { name: "Open documents" }).getByRole("button", { name: "View service.log", exact: true }).count(), 1);

  await mainFiles();
  assert.ok(await pane.isVisible() && await list.isVisible());
  await show("service.log", "F4");
  await editor.getByRole("textbox", { name: "Edit service.log", exact: true }).fill("Unsaved editor draft");
  await mainFiles();
  await commands();
  await bookmark(2).click();
  await openSelected();
  await awaitLine("Noise 2");
  await page.getByRole("navigation", { name: "Open documents" }).getByRole("button", { name: "Edit service.log", exact: true }).click();
  await editor.getByText("Unsaved editor draft", { exact: true }).waitFor();
  await button(editor, "Close document").click();
  await button(page.getByRole("dialog", { name: "Unsaved changes", exact: true }), "Discard changes").click();
  await page.getByRole("navigation", { name: "Open documents" }).getByRole("button", { name: "View service.log", exact: true }).click();
  await closeViewer();

  await show("reader.md");
  await viewer.press(defaultModifier + "+Shift+b");
  await options.getByRole("group", { name: /service\.log/ }).waitFor();
  assert.equal(await options.getByRole("group").count(), 1);
  await button(list, "Close").click();
  const markdown = viewer.locator(".markdown");
  const quote = "linked text and formatted code";
  const storedPreview = () => page.waitForFunction((quote) => {
    const bookmarks = JSON.parse(localStorage.getItem("dirlume.file-bookmarks.v1"));
    return bookmarks.filter((bookmark) => bookmark.anchor?.quote === quote).length === 1;
  }, quote);
  const selectPassage = (prefix = "Second copy before") => markdown.evaluate(async (surface, prefix) => {
    surface.focus({ preventScroll: true });
    const paragraph = Array.from(surface.querySelectorAll("p")).find((item) => item.textContent.startsWith(prefix));
    const link = paragraph.querySelector("a").firstChild;
    const code = paragraph.querySelector("code").firstChild;
    paragraph.scrollIntoView({ block: "center" });
    const range = document.createRange();
    range.setStart(link, 0);
    range.setEnd(code, code.length);
    const selection = window.getSelection();
    const selectionChanged = new Promise((resolve) => document.addEventListener("selectionchange", resolve, { once: true }));
    selection.removeAllRanges();
    selection.addRange(range);
    await selectionChanged;
    await new Promise(requestAnimationFrame);
    const rect = range.getClientRects()[0];
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }, prefix);
  await markdown.getByText(/Second copy before/).waitFor();
  const selectionMenu = page.getByRole("menu", { name: "Markdown selection", exact: true });
  const openSelectionMenu = async () => {
    const { x, y } = await selectPassage();
    await page.mouse.click(x, y, { button: "right" });
    await selectionMenu.waitFor();
  };
  await openSelectionMenu();
  await page.keyboard.press("ArrowDown");
  assert.equal(await selectionMenu.getByRole("menuitem", { name: "Bookmark selection", exact: true })
    .evaluate((item) => item === document.activeElement), true);
  await page.keyboard.press("Escape");
  await selectionMenu.waitFor({ state: "hidden" });
  assert.equal(await markdown.evaluate((surface) => document.activeElement === surface && getSelection().toString()), quote);
  assert.equal(await markdown.evaluate((surface) => {
    const viewport = surface.getBoundingClientRect();
    return surface.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true,
      clientX: viewport.right - 4, clientY: viewport.top + 4 }));
  }), true, "Right-clicking outside the selection keeps the native menu available.");
  await openSelectionMenu();
  const setOtherSelection = () => markdown.evaluate((surface) => {
    const current = getSelection();
    current.selectAllChildren(surface.querySelector("h1"));
  });
  await setOtherSelection();
  await selectionMenu.getByRole("menuitem", { name: "Copy", exact: true }).click();
  assert.equal(await page.evaluate(() => window.bookmarkClipboard), quote);
  await openSelectionMenu();
  await setOtherSelection();
  await selectionMenu.getByRole("menuitem", { name: "Bookmark selection", exact: true }).click();
  await storedPreview();
  await selectPassage();
  await page.keyboard.press(addKey);
  await storedPreview();
  await selectPassage();
  const documentNav = viewer.getByRole("menubar", { name: "Document menu" });
  await documentNav.getByRole("menuitem", { name: "Navigate", exact: true }).click();
  await viewer.getByRole("menuitem", { name: "Bookmark selection", exact: true }).click();
  await storedPreview();
  assert.equal((await store()).filter((bookmark) => bookmark.anchor).length, 1);
  await button(viewer, "File bookmarks").click();
  assert.equal(await options.getByRole("group").count(), 2);
  const previewBookmark = options.getByRole("option").filter({ has: page.getByText("Preview", { exact: true }) });
  await previewBookmark.getByText(quote, { exact: true }).waitFor();
  await button(list, "Rename").click();
  await rename.getByRole("textbox", { name: "Bookmark name", exact: true }).fill("Second passage");
  await button(rename, "Save").click();
  await previewBookmark.getByText("Second passage", { exact: true }).waitFor();
  await button(list, "Close").click();
  await button(viewer, "Source").click();
  await viewer.locator(".cm-file-bookmarks .cm-gutterElement").nth(2).click();
  await closeViewer();
  await show("reader.md", "F4");
  await editor.locator(".cm-content").fill("# Draft heading");
  await editor.press("F6");
  await viewer.getByRole("heading", { name: "Draft heading", exact: true }).waitFor();
  await button(viewer, "File bookmarks").click();
  await bookmark(3).click();
  await openSelected();
  await awaitLine("Bookmarks work in Source.");
  await closeViewer();
  await page.getByRole("navigation", { name: "Open documents" }).getByRole("button", { name: "View reader.md", exact: true }).click();
  await viewer.press("F6");
  assert.match(await editor.locator(".cm-content").textContent(), /# Draft heading/);
  await editor.press(defaultModifier + "+Shift+b");
  await previewBookmark.getByText("Second passage", { exact: true }).click();
  await openSelected();
  await page.waitForFunction((quote) => {
    const selection = [...(CSS.highlights?.get("markdown-bookmark") ?? [])][0];
    return selection?.toString() === quote || getSelection()?.toString() === quote;
  }, quote);
  await closeViewer();
  await page.getByRole("navigation", { name: "Open documents" }).getByRole("button", { name: "Edit reader.md", exact: true }).click();
  await button(editor, "Close document").click();
  await button(page.getByRole("dialog", { name: "Unsaved changes", exact: true }), "Discard changes").click();
  const root = await page.locator("#left-path").getAttribute("data-path");
  const other = root + (root.includes("\\") ? "\\other" : "/other");
  await row("other").dblclick();
  await page.waitForFunction((path) => {
    const workspace = JSON.parse(localStorage.getItem("dirlume.workspace.v1"));
    return workspace?.panels.left.place?.path === path && workspace.documents.length === 0;
  }, other);
  await page.reload();
  await page.waitForFunction((path) => document.getElementById("left-path")?.dataset.path === path, other);
  await commands();
  await bookmark(3).click();
  await openSelected();
  await awaitLine("Bookmarks work in Source.");
  await markers.first().waitFor();
  await closeViewer();

  await page.evaluate(() => { window.bookmarkFixture["reader.md"] = "A paragraph inserted above.\n\n" + window.bookmarkFixture["reader.md"]; });
  await page.setViewportSize({ width: 840, height: 620 });
  await commands();
  await previewBookmark.getByText("Second passage", { exact: true }).click();
  await openSelected();
  await page.waitForFunction((quote) => {
    const surface = document.querySelector(".text-window:not([hidden]) .markdown");
    const range = [...(CSS.highlights?.get("markdown-bookmark") ?? [])][0] ?? window.getSelection()?.getRangeAt(0);
    if (!surface || !range || range.toString() !== quote) return false;
    const marker = range.startContainer.parentElement.closest("p");
    const position = range.getBoundingClientRect();
    const viewport = surface.getBoundingClientRect();
    return marker.textContent.startsWith("Second copy before") && position.top >= viewport.top && position.bottom <= viewport.bottom;
  }, quote);
  await closeViewer();
  await page.evaluate(() => { window.bookmarkFixture["reader.md"] = "# A different passage"; });
  await commands();
  await previewBookmark.getByText("Second passage", { exact: true }).click();
  await openSelected();
  await viewer.getByText("Could not locate the bookmarked passage.", { exact: true }).waitFor();
  await closeViewer();

  await page.evaluate(() => { window.bookmarkFixture["service.log"] += "\nAppended"; });
  await commands();
  await bookmark(visible).click();
  await openSelected();
  await awaitLine("Noise " + visible);
  assert.equal(await viewer.getByText(/since it was bookmarked|past the end of the file/).count(), 0);
  await closeViewer();

  await page.evaluate(() => { window.bookmarkFixture["service.log"] = "Noise 1\nUpdated second line"; });
  await commands();
  await bookmark(2).click();
  await openSelected();
  await viewer.getByText("Line 2 has changed since it was bookmarked.", { exact: true }).waitFor();
  await closeViewer();
  await commands();
  await bookmark(visible).click();
  await openSelected();
  await viewer.getByText("Bookmark line " + visible + " is past the end of the file. Showing line 2.", { exact: true }).waitFor();
  await closeViewer();

  await page.evaluate(() => { delete window.bookmarkFixture["service.log"]; });
  await commands();
  await bookmark(visible).click();
  await openSelected();
  await viewer.getByRole("alert").getByText(/The fixture file was moved/).waitFor();
  await viewer.getByRole("heading", { name: /service\.log/ }).waitFor();
  await closeViewer();
  await commands();
  await bookmark(visible).click();
  await button(list, "Remove").click();
  assert.ok((await store()).every((item) => item.line !== visible));
  assert.equal(await page.evaluate(() => window.bookmarkWrites), 0);
  await button(list, "Close").click();
  await page.reload();
  await commands();
  assert.equal(await bookmark(visible).count(), 0);
  await bookmark(2).getByText("First timeout").waitFor();
  await button(list, "Close").click();
  const edited = "edit-bookmarks.txt";
  await button(page.locator("#left-pane"), "Home").click();
  const getGeometry = (document) => document.locator(".cm-gutters").evaluate((gutters) => {
    const origin = gutters.closest(".text-window").getBoundingClientRect();
    const menu = gutters.closest(".text-window").querySelector(".document-menu").getBoundingClientRect();
    return [menu.left - origin.left, gutters.getBoundingClientRect().left - origin.left,
      ...[".cm-file-bookmarks", ".cm-lineNumbers"].map((column) => {
        const node = gutters.querySelector(column);
        return [node.getBoundingClientRect().width, getComputedStyle(node).color];
      })];
  });
  const setWidth = (width) => page.setViewportSize({ width, height: 710 });
  await setWidth(1100);
  await show(edited);
  await viewer.locator(".cm-file-bookmarks .cm-gutterElement").nth(1).click();
  const wideViewer = await getGeometry(viewer);
  await setWidth(650);
  const narrowViewer = await getGeometry(viewer);
  await closeViewer();
  await show(edited, "F4");
  const source = editor.locator(".cm-content");
  await editor.locator(".cm-file-bookmarks .cm-line-bookmarked").waitFor();
  assert.deepEqual(await getGeometry(editor), narrowViewer);
  await setWidth(1100);
  assert.deepEqual(await getGeometry(editor), wideViewer);
  assert.equal(await button(editor, "Search").count(), 0);
  const editorMenu = editor.getByRole("menubar", { name: "Document menu" });
  await editorMenu.getByRole("menuitem", { name: "Navigate", exact: true }).click();
  await editorMenu.getByRole("menuitem", { name: "Search", exact: true }).click();
  const findField = editor.getByRole("searchbox", { name: "Search text", exact: true });
  await findField.waitFor();
  await findField.press("Escape");
  await source.press(defaultModifier + "+f");
  await findField.waitFor();
  await findField.press("Escape");

  const currentLines = () => options.getByRole("group", { name: new RegExp(edited) }).getByRole("option")
    .locator("span").allTextContents();
  const checkLines = async (expected) => {
    await button(editor, "File bookmarks").click();
    await options.getByRole("group", { name: new RegExp(edited) }).waitFor();
    assert.deepEqual(await currentLines(), expected.map((line) => `Line ${line}`));
    await button(list, "Close").click();
  };
  await checkLines([2]);
  const start = () => source.press(defaultModifier === "Meta" ? "Meta+ArrowUp" : "Control+Home");
  await start();
  await page.keyboard.insertText("Inserted\n");
  await checkLines([3]);
  await start();
  await source.press(defaultModifier + "+Shift+k");
  await checkLines([2]);
  await start();
  await source.press("ArrowDown");
  await source.press("ArrowDown");
  await source.press(addKey);
  await checkLines([2, 3]);
  await start();
  await source.press("ArrowDown");
  await source.press("Alt+ArrowDown");
  assert.deepEqual(await source.locator(".cm-line").allTextContents(), ["First", "Delete me", "Keep me", "Last"]);
  await checkLines([2, 3]);
  await start();
  await source.press("ArrowDown");
  await source.press(defaultModifier + "+Shift+k");
  await checkLines([2]);
  assert.equal(await editor.locator(".cm-file-bookmarks .cm-line-bookmarked").count(), 1);
  await source.press(defaultModifier + "+s");
  await page.waitForFunction((name) => window.bookmarkFixture[name] === "First\nKeep me\nLast", edited);
  await button(editor, "Close document").click();
  await commands();
  const savedBookmark = options.getByRole("group", { name: new RegExp(edited) }).getByRole("option");
  await savedBookmark.click();
  await openSelected();
  await awaitLine("Keep me");
  assert.equal((await store()).filter((item) => item.path.endsWith(edited)).length, 1);
  assert.equal((await store()).find((item) => item.path.endsWith(edited)).line, 2);
  console.log("Verified shared document gutters, Editor menu search, bookmark tracking and save, draft isolation, Markdown passages, and missing-file handling.");
} finally {
  await browser.close();
}
