import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { editPaneAddress } from "./pane-address-smoke.mjs";

const draft = Array.from({ length: 180 }, (_, index) => "Line " + (index + 1)).join("\n") + "\n";
const guide = "# Reference\n\n- [ ] Follow up\n\n" + Array.from({ length: 120 }, (_, index) => "Paragraph " + (index + 1)).join("\n\n");
const files = { "draft.sql": draft, "reference.md": guide };
const longName = "review-notes-with-a-name-that-uses-the-full-width-of-the-document-tab.md";
const reorderNames = ["reorder-a.txt", "reorder-b.txt", "reorder-c.txt", "reorder-d.txt"];

export async function testDocumentTabs(page, folder, navigate) {
  const mac = await page.evaluate(() => navigator.userAgent.includes("Macintosh"));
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
  await editor.press(mac ? "Meta+ArrowDown" : "Control+End");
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
  const scrollBeforeDetach = await editor.evaluate((content) => content.closest(".cm-scroller").scrollTop);
  assert.ok(scrollBeforeDetach > 0);
  await menu("Move to New Window");
  await page.waitForFunction((scrollBeforeDetach) => {
    const popup = window.fixtureDocumentPopup;
    const editor = popup?.document.querySelector(".cm-editor");
    if (editor !== window.fixtureDocumentEditor) return false;
    const scroller = editor.querySelector(".cm-scroller");
    const expected = Math.min(scrollBeforeDetach, scroller.scrollHeight - scroller.clientHeight);
    return expected > 0 && Math.abs(scroller.scrollTop - expected) <= 80;
  }, scrollBeforeDetach);
  const detached = await page.evaluate(() => {
    const popup = window.fixtureDocumentPopup;
    return {
      open: !popup.closed,
      copies: document.querySelectorAll(".text-window[data-editing=true] .cm-editor").length,
      text: popup.document.querySelector(".cm-content").textContent,
      selection: popup.document.getSelection()?.toString(),
    };
  });
  assert.equal(detached.open, true);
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
  await editor.press(mac ? "Meta+Z" : "Control+Z");
  assert.ok((await editor.textContent()).endsWith("Line 180"));
  await editor.press(mac ? "Meta+Shift+Z" : "Control+Y");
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

async function testSaveAvailability(page) {
  const name = "save-availability.txt";
  const list = page.getByRole("listbox", { name: "left files", exact: true });
  const editor = page.getByRole("region", { name, exact: true });
  const content = editor.getByLabel(`Edit ${name}`, { exact: true });
  const save = editor.locator(".document-shortcuts").getByRole("button", { name: /\bSave$/ });
  const primary = await page.evaluate(() => /Macintosh/.test(navigator.userAgent) ? "Meta" : "Control");
  const writes = () => page.evaluate(() => window.fixtureDocumentWrites);
  const dimmed = () => save.evaluate((button) => {
    const style = getComputedStyle(button);
    return Number(style.opacity) < 0.75 && style.borderTopStyle !== "dashed";
  });
  await list.locator(`[data-tooltip="${name}"]`).click();
  await list.press("F4");
  await editor.getByText("Saved text", { exact: true }).waitFor();
  for (const [index, colorScheme] of ["light", "dark"].entries()) {
    await page.emulateMedia({ colorScheme });
    await page.waitForFunction((theme) => document.documentElement.dataset.theme === theme, colorScheme);
    assert.ok(await save.isDisabled() && await dimmed());
    await content.press(`${primary}+s`);
    assert.equal(await writes(), index);
    await content.press("End");
    await page.keyboard.insertText(` ${colorScheme}`);
    await save.locator("xpath=self::button[not(@disabled)]").waitFor();
    assert.equal(await dimmed(), false);
    await save.click();
    await save.locator("xpath=self::button[@disabled]").waitFor();
    assert.equal(await writes(), index + 1);
    assert.ok(await dimmed());
    const savedText = await content.textContent();
    await content.press("End");
    await page.keyboard.insertText(" unsaved edit");
    await save.locator("xpath=self::button[not(@disabled)]").waitFor();
    await content.press(`${primary}+z`);
    assert.equal(await content.textContent(), savedText);
    await save.locator("xpath=self::button[@disabled]").waitFor();
    await content.press(`${primary}+s`);
    assert.equal(await writes(), index + 1);
  }
  await editor.getByRole("button", { name: "Close document", exact: true }).click();
  await editor.waitFor({ state: "hidden" });
  await page.emulateMedia({ colorScheme: null });
  await page.evaluate(() => { window.fixtureDocumentWrites = 0; });
  console.log("Verified disabled text-editor Save before changes, after saving, and after Undo in both themes.");
}

async function testSaveAndClose(page) {
  const list = page.getByRole("listbox", { name: "left files", exact: true });
  const unsaved = page.getByRole("dialog", { name: "Unsaved changes", exact: true });
  const button = (scope, name) => scope.getByRole("button", { name, exact: true });
  for (const name of ["save-and-close.txt", "paged-save-and-close.txt"]) {
    const editor = page.getByRole("region", { name, exact: true });
    const contents = editor.getByLabel(`Edit ${name}`, { exact: true });
    const open = async () => {
      await list.locator(`[data-tooltip="${name}"]`).click();
      await list.press("F4");
      await contents.waitFor();
    };
    const close = () => button(editor, "Close document").click();

    await open();
    await close();
    await editor.waitFor({ state: "hidden" });
    assert.equal(await unsaved.count(), 0);
    await open();
    await contents.fill("Discarded draft");
    await close();
    await unsaved.getByText(`What would you like to do with the unsaved changes to ${name}?`, { exact: true }).waitFor();
    assert.ok(await button(unsaved, "Keep editing").evaluate((node) => node === document.activeElement));
    await button(unsaved, "Keep editing").click();
    assert.equal(await contents.textContent(), "Discarded draft");
    await close();
    await button(unsaved, "Discard changes").click();
    await editor.waitFor({ state: "hidden" });
    await open();
    assert.equal(await contents.textContent(), "Original text");

    await contents.fill("The saved draft");
    await page.evaluate(() => { window.saveAndCloseFixture.failNext = true; });
    await close();
    await button(unsaved, "Save and close").click();
    await unsaved.waitFor({ state: "hidden" });
    await editor.getByRole("alert").getByText("Fixture write failed.", { exact: true }).waitFor();
    assert.equal(await contents.textContent(), "The saved draft");
    await close();
    await button(unsaved, "Save and close").click();
    await editor.waitFor({ state: "hidden" });
    await open();
    assert.equal(await contents.textContent(), "The saved draft");
    await close();
    await editor.waitFor({ state: "hidden" });
  }
  await page.evaluate(() => { window.fixtureDocumentWrites = 0; });
  console.log("Verified Save and close, Keep editing, Discard changes, and retry after a write failure in both text editors.");
}

async function testBottomStrip(page) {
  const windows = await page.evaluate(() => /Windows/.test(navigator.userAgent));
  const separator = windows ? "\\" : "/";
  const root = windows ? "C:\\fixture" : "/fixture";
  const folder = (name) => `${name}${separator}docs`;
  const bar = page.getByRole("navigation", { name: "Open documents" });
  const filesTab = bar.getByRole("button", { name: "Files", exact: true });
  async function open(part, name) {
    await page.bringToFront();
    if (await filesTab.isVisible()) {
      await filesTab.click();
      await page.waitForFunction(() => document.activeElement?.matches(".workspace .file-list"));
    }
    const path = `${root}${separator}${part}`;
    const breadcrumb = page.locator("#left-path");
    if (await breadcrumb.getAttribute("data-path") !== path) {
      const address = await editPaneAddress(page, "left");
      await address.fill(path);
      await address.press("Enter");
      await page.waitForFunction((path) => document.getElementById("left-path")?.dataset.path === path, path);
    }
    const list = page.locator("#left-files");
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
  const rightPath = await page.locator("#right-path").getAttribute("data-path");
  const tabMenu = page.getByRole("menu", { name: "Document tab actions", exact: true });
  await filesTab.click();
  const left = page.locator("#left-pane");
  await left.getByRole("button", { name: "Filter folder", exact: true }).click();
  const filter = left.getByLabel("Filter left folder", { exact: true });
  await filter.fill("unmatched fixture filter");
  await left.locator('[data-tooltip="context.md"]').waitFor({ state: "hidden" });
  for (const [part, keyboard] of [["two", false], ["one", true]]) {
    if (keyboard) await contextTab(part).press("Shift+F10");
    else await contextTab(part).click({ button: "right" });
    const reveal = tabMenu.getByRole("menuitem", { name: "Show in Files", exact: true });
    assert.equal(await reveal.locator("svg").count(), 1);
    if (keyboard) await reveal.press("Enter");
    else await reveal.click();
    await page.waitForFunction((path) => document.getElementById("left-path")?.dataset.path === path &&
      document.activeElement?.id === "left-files" &&
      document.getElementById(document.activeElement.getAttribute("aria-activedescendant"))?.dataset.tooltip === "context.md",
      `${root}${separator}${folder(part)}`);
    assert.equal(await page.locator("#right-path").getAttribute("data-path"), rightPath);
    assert.equal(await contextTab(part).count(), 1);
  }
  assert.equal(await filter.inputValue(), "");
  await page.evaluate(() => { window.documentDeletionFixture.omit = "context.md"; });
  await contextTab("two").press("Shift+F10");
  await tabMenu.getByRole("menuitem", { name: "Show in Files", exact: true }).click();
  await page.getByText("Item no longer found: context.md", { exact: true }).waitFor();
  await page.waitForFunction(() => document.activeElement?.classList.contains("document-files-tab"));
  await page.evaluate(() => { window.documentDeletionFixture.omit = undefined; });
  await last.click();
  const inactive = contextTab("one").locator("..");
  const inactiveClose = inactive.getByRole("button", { name: "Close tab context.md", exact: true });
  const contour = (tab) => tab.locator(".document-tab-contour");
  const stripBounds = () => bar.locator(".document-strip-tab").evaluateAll((tabs) =>
    tabs.map((tab) => [tab.getBoundingClientRect().left, tab.getBoundingClientRect().width]));
  const visibleClose = (button) => button.evaluate((node) => getComputedStyle(node).opacity === "1");
  for (const colorScheme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme });
    await page.mouse.move(12, 120);
    const bounds = await stripBounds();
    assert.equal(await inactive.evaluate((node) => getComputedStyle(node, "::before").visibility), "visible");
    assert.equal(await visibleClose(inactiveClose), false);
    await contextTab("one").hover();
    await contour(inactive).waitFor();
    assert.ok(await visibleClose(inactiveClose));
    assert.deepEqual(await stripBounds(), bounds);
    assert.equal(await last.getAttribute("aria-pressed"), "true");
    await page.mouse.move(12, 120);
    await contour(inactive).waitFor({ state: "hidden" });
  }
  await contextTab("one").press("Tab");
  assert.ok(await inactiveClose.evaluate((node) => node.matches(":focus-visible")));
  assert.ok(await visibleClose(inactiveClose));
  await inactiveClose.press("Enter");
  await inactiveClose.waitFor({ state: "detached" });
  assert.equal(await last.getAttribute("aria-pressed"), "true");
  assert.ok(await last.evaluate((node) => node === document.activeElement));
  await open(folder("one"), "context.md");
  await last.click();
  await contextTab("one").hover();
  await inactiveClose.click();
  await inactiveClose.waitFor({ state: "detached" });
  assert.equal(await last.getAttribute("aria-pressed"), "true");
  await open(folder("one"), "context.md");
  await last.click();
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
    assert.ok(await contour(last.locator("..")).isVisible());
  }
  await close.click();
  await last.waitFor({ state: "detached" });
  console.log("Verified a scrollable document strip, distinct folder suffixes, full paths, and stable hover and keyboard close controls in both themes.");
}

export async function testTabReordering(page, folder, navigate) {
  const [a, b, c, d] = reorderNames.map((name, index) => `${index === 2 ? "Edit" : "View"} ${name}`);
  if (folder) {
    for (const name of reorderNames) await writeFile(join(folder, name), name);
    await navigate("left", folder);
  }
  const strip = page.getByRole("navigation", { name: "Open documents", exact: true });
  const files = strip.getByRole("button", { name: "Files", exact: true });
  const tab = (area, name) => area.getByRole("button", { name, exact: true });
  const fileList = page.locator("#left-files");
  const surface = page.locator(".text-window:not([hidden])");
  const menu = async (area, name, action) => {
    await tab(area, name).press("Shift+F10");
    await page.getByRole("menuitem", { name: action, exact: true }).click();
  };
  const order = (area) => area.getByRole("button", { name: /^(Edit|View) reorder-/ }).evaluateAll((buttons) =>
    buttons.map((button) => button.getAttribute("aria-label")));
  const mark = page.locator("[data-document-insert]");
  const drag = async (area, source, target, edge, cancel = false) => {
    const from = await tab(area, source).boundingBox();
    const to = await tab(area, target).boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width * (edge === "before" ? .25 : .75), to.y + to.height / 2, { steps: 8 });
    await mark.waitFor();
    assert.equal(await mark.getAttribute("data-document-insert"), edge);
    assert.ok(await mark.evaluate((element) => getComputedStyle(element, "::after").width === "3px"));
    if (cancel) await page.keyboard.press("Escape");
    await page.mouse.up();
    await mark.waitFor({ state: "detached" });
  };

  for (const [index, name] of reorderNames.entries()) {
    if (await files.isVisible()) await files.click();
    await fileList.locator(`[data-tooltip="${name}"]`).click();
    await fileList.press(index === 2 ? "F4" : "F3");
    await surface.waitFor();
  }
  const filesX = (await files.boundingBox()).x;
  await drag(strip, d, b, "before");
  assert.deepEqual(await order(strip), [a, d, b, c]);
  await tab(strip, c).click();
  const input = surface.locator(".cm-content");
  await input.fill("Unsaved reorder draft");
  await drag(strip, c, a, "before");
  assert.deepEqual(await order(strip), [c, a, d, b]);
  await drag(strip, c, b, "after");
  assert.deepEqual(await order(strip), [a, d, b, c]);
  assert.equal(await input.textContent(), "Unsaved reorder draft");
  await drag(strip, c, a, "before", true);
  assert.deepEqual(await order(strip), [a, d, b, c]);
  assert.equal((await files.boundingBox()).x, filesX);
  await menu(strip, d, "Move Tab Right");
  assert.deepEqual(await order(strip), [a, b, d, c]);
  assert.ok(await tab(strip, d).evaluate((button) => document.activeElement === button));

  await menu(strip, a, "Split Right");
  const first = page.getByRole("navigation", { name: "Document group 1", exact: true });
  const second = page.getByRole("navigation", { name: "Document group 2", exact: true });
  await menu(first, b, "Move to Other Group");
  const before = await order(first);
  assert.deepEqual(await order(second), [a, b]);
  await drag(second, b, a, "before");
  assert.deepEqual(await order(second), [b, a]);
  assert.deepEqual(await order(first), before);

  if (!folder) {
    await page.reload();
    await second.waitFor();
    assert.deepEqual(await order(second), [b, a]);
    assert.deepEqual(await order(first), before);
  } else {
    await tab(first, c).click();
    await page.locator('.text-window[data-editing=true]:not([hidden]) .cm-content').press("Control+s");
    const file = join(folder, reorderNames[2]);
    for (let attempt = 0; attempt < 40 && await readFile(file, "utf8") !== "Unsaved reorder draft"; attempt++) await setTimeout(100);
    assert.equal(await readFile(file, "utf8"), "Unsaved reorder draft");
    await tab(second, b).click();
  }
  console.log("Verified tab insertion, cancellation, draft retention, keyboard reordering, and independent group order.");
}

async function testTabCloseMenu(page) {
  const [first, second, draft, detached] = reorderNames;
  const strip = page.getByRole("navigation", { name: "Open documents", exact: true });
  const group = (number) => page.getByRole("navigation", { name: `Document group ${number}`, exact: true });
  const tab = (parent, name, editing = false) => parent.getByRole("button", { name: `${editing ? "Edit" : "View"} ${name}`, exact: true });
  const files = page.locator("#left-files");
  const surface = page.locator(".text-window[data-editing=true]:not([hidden]) .cm-content");
  const confirmation = page.getByRole("dialog", { name: "Unsaved changes", exact: true });
  const menu = page.getByRole("menu", { name: "Document tab actions", exact: true });
  const action = (name) => menu.getByRole("menuitem", { name, exact: true });
  async function open(name, editing = false) {
    const show = strip.getByRole("button", { name: "Files", exact: true });
    if (await show.isVisible()) await show.click();
    await files.locator(`[data-tooltip="${name}"]`).click();
    await files.press(editing ? "F4" : "F3");
  }
  async function openMenu(target, keyboard = true) {
    if (keyboard) await target.press("Shift+F10");
    else await target.click({ button: "right" });
    await menu.waitFor();
  }
  async function checkMenuLayout(target = menu) {
    const sizing = await target.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const controls = [...element.querySelectorAll('[role="menuitem"]')];
      const icons = controls.map((button) => button.querySelector('.menu-entry-icon[aria-hidden="true"]')?.getBoundingClientRect().left);
      const widest = Math.max(...controls.map((button) => {
        const style = getComputedStyle(button);
        const icon = button.querySelector(".menu-entry-icon");
        const text = button.querySelector(".menu-entry-label");
        const range = element.ownerDocument.createRange();
        range.selectNodeContents(text);
        return range.getBoundingClientRect().width + icon.getBoundingClientRect().width +
          [getComputedStyle(icon).marginInlineEnd, style.paddingInlineStart, style.paddingInlineEnd, style.borderInlineStartWidth, style.borderInlineEndWidth]
            .reduce((width, value) => width + Number.parseFloat(value), 0);
      }));
      const style = getComputedStyle(element);
      const menuPadding = Number.parseFloat(style.paddingInlineStart) + Number.parseFloat(style.paddingInlineEnd) +
        Number.parseFloat(style.borderInlineStartWidth) + Number.parseFloat(style.borderInlineEndWidth);
      return { sameIconColumn: icons.every((left) => left !== undefined && left === icons[0]),
        excess: bounds.width - widest - menuPadding, contained: bounds.left >= 4 && bounds.right <= innerWidth - 4 + 1 };
    });
    assert.ok(sizing.sameIconColumn && sizing.contained && sizing.excess <= 2, JSON.stringify(sizing));
  }

  await page.evaluate(() => localStorage.removeItem("dirlume.workspace.v1"));
  await page.reload();
  await open(draft, true);
  await surface.fill("Unsaved tab-menu draft");
  await open(first);
  await open(second);
  await tab(strip, draft, true).hover();
  await strip.getByRole("button", { name: `Close tab ${draft}`, exact: true }).click();
  await confirmation.getByText(draft, { exact: true }).waitFor();
  assert.equal(await tab(strip, second).getAttribute("aria-pressed"), "true");
  await confirmation.getByRole("button", { name: "Keep editing", exact: true }).click();
  assert.equal(await tab(strip, second).getAttribute("aria-pressed"), "true");
  await tab(strip, draft, true).click();
  assert.equal(await surface.textContent(), "Unsaved tab-menu draft");
  await tab(strip, second).click();
  await openMenu(tab(strip, first), false);
  await checkMenuLayout();
  await action("Close").click();
  await tab(strip, first).waitFor({ state: "detached" });
  assert.equal(await tab(strip, second).getAttribute("aria-pressed"), "true");

  await open(first);
  await open(detached);
  await openMenu(tab(strip, detached));
  const [popup] = await Promise.all([page.waitForEvent("popup"), action("Move to New Window").click()]);
  await popup.getByRole("button", { name: "Move to Main Window", exact: true }).waitFor();
  await page.bringToFront();
  await openMenu(tab(strip, second));
  await action("Split Right").click();
  await group(2).waitFor();
  await openMenu(tab(group(1), draft, true));
  await action("Close").click();
  await confirmation.getByText(draft, { exact: true }).waitFor();
  await confirmation.getByRole("button", { name: "Keep editing", exact: true }).click();
  assert.equal(await surface.textContent(), "Unsaved tab-menu draft");

  await page.setViewportSize({ width: 420, height: 640 });
  await openMenu(tab(group(2), second), false);
  await checkMenuLayout();
  await action("Close Others").click();
  await confirmation.getByText(draft, { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await confirmation.waitFor({ state: "hidden" });
  await tab(group(1), first).waitFor();
  await tab(group(2), second).waitFor();
  await openMenu(tab(group(2), second));
  await action("Close Others").click();
  await confirmation.getByRole("button", { name: "Discard changes", exact: true }).click();
  await tab(strip, second).waitFor();
  assert.equal(await tab(strip, first).count(), 0);
  assert.equal(await tab(strip, draft, true).count(), 0);
  await openMenu(tab(strip, second));
  assert.equal(await action("Close Others").isDisabled(), true);
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 1150, height: 780 });
  await open(draft, true);
  await surface.fill("Second draft");
  await open(first);
  await openMenu(tab(strip, first));
  await action("Split Right").click();
  const splitFirst = tab(page.locator(".document-workspace"), first);
  await openMenu(splitFirst);
  await action("Close All").click();
  await confirmation.getByText(draft, { exact: true }).waitFor();
  await confirmation.getByRole("button", { name: "Keep editing", exact: true }).click();
  assert.equal(await surface.textContent(), "Second draft");
  await splitFirst.waitFor();
  await openMenu(splitFirst);
  await action("Close All").click();
  await confirmation.getByRole("button", { name: "Discard changes", exact: true }).click();
  await page.waitForFunction(() => document.activeElement?.id === "left-files");
  assert.ok(!popup.isClosed());
  await tab(popup, detached).press("Shift+F10");
  const popupMenu = popup.getByRole("menu", { name: "Document tab actions", exact: true });
  assert.equal(await popupMenu.getByRole("menuitem", { name: "Close Others", exact: true }).isDisabled(), true);
  await Promise.all([popup.waitForEvent("close"), popupMenu.getByRole("menuitem", { name: "Close All", exact: true }).click()]);

  await page.setViewportSize({ width: 365, height: 600 });
  await page.evaluate(() => localStorage.setItem("dirlume.preferences.v1", JSON.stringify({ language: "uk" })));
  await page.reload();
  await open(first);
  await page.locator(".document-strip-tab > button").first().press("Shift+F10");
  const localizedMenu = page.getByRole("menu", { name: "Дії з вкладкою документа", exact: true });
  assert.equal(await localizedMenu.getByRole("menuitem", { name: "Закрити інші", exact: true }).isDisabled(), true);
  await checkMenuLayout(localizedMenu);
  await localizedMenu.getByRole("menuitem", { name: "Закрити", exact: true }).click();
  await page.waitForFunction(() => document.activeElement?.id === "left-files");
  console.log("Verified the compact tab menu, icons, window-scoped close actions, and cancellation of unsaved draft batches.");
}

async function testDeletingOpenDocuments(page) {
  const markModifier = await page.evaluate(() => /Macintosh/.test(navigator.userAgent) ? "Meta" : "Control");
  const pane = page.locator("#left-files");
  const bar = page.getByRole("navigation", { name: "Open documents", exact: true });
  const filesTab = bar.getByRole("button", { name: "Files", exact: true });
  const tab = (name) => bar.getByRole("button", { name: new RegExp(`^(?:Edit|View) ${name.replace(".", "\\.")}$`) });
  const row = (name) => pane.locator(`[data-tooltip=${JSON.stringify(name)}]`);
  const button = (parent, name) => parent.getByRole("button", { name, exact: true });
  const dialog = (name) => page.getByRole("dialog", { name, exact: true });
  const editor = (name) => page.locator(`.text-window[data-editing=true][aria-label=${JSON.stringify(name)}]`);
  async function show(name, key) {
    if (await filesTab.isVisible()) await filesTab.click();
    await row(name).click();
    await pane.press(key);
    await tab(name).waitFor();
  }

  await show("trash-open.txt", "F3");
  await filesTab.click();
  await row("trash-open.txt").click();
  await pane.press("F8");
  await dialog("Move to Trash").getByText("The open document tab will close.", { exact: true }).waitFor();
  await button(dialog("Move to Trash"), "Move to Trash").click();
  await tab("trash-open.txt").waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => window.documentDeletionFixture.requests.at(-1).permanent), false);

  await show("remove-draft.txt", "F4");
  await editor("remove-draft.txt").locator(".cm-content").fill("Keep my draft on cancel");
  await editor("remove-draft.txt").getByText("Modified", { exact: true }).waitFor();
  await show("keep-failed.txt", "F3");
  await filesTab.click();
  for (const name of ["remove-draft.txt", "keep-failed.txt"]) {
    await row(name).click({ modifiers: [markModifier] });
    await row(name).and(pane.getByRole("option", { selected: true })).waitFor();
  }
  await pane.press("Shift+Delete");
  const permanent = dialog("Delete permanently");
  await permanent.getByText("This action cannot be undone.", { exact: true }).waitFor();
  await permanent.getByText("The selected items will be deleted directly.", { exact: true }).waitFor();
  await permanent.getByText("The affected document tabs will close.", { exact: true }).waitFor();
  await permanent.getByText("Confirming will discard unsaved edits in the affected tabs.", { exact: true }).waitFor();
  await button(permanent, "Cancel").click();
  assert.equal(await page.evaluate(() => window.documentDeletionFixture.requests.length), 1);
  await tab("remove-draft.txt").click();
  await editor("remove-draft.txt").getByText("Keep my draft on cancel").waitFor();
  await filesTab.click();
  await row("remove-draft.txt").click();
  await pane.press("Shift+Delete");
  await button(permanent, "Delete permanently").click();
  const results = dialog("Deletion results");
  await results.getByText("1 failed", { exact: true }).waitFor();
  await button(results, "Done").click();
  await tab("remove-draft.txt").waitFor({ state: "detached" });
  await tab("keep-failed.txt").waitFor();

  await show("external-clean.txt", "F3");
  await show("external-draft.txt", "F4");
  await editor("external-draft.txt").locator(".cm-content").fill("Draft to recover");
  await editor("external-draft.txt").getByText("Modified", { exact: true }).waitFor();
  await page.evaluate(() => window.documentDeletionFixture.block("external-clean.txt"));
  await page.waitForFunction(() => window.documentDeletionFixture.blockedProbe);
  await tab("external-clean.txt").waitFor();
  await page.evaluate(() => window.documentDeletionFixture.remove(["external-clean.txt", "external-draft.txt"]));
  await tab("external-clean.txt").waitFor({ state: "detached" });
  const draft = editor("external-draft.txt");
  await draft.getByText("This file was deleted. Save a copy to keep your edits.", { exact: true }).waitFor();
  await button(draft, "Save a copy").click();
  await button(dialog("Save a copy"), "Save a copy").click();
  await tab("external-draft-recovered.txt").waitFor();
  assert.equal(await page.evaluate(() => window.documentDeletionFixture.recovered), "Draft to recover");
  console.log("Verified document warnings, cancel, Trash, partial deletion, external removal, access errors, and draft recovery.");
}

export async function testBrowser(userAgent) {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({ userAgent, viewport: { width: 1280, height: 850 } });
    page.setDefaultTimeout(7000);
    await page.context().route("http://dirlume.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
    });
    await page.addInitScript((files) => {
      window.fixtureDocumentWrites = 0;
      const closeSave = window.saveAndCloseFixture = { failNext: false };
      const pagedName = "paged-save-and-close.txt";
      const pagedInfo = { id: 974, encoding: "utf8", length: 9 * 1024 * 1024, pageCount: 1 };
      let pagedDraft;
      function failSave() {
        if (!closeSave.failNext) return;
        closeSave.failNext = false;
        throw "Fixture write failed.";
      }
      const path = /Windows/.test(navigator.userAgent) ? "C:\\fixture" : "/fixture";
      const removed = new Set();
      const blocked = new Set();
      const watches = new Map();
      const notify = () => watches.forEach((changes) => changes.onmessage());
      window.documentDeletionFixture = {
        requests: [],
        block(name) { blocked.add(name); notify(); },
        remove(names) { names.forEach((name) => { removed.add(name); blocked.delete(name); }); notify(); },
      };
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 1,
        invoke: async (command, args) => {
          if (command === "locations") return [{ label: "Home", path }];
          if (command === "list_directory") {
            const entries = Object.entries(files).filter(([name]) => !removed.has(name) && name !== window.documentDeletionFixture.omit).map(([name, text]) =>
              ({ name, size: text.length, directory: false, hidden: false, link: false, modified: null }));
            return { path: args.path, parent: null, entries, omitted: 0 };
          }
          if (command === "watch_directory") watches.set(args.id, args.changes);
          if (command === "unwatch_directory") watches.delete(args.id);
          if (command === "local_document_present") {
            if (blocked.has(args.name)) {
              window.documentDeletionFixture.blockedProbe = true;
              throw new Error("Permission denied");
            }
            return !removed.has(args.name);
          }
          if (command === "delete_selection") {
            window.documentDeletionFixture.requests.push(args);
            const paths = args.relativePaths ?? args.names.map((name) => [name]);
            const removedPaths = paths.filter(([name]) => name !== "keep-failed.txt");
            for (const segments of removedPaths) {
              removed.add(segments[0]);
              args.onProgress.onmessage({ phase: "removed", segments });
            }
            const failed = paths.length - removedPaths.length;
            return { cancelled: false, removedPaths, availableAfter: null,
              selection: { files: paths.length, folders: 0, bytes: 0, availableBefore: null, incomplete: false },
              counts: { completed: removedPaths.length, failed, skipped: 0, unprocessed: 0 },
              failures: failed ? [{ path: "keep-failed.txt", message: "Fixture denied deletion" }] : [] };
          }
          if (command === "save_text_as") {
            window.documentDeletionFixture.recovered = args.text;
            files[args.path.split(/[/\\\\]/).at(-1)] = args.text;
          }
          if (command === "read_text") return { text: files[args.name], encoding: "utf8" };
          if (command === "open_local_text_pages" && args.name === pagedName) {
            pagedDraft = files[pagedName];
            return pagedInfo;
          }
          if (command === "read_text_window" && args.id === pagedInfo.id) return [{ firstLine: 1, text: pagedDraft }];
          if (command === "edit_text_page" && args.id === pagedInfo.id) {
            pagedDraft = args.text;
            return pagedDraft !== files[pagedName];
          }
          if (command === "save_text_pages" && args.id === pagedInfo.id) {
            failSave();
            files[pagedName] = pagedDraft;
            return pagedInfo;
          }
          if (command === "read_bytes") {
            const data = Array.from(new TextEncoder().encode(files[args.name] ?? ""));
            return { length: data.length, data };
          }
          if (command === "file_icons") return [];
          if (command === "save_text") {
            failSave();
            files[args.name] = args.text;
            window.fixtureDocumentWrites++;
          }
          return null;
        },
      };
    }, { ...files, "context.md": guide, "save-availability.txt": "Saved text", [longName]: guide,
      "save-and-close.txt": "Original text", "paged-save-and-close.txt": "Original text",
      ...Object.fromEntries([...reorderNames, "trash-open.txt", "remove-draft.txt", "keep-failed.txt",
        "external-clean.txt", "external-draft.txt"].map((name) => [name, name])) });
    await page.goto("http://dirlume.test/");
    await testSaveAvailability(page);
    await testSaveAndClose(page);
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
    await page.evaluate(() => localStorage.removeItem("dirlume.workspace.v1"));
    await page.evaluate(() => localStorage.removeItem("dirlume.preferences.v1"));
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.reload();
    await testTabReordering(page);
    await testTabCloseMenu(page);
    await page.evaluate(() => {
      localStorage.removeItem("dirlume.preferences.v1");
      localStorage.removeItem("dirlume.workspace.v1");
    });
    await page.setViewportSize({ width: 1280, height: 850 });
    await page.reload();
    await testDeletingOpenDocuments(page);
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await testBrowser();
