import assert from "node:assert/strict";
import { open, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function testContinuousLargeText(page, folder) {
  const name = "continuous-large-text.txt";
  const path = join(folder, name);
  const file = await open(path, "w");
  try {
    for (let start = 1; start <= 500_000; start += 2_000) {
      let batch = "";
      for (let line = start; line < start + 2_000; line++) {
        const label = line === 250_000 || line === 499_999 ? "Find this marker" : "Untouched text";
        batch += `${String(line).padStart(6, "0")} ${label.padEnd(91, "-")}\r\n`;
      }
      await file.writeFile(batch);
    }
  } finally { await file.close(); }
  assert.equal((await stat(path)).size, 50_000_000);

  const pane = page.locator("#left-files");
  const window = page.locator(".text-window:not([hidden])");
  const scroller = window.locator(".cm-scroller");
  const content = window.locator(".cm-content");
  const gutter = (line) => window.locator(".cm-lineNumbers").getByText(String(line), { exact: true });
  const line = (number) => content.getByText(new RegExp(`^${String(number).padStart(6, "0")} `));
  const button = (name) => window.getByRole("button", { name, exact: true });
  async function show(shortcut, selected = name) {
    await pane.locator(`[data-tooltip=${JSON.stringify(selected)}]`).click();
    await pane.press(shortcut);
    await gutter(1).waitFor();
  }
  async function find(query) {
    const source = await content.getAttribute("contenteditable") === "true" ? content : scroller;
    await source.press("Control+f");
    const input = window.getByRole("searchbox", { name: "Search text", exact: true });
    await input.fill(query);
    await input.press("Enter");
  }

  await show("F3");
  await scroller.evaluate((view) => { view.scrollTop = view.scrollHeight; });
  await page.waitForFunction(() => {
    const view = document.querySelector(".text-window:not([hidden]) .cm-scroller");
    return view?.scrollTop > 20_000 && view.scrollHeight - view.clientHeight - view.scrollTop > 20_000;
  });
  await scroller.hover();
  await page.mouse.wheel(0, 1_800);
  await page.waitForFunction(() => [...document.querySelectorAll(".text-window:not([hidden]) .cm-lineNumbers .cm-gutterElement")]
    .some((item) => Number(item.textContent) > 10_500));
  await scroller.press("Control+End");
  await gutter(500_000).waitFor();
  await scroller.press("PageUp");
  await scroller.press("ArrowUp");
  await scroller.press("Control+Home");
  await gutter(1).waitFor();
  await find("find this marker");
  await line(250_000).locator(".source-search-match").waitFor();
  await button("Find next").click();
  await line(499_999).locator(".source-search-match").waitFor();
  await button("Close document").click();

  await show("F4");
  await content.press("Shift+PageDown");
  await page.keyboard.insertText("REPLACED FIRST\n");
  await find("Find this marker");
  // Home navigates to the start of the visual line. Click its first segment when the line wraps.
  const lineStart = { position: { x: 4, y: 4 } };
  await line(250_000).click(lineStart);
  await content.press("Home");
  await page.keyboard.insertText("EDITED MIDDLE ");
  await button("Close search").click();
  await content.press("Control+End");
  await line(500_000).click(lineStart);
  await content.press("Home");
  await page.keyboard.insertText("EDITED END ");
  await content.getByText(/^EDITED END 500000 /).waitFor();
  const tabId = await window.evaluate((element) => element.closest("[data-document-id]").dataset.documentId);
  await content.press("F6");
  await window.and(page.locator('[data-editing="false"]')).waitFor();
  await content.and(page.locator('[contenteditable="false"]')).waitFor();
  await content.getByText(/^EDITED END 500000 /).waitFor();
  assert.equal(await window.evaluate((element) => element.closest("[data-document-id]").dataset.documentId), tabId);
  await scroller.press("F6");
  await content.and(page.locator('[contenteditable="true"]')).waitFor();
  await content.press("F2");
  await window.locator(".document-modified").waitFor({ state: "hidden" });
  assert.equal(await button("Save").isDisabled(), true);
  const saved = await readFile(path, "utf8");
  assert.ok(saved.startsWith("REPLACED FIRST\r\n"));
  assert.ok(saved.includes("EDITED MIDDLE 250000 Find this marker"));
  assert.ok(saved.includes("EDITED END 500000 Untouched text"));
  assert.ok(saved.includes("400000 Untouched text"));
  await button("Close document").click();
  await show("F3");
  await find("EDITED END");
  await content.getByText(/^EDITED END 500000 /).waitFor();
  await button("Close document").click();

  await show("F4");
  await content.press("Control+End");
  await content.getByText(/^EDITED END 500000 /).waitFor();
  await content.press("Control+Shift+Home");
  await gutter(1).waitFor();
  await content.press("Backspace");
  await content.getByText("REPLACED FIRST", { exact: true }).waitFor({ state: "detached" });
  await content.press("F2");
  await window.locator(".document-modified").waitFor({ state: "hidden" });
  assert.equal((await stat(path)).size, 0);
  await button("Close document").click();

  const growth = "large-text-growth.txt";
  const threshold = 8 * 1024 * 1024;
  const row = "Growth fixture with untouched text.\r\n";
  await writeFile(join(folder, growth), row.repeat(Math.ceil(threshold / row.length)).slice(0, threshold - 4));
  await show("F4", growth);
  await content.press("Control+Home");
  await page.keyboard.insertText("Growth beyond the paging threshold ");
  await content.press("F2");
  await page.waitForFunction(() => document.querySelector(".text-window:not([hidden]) .document-status")?.textContent.includes("bytes") &&
    !document.querySelector(".text-window:not([hidden]) .document-modified"));
  assert.ok((await stat(join(folder, growth))).size > threshold);
  await button("Close document").click();
  console.log("Verified continuous navigation, whole-file search, line 500,000, multi-window selection, saved edits, and growth beyond 8 MiB on Windows.");
}
