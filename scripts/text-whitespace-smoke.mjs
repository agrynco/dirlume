import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const original = "a\tlet value = 1;  \t\n" + "\tIndented line  \n".repeat(100);
const browser = await chromium.launch({ channel: "chrome" });
try {
  const userAgent = process.env.DIRLUME_TEST_PLATFORM === "macos" ? "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" : undefined;
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 }, colorScheme: "light", userAgent });
  page.setDefaultTimeout(8000);
  await page.route("http://dirlume.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
  });
  await page.addInitScript((original) => {
    const path = /Windows/.test(navigator.userAgent) ? "C:\\fixture" : "/fixture";
    const files = { "sample.rs": original, "guide.md": "# Guide\n\na\tline  \n", "large.txt": "", "indent.txt": "one\n\t\ttwo\n     three\nfour" };
    const pages = ["a\tpage one  \n", "a\tpage two  \n"];
    const entries = Object.entries(files).map(([name, text]) => ({
      name, directory: false, link: false, hidden: false, size: text.length, modified: null,
    }));
    if (!localStorage.getItem("dirlume.preferences.v1")) {
      localStorage.setItem("dirlume.preferences.v1", JSON.stringify({ theme: "system" }));
    }
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text) => { window.copiedText = text; } } });
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (command, args) => {
        if (command === "locations") return [{ label: "Home", path }];
        if (command === "list_directory") return { path, parent: null, entries, omitted: 0 };
        if (command === "file_icons") return args.items.map(() => null);
        if (command === "read_text") return { text: files[args.name], encoding: "utf8" };
        if (command === "save_text") {
          window.savedText = files[args.name] = args.text;
          return null;
        }
        if (command === "open_local_text_pages" && args.name === "large.txt") {
          return { id: 71, encoding: "utf8", length: 9 * 1024 * 1024, pageCount: pages.length };
        }
        if (command === "read_text_window") return pages.slice(args.start, args.start + args.count).map((text, index) => ({
          text, firstLine: args.start + index + 1, original: { start: index * 131072, end: (index + 1) * 131072 },
        }));
        if (command === "read_bytes") return { length: 10, data: Array(10).fill(65) };
        if (command === "installed_fonts") return [];
        if (command === "copy_path") window.copiedText = args.path;
        return null;
      },
    };
  }, original);
  await page.goto("http://dirlume.test/");
  const mac = await page.evaluate(() => navigator.userAgent.includes("Macintosh"));
  const defaultWhitespaceLabel = mac ? "⌘⇧8" : "Ctrl+Shift+8";
  const customWhitespaceLabel = mac ? "⌃⇧F8" : "Ctrl+Shift+F8";
  const defaultWhitespaceKey = mac ? "Meta+Shift+8" : "Control+Shift+8";
  const pane = page.locator("#left-files");
  const document = page.locator(".text-window:not([hidden])");
  const content = document.locator(".cm-content");
  const scroller = document.locator(".cm-scroller");
  const button = (scope, name) => scope.getByRole("button", { name, exact: true });
  const menu = document.getByRole("menubar", { name: "Document menu" });
  const action = async (group, item, checkable = false) => {
    await menu.getByRole("menuitem", { name: group, exact: true }).press("ArrowDown");
    return menu.getByRole("menu", { name: group, exact: true })
      .getByRole(checkable ? "menuitemcheckbox" : "menuitem", { name: item, exact: true });
  };
  const toggle = async (before) => {
    const checkbox = await action("Display", "Show whitespace", true);
    assert.equal(await checkbox.getAttribute("aria-checked"), String(before));
    assert.equal(await checkbox.locator("kbd").textContent(), defaultWhitespaceLabel);
    assert.equal(await checkbox.locator(".main-menu-action-check").count(), before ? 1 : 0);
    await checkbox.press("Enter");
  };
  async function checkMenuIcons() {
    for (const group of await menu.locator("[data-menu-group]").all()) {
      await group.press("ArrowDown");
      const items = menu.locator("[data-menu-item]");
      await items.first().waitFor();
      assert.ok(await items.evaluateAll((rows) => {
        const left = rows[0].querySelector("svg")?.getBoundingClientRect().left;
        return rows.every((row) => {
          const icon = row.querySelector(".main-menu-action-icon[aria-hidden=true]");
          const label = row.querySelector(".main-menu-action-label");
          return icon && label && icon.getBoundingClientRect().left === left && icon.getBoundingClientRect().right < label.getBoundingClientRect().left;
        });
      }));
      await page.keyboard.press("Escape");
    }
  }
  const openFile = async (name, key = "F3") => {
    await pane.locator(`.file-row[data-tooltip="${name}"]`).click();
    await pane.press(key);
  };
  const closeFile = () => button(document, "Close document").click();
  async function setTabWidth(mode, before, after) {
    await button(document, mode + " options").click();
    const settings = page.getByRole("dialog", { name: "Options", exact: true });
    const field = settings.getByRole("spinbutton", { name: "Tab width", exact: true });
    assert.equal(await field.inputValue(), String(before));
    await field.fill(String(after));
    await button(settings, "Done").click();
  }
  async function checkTabStop(columns) {
    await page.waitForFunction((columns) => {
      const line = window.document.querySelector(".text-window:not([hidden]) .cm-line");
      if (!line || !line.textContent.startsWith("a\t")) return false;
      const walker = window.document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      const rect = (index) => {
        walker.currentNode = line;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (index >= node.length) { index -= node.length; continue; }
          const range = window.document.createRange();
          range.setStart(node, index);
          range.setEnd(node, index + 1);
          return range.getBoundingClientRect();
        }
        return null;
      };
      const first = rect(0);
      const afterTab = rect(2);
      return first?.width > 0 && Math.abs((afterTab?.left - first.left) / first.width - columns) < 0.2;
    }, columns);
  }
  const waitMarkers = () => content.locator(".cm-highlightTab").first().waitFor();
  const markerColor = () => content.locator(".cm-highlightTab").first().evaluate((node) => getComputedStyle(node).backgroundImage);
  const waitScrollPosition = async (position) => {
    const element = await scroller.elementHandle();
    await page.waitForFunction(({ element, position }) => Math.abs(element.scrollTop - position) <= 1, { element, position });
  };

  await openFile("sample.rs");
  await checkTabStop(4);
  assert.equal(await content.locator(".cm-highlightTab, .cm-highlightSpace").count(), 0);
  await checkMenuIcons();
  await toggle(false);
  await waitMarkers();
  await content.press(defaultWhitespaceKey);
  await content.locator(".cm-highlightTab").first().waitFor({ state: "detached" });
  await content.press(defaultWhitespaceKey);
  await waitMarkers();
  await checkTabStop(4);
  const firstLine = content.locator(".cm-line").first();
  assert.equal(await firstLine.locator(".cm-highlightTab").count(), 2);
  assert.ok(await firstLine.locator(".cm-highlightSpace").count() >= 2);
  await content.locator(".syntax-keyword").getByText("let", { exact: true }).waitFor();
  const light = await markerColor();
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction((light) =>
    getComputedStyle(window.document.querySelector(".cm-highlightTab")).backgroundImage !== light, light);
  await setTabWidth("Viewer", 4, 2);
  await checkTabStop(2);

  await scroller.press("F6");
  await content.locator("xpath=self::*[@contenteditable='true']").waitFor();
  await page.setViewportSize({ width: 640, height: 700 });
  await checkMenuIcons();
  await content.press(defaultWhitespaceKey);
  await content.locator(".cm-highlightTab").first().waitFor({ state: "detached" });
  await content.press(defaultWhitespaceKey);
  await waitMarkers();
  await page.setViewportSize({ width: 1100, height: 700 });
  await checkTabStop(2);
  assert.equal(await document.locator(".document-modified").count(), 0);
  await setTabWidth("Editor", 2, 8);
  await checkTabStop(8);
  await content.press("Home");
  await page.keyboard.insertText("Unsaved ");
  await document.getByText("Modified", { exact: true }).waitFor();
  await content.press("Shift+ArrowLeft");
  await content.press("Shift+ArrowLeft");
  // Let the selection update finish, then scroll as a reader would with the caret left behind.
  await scroller.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await scroller.hover({ position: { x: 300, y: 150 } });
  await page.mouse.wheel(0, 260);
  await page.waitForFunction((element) => element.scrollTop > 100, await scroller.elementHandle());
  const top = await scroller.evaluate((node) => node.scrollTop);
  await toggle(true);
  await content.locator(".cm-highlightTab").first().waitFor({ state: "detached" });
  await waitScrollPosition(top);
  await setTabWidth("Editor", 8, 4);
  await page.waitForFunction(() => getComputedStyle(window.document.querySelector(".text-window:not([hidden]) .cm-content")).tabSize === "4");
  await waitScrollPosition(top);
  await (await action("Edit", "Copy")).press("Enter");
  assert.equal(await page.evaluate(() => window.copiedText), "d ");
  await setTabWidth("Editor", 4, 8);
  await (await action("Edit", "Undo")).press("Enter");
  await document.getByText("Modified", { exact: true }).waitFor({ state: "detached" });
  await checkTabStop(8);
  await toggle(false);
  await waitMarkers();
  await content.press("End");
  await page.keyboard.insertText("updated");
  await (await action("File", "Save")).press("Enter");
  assert.equal(await page.evaluate(() => window.savedText), original.replace("\n", "updated\n"));
  await closeFile();
  if (await page.locator(".text-window:not([hidden])").count()) await closeFile();

  await openFile("guide.md");
  await document.locator(".markdown").waitFor();
  assert.equal(await menu.getByRole("menuitem", { name: "Display", exact: true }).count(), 0);
  await button(document, "Source").click();
  await waitMarkers();
  await closeFile();

  await openFile("large.txt");
  await checkTabStop(8);
  await waitMarkers();
  await checkMenuIcons();
  await content.press(defaultWhitespaceKey);
  await content.locator(".cm-highlightTab").first().waitFor({ state: "detached" });
  await content.press(defaultWhitespaceKey);
  await waitMarkers();
  await content.getByText("page two", { exact: false }).first().waitFor();
  await checkTabStop(8);
  await waitMarkers();
  await button(document, "Hex").click();
  assert.equal(await menu.getByRole("menuitem", { name: "Display", exact: true }).count(), 0);
  await closeFile();

  await page.reload();
  await openFile("sample.rs");
  await checkTabStop(8);
  await waitMarkers();
  const modifier = mac ? "Meta" : "Control";
  const textLines = () => content.locator(".cm-line").allTextContents();
  const editorFocused = () => content.evaluate((element) => window.document.activeElement === element);
  await closeFile();
  await openFile("indent.txt", "F4");
  await content.press("Home");
  await content.press("Shift+Tab");
  assert.equal(await editorFocused(), true);
  assert.equal((await textLines())[0], "one");
  if (!mac) {
    await content.press("Control+m");
    await content.press("Tab");
    assert.equal(await editorFocused(), false);
    assert.equal((await textLines())[0], "one");
    await content.press("Control+m");
  }
  await content.press("Tab");
  assert.equal((await textLines())[0], "\tone");
  await content.press(`${modifier}+a`);
  await content.press("Shift+Tab");
  assert.deepEqual(await textLines(), ["one", "\ttwo", "three", "four"]);
  assert.equal(await editorFocused(), true);
  await content.press("ArrowLeft");
  await content.press("Home");
  await content.press("Tab");
  await (await action("File", "Save")).press("Enter");
  assert.equal(await page.evaluate(() => window.savedText), "\tone\n\ttwo\nthree\nfour");
  await closeFile();
  await openFile("indent.txt");
  assert.deepEqual(await textLines(), ["\tone", "\ttwo", "three", "four"]);
  await scroller.press("Tab");
  assert.equal(await editorFocused(), false);
  await closeFile();

  for (const name of ["guide.md", "large.txt"]) {
    await openFile(name, "F4");
    await content.locator("xpath=self::*[@contenteditable='true']").waitFor();
    if (name === "large.txt") {
      await checkMenuIcons();
      await content.press(defaultWhitespaceKey);
      await content.locator(".cm-highlightTab").first().waitFor({ state: "detached" });
      await content.press(defaultWhitespaceKey);
      await waitMarkers();
    }
    const before = (await textLines())[0];
    await content.press("Home");
    await content.press("Tab");
    assert.equal((await textLines())[0], "\t" + before);
    await content.press("Shift+Tab");
    assert.equal((await textLines())[0], before);
    assert.equal(await editorFocused(), true);
    await closeFile();
  }

  await page.evaluate(() => {
    const key = "dirlume.preferences.v1";
    const preferences = JSON.parse(localStorage.getItem(key));
    localStorage.setItem(key, JSON.stringify({ ...preferences, activeShortcutScheme: "fixture-indent",
      shortcutSchemes: [{ id: "fixture-indent", name: "Indentation keys",
        bindings: { documentInsertTab: ["Shift+F8"], documentOutdent: [] } }] }));
  });
  await page.reload();
  await openFile("indent.txt", "F4");
  await content.press("Home");
  await content.press("Shift+F8");
  assert.equal((await textLines())[0], "\tone");
  await content.press("Shift+Tab");
  assert.equal(await editorFocused(), false);
  await content.press("Tab");
  assert.equal(await editorFocused(), false);
  assert.equal((await textLines())[0], "\tone");

  async function changeWhitespaceBinding(change) {
    await button(document, "Editor options").click();
    const options = page.getByRole("dialog", { name: "Options", exact: true });
    await button(options, "Keyboard shortcuts").click();
    await change(options);
    await button(options, "Done").click();
  }
  await changeWhitespaceBinding(async (options) => {
    await button(options, `Change ${defaultWhitespaceLabel} for Show whitespace`).click();
    await options.getByRole("textbox", { name: `New shortcut to replace ${defaultWhitespaceLabel} for Show whitespace`, exact: true })
      .press("Control+Shift+F8");
  });
  let whitespace = await action("Display", "Show whitespace", true);
  assert.equal(await whitespace.locator("kbd").textContent(), customWhitespaceLabel);
  await page.keyboard.press("Escape");
  await content.press(defaultWhitespaceKey);
  await waitMarkers();
  await content.press("Control+Shift+F8");
  await content.locator(".cm-highlightTab").first().waitFor({ state: "detached" });
  await changeWhitespaceBinding((options) => button(options, `Remove ${customWhitespaceLabel} from Show whitespace`).click());
  whitespace = await action("Display", "Show whitespace", true);
  assert.equal(await whitespace.locator("kbd").count(), 0);
  await page.keyboard.press("Escape");
  await content.press("Control+Shift+F8");
  assert.equal(await content.locator(".cm-highlightTab").count(), 0);
  await (await action("Display", "Show whitespace", true)).click();
  await waitMarkers();
  console.log("Verified document menu icons, default and custom whitespace shortcuts, tab stops, outdenting, and saved text in regular and paged documents.");
} finally {
  await browser.close();
}
