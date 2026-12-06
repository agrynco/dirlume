import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { openMainMenu } from "./menu-header-smoke.mjs";
import { checkComparisonOptionsIcon, checkComparisonOptionToggles, closeToolWindow } from "./tool-window-smoke.mjs";

const browser = await chromium.launch({ channel: "chrome" });
const location = (root, protocol = "local", connection = protocol) => ({ root, protocol, connection });
const local = [location("left"), location("right")];
const protocols = ["FTP", "FTPS", "SFTP"];
const scenarios = [local, ...protocols.flatMap((protocol) => [
  [local[0], location("right", protocol)], [location("left", protocol), local[1]],
]), [location("left", "SFTP"), location("right", "SFTP")],
  [location("left", "FTPS", "first"), location("right", "FTPS", "second")],
  [location("left", "FTP"), location("right", "SFTP")]];

const context = await browser.newContext({ viewport: { width: 1120, height: 720 }, locale: "en-US" });
context.setDefaultTimeout(12000);
const page = await context.newPage();
let folderPage;
let dialog;
const windows = new Map([["main", page]]);
const windowLabels = new Map();
const launches = [];
let comparisonReadError;
let comparisonReadGate;
const pageErrors = [];
context.on("page", (view) => view.on("pageerror", (error) => pageErrors.push(error.message)));
page.on("pageerror", (error) => pageErrors.push(error.message));
const userAgent = await page.evaluate(() => navigator.userAgent);
const prefix = /Windows/.test(userAgent) ? "C:/fixture" : "/fixture";
const themedFrame = /Windows|Linux/.test(userAgent);
await context.route("http://dirlume.test/**", (route) => {
  const path = new URL(route.request().url()).pathname;
  return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
});
await context.exposeBinding("fixtureWindow", async ({ page: view }, command, args) => {
  if (command === "open_tool_window") {
    const payload = args.folderComparison ?? args.comparison;
    const prefix = args.folderComparison ? "compare-folders" : "compare";
    const key = `${prefix}:${payload.key}`;
    const existing = windows.get(windowLabels.get(key));
    if (existing) {
      await view.evaluate(() => { window.comparisonFixture.reopened++; });
      await existing.bringToFront();
      return null;
    }
    const label = `${prefix}-${launches.length}`;
    launches.push(args);
    const tool = await context.newPage();
    windows.set(label, tool);
    windowLabels.set(key, label);
    const closed = tool.waitForEvent("close", { timeout: 0 });
    const url = new URL("http://dirlume.test/");
    url.searchParams.set("label", label);
    url.searchParams.set("payload", JSON.stringify(payload));
    await tool.goto(url.toString());
    await closed;
    windows.delete(label);
    windowLabels.delete(key);
  } else if (command === "plugin:event|emit_to") {
    await windows.get(args.target.label)?.evaluate(({ event, payload }) => window.comparisonFixture.dispatch(event, payload), args);
  } else if (command === "plugin:window|close" || command === "plugin:window|destroy") {
    setImmediate(() => void view.close().catch(() => {}));
  } else if (command === "plugin:window|get_all_windows") {
    return [...windows.keys()];
  } else if (command === "plugin:window|set_focus") {
    await windows.get(args.label)?.bringToFront();
  } else if (command === "comparison_read_error") {
    await comparisonReadGate;
    return comparisonReadError ?? null;
  }
  return null;
});
await context.addInitScript((prefix) => {
  if (location.origin !== "http://dirlume.test") return;
  const fixture = { reads: [], operations: [], denied: false, slow: false, request: 0, reopened: 0 };
  window.comparisonFixture = fixture;
  const query = new URLSearchParams(location.search);
  const label = query.get("label") ?? "main";
  const payload = JSON.parse(query.get("payload") ?? "null");
  if (label.startsWith("compare-folders-")) window.__dirlumeFolderComparison = payload;
  else if (label !== "main") window.__dirlumeComparison = payload;
  const config = label === "main" ? JSON.parse(sessionStorage.getItem("comparison-roots") ?? "null") : null;
  const connections = new Map(config?.map((source, index) => [source.connection, { ...source, id: index + 11 }]) ?? []);
  if (config) {
    const pane = ({ root, protocol, connection }) => {
      const place = { kind: "local", path: prefix + "/" + root, parent: null };
      const location = { profileId: connection, segments: [root] };
      return { place, history: [place], position: 0, marked: [], filter: "",
        ftp: protocol !== "local" && protocol !== "SFTP" ? location : undefined,
        remote: protocol === "SFTP" ? { ...location, kind: "ssh", address: connection } : undefined };
    };
    localStorage.setItem("dirlume.workspace.v1", JSON.stringify({ panels: { left: pane(config[0]), right: pane(config[1]) },
      active: "left", split: 50, terminalHeight: 32, activeDocument: null, documents: [] }));
  }
  const file = (name, size = 10, modified = 500) => ({ name, size, modified, hidden: false, directory: false, link: false });
  const folder = (name, link = false) => ({ ...file(name, null, null), directory: true, link });
  const listingFor = (parts) => {
    const [root, child] = parts;
    const left = root === "left";
    if (child === "nested") {
      if (fixture.denied && !left) throw new Error("Permission denied.");
      return { omitted: 0, entries: [file("nested-change.txt", 10, left ? 400 : 500), ...(left ? [file("left-nested.txt")] : [])] };
    }
    if (child) return { omitted: 0, entries: [] };
    return { omitted: 0, entries: [
      file(left ? "left-only.txt" : "right-only.txt"),
      file("updated.txt", left ? 100 : 50, left ? 800 : 600), file("size-only.txt", left ? 33 : 55),
      file("unknown-time.txt", 10, left ? null : 500), file("same.txt"),
      left ? folder("type-changed") : file("type-changed"), folder("nested"), folder("linked", true),
      ...(fixture.many ? Array.from({ length: 110 }, (_, index) => file(`file-${index}.txt`, left ? 20 : 10)) : []),
    ] };
  };
  window.isTauri = true;
  const callbacks = new Map();
  const listeners = new Map();
  fixture.dispatch = (event, payload) => {
    if (listeners.has(event)) callbacks.get(listeners.get(event))?.({ event, payload });
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label }, currentWebview: { label } },
    transformCallback: (handler) => { callbacks.set(callbacks.size + 1, handler); return callbacks.size; },
    invoke: async (command, args = {}) => {
      fixture.operations.push(command);
      switch (command) {
        case "plugin:event|listen": listeners.set(args.event, args.handler); return args.handler;
        case "plugin:window|is_resizable": return true;
        case "open_tool_window":
        case "plugin:window|close":
        case "plugin:window|destroy":
        case "plugin:window|get_all_windows":
        case "plugin:window|set_focus":
        case "plugin:event|emit_to": return window.fixtureWindow(command, args);
        case "read_text":
        case "read_ftp_text":
        case "read_ssh_text": {
          const parts = args.segments ?? [...args.directory.replaceAll("\\", "/").slice(prefix.length + 1).split("/"), args.name];
          fixture.reads.push({ command, parts, id: args.id });
          if (await window.fixtureWindow("comparison_read_error") === parts[0]) throw new Error("Permission denied.");
          const name = parts.at(-1);
          const text = name === "same.txt" ? "identical contents" : `${parts[0]} text for ${name}`;
          return { text: text + "\n", encoding: "utf8", lineEnding: "lf", revision: "fixture" };
        }
        case "locations": return [{ path: prefix + "/left", label: "Home" }];
        case "format_timestamps": return args.timestamps.map((value) => args.style === "date"
          ? "06.12.2026" : value === 800 ? "9:31" : value === 600 ? "9:29" : "9:00");
        case "begin_netbox_request": return `request-${++fixture.request}`;
        case "connect_ftp":
        case "connect_ssh": {
          const { id, protocol } = connections.get(args.id);
          return { ...(command === "connect_ssh" ? { kind: "connected" } : {}),
            id, address: args.id, origin: `${protocol.toLowerCase()}://${args.id}.fixture`,
            segments: args.segments, listing: listingFor(args.segments) };
        }
        case "list_directory": {
          const parts = args.path.replaceAll("\\", "/").slice(prefix.length + 1).split("/");
          fixture.reads.push({ command, parts });
          return { ...listingFor(parts), path: args.path, parent: null };
        }
        case "list_ftp":
        case "list_ssh":
          fixture.reads.push({ command, id: args.id, parts: args.segments });
          if (fixture.slow && args.segments.join("/") === "right") {
            fixture.blockedRequest = args.request;
            await new Promise((done) => { fixture.release = done; });
          }
          return { ...listingFor(args.segments), elevated: false };
        case "finish_netbox_request": {
          if (fixture.release && fixture.blockedRequest === args.id) { fixture.release(); fixture.release = null; }
          return null;
        }
        case "file_icons": return [];
        default: return null;
      }
    },
  };
}, prefix);

const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const row = (path) => dialog.getByRole("row").filter({ has: folderPage.getByRole("rowheader", { name: path, exact: true }) });
const trace = () => folderPage.evaluate(() => ({ reads: window.comparisonFixture.reads, operations: window.comparisonFixture.operations }));
const footerAtBottom = () => dialog.evaluate((element) => {
  const footer = element.querySelector(".dialog-footer").getBoundingClientRect();
  return Math.abs(element.getBoundingClientRect().bottom - footer.bottom) <= 2;
});
async function openPair(path, activation = "click") {
  const action = button(row(path), "Compare file");
  const [view] = await Promise.all([context.waitForEvent("page"), activation === "click" ? action.click() : action.press("Enter")]);
  const comparison = view.getByRole("dialog", { name: "Compare files", exact: true });
  await comparison.waitFor();
  return { view, comparison };
}
async function prepare(roots, opener = "search") {
  await page.evaluate((roots) => sessionStorage.setItem("comparison-roots", JSON.stringify(roots)), roots);
  await page.reload({ waitUntil: "domcontentloaded" });
  for (const [index, side] of ["left", "right"].entries()) {
    const expected = (roots[index].protocol === "local" ? prefix : "") + "/" + side;
    await page.waitForFunction(([side, expected]) => document.getElementById(side + "-path")?.dataset.path === expected, [side, expected])
      .catch(async (error) => {
        const paths = await page.locator("#left-path, #right-path").evaluateAll((items) => items.map((item) => item.dataset.path));
        throw new Error(`Expected ${roots[index].protocol} ${side} pane at ${expected}. Actual paths ${JSON.stringify(paths)}. ${pageErrors.join("\n")}`, { cause: error });
      });
  }
  [folderPage] = await Promise.all([context.waitForEvent("page"), (async () => {
    if (opener === "files") {
      await (await openMainMenu(page, "Files")).getByRole("menuitem", { name: "Compare folders", exact: true }).click();
    } else if (opener === "context") {
      await page.locator("#left-files").getByRole("option", { name: /^left-only/ }).click({ button: "right" });
      await page.getByRole("menu", { name: "File actions", exact: true })
        .getByRole("menuitem", { name: "Compare folders", exact: true }).click();
    } else {
      await openMainMenu(page, "Commands");
      const search = page.getByRole("searchbox", { name: "Find a command", exact: true });
      await search.fill("Compare folders");
      await search.press("Enter");
    }
  })()]).catch(async (error) => {
    const commands = await page.evaluate(() => window.comparisonFixture.operations.slice(-15));
    throw new Error(`Could not open Compare folders via ${opener} (${roots.map(({ protocol }) => protocol).join(" and ")}). Commands: ${commands.join(", ")}. ${pageErrors.join("\n")}`, { cause: error });
  });
  dialog = folderPage.getByRole("dialog", { name: "Compare folders", exact: true });
  await dialog.waitFor();
  assert.notEqual(folderPage, page);
  assert.equal(await dialog.evaluate((element) => element.classList.contains("dialog-window")), true);
  await folderPage.evaluate(() => Object.assign(window.comparisonFixture, { reads: [], operations: [] }));
}

try {
  await page.goto("http://dirlume.test/");
  for (const [index, roots] of scenarios.entries()) {
    await prepare(roots, ["files", "context"][index] ?? "search");
    assert.ok(await footerAtBottom(), "The footer sits at the bottom during setup.");
    for (const { root, protocol, connection } of roots) {
      await dialog.getByText((protocol === "local" ? prefix : "") + "/" + root, { exact: true }).waitFor();
      if (protocol !== "local") await dialog.locator("dt").filter({ hasText: connection }).first().waitFor();
    }
    await button(dialog, "Compare").click();
    await dialog.getByText(/^Comparison complete/).waitFor();
    assert.ok(await footerAtBottom(), "The footer sits at the bottom after scanning.");
    await row("updated.txt").getByText("06.12.2026, 9:31", { exact: true }).waitFor();
    await row("updated.txt").getByText("06.12.2026, 9:29", { exact: true }).waitFor();
    if (index === 0) {
      const paneRow = page.locator("#left-files").getByRole("option", { name: /^updated/ });
      await paneRow.getByText("06.12.2026", { exact: true }).waitFor();
      await paneRow.getByText("9:31", { exact: true }).waitFor();
    }
    for (const [path, finding] of [["left-only.txt", "Left only"], ["right-only.txt", "Right only"],
      ["updated.txt", "Left is newer"], ["updated.txt", "Sizes differ"], ["size-only.txt", "Sizes differ"],
      ["unknown-time.txt", "Modification time unavailable"], ["type-changed", "File and folder differ"],
      ["nested/nested-change.txt", "Right is newer"], ["nested/left-nested.txt", "Left only"]]) {
      await row(path).getByRole("img", { name: finding, exact: true }).waitFor();
    }
    await dialog.getByLabel("Show matching files").check();
    await row("same.txt").getByRole("img", { name: "Size and modification time match", exact: true }).waitFor();
    const { reads, operations } = await trace();
    for (const { root, protocol } of roots) {
      const command = protocol === "local" ? "list_directory" : protocol === "SFTP" ? "list_ssh" : "list_ftp";
      assert.deepEqual(reads.filter((read) => read.parts[0] === root && read.command === command).map((read) => read.parts.join("/")),
        [root, root + "/nested", ...(root === "left" ? [root + "/type-changed"] : [])]);
    }
    assert.ok(!operations.some((command) => /^(connect_|read_|download_|stat_)/.test(command)), operations.join(", "));
    if (roots[0].protocol !== "local" && roots[1].protocol !== "local") {
      assert.equal(reads[0].id === reads.find((read) => read.parts[0] === "right").id, roots[0].connection === roots[1].connection);
    }
    for (const path of ["left-only.txt", "right-only.txt", "type-changed"]) assert.equal(await button(row(path), "Compare file").count(), 0);
    if (index === 0) {
      const newer = row("updated.txt").getByRole("img", { name: "Left is newer", exact: true });
      const size = row("updated.txt").getByRole("img", { name: "Sizes differ", exact: true });
      assert.notEqual(await newer.locator("svg").innerHTML(), await size.locator("svg").innerHTML());
      await newer.hover();
      await folderPage.getByRole("tooltip", { name: "Left is newer", exact: true }).waitFor();
      await folderPage.mouse.move(0, 0);
      await newer.press("Tab");
      assert.ok(await size.evaluate((element) => element === document.activeElement));
      await folderPage.getByRole("tooltip", { name: "Sizes differ", exact: true }).waitFor();
    }
    const { view, comparison } = await openPair("nested/nested-change.txt", index % 2 ? "keyboard" : "click");
    const difference = comparison.getByLabel("File differences", { exact: true });
    await difference.getByText("left text for nested-change.txt", { exact: true }).waitFor();
    await difference.getByText("right text for nested-change.txt", { exact: true }).waitFor();
    if (index === 0) {
      await view.waitForFunction(() => document.activeElement?.classList.contains("comparison"));
      if (themedFrame) {
        const controlsReached = new Set();
        for (let step = 0; step < 10; step++) {
          await view.keyboard.press("Shift+Tab");
          controlsReached.add(await view.evaluate(() => document.activeElement?.getAttribute("aria-label")));
        }
        for (const name of ["Minimize window", "Maximize window", "Close window"]) assert.ok(controlsReached.has(name), name);
      }
      await checkComparisonOptionsIcon(view, "click");
      await checkComparisonOptionToggles(view);
    }
    const pair = launches.at(-1).comparison;
    for (const [side, root] of [["left", roots[0]], ["right", roots[1]]]) {
      assert.equal(pair[side].name, "nested-change.txt");
      if (root.protocol === "local") assert.equal(pair[side].place.path.replaceAll("\\", "/"), `${prefix}/${side}/nested`);
      else assert.deepEqual(pair[side].place.segments, [side, "nested"]);
    }
    await closeToolWindow(view);
    if (index === 0) {
      let releaseReads;
      comparisonReadGate = new Promise((resolve) => { releaseReads = resolve; });
      const identical = await openPair("same.txt");
      const pending = identical.comparison.getByRole("region", { name: "Comparison content", exact: true });
      assert.ok(await pending.evaluate((element) => document.activeElement === element));
      const options = button(identical.comparison, "Options");
      await options.focus();
      releaseReads();
      comparisonReadGate = undefined;
      await identical.comparison.getByLabel("File differences", { exact: true }).waitFor();
      assert.ok(await options.evaluate((element) => document.activeElement === element));
      assert.equal(await button(identical.comparison, "Apply to left").isEnabled(), false);
      assert.equal(await button(identical.comparison, "Apply to right").isEnabled(), false);
      await closeToolWindow(identical.view);

      for (const [destination, source] of [["left", "right"], ["right", "left"]]) {
        const pair = await openPair("updated.txt");
        await pair.comparison.getByLabel("File differences", { exact: true }).getByText(`${source} text for updated.txt`, { exact: true }).waitFor();
        const action = button(pair.comparison, `Apply to ${destination}`);
        await action.focus();
        await pair.view.getByRole("tooltip", { name: `Apply to ${destination}`, exact: true }).waitFor();
        await action.press("Enter");
        const changed = pair.comparison.getByLabel("File differences", { exact: true }).locator(`[data-diff-side="${destination}"]`);
        await changed.getByText(`${source} text for updated.txt`, { exact: true }).waitFor();
        await closeToolWindow(pair.view, async () => {
          await pair.view.keyboard.press("Escape");
          await button(pair.view.getByRole("dialog", { name: "Unsaved changes", exact: true }), "Discard changes").click();
        });
      }
    }
    assert.equal(await dialog.getByLabel("Show matching files").isChecked(), true);
    await row("same.txt").waitFor();
    if (process.env.DIRLUME_FOLDER_COMPARISON_SCREENSHOT && roots === scenarios.at(-1)) {
      await folderPage.screenshot({ path: process.env.DIRLUME_FOLDER_COMPARISON_SCREENSHOT });
    }
    await closeToolWindow(folderPage, () => button(dialog.locator(".dialog-footer"), "Close").click());
  }

  await prepare([local[0], location("right", "SFTP")]);
  await folderPage.evaluate(() => { window.comparisonFixture.many = true; });
  await button(dialog, "Compare").click();
  await dialog.getByText(/^Comparison complete/).waitFor();
  const originalHeight = (await dialog.boundingBox()).height;
  await dialog.locator(".window-resize-marker").waitFor();
  assert.equal(await dialog.locator(".tool-window-resize-edge").count(), themedFrame ? 7 : 0);
  await folderPage.setViewportSize({ width: 880, height: 620 });
  assert.ok((await dialog.boundingBox()).height < originalHeight - 50, "The results window can be resized shorter.");
  const body = dialog.locator(".folder-comparison-results");
  assert.ok(await body.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    return element.scrollTop > 0;
  }), "A long result scrolls within the comparison.");
  assert.ok(await footerAtBottom(), "Scrolling results keeps the footer at the bottom.");
  await button(dialog, "Next").click();
  const resultPage = await dialog.locator(".folder-comparison-pages [role=status]").textContent();
  for (const side of ["left", "right"]) {
    comparisonReadError = side;
    const { view, comparison } = await openPair("file-99.txt");
    await comparison.getByText(new RegExp(`Could not read the ${side} file\\.`)).waitFor();
    assert.ok(await comparison.getByRole("region", { name: "Comparison content", exact: true })
      .evaluate((element) => document.activeElement === element));
    const scroll = await body.evaluate((element) => element.scrollTop);
    await closeToolWindow(view);
    assert.equal(await body.evaluate((element) => element.scrollTop), scroll);
    assert.equal(await dialog.locator(".folder-comparison-pages [role=status]").textContent(), resultPage);
  }
  comparisonReadError = undefined;
  await folderPage.evaluate(() => Object.assign(window.comparisonFixture, { many: false, reads: [] }));
  await dialog.getByLabel("Include subfolders").uncheck();
  await button(dialog, "Compare").click();
  await dialog.getByText(/^Comparison complete/).waitFor();
  assert.deepEqual((await trace()).reads.map(({ parts }) => parts.join("/")), ["left", "right"]);
  assert.equal(await row("nested/nested-change.txt").count(), 0);

  await dialog.getByLabel("Include subfolders").check();
  await folderPage.evaluate(() => { window.comparisonFixture.denied = true; });
  await button(dialog, "Compare").click();
  await dialog.getByText(/^Comparison incomplete/).waitFor();
  await dialog.getByRole("list", { name: "Folders with incomplete listings" }).getByText("Right · nested").waitFor();
  assert.equal(await row("nested/left-nested.txt").count(), 0);

  await folderPage.evaluate(() => Object.assign(window.comparisonFixture, { denied: false, slow: true, reads: [] }));
  await button(dialog, "Compare").click();
  await dialog.getByText(/^Scanning Right/).waitFor();
  assert.ok(await footerAtBottom(), "The footer sits at the bottom while scanning.");
  await folderPage.waitForFunction(() => !!window.comparisonFixture.release);
  await button(dialog, "Cancel scan").click();
  await dialog.getByText(/^Comparison incomplete/).waitFor();
  assert.deepEqual((await trace()).reads.filter(({ command }) => command === "list_ssh").map(({ parts }) => parts.join("/")), ["right"]);
  assert.deepEqual(pageErrors, []);
  console.log("Verified standalone folder comparison and file diffs for local, FTP, FTPS and SFTP panes, result icons, regional timestamps, resizing, shallow scans, partial failures and cancellation.");
} finally {
  await browser.close();
}
