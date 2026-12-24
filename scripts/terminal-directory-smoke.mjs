import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { editPaneAddress } from "./pane-address-smoke.mjs";
import { pasteTerminal } from "./terminal-smoke-helpers.mjs";

export async function testRetainedTerminalDirectory(page, root) {
  const left = join(root, "terminal left");
  const right = join(root, "terminal right ’ [folder]");
  const terminal = page.getByRole("region", { name: "Terminal", exact: true });
  const toggle = page.getByRole("button", { name: "Toggle terminal", exact: true });
  const input = terminal.locator(".xterm-helper-textarea");
  const files = (side) => page.getByRole("listbox", { name: `${side} files`, exact: true });

  async function openFolder(side, path) {
    const address = await editPaneAddress(page, side);
    await address.fill(path);
    await address.press("Enter");
    await page.waitForFunction(({ side, path }) => document.getElementById(`${side}-path`)?.dataset.path === path &&
      document.getElementById(`${side}-files`)?.getAttribute("aria-busy") === "false", { side, path });
  }

  function waitForIdle(path) {
    return page.waitForFunction((path) => {
      const card = document.querySelector(".terminal-card:not([hidden])");
      const console = card?.querySelector(".xterm-rows");
      const lines = Array.from(console?.children ?? [], (row) => row.textContent.trim()).filter(Boolean);
      return card?.querySelector(".terminal-location")?.textContent === path && lines.at(-1) === `PS ${path}>`;
    }, path);
  }

  async function expectDirectory(side, path) {
    await waitForIdle(path);
    await page.waitForFunction(({ side, path }) => document.getElementById(`${side}-path`)?.dataset.path === path &&
      document.getElementById(`${side}-files`)?.getAttribute("aria-busy") === "false", { side, path });
  }

  async function submitProbe(side, path, tag) {
    await expectDirectory(side, path);
    await pasteTerminal(input, `Write-Output ('dirlume-' + '${tag}:' + (Get-Location).Path + ':' + $dirlumeSmokeSession)`);
    await input.press("Enter");
    const expected = `dirlume-${tag}:${path}:370`;
    const output = terminal.locator(".xterm-accessibility-tree");
    await waitForOutput(expected);
    await expectDirectory(side, path);
    assert.equal((await output.textContent()).split(expected).length - 1, 1);
  }

  function waitForOutput(expected) {
    return page.waitForFunction((expected) => document.querySelector(".terminal-card:not([hidden]) .xterm-accessibility-tree")?.textContent.includes(expected), expected)
      .catch(async (error) => { throw new Error(`Expected ${expected} in the terminal. ${await terminal.innerText()}`, { cause: error }); });
  }

  await page.waitForFunction(() => ["left", "right"].every((side) =>
    document.getElementById(`${side}-path`)?.dataset.path && document.getElementById(`${side}-files`)?.getAttribute("aria-busy") === "false"));
  const previousLeft = await page.locator("#left-path").getAttribute("data-path");
  const previousRight = await page.locator("#right-path").getAttribute("data-path");
  const close = terminal.getByRole("button", { name: "Close terminal", exact: true });
  if (await close.isVisible()) await close.click();
  await mkdir(left);
  await mkdir(right);
  await openFolder("left", left);
  await openFolder("right", right);
  await files("left").focus();
  await toggle.click();
  await expectDirectory("left", left);
  const establishHistory = "$dirlumeHistoryBefore = @(Get-History).Count; $dirlumeSmokeSession = 370";
  await input.pressSequentially(establishHistory);
  await input.press("Enter");
  await page.waitForFunction((command) => JSON.parse(localStorage.getItem("dirlume.command-history") ?? "[]")
    .some(({ text }) => text === command), establishHistory);
  await waitForIdle(left);
  const appHistory = () => page.evaluate(() => localStorage.getItem("dirlume.command-history"));
  const beforeHistory = await appHistory();
  const completedLines = () => terminal.locator(".xterm-rows > div").evaluateAll((rows) =>
    rows.map((row) => row.textContent.trim()).filter(Boolean).slice(0, -1));
  const before = await completedLines();
  // The direct backend probe shares the pending request file with pane changes.
  // Run it at the established prompt before queuing rapid focus changes.
  await terminal.locator(".terminal-surface").evaluate((surface, directory) =>
    window.__TAURI_INTERNALS__.invoke("follow_terminal_directory", { id: Number(surface.dataset.terminalSession), directory }),
  join(root, "missing-directory-test"));
  const failed = page.getByRole("alert").filter({ hasText: "missing-directory-test" });
  await failed.waitFor();
  await expectDirectory("left", left);
  assert.equal(await appHistory(), beforeHistory);
  assert.deepEqual(await completedLines(), before);
  for (const side of ["right", "left", "right"]) await files(side).focus();
  await expectDirectory("right", right);
  assert.equal(await appHistory(), beforeHistory);
  assert.deepEqual(await completedLines(), before);
  await input.pressSequentially("Write-Output ('automatic-location-history:' + (@(Get-History).Count - $dirlumeHistoryBefore))");
  await input.press("Enter");
  await waitForOutput("automatic-location-history:1");
  await files("right").focus();
  await expectDirectory("right", right);
  await submitProbe("right", right, "visible");
  // Exercise actual PowerShell directory changes in both panes without a retry.
  const destinations = [join(left, "first"), join(right, "second")];
  for (const destination of destinations) {
    await mkdir(destination);
    await writeFile(join(destination, "destination.txt"), "");
  }
  let changeNumber = 0;
  const changeFromShell = async (side, destination, expected = destination) => {
    const marker = "directory-change-" + ++changeNumber;
    await pasteTerminal(input, `cd -LiteralPath "${destination}"; Write-Output ('dirlume-' + '${marker}')`);
    await input.press("Enter");
    await waitForOutput("dirlume-" + marker);
    await expectDirectory(side, expected);
    if (expected === destination) {
      await files(side).getByRole("option", { name: /^destination\.txt/ }).waitFor();
    }
  };
  for (const side of ["right", "left"]) {
    await files(side).focus();
    await expectDirectory(side, side === "right" ? right : left);
    for (const destination of [...destinations, ...destinations]) {
      await changeFromShell(side, destination);
    }
    await changeFromShell(side, join(root, "absent-folder"), destinations[1]);
    await openFolder(side, side === "right" ? right : left);
  }
  await files("right").focus();
  await expectDirectory("right", right);


  await toggle.click();
  await page.locator(".terminal-card[data-compact]:not([hidden])").waitFor();
  await files("left").focus();
  await submitProbe("left", left, "collapsed");

  await input.pressSequentially("Write-Output ('dirlume-' + 'discarded-draft')");
  await input.press("Escape");
  await waitForIdle(left);
  await files("right").focus();
  await submitProbe("right", right, "after-cancel");
  const output = terminal.locator(".xterm-accessibility-tree");
  assert.doesNotMatch(await output.textContent(), /dirlume-discarded-draft/);

  await files("left").focus();
  await expectDirectory("left", left);
  await input.pressSequentially("Write-Output ('dirlume-' + 'waiting'); Start-Sleep -Seconds 4");
  await input.press("Enter");
  await waitForOutput("dirlume-waiting");
  await files("right").focus();
  await submitProbe("right", right, "after-process");
  await close.click();
  await openFolder("left", previousLeft);
  await openFolder("right", previousRight);
  await files("left").focus();
  console.log("Verified quiet PowerShell directory following, failed changes, rapid switching, one result per command, and canceled drafts.");
}

async function testBrowserTerminalDirectory() {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    for (const [platform, editor] of [["X11; Linux x86_64", "bash"], ["Macintosh; Intel Mac OS X 10_15_7", "zsh"]]) {
      const page = await browser.newPage({ userAgent: `Mozilla/5.0 (${platform})`, locale: "en-US" });
      page.setDefaultTimeout(8000);
      await page.route("http://dirlume.test/**", (route) => {
        const pathname = new URL(route.request().url()).pathname;
        return route.fulfill({ path: resolve("dist", pathname === "/" ? "index.html" : "." + pathname) });
      });
      await page.addInitScript((editor) => {
        let shell;
        let promptSequence = 0;
        window.submittedCommands = [];
        const file = { name: "fixture.txt", directory: false, hidden: false, link: false, size: 7, modified: null };
        function prompt(directory, result = "") {
          shell.directory = directory;
          const marker = `\x1b]2;${shell.token}:${++promptSequence}:${btoa(directory)}:::${editor}::\x07`;
          shell.output.onmessage({ event: "data", data: btoa(`${result}${marker}${directory} $ `) });
        }
        window.__TAURI_INTERNALS__ = {
          transformCallback: () => 1,
          invoke: async (command, args) => {
            if (command === "locations") return [{ label: "Home", path: "/fixture/left" }];
            if (command === "list_directory") return { path: args.path, parent: "/fixture", entries: [file], omitted: 0 };
            if (command === "file_icons") return args.items.map(() => null);
            if (command === "open_terminal") {
              shell = { token: args.request.promptToken, id: args.request.id, output: args.output, draft: "" };
              window.terminalStarts = (window.terminalStarts ?? 0) + 1;
              queueMicrotask(() => prompt(args.request.directory));
              return true;
            }
            if (command === "write_terminal") {
              if (args.id !== shell.id) throw new Error("Command was sent to the wrong terminal session.");
              if (window.rejectTerminalWrite) throw new Error("Fixture terminal write failed.");
              const match = /^: '[^']+'; cd -- '([^']+)'(?: && ([^\r]+))?\r$/.exec(args.data);
              if (match) {
                const [, directory, command] = match;
                if (command) window.submittedCommands.push({ directory, command });
                prompt(directory, command ? `\r\nResult: ${directory}\r\n` : "\r\n");
              } else if (args.data === "\r") {
                window.submittedCommands.push({ directory: shell.directory, command: shell.draft });
                shell.draft = "";
                prompt(shell.directory, `\r\nResult: ${shell.directory}\r\n`);
              } else {
                shell.draft += args.data;
              }
            }
            return null;
          },
        };
      }, editor);
      await page.goto("http://dirlume.test/");
      const left = "/fixture/left";
      const right = "/fixture/right with spaces";
      await page.waitForFunction((left) => ["left", "right"].every((side) =>
        document.getElementById(`${side}-path`)?.dataset.path === left &&
        document.getElementById(`${side}-files`)?.getAttribute("aria-busy") === "false"), left);
      const leftFiles = page.locator("#left-files");
      await leftFiles.focus();
      await page.getByRole("button", { name: "Toggle terminal", exact: true }).click();
      const terminal = page.getByRole("region", { name: "Terminal", exact: true });
      const header = terminal.locator(".terminal-location");
      await header.getByText(left, { exact: true }).waitFor().catch(async (error) => {
        const state = await page.locator(".app").evaluate((app) => ({
          layout: app.className,
          terminalDirectory: app.querySelector(".terminal-card:not([hidden]) .terminal-location")?.textContent,
          sessions: window.terminalStarts ?? 0,
        }));
        throw new Error(`Terminal did not start in ${left} with ${platform}. ${JSON.stringify(state)}`, { cause: error });
      });
      const address = await editPaneAddress(page, "right");
      await address.fill(right);
      await address.press("Enter");
      await page.waitForFunction((right) => document.getElementById("right-path")?.dataset.path === right &&
        document.getElementById("right-files")?.getAttribute("aria-busy") === "false", right);
      await header.getByText(right, { exact: true }).waitFor();
      const field = terminal.locator(".xterm-helper-textarea");
      await field.pressSequentially("pwd");
      await field.press("Enter");
      await terminal.locator(".xterm-rows").getByText(`Result: ${right}`, { exact: true }).waitFor();
      const submitted = await page.evaluate(() => window.submittedCommands);
      assert.deepEqual(submitted, [{ directory: right, command: "pwd" }]);
      assert.equal(await page.evaluate(() => window.terminalStarts), 1);
      await leftFiles.focus();
      await header.getByText(left, { exact: true }).waitFor();
      await page.evaluate(() => { window.rejectTerminalWrite = true; });
      await field.pressSequentially("pwd");
      await field.press("Enter");
      await page.getByRole("alert").filter({ hasText: "Fixture terminal write failed." }).waitFor();
      await page.close();
    }
    await testPowerShellDirectoryAcknowledgement(browser);
    await testQuietSshDirectory(browser);
    console.log("Verified retained terminal directory synchronization and silent SSH navigation with manual commands in history.");
  } finally {
    await browser.close();
  }
}

async function testPowerShellDirectoryAcknowledgement(browser) {
  const page = await browser.newPage({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", locale: "en-US" });
  try {
    const left = "C:/fixture/left";
    const right = "C:/fixture/right";
    const destination = "C:/fixture/destination";
    await page.route("http://dirlume.test/**", (route) => {
      const pathname = new URL(route.request().url()).pathname;
      return route.fulfill({ path: resolve("dist", pathname === "/" ? "index.html" : "." + pathname) });
    });
    await page.addInitScript(({ left, destination }) => {
      Object.defineProperty(navigator, "platform", { value: "Win32" });
      let shell, sequence = 0, pending = null;
      window.directoryWrites = [];
      window.directoryRequests = [];
      function prompt(path, result = "") {
        shell.path = path;
        const title = [shell.token, ++sequence, btoa(path), "", "", "powershell", "", "", "", "", "directory", result].join(":");
        shell.output.onmessage({ event: "data", data: btoa("\x1b]2;" + title + "\x07\r\nPS " + path + "> ") });
      }
      window.finishDirectoryRequest = () => {
        const path = pending;
        pending = null;
        prompt(path, "success");
      };
      window.__TAURI_INTERNALS__ = {
        transformCallback: () => 1,
        invoke: async (command, args) => {
          if (command === "locations") return [{ label: "Home", path: left }];
          if (command === "list_directory") return { path: args.path, parent: "C:/fixture", entries: [], omitted: 0 };
          if (command === "open_terminal") {
            shell = { token: args.request.promptToken, output: args.output, path: args.request.directory, draft: "" };
            queueMicrotask(() => prompt(shell.path));
            return true;
          }
          if (command === "follow_terminal_directory") {
            pending = args.directory;
            window.directoryRequests.push(pending);
            // Simulate a regular queued prompt from before the directory handler ran.
            prompt(shell.path);
          }
          if (command === "write_terminal") {
            window.directoryWrites.push({ data: args.data, pending: pending !== null });
            if (args.data === "\r") {
              if (shell.draft === "cd destination") prompt(destination);
              else prompt(shell.path);
              shell.draft = "";
            } else shell.draft += args.data;
          }
          return null;
        },
      };
    }, { left, destination });
    await page.goto("http://dirlume.test/");
    await page.locator("#left-files").focus();
    await page.getByRole("button", { name: "Toggle terminal", exact: true }).click();
    const terminal = page.getByRole("region", { name: "Terminal", exact: true });
    const header = terminal.locator(".terminal-location");
    await header.getByText(left, { exact: true }).waitFor();
    const address = await editPaneAddress(page, "right");
    await address.fill(right);
    await address.press("Enter");
    await page.waitForFunction((right) => window.directoryRequests.includes(right), right);
    const input = terminal.locator(".xterm-helper-textarea");
    await pasteTerminal(input, "cd destination");
    await input.press("Enter");
    assert.deepEqual(await page.evaluate(() => window.directoryWrites), [], "A regular prompt must not release deferred input");
    await page.evaluate(() => window.finishDirectoryRequest());
    await header.getByText(destination, { exact: true }).waitFor().catch(async (error) => {
      const writes = await page.evaluate(() => window.directoryWrites);
      throw new Error("PowerShell fixture input: " + JSON.stringify(writes), { cause: error });
    });
    await page.waitForFunction((destination) => document.getElementById("right-path")?.dataset.path === destination, destination);
    assert.equal(await page.locator("#left-path").getAttribute("data-path"), left);
    assert.ok((await page.evaluate(() => window.directoryWrites)).every((entry) => !entry.pending));
    assert.deepEqual(await page.evaluate(() => window.directoryRequests), [right]);
    console.log("Verified PowerShell waits for the directory acknowledgement before submitting buffered commands.");
  } finally {
    await page.close();
  }
}

async function testQuietSshDirectory(browser) {
  const page = await browser.newPage({ userAgent: "Mozilla/5.0 (X11; Linux x86_64)", locale: "en-US", colorScheme: "light" });
  page.setDefaultTimeout(8000);
  await page.route("http://dirlume.test/**", (route) => {
    const pathname = new URL(route.request().url()).pathname;
    return route.fulfill({ path: resolve("dist", pathname === "/" ? "index.html" : "." + pathname) });
  });
  const folder = "child's files";
  const argumentsText = '  "arg" $HOME | cat && true';
  await page.addInitScript(({ folder, argumentsText }) => {
    const entries = [{ name: folder, directory: true, hidden: false, link: false, size: null, modified: null }];
    let terminal;
    let path = "/home";
    let draft = "";
    let refresh = false;
    let lastCommand = "";
    let waitingForPassword = false;
    const fixture = window.sshDirectoryFixture = { writes: [], finish: null };
    const encode = (text) => btoa(Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join(""));
    const print = (text) => {
      const message = { event: "data", data: encode(text) };
      if (terminal.read) {
        terminal.read(message);
        terminal.read = null;
      } else terminal.output.push(message);
    };
    const marker = (value) => "\x1b]2;" + terminal.token + ":" + value + "\x07";
    const shellPrompt = () => path + " $ " + marker("bash-input");
    const prompt = () => print(fixture.plainPrompt ? "plain $ " : marker("0:" + encode(path) + ":::bash::") + shellPrompt());
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (command, args) => {
        if (command === "locations") return [{ label: "Home", path: "/fixture" }];
        if (command === "list_directory") return { path: "/fixture", parent: null, entries: [], omitted: 0 };
        if (command === "file_icons") return args.items.map(() => null);
        if (command === "clipboard_text") return argumentsText;
        if (command === "copy_path") { fixture.copied = args.path; return null; }
        if (command === "ftp_profiles") return [];
        if (command === "ssh_profiles") return [{ id: "ssh", label: "SSH fixture", host: "fixture", port: 22 }];
        if (command === "connect_ssh") return { kind: "connected", id: 17, address: "fixture", origin: "sftp://fixture",
          segments: ["home"], listing: { entries, omitted: 0, elevated: false } };
        if (command === "list_ssh") return { entries: args.segments.length === 1 ? entries : [], omitted: 0, elevated: false };
        if (command === "open_terminal") {
          if (!args.request.ssh) return false;
          if (args.request.ssh.connection !== 17) throw new Error("Expected the remote shell.");
          terminal = { token: args.request.promptToken, id: args.request.id, output: [], read: null };
          print(marker("init"));
          return true;
        }
        if (command === "read_ssh_terminal") {
          if (args.id !== terminal.id || terminal.read) throw new Error("Unexpected concurrent SSH terminal read.");
          return terminal.output.shift() ?? new Promise((resolve) => { terminal.read = resolve; });
        }
        if (command !== "write_terminal") return null;
        if (args.id !== terminal.id) throw new Error("Wrong terminal session.");
        const { data } = args;
        fixture.writes.push(data);
        if (data.includes('eval "$DIRLUME_SHELL_INIT"')) {
          print(marker("quiet-directory"));
          prompt();
        } else if (data === "\x1b[999~") {
          print(marker("directory-input"));
        } else if (data === encode("/home/" + folder) + ":") {
          path = "/home/" + folder;
          fixture.finish = () => {
            refresh = true;
            print(marker("directory-done"));
          };
        } else if (data === "\r" && refresh) {
          refresh = false;
          print("\r\n");
          prompt();
        } else if (data === "\r" && waitingForPassword) {
          waitingForPassword = false;
          print("\r\n");
          prompt();
        } else if (waitingForPassword) {
          return null;
        } else if (data === "\r") {
          lastCommand = draft;
          fixture.lastCommand = lastCommand;
          print("\r\n" + marker("bash-submit") + marker("command:" + encode(draft)));
          if (draft === "cd ..") path = "/home";
          draft = "";
          if (lastCommand.startsWith("sudo ")) {
            waitingForPassword = true;
            print("\x1b[31mANSI output --flag\x1b[0m\r\n[sudo] password: ");
          } else prompt();
        } else if (data === "\x1b[A" || data === "\x1bOA") {
          draft = lastCommand;
          print("\r\x1b[2K" + shellPrompt() + draft);
        } else if (data === "\x7f") {
          draft = draft.slice(0, -1);
          print("\b \b");
        } else if (data.startsWith("\x1b[200~") && data.endsWith("\x1b[201~")) {
          draft += data.slice(6, -6);
          print(data.slice(6, -6));
        } else if (!data.startsWith("\x1b")) {
          draft += data;
          print(data);
        }
      },
    };
  }, { folder, argumentsText });
  await page.goto("http://dirlume.test/");
  const list = page.getByRole("listbox", { name: "left files", exact: true });
  await list.press("Alt+F1");
  await page.locator("#left-pane .location-popup").getByRole("button", { name: "NetBox", exact: true }).click();
  await list.getByRole("option", { name: /SSH fixture/ }).dblclick();
  const child = list.getByRole("option", { name: new RegExp(folder) });
  await child.waitFor();
  await page.getByRole("button", { name: "Toggle terminal", exact: true }).click();
  const terminal = page.getByRole("region", { name: "Terminal", exact: true });
  const home = terminal.locator('.terminal-location[data-tooltip="/home"]');
  await home.waitFor();
  await child.dblclick();
  await page.waitForFunction(() => window.sshDirectoryFixture.finish !== null);
  const input = terminal.locator(".xterm-helper-textarea");
  await input.pressSequentially("cd ..");
  await input.press("Enter");
  assert.deepEqual(await page.evaluate(() => window.sshDirectoryFixture.writes.slice(1)), [
    "\x1b[999~", Buffer.from("/home/" + folder).toString("base64") + ":",
  ]);
  await page.evaluate(() => window.sshDirectoryFixture.finish());
  await page.waitForFunction(() => {
    const rows = [...document.querySelectorAll(".terminal-card:not([hidden]) .xterm-rows > div")]
      .map((row) => row.textContent.trim()).filter(Boolean);
    return rows.some((text) => text.endsWith(" $ cd ..")) && rows.at(-1) === "/home $";
  });
  await child.waitFor();
  await home.waitFor();
  const output = await terminal.locator(".xterm-rows").innerText();
  assert.match(output, /cd \.\./);
  assert.ok(output.includes("/home/" + folder + " $"), output);
  assert.doesNotMatch(output, /; cd --|directory-(?:input|done)/);
  assert.ok(!output.includes(Buffer.from("/home/" + folder).toString("base64")), output);
  await input.press("Alt+F8");
  const history = page.getByRole("dialog", { name: "Command history", exact: true });
  await history.getByRole("button", { name: "cd ..", exact: true }).waitFor();
  assert.deepEqual(await history.locator(".command-history-group button").allTextContents(), ["cd .."]);
  await history.press("Escape");

  const command = "sudo docker exec gitea gitea --version";
  const row = terminal.locator(".xterm-rows > div");
  async function tokenColor(text, previousColor) {
    const token = await page.waitForFunction(({ text, previousColor }) => {
      const lines = [...document.querySelectorAll(".terminal-card:not([hidden]) .xterm-rows > div")].reverse();
      for (const line of lines) {
        const start = line.textContent.indexOf(text);
        if (start < 0) continue;
        let offset = 0;
        const colors = new Set();
        for (const segment of line.children) {
          const end = offset + segment.textContent.length;
          if (offset < start + text.length && end > start) {
            colors.add(segment.style.color ? getComputedStyle(segment).color : null);
          }
          offset = end;
        }
        const [color] = colors;
        if (colors.size === 1 && color && color !== previousColor) return color;
      }
      return null;
    }, { text, previousColor }).catch(async (error) => {
      const rendered = await row.evaluateAll((lines) => lines.filter((line) => line.textContent.trim())
        .map((line) => line.innerHTML));
      throw new Error("Missing colored " + text + ": " + JSON.stringify(rendered), { cause: error });
    });
    return token.jsonValue();
  }
  await input.pressSequentially(command);
  const light = await tokenColor("--version");
  await input.press("Backspace");
  await tokenColor("--versio");
  await input.press("n");
  await input.press("Control+v");
  const tokenColors = await Promise.all(['"arg"', "$HOME", "|"].map((token) => tokenColor(token)));
  assert.equal(new Set([light, ...tokenColors]).size, 4);
  await page.emulateMedia({ colorScheme: "dark" });
  await tokenColor("--version", light);
  await input.press("Enter");
  await row.getByText("[sudo] password:", { exact: true }).waitFor();
  await tokenColor("--version");
  const ansi = row.locator(".xterm-fg-1").filter({ hasText: /^ANSI output --flag$/ });
  await ansi.waitFor();
  await input.pressSequentially("--secret");
  assert.doesNotMatch(await terminal.locator(".xterm-rows").innerText(), /--secret/);
  await input.press("Enter");
  await input.press("ArrowUp");
  await tokenColor("--version");
  await input.press("Enter");
  await row.getByText("[sudo] password:", { exact: true }).last().waitFor();
  assert.equal(await page.evaluate(() => window.sshDirectoryFixture.lastCommand), command + argumentsText);
  await terminal.locator(".xterm-screen").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Select All", exact: true }).click();
  await input.press("Control+Shift+c");
  await page.waitForFunction(() => typeof window.sshDirectoryFixture.copied === "string");
  assert.ok((await page.evaluate(() => window.sshDirectoryFixture.copied)).includes(command + argumentsText));
  await page.evaluate(() => { window.sshDirectoryFixture.plainPrompt = true; });
  await input.press("Enter");
  await row.getByText("plain $", { exact: true }).waitFor();
  await input.pressSequentially("echo --ordinary");
  const plain = row.locator("span").filter({ hasText: /^plain \$ echo --ordinary$/ });
  await plain.waitFor();
  assert.equal(await plain.evaluate((span) => span.style.color), "");
  await page.close();
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await testBrowserTerminalDirectory();
