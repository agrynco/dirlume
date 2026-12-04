import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { installTerminalOutputFixture } from "./terminal-smoke-helpers.mjs";

const linux = "Mozilla/5.0 (X11; Linux x86_64)";
const windows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";
const script = "quoted 'script' $(printf bad);&.sh";
const ordinary = "ordinary.sh";
const tmp = process.platform === "linux" ? await mkdtemp(join(tmpdir(), "dirlume scripts ")) : null;
const directory = tmp ?? "/fixture/script folder";
const browser = await chromium.launch({ channel: "chrome" });

async function fixture(userAgent, open) {
  const folder = userAgent === windows ? "C:\\fixture" : directory;
  const page = await browser.newPage({ userAgent, viewport: { width: 980, height: 650 } });
  page.setDefaultTimeout(8000);
  await page.route("http://dirlume.test/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
  });
  await installTerminalOutputFixture(page);
  await page.addInitScript(({ folder, script, ordinary, open }) => {
    if (open) localStorage.setItem("dirlume.preferences.v1", JSON.stringify({ bindingDefaults: 12, activeShortcutScheme: "fixture",
      shortcutSchemes: [{ id: "fixture", name: "Fixture", bindings: { open } }] }));
    const files = [ordinary, script].map((name) => ({ name, directory: false, link: false, hidden: false, size: 3, modified: null }));
    const fixture = window.scriptFixture = { checks: [], shellWrites: [], shellOpens: [], systemOpens: [], sshConnects: [], sshTerminals: [] };
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (command, args) => {
        if (command === "locations") return [{ label: "Home", path: folder }];
        if (command === "list_directory") return { path: args.path, parent: null, entries: files, omitted: 0 };
        if (command === "ftp_profiles") return [{ id: "ftp-fixture", label: "File host", host: "fixture", port: 21 }];
        if (command === "connect_ftp") return { id: 7, address: "fixture", origin: "ftp://fixture",
          segments: ["shared", "scripts"], listing: { entries: files, omitted: 0 } };
        if (command === "ssh_profiles") return [{ id: "ssh-fixture", label: "Script host", host: "fixture", port: 22 }];
        if (command === "connect_ssh") {
          fixture.sshConnects.push(args.id);
          return { kind: "connected", id: 3, address: "fixture", origin: "sftp://fixture",
            segments: ["remote"], listing: { entries: files, omitted: 0, elevated: false } };
        }
        if (command === "list_ssh") return { entries: files, omitted: 0, elevated: false };
        if (command === "read_ssh_text") return { text: "# Remote script", encoding: "utf8" };
        if (command === "file_icons") return args.items.map(() => null);
        if (command === "installed_fonts") return [];
        if (command === "executable_shell_script") {
          fixture.checks.push(args);
          return args.name === script;
        }
        if (command === "operate" && args.operation.kind === "open") fixture.systemOpens.push(args.operation.name);
        if (command === "open_terminal") {
          fixture.shellOpens.push(args.request.directory);
          if (args.request.ssh) fixture.sshTerminals.push(args.request.ssh);
          fixture.emitOutput = window.terminalOutputFixture.open(args.request, args.output);
          return false;
        }
        if (command === "read_ssh_terminal") return window.terminalOutputFixture.read(args.id);
        if (command === "close_terminal") return window.terminalOutputFixture.close(args.id);
        if (command === "write_terminal") fixture.shellWrites.push(args.data);
        return null;
      },
    };
  }, { folder, script, ordinary, open });
  await page.goto("http://dirlume.test/");
  return page;
}

const files = (page) => page.locator("#left-files");
const row = (page, name) => files(page).locator(`[data-tooltip=${JSON.stringify(name)}]`);
const waitForOpen = (page, count) => page.waitForFunction((count) => window.scriptFixture.systemOpens.length === count, count);
const waitForLocalRun = (page) => page.waitForFunction(() => window.scriptFixture.shellWrites.some((write) => write.startsWith("cd -- ")));
const snapshot = (page) => page.evaluate(() => {
  const { checks, shellWrites, shellOpens, systemOpens } = window.scriptFixture;
  return { checks, shellWrites, shellOpens, systemOpens };
});

try {
  if (tmp) {
    const path = join(tmp, script);
    await writeFile(path, "#!/bin/sh\nprintf 'dirlume-launch:%s:%s\\n' \"$PWD\" \"$0\"\n");
    await chmod(path, 0o755);
  }
  const page = await fixture(linux);
  const terminal = page.getByRole("region", { name: "Terminal", exact: true });
  const surface = terminal.locator("[data-terminal-session]");
  await surface.waitFor();
  const session = await surface.getAttribute("data-terminal-session");
  assert.equal(await terminal.getAttribute("data-compact"), "true");
  await row(page, ordinary).click();
  await files(page).press("Enter");
  await waitForOpen(page, 1);
  await row(page, script).dblclick();
  await waitForOpen(page, 2);
  await files(page).press("Shift+Enter");
  await waitForOpen(page, 3);
  assert.deepEqual(await snapshot(page), {
    checks: [{ directory, name: ordinary }], shellWrites: [], shellOpens: [directory], systemOpens: [ordinary, script, script],
  });
  await row(page, script).click();
  await files(page).press("Enter");
  await waitForLocalRun(page);
  const launched = await snapshot(page);
  assert.deepEqual(launched.shellOpens, [directory]);
  assert.deepEqual(launched.checks[1], { directory, name: script });
  const requests = launched.shellWrites.filter((write) => write.startsWith("cd -- "));
  assert.equal(requests.length, 1);
  const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
  assert.equal(requests[0], `cd -- ${quote(directory)} && ${quote("./" + script)}\r`);
  assert.equal(await surface.getAttribute("data-terminal-session"), session);
  assert.equal(await terminal.getAttribute("data-compact"), null);
  const input = terminal.locator(".xterm-helper-textarea");
  await input.waitFor({ state: "attached" });
  await page.waitForFunction(() => document.activeElement?.classList.contains("xterm-helper-textarea"));
  if (tmp) {
    const run = spawnSync("sh", ["-c", requests[0].trimEnd()], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trimEnd(), `dirlume-launch:${directory}:./${script}`);
    await page.evaluate((output) => window.scriptFixture.emitOutput({ event: "data", data: btoa(output.replaceAll("\n", "\r\n")) }), run.stdout);
    await terminal.locator(".xterm-accessibility-tree").getByText(/dirlume-launch/).first().waitFor();
  }
  await page.close();

  const remapped = await fixture(linux, ["Ctrl+Alt+L"]);
  await row(remapped, script).click();
  await files(remapped).press("Enter");
  assert.deepEqual((await snapshot(remapped)).checks, []);
  await files(remapped).press("Control+Alt+l");
  await waitForLocalRun(remapped);
  assert.deepEqual((await snapshot(remapped)).checks, [{ directory, name: script }]);
  await remapped.close();

  const disabled = await fixture(linux, []);
  await row(disabled, script).click();
  await files(disabled).press("Enter");
  assert.deepEqual((await snapshot(disabled)).checks, []);
  await disabled.close();

  async function netBox(page, label) {
    await page.getByRole("button", { name: "Locations for left pane", exact: true }).click();
    await page.getByRole("button", { name: "NetBox", exact: true }).click();
    await files(page).getByRole("option", { name: label }).dblclick();
    await row(page, script).waitFor();
  }

  async function assertRemoteRun(page, path, segments) {
    await page.waitForFunction((path) => window.scriptFixture.shellWrites.some((data) => data.startsWith(`cd -- '${path}' && (`)), path);
    const { sshTerminals, sshConnects } = await page.evaluate(() => window.scriptFixture);
    assert.deepEqual(sshConnects, ["ssh-fixture"]);
    assert.deepEqual(sshTerminals, [{ connection: 3, segments }]);
    const { checks, systemOpens, shellWrites } = await snapshot(page);
    assert.deepEqual(checks, []);
    assert.deepEqual(systemOpens, []);
    const command = shellWrites.find((write) => write.startsWith(`cd -- '${path}' && (`));
    assert.ok(command.includes(`__dirlume_script=${quote("./" + script)}`));
    assert.ok(command.includes('[ -x "$__dirlume_script" ]'));
    return command;
  }

  for (const agent of [linux, windows]) {
    const remote = await fixture(agent);
    await netBox(remote, /^Script host/);
    await row(remote, script).click();
    await files(remote).press("F3");
    await remote.locator(".text-window:not([hidden])").waitFor();
    await remote.keyboard.press("Escape");
    await remote.locator(".text-window:not([hidden])").waitFor({ state: "hidden" });
    await files(remote).press("F4");
    await remote.locator(".text-window:not([hidden])").waitFor();
    await remote.keyboard.press("Escape");
    await remote.locator(".text-window:not([hidden])").waitFor({ state: "hidden" });
    await files(remote).press("Enter");
    const command = await assertRemoteRun(remote, "/remote", ["remote"]);
    if (tmp) {
      const run = spawnSync("sh", ["-c", command.replace("'/remote'", quote(tmp)).trimEnd()], { encoding: "utf8" });
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout.trimEnd(), `dirlume-launch:${directory}:./${script}`);
      const refused = spawnSync("sh", ["-c", command.trimEnd()], { cwd: tmp, encoding: "utf8" });
      assert.notEqual(refused.status, 0);
      assert.equal(refused.stdout, "");
      const nonExecutable = command.replace("'/remote'", quote(tmp)).replace(quote("./" + script), quote("./" + ordinary));
      await writeFile(join(tmp, ordinary), "#!/bin/sh\nexit 0\n");
      const permission = spawnSync("sh", ["-c", nonExecutable.trimEnd()], { encoding: "utf8" });
      assert.equal(permission.status, 126);
      assert.match(permission.stderr, /exists and is executable/);
    }
    await remote.close();
  }

  const ftp = await fixture(windows);
  await netBox(ftp, /^File host/);
  await row(ftp, script).dblclick();
  const configuration = ftp.getByRole("dialog", { name: "Configure remote terminal" });
  await configuration.getByLabel("SSH profile").selectOption("ssh-fixture");
  await configuration.getByLabel("File path root").fill("/share");
  await configuration.getByLabel("SSH path root").fill("/srv/files");
  assert.equal(await configuration.getByRole("button", { name: "Save and run" }).isDisabled(), true);
  await configuration.getByLabel("File path root").fill("/shared");
  await configuration.getByRole("button", { name: "Save and run" }).click();
  await assertRemoteRun(ftp, "/srv/files/scripts", ["srv", "files", "scripts"]);
  await ftp.close();

  const other = await fixture(windows);
  await row(other, script).click();
  await files(other).press("Enter");
  await waitForOpen(other, 1);
  assert.deepEqual((await snapshot(other)).checks, []);
  await other.close();
  console.log("Verified local and remote script launches, literal paths, the saved FTP-to-SSH mapping, and Viewer access.");
} finally {
  await browser.close();
  if (tmp) await rm(tmp, { recursive: true, force: true });
}
