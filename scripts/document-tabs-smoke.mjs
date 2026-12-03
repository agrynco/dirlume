import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { editPaneAddress } from "./pane-address-smoke.mjs";

const draft = Array.from({ length: 180 }, (_, index) => "Line " + (index + 1)).join("\n") + "\n";
const guide = "# Reference\n\n- [ ] Follow up\n\n" + Array.from({ length: 120 }, (_, index) => "Paragraph " + (index + 1)).join("\n\n");
const files = { "draft.sql": draft, "reference.md": guide };
const longName = "review-notes-with-a-name-that-uses-the-full-width-of-the-document-tab.md";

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
  await open("draft.sql", "F4");
  const editor = page.locator(".text-window[data-editing=true] .cm-content");
  const tab = button(page, "Edit draft.sql");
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
  const pressDetachedF6 = () => page.evaluate(() => {
    const popup = window.fixtureDocumentPopup;
    const surface = popup.document.querySelector(".text-window");
    surface.dispatchEvent(new popup.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "F6", code: "F6" }));
  });
  await pressDetachedF6();
  await page.waitForFunction(() => window.fixtureDocumentPopup.document
    .querySelector('.text-window[data-editing=false] .cm-content[contenteditable=false]')?.textContent.endsWith("x"));
  assert.equal(await button(page, "View draft.sql").count(), 1);
  assert.equal(await tab.count(), 0);
  await pressDetachedF6();
  await page.waitForFunction(() => window.fixtureDocumentPopup.document
    .querySelector('.text-window[data-editing=true] .cm-editor') === window.fixtureDocumentEditor);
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
  await button(page.getByRole("navigation", { name: "Open documents" }), "Close tab draft.sql").press("Enter");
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
  console.log("Verified SQL mode switching in a detached tab, plus drafts, selection, scrolling, undo, and unsaved-change confirmation through reattachment.");

  await button(page, "Files").click();
  await open("reference.md", "F4");
  const referenceEditor = button(page, "Edit reference.md");
  const activeSurface = page.locator("[data-document-id] .text-window:not([hidden]):visible");
  const draftInput = activeSurface.locator(".cm-content");
  await draftInput.waitFor();
  const editorId = await activeSurface.evaluate((surface) => surface.closest("[data-document-id]").dataset.documentId);
  await draftInput.fill("# Unsaved heading\n\n- [ ] Follow up");
  await draftInput.press("F6");
  await activeSurface.getByRole("heading", { name: "Unsaved heading", exact: true }).waitFor();
  assert.equal(await activeSurface.evaluate((surface) => surface.closest("[data-document-id]").dataset.documentId), editorId);
  assert.equal(await viewerTab.count(), 2);
  assert.equal(await referenceEditor.count(), 0);
  assert.equal(await activeSurface.getByRole("checkbox").isDisabled(), true);
  await activeSurface.press("Control+s");
  if (folder) assert.equal(await readFile(join(folder, "reference.md"), "utf8"), guide);
  else assert.equal(await page.evaluate(() => window.fixtureDocumentWrites), 0);
  await activeSurface.press("F6");
  await draftInput.waitFor();
  assert.match(await draftInput.textContent(), /# Unsaved heading/);

  await referenceEditor.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Move to New Window", exact: true }).click();
  await page.waitForFunction((id) => window.fixtureDocumentPopup?.document.querySelector(`[data-document-id="${id}"] .cm-content`), editorId);
  if (folder) {
    const nativeState = (method) => page.evaluate(({ id, method }) =>
      window.__TAURI_INTERNALS__.invoke(`plugin:window|${method}`, { label: `document-${id}` }), { id: editorId, method });
    const frameButton = (label) => page.evaluate((label) => {
      const frame = window.fixtureDocumentPopup.document.querySelector(".dialog-window-titlebar");
      frame.querySelector(`button[aria-label="${label}"]`).click();
    }, label);
    await page.waitForFunction(() => window.fixtureDocumentPopup?.document.querySelector(".dialog-window-titlebar .window-title-text")?.textContent === "reference.md");
    assert.equal(await nativeState("is_decorated"), false);
    await page.waitForFunction(() => window.fixtureDocumentPopup.document.querySelectorAll(".tool-window-resize-edge").length === 7);
    await frameButton("Maximize window");
    await page.waitForFunction(() => window.fixtureDocumentPopup.document.querySelector('button[aria-label="Restore window"]'));
    assert.equal(await nativeState("is_maximized"), true);
    await frameButton("Restore window");
    await page.waitForFunction(() => window.fixtureDocumentPopup.document.querySelector('button[aria-label="Maximize window"]'));
    await frameButton("Close window");
    await page.waitForFunction(() => [...window.fixtureDocumentPopup.document.querySelectorAll("dialog[open] h2")]
      .some((title) => title.textContent === "Unsaved changes"));
    await page.evaluate(() => [...window.fixtureDocumentPopup.document.querySelectorAll("dialog[open] button")]
      .find((button) => button.textContent === "Keep editing").click());
    assert.equal(await page.evaluate(() => window.fixtureDocumentPopup.closed), false);
  }
  await pressDetachedF6();
  await page.waitForFunction((id) => window.fixtureDocumentPopup?.document
    .querySelector(`[data-document-id="${id}"] .text-window[data-editing=false] .markdown h1`)?.textContent === "Unsaved heading", editorId);
  await pressDetachedF6();
  await page.waitForFunction((id) => window.fixtureDocumentPopup?.document
    .querySelector(`[data-document-id="${id}"] .text-window[data-editing=true] .source-surface:not([hidden]) .cm-content`)
    ?.textContent?.includes("# Unsaved heading"), editorId);
  await page.evaluate(() => {
    [...window.fixtureDocumentPopup.document.querySelectorAll("button")]
      .find((node) => node.textContent.trim() === "Move to Main Window").click();
  });
  await draftInput.waitFor();
  await viewerTab.click();
  await activeSurface.getByRole("heading", { name: "Reference", exact: true }).waitFor();
  await activeSurface.press("F6");
  await draftInput.waitFor();
  assert.match(await draftInput.textContent(), /# Reference/);
  await draftInput.fill("# Other draft");
  await draftInput.press("F6");
  await activeSurface.getByRole("heading", { name: "Other draft", exact: true }).waitFor();
  await button(activeSurface, "Close document").click();
  await button(unsaved, "Discard changes").click();
  await referenceEditor.click();
  assert.match(await draftInput.textContent(), /# Unsaved heading/);
  await button(activeSurface, "Close document").click();
  await button(unsaved, "Discard changes").click();
  console.log("Verified same-tab Markdown F6, independent drafts, read-only Preview, and detached mode switching.");
}

async function testBottomStrip(page) {
  const windows = await page.evaluate(() => /Windows/.test(navigator.userAgent));
  const separator = windows ? "\\" : "/";
  const root = windows ? "C:\\fixture" : "/fixture";
  const folder = (name) => `${name}${separator}docs`;
  const bar = page.getByRole("navigation", { name: "Open documents" });
  const filesTab = bar.getByRole("button", { name: "Files", exact: true });
  async function open(part, name) {
    if (await filesTab.isVisible()) await filesTab.click();
    const address = await editPaneAddress(page, "left");
    await address.fill(`${root}${separator}${part}`);
    await address.press("Enter");
    const list = page.locator("#left-files");
    await page.waitForFunction((path) => document.getElementById("left-path")?.dataset.path === path, `${root}${separator}${part}`);
    await list.locator(`[data-tooltip=${JSON.stringify(name)}]`).click();
    await list.press("F3");
    await page.locator(`.text-window:not([hidden])[aria-label=${JSON.stringify(name)}]`).waitFor();
  }
  await open(folder("one"), "context.md");
  await open(folder("two"), "context.md");
  const contextTab = (part) => bar.getByRole("button", { name: `View context.md (${folder(part)})`, exact: true });
  assert.equal(await contextTab("one").locator(".document-tab-folder").textContent(), folder("one"));
  assert.equal(await contextTab("two").getAttribute("data-tooltip"), `${root}${separator}${folder("two")}${separator}context.md`);
  await open(folder("two"), longName);
  const last = bar.getByRole("button", { name: `View ${longName}`, exact: true });
  assert.equal(await last.locator(".document-tab-folder").count(), 0);
  await page.setViewportSize({ width: 365, height: 570 });
  const strip = bar.locator(".document-tab-scroll");
  const close = bar.getByRole("button", { name: `Close tab ${longName}`, exact: true });
  await close.waitFor();
  await page.waitForFunction(() => {
    const strip = document.querySelector(".document-tab-scroll").getBoundingClientRect();
    const tab = document.querySelector(".document-strip-tab[data-active]").getBoundingClientRect();
    return tab.left >= strip.left - 1 && tab.right <= strip.right + 1;
  });
  assert.equal(await strip.evaluate((node) => node.scrollWidth > node.clientWidth), true);
  assert.ok((await filesTab.boundingBox()).x < (await strip.boundingBox()).x);
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    await close.press("Shift+Tab");
    assert.equal(await last.evaluate((node) => node.matches(":focus-visible") && getComputedStyle(node).outlineStyle === "solid"), true);
    assert.notEqual(await last.evaluate((node) => getComputedStyle(node.parentElement).boxShadow), "none");
  }
  await close.click();
  await last.waitFor({ state: "detached" });
  console.log("Verified a scrollable document strip, shortest distinct folder suffixes, full paths, and active-tab controls.");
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
      window.fixtureDocumentWrites = 0;
      const path = /Windows/.test(navigator.userAgent) ? "C:\\fixture" : "/fixture";
      const entries = Object.entries(files).map(([name, text]) => ({ name, size: text.length, directory: false,
        hidden: false, link: false, modified: null }));
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 1,
        invoke: async (command, args) => {
          if (command === "locations") return [{ label: "Home", path }];
          if (command === "list_directory") return { path: args.path, parent: null, entries, omitted: 0 };
          if (command === "read_text") return { text: files[args.name], encoding: "utf8" };
          if (command === "read_bytes") {
            const data = Array.from(new TextEncoder().encode(files[args.name] ?? ""));
            return { length: data.length, data };
          }
          if (command === "file_icons") return [];
          if (command === "save_text") window.fixtureDocumentWrites++;
          return null;
        },
      };
    }, { ...files, "context.md": guide, [longName]: guide });
    await page.goto("http://dirlume.test/");
    await testDocumentTabs(page);
    await testBottomStrip(page);
    for (const keys of [["Ctrl+Shift+F6"], []]) {
      await page.evaluate((keys) => {
        const key = "dirlume.preferences.v1";
        const preferences = JSON.parse(localStorage.getItem(key) ?? "{}");
        preferences.profileBindings = null;
        preferences.activeShortcutScheme = "fixture";
        preferences.shortcutSchemes = [{ id: "fixture", name: "Fixture", bindings: { switchDocumentMode: keys } }];
        localStorage.setItem(key, JSON.stringify(preferences));
      }, keys);
      await page.reload();
      const pane = page.getByRole("listbox", { name: "left files", exact: true });
      await pane.locator('[data-tooltip="reference.md"]').click();
      await pane.press("F6");
      const rename = page.getByRole("dialog", { name: "Rename or move", exact: true });
      await rename.getByRole("button", { name: "Cancel", exact: true }).click();
      await pane.press("F4");
      const surface = page.locator(".text-window:not([hidden])");
      const source = surface.locator(".cm-content");
      await source.press("F6");
      assert.equal(await source.isVisible(), true);
      await source.press("Control+Shift+F6");
      if (keys.length) await surface.getByRole("heading", { name: "Reference", exact: true }).waitFor();
      else assert.equal(await source.isVisible(), true);
      await surface.getByRole("button", { name: "Close document", exact: true }).click();
    }
    console.log("Verified remapped and disabled Markdown mode switching and the file-pane F6 command.");
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await testBrowser();
