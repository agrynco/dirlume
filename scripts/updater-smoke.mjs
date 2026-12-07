import assert from "node:assert/strict";
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const windows = process.platform === "win32";
const linux = process.platform === "linux";
if (linux && !process.env.DISPLAY) {
  run("xvfb-run", ["-a", "dbus-run-session", "--", "sh", "-c", `
    set -eu
    openbox --sm-disable &
    manager=$!
    trap 'kill "$manager" 2>/dev/null || true' EXIT
    attempt=0
    until xprop -root _NET_SUPPORTING_WM_CHECK 2>/dev/null | grep -q 'window id'; do
      attempt=$((attempt + 1))
      if [ "$attempt" -ge 50 ]; then
        echo "The X11 window manager did not start." >&2
        exit 1
      fi
      sleep 0.1
    done
    GDK_BACKEND=x11 "$@"
  `, "dirlume-updater-display", process.execPath, ...process.argv.slice(1)]);
  process.exit(0);
}
const targetName = { win32: "windows", linux: "linux", darwin: "darwin" }[process.platform];
const architecture = { x64: "x86_64", arm64: "aarch64" }[process.arch];
assert.ok(targetName && architecture, "The updater smoke test needs a supported desktop platform.");
const target = `${targetName}-${architecture}`;
const product = "Dirlume Updater Smoke";
const identifier = "io.github.agrynco.dirlume.updater-smoke";
const installedVersion = "0.0.1";
const nextVersion = "0.0.4";
const nextHighlights = ["A new feature in the destination version.", "A fix in the destination version."];
const nextNotes = ["## What's new", "", ...nextHighlights.map((line) => "- " + line)].join("\n");
const history = [
  { version: "0.0.3", highlights: ["A change from the newer skipped release."] },
  { version: "0.0.2", highlights: ["A change from the older skipped release."] },
];
const releaseArchive = [
  { version: installedVersion, highlights: ["A change from the installed release."] },
  history[1],
  { version: "0.0.3-rc.1", highlights: ["A prerelease change."] },
  history[0],
  { version: nextVersion, highlights: nextHighlights },
];
const testDebian = linux && process.env.DIRLUME_TEST_DEBIAN_UPGRADE === "1";
const scratch = await realpath(tmpdir());
const work = await mkdtemp(join(scratch, "dirlume-updater-"));
const install = join(work, "installed");
await mkdir(install);
const documentFile = join(work, "document-mode-fixture.txt");
const webview = join(work, "webview");
const keyFile = join(work, "signing.key");
const configFile = join(work, "bundle.json");
const resultFile = join(work, "result.json");
const phaseFile = join(work, "phase.txt");
const fixtureFile = join(work, "fixture.json");
const cargoTarget = resolve("src-tauri/target/updater-smoke");
const cli = resolve("node_modules/@tauri-apps/cli/tauri.js");
const bundle = windows ? "nsis" : linux ? "appimage" : "app";
const extension = windows ? "-setup.exe" : linux ? ".AppImage" : ".app.tar.gz";
let server;
let child;
let macPainter;
let macInput;
let debianPackage;
let debianShellFiles = [];

function windowsRegistry(key, ...args) {
  const result = spawnSync("reg.exe", ["query", key, ...args], { encoding: "utf8", windowsHide: true });
  if (result.error) throw result.error;
  return result.status === 0 ? result.stdout.trim() : null;
}

const windowsDefaultChoices = () => [".txt", ".zip"].map((extension) => [
  windowsRegistry(`HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\${extension}\\UserChoice`, "/v", "ProgId"),
  windowsRegistry(`HKCR\\${extension}`, "/ve"),
]);

function assertWindowsShellRegistration(executable, installed) {
  const classes = "HKCU\\Software\\Classes";
  const handler = `${identifier}.Reveal`;
  const commands = [
    windowsRegistry(`${classes}\\${handler}\\shell\\open\\command`, "/ve"),
    windowsRegistry(`${classes}\\Directory\\shell\\${identifier}\\command`, "/ve"),
  ];
  const candidates = [".txt", ".zip"].map((extension) => windowsRegistry(`${classes}\\${extension}\\OpenWithProgids`, "/v", handler));
  if (installed) {
    for (const command of commands) assert.ok(command?.endsWith(`"${executable}" --reveal-path "%1"`), command);
    for (const candidate of candidates) assert.ok(candidate?.includes(handler));
  } else {
    assert.deepEqual([...commands, ...candidates], [null, null, null, null]);
  }
}

async function verifyWindowsShellNavigation(executable) {
  const { chromium } = await import("playwright-core");
  const { port, close } = await import("./server-smoke.mjs");
  const directory = join(work, "Дані with spaces");
  const childFolder = join(directory, "Папка with spaces");
  const text = "Текст with spaces.txt";
  const zip = "Архів with spaces.zip";
  await mkdir(childFolder, { recursive: true });
  await writeFile(join(directory, text), "Shell fixture");
  await writeFile(join(directory, zip), "The file is selected without opening it.");
  const debuggingPort = await port();
  const environment = { ...process.env, DIRLUME_TEST_SKIP_UPDATE_CHECK: "1", DIRLUME_CDP_PORT: String(debuggingPort) };
  const primary = spawn(executable, ["--reveal-path", join(directory, text)], { windowsHide: true, env: environment });
  let connection;
  async function reveal(path) {
    const launcher = spawn(executable, ["--reveal-path", path], { windowsHide: true, env: environment });
    try {
      await Promise.race([
        once(launcher, "exit").then(([status]) => assert.equal(status, 0)),
        delay(10000, undefined, { ref: false }).then(() => { throw new Error("The shell launch did not hand off the path to the open Dirlume window."); }),
      ]);
    } finally {
      if (launcher.exitCode === null) await close(launcher);
    }
  }
  try {
    for (let attempt = 0; attempt < 60 && !connection; attempt++) {
      if (primary.exitCode !== null) throw new Error("The shell launch exited before opening a window.");
      connection = await chromium.connectOverCDP(`http://127.0.0.1:${debuggingPort}`, { timeout: 800 }).catch(() => null);
      if (!connection) await delay(200);
    }
    assert.ok(connection, "The installed WebView did not start.");
    const page = connection.contexts()[0].pages()[0];
    page.setDefaultTimeout(10000);
    await page.getByRole("dialog", { name: /what's new/i }).getByRole("button", { name: "Close", exact: true }).click({ timeout: 3000 }).catch(() => {});
    const verify = (side, path, selected) => page.waitForFunction(({ side, path, selected }) => {
      return (side ? [side] : ["left", "right"]).find((candidate) => {
        const list = document.getElementById(candidate + "-files");
        return document.getElementById(candidate + "-path")?.dataset.path === path && document.activeElement === list &&
          (!selected || list.querySelector('[data-current="true"]')?.getAttribute("data-tooltip") === selected);
      });
    }, { side, path, selected }).catch(async (error) => {
      const state = await page.evaluate(() => ({
        focus: document.activeElement?.id,
        panes: ["left", "right"].map((side) => ({
          path: document.getElementById(side + "-path")?.dataset.path,
          selected: document.querySelector(`#${side}-files [data-current="true"]`)?.getAttribute("data-tooltip"),
        })),
        message: document.querySelector(".statusbar")?.textContent,
        dialogs: [...document.querySelectorAll("dialog[open]")].map((dialog) => dialog.textContent.slice(0, 160)),
      }));
      throw new Error(`Could not reveal ${selected ?? path}. ${JSON.stringify(state)}`, { cause: error });
    });
    const initialSide = await (await verify(null, directory, text)).jsonValue();
    const otherSide = initialSide === "left" ? "right" : "left";
    await page.keyboard.press("Tab");
    await page.waitForFunction((side) => document.activeElement?.id === side + "-files", otherSide);
    await reveal(join(directory, zip));
    await verify(otherSide, directory, zip);
    await reveal(childFolder);
    await verify(otherSide, childFolder, null);
    assert.equal(await page.locator(".document-tab-surface").count(), 0);
    console.log("Verified installed shell navigation with spaces and Unicode in both the startup and running window.");
  } finally {
    await connection?.close().catch(() => {});
    if (primary.exitCode === null) await close(primary);
  }
}

async function verifyDebianShellFiles(packageName) {
  const query = spawnSync("dpkg-query", ["-L", packageName], { encoding: "utf8" });
  assert.equal(query.status, 0, query.stderr);
  const files = query.stdout.split("\n");
  const desktop = files.find((file) => file.startsWith("/usr/share/applications/") && file.endsWith(".desktop"));
  const launcher = "/usr/share/nautilus-python/extensions/dirlume.py";
  assert.ok(desktop && files.includes(launcher));
  const entry = await readFile(desktop, "utf8");
  assert.match(entry, /^Exec=.*dirlume --reveal-path %f$/m);
  assert.match(entry, /^MimeType=text\/plain;application\/zip;$/m);
  assert.match(await readFile(launcher, "utf8"), /Nautilus\.MenuProvider/);
  return [desktop, launcher];
}

const originalWindowsChoices = windows ? windowsDefaultChoices() : undefined;

function run(file, args, options = {}) {
  const result = spawnSync(file, args, { stdio: "inherit", ...options });
  if (result.status !== 0) throw result.error ?? new Error(`${basename(file)} exited with ${result.status}.`);
}

async function build(version, publicKey, privateKey) {
  await writeFile(configFile, JSON.stringify({
    productName: product, identifier, version,
    ...(windows ? { app: { windows: [{ label: "main", title: product, dataDirectory: webview }] } } : {}),
    bundle: { createUpdaterArtifacts: true },
    plugins: { updater: { pubkey: publicKey, requireSignedVersion: true, windows: { installMode: "quiet" } } },
  }));
  const highlights = join(work, `highlights-${version}.json`);
  await writeFile(highlights, version === nextVersion ? JSON.stringify(releaseArchive) : "null");
  run(process.execPath, [cli, "build", "--ci", "--bundles", testDebian ? "appimage,deb" : bundle, "--features", "ui-automation", "--config", configFile, "--", "--locked"], {
    env: {
      ...process.env, CARGO_TARGET_DIR: cargoTarget,
      TAURI_SIGNING_PRIVATE_KEY: privateKey, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "",
      DIRLUME_UPDATER_HIGHLIGHTS_FIXTURE: highlights,
    },
  });
  const output = join(cargoTarget, "release", "bundle", bundle === "app" ? "macos" : bundle);
  const assets = (await readdir(output)).filter((name) => name.startsWith(product) && name.endsWith(extension) &&
    (bundle === "app" || name.includes(`_${version}_`)));
  assert.equal(assets.length, 1, `Expected one ${target} updater package for ${version}.`);
  const source = join(output, assets[0]);
  const path = join(work, `update-${version}${extension}`);
  await copyFile(source, path);
  const signature = (await readFile(`${source}.sig`, "utf8")).trim();
  if (!windows) {
    let debian;
    if (testDebian) {
      const directory = join(cargoTarget, "release", "bundle", "deb");
      const packages = (await readdir(directory)).filter((name) => name.startsWith(product) && name.includes(`_${version}_`) && name.endsWith(".deb"));
      assert.equal(packages.length, 1, `Expected one Debian package for ${version}.`);
      debian = join(work, `Dirlume-${version}-build.1-linux-x64.deb`);
      await copyFile(join(directory, packages[0]), debian);
    }
    return { path, signature, debian };
  }
  const directory = join(work, `portable-${version}`);
  const executable = join(directory, "Dirlume.exe");
  const zip = join(work, `portable-${version}.zip`);
  await mkdir(directory);
  await copyFile(join(cargoTarget, "release", "dirlume.exe"), executable);
  await writeFile(join(directory, ".dirlume-portable"), "");
  await writeFile(join(directory, "LICENSE"), version);
  run("tar", ["--format", "zip", "-cf", zip, "Dirlume.exe", ".dirlume-portable", "LICENSE"], { cwd: directory });
  run(process.execPath, [cli, "signer", "sign", "--app-version", version, zip], {
    env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY: privateKey, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: "" },
  });
  return { path, signature, portable: { directory, executable, path: zip, signature: (await readFile(zip + ".sig", "utf8")).trim() } };
}

function startApp(executable) {
  const env = { ...process.env };
  if (linux) {
    env.APPIMAGE_EXTRACT_AND_RUN = "1";
    env.WEBKIT_DISABLE_COMPOSITING_MODE = "1";
  }
  return spawn(executable, ["--updater-fixture", fixtureFile], { env, stdio: "inherit", windowsHide: true });
}

async function startMacPainter() {
  macPainter = spawn(macInput, [], { stdio: ["ignore", "pipe", "inherit"] });
  const [output] = await Promise.race([
    once(macPainter.stdout, "data"),
    once(macPainter, "exit").then(([code]) => { throw new Error(`The macOS screen color fixture stopped (${code}).`); }),
    delay(10000).then(() => { throw new Error("The macOS screen color fixture did not open."); }),
  ]);
  assert.match(String(output), /ready/);
}

async function reportedVersion() {
  const inputs = new Set();
  let previousScreenInput;
  let nextScreenInput = 0;
  let screenInputAttempts = 0;
  for (let attempt = 0; attempt < 180; attempt++) {
    try {
      const result = JSON.parse(await readFile(resultFile, "utf8"));
      assert.equal(result.error, null);
      return result.version;
    } catch (error) {
      if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    }
    const phase = await readFile(phaseFile, "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return "";
    });
    for (const action of ["an in-place document update", "a replaced document"]) {
      if (!phase.endsWith(action) || inputs.has(action)) continue;
      inputs.add(action);
      if (action === "an in-place document update") await writeFile(documentFile, "Edited in place");
      else {
        const replacement = join(work, "document-replacement.tmp");
        await writeFile(replacement, "Replaced file");
        await rename(replacement, documentFile);
      }
    }
    if (macInput) {
      const input = phase.endsWith("the native screen color cancellation") ? "escape" :
        phase.endsWith("the external screen color") ? "click" : undefined;
      if (input !== previousScreenInput) {
        previousScreenInput = input;
        nextScreenInput = Date.now() + 600;
        screenInputAttempts = 0;
      }
      // The WebView records the checkpoint before AppKit accepts input.
      if (input && Date.now() >= nextScreenInput) {
        // Hosted runners can accept injected mouse input at either event tap.
        const action = input === "click" && screenInputAttempts % 2 === 1 ? "click-session" : input;
        run(macInput, [action]);
        screenInputAttempts++;
        nextScreenInput = Date.now() + 2000;
      }
    }
    await delay(500);
  }
  const phase = await readFile(phaseFile, "utf8").catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return "The fixture did not load.";
  });
  throw new Error(`The installed app did not report an updater result. Last checkpoint: ${phase}`);
}

try {
  run(process.execPath, [cli, "signer", "generate", "--ci", "--write-keys", keyFile], { stdio: "ignore" });
  const publicKey = (await readFile(`${keyFile}.pub`, "utf8")).trim();
  const privateKey = (await readFile(keyFile, "utf8")).trim();
  const before = await build(installedVersion, publicKey, privateKey);
  const after = await build(nextVersion, publicKey, privateKey);

  let executable;
  if (windows) {
    run(before.path, ["/S", `/D=${install}`], { windowsVerbatimArguments: true, windowsHide: true });
    executable = join(install, "dirlume.exe");
    assertWindowsShellRegistration(executable, true);
    assert.deepEqual(windowsDefaultChoices(), originalWindowsChoices);
  } else if (linux) {
    executable = join(install, "dirlume.AppImage");
    await copyFile(before.path, executable);
    await chmod(executable, 0o755);
  } else {
    run("tar", ["-xzf", before.path, "-C", install]);
    executable = join(install, `${product}.app`, "Contents", "MacOS", "dirlume");
  }
  assert.ok((await stat(executable)).isFile());
  if (process.platform === "darwin" && process.env.CI === "true") {
    const helper = join(work, "screen-color-fixture");
    run("swiftc", ["scripts/screen-color-macos.swift", "-o", helper]);
    const access = spawnSync(helper, ["preflight"], { stdio: "inherit" });
    if (access.status === 0) {
      macInput = helper;
    } else if (access.status === 78) {
      console.log("The macOS runner does not permit interactive input for the external color fixture.");
    } else {
      throw access.error ?? new Error("The macOS input preflight failed.");
    }
  }

  let bytes = await readFile(after.path);
  let reject = true;
  let downloads = 0;
  server = createServer((request, response) => {
    if (request.method !== "GET" || request.url !== "/package") {
      response.writeHead(404).end();
      return;
    }
    downloads++;
    response.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": bytes.length + Number(reject) });
    response.end(reject ? Buffer.concat([bytes, Buffer.from([0])]) : bytes);
  });
  await new Promise((ready, failed) => {
    server.once("error", failed);
    server.listen(0, "127.0.0.1", ready);
  });
  const url = `http://127.0.0.1:${server.address().port}/package`;
  async function exercise(executable, target, signature, { tampered = false, replacementFailure = false } = {}) {
    reject = tampered;
    const metadata = { version: nextVersion, ...(!tampered ? { notes: nextNotes, releaseHistory: releaseArchive } : {}),
      platforms: { [target]: { url, signature } } };
    const previousDownloads = downloads;
    await rm(phaseFile, { force: true });
    await writeFile(documentFile, "Document mode fixture");
    await writeFile(fixtureFile, JSON.stringify({
      result: resultFile, phase: phaseFile, expected: nextVersion, reject, metadata,
      expected_history: tampered ? [] : history,
      replacement_failure: replacementFailure,
      check_clipboard: process.env.CI === "true" && !target.endsWith("-portable"),
      check_screen_color: !!macInput,
    }));
    // Keep the painter behind the sampler without opening another window during sampling.
    if (macInput && !tampered && !replacementFailure && !macPainter) await startMacPainter();
    child = startApp(executable);
    const version = await Promise.race([
      reportedVersion(),
      new Promise((_, failed) => child.once("error", failed)),
    ]);
    assert.equal(version, reject || replacementFailure ? installedVersion : nextVersion);
    assert.ok(downloads > previousDownloads, "Dirlume did not download the test package.");
    await rm(resultFile);
    if (child.exitCode === null) await Promise.race([new Promise((ready) => child.once("exit", ready)), delay(5000)]);
    console.log(reject ? `Rejected a modified ${target} package.` : replacementFailure
      ? `Restored ${installedVersion} after a replacement failure on ${target}.`
      : `Installed ${nextVersion} over ${installedVersion} and restored saved pane settings on ${target}.`);
    if (macInput && !reject) console.log("Verified macOS screen color sampling from another app and Escape cancellation.");
  }
  async function checkLaunch(executable, extra, expected) {
    const previousDownloads = downloads;
    await rm(phaseFile, { force: true });
    await writeFile(fixtureFile, JSON.stringify({
      result: resultFile, phase: phaseFile, expected: nextVersion, reject: false,
      metadata: { version: nextVersion, notes: nextNotes, releaseHistory: releaseArchive },
      expected_history: history,
      ...extra,
    }));
    child = startApp(executable);
    const version = await Promise.race([reportedVersion(), new Promise((_, failed) => child.once("error", failed))]);
    assert.equal(version, expected);
    assert.equal(downloads, previousDownloads, "Opening release notes must not download a package.");
    await rm(resultFile);
    if (child.exitCode === null) await Promise.race([once(child, "exit"), delay(5000)]);
  }
  await exercise(executable, target, after.signature, { tampered: true });
  await exercise(executable, target, after.signature);
  if (windows) {
    assertWindowsShellRegistration(executable, true);
    assert.deepEqual(windowsDefaultChoices(), originalWindowsChoices);
  }
  await checkLaunch(executable, { restart_check: true }, nextVersion);

  if (windows) {
    const elevated = spawnSync("powershell.exe", ["-NoProfile", "-Command",
      "([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)"], { encoding: "utf8", windowsHide: true });
    assert.equal(elevated.status, 0, elevated.stderr);
    if (elevated.stdout.trim() === "False") await verifyWindowsShellNavigation(executable);
    const portableTarget = target + "-portable";
    const first = before.portable.directory;
    bytes = await readFile(after.portable.path);
    const settings = "dirlume-settings.json";
    const portablePreferences = async (directory) => JSON.parse(await readFile(join(directory, settings), "utf8"));
    await exercise(before.portable.executable, portableTarget, after.portable.signature, { tampered: true });
    const previous = await portablePreferences(first);
    assert.equal(previous.viewFontSizes.left, 23);
    assert.equal(await readFile(join(first, "LICENSE"), "utf8"), installedVersion);

    const moved = join(work, "relocated-portable");
    await mkdir(moved);
    for (const name of ["Dirlume.exe", ".dirlume-portable", settings]) await copyFile(join(first, name), join(moved, name));
    const relocated = { ...previous, terminalResizeRows: 4 };
    await writeFile(join(moved, settings), JSON.stringify(relocated));
    await mkdir(join(moved, "LICENSE"));
    const portableExecutable = join(moved, "Dirlume.exe");
    await exercise(portableExecutable, portableTarget, after.portable.signature, { replacementFailure: true });
    const restored = await portablePreferences(moved);
    // Starting the previous build can populate defaults in a sparse settings file.
    for (const [key, value] of Object.entries(relocated)) assert.deepEqual(restored[key], value, key);
    await rmdir(join(moved, "LICENSE"));
    await exercise(portableExecutable, portableTarget, after.portable.signature);
    await checkLaunch(portableExecutable, { restart_check: true }, nextVersion);
    const another = join(work, "second-updated-portable");
    await mkdir(another);
    for (const name of ["Dirlume.exe", ".dirlume-portable", settings]) await copyFile(join(moved, name), join(another, name));
    const independentCopy = join(another, "Dirlume.exe");
    await checkLaunch(independentCopy, { offline_launch: true, expected_history: [] }, nextVersion);
    console.log("Verified that a separate Windows Portable copy shows its own offline release highlights.");
    assert.equal(await readFile(join(moved, "LICENSE"), "utf8"), nextVersion);
    assert.equal((await portablePreferences(moved)).mainMenuAlignment, "right");
    assert.equal((await portablePreferences(moved)).terminalResizeRows, 4);
    assert.deepEqual(await portablePreferences(first), previous);
    assert.equal(await readFile(join(first, "LICENSE"), "utf8"), installedVersion);
  }
  if (testDebian) {
    const installDebian = (path) => run("sudo", ["apt-get", "-o", "Acquire::Retries=3", "install", "-y", "--no-install-recommends", path]);
    const packageName = spawnSync("dpkg-deb", ["--field", before.debian, "Package"], { encoding: "utf8" });
    assert.equal(packageName.status, 0, packageName.stderr);
    assert.equal(packageName.stdout.trim(), "dirlume-updater-smoke");
    debianPackage = packageName.stdout.trim();
    installDebian(before.debian);
    debianShellFiles = await verifyDebianShellFiles(debianPackage);
    const executable = "/usr/bin/dirlume";
    const debianUrl = `https://github.com/agrynco/dirlume/releases/download/v${nextVersion}/${basename(after.debian)}`;
    await checkLaunch(executable, { debian_url: debianUrl }, installedVersion);
    installDebian(after.debian);
    assert.deepEqual(await verifyDebianShellFiles(debianPackage), debianShellFiles);
    await checkLaunch(executable, { debian_url: debianUrl }, nextVersion);
    await checkLaunch(executable, { debian_url: debianUrl, restart_check: true }, nextVersion);
    console.log("Verified the manual Debian upgrade, offline highlights, and acknowledgment across restarts.");
  }
} finally {
  child?.kill();
  if (debianPackage) {
    run("sudo", ["dpkg", "--remove", debianPackage]);
    for (const path of debianShellFiles) await assert.rejects(stat(path), { code: "ENOENT" });
  }
  if (macPainter?.exitCode === null && macPainter.pid) {
    const stopped = once(macPainter, "exit");
    macPainter.kill();
    await stopped;
  }
  server?.close();
  const resolvedWork = await realpath(work);
  assert.equal(dirname(resolvedWork), scratch);
  assert.ok(basename(resolvedWork).startsWith("dirlume-updater-"));
  if (windows) {
    const uninstaller = join(resolvedWork, "installed", "uninstall.exe");
    const installed = await stat(uninstaller).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (installed?.isFile()) {
      run(uninstaller, ["/S", `_?=${dirname(uninstaller)}`], { windowsHide: true, windowsVerbatimArguments: true });
      assertWindowsShellRegistration(join(resolvedWork, "installed", "dirlume.exe"), false);
      assert.deepEqual(windowsDefaultChoices(), originalWindowsChoices);
    }
  }
  await rm(resolvedWork, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
}
