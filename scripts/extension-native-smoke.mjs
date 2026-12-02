import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { chromium } from "playwright-core";
import { openSourcePicker, openSourceSubmenu, selectSourceRow } from "./pane-source-smoke-helpers.mjs";
import { close, port } from "./server-smoke.mjs";
import { checkToolTitlebar } from "./tool-window-smoke.mjs";

const temporary = await mkdtemp(join(tmpdir(), "dirlume-extension-smoke-"));
let desktop;
let browser;
try {
  const extensions = join(temporary, "extensions");
  const installed = join(extensions, "example");
  const helpPath = "help/en.md";
  const executable = "fixture.exe";
  const compiled = join(temporary, executable);
  await mkdir(join(installed, "help"), { recursive: true });
  await writeFile(join(installed, helpPath), "# Native extension\n\nHelp from the signed package.");
  execFileSync("rustc", ["--edition=2021", "src-tauri/tests/fixtures/extension_worker.rs", "-o", compiled], { stdio: "inherit" });
  await copyFile(compiled, join(installed, executable));
  const key = generateKeyPairSync("ed25519");
  const publicKey = Buffer.from(key.publicKey.export({ format: "jwk" }).x, "base64url").toString("base64");
  const payloads = Object.fromEntries(await Promise.all([executable, helpPath].map(async (path) => [
    path, createHash("sha256").update(await readFile(join(installed, path))).digest("hex"),
  ])));
  const manifest = Buffer.from(JSON.stringify({ id: "example", name: "Example extension", version: "1.0.0",
    os: "windows", arch: process.arch === "arm64" ? "aarch64" : "x86_64", protocolVersions: [1], executable, payloads,
    sources: [{ id: "source", name: "Example source", help: "overview" }],
    viewers: [{ id: "record", name: "Record", source: "source", mimeType: "text/x-dirlume-fixture", help: "overview" }],
    help: [{ id: "overview", title: "Native overview", documents: { en: helpPath } }],
  }));
  await writeFile(join(installed, "manifest.json"), manifest);
  await writeFile(join(installed, "manifest.sig"), sign(null, manifest, key.privateKey));
  execFileSync("cargo", ["build", "--locked", "--features", "server,ui-automation,tauri/custom-protocol",
    "--manifest-path", "src-tauri/Cargo.toml", "--bin", "dirlume"], {
    stdio: "inherit", env: { ...process.env, DIRLUME_EXTENSION_TEST_PUBLIC_KEY: publicKey },
  });
  const debugPort = await port();
  const testDesktop = join(temporary, "Dirlume.exe");
  await copyFile(resolve("src-tauri/target/debug/dirlume.exe"), testDesktop);
  desktop = spawn(testDesktop, [], {
    windowsHide: true, env: { ...process.env, DIRLUME_CDP_PORT: String(debugPort), DIRLUME_TEST_SKIP_UPDATE_CHECK: "1",
      DIRLUME_EXTENSION_TEST_DIR: extensions, WEBVIEW2_USER_DATA_FOLDER: join(temporary, "webview"),
      DIRLUME_TEST_HIGHLIGHTS_DIR: join(temporary, "highlights"), DIRLUME_TEST_DIAGNOSTICS_DIR: join(temporary, "diagnostics") },
  });
  let startupError = "";
  desktop.on("error", (error) => { startupError = error.message; });
  desktop.stderr.on("data", (chunk) => { startupError = (startupError + chunk).slice(-2000); });
  for (let attempt = 0; !browser; attempt++) {
    if (attempt === 100 || desktop.exitCode !== null) throw new Error(`The extension test desktop did not start. ${startupError}`);
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`, { timeout: 1000 }); }
    catch { await setTimeout(250); }
  }
  const context = browser.contexts()[0];
  const main = context.pages()[0] ?? await context.waitForEvent("page");
  main.setDefaultTimeout(10_000);
  await main.locator("#left-files").waitFor();
  const fallbackHelp = await main.evaluate(() => window.__TAURI_INTERNALS__.invoke("read_extension_help", {
    plugin: "example", topic: "overview", language: "uk",
  }));
  assert.match(fallbackHelp, /Help from the signed package/);
  const menu = await openSourceSubmenu(await openSourcePicker(main, "left"), "Extensions");
  await selectSourceRow(menu, "Example source");
  const row = main.locator('#left-files [data-tooltip="sample.txt"]');
  const [viewer] = await Promise.all([context.waitForEvent("page", { timeout: 15_000 }), row.dblclick()]);
  viewer.setDefaultTimeout(8_000);
  await viewer.getByRole("heading", { name: "Fixture record", exact: true }).waitFor();
  assert.equal(await viewer.title(), "Fixture record");
  await checkToolTitlebar(viewer, "Fixture record");
  assert.equal(await viewer.getByText("From the worker", { exact: true }).evaluate((node) => node.tagName), "STRONG");
  await viewer.getByRole("button", { name: "View Sample attachment", exact: true }).press("F1");
  await viewer.getByRole("dialog", { name: "Help", exact: true }).getByText("Help from the signed package.", { exact: true }).waitFor();
  await viewer.keyboard.press("Escape");
  await viewer.getByRole("button", { name: "View Sample attachment", exact: true }).click();
  await main.getByText("sample", { exact: true }).waitFor();
  await viewer.close();
  await main.keyboard.press("F10");
  await row.click();
  const destination = join(temporary, "copied-files");
  await mkdir(destination);
  await main.locator("#left-files").press("F5");
  const copy = main.getByRole("dialog", { name: /^(Copy|Download)$/ });
  await copy.getByRole("combobox", { name: "Destination", exact: true }).fill(destination);
  await copy.getByRole("button", { name: /^(Copy|Download)$/ }).click();
  await main.locator("dialog[open]").waitFor({ state: "hidden" });
  assert.equal(await readFile(join(destination, "sample.txt"), "utf8"), "sample");
  console.log("Verified installed signed package, native extension window, Help language fallback, Viewer link, and local file copy.");
} finally {
  await browser?.close().catch(() => {});
  if (desktop) await close(desktop);
  const target = await realpath(temporary);
  assert.equal(dirname(target), await realpath(tmpdir()));
  assert.ok(basename(target).startsWith("dirlume-extension-smoke-"));
  await rm(target, { recursive: true, force: true, maxRetries: 3 });
}
