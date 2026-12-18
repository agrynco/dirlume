import assert from "node:assert/strict";
import { installTerminalOutputFixture, pasteTerminal, textPoint } from "./terminal-smoke-helpers.mjs";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

const longUrl = `https://example.org/${"device/".repeat(22)}confirm?name=two%20words&mode=browser#finished`;
const labeledUrl = "https://example.org/activate?code=two%20words#continue";
const labeled = "Open device sign-in";
const rejected = "Blocked file scheme";
const malformed = "Broken web link";
const output = [longUrl, `\x1b]8;;${labeledUrl}\x07${labeled}\x1b]8;;\x07`,
  `\x1b]8;;file:///tmp/example\x07${rejected}\x1b]8;;\x07`, `\x1b]8;;https://[invalid]\x07${malformed}\x1b]8;;\x07`].join("\r\n");

async function checkLinks(page, terminal, { mac = false, native = false } = {}) {
  const rows = terminal.locator(".xterm-rows");
  const tooltip = page.getByRole("tooltip");
  const requests = () => page.evaluate(() => window.terminalLinks.requests);
  const waitForCount = (count) => page.waitForFunction((value) => window.terminalLinks.requests.length === value, count);
  const verifyClick = async (point, href) => {
    const previous = await requests();
    await page.mouse.move(point.x, point.y);
    await tooltip.getByText(href, { exact: true }).waitFor();
    await page.mouse.click(point.x, point.y);
    await waitForCount(previous.length + 1);
    assert.deepEqual(await requests(), [...previous, href]);
  };
  await rows.getByText(labeled, { exact: true }).waitFor();
  assert.deepEqual(await requests(), []);
  const wrap = await textPoint(terminal, "https://example.org/", { nextRow: true });
  await verifyClick(wrap, longUrl);
  const label = await textPoint(terminal, labeled);
  await verifyClick(label, labeledUrl);

  const sideMenu = page.getByRole("menu", { name: "Terminal actions", exact: true });
  const menuAt = async (point) => {
    await page.mouse.move(point.x, point.y);
    if (mac) {
      await page.keyboard.down("Control");
      try { await page.mouse.click(point.x, point.y); } finally { await page.keyboard.up("Control"); }
    } else await page.mouse.click(point.x, point.y, { button: "right" });
    await sideMenu.waitFor();
  };
  const action = (name) => sideMenu.getByRole("menuitem", { name, exact: true });
  await menuAt(label);
  await action("Open Link").click();
  await waitForCount(3);
  assert.equal((await requests()).at(-1), labeledUrl);
  await menuAt(label);
  if (!native || process.env.CI) {
    await action("Copy Link Address").click();
    await page.waitForFunction(async ({ native, labeledUrl }) => native
      ? await window.__TAURI_INTERNALS__.invoke("clipboard_text") === labeledUrl
      : window.terminalLinks.copies.at(-1) === labeledUrl, { native, labeledUrl });
  } else await page.keyboard.press("Escape");
  const before = await requests();
  const selectionEnd = await textPoint(terminal, labeled, { offset: labeled.length - 1 });
  await page.mouse.move(label.x, label.y);
  await page.mouse.down();
  await page.mouse.move(selectionEnd.x, selectionEnd.y, { steps: 6 });
  await page.mouse.up();
  await terminal.locator(".xterm-selection div").first().waitFor();
  assert.deepEqual(await requests(), before);

  for (const invalidLabel of [rejected, malformed]) {
    const point = await textPoint(terminal, invalidLabel);
    await menuAt(point);
    assert.equal(await action("Open Link").count(), 0);
    assert.equal(await action("Copy Link Address").count(), 0);
    await page.keyboard.press("Escape");
    await page.mouse.click(point.x, point.y);
  }
  assert.deepEqual(await requests(), before);
  await page.evaluate(() => { window.terminalLinks.fail = true; });
  await page.mouse.click(label.x, label.y);
  await page.getByRole("alert").filter({ hasText: "Fixture browser could not be opened." }).waitFor();
  await waitForCount(before.length + 1);
  assert.equal(await terminal.isVisible(), true);
  await terminal.locator(".xterm-helper-textarea").focus();
}

export async function testNativeTerminalLinks(page) {
  await page.evaluate(() => {
    const fetch = window.fetch;
    window.terminalLinks = { requests: [], originalFetch: fetch };
    window.fetch = (input, init) => {
      if (typeof input === "string" && /^https?:\/\/ipc\.localhost\/open_web_link$/.test(input)) {
        window.terminalLinks.requests.push(JSON.parse(init.body).href);
        const failed = window.terminalLinks.fail;
        return Promise.resolve(new Response(JSON.stringify(failed ? "Fixture browser could not be opened." : null), {
          headers: { "Content-Type": "application/json", "Tauri-Response": failed ? "error" : "ok" },
        }));
      }
      return fetch(input, init);
    };
  });
  const terminal = page.getByRole("region", { name: "Terminal", exact: true });
  try {
    const close = terminal.getByRole("button", { name: "Close terminal", exact: true });
    if (await close.isVisible()) await close.click();
    const command = terminal.locator(".xterm-helper-textarea");
    const encoded = Buffer.from(output, "utf8").toString("base64");
    await pasteTerminal(command, `[Console]::WriteLine([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}')))`);
    await command.press("Enter");
    await terminal.locator(".xterm-helper-textarea").press("Control+o");
    await page.locator(".app.panels-hidden").waitFor();
    await checkLinks(page, terminal, { native: true });
    const input = terminal.locator(".xterm-helper-textarea");
    await input.pressSequentially("Write-Output ('dirlume-' + 'terminal-still-works')");
    await input.press("Enter");
    await terminal.locator(".xterm-rows").getByText("dirlume-terminal-still-works", { exact: true }).waitFor();
  } finally {
    await page.evaluate(() => {
      window.fetch = window.terminalLinks.originalFetch;
      delete window.terminalLinks;
    });
    const close = terminal.getByRole("button", { name: "Close terminal", exact: true });
    if (await close.isVisible()) await close.click();
  }
  console.log("Verified native WebView2 URL activation, selection, context menus, launch errors, and continued PowerShell input.");
}

async function checkSshScreenReaderAnnouncements(page, terminal) {
  const liveRegion = terminal.locator(".xterm-accessibility .live-region[aria-live]");
  const accessibleRows = terminal.locator(".xterm-accessibility-tree");
  const input = terminal.locator(".xterm-helper-textarea");
  const send = (text) => page.evaluate((data) => window.terminalLinks.emit({ event: "data", data: btoa(data) }), text);
  const waitForAnnouncement = (text) => page.waitForFunction((value) =>
    document.querySelector(".terminal-card:not([hidden]) .live-region")?.textContent.endsWith(value), text);

  await send("\r\nfixture-shell> ");
  await waitForAnnouncement("fixture-shell> ");
  for (let cycle = 0; cycle < 3; cycle++) {
    await send("\x1b[?1049h");
    for (let frame = 0; frame < 12; frame++) {
      const heading = `monitor ${cycle} tick ${frame}`;
      const marker = `metrics ${cycle}:${frame}`;
      const redraw = `\x1b[1;1H\x1b[2K${heading}\x1b[2;1H\x1b[2K${marker}`;
      await send(redraw.repeat(36));
      await waitForAnnouncement(marker);
      assert.ok((await liveRegion.textContent()).length <= 4096, `Unbounded announcements at ${cycle}:${frame}`);
      await accessibleRows.getByText(heading, { exact: true }).waitFor({ state: "attached" });
    }
    await send("\x1b[?1049l");
    await accessibleRows.getByText("fixture-shell>", { exact: false }).waitFor({ state: "attached" });
    assert.ok((await liveRegion.textContent()).length <= 4096);
  }

  await send("\x1b[?1049h\x1b[1;1Hmonitor accepting input");
  await waitForAnnouncement("monitor accepting input");
  await input.press("q");
  await page.waitForFunction(() => window.terminalLinks.writes.includes("q"));
  await send("\x1b[?1049l\r\nfixture-shell> ");
  await waitForAnnouncement("fixture-shell> ");
  await input.press("Enter");
  await page.waitForFunction(() => window.terminalLinks.writes.includes("\r"));
  await send("\r\ncommand completed\r\nfixture-shell> ");
  await waitForAnnouncement("command completed\nfixture-shell> ");
  console.log("Verified bounded SSH announcements during repeated alternate-screen redraws, accessible rows and prompt output, and keyboard input.");
}

async function testBrowserTerminalLinks() {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const platforms = ["Windows NT 10.0; Win64; x64", "X11; Linux x86_64", "Macintosh; Intel Mac OS X 10_15_7"];
    for (const platform of platforms) {
      for (const ssh of [false, true]) {
        const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, userAgent: `Mozilla/5.0 (${platform})`, locale: "en-US" });
        page.setDefaultTimeout(8000);
        await page.route("http://dirlume.test/**", (route) => {
          const path = new URL(route.request().url()).pathname;
          return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
        });
        await installTerminalOutputFixture(page);
        await page.addInitScript(({ output, windows }) => {
          const path = windows ? "C:\\fixture" : "/fixture";
          const file = { name: "fixture.txt", directory: false, hidden: false, link: false, size: 7, modified: null };
          window.terminalLinks = { requests: [], copies: [], writes: [], ssh: false, fail: false, selectionRequests: 0 };
          let powershell;
          window.__TAURI_INTERNALS__ = {
            transformCallback: () => 1,
            invoke: async (command, args) => {
              if (command === "locations") return [{ label: "Home", path }];
              if (command === "list_directory") return { path, parent: null, entries: [file], omitted: 0 };
              if (command === "file_icons") return args.items.map(() => null);
              if (command === "ftp_profiles") return [];
              if (command === "ssh_profiles") return [{ id: "ssh", label: "SSH fixture", host: "fixture", port: 22 }];
              if (command === "connect_ssh") return { kind: "connected", id: 17, address: "fixture", origin: "sftp://fixture",
                segments: ["home"], listing: { entries: [file], omitted: 0, elevated: false } };
              if (command === "open_terminal") {
                window.terminalLinks.ssh = Boolean(args.request.ssh);
                powershell = windows && !args.request.ssh ? args : null;
                const prompt = powershell
                  ? `\x1b]2;${args.request.promptToken}:1:${btoa(path)}:::powershell:::overwrite:selection-keys\x07`
                  : "";
                const emit = window.terminalOutputFixture.open(args.request, args.output);
                window.terminalLinks.emit = emit;
                emit({ event: "data", data: btoa(output + prompt) });
                return Boolean(powershell);
              }
              if (command === "read_ssh_terminal") return window.terminalOutputFixture.read(args.id);
              if (command === "close_terminal") return window.terminalOutputFixture.close(args.id);
              if (command === "write_terminal" && window.terminalLinks.ssh) window.terminalLinks.writes.push(args.data);
              if (command === "write_terminal" && powershell && args.data === "\x1b[24;8~") {
                const sequence = ++window.terminalLinks.selectionRequests;
                const range = window.terminalLinks.range ?? "";
                window.terminalLinks.range = "";
                const title = `\x1b]2;${powershell.request.promptToken}:selection:${sequence}:${range}\x07`;
                powershell.output.onmessage({ event: "data", data: btoa(title) });
              }
              if (command === "open_web_link") {
                window.terminalLinks.requests.push(args.href);
                if (window.terminalLinks.fail) throw new Error("Fixture browser could not be opened.");
              }
              if (command === "copy_path") window.terminalLinks.copies.push(args.path);
              return null;
            },
          };
        }, { output, windows: platform.startsWith("Windows") });
        await page.goto("http://dirlume.test/");
        const list = page.getByRole("listbox", { name: "left files", exact: true });
        if (ssh) {
          await list.press("Alt+F1");
          await page.locator("#left-pane .location-popup").getByRole("button", { name: "NetBox", exact: true }).click();
          await list.getByRole("option", { name: /SSH fixture/ }).dblclick();
        }
        await list.getByRole("option", { name: /^fixture\.txt/ }).waitFor();
        await page.getByRole("button", { name: "Toggle terminal", exact: true }).click();
        const terminal = page.getByRole("region", { name: "Terminal", exact: true });
        await checkLinks(page, terminal, { mac: platform.startsWith("Macintosh") }).catch((error) => {
          throw new Error(`Terminal links failed with ${platform} in a ${ssh ? "SSH" : "local"} session.`, { cause: error });
        });
        const state = await page.evaluate(() => window.terminalLinks);
        assert.equal(state.ssh, ssh);
        assert.equal(state.selectionRequests, 0, "Opening a link menu at an empty prompt does not query PSReadLine");
        if (!ssh && platform.startsWith("Windows")) {
          const input = terminal.locator(".xterm-helper-textarea");
          const menu = page.getByRole("menu", { name: "Terminal actions" });
          const highlight = terminal.locator(".xterm-selection > div").first();
          await input.pressSequentially("alpha beta");
          await input.press("Control+Shift+ArrowRight");
          await page.evaluate(() => {
            window.terminalLinks.range = btoa("alpha ") + ":end";
            window.terminalLinks.emit({ event: "data", data: btoa("\r\nalpha beta\x1b[4D") });
          });
          await terminal.locator(".xterm-rows").getByText("alpha beta", { exact: false }).first().waitFor();
          const point = await textPoint(terminal, "alpha beta");
          const open = () => page.mouse.click(point.x, point.y, { button: "right" });
          await open();
          await menu.waitFor();
          await highlight.waitFor();
          const color = () => highlight.evaluate((el) => getComputedStyle(el).backgroundColor);
          const before = await color();
          await page.keyboard.press("Escape");
          await menu.waitFor({ state: "hidden" });
          await page.waitForFunction(() => document.activeElement.matches(".xterm-helper-textarea"));
          assert.equal(await color(), before);
          await open();
          await menu.getByRole("menuitem", { name: "Copy", exact: true }).click();
          await page.waitForFunction(() => window.terminalLinks.copies.at(-1) === "alpha ");
          await input.press("End");
          await highlight.waitFor({ state: "hidden" });
          // A stale PSReadLine range must not restore Copy after plain End.
          await page.evaluate(() => {
            window.terminalLinks.copies.length = 0;
            window.terminalLinks.range = btoa("alpha ") + ":end";
          });
          await open();
          await menu.waitFor();
          assert.equal(await menu.getByRole("menuitem", { name: "Copy", exact: true }).isDisabled(), true);
          await page.keyboard.press("Escape");
          await menu.waitFor({ state: "hidden" });
          assert.equal(await page.evaluate(() => window.terminalLinks.selectionRequests), 1);
          await input.press("Control+Shift+ArrowRight");
          await input.press("Control+Shift+c");
          await page.waitForFunction(() => window.terminalLinks.copies.at(-1) === "alpha ");
          await highlight.waitFor();
          const start = await textPoint(terminal, "alpha beta", { offset: 0 });
          const end = await textPoint(terminal, "alpha beta", { offset: 6 });
          const inset = (end.x - start.x) / 24;
          await page.mouse.move(start.x - inset, start.y);
          await page.mouse.down();
          await page.mouse.move(end.x - inset, end.y, { steps: 6 });
          await page.mouse.up();
          await open();
          await menu.waitFor();
          assert.equal(await color(), before);
          await page.keyboard.press("Escape");
          await menu.waitFor({ state: "hidden" });
          assert.equal(await color(), before);
          await page.evaluate(() => { window.terminalLinks.copies.length = 0; });
          await open();
          await menu.getByRole("menuitem", { name: "Copy", exact: true }).click();
          await page.waitForFunction(() => window.terminalLinks.copies.length > 0);
          assert.equal(await page.evaluate(() => window.terminalLinks.copies.at(-1)), "alpha ");
          assert.equal(await page.evaluate(() => window.terminalLinks.selectionRequests), 2);
        }
        if (ssh && platform.startsWith("Windows")) await checkSshScreenReaderAnnouncements(page, terminal);
        await page.close();
      }
    }
    console.log("Verified wrapped web links and OSC 8 destinations in local and SSH terminals with all three client settings.");
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await testBrowserTerminalLinks();
