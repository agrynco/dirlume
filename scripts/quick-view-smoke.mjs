import assert from "node:assert/strict";
import { mkdir, open, readFile, utimes, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { editPaneAddress } from "./pane-address-smoke.mjs";
import { pickSource, sourcePicker } from "./pane-source-smoke-helpers.mjs";

const front = {
  "01-alpha.txt": "Text from the left pane.",
  "02-beta.txt": "Another file on the left.",
  "03-guide.md": "# Markdown heading\n\n- [ ] A read-only task",
  "04-page.html": '<h1 style="color: rgb(34, 85, 102)">HTML heading</h1><a href="https://external.invalid/link">A link</a>' +
    '<img src="https://external.invalid/pixel"><script>document.querySelector("h1").textContent = "Script ran";</script>',
  "05-image.png": null,
  "06-binary.bin": null,
  "09-large.exe": null,
  "10-utf16.txt": "UTF-16 file remains readable.",
  "11-large-text.txt": null,
  "12-middle.png": null,
  "13-last.png": null,
  "14-first.png": null,
  "15-corrupt.png": null,
  "docker-compose.yml": 'services:\n  app:\n    image: "fixture:latest" # preview comment\n',
  "example.ts": "const port = 8080;\n",
  "plain.unknown-preview-type": "Unrecognized source content.\n",
};
const binaryHeader = [0x4d, 0x5a, 0, 1, 9, 13, 10, 0xb3, 46, 116, 101, 120, 116];
const largeBytes = 9 * 1024 * 1024 + 3;
const middleByte = 16389;
const middleMarker = "MID";
const endMarker = "END";
const back = {
  "01-another.txt": "First file on the right.",
  "02-remember.txt": "Selected file on the right.",
  "03-right.png": null,
};
const viewerOrder = ["14-first.png", "12-middle.png", "13-last.png", "15-corrupt.png", "05-image.png"];
const modified = (name) => Date.UTC(2025, 0, 1, 0, 0, viewerOrder.length - viewerOrder.indexOf(name));
const toolbar = (page) => page.locator(".top-actions");
const toggle = (page) => toolbar(page).getByRole("button", { name: "Quick View", exact: true });
const list = (page, side) => page.getByRole("listbox", { name: side + " files", exact: true });
const row = (page, side, name) => list(page, side).locator('.file-row[data-tooltip="' + name + '"]');
const preview = (page, side) => page.locator(".quick-view-" + side);
const control = (surface, name) => surface.getByRole("button", { name, exact: true });

async function pngFixture(page, width = 520, height = 260) {
  const encoded = await page.evaluate(({ width, height }) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    context.fillStyle = "#25aac4";
    context.fillRect(0, 0, width, height);
    return canvas.toDataURL("image/png").split(",")[1];
  }, { width, height });
  return Buffer.from(encoded, "base64");
}

async function assertDivider(page, side) {
  const source = list(page, side);
  const target = preview(page, side === "left" ? "right" : "left");
  const divider = page.getByRole("separator", { name: "Pane divider", exact: true });
  const widths = async () => [
    (await page.locator("#" + side + "-pane").boundingBox()).width,
    (await target.boundingBox()).width,
  ];
  const initial = Number(await divider.getAttribute("aria-valuenow"));
  const [initialSource, initialTarget] = await widths();
  await source.focus();
  await page.keyboard.press("Control+ArrowLeft");
  await page.waitForFunction((value) => document.querySelector(".pane-divider").getAttribute("aria-valuenow") === String(value), initial - 1);
  const [movedSource, movedTarget] = await widths();
  assert.equal(movedSource < initialSource, side === "left");
  assert.equal(movedTarget < initialTarget, side === "right");
  await page.keyboard.press("Control+ArrowRight");
  await page.waitForFunction((value) => document.querySelector(".pane-divider").getAttribute("aria-valuenow") === String(value), initial);
  if (await page.evaluate(() => /Macintosh/.test(navigator.userAgent))) {
    await page.keyboard.press("Meta+ArrowLeft");
    await page.waitForFunction((value) => document.querySelector(".pane-divider").getAttribute("aria-valuenow") === String(value), initial - 1);
    await page.keyboard.press("Meta+ArrowRight");
    await page.waitForFunction((value) => document.querySelector(".pane-divider").getAttribute("aria-valuenow") === String(value), initial);
  }
}

async function checkViews(page) {
  const swap = await page.evaluate(() => /Mac/i.test(navigator.userAgent) ? "Meta+u" : "Control+u");
  const heading = (name) => preview(page, "right").getByRole("heading", { name, exact: true });
  const sourceButton = control(toolbar(page), "Source");
  const renderButton = control(toolbar(page), "Rendered");
  await row(page, "right", "02-remember.txt").click().catch(async (error) => {
    throw new Error(await page.locator("body").innerText(), { cause: error });
  });
  const path = await page.locator("#right-path").getAttribute("data-path");
  await row(page, "left", "01-alpha.txt").click();
  await page.keyboard.press("Control+q");
  await preview(page, "right").getByText(front["01-alpha.txt"], { exact: true }).waitFor();
  assert.equal(await toggle(page).getAttribute("aria-pressed"), "true");
  assert.equal(await list(page, "right").count(), 0);
  const rightPrevious = control(preview(page, "right"), "Previous File");
  const rightNext = control(preview(page, "right"), "Next File");
  assert.equal(await rightPrevious.isDisabled(), true);
  await page.keyboard.press("Alt+PageUp");
  assert.equal(await row(page, "left", "01-alpha.txt").getAttribute("data-current"), "true");
  await rightNext.click();
  await preview(page, "right").getByText(front["02-beta.txt"], { exact: true }).waitFor();
  assert.equal(await row(page, "left", "02-beta.txt").getAttribute("data-current"), "true");
  await page.keyboard.press("Alt+PageUp");
  await preview(page, "right").getByText(front["01-alpha.txt"], { exact: true }).waitFor();
  await page.keyboard.press("ArrowDown");
  await preview(page, "right").getByText(front["02-beta.txt"], { exact: true }).waitFor();
  await list(page, "left").press(swap);
  await preview(page, "left").getByText(front["02-beta.txt"], { exact: true }).waitFor();
  await page.waitForFunction(() => document.activeElement?.id === "right-files");
  await list(page, "right").press(swap);
  await preview(page, "right").getByText(front["02-beta.txt"], { exact: true }).waitFor();
  await assertDivider(page, "left");
  assert.equal(await preview(page, "right").getByText(front["02-beta.txt"], { exact: true }).isVisible(), true);
  await page.keyboard.press("Tab");
  assert.equal(await list(page, "left").evaluate((node) => node === document.activeElement), true);
  await page.keyboard.press("Control+q");
  await list(page, "right").waitFor();
  assert.equal(await toggle(page).getAttribute("aria-pressed"), "false");
  assert.equal(await page.locator("#right-path").getAttribute("data-path"), path);
  assert.equal(await row(page, "right", "02-remember.txt").getAttribute("data-current"), "true");
  await list(page, "left").press("Alt+PageDown");
  assert.equal(await row(page, "left", "02-beta.txt").getAttribute("data-current"), "true");

  await row(page, "right", "01-another.txt").click();
  await toggle(page).click();
  await preview(page, "left").getByText(back["01-another.txt"], { exact: true }).waitFor();
  await assertDivider(page, "right");
  await page.keyboard.press("ArrowDown");
  await preview(page, "left").getByText(back["02-remember.txt"], { exact: true }).waitFor();
  await page.keyboard.press("Alt+PageDown");
  const leftPreview = preview(page, "left");
  await leftPreview.getByRole("img", { name: "03-right.png", exact: true }).waitFor();
  assert.equal(await control(leftPreview, "Next File").isDisabled(), true);
  await page.keyboard.press("Alt+PageDown");
  assert.equal(await row(page, "right", "03-right.png").getAttribute("data-current"), "true");
  await control(leftPreview, "Previous File").click();
  await leftPreview.getByText(back["02-remember.txt"], { exact: true }).waitFor();
  const rightSort = page.locator('#right-pane button[data-tooltip="Sort by name"]');
  await rightSort.click();
  await control(leftPreview, "Next File").click();
  await leftPreview.getByText(back["01-another.txt"], { exact: true }).waitFor();
  assert.equal(await control(leftPreview, "Next File").isDisabled(), true);
  await rightSort.click();
  await row(page, "right", "01-another.txt").click();
  await preview(page, "left").getByText(back["01-another.txt"], { exact: true }).waitFor();
  await toggle(page).click();
  await list(page, "left").waitFor();
  assert.equal(await row(page, "left", "02-beta.txt").getAttribute("data-current"), "true");

  const leftFiles = list(page, "left");
  const currentRow = leftFiles.locator('[data-current="true"]');
  const markdown = row(page, "left", "03-guide.md");
  // The native sort smoke leaves a group that sorts Markdown after the other files.
  const index = (row) => row.evaluate((element) => Number(element.dataset.entryIndex));
  const distance = await index(markdown) - await index(currentRow);
  const direction = distance < 0 ? "ArrowUp" : "ArrowDown";
  for (let step = 0; step < Math.abs(distance); step++) await leftFiles.press(direction);
  await markdown.and(currentRow).waitFor();
  await leftFiles.press("Control+q");
  await heading("Markdown heading").waitFor().catch(async (error) => {
    throw new Error(await page.locator("body").innerText(), { cause: error });
  });
  assert.equal(await preview(page, "right").getByRole("checkbox").isDisabled(), true);
  await sourceButton.click();
  await preview(page, "right").locator(".code-surface .syntax-type").filter({ hasText: "Markdown heading" }).waitFor();
  assert.equal(await sourceButton.getAttribute("aria-pressed"), "true");
  await renderButton.click();
  await heading("Markdown heading").waitFor();

  await row(page, "left", "04-page.html").click();
  const frame = preview(page, "right").frameLocator("iframe");
  const htmlHeading = frame.getByRole("heading", { name: "HTML heading", exact: true });
  await htmlHeading.waitFor();
  assert.equal(await htmlHeading.evaluate((element) => getComputedStyle(element).color), "rgb(34, 85, 102)");
  assert.equal(await frame.getByText("A link", { exact: true }).getAttribute("href"), null);
  assert.equal(await preview(page, "right").locator("iframe").getAttribute("sandbox"), "");
  await htmlHeading.click();
  await page.waitForFunction(() => document.activeElement?.id === "left-files");
  await sourceButton.click();
  await preview(page, "right").locator(".code-surface .syntax-type").filter({ hasText: /^script$/ }).first().waitFor();
  await renderButton.click();
  await htmlHeading.waitFor();

  await row(page, "left", "05-image.png").click();
  const right = preview(page, "right");
  const image = right.getByRole("img", { name: "05-image.png", exact: true });
  await image.waitFor();
  const imageWidth = async () => (await image.boundingBox()).width;
  const fitted = await imageWidth();
  await control(right, "Zoom in").click();
  assert.ok(await imageWidth() > fitted);
  await control(right, "Zoom out").click();
  assert.ok(Math.abs(await imageWidth() - fitted) < 1);
  await control(right, "Rotate clockwise").click();
  assert.equal(await image.evaluate((element) => element.style.transform.endsWith("rotate(90deg)")), true);
  await control(right, "Fit to pane").click();
  await control(right, "Rotate counterclockwise").click();
  assert.ok(Math.abs(await imageWidth() - fitted) < 1);
  assert.equal(await image.evaluate((element) => element.style.transform.endsWith("rotate(0deg)")), true);

  await row(page, "left", "folder").click();
  await right.getByText("Folders cannot be previewed.", { exact: true }).waitFor();
  assert.equal(await image.count(), 0);
  // The native suite can leave sort groups enabled with directories mixed into the file order.
  const nextName = await list(page, "left").locator(".file-row").evaluateAll((rows) => {
    const folder = rows.findIndex((entry) => entry.dataset.tooltip === "folder");
    return folder < 0 ? undefined : rows[folder + 1]?.dataset.tooltip;
  });
  assert.ok(nextName && nextName !== "..", "Expected a visible file after the fixture folder.");
  await control(right, "Next File").click();
  await right.locator(".quick-view-name").getByText(nextName, { exact: true }).waitFor();
  assert.equal(await row(page, "left", nextName).getAttribute("data-current"), "true");
  await row(page, "left", "06-binary.bin").click();
  const dump = right.getByLabel("Binary contents", { exact: true });
  const firstRow = dump.locator('[data-byte-offset="0"]');
  await firstRow.waitFor();
  assert.deepEqual(await firstRow.locator("span").allTextContents(), ["M", "Z", " ", "☺", "○", "♪", "◙", "│", ".", "t", "e", "x", "t"]);
  assert.equal(await list(page, "left").evaluate((node) => node === document.activeElement), true);
  const quickGlyphs = await firstRow.locator("span").allTextContents();
  const viewer = page.locator('.text-window[aria-label="06-binary.bin"]:not([hidden])');
  await list(page, "left").press("F3");
  const viewerFirstRow = viewer.getByLabel("Binary contents", { exact: true }).locator('[data-byte-offset="0"]');
  await viewerFirstRow.waitFor();
  assert.deepEqual(await viewerFirstRow.locator("span").allTextContents(), quickGlyphs);
  await viewer.press("F4");
  await viewer.getByLabel("Hexadecimal contents").locator('[data-byte-offset="0"]').filter({ hasText: "4D 5A 00 01" }).waitFor();
  await viewer.press("F4");
  await viewerFirstRow.waitFor();
  await control(viewer, "Close document").click();
  await firstRow.waitFor();
  await row(page, "left", "09-large.exe").click();
  await firstRow.getByText("M", { exact: true }).waitFor();
  const jumpToByte = (viewport, position) => viewport.evaluate((element, { size, position }) => {
    const row = element.querySelector(".binary-preview-row");
    const rows = Math.ceil(size / row.children.length);
    const rowHeight = row.getBoundingClientRect().height;
    const logical = Math.floor(position / row.children.length) * rowHeight;
    element.scrollTop = logical / (rows * rowHeight - element.clientHeight) * (element.scrollHeight - element.clientHeight);
  }, { size: largeBytes, position });
  await jumpToByte(dump, middleByte);
  const readAt = (start, text) => page.waitForFunction(({ start, text }) => {
    const cells = [...document.querySelectorAll(".binary-preview-row")].flatMap((row) => {
      const first = Number(row.dataset.byteOffset);
      return [...row.children].map((span, index) => [first + index, span.textContent]);
    });
    return cells.filter(([offset]) => offset >= start && offset < start + text.length).map(([, value]) => value).join("") === text;
  }, { start, text });
  await readAt(middleByte, middleMarker);
  await dump.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await readAt(largeBytes - endMarker.length, endMarker);
  await row(page, "left", "10-utf16.txt").click();
  await right.getByText(front["10-utf16.txt"], { exact: true }).waitFor();
  await dump.waitFor({ state: "hidden" });
  await row(page, "left", "11-large-text.txt").click();
  await right.getByText("Could not read this file: Text files can be at most 8 MiB.", { exact: true }).waitFor();
  assert.equal(await dump.count(), 0);
  await page.keyboard.press("Control+q");
  await right.waitFor({ state: "hidden" });

  await row(page, "left", "09-large.exe").click();
  await list(page, "left").press("F3");
  const largeView = page.locator('.text-window[aria-label="09-large.exe"]:not([hidden])');
  const raw = largeView.getByLabel("Binary contents", { exact: true });
  await raw.locator('[data-byte-offset="0"]').getByText("M", { exact: true }).waitFor();
  await jumpToByte(raw, middleByte);
  await readAt(middleByte, middleMarker);
  await raw.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await readAt(largeBytes - endMarker.length, endMarker);
  await control(largeView, "Close document").click();
}

async function checkImageDocuments(page) {
  const document = page.locator(".image-document:not([hidden])");
  const image = (name) => document.getByRole("img", { name, exact: true });
  const heading = (name) => document.getByRole("heading", { name, exact: true });
  const nav = (name) => control(document, name);
  const tabs = page.getByRole("navigation", { name: "Open documents", exact: true });
  const viewingTabs = tabs.getByRole("button", { name: /^View / });
  const initialViewingTabs = await viewingTabs.count();
  const open = async (side, name) => {
    await row(page, side, name).click();
    await list(page, side).press("F3");
    await heading(name).waitFor();
  };
  await row(page, "left", "12-middle.png").click();
  await list(page, "left").press("Control+F5");
  await open("left", "12-middle.png");
  await document.getByText("1,600 × 900 px", { exact: true }).waitFor();
  const fit = (await image("12-middle.png").boundingBox()).width;
  assert.ok(fit < 1600);
  await nav("Actual size").click();
  assert.equal(Math.round((await image("12-middle.png").boundingBox()).width), 1600);
  const viewport = document.locator(".quick-view-image-canvas");
  const scroll = () => viewport.evaluate((element) => ({ x: element.scrollLeft, y: element.scrollTop,
    maxX: element.scrollWidth - element.clientWidth, maxY: element.scrollHeight - element.clientHeight }));
  const before = await scroll();
  const rect = await viewport.boundingBox();
  const dx = before.x < before.maxX / 2 ? -96 : 96;
  const dy = before.y < before.maxY / 2 ? -64 : 64;
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width / 2 + dx, rect.y + rect.height / 2 + dy, { steps: 4 });
  await page.mouse.up();
  const after = await scroll();
  assert.ok((after.x - before.x) * dx < 0 && (after.y - before.y) * dy < 0,
    JSON.stringify({ before, after, rect }));
  const pointer = { x: rect.x + rect.width * 0.43, y: rect.y + rect.height * 0.42 };
  const imagePoint = (bounds) => ({ x: (pointer.x - bounds.x) / bounds.width, y: (pointer.y - bounds.y) / bounds.height });
  const original = imagePoint(await image("12-middle.png").boundingBox());
  await page.mouse.move(pointer.x, pointer.y);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -120);
  await page.keyboard.up("Control");
  await document.getByText("125%", { exact: true }).waitFor();
  const zoomed = imagePoint(await image("12-middle.png").boundingBox());
  assert.ok(Math.abs(original.x - zoomed.x) < 0.002 && Math.abs(original.y - zoomed.y) < 0.002);
  await nav("Fit").click();
  await page.waitForFunction((initial) => Math.abs(document.querySelector(".image-document:not([hidden]) img").getBoundingClientRect().width - initial) < 1, fit);
  await nav("Next image").click();
  await image("13-last.png").waitFor();
  assert.equal(await viewingTabs.count(), initialViewingTabs + 1);
  assert.equal(await tabs.getByRole("button", { name: "View 12-middle.png", exact: true }).count(), 0);
  assert.equal(await tabs.getByRole("button", { name: "View 13-last.png", exact: true }).count(), 1);
  await document.press("ArrowLeft");
  await image("12-middle.png").waitFor();
  await document.press("ArrowLeft");
  await image("14-first.png").waitFor();
  assert.equal(await nav("Previous image").isDisabled(), true);
  for (const name of ["12-middle.png", "13-last.png", "15-corrupt.png"]) {
    await document.press("ArrowRight");
    await heading(name).waitFor();
  }
  await document.getByLabel("Binary contents").waitFor();
  assert.equal(await image("13-last.png").count(), 0);
  assert.equal(await nav("Hex").getAttribute("aria-pressed"), "false");
  await document.press("ArrowRight");
  await image("05-image.png").waitFor();
  assert.equal(await nav("Next image").isDisabled(), true);
  await document.press("ArrowLeft");
  await heading("15-corrupt.png").waitFor();
  await document.press("Escape");
  await page.waitForFunction(() => document.activeElement?.id === "left-files");
  assert.equal(await row(page, "left", "15-corrupt.png").getAttribute("data-current"), "true");
  await list(page, "left").press("Control+F5");
  const pane = page.locator("#left-pane");
  await control(pane, "Filter folder").click();
  await pane.getByRole("textbox", { name: "Filter left folder", exact: true }).fill("1");
  await open("left", "15-corrupt.png");
  assert.equal(await nav("Previous image").isDisabled(), true);
  for (const name of ["13-last.png", "12-middle.png", "14-first.png"]) {
    await document.press("ArrowRight");
    await image(name).waitFor();
  }
  assert.equal(await nav("Next image").isDisabled(), true);
  await document.press("Escape");
  await control(pane, "Close filter").click();
  await open("right", "03-right.png");
  await image("03-right.png").waitFor();
  assert.equal(await nav("Previous image").isDisabled(), true);
  assert.equal(await nav("Next image").isDisabled(), true);
  await document.press("F10");
  await page.waitForFunction(() => document.activeElement?.id === "right-files");
}

async function checkImageEditor(page, side, name, capture = false) {
  const editor = page.locator(".image-editor:not([hidden])");
  const viewer = page.locator(".image-document:not(.image-editor):not([hidden])");
  const size = (node, value) => node.getByText(value + " px", { exact: true }).waitFor();
  const field = (name) => editor.getByRole("spinbutton", { name, exact: true });
  await row(page, side, name).click();
  await list(page, side).press("F4");
  await size(editor, "1,200 × 800");
  await editor.press("]");
  await size(editor, "800 × 1,200");
  await control(editor, "Crop").click();
  await control(editor, "Actual size").click();
  await editor.locator(".document-status").getByText("100%", { exact: true }).waitFor();
  await editor.locator(".quick-view-image-canvas").evaluate((canvas) => canvas.scrollTo(0, 0));
  const overlay = editor.locator(".image-crop-overlay");
  const frame = await overlay.boundingBox();
  assert.equal(Math.round(frame.width), 800);
  assert.equal(Math.round(frame.height), 1200);
  const screen = (x, y) => [frame.x + x * frame.width / 800, frame.y + y * frame.height / 1200];
  await page.mouse.move(...screen(20, 20));
  await page.mouse.down();
  await page.mouse.move(...screen(200, 150), { steps: 5 });
  await page.mouse.up();
  assert.ok(Math.abs(Number(await field("Crop width").inputValue()) - 180) <= 2);
  assert.ok(Math.abs(Number(await field("Crop height").inputValue()) - 130) <= 2);
  await page.mouse.move(...screen(100, 80));
  await page.mouse.down();
  await page.mouse.move(...screen(132, 117), { steps: 5 });
  await page.mouse.up();
  assert.ok(Math.abs(Number(await field("Crop left").inputValue()) - 52) <= 2);
  assert.ok(Math.abs(Number(await field("Crop top").inputValue()) - 57) <= 2);
  await control(editor, "Fit").click();
  const ratio = editor.getByRole("combobox", { name: "Aspect ratio", exact: true });
  await ratio.selectOption("Custom");
  await field("Ratio width").fill("5");
  await field("Ratio height").fill("4");
  await control(editor, "Swap aspect ratio").click();
  await field("Crop width").fill("400");
  assert.equal(await field("Crop height").inputValue(), "500");
  await ratio.selectOption("16:9");
  await field("Crop width").fill("720");
  await field("Crop left").fill("50");
  await field("Crop top").fill("30");
  assert.equal(await field("Crop left").inputValue(), "50");
  assert.equal(await field("Crop top").inputValue(), "30");
  assert.equal(await field("Crop height").inputValue(), "405");
  await control(editor, "Actual size").click();
  assert.equal(await field("Crop width").inputValue(), "720");
  assert.equal(await field("Crop height").inputValue(), "405");
  await control(editor, "Fit").click();
  if (capture) await page.screenshot({ path: process.env.DIRLUME_IMAGE_EDIT_CAPTURE });
  await control(editor, "Apply crop").click();
  await size(editor, "720 × 405");
  await control(editor, "Undo").click();
  await size(editor, "800 × 1,200");
  await control(editor, "Redo").click();
  await size(editor, "720 × 405");
  await control(editor, "Crop").click();
  await control(editor, "Cancel crop").click();
  await size(editor, "720 × 405");
  const documentId = (surface) => surface.evaluate((element) => element.closest("[data-document-id]").dataset.documentId);
  const imageId = await documentId(editor);
  await editor.press("F6");
  await size(viewer, "1,200 × 800");
  assert.equal(await documentId(viewer), imageId);
  await viewer.press("F4");
  await viewer.getByLabel("Hexadecimal contents").waitFor();
  await viewer.press("F6");
  await size(editor, "720 × 405");
  assert.equal(await documentId(editor), imageId);
  await editor.press("Escape");
  const unsaved = page.getByRole("dialog", { name: "Unsaved changes", exact: true });
  await control(unsaved, "Cancel").click();
  await size(editor, "720 × 405");
  return editor;
}

async function checkNativeImageEdits(page, directory) {
  const name = "image-edit.png";
  const source = join(directory, name);
  const original = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = 800;
    const context = canvas.getContext("2d");
    context.fillStyle = "#18a0b4";
    context.fillRect(0, 0, 1200, 800);
    context.fillStyle = "#e64930";
    context.fillRect(30, 730, 16, 20);
    return canvas.toDataURL("image/png").split(",")[1];
  }), "base64");
  await writeFile(source, original);
  const collision = join(directory, "image-edit-edited.png");
  await writeFile(collision, "existing file");
  await control(page.locator("#left-pane"), "Refresh folder").click();
  const editor = await checkImageEditor(page, "left", name, Boolean(process.env.DIRLUME_IMAGE_EDIT_CAPTURE));
  assert.deepEqual(await readFile(source), original);
  await control(editor, "Save a copy").click();
  const copyDialog = page.getByRole("dialog", { name: "Save a copy", exact: true });
  const save = () => control(copyDialog, "Save a copy").click();
  assert.equal(await copyDialog.getByRole("combobox", { name: "File destination", exact: true }).inputValue(), collision);
  await save();
  await copyDialog.getByRole("alert").getByText("A file already exists at that path. Choose a new file name.").waitFor();
  const target = join(directory, "crop-saved.png");
  await copyDialog.getByRole("combobox", { name: "File destination", exact: true }).fill(target);
  await save();
  await copyDialog.waitFor({ state: "hidden" });
  assert.equal(await readFile(collision, "utf8"), "existing file");
  assert.deepEqual(await readFile(source), original);
  const decoded = await page.evaluate(async (encoded) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))], { type: "image/png" }));
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    context.drawImage(bitmap, 0, 0);
    return [bitmap.width, bitmap.height, ...context.getImageData(0, 0, 1, 1).data];
  }, (await readFile(target)).toString("base64"));
  assert.deepEqual(decoded, [720, 405, 230, 73, 48, 255]);
  await control(editor, "Rotate right").click();
  const replace = page.getByRole("dialog", { name: "Replace original", exact: true });
  await control(editor, "Replace original").click();
  await replace.getByText(/camera and color profile metadata may be lost/).waitFor();
  await writeFile(source, "external change");
  await control(replace, "Replace original").click();
  await replace.getByRole("alert").getByText("The original image changed on disk. You can still save a copy.").waitFor();
  await control(replace, "Cancel").click();
  const unsaved = page.getByRole("dialog", { name: "Unsaved changes", exact: true });
  await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("plugin:window|close", { label: "main" }));
  await control(unsaved, "Cancel").click();
  await editor.press("Escape");
  await control(unsaved, "Save a copy").click();
  const recovery = join(directory, "crop-recovered.png");
  await copyDialog.getByRole("combobox", { name: "File destination", exact: true }).fill(recovery);
  await save();
  await editor.waitFor({ state: "hidden" });
  assert.equal(await readFile(source, "utf8"), "external change");
  assert.ok((await readFile(recovery)).length > 0);
  await row(page, "left", "crop-saved.png").click();
  await list(page, "left").press("F3");
  const viewer = page.locator(".image-document:not(.image-editor):not([hidden])");
  await viewer.getByText("720 × 405 px", { exact: true }).waitFor();
  await viewer.press("F6");
  await editor.getByText("720 × 405 px", { exact: true }).waitFor();
  await control(editor, "Rotate right").click();
  await control(editor, "Replace original").click();
  await control(replace, "Replace original").click();
  await replace.waitFor({ state: "hidden" });
  await control(editor, "Rotate right").waitFor();
  await editor.press("F6");
  await viewer.getByText("405 × 720 px", { exact: true }).waitFor();
  await viewer.press("F10");
  console.log("Verified image crop, rotation, draft mode switches, save collisions and external changes in the Windows editor.");
}

export async function testNativeQuickView(page, root, diagnosticsFile) {
  const left = join(root, "quick-view-left");
  const right = join(root, "quick-view-right");
  await mkdir(left);
  await mkdir(right);
  await mkdir(join(left, "folder"));
  const png = await pngFixture(page);
  const largePng = await pngFixture(page, 1600, 900);
  const image = join(left, "05-image.png");
  for (const [name, text] of Object.entries(front)) {
    const path = join(left, name);
    if (name === "11-large-text.txt") {
      await writeFile(path, Buffer.alloc(largeBytes, 65));
      continue;
    }
    if (name === "09-large.exe") {
      const file = await open(path, "w");
      try {
        await file.truncate(largeBytes);
        await file.write(Buffer.from(binaryHeader), 0, binaryHeader.length, 0);
        await file.write(middleMarker, middleByte);
        await file.write(endMarker, largeBytes - endMarker.length);
      } finally { await file.close(); }
      continue;
    }
    const value = name === "05-image.png" ? png : name === "15-corrupt.png" ? "Invalid image" :
      name.endsWith(".png") ? largePng : name === "10-utf16.txt" ? Buffer.from("\ufeff" + text, "utf16le") : text ?? Buffer.from(binaryHeader);
    await writeFile(path, value);
    if (viewerOrder.includes(name)) await utimes(path, new Date(modified(name)), new Date(modified(name)));
  }
  for (const [name, text] of Object.entries(back)) await writeFile(join(right, name), text ?? largePng);
  for (const [side, path] of [["left", left], ["right", right]]) {
    const address = await editPaneAddress(page, side);
    await address.fill(path);
    await address.press("Enter");
    await row(page, side, side === "left" ? "01-alpha.txt" : "01-another.txt").waitFor();
    const sort = await page.evaluate((side) => JSON.parse(localStorage.getItem("dirlume.workspace.v1")).panels[side].sort, side);
    if (sort.column !== "name" || !sort.asc) await list(page, side).press("Control+F3");
  }
  const logLines = async () => (await readFile(diagnosticsFile, "utf8").catch(() => "")).trim().split("\n").filter(Boolean);
  const logStart = diagnosticsFile ? (await logLines()).length : 0;
  await checkViews(page);
  if (diagnosticsFile) {
    const failure = await page.evaluate(async (directory) => {
      try {
        await window.__TAURI_INTERNALS__.invoke("read_text", { directory, name: "private-missing.txt", surface: "viewer" });
        throw new Error("Expected a failed read.");
      } catch (error) { return error; }
    }, left);
    assert.equal(failure.readCause.reason, "missing_file");
    const newLines = (await logLines()).slice(logStart);
    const reads = newLines.map(JSON.parse).filter(({ operation }) => operation === "read_text");
    assert.ok(reads.some(({ code, fileRead }) => code === "preview_fallback" &&
      fileRead.surface === "quick_view" && fileRead.reason === "unsupported_encoding" && fileRead.outcome === "recovered"),
    "The binary fixture contains an invalid UTF-8 byte and appears as a recovered preview.");
    assert.ok(reads.some(({ code, fileRead }) => code === "native_error" && fileRead.outcome === "failed" &&
      fileRead.reason === "size_limit" && fileRead.fallback?.stage === "byte_probe" && fileRead.fallback.reason === "not_binary"));
    const missing = reads.filter(({ fileRead }) => fileRead.reason === "missing_file");
    assert.equal(missing.length, 1);
    assert.equal(missing[0].fileRead.surface, "viewer");
    assert.equal(missing[0].osCode, failure.readCause.osCode);
    assert.doesNotMatch(newLines.join("\n"), /06-binary\.bin|11-large-text\.txt|private-missing\.txt|quick-view-left/);
  }
  await checkImageDocuments(page);
  assert.deepEqual(await readFile(image), png);
  await checkNativeImageEdits(page, left);
  console.log("Verified native Windows Quick View for text, Markdown, sandboxed HTML and image files in both panes.");
}

async function checkSourceSyntax(page) {
  const name = "docker-compose.yml";
  const view = preview(page, "right");
  const viewer = page.locator('.text-window[aria-label="docker-compose.yml"]:not([hidden])');
  const dark = control(toolbar(page), "Switch to favorite dark scheme");
  const light = control(toolbar(page), "Switch to favorite light scheme");
  const select = (name) => row(page, "left", name).click();
  async function yamlColors(surface) {
    const tokens = [
      surface.locator(".syntax-property").filter({ hasText: /^services$/ }),
      surface.locator(".syntax-string").filter({ hasText: /fixture:latest/ }),
      surface.locator(".syntax-comment").filter({ hasText: "preview comment" }),
    ];
    await Promise.all(tokens.map((token) => token.waitFor()));
    return Promise.all(tokens.map((token) => token.evaluate((node) => getComputedStyle(node).color)));
  }
  async function compareWithViewer() {
    const previewColors = await yamlColors(view);
    assert.ok(new Set(previewColors).size >= 2);
    await list(page, "left").press("F3");
    await control(viewer, "Syntax").filter({ hasText: /^Automatic \(YAML\)$/ }).waitFor();
    assert.deepEqual(await yamlColors(viewer), previewColors);
    await control(viewer, "Close document").click();
    await viewer.waitFor({ state: "hidden" });
    return previewColors;
  }

  if (await light.isVisible()) await light.click();
  await select(name);
  await toggle(page).click();
  const lightColors = await compareWithViewer();
  await dark.click();
  await light.waitFor();
  const darkColors = await compareWithViewer();
  assert.notDeepEqual(darkColors, lightColors);
  await select("example.ts");
  await view.locator(".syntax-keyword").filter({ hasText: /^const$/ }).waitFor();
  await view.locator(".syntax-number").filter({ hasText: /^8080$/ }).waitFor();
  await select("plain.unknown-preview-type");
  const plain = view.locator(".text-view").filter({ hasText: "Unrecognized source content." });
  await plain.waitFor();
  assert.equal(await plain.textContent(), front["plain.unknown-preview-type"]);
  assert.equal(await view.locator('span[class*="syntax-"]').count(), 0);
  await toggle(page).click();

  const pane = page.locator("#left-pane");
  const sources = sourcePicker(page, "left");
  const openSources = () => control(pane, "Locations for left pane").click();
  await openSources();
  await pickSource(sources, "NetBox");
  await list(page, "left").getByRole("option", { name: /Syntax fixture/ }).dblclick();
  await select(name);
  await toggle(page).click();
  assert.deepEqual(await compareWithViewer(), darkColors);
  assert.ok(await page.evaluate((name) => window.quickSshReads.some((segments) => segments.at(-1) === name), name));
  await light.click();
  await dark.waitFor();
  assert.deepEqual(await compareWithViewer(), lightColors);
  await toggle(page).click();
  await openSources();
  await pickSource(sources, "Home");
  await row(page, "left", "01-alpha.txt").waitFor();
}

export async function testBrowserQuickView(userAgent) {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({ userAgent, viewport: { width: 1020, height: 720 } });
    page.setDefaultTimeout(8000);
    page.on("pageerror", (error) => console.error(error));
    const png = [...await pngFixture(page)];
    const largePng = [...await pngFixture(page, 1600, 900)];
    const editPng = [...await pngFixture(page, 1200, 800)];
    let externalRequests = 0;
    await page.route("https://external.invalid/**", (route) => { externalRequests++; return route.abort(); });
    await page.route("http://dirlume.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
    });
    await page.addInitScript(({ front, back, png, largePng, editPng, imageTimes, binaryHeader, largeBytes, middleByte, middleMarker, endMarker }) => {
      if (location.hostname !== "dirlume.test") return;
      const path = /Windows/i.test(navigator.userAgent) ? "C:\\fixture\\" : "/fixture/";
      const panel = (name) => ({ place: { kind: "local", path: path + name, parent: null }, sort: {
        column: "name", asc: true, directoriesFirst: false, markedFirst: true, groups: name === "left",
      } });
      localStorage.setItem("dirlume.preferences.v1", JSON.stringify({
        sortSettings: { groups: [{ mask: "*.zz", position: "before" }, { mask: "*.md", position: "after" }] },
      }));
      localStorage.setItem("dirlume.workspace.v1", JSON.stringify({
        panels: { left: panel("left"), right: panel("right") }, active: "left", split: 50, documents: [],
      }));
      const file = (name) => ({ name, directory: name === "folder", link: false, size: 12, modified: imageTimes[name] ?? null });
      window.quickSshReads = [];
      const sshListing = { entries: [file("docker-compose.yml")], omitted: 0, elevated: false };
      function textBytes(text, offset = 0) {
        const bytes = new TextEncoder().encode(text);
        return { length: bytes.length, data: [...bytes.slice(offset, offset + 1024)] };
      }
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 1,
        invoke: async (command, args) => {
          if (command === "locations" || command === "user_folders") return [{ label: "Home", userFolder: true, path: path + "left" }];
          if (command === "ssh_profiles") return [{ id: "quick-ssh", label: "Syntax fixture", host: "fixture", port: 22 }];
          if (command === "ftp_profiles") return [];
          if (command === "connect_ssh") return { kind: "connected", id: 41, address: "Syntax fixture",
            origin: "sftp://fixture", segments: ["remote"], listing: sshListing };
          if (command === "list_ssh") return sshListing;
          if (command === "read_ssh_text") {
            window.quickSshReads.push(args.segments);
            return { text: front[args.segments.at(-1)], encoding: "utf8" };
          }
          if (command === "read_ssh_bytes") return textBytes(front[args.segments.at(-1)], args.offset);
          if (command === "list_directory") return {
            path: args.path, parent: null, omitted: 0,
            entries: Object.keys(args.path.endsWith("left") ? { ...front, folder: null, "07-slow.txt": "", "08-unreadable.txt": "",
              ...(window.useEditorFixture ? { "image-edit.png": null } : {}) } : back).map(file),
          };
          if (command === "read_text") {
            if (args.surface === "quick_view" && args.name === "06-binary.bin") {
              return { page: { length: binaryHeader.length, data: binaryHeader } };
            }
            if (args.surface === "quick_view" && args.name === "09-large.exe") {
              return { page: { length: largeBytes, data: Array.from({ length: 1024 }, (_, index) => binaryHeader[index] ?? 0) } };
            }
            if (args.name === "06-binary.bin") throw "The file contains binary data.";
            if (args.name === "09-large.exe" || args.name === "11-large-text.txt") throw "Text files can be at most 8 MiB.";
            if (args.name === "08-unreadable.txt") throw "Permission denied";
            if (args.name === "07-slow.txt") {
              await new Promise((wait) => { window.finishOldRead = wait; });
              return { text: "Outdated contents", encoding: "utf8" };
            }
            return { text: (args.directory.endsWith("left") ? front : back)[args.name], encoding: "utf8" };
          }
          if (command === "read_bytes") {
            if (args.name === "06-binary.bin") return { length: binaryHeader.length, data: binaryHeader };
            if (args.name === "11-large-text.txt") return { length: largeBytes, data: Array(1024).fill(65) };
            const text = (args.directory.endsWith("left") ? front : back)[args.name];
            if (typeof text === "string") return textBytes(text, args.offset);
            const blocks = [[0, binaryHeader], [middleByte, [...middleMarker].map((char) => char.charCodeAt(0))],
              [largeBytes - endMarker.length, [...endMarker].map((char) => char.charCodeAt(0))]];
            return { length: largeBytes, data: Array.from({ length: Math.min(1024, largeBytes - args.offset) }, (_, index) => {
              const offset = args.offset + index;
              const block = blocks.find(([start, bytes]) => offset >= start && offset < start + bytes.length);
              return block ? block[1][offset - block[0]] : 0;
            }) };
          }
          if (command === "read_preview_image") {
            const name = args.source.name;
            return new Uint8Array(name === "05-image.png" ? png : name === "15-corrupt.png" ? [0, 1] : name === "image-edit.png" ? editPng : largePng).buffer;
          }
          if (command === "open_image_edit") return { id: "edit", width: 1200, height: 800, canReplace: true };
          if (command === "read_image_edit") return new Uint8Array(editPng).buffer;
          if (command === "file_icons") return [];
          return null;
        },
      };
    }, { front, back, png, largePng, editPng, imageTimes: Object.fromEntries(viewerOrder.map((name) => [name, modified(name)])),
      binaryHeader, largeBytes, middleByte, middleMarker, endMarker });
    await page.goto("http://dirlume.test/");
    await checkViews(page);
    assert.equal(externalRequests, 0);
    await checkSourceSyntax(page);

    await row(page, "left", "07-slow.txt").click();
    await toggle(page).click();
    await page.waitForFunction(() => typeof window.finishOldRead === "function");
    await row(page, "left", "08-unreadable.txt").click();
    const right = preview(page, "right");
    await right.getByText("Could not read this file: Permission denied", { exact: true }).waitFor();
    await page.evaluate(() => window.finishOldRead());
    assert.equal(await right.getByText("Outdated contents", { exact: true }).count(), 0);
    assert.equal(await right.getByText("Could not read this file: Permission denied", { exact: true }).isVisible(), true);
    await toggle(page).click();
    await checkImageDocuments(page);
    await page.evaluate(() => { window.useEditorFixture = true; });
    await control(page.locator("#left-pane"), "Refresh folder").click();
    const editor = await checkImageEditor(page, "left", "image-edit.png");
    await editor.press("Escape");
    await control(page.getByRole("dialog", { name: "Unsaved changes", exact: true }), "Discard").click();
    await editor.waitFor({ state: "hidden" });

    await page.getByRole("button", { name: "Options", exact: true }).click();
    const options = page.getByRole("dialog", { name: "Options", exact: true });
    const mac = await page.evaluate(() => /Macintosh/.test(navigator.userAgent));
    const initial = mac ? "⌃Q" : "Ctrl+Q";
    const replacement = mac ? "⌃⌥Q" : "Ctrl+Alt+Q";
    const prevKey = mac ? "⌥PageUp" : "Alt+PageUp";
    const nextKey = mac ? "⌥PageDown" : "Alt+PageDown";
    await control(options, "Keyboard shortcuts").click();
    await control(options, "Change " + initial + " for Quick View").click();
    await options.getByRole("textbox", { name: "New shortcut to replace " + initial + " for Quick View", exact: true }).press("Control+Alt+q");
    await control(options, "Change " + nextKey + " for Quick View: Next File").click();
    await options.getByRole("textbox", { name: "New shortcut to replace " + nextKey + " for Quick View: Next File", exact: true }).press("Alt+Shift+n");
    await control(options, "Remove " + prevKey + " from Quick View: Previous File").click();
    await control(options, "Done").click();
    await row(page, "left", "01-alpha.txt").click();
    await page.keyboard.press("Control+q");
    assert.equal(await toggle(page).getAttribute("aria-pressed"), "false");
    await page.keyboard.press("Control+Alt+q");
    await right.getByText(front["01-alpha.txt"], { exact: true }).waitFor();
    await page.keyboard.press("Alt+PageDown");
    assert.equal(await row(page, "left", "01-alpha.txt").getAttribute("data-current"), "true");
    await page.keyboard.press("Alt+Shift+n");
    await right.getByText(front["02-beta.txt"], { exact: true }).waitFor();
    await page.keyboard.press("Alt+PageUp");
    assert.equal(await row(page, "left", "02-beta.txt").getAttribute("data-current"), "true");
    await control(right, "Previous File").click();
    await right.getByText(front["01-alpha.txt"], { exact: true }).waitFor();
    await toggle(page).click();
    await page.getByRole("button", { name: "Options", exact: true }).click();
    await control(options, "Keyboard shortcuts").click();
    await control(options, "Remove " + replacement + " from Quick View").click();
    await control(options, "Done").click();
    await list(page, "left").focus();
    await page.keyboard.press("Control+Alt+q");
    assert.equal(await toggle(page).getAttribute("aria-pressed"), "false");
    await toggle(page).click();
    await right.getByText(front["01-alpha.txt"], { exact: true }).waitFor();
    console.log("Verified Quick View navigation in both panes and sort directions, remappable shortcuts, read-only formats, stale reads, and Image Viewer navigation and zoom.");
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await testBrowserQuickView();
