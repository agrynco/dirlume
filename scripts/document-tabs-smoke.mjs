import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

const draft = Array.from({ length: 180 }, (_, index) => "Line " + (index + 1)).join("\n") + "\n";
const guide = "# Reference\n\n" + Array.from({ length: 120 }, (_, index) => "Paragraph " + (index + 1)).join("\n\n");
const files = { "draft.txt": draft, "reference.md": guide };

export async function testDocumentTabs(page, folder, navigate) {
  if (folder) {
    for (const [name, text] of Object.entries(files)) await writeFile(join(folder, name), text);
    await navigate("left", folder);
  }
  const button = (scope, name) => scope.getByRole("button", { name, exact: true });
  const open = async (name, key) => {
    const list = page.getByRole("listbox", { name: "left files", exact: true });
    await list.locator(`[data-tooltip="${name}"]`).click();
    await list.press(key);
    await page.locator(".text-window:not([hidden])").waitFor();
  };
  await open("reference.md", "F3");
  await page.getByRole("heading", { name: "Reference", exact: true }).waitFor();
  await button(page, "Files").click();
  await open("draft.txt", "F4");
  const editor = page.locator(".text-window[data-editing=true] .cm-content");
  const tab = button(page, "Edit draft.txt");
  const viewerTab = button(page, "View reference.md");
  const divider = page.getByRole("separator", { name: "Document group divider" });
  const group = () => page.locator(".document-group:not([hidden])");
  const menu = async (action) => {
    await tab.press("Shift+F10");
    await page.getByRole("menuitem", { name: action, exact: true }).click();
  };
  await editor.press("Control+End");
  await editor.press("x");
  await editor.press("Shift+ArrowLeft");
  const snapshot = await editor.evaluate((content) => {
    const root = content.closest(".cm-editor");
    window.fixtureDocumentEditor = root;
    const scroll = root.querySelector(".cm-scroller");
    return { scroll: scroll.scrollTop, selection: document.getSelection()?.toString() };
  });
  assert.equal(snapshot.selection, "x");
  assert.ok(snapshot.scroll > 0);

  for (const [edge, x, y, orientation] of [
    ["left", .05, .5, "vertical"], ["right", .95, .5, "vertical"],
    ["top", .5, .05, "horizontal"], ["bottom", .5, .95, "horizontal"],
  ]) {
    const from = await tab.boundingBox();
    const area = await group().boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(area.x + area.width * x, area.y + area.height * y, { steps: 8 });
    await group().and(page.locator(`[data-document-preview="${edge}"]`)).waitFor();
    await page.mouse.up();
    await divider.waitFor();
    assert.equal(await divider.getAttribute("aria-orientation"), orientation);
    assert.equal(await group().count(), 2);
    const [editGroup, readGroup] = await Promise.all([
      tab.locator("xpath=ancestor::section[@data-document-group]").boundingBox(),
      viewerTab.locator("xpath=ancestor::section[@data-document-group]").boundingBox(),
    ]);
    if (edge === "left") assert.ok(editGroup.x < readGroup.x);
    if (edge === "right") assert.ok(editGroup.x > readGroup.x);
    if (edge === "top") assert.ok(editGroup.y < readGroup.y);
    if (edge === "bottom") assert.ok(editGroup.y > readGroup.y);
    await divider.press(orientation === "vertical" ? "ArrowRight" : "ArrowDown");
    assert.equal(await divider.getAttribute("aria-valuenow"), "51");
    await tab.dblclick();
    await divider.waitFor({ state: "hidden" });
    assert.equal(await group().count(), 1);
    await tab.dblclick();
    await divider.waitFor();
    assert.equal(await divider.getAttribute("aria-valuenow"), "51");
    await menu("Move to Other Group");
    await divider.waitFor({ state: "hidden" });
    assert.ok(await editor.evaluate((node) => node.closest(".cm-scroller").scrollTop) > 0);
  }
  const from = await tab.boundingBox();
  const area = await group().boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(area.x + 5, area.y + area.height / 2, { steps: 5 });
  await group().and(page.locator('[data-document-preview="left"]')).waitFor();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.equal(await group().count(), 1);
  assert.equal(await page.locator("[data-document-preview]").count(), 0);
  console.log("Verified all four docking previews and layouts, split sizing, maximize and restore, and canceled dragging.");

  await page.evaluate(() => {
    const openWindow = window.open.bind(window);
    window.open = (...args) => {
      const child = openWindow(...args);
      if (args[0].startsWith("about:blank#dirlume-document-")) window.fixtureDocumentPopup = child;
      return child;
    };
  });
  await menu("Move to New Window");
  await page.waitForFunction(() => window.fixtureDocumentPopup?.document.querySelector(".cm-editor") === window.fixtureDocumentEditor);
  const detached = await page.evaluate(() => {
    const popup = window.fixtureDocumentPopup;
    const scroll = popup.document.querySelector(".cm-scroller");
    return {
      open: !popup.closed,
      scroll: scroll.scrollTop,
      copies: document.querySelectorAll(".text-window[data-editing=true] .cm-editor").length,
      text: popup.document.querySelector(".cm-content").textContent,
      selection: popup.document.getSelection()?.toString(),
    };
  });
  assert.equal(detached.open, true);
  assert.ok(Math.abs(detached.scroll - snapshot.scroll) <= 80, JSON.stringify(detached));
  assert.equal(detached.copies, 0);
  assert.ok(detached.text.endsWith("x"));
  assert.equal(detached.selection, snapshot.selection);
  await button(page, "Files").click();
  await page.getByRole("listbox", { name: "left files", exact: true }).waitFor();
  await page.evaluate(() => {
    const popup = window.fixtureDocumentPopup;
    [...popup.document.querySelectorAll("button")].find((node) => node.textContent.trim() === "Move to Main Window").click();
  });
  await editor.waitFor();
  assert.ok(await editor.evaluate((node) => node.closest(".cm-editor") === window.fixtureDocumentEditor));
  await page.waitForFunction(() => window.fixtureDocumentPopup.closed);
  await editor.press("Control+Z");
  assert.ok((await editor.textContent()).endsWith("Line 180"));
  await editor.press("Control+Y");
  assert.ok((await editor.textContent()).endsWith("x"));
  await button(page.locator(".text-window[data-editing=true]"), "Close document").click();
  const unsaved = page.getByRole("dialog", { name: "Unsaved changes", exact: true });
  await unsaved.waitFor();
  await button(unsaved, "Discard changes").click();
  await viewerTab.click();
  const markdown = page.locator(".text-window:not([hidden]) .markdown");
  await markdown.evaluate((element) => { element.scrollTop = 700; window.fixtureDocumentViewer = element; });
  await viewerTab.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Move to New Window", exact: true }).click();
  await page.waitForFunction(() => window.fixtureDocumentPopup?.document.querySelector(".markdown") === window.fixtureDocumentViewer);
  assert.equal(await page.evaluate(() => window.fixtureDocumentViewer.scrollTop), 700);
  await page.evaluate(() => {
    [...window.fixtureDocumentPopup.document.querySelectorAll("button")]
      .find((node) => node.textContent.trim() === "Move to Main Window").click();
  });
  await page.waitForFunction(() => document.contains(window.fixtureDocumentViewer));
  assert.equal(await markdown.evaluate((element) => element.scrollTop), 700);
  await button(page.locator(".text-window:not([hidden])"), "Close document").click();
  console.log("Verified the same Editor and Viewer sessions through detachment and reattachment, including drafts, selection, scrolling, undo, and unsaved-change confirmation.");
}

async function testBrowser() {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
    page.setDefaultTimeout(7000);
    await page.context().route("http://dirlume.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
    });
    await page.addInitScript((files) => {
      const path = /Windows/.test(navigator.userAgent) ? "C:\\fixture" : "/fixture";
      const entries = Object.entries(files).map(([name, text]) => ({ name, size: text.length, directory: false,
        hidden: false, link: false, modified: null }));
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 1,
        invoke: async (command, args) => {
          if (command === "locations") return [{ label: "Home", path }];
          if (command === "list_directory") return { path, parent: null, entries, omitted: 0 };
          if (command === "read_text") return { text: files[args.name], encoding: "utf8" };
          if (command === "read_bytes") {
            const data = Array.from(new TextEncoder().encode(files[args.name] ?? ""));
            return { length: data.length, data };
          }
          if (command === "file_icons") return [];
          return null;
        },
      };
    }, files);
    await page.goto("http://dirlume.test/");
    await testDocumentTabs(page);
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await testBrowser();
