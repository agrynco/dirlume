import assert from "node:assert/strict";
import { appendFile, mkdir, open, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { chromium } from "playwright-core";

const base = Date.UTC(2090, 10, 21, 19, 11, 43);
const actions = Array.from({ length: 32 }, (_, index) => ({
  timestampMs: base - (32 - index) * 900,
  operation: index < 30 ? "list_ftp" : "read_text",
}));
const sample = [
  JSON.stringify({ timestampMs: base - 86400900, operation: "check_for_update", code: "native_error", recentActions: [] }),
  JSON.stringify({ timestampMs: base - 900, operation: "native_runtime", code: "panic", recentActions: [],
    panic: { source: { path: "src-tauri/src/diagnostics.rs", line: 108 }, outcome: "unknown" } }),
  '{"timestampMs":',
  JSON.stringify({ timestampMs: base + 791, operation: "javascript", code: "javascript_error", recentActions: actions.slice(0, 3) }),
  JSON.stringify({ timestampMs: base + 627, operation: "read_text", code: "os_error", osCode: 32, recentActions: actions,
    fileRead: { surface: "viewer", reason: "sharing_violation" } }),
];
const firstPartyFrame = { asset: "index-01234567.js", line: 10, column: 142 };
const frontendSample = [
  { origin: "window_error", source: firstPartyFrame, frames: [firstPartyFrame],
    exception: { name: "TypeError", message: "Cannot read a property of undefined." } },
  { origin: "unhandled_rejection", source: null,
    exception: { message: "Promise rejected with an object." } },
].map((frontend, index) => JSON.stringify({ timestampMs: base + index, operation: "javascript",
  code: index ? "unhandled_rejection" : "type_error", recentActions: actions.slice(0, 2), frontend }));
const archiveSample = JSON.stringify({ timestampMs: base, operation: "archive_fixture", code: "native_error", detail: "long segment ".repeat(180) });

export async function appendDiagnosticFixture(file) {
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, "\n" + sample.join("\n") + "\n");
}

export async function writeLargeDiagnosticFixture(file, minimumBytes = 8 * 1024 * 1024 + 1) {
  const log = await open(file, "w");
  const record = (timestampMs, operation, extra = {}) => Buffer.from(JSON.stringify({
    timestampMs, operation, code: "native_error", ...extra,
  }) + "\n");
  const older = record(base, "older_entry", { detail: "x".repeat(64 * 1024) });
  const filler = record(base + 1, "filler_entry", { detail: "x".repeat(32 * 1024) });
  const latest = record(base + 2, "unique_tail_record");
  try {
    for (let offset = 0; offset < minimumBytes; offset += older.length) await log.write(older);
    for (let index = 0; index < 20; index++) await log.write(filler);
    await log.write(latest);
    return (await log.stat()).size;
  } finally {
    await log.close();
  }
}

export async function checkLargeDiagnosticLog(viewer) {
  const entries = viewer.getByRole("region", { name: "Diagnostic entries", exact: true });
  await entries.getByText("unique_tail_record", { exact: true }).waitFor();
  const older = viewer.getByRole("button", { name: "Older entries", exact: true });
  await older.click();
  const olderEntry = entries.getByText("older_entry", { exact: true }).first();
  await olderEntry.click();
  await entries.locator("details[open]").getByText("operation", { exact: true }).waitFor();
  await viewer.getByRole("button", { name: "Newest entries", exact: true }).click();
  await entries.getByText("unique_tail_record", { exact: true }).waitFor();
  await viewer.getByRole("tab", { name: "Source", exact: true }).click();
  const source = viewer.locator(".cm-scroller");
  await source.waitFor();
  await source.press("Control+f");
  const search = viewer.getByRole("searchbox", { name: "Search text", exact: true });
  await search.fill("unique_tail_record");
  await search.press("Enter");
  await source.getByText("unique_tail_record", { exact: false }).first().waitFor();
  await search.press("Escape");
  await source.press("Control+End");
  await source.getByText("unique_tail_record", { exact: false }).first().waitFor();
  await viewer.getByRole("tab", { name: "Entries", exact: true }).click();
  await entries.getByText("unique_tail_record", { exact: true }).waitFor();
}

export async function checkDiagnosticLog(viewer, file) {
  const original = await readFile(file, "utf8");
  const entries = viewer.getByRole("region", { name: "Diagnostic entries", exact: true });
  const summaries = entries.locator(".diagnostic-entry > summary");
  await summaries.first().waitFor();
  const dates = await summaries.locator("time").evaluateAll((elements) => elements.slice(0, 4).map((item) => item.dateTime));
  assert.deepEqual(dates, [base + 791, base + 627, base - 900, base - 86400900].map((ms) => new Date(ms).toISOString()));
  assert.match(await summaries.nth(0).textContent(), /43[.,]791/);
  assert.match(await summaries.nth(1).textContent(), /43[.,]627/);
  assert.match(await summaries.nth(1).textContent(), /read_text.*os_error.*OS 32/);
  assert.match(await summaries.nth(3).textContent(), /check_for_update.*native_error/);
  assert.equal(await summaries.nth(2).locator("[data-panic] > svg").count(), 1);
  assert.equal(await entries.getByText("Recent actions", { exact: true }).count(), 0);

  const read = summaries.nth(1);
  await read.focus();
  await read.press("Space");
  const openRow = entries.locator("details[open]");
  await openRow.getByText("Recent actions", { exact: true }).waitFor();
  assert.equal(await read.evaluate((element) => getComputedStyle(element).outlineWidth), "2px");
  await openRow.getByText(/sharing_violation/).waitFor();
  assert.equal(await openRow.getByRole("listitem").count(), 32);
  assert.deepEqual(await openRow.locator("li time").evaluateAll((elements) => elements.map((item) => item.dateTime)),
    actions.map(({ timestampMs }) => new Date(timestampMs).toISOString()));
  await read.press("Enter");
  await openRow.waitFor({ state: "hidden" });

  await summaries.nth(2).click();
  await openRow.getByText("No recent actions were recorded.").waitFor();
  await summaries.nth(2).click();
  await summaries.filter({ hasText: "Malformed entry" }).last().click();
  await openRow.getByText(sample[2], { exact: true }).waitFor();

  await viewer.getByRole("tab", { name: "Source", exact: true }).click();
  const source = viewer.locator(".cm-scroller");
  await source.waitFor();
  // CodeMirror renders only nearby lines, and a single wrapped entry can fill the viewport.
  const scroller = await source.elementHandle();
  await viewer.page().waitForFunction(({ scroller, lastEntry }) => {
    if (Array.from(scroller.querySelectorAll(".cm-line")).some((line) => line.textContent === lastEntry)) return true;
    scroller.scrollTop = scroller.scrollHeight;
    return false;
  }, { scroller, lastEntry: sample.at(-1) });
  await scroller.dispose();
  const sourceLines = await source.evaluate(async (scroller, expected) => {
    const found = new Set();
    for (let step = 0; step < 30; step++) {
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const lines = [...scroller.querySelectorAll(".cm-line")].reverse();
      for (const line of lines) {
        if (expected.includes(line.textContent)) found.add(line.textContent);
      }
      if (found.size === expected.length || scroller.scrollTop === 0) break;
      scroller.scrollTop -= Math.max(1, Math.floor(scroller.clientHeight / 2));
    }
    return [...found].reverse();
  }, sample);
  assert.deepEqual(sourceLines, sample);
  await viewer.getByRole("tab", { name: "Entries", exact: true }).click();
  await entries.waitFor();
  assert.ok((await readFile(file, "utf8")).startsWith(original));
  console.log("Verified diagnostic log order, timestamps, disclosure, malformed lines, and original Source in Windows WebView2.");
}

async function testClearFromViewer() {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    for (const platform of ["Windows NT 10.0; Win64; x64", "X11; Linux x86_64", "Macintosh; Intel Mac OS X 10_15_7"]) {
      const page = await browser.newPage({ userAgent: `Mozilla/5.0 (${platform})`, viewport: { width: 1080, height: 700 } });
      page.setDefaultTimeout(8000);
      await page.route("http://dirlume.test/**", (route) => {
        const path = new URL(route.request().url()).pathname;
        return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
      });
      await page.addInitScript(({ initial, archive }) => {
        const windows = navigator.userAgent.includes("Windows");
        const home = windows ? "C:\\fixture" : "/fixture";
        const state = window.errorLogFixture = { source: initial, archive, clears: 0, reject: false };
        const documents = new Map();
        let documentId = 0;
        localStorage.setItem("dirlume.preferences.v1", JSON.stringify({ showMainMenu: true }));
        window.__TAURI_INTERNALS__ = {
          transformCallback: () => 1,
          invoke: async (command, args) => {
            if (command === "locations") return [{ label: "Home", path: home }];
            if (command === "list_directory") return { path: home, parent: null, omitted: 0, entries: [{
              name: "ordinary.jsonl", directory: false, hidden: false, link: false, size: 17, modified: null,
            }] };
            if (command === "file_icons") return args.items.map(() => null);
            if (command === "error_log") return home + (windows ? "\\" : "/") + "diagnostics.jsonl";
            if (command === "read_text") return { text: '{"record":"ordinary"}', encoding: "utf8" };
            if (command === "watch_directory" && args.name === "diagnostics.jsonl") { state.watcher = args.changes; return null; }
            if (command === "diagnostic_archives") return [1];
            if (command === "open_diagnostic_text") {
              const id = ++documentId;
              const text = args.archive ? state.archive : state.source;
              documents.set(id, text);
              return { id, encoding: "utf8", length: text.length, pageCount: 1 };
            }
            if (command === "close_text_pages") { documents.delete(args.id); return null; }
            if (command === "read_diagnostic_entries") {
              return { entries: documents.get(args.id).trimEnd().split("\n").filter(Boolean)
                .map((text, offset) => ({ offset, text })), older: null };
            }
            if (command === "read_text_window") return [{ text: documents.get(args.id), firstLine: 1 }];
            if (command === "clear_error_log") {
              state.clears++;
              if (state.reject) throw new Error("Fixture could not clear the error log.");
              state.source = "";
            }
            return null;
          },
        };
      }, { initial: sample[0] + "\n", archive: archiveSample + "\n" });
      await page.goto("http://dirlume.test/");
      const button = (scope, name) => scope.getByRole("button", { name, exact: true });
      const item = (scope, name) => scope.getByRole("menuitem", { name, exact: true });
      const main = page.getByRole("menubar", { name: "Main menu", exact: true });
      await item(main, "Help").click();
      assert.equal(await item(main, "Clear error log").count(), 0);
      await item(main, "Open error log").click();
      const viewer = page.getByRole("region", { name: "diagnostics.jsonl", exact: true });
      const entry = viewer.locator(".diagnostic-entry").first();
      await entry.waitFor();
      const dialog = page.getByRole("dialog", { name: "Clear error log", exact: true });
      const cancel = button(dialog, "Cancel");
      const clear = button(dialog, "Clear error log");
      const openClear = async (keyboard = false) => {
        const action = button(viewer, "Clear error log");
        if (keyboard) await action.press("Enter");
        else await action.click();
        await dialog.waitFor();
        await page.waitForFunction(() => document.activeElement?.textContent === "Cancel");
      };
      await openClear(true);
      await cancel.click();
      await entry.waitFor();
      assert.equal(await page.evaluate(() => window.errorLogFixture.clears), 0);

      await page.evaluate(() => { window.errorLogFixture.reject = true; });
      await viewer.getByRole("tab", { name: "Source", exact: true }).click();
      await viewer.locator(".cm-content").getByText("check_for_update", { exact: false }).waitFor();
      await openClear();
      await clear.click();
      await dialog.getByRole("alert").filter({ hasText: "Fixture could not clear the error log." }).waitFor();
      assert.equal(await page.evaluate(() => window.errorLogFixture.source), sample[0] + "\n");
      await page.evaluate(() => { window.errorLogFixture.reject = false; });
      await clear.click();
      await dialog.waitFor({ state: "hidden" });
      await viewer.getByText("No errors have been logged yet.", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => window.errorLogFixture.source), "");
      await viewer.getByRole("tab", { name: "Source", exact: true }).click();
      await viewer.locator(".cm-content").waitFor();
      assert.equal(await viewer.locator(".cm-content").textContent(), "");
      await viewer.getByRole("tab", { name: "Entries", exact: true }).click();
      await page.evaluate((next) => {
        window.errorLogFixture.source = next;
        window.errorLogFixture.watcher.onmessage(null);
      }, sample[1]);
      await viewer.getByText("native_runtime", { exact: true }).waitFor();
      await page.evaluate((lines) => {
        window.errorLogFixture.source = lines.join("\n") + "\n";
        window.errorLogFixture.watcher.onmessage(null);
      }, frontendSample);
      for (const [code, message] of [["type_error", "Cannot read a property of undefined."],
        ["unhandled_rejection", "Promise rejected with an object."]]) {
        const details = viewer.locator("details.diagnostic-entry").filter({ has: page.getByText(code, { exact: true }) });
        await details.locator("summary").click();
        await details.getByText(message, { exact: false }).waitFor();
        await details.getByText("Recent actions", { exact: true }).waitFor();
      }
      await viewer.getByRole("tab", { name: "Source", exact: true }).click();
      const source = viewer.locator(".cm-content");
      for (const line of frontendSample) await source.getByText(line, { exact: true }).waitFor();
      await checkLogWorkspace(page, viewer);
      await button(viewer, "Close document").click();

      const ordinary = page.locator('#left-files [data-tooltip="ordinary.jsonl"]');
      await ordinary.click();
      await page.locator("#left-files").press("F3");
      const file = page.getByRole("region", { name: "ordinary.jsonl", exact: true });
      await item(file.getByRole("menubar", { name: "Document menu", exact: true }), "File").click();
      assert.equal(await item(file, "Clear error log").count(), 0);
      await page.close();
    }
    for (const platform of ["Windows NT 10.0; Win64; x64", "X11; Linux x86_64"]) {
      await testTerminalDebugMode(browser, platform);
    }
    console.log("Verified the compact Log Viewer, numbered JSON Lines, archive selection, wrap settings, detached reattachment, and safe clearing across desktop platforms.");
  } finally {
    await browser.close();
  }
}

async function testTerminalDebugMode(browser, platform) {
  const page = await browser.newPage({ userAgent: "Mozilla/5.0 (" + platform + ")", viewport: { width: 1080, height: 700 } });
  try {
    page.setDefaultTimeout(8000);
    await page.route("http://dirlume.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
    });
    await page.addInitScript(() => {
      const windows = navigator.userAgent.includes("Windows");
      const home = windows ? "C:\\private-fixture" : "/private-fixture";
      const state = window.terminalDebugFixture = { entries: [], resizes: 0, rejectResize: false };
      let output;
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } },
        transformCallback: () => 1,
        invoke: async (command, args) => {
          if (command === "locations") return [{ label: "Home", path: home }];
          if (command === "list_directory") return { path: home, parent: null, entries: [], omitted: 0 };
          if (command === "file_icons") return [];
          if (command === "plugin:window|is_resizable") return true;
          if (command === "open_terminal") {
            output = args.output;
            const { directory, promptToken } = args.request;
            const shell = windows ? "powershell" : "bash";
            const prompt = "\x1b]2;" + promptToken + ":0:" + btoa(directory) + ":0::" + shell + "\x07fixture> ";
            output.onmessage({ event: "data", data: btoa(prompt) });
            return true;
          }
          if (command === "write_terminal" && args.data.endsWith("\r")) {
            output.onmessage({ event: "data", data: btoa("\r\nprivate-output-fixture\r\nfixture> ") });
          }
          if (command === "resize_terminal") {
            state.resizes++;
            if (state.rejectResize) throw new Error("Fixture resize failed.");
          }
          if (command === "report_diagnostic") {
            state.entries.push({ timestampMs: Date.now(), operation: args.operation, code: args.code, recentActions: [] });
          }
          if (command === "record_terminal_debug") {
            const { timestampMs, ...terminal } = args.terminal;
            state.entries.push({ timestampMs, operation: "terminal", code: "debug", terminal });
          }
          if (command === "error_log") return home + (windows ? "\\" : "/") + "diagnostics.jsonl";
          if (command === "open_diagnostic_text") return { id: 1, encoding: "utf8", length: 1, pageCount: 1 };
          if (command === "diagnostic_archives") return [];
          if (command === "read_diagnostic_entries") {
            return { entries: state.entries.map((entry, offset) => ({ offset, text: JSON.stringify(entry) })).reverse(), older: null };
          }
          return null;
        },
      };
    });
    await page.goto("http://dirlume.test/");
    const terminal = page.locator(".terminal-card:not([hidden])");
    const input = terminal.locator(".xterm-helper-textarea");
    const files = page.getByRole("listbox", { name: "left files", exact: true });
    const options = page.getByRole("dialog", { name: "Options", exact: true });
    const mode = options.getByRole("checkbox", { name: "Debug mode", exact: false });
    const button = (scope, name) => scope.getByRole("button", { name, exact: true });
    const setMode = async (previous, next) => {
      await page.evaluate(() => { window.isTauri = false; });
      await button(page, "Options").press("Enter");
      const search = options.getByRole("searchbox", { name: "Search settings" });
      await search.fill("Debug mode");
      await search.press("Enter");
      await mode.waitFor();
      assert.equal(await mode.isChecked(), previous);
      await mode.setChecked(next);
      await page.evaluate(() => { window.isTauri = true; });
      if (previous !== next) await button(options, "Apply").click();
      await button(options, "Done").click();
      await options.waitFor({ state: "hidden" });
    };
    const debugEntries = () => page.evaluate(() => window.terminalDebugFixture.entries.filter(({ code }) => code === "debug"));
    await terminal.locator(".xterm-rows").getByText("fixture>").waitFor();
    await setMode(false, false);
    await page.evaluate(() => { window.terminalDebugFixture.rejectResize = true; });
    await input.press("F12");
    await page.waitForFunction(() => window.terminalDebugFixture.entries.some(({ operation, code }) =>
      operation === "resize_terminal" && code !== "debug"));
    assert.deepEqual(await debugEntries(), []);
    await page.evaluate(() => { window.terminalDebugFixture.rejectResize = false; });
    await input.press("F12");
    await page.locator(".terminal-card[data-compact]:not([hidden])").waitFor();
    await setMode(false, true);
    await input.focus();
    await files.focus();
    await input.focus();
    await input.press("F12");
    // PowerShell keeps its row count when collapsed. Change the width to force a real PTY resize.
    await page.setViewportSize({ width: 1150, height: 700 });
    await input.pressSequentially("private-command-fixture");
    await input.press("Enter");
    await terminal.locator(".xterm-rows").getByText("private-output-fixture", { exact: true }).waitFor();
    await page.waitForFunction(() => {
      const observed = window.terminalDebugFixture.entries.filter(({ code }) => code === "debug").map(({ terminal }) => terminal);
      return ["compact", "expanded"].every((mode) => observed.some((entry) => entry.mode === mode && entry.event === "layout")) &&
        ["focus", "blur", "resize_requested", "resize_applied", "pty_resized"].every((event) => observed.some((entry) => entry.event === event));
    });
    const entries = await debugEntries();
    assert.deepEqual(entries.map(({ timestampMs }) => timestampMs), entries.map(({ timestampMs }) => timestampMs).sort((a, b) => a - b));
    assert.doesNotMatch(JSON.stringify(entries), /private-(?:command|output|fixture)/);
    for (const { terminal } of entries) {
      for (const key of ["rows", "columns", "cursorRow", "cursorColumn", "viewportRow", "bufferBaseRow"]) {
        assert.ok(Number.isInteger(terminal[key]), key);
      }
    }
    await setMode(true, false);
    const previous = await debugEntries();
    const resizes = await page.evaluate(() => window.terminalDebugFixture.resizes);
    await input.press("F12");
    await files.focus();
    await input.focus();
    await page.setViewportSize({ width: 1080, height: 700 });
    await page.waitForFunction((resizes) => window.terminalDebugFixture.resizes > resizes, resizes);
    assert.deepEqual(await debugEntries(), previous);

    const menu = page.getByRole("menubar", { name: "Main menu", exact: true });
    await menu.getByRole("menuitem", { name: "Help", exact: true }).click();
    await menu.getByRole("menuitem", { name: "Open error log", exact: true }).click();
    const viewer = page.getByRole("region", { name: "Diagnostic entries", exact: true });
    const debugRow = viewer.locator("details").filter({ has: page.getByText("Debug", { exact: true }) }).first();
    await debugRow.locator("summary").click();
    await debugRow.getByText(/"cursorRow":/).waitFor();
    assert.equal(await viewer.getByText("resize_terminal", { exact: true }).count(), 1);
    console.log("Verified Debug mode, immediate toggling, filtered terminal metadata, and normal errors with " + platform + " client settings.");
  } finally {
    await page.close();
  }
}

async function checkLogWorkspace(page, viewer) {
  const tab = (scope, name) => scope.getByRole("tab", { name, exact: true });
  const archive = viewer.getByRole("combobox", { name: "Error log file", exact: true });
  const text = viewer.locator(".cm-content");
  await text.locator(".syntax-property").first().waitFor();
  await text.locator(".syntax-number").first().waitFor();
  const numbers = await viewer.locator(".cm-lineNumbers .cm-gutterElement").evaluateAll((cells) =>
    cells.filter((cell) => getComputedStyle(cell).visibility === "visible").map((cell) => cell.textContent));
  assert.deepEqual(numbers.slice(0, 2), ["1", "2"]);
  const entries = tab(viewer, "Entries");
  await tab(viewer, "Source").focus();
  await page.keyboard.press("ArrowLeft");
  assert.equal(await entries.getAttribute("aria-selected"), "true");
  assert.equal(await entries.evaluate((node) => document.activeElement === node), true);
  await page.keyboard.press("ArrowRight");
  await archive.selectOption("1");
  await text.locator(".syntax-string").filter({ hasText: "archive_fixture" }).waitFor();
  assert.equal(await viewer.getByRole("button", { name: "Clear error log", exact: true }).isEnabled(), false);
  const scroller = viewer.locator(".cm-scroller");
  assert.ok(await scroller.evaluate((node) => node.scrollWidth > node.clientWidth));
  assert.equal(await text.locator(".cm-line").first().textContent(), archiveSample);
  const display = viewer.getByRole("menubar", { name: "Document menu", exact: true }).getByRole("menuitem", { name: "Display", exact: true });
  for (const checked of ["false", "true"]) {
    await display.click();
    const wrap = viewer.getByRole("menuitemcheckbox", { name: "Wrap lines", exact: true });
    assert.equal(await wrap.getAttribute("aria-checked"), checked);
    await wrap.click();
    await page.waitForFunction((wrapped) => Boolean(document.querySelector(".log-source .cm-content.cm-lineWrapping")) === wrapped, checked === "false");
  }
  const toolbar = viewer.locator(".log-view-toolbar");
  const search = viewer.getByRole("searchbox", { name: "Search text", exact: true });
  await search.waitFor();
  const [tabsBox, searchBox] = await Promise.all([tab(viewer, "Source").boundingBox(), search.boundingBox()]);
  assert.ok(Math.abs(tabsBox.y - searchBox.y) < 8, "Tabs and search share the toolbar at desktop width");
  const logTab = page.getByRole("button", { name: "Log Viewer", exact: true });
  await logTab.press("Shift+F10");
  const detach = page.getByRole("menuitem", { name: "Move to New Window", exact: true });
  const [popup] = await Promise.all([page.waitForEvent("popup"), detach.click()]);
  const detached = popup.getByRole("region", { name: "diagnostics.jsonl", exact: true });
  const moveBack = detached.getByRole("button", { name: "Move to Main Window", exact: true });
  await moveBack.waitFor();
  assert.match(await popup.title(), /^Log Viewer/);
  assert.equal(await detached.getByRole("heading", { name: "Log Viewer", exact: true }).count(), 0);
  assert.equal(await popup.locator(".detached-document > .document-group-tabs").isVisible(), false);
  assert.equal(await tab(detached, "Source").getAttribute("aria-selected"), "true");
  assert.equal(await detached.getByRole("combobox", { name: "Error log file", exact: true }).inputValue(), "1");
  await moveBack.press("Shift+Tab");
  await popup.keyboard.press("Tab");
  assert.ok(await moveBack.evaluate((node) => node.matches(":focus-visible")));
  await Promise.all([popup.waitForEvent("close"), moveBack.press("Enter").catch((error) => {
    if (!popup.isClosed() || !/Target page, context or browser has been closed/.test(error.message)) throw error;
  })]);
  await viewer.waitFor();
  assert.equal(await tab(viewer, "Source").getAttribute("aria-selected"), "true");
  assert.equal(await archive.inputValue(), "1");
  await text.locator(".syntax-string").filter({ hasText: "archive_fixture" }).waitFor();
  await viewer.getByRole("button", { name: "Refresh", exact: true }).click();
  await text.locator(".syntax-string").filter({ hasText: "archive_fixture" }).waitFor();
  await page.setViewportSize({ width: 440, height: 700 });
  await page.emulateMedia({ colorScheme: "dark" });
  const [toolbarBox, smallSearchBox] = await Promise.all([toolbar.boundingBox(), search.boundingBox()]);
  assert.ok(smallSearchBox.x >= toolbarBox.x && smallSearchBox.x + smallSearchBox.width <= toolbarBox.x + toolbarBox.width + 1);
  await page.setViewportSize({ width: 1080, height: 700 });
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await testClearFromViewer();
