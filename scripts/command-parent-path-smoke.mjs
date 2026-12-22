import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { browseArchiveEntry } from "./archive-smoke.mjs";
import { installTerminalOutputFixture, pasteTerminal } from "./terminal-smoke-helpers.mjs";

const windows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
const linux = "Mozilla/5.0 (X11; Linux x86_64)";
const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
const pane = (page, side) => page.getByRole("region", { name: `${side} pane`, exact: true });
const list = (page, side) => page.locator(`#${side}-files`);
const row = (page, side, name) => list(page, side).locator(`[role="option"][data-tooltip=${JSON.stringify(name)}]`);
const commandLine = (page) => page.locator(".terminal-card:not([hidden]) .xterm-helper-textarea");
const writes = (page) => page.evaluate(() => window.fileOpenFixture.shellWrites.map(({ data }) => data));
const focused = (locator) => locator.evaluate((element) => element === document.activeElement);
const mediaFiles = ["audio.mp3", "video.mp4", "image.png", "document.pdf"];
const archiveFiles = ["archive.zip", "archive.7z"];

async function fixture(browser, userAgent, directory, parent, bindings, terminalUnavailable = false, cursorFixture = false) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 710 }, userAgent, locale: "en-US" });
  page.setDefaultTimeout(8000);
  await page.route("http://dirlume.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
  });
  await installTerminalOutputFixture(page);
  await page.addInitScript(({ directory, parent, bindings, terminalUnavailable, cursorFixture, mediaFiles, archiveFiles }) => {
    if (bindings) localStorage.setItem("dirlume.preferences.v1", JSON.stringify({ bindingDefaults: 9,
      activeShortcutScheme: "fixture", shortcutSchemes: [{ id: "fixture", name: "Fixture keys", bindings }] }));
    if (cursorFixture) localStorage.setItem("dirlume.preferences.v1", JSON.stringify({
      activeScheme: "cursor-colors",
      schemes: [{ id: "cursor-colors", name: "Cursor colors", base: "light",
        colors: { "command-caret": "#8448bb", "terminal-cursor": "#13b875" } }],
    }));
    const entries = [
      { name: "ordinary.txt", hidden: false, directory: false, link: false, size: 3, modified: null },
      { name: "Звіт дня.txt", hidden: false, directory: false, link: false, size: 3, modified: null },
      { name: "subfolder", hidden: false, directory: true, link: false, size: null, modified: null },
      ...[...archiveFiles, ...mediaFiles].map((name) => ({ name, hidden: false, directory: false, link: false, size: 3, modified: null })),
    ];
    window.fixtureOpens = [];
    window.fileOpenFixture = { delay: false, pending: new Map(), shellWrites: [], completionRequests: new Map(), holdCompletions: new Set() };
    localStorage.setItem("dirlume.command-history", JSON.stringify([{ text: "run from history", date: null, source: "local" }]));
    const sessions = new Map();
    const showPrompt = (session, command = "") => {
      const { request, emit } = session;
      const encode = (value) => btoa(String.fromCharCode(...new TextEncoder().encode(value)));
      if (localStorage.getItem("prompt-test")) {
        const path = request.directory;
        const marker = request.shell === "cmd" ? `\x1b]133;A;${request.promptToken}:${path}\x07` :
          `\x1b]2;${request.promptToken}:1:${encode(path)}:::powershell\x07PS `;
        emit({ event: "data", data: encode(`\r\n${marker}${path}> cd ${path}`) });
        return;
      }
      if (request.shell === "cmd") {
        emit({ event: "data", data: encode(`\x1b]133;A;${request.promptToken}:${request.directory}\x1b\\fixture> `) });
        return;
      }
      const editor = request.ssh || !navigator.userAgent.includes("Windows") ? "bash" : "powershell";
      if (command) session.sequence++;
      emit({ event: "data", data: encode(`\x1b]2;${request.promptToken}:0:${encode(request.directory)}:${session.sequence}:${encode(command)}:${editor}:::overwrite\x07fixture> `) });
    };
    window.fileOpenFixture.resumePrompt = () => {
      window.fileOpenFixture.holdPrompt = false;
      for (const session of sessions.values()) showPrompt(session);
    };
    window.fileOpenFixture.changeWorkingDirectory = (path) => {
      for (const session of sessions.values()) {
        session.request.directory = path;
        showPrompt(session);
      }
    };
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (command, args) => {
        if (command === "locations") return [{ label: "Home", path: directory }, { label: "Downloads", path: directory }];
        if (command === "list_directory") return { path: args.path, parent: args.path === directory ? parent : null, entries, omitted: 0 };
        if (command === "ftp_profiles") return [];
        if (command === "ssh_profiles") return [{ id: "ssh", label: "Remote fixture", host: "fixture", port: 22 }];
        if (command === "connect_ssh") return { kind: "connected", id: 2, address: "fixture", origin: "sftp://fixture",
          segments: ["Remote space", "child"], listing: { entries, omitted: 0, elevated: false } };
        if (command === "list_ssh") return { entries, omitted: 0, elevated: false };
        if (command === "read_text" || command === "read_ssh_text") return { text: "File view fixture", encoding: "utf8" };
        if (command === "complete_command" && window.fileOpenFixture.holdCompletions.has(args.request.line)) {
          return new Promise((resolve) => window.fileOpenFixture.completionRequests.set(args.request.line, resolve));
        }
        if (command === "complete_command" && args.cmdSession != null && args.request.line === "cd Wo") {
          if (sessions.get(args.cmdSession)?.request.directory !== args.request.directory) throw new Error("Wrong CMD session directory");
          return { index: 3, length: 2, matches: [{ label: "Work folder", text: '"Work folder"', directory: false }] };
        }
        if ((command === "complete_command" || command === "complete_ssh_terminal") && args.request.line === "git status") return {
          index: 0, length: "git status".length, matches: [{ label: "git status --short", text: "git status --short", directory: false }],
        };
        if (command === "complete_command" && args.request.line === "run") {
          const windows = navigator.userAgent.includes("Windows");
          const name = args.request.directory === directory ? "run local" : "run from parent";
          const filename = windows ? name + ".cmd" : name;
          const relative = (windows ? ".\\" : "./") + filename;
          return {
            index: 0, length: 3,
            matches: [{ label: filename, text: windows ? "& '" + filename + "'" : "'" + filename + "'", directory: false }],
            workingDirectory: {
              index: 0, length: 3,
              matches: [{ label: relative, text: windows ? "& '" + relative + "'" : "'" + relative + "'", directory: false }],
            },
          };
        }
        if (command === "operate") {
          window.fixtureOpens.push(args);
          if (window.fileOpenFixture.delay && args.operation.kind === "open") return new Promise((resolve, reject) =>
            window.fileOpenFixture.pending.set(args.operation.name, (error) => error ? reject(error) : resolve()));
          return null;
        }
        if (command === "open_terminal") {
          if (terminalUnavailable) throw "Shell is unavailable in the fixture.";
          const session = { request: args.request, emit: window.terminalOutputFixture.open(args.request, args.output), sequence: 0 };
          sessions.set(args.request.id, session);
          showPrompt(session);
          return true;
        }
        if (command === "read_ssh_terminal") return window.terminalOutputFixture.read(args.id);
        if (command === "close_terminal") {
          sessions.delete(args.id);
          return window.terminalOutputFixture.close(args.id);
        }
        if (command === "write_terminal") {
          const fixture = window.fileOpenFixture;
          fixture.shellWrites.push(args);
          if (cursorFixture && (/^[\x20-\x7e]+$/.test(args.data) || args.data === "\x1b[D")) {
            sessions.get(args.id)?.emit({ event: "data", data: btoa(args.data) });
          }
          if (!fixture.holdPrompt && (args.data.endsWith("\r") || args.data === "\x03")) {
            const command = fixture.recordCommand;
            const recorded = command && fixture.shellWrites.map(({ data }) => data).join("").endsWith(command + "\r");
            if (recorded) fixture.recordCommand = null;
            showPrompt(sessions.get(args.id), recorded ? command : "");
          }
        }
        if (command === "open_archive") return { id: 3, path: args.path, parent: directory, writable: false, canAdd: false,
          listing: { entries: [], omitted: 0 } };
        if (command === "file_icons") return args.items.map(() => null);
        return null;
      },
    };
  }, { directory, parent, bindings, terminalUnavailable, cursorFixture, mediaFiles, archiveFiles });
  await page.goto("http://dirlume.test/");
  return page;
}

async function checkDirectoryColor(browser, shell) {
  const page = await fixture(browser, windows, "C:\\Demo", "C:\\");
  await page.evaluate(shell => {
    localStorage.setItem("prompt-test", "1");
    localStorage.setItem("dirlume.preferences.v1", JSON.stringify({
      windowsTerminalShell: shell, activeScheme: "path-test",
      schemes: [{ id: "path-test", name: "Path", base: "dark", colors: { "terminal-directory": "#ff66cc" } }],
    }));
  }, shell);
  await page.reload();
  const check = async path => page.waitForFunction(path => {
    const rows = [...document.querySelectorAll(".terminal-card:not([hidden]) .xterm-rows > div")];
    return rows.some(row => row.textContent.includes(path) &&
      [...row.querySelectorAll("span")].filter(span => getComputedStyle(span).color === "rgb(255, 102, 204)")
        .map(span => span.textContent).join("") === path);
  }, path);
  await check("C:\\Demo");
  const decorations = page.locator(".terminal-card[data-compact] .xterm-decoration");
  await decorations.first().waitFor({ state: "attached" });
  assert.ok(await decorations.evaluateAll(nodes => nodes.every(node => getComputedStyle(node).pointerEvents === "none")),
    "Prompt colors must not intercept clicks on the pane source picker");
  await list(page, "left").press("Alt+F1");
  await pane(page, "left").getByRole("button", { name: "Processes", exact: true }).click({ trial: true });
  await page.keyboard.press("Escape");
  await commandLine(page).press("F12");
  await check("C:\\Demo");
  await page.evaluate(() => window.fileOpenFixture.changeWorkingDirectory("C:\\Projects"));
  await check("C:\\Projects");
  await page.close();
}

async function checkCmdOption(browser) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 735 }, userAgent: windows });
  await page.route("http://dirlume.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
  });
  await page.goto("http://dirlume.test/");
  const openOptions = async () => {
    await page.getByRole("button", { name: "Options", exact: true }).click();
    const options = page.getByRole("dialog", { name: "Options", exact: true });
    await options.getByRole("navigation", { name: "Options sections" }).getByRole("button", { name: "Terminal", exact: true }).click();
    return options;
  };
  let options = await openOptions();
  const shell = page.getByRole("combobox", { name: "Local shell", exact: true });
  await options.getByText("Current directory color", { exact: true }).first().waitFor();
  const directoryColor = page.getByLabel("Current directory color hex", { exact: true });
  await directoryColor.fill("#ff66cc");
  assert.equal(await options.locator(".settings-preview .preview-code span").first()
    .evaluate(node => getComputedStyle(node).color), "rgb(255, 102, 204)");
  assert.match(await options.locator(".settings-preview").innerText(), /PS C:\\Demo> Get-Location/);
  assert.equal(await shell.inputValue(), "powershell");
  await shell.focus();
  await shell.selectOption("cmd");
  assert.equal(await shell.inputValue(), "cmd");
  assert.match(await options.locator(".settings-preview").innerText(), /C:\\Demo>dir \/w/);
  if (process.env.DIRLUME_CMD_SETTINGS_SCREENSHOT) await options.screenshot({ path: process.env.DIRLUME_CMD_SETTINGS_SCREENSHOT });
  await options.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Save scheme", exact: true }).click();
  await page.reload();
  options = await openOptions();
  assert.equal(await directoryColor.inputValue(), "#ff66cc");
  await options.getByRole("button", { name: "Reset current directory color", exact: true }).click();
  assert.equal(await directoryColor.inputValue(), await page.getByLabel("Terminal text hex", { exact: true }).inputValue());
  assert.equal(await options.getByRole("combobox", { name: "Local shell", exact: true }).inputValue(), "cmd");
  await page.close();

  const terminal = await fixture(browser, windows, "C:\\fixture", "C:\\");
  await terminal.evaluate(() => {
    const key = "dirlume.preferences.v1";
    localStorage.setItem(key, JSON.stringify({
      ...JSON.parse(localStorage.getItem(key) ?? "{}"), windowsTerminalShell: "cmd",
      activeShortcutScheme: "fixture",
      shortcutSchemes: [{ id: "fixture", name: "Fixture keys", bindings: {
        selectTerminalCharacterLeft: ["Alt+Shift+F8"], selectTerminalWordLeft: [],
      } }],
    }));
  });
  await terminal.reload();
  const command = commandLine(terminal);
  await terminal.getByText("Command Prompt (CMD)", { exact: true }).waitFor({ state: "attached" });
  await command.pressSequentially("cd Wo");
  await terminal.getByText("Work folder", { exact: true }).waitFor();
  const surface = terminal.locator(".terminal-card:not([hidden]) .terminal-surface");
  const session = await surface.getAttribute("data-terminal-session");
  await command.press("Tab");
  await terminal.waitForFunction(() => window.fileOpenFixture.shellWrites.some(({ data }) => data === '\x7f\x7f"Work folder"'));
  await command.press("F12");
  assert.equal(await surface.getAttribute("data-terminal-session"), session);
  await command.press("Enter");
  await terminal.waitForFunction(() => window.fileOpenFixture.shellWrites.at(-1)?.data === "\r");
  await command.pressSequentially("abc");
  await terminal.waitForFunction(() => window.fileOpenFixture.shellWrites.at(-1)?.data === "c");
  const before = (await writes(terminal)).length;
  await command.press("Shift+ArrowLeft");
  await command.press("Control+Shift+ArrowLeft");
  await command.press("Alt+Shift+F8");
  await terminal.waitForFunction(() => window.fileOpenFixture.shellWrites.at(-1)?.data === "\x1b[D");
  assert.deepEqual((await writes(terminal)).slice(before), ["\x1b[D"]);
  await terminal.close();
  console.log("Verified the saved Windows shell choice, CMD prompt suggestions, quoted path insertion, compact and expanded session, and remapped and disabled selection keys.");
}

async function checkLongCommand(page) {
  const input = commandLine(page);
  const surface = page.locator(".terminal-card[data-compact]:not([hidden]) .terminal-surface");
  const strip = surface.locator(".terminal-draft-strip");
  const tooltip = page.getByRole("tooltip");
  await input.press("Control+c");
  await input.pressSequentially("echo ");
  assert.equal(await surface.getAttribute("data-tooltip"), null);
  const body = "abc".repeat(115);
  await pasteTerminal(input, body);
  await input.pressSequentially("end");
  const atEnd = async () => page.waitForFunction(() => {
    const strip = document.querySelector(".terminal-card:not([hidden]) .terminal-draft-strip:not([hidden])");
    const gap = strip && strip.getBoundingClientRect().right - strip.querySelector("i").getBoundingClientRect().left;
    return gap > 0 && gap < 24 && strip.textContent.endsWith("end");
  });
  await atEnd();
  await surface.hover();
  await tooltip.waitFor();
  assert.equal(await tooltip.textContent(), "echo " + body + "end");
  await input.press("Home");
  await input.press("ArrowRight");
  await input.press("x");
  await page.waitForFunction(() => document.getElementById("dirlume-tooltip")?.textContent.startsWith("excho "));
  assert.equal(await tooltip.textContent(), "excho " + body + "end");
  assert.ok(await strip.evaluate(el => {
    const x = el.querySelector("i").getBoundingClientRect().left;
    const bounds = el.getBoundingClientRect();
    return x >= bounds.left && x < bounds.right;
  }));
  await input.press("End");
  await atEnd();
  await input.press("F12");
  await strip.waitFor({ state: "hidden" });
  await input.press("F12");
  await atEnd();
  assert.equal(await surface.getAttribute("data-tooltip"), "excho " + body + "end");
  await input.press("Control+c");
  await strip.waitFor({ state: "hidden" });
  assert.equal(await surface.getAttribute("data-tooltip"), null);
}

async function checkTerminalCursor(page) {
  const command = commandLine(page);
  const terminal = page.locator(".terminal-card:not([hidden])");
  const cursorSelector = ".terminal-card:not([hidden]) .xterm-rows.xterm-focus .xterm-cursor-underline.xterm-cursor-blink";
  for (const compact of [true, false]) {
    await command.focus();
    const color = compact ? "rgb(132, 72, 187)" : "rgb(19, 184, 117)";
    // xterm can replace the cursor span while applying the new layout and theme.
    const snapshot = await page.waitForFunction(({ color, compact, cursorSelector }) => {
      const node = document.querySelector(cursorSelector);
      if (!node || node.closest(".terminal-card").hasAttribute("data-compact") !== compact) return null;
      const [blink] = node.getAnimations();
      if (!blink) return null;
      blink.pause();
      blink.currentTime = 0;
      const style = getComputedStyle(node);
      if (style.borderBottomColor !== color) return null;
      return { border: style.borderBottomStyle,
        height: parseFloat(style.borderBottomWidth), cellHeight: node.offsetHeight,
        blinking: blink.effect.getTiming().iterations === Infinity };
    }, { color, compact, cursorSelector });
    const style = await snapshot.jsonValue();
    await snapshot.dispose();
    assert.equal(style.border, "solid");
    assert.ok(style.height > 0 && style.height < style.cellHeight / 4);
    assert.equal(style.blinking, true);
    if (compact) {
      await command.pressSequentially("echo");
      await terminal.locator(".xterm-rows").getByText("fixture> echo").waitFor();
    }
    const position = await page.waitForFunction((selector) => {
      const node = document.querySelector(selector);
      return node?.getBoundingClientRect().width ? node.getBoundingClientRect().left : null;
    }, cursorSelector);
    const before = await position.jsonValue();
    await position.dispose();
    await command.press("ArrowLeft");
    await page.waitForFunction(({ position, cursorSelector }) => {
      const cursor = document.querySelector(cursorSelector);
      return cursor && cursor.getBoundingClientRect().left < position;
    }, { position: before, cursorSelector });
    if (compact) await command.press("F12");
  }
  console.log("Verified the blinking bottom cursor, independent cursor colors, and caret movement in both terminal views.");
}

async function checkWorkingDirectorySuggestions(page, windows, parent) {
  const toggle = page.getByRole("button", { name: "Toggle terminal", exact: true });
  const completion = page.getByRole("listbox", { name: "Command suggestions", exact: true });
  const command = commandLine(page);
  const terminal = page.locator(".terminal-card:not([hidden])").filter({ has: page.locator(".xterm-helper-textarea") });
  await page.waitForFunction(() =>
    document.querySelector(".terminal-card:not([hidden]) .xterm-accessibility-tree")?.textContent.includes("fixture>"));
  for (const [compact, name] of [[true, "run local"], [false, "run from parent"]]) {
    if ((await toggle.getAttribute("aria-pressed") === "true") === compact) await toggle.click();
    if (!compact) {
      await page.evaluate((path) => window.fileOpenFixture.changeWorkingDirectory(path), parent);
      await page.waitForFunction((path) =>
        document.querySelector(".terminal-card:not([hidden]) .terminal-location")?.textContent === path, parent);
    }
    assert.equal(await terminal.getAttribute("data-compact"), compact ? "true" : null);
    const filename = windows ? name + ".cmd" : name;
    const relative = (windows ? ".\\" : "./") + filename;
    const invocation = windows ? "& '" + relative + "'" : "'" + relative + "'";
    await command.focus();
    const before = (await writes(page)).length;
    await command.pressSequentially("run");
    await completion.getByRole("option", { name: relative, exact: true }).waitFor();
    assert.deepEqual(await completion.locator(".command-suggestion-label").allTextContents(), ["run from history", relative, filename]);
    await command.press("ArrowDown");
    await command.press("ArrowDown");
    assert.equal(await completion.getByRole("option", { name: relative, exact: true }).getAttribute("aria-selected"), "true");
    await command.press("Tab");
    await completion.waitFor({ state: "hidden" });
    await page.waitForFunction((text) => window.fileOpenFixture.shellWrites.at(-1)?.data.endsWith(text), invocation);
    assert.ok((await writes(page)).slice(before).every((value) => !value.includes("\r")));
    assert.equal(await focused(command), true);
    await command.press("Enter");
    await page.waitForFunction(() => window.fileOpenFixture.shellWrites.at(-1)?.data === "\r");
  }
  await toggle.click();
}

async function checkHistoryBeforeCompletion(page) {
  const command = commandLine(page);
  const toggle = page.getByRole("button", { name: "Toggle terminal", exact: true });
  const suggestions = page.getByRole("listbox", { name: "Command suggestions", exact: true });
  const labels = () => suggestions.locator(".command-suggestion-label").allTextContents();
  const latestPrompt = () => page.waitForFunction(() =>
    document.querySelector(".terminal-card:not([hidden]) .xterm-accessibility-tree")?.textContent.includes("fixture>"));
  const submit = async (text) => {
    await page.evaluate((text) => { window.fileOpenFixture.recordCommand = text; }, text);
    await pasteTerminal(command, text);
    await command.press("Enter");
    await page.waitForFunction((text) => JSON.parse(localStorage.getItem("dirlume.command-history")).some((row) => row.text === text), text);
  };
  const hold = async (text) => {
    await page.evaluate((text) => window.fileOpenFixture.holdCompletions.add(text), text);
    await command.focus();
    const started = await command.evaluate((element, text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
      return window.fileOpenFixture.completionRequests.has(text);
    }, text);
    assert.equal(started, true, "The draft change should request completion without waiting for a timer.");
  };
  const release = (text, names) => page.evaluate(({ text, names }) => {
    const fixture = window.fileOpenFixture;
    fixture.completionRequests.get(text)({ index: 0, length: text.length, exclusive: true,
      matches: names.map((label) => ({ label, text: label })) });
    fixture.completionRequests.delete(text);
    fixture.holdCompletions.delete(text);
  }, { text, names });
  await latestPrompt();
  for (const [prefix, history, provider] of [["docker", "docker --help", "docker compose"], ["echo", "echo sample", "echo other"]]) {
    await submit(history);
    for (const compact of [true, false]) {
      if ((await toggle.getAttribute("aria-pressed") === "true") === compact) await toggle.click();
      await latestPrompt();
      await hold(prefix);
      const entry = suggestions.getByRole("option", { name: new RegExp("^" + history) });
      await entry.waitFor();
      assert.deepEqual(await labels(), [history]);
      await command.press("ArrowDown");
      await release(prefix, [history, provider]);
      await suggestions.getByRole("option", { name: provider, exact: true }).waitFor();
      assert.deepEqual(await labels(), [history, provider]);
      assert.equal(await entry.getAttribute("aria-selected"), "true");
      await command.press("Control+c");
      await suggestions.waitFor({ state: "hidden" });
    }
  }
  await hold("docker");
  await command.press("Control+c");
  await hold("echo");
  await release("docker", ["stale suggestion"]);
  await release("echo", ["current suggestion"]);
  await suggestions.getByRole("option", { name: "current suggestion", exact: true }).waitFor();
  assert.deepEqual(await labels(), ["echo sample", "current suggestion"]);
  console.log("Verified immediate command history, exclusive completions, preserved selection, and stale-response rejection in both terminal sizes.");
}

async function expectPath(page, side, name, shortcut, expected, location) {
  const command = commandLine(page);
  const files = list(page, side);
  const selected = row(page, side, name);
  await page.waitForFunction(({ side, location }) => document.getElementById(`${side}-path`)?.dataset.path === location &&
    document.getElementById(`${side}-files`)?.getAttribute("aria-busy") === "false", { side, location });
  await selected.click();
  await command.press("Control+c");
  await command.pressSequentially("echo  now");
  for (let moves = 0; moves < 4; moves++) await command.press("ArrowLeft");
  await files.focus();
  await page.waitForFunction((side) => document.activeElement?.id === `${side}-files` &&
    document.getElementById(`${side}-pane`)?.classList.contains("active"), side);
  if (shortcut === "Control+а") {
    // Ukrainian layout on physical F. An uncancelled keydown can open browser Find.
    assert.equal(await files.evaluate((node) => node.dispatchEvent(new KeyboardEvent("keydown", {
      key: "а", code: "KeyF", ctrlKey: true, bubbles: true, cancelable: true,
    }))), false);
  } else {
    await files.press(shortcut);
  }
  await page.waitForFunction((expected) => window.fileOpenFixture.shellWrites.at(-1)?.data === expected, expected);
  assert.equal(await focused(command), true);
}

async function openParent(page, side, parent) {
  await row(page, side, "..").click();
  await list(page, side).press("Enter");
  await page.waitForFunction(({ side, parent }) => document.getElementById(`${side}-path`)?.dataset.path === parent &&
    document.getElementById(`${side}-files`)?.getAttribute("aria-busy") === "false", { side, parent });
}

async function expectSystemOpen(page, side, name, key, directory, operation) {
  const before = await page.evaluate(() => window.fixtureOpens.length);
  const path = page.locator(`#${side}-path`);
  const location = await path.getAttribute("data-path");
  const entry = row(page, side, name);
  if (key === "double click") await entry.dblclick();
  else if (key === "context menu") {
    await entry.click({ button: "right" });
    await page.getByRole("menu", { name: "File actions", exact: true })
      .getByRole("menuitem", { name: "Open in system", exact: true }).click();
  } else {
    await entry.click();
    await list(page, side).press(key);
  }
  await page.waitForFunction((before) => window.fixtureOpens.length === before + 1, before);
  assert.deepEqual(await page.evaluate(() => window.fixtureOpens.at(-1)), { directory, operation });
  assert.equal(await path.getAttribute("data-path"), location);
}

async function expectArchiveOpen(page, side, name, key, directory, separator) {
  const entry = row(page, side, name);
  const before = await page.evaluate(() => window.fixtureOpens.length);
  if (key === "double click") await entry.dblclick();
  else if (key === "browse archive") await browseArchiveEntry(entry);
  else {
    await entry.click();
    await list(page, side).press(key);
  }
  await page.waitForFunction(({ side, path }) => document.getElementById(side + "-path")?.dataset.path === path,
    { side, path: directory + separator + name + "!/" });
  assert.equal(await page.evaluate(() => window.fixtureOpens.length), before);
  await pane(page, side).getByRole("button", { name: "Parent folder", exact: true }).click();
  await entry.waitFor();
}

async function checkCommandFocus(page) {
  const command = commandLine(page);
  const completion = page.getByRole("listbox", { name: "Command suggestions", exact: true });
  for (const side of ["left", "right"]) {
    const files = list(page, side);
    const panel = pane(page, side);
    for (const view of ["List", "Tree"]) {
      await panel.getByRole("button", { name: view, exact: true }).click();
      await files.locator('[data-tooltip="ordinary.txt"]').click();
      assert.equal(await files.getAttribute("role"), view === "List" ? "listbox" : "tree");
      await files.press("ArrowDown");
      assert.equal(await files.evaluate((element) => document.activeElement === element), true);
      await files.locator('[data-tooltip="ordinary.txt"]').click();
      const selected = await files.getAttribute("aria-activedescendant");
      const before = (await writes(page)).length;
      await page.keyboard.type("git status");
      await completion.getByRole("option", { name: "git status --short", exact: true }).waitFor();
      assert.equal((await writes(page)).slice(before).join(""), "git status");
      assert.equal(await focused(command), true);
      await command.press("ArrowLeft");
      await completion.waitFor({ state: "visible" });
      await command.press("Escape");
      await completion.waitFor({ state: "hidden" });
      assert.equal(await focused(command), true);
      await command.press("Escape");
      assert.equal(await focused(command), true);
      await page.waitForFunction(() => window.fileOpenFixture.shellWrites.at(-1)?.data === "\x1b[C" + "\x7f".repeat(10));
      await command.press("Escape");
      await page.waitForFunction((side) => document.activeElement?.id === `${side}-files`, side);
      assert.equal(await files.getAttribute("aria-activedescendant"), selected);
      await files.press("Alt+o");
      const search = panel.getByRole("textbox", { name: "Quick search", exact: true });
      assert.equal(await search.inputValue(), "o");
      assert.equal(await search.evaluate((input) => document.activeElement === input), true);
      await search.press("Escape");
      await files.evaluate((element) => element.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Ї", code: "BracketRight", shiftKey: true, bubbles: true, cancelable: true,
      })));
      await page.waitForFunction(() => window.fileOpenFixture.shellWrites.at(-1)?.data === "Ї");
      await command.press("Escape");
      await command.press("Escape");
      await page.waitForFunction((side) => document.activeElement?.id === `${side}-files`, side);
    }
    await panel.getByRole("button", { name: "List", exact: true }).click();
    await page.waitForFunction((side) => document.activeElement?.id === `${side}-files`, side);
  }
}

async function checkPromptSearch(page, searchKey = "Alt+o", insertKey = "Control+Enter", seed = "o") {
  const command = commandLine(page);
  const waitForWrite = (expected) => page.waitForFunction((expected) =>
    window.fileOpenFixture.shellWrites.at(-1)?.data === expected, expected);
  const name = "Звіт дня.txt";
  for (const side of ["left", "right"]) {
    const search = pane(page, side).getByRole("textbox", { name: "Quick search", exact: true });
    await row(page, side, "..").click();
    const beforeEmpty = await writes(page);
    await command.press(insertKey);
    assert.deepEqual(await writes(page), beforeEmpty);
    await row(page, side, "ordinary.txt").click();
    if (searchKey !== "Alt+o") {
      await list(page, side).press("Alt+o");
      assert.equal(await search.isVisible(), false);
      await list(page, side).press(searchKey);
      assert.equal(await search.inputValue(), seed);
      await search.press("Escape");
      await list(page, side).press(insertKey);
      await waitForWrite("ordinary.txt");
    }
    await command.press("Control+c");
    await command.press(insertKey);
    await waitForWrite("ordinary.txt");
    await command.press("Control+c");
    await command.pressSequentially("echo  now");
    for (let index = 0; index < 4; index++) await command.press("ArrowLeft");
    const before = await writes(page);
    await command.press(searchKey);
    assert.equal(await search.inputValue(), seed);
    await search.fill("Звіт");
    await row(page, side, name).and(list(page, side).locator('[data-current="true"]')).waitFor();
    await search.press("Escape");
    assert.equal(await focused(command), true);
    assert.deepEqual(await writes(page), before);
    await command.press(insertKey);
    await waitForWrite(`'${name}'`);
    assert.deepEqual((await writes(page)).slice(before.length), [`'${name}'`]);
    assert.equal(await focused(command), true);
    await page.evaluate(() => { window.fileOpenFixture.holdPrompt = true; });
    await command.press("Enter");
    await waitForWrite("\r");
    await command.press(searchKey);
    assert.equal(await search.isVisible(), false);
    await command.press(insertKey);
    assert.ok(!(await writes(page)).slice(before.length + 2).includes(`'${name}'`));
    await page.evaluate(() => window.fileOpenFixture.resumePrompt());
  }
}

async function checkPromptPaths(page, directory, separator, shortcut, defaultShortcut = true) {
  const command = commandLine(page);
  for (const [side, name, withDraft] of [["left", "Звіт дня.txt", true], ["right", "subfolder", false]]) {
    await row(page, side, name).click();
    await command.press("Control+c");
    const path = directory + separator + name;
    const expected = path.includes(" ") ? `'${path}'` : path;
    if (withDraft) {
      await command.pressSequentially("echo  now");
      for (let index = 0; index < 4; index++) await command.press("ArrowLeft");
    }
    const before = (await writes(page)).length;
    await command.press(shortcut);
    await page.waitForFunction((expected) => window.fileOpenFixture.shellWrites.at(-1)?.data === expected, expected);
    assert.deepEqual((await writes(page)).slice(before), [expected]);
    assert.equal(await focused(command), true);
    await page.evaluate(() => { window.fileOpenFixture.holdPrompt = true; });
    await command.press("Enter");
    await page.waitForFunction(() => window.fileOpenFixture.shellWrites.at(-1)?.data === "\r");
    await command.press(shortcut);
    if (defaultShortcut) await page.waitForFunction(() => window.fileOpenFixture.shellWrites.at(-1)?.data === "\x06");
    assert.ok(!(await writes(page)).slice(before + 2).includes(expected));
    await page.evaluate(() => window.fileOpenFixture.resumePrompt());
  }
}

async function checkPromptPaneActions(page, side, findShortcut) {
  const command = commandLine(page);
  const source = row(page, side, "ordinary.txt");
  const find = page.getByRole("dialog", { name: "Find files", exact: true });
  const folder = page.getByRole("dialog", { name: "New folder", exact: true });
  const viewer = page.getByRole("region", { name: "ordinary.txt", exact: true });
  const toggle = page.getByRole("button", { name: "Toggle terminal", exact: true });
  const cancel = (dialog) => dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  const initial = await toggle.getAttribute("aria-pressed");
  for (const expanded of [false, true]) {
    if ((await toggle.getAttribute("aria-pressed") === "true") !== expanded) await toggle.click();
    await source.click();
    await command.press("Control+c");
    await command.pressSequentially("echo retained");
    await command.press("Control+a");
    await page.waitForFunction(() => window.fileOpenFixture.shellWrites.at(-1)?.data === "\x01");
    assert.equal(await page.getByRole("dialog", { name: "File attributes", exact: true }).isVisible(), false);
    const before = (await writes(page)).length;
    await command.press(findShortcut);
    await find.waitFor();
    await find.locator(".dialog-footer").getByRole("button", { name: "Close", exact: true }).click();
    await command.press("F7");
    await folder.waitFor();
    await cancel(folder);
    await command.press("F3");
    await viewer.getByText("File view fixture", { exact: true }).waitFor();
    await viewer.press("F10");
    // Closing Viewer restores pane focus on the next frame. Let it finish before
    // targeting the terminal so the pane cannot intercept Enter or F7.
    await page.waitForFunction((side) => document.activeElement === document.getElementById(side + "-files"), side);
    assert.equal((await writes(page)).length, before);

    await page.evaluate(() => { window.fileOpenFixture.holdPrompt = true; });
    await command.press("Enter");
    await page.waitForFunction(() => window.fileOpenFixture.shellWrites.at(-1)?.data === "\r");
    await command.press("F7");
    await page.waitForFunction(() => window.fileOpenFixture.shellWrites.at(-1)?.data === "\x1b[18~");
    assert.equal(await folder.isVisible(), false);
    await page.evaluate(() => window.fileOpenFixture.resumePrompt());
    await command.press("F7");
    await folder.waitFor();
    await cancel(folder);
  }
  if (await toggle.getAttribute("aria-pressed") !== initial) await toggle.click();
}

async function checkOpenFeedback(page, directory, parent, separator) {
  const name = "Звіт дня.txt";
  const target = directory + separator + name;
  const left = pane(page, "left");
  const right = pane(page, "right");
  const terminal = page.getByRole("region", { name: "Terminal", exact: true });
  const toggleTerminal = page.getByRole("button", { name: "Toggle terminal", exact: true });
  if (await toggleTerminal.getAttribute("aria-pressed") === "true") await toggleTerminal.click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => { window.fileOpenFixture.delay = true; });
  const before = await page.evaluate(() => window.fixtureOpens.length);
  await row(page, "left", name).click();
  await list(page, "left").press("Enter");
  const pending = left.getByRole("status").getByText(`Opening ${name}…`, { exact: true });
  await pending.waitFor();
  assert.equal(await list(page, "left").evaluate((element) => element === document.activeElement), true);
  assert.equal(await left.locator(".pane-file-open .spin").evaluate((node) => getComputedStyle(node).animationName), "none");
  await row(page, "left", name).dblclick();
  await row(page, "right", "ordinary.txt").dblclick();
  await right.getByRole("status").getByText("Opening ordinary.txt…", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.fixtureOpens.length), before + 2);
  await openParent(page, "left", parent);
  await page.waitForTimeout(2_100);
  await pending.waitFor();

  await toggleTerminal.click();
  await terminal.getByRole("button", { name: "File opens", exact: true }).click();
  const history = terminal.getByRole("region", { name: "File opens", exact: true });
  const record = history.getByRole("row").filter({ hasText: target });
  await record.getByText("Opening…", { exact: true }).waitFor();
  assert.ok(await record.locator("time").getAttribute("datetime"));
  await page.evaluate((name) => window.fileOpenFixture.pending.get(name)(), name);
  const received = left.getByRole("status").filter({ hasText: "Open request sent to the system" }).getByText(name, { exact: true });
  await received.waitFor();
  await record.getByText("Open request sent to the system", { exact: true }).waitFor();
  await page.evaluate(() => window.fileOpenFixture.pending.get("ordinary.txt")("No application is associated with this file."));
  await right.getByRole("alert").filter({ hasText: "Could not open ordinary.txt. No application is associated with this file." }).waitFor();
  await history.getByText("Open request failed. No application is associated with this file.", { exact: true }).waitFor();
  await received.waitFor({ state: "hidden" });
  assert.deepEqual(await page.evaluate(() => window.fileOpenFixture.shellWrites), []);
  await page.reload();
  await terminal.getByRole("button", { name: "File opens", exact: true }).click();
  await history.getByText("No file opens in this session.", { exact: true }).waitFor();
}

const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const [agent, directory, parent] of [[windows, "C:\\fixture", "C:\\"], [linux, "/fixture", "/"]]) {
    const page = await fixture(browser, agent, directory, parent);
    await checkLongCommand(page);
    for (const side of ["left", "right"]) {
      const name = side === "left" ? "ordinary.txt" : "subfolder";
      await expectPath(page, side, name, "Control+а", directory + (agent === windows ? "\\" : "/") + name, directory);
      await expectPath(page, side, name, "Control+Enter", name, directory);
      if (side === "right") {
        const path = directory + (agent === windows ? "\\" : "/") + "Звіт дня.txt";
        await expectPath(page, side, "Звіт дня.txt", "Control+а", `'${path}'`, directory);
        await expectPath(page, side, "Звіт дня.txt", "Control+Enter", "'Звіт дня.txt'", directory);
      }
      const panel = pane(page, side);
      await panel.getByRole("button", { name: `Locations for ${side} pane`, exact: true }).click();
      await panel.getByRole("button", { name: "NetBox", exact: true }).click();
      await panel.getByRole("option", { name: /^Remote fixture/ }).dblclick();
      const remote = "/Remote space/child";
      await expectPath(page, side, name, "Control+f", `'${remote}/${name}'`, remote);
      await expectPath(page, side, name, "Control+Enter", name, remote);
      if (side === "left") await checkLongCommand(page);
      const input = commandLine(page);
      await input.press("Control+c");
      await input.press("ArrowUp");
      await input.press("ArrowDown");
      await page.waitForFunction(() => window.fileOpenFixture.shellWrites.at(-1)?.data === "\x1b[B");
      assert.deepEqual((await writes(page)).slice(-2), ["\x1b[A", "\x1b[B"]);
    }
    await page.close();
  }
  await checkCmdOption(browser);
  for (const shell of ["powershell", "cmd"]) await checkDirectoryColor(browser, shell);
  for (const [userAgent, directory, parent, inserted, shortcut] of [
    [windows, "C:\\Example\\Parent\\Current", "C:\\Example\\Parent", "C:\\Example\\Parent\\Current", "Control+f"],
    [windows, "C:\\Program Files\\Common Files", "C:\\Program Files", "'C:\\Program Files\\Common Files'", "Control+f"],
    [linux, "/usr/bin", "/usr", "/usr/bin", "Control+f"],
    [mac, "/usr/local/bin", "/usr/local", "/usr/local/bin", "Meta+f"],
  ]) {
    const page = await fixture(browser, userAgent, directory, parent);
    const quote = (path) => path.includes(" ") ? `'${path}'` : path;
    const separator = userAgent === windows ? "\\" : "/";
    if (userAgent === windows || userAgent === linux) await checkCommandFocus(page);
    if (userAgent === linux || userAgent === windows && !directory.includes(" ")) await checkPromptSearch(page);
    if (userAgent === windows || userAgent === linux) {
      await checkPromptPaths(page, directory, separator, shortcut);
      await checkPromptPaneActions(page, userAgent === windows ? "left" : "right", "Alt+F7");
    }
    for (const side of ["left", "right"]) await expectPath(page, side, "..", shortcut, inserted, directory);
    await expectPath(page, "left", "ordinary.txt", shortcut, quote(directory + separator + "ordinary.txt"), directory);
    await expectPath(page, "right", "subfolder", shortcut, quote(directory + separator + "subfolder"), directory);
    for (const side of ["left", "right"]) {
      await expectSystemOpen(page, side, "..", "Shift+Enter", directory, { kind: "open_directory" });
      await expectSystemOpen(page, side, "subfolder", "Shift+Enter", directory + separator + "subfolder", { kind: "open_directory" });
    }
    for (const key of ["Enter", "Shift+Enter"]) {
      await expectSystemOpen(page, "left", "ordinary.txt", key, directory, { kind: "open", name: "ordinary.txt" });
    }
    for (const name of mediaFiles) {
      for (const action of ["Enter", "Shift+Enter", "double click", "context menu"]) {
        await expectSystemOpen(page, "left", name, action, directory, { kind: "open", name });
      }
    }
    for (const name of archiveFiles) {
      for (const action of ["Shift+Enter", "context menu"]) {
        await expectSystemOpen(page, "left", name, action, directory, { kind: "open", name });
      }
      for (const action of ["Enter", "double click", "browse archive"]) {
        await expectArchiveOpen(page, "left", name, action, directory, separator);
      }
    }
    await openParent(page, "right", parent);
    await page.close();

    const unavailable = await fixture(browser, userAgent, directory, parent, undefined, true);
    await checkOpenFeedback(unavailable, directory, parent, separator);
    await unavailable.close();
  }

  for (const [userAgent, directory, parent] of [
    [windows, "C:\\Example\\Project", "C:\\Example"],
    [linux, "/fixture/project", "/fixture"],
  ]) {
    const page = await fixture(browser, userAgent, directory, parent);
    await checkHistoryBeforeCompletion(page);
    await page.close();
    const pathsPage = await fixture(browser, userAgent, directory, parent);
    await checkWorkingDirectorySuggestions(pathsPage, userAgent === windows, parent);
    await pathsPage.close();
    const cursorPage = await fixture(browser, userAgent, directory, parent, undefined, false, true);
    await checkTerminalCursor(cursorPage);
    await cursorPage.close();
  }

  const page = await fixture(browser, windows, "C:\\fixture", "C:\\", {
    commandPath: ["Ctrl+Shift+P"], openInSystem: ["Ctrl+Shift+F9"], open: ["Ctrl+Alt+F9"], returnToFilePane: ["Alt+F1"],
    quickSearch: ["Ctrl+Alt+Q"], commandName: ["Ctrl+Shift+I"], search: ["Ctrl+Shift+F"],
  });
  await checkPromptSearch(page, "Control+Alt+q", "Control+Shift+i", "");
  await checkPromptPaths(page, "C:\\fixture", "\\", "Control+Shift+p", false);
  await expectPath(page, "left", "ordinary.txt", "Control+Shift+p", "C:\\fixture\\ordinary.txt", "C:\\fixture");
  await commandLine(page).press("Control+c");
  await row(page, "right", "ordinary.txt").click();
  await page.waitForFunction(() =>
    document.querySelector(".terminal-card:not([hidden]) .xterm-accessibility-tree")?.textContent.includes("fixture>"));
  await page.keyboard.type("remember");
  await page.waitForFunction(() => window.fileOpenFixture.shellWrites.map(({ data }) => data).join("").endsWith("remember"));
  await commandLine(page).press("Escape");
  assert.equal(await focused(commandLine(page)), true);
  await commandLine(page).press("Alt+F1");
  await page.waitForFunction(() => document.activeElement?.id === "right-files");
  assert.equal((await writes(page)).at(-1), "\x7f".repeat(8));
  await expectSystemOpen(page, "left", "subfolder", "Control+Shift+F9", "C:\\fixture\\subfolder", { kind: "open_directory" });
  await list(page, "left").press("Shift+Enter");
  assert.equal(await page.evaluate(() => window.fixtureOpens.length), 1);
  const left = pane(page, "left");
  await left.getByRole("button", { name: "Locations for left pane", exact: true }).click();
  await left.getByRole("button", { name: "NetBox", exact: true }).click();
  await left.getByRole("option", { name: /^Remote fixture/ }).dblclick();
  await expectPath(page, "left", "..", "Control+Shift+p", "'/Remote space/child'", "/Remote space/child");
  await checkPromptPaneActions(page, "left", "Control+Shift+f");
  await row(page, "left", "subfolder").click();
  await list(page, "left").press("Control+Shift+F9");
  assert.equal(await page.evaluate(() => window.fixtureOpens.length), 1);
  assert.equal(await page.locator("#left-path").getAttribute("data-path"), "/Remote space/child");
  await row(page, "left", "..").click();
  await list(page, "left").press("Control+Alt+F9");
  await page.waitForFunction(() => document.getElementById("left-path")?.dataset.path === "/Remote space");
  await page.reload();
  await expectSystemOpen(page, "right", "ordinary.txt", "Control+Alt+F9", "C:\\fixture", { kind: "open", name: "ordinary.txt" });
  await expectSystemOpen(page, "right", "audio.mp3", "Control+Alt+F9", "C:\\fixture", { kind: "open", name: "audio.mp3" });
  await expectArchiveOpen(page, "right", "archive.zip", "Control+Alt+F9", "C:\\fixture", "\\");
  await expectSystemOpen(page, "right", "archive.zip", "Control+Shift+F9", "C:\\fixture", { kind: "open", name: "archive.zip" });
  await page.close();

  const disabled = await fixture(browser, windows, "C:\\fixture", "C:\\", {
    commandPath: [], openInSystem: [], open: [], returnToFilePane: [], quickSearch: [], commandName: [], search: [],
  });
  await disabled.waitForFunction(() =>
    document.querySelector(".terminal-card:not([hidden]) .xterm-accessibility-tree")?.textContent.includes("fixture>"));
  await row(disabled, "left", "ordinary.txt").click();
  await list(disabled, "left").press("Alt+o");
  await list(disabled, "left").press("Control+Enter");
  await commandLine(disabled).press("Alt+o");
  await commandLine(disabled).press("Control+Enter");
  await commandLine(disabled).press("Control+f");
  await commandLine(disabled).press("Alt+F7");
  assert.equal(await disabled.getByRole("dialog", { name: "Find files", exact: true }).isVisible(), false);
  assert.equal(await disabled.getByRole("textbox", { name: "Quick search", exact: true }).isVisible(), false);
  assert.ok(!(await writes(disabled)).includes("ordinary.txt"));
  assert.ok(!(await writes(disabled)).includes("C:\\fixture\\ordinary.txt"));
  await commandLine(disabled).press("Control+c");
  await commandLine(disabled).pressSequentially("clear me");
  await disabled.waitForFunction(() => window.fileOpenFixture.shellWrites.map(({ data }) => data).join("").endsWith("clear me"));
  await commandLine(disabled).press("Escape");
  await disabled.waitForFunction(() => window.fileOpenFixture.shellWrites.at(-1)?.data === "\x7f".repeat(8));
  await commandLine(disabled).press("Escape");
  assert.equal(await focused(commandLine(disabled)), true);
  await row(disabled, "left", "..").click();
  const before = await writes(disabled);
  await list(disabled, "left").press("Control+f");
  assert.deepEqual(await writes(disabled), before);
  await list(disabled, "left").press("Shift+Enter");
  assert.equal(await disabled.evaluate(() => window.fixtureOpens.length), 0);
  await row(disabled, "left", "audio.mp3").click();
  await list(disabled, "left").press("Enter");
  assert.equal(await disabled.evaluate(() => window.fixtureOpens.length), 0);
  await row(disabled, "left", "audio.mp3").dblclick();
  await disabled.waitForFunction(() => window.fixtureOpens.length === 1);
  await row(disabled, "left", "archive.7z").click();
  await list(disabled, "left").press("Enter");
  assert.equal(await disabled.locator("#left-path").getAttribute("data-path"), "C:\\fixture");
  await expectArchiveOpen(disabled, "left", "archive.7z", "double click", "C:\\fixture", "\\");
  await expectArchiveOpen(disabled, "left", "archive.7z", "browse archive", "C:\\fixture", "\\");
  console.log("Verified current and selected paths, Enter navigation, terminal path insertion, focus, and configurable shortcuts.");
  console.log("Verified typing from List and Tree, Escape for suggestions and drafts, retained selection, Quick search, and configurable focus return.");
  console.log("Verified Quick search, filenames and full paths in idle PowerShell and Bash prompts, including caret insertion, remapped and disabled shortcuts, and busy programs.");
  console.log("Verified Find files, View and New folder from compact and expanded local and SSH prompts, with busy-shell passthrough.");
  console.log("Verified system opener destinations in both panes, archive handling, and shortcut scope.");
  console.log("Verified pending and failed opens, cross-pane deduplication, retained paths, reduced motion, and session-only Terminal history with an unavailable shell.");
} finally {
  await browser.close();
}
