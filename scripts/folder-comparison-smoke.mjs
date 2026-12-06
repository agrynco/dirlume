import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { openMainMenu } from "./menu-header-smoke.mjs";

const browser = await chromium.launch({ channel: "chrome" });
const location = (root, protocol = "local", connection = protocol) => ({ root, protocol, connection });
const local = [location("left"), location("right")];
const protocols = ["FTP", "FTPS", "SFTP"];
const scenarios = [local, ...protocols.flatMap((protocol) => [
  [local[0], location("right", protocol)], [location("left", protocol), local[1]],
]), [location("left", "SFTP"), location("right", "SFTP")],
  [location("left", "FTPS", "first"), location("right", "FTPS", "second")],
  [location("left", "FTP"), location("right", "SFTP")]];

const page = await browser.newPage({ viewport: { width: 1120, height: 720 }, locale: "en-US" });
page.setDefaultTimeout(12000);
const pageErrors = [];
page.on("pageerror", (error) => pageErrors.push(error.message));
page.on("console", (message) => { if (message.type() === "error") pageErrors.push(message.text()); });
const prefix = /Windows/.test(await page.evaluate(() => navigator.userAgent)) ? "C:/fixture" : "/fixture";
await page.route("http://dirlume.test/**", (route) => {
  const path = new URL(route.request().url()).pathname;
  return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
});
await page.addInitScript((prefix) => {
  const fixture = { reads: [], operations: [], denied: false, slow: false, request: 0 };
  window.comparisonFixture = fixture;
  const config = JSON.parse(sessionStorage.getItem("comparison-roots") ?? "null");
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
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    transformCallback: () => 1,
    invoke: async (command, args = {}) => {
      fixture.operations.push(command);
      switch (command) {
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
const dialog = page.getByRole("dialog", { name: "Compare folders", exact: true });
const row = (path) => dialog.getByRole("row").filter({ has: page.getByRole("rowheader", { name: path, exact: true }) });
const trace = () => page.evaluate(() => ({ reads: window.comparisonFixture.reads, operations: window.comparisonFixture.operations }));
const footerAtBottom = () => dialog.evaluate((element) => {
  const footer = element.querySelector(".dialog-footer").getBoundingClientRect();
  return Math.abs(element.getBoundingClientRect().bottom - footer.bottom) <= 2;
});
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
  await dialog.waitFor();
  await page.evaluate(() => Object.assign(window.comparisonFixture, { reads: [], operations: [] }));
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
      await row(path).getByText(finding, { exact: true }).waitFor();
    }
    await dialog.getByLabel("Show matching files").check();
    await row("same.txt").getByText("Size and modification time match", { exact: true }).waitFor();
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
    if (process.env.DIRLUME_FOLDER_COMPARISON_SCREENSHOT && roots === scenarios.at(-1)) {
      await page.screenshot({ path: process.env.DIRLUME_FOLDER_COMPARISON_SCREENSHOT });
    }
    await button(dialog.locator(".dialog-footer"), "Close").click();
  }

  await prepare([local[0], location("right", "SFTP")]);
  await page.evaluate(() => { window.comparisonFixture.many = true; });
  await button(dialog, "Compare").click();
  await dialog.getByText(/^Comparison complete/).waitFor();
  const originalHeight = (await dialog.boundingBox()).height;
  const grip = await dialog.locator('[data-resize-edge="se"]').boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 - 100, { steps: 4 });
  await page.mouse.up();
  assert.ok((await dialog.boundingBox()).height < originalHeight - 50, "The results window can be resized shorter.");
  const body = dialog.locator(".folder-comparison");
  assert.ok(await body.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    return element.scrollTop > 0;
  }), "A long result scrolls within the comparison.");
  assert.ok(await footerAtBottom(), "Scrolling results keeps the footer at the bottom.");
  await page.evaluate(() => Object.assign(window.comparisonFixture, { many: false, reads: [] }));
  await dialog.getByLabel("Include subfolders").uncheck();
  await button(dialog, "Compare").click();
  await dialog.getByText(/^Comparison complete/).waitFor();
  assert.deepEqual((await trace()).reads.map(({ parts }) => parts.join("/")), ["left", "right"]);
  assert.equal(await row("nested/nested-change.txt").count(), 0);

  await dialog.getByLabel("Include subfolders").check();
  await page.evaluate(() => { window.comparisonFixture.denied = true; });
  await button(dialog, "Compare").click();
  await dialog.getByText(/^Comparison incomplete/).waitFor();
  await dialog.getByRole("list", { name: "Folders with incomplete listings" }).getByText("Right · nested").waitFor();
  assert.equal(await row("nested/left-nested.txt").count(), 0);

  await page.evaluate(() => Object.assign(window.comparisonFixture, { denied: false, slow: true, reads: [] }));
  await button(dialog, "Compare").click();
  await dialog.getByText(/^Scanning Right/).waitFor();
  assert.ok(await footerAtBottom(), "The footer sits at the bottom while scanning.");
  await page.waitForFunction(() => !!window.comparisonFixture.release);
  assert.equal(await dialog.getAttribute("aria-modal"), null);
  await button(dialog, "Cancel scan").click();
  await dialog.getByText(/^Comparison incomplete/).waitFor();
  assert.deepEqual((await trace()).reads.filter(({ command }) => command === "list_ssh").map(({ parts }) => parts.join("/")), ["right"]);
  console.log("Verified folder comparison for local, FTP, FTPS and SFTP panes, shared and independent connections, metadata, shallow scans, partial failures and cancellation.");
} finally {
  await browser.close();
}
