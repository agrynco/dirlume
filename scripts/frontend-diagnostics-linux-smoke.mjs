import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, rm } from "node:fs/promises";
import { SourceMap } from "node:module";
import { join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { close, fixture, port } from "./server-smoke.mjs";

const binary = resolve(process.argv[2] ?? "src-tauri/target/release/dirlume");
const root = await fixture("frontend-diagnostics-linux-");
const log = join(root, "data", "io.github.agrynco.dirlume", "logs", "diagnostics.jsonl");
await mkdir(join(root, "data"));
await mkdir(join(root, "config"));
await mkdir(join(root, "cache"));
const endpoint = `http://127.0.0.1:${await port()}`;
const driver = spawn("WebKitWebDriver", [`--port=${new URL(endpoint).port}`], {
  stdio: ["ignore", "ignore", "pipe"],
  env: {
    ...process.env, TAURI_WEBVIEW_AUTOMATION: "true", GDK_BACKEND: "x11",
    // WebKit's GPU subprocess can write this cache during driver teardown.
    MESA_SHADER_CACHE_DISABLE: "true",
    DIRLUME_TEST_SKIP_UPDATE_CHECK: "1", XDG_DATA_HOME: join(root, "data"),
    XDG_CONFIG_HOME: join(root, "config"), XDG_CACHE_HOME: join(root, "cache"),
  },
});
let driverError = "";
driver.stderr.on("data", (data) => { driverError = (driverError + data).slice(-2000); });
driver.on("error", (error) => { driverError = String(error); });
let session;

async function command(path, payload, method = payload ? "POST" : "GET", timeout = 10000) {
  const response = await fetch(endpoint + path, { method, signal: AbortSignal.timeout(timeout),
    ...(payload ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) } : {}),
  });
  const { value } = await response.json();
  if (!response.ok) throw new Error(`${method} ${path}: ${value.message}`);
  return value;
}

async function waitFor(check, description) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await check();
    if (result) return result;
    await setTimeout(150);
  }
  throw new Error(`Timed out waiting for ${description}. ${driverError}`);
}

try {
  await waitFor(() => command("/status").then((state) => state.ready).catch(() => false), "WebKitWebDriver");
  session = (await command("/session", { capabilities: { alwaysMatch: {
    "webkitgtk:browserOptions": { binary },
  } } }, "POST", 45000)).sessionId;
  const evaluate = (callback, ...args) => command(`/session/${session}/execute/sync`, {
    script: `return (${callback})(...arguments);`, args,
  });
  const asset = await waitFor(() => evaluate(() => {
    const script = document.querySelector('script[type="module"][src]');
    if (document.getElementById("left-files")?.getAttribute("aria-busy") === "false" && script) {
      return new URL(script.src).pathname.split("/").at(-1);
    }
  }), "the native Dirlume window");
  assert.match(asset, /^index-[\w-]{8}\.js$/);
  const map = new SourceMap(JSON.parse(await readFile(`src-tauri/target/frontend-sourcemaps/${asset}.map`, "utf8")));
  const column = 24;
  const line = map.payload.mappings.split(";", 512).findIndex((_, i) => /\/src\//.test(map.findOrigin(i + 1, column).fileName ?? "")) + 1;
  assert.ok(line, "The asset coordinates resolve to Dirlume source in the build's source map.");
  const secret = "fixture-private-credential-and-document";
  await evaluate(({ secret, line, column }) => {
    const filename = document.querySelector('script[type="module"][src]').src;
    const one = new TypeError(`Cannot read properties of undefined (reading '${secret}')`);
    one.stack = `fixture@${filename}:${line}:${column}\nforeign@${filename}?token=${secret}#private-fragment:1:1`;
    window.dispatchEvent(new ErrorEvent("error", { error: one, filename, lineno: line, colno: column }));
    window.dispatchEvent(new ErrorEvent("error", { error: one }));
    const two = new TypeError(`Cannot read properties of null (reading '${secret}')`);
    two.stack = "";
    window.dispatchEvent(new ErrorEvent("error", { error: two }));
  }, { secret, line, column });

  const raw = await waitFor(async () => {
    const text = await readFile(log, "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return "";
    });
    return text.includes("Cannot read a property of null.") && text.includes("Cannot read a property of undefined.") && text;
  }, "the native JSONL records");
  assert.ok(!raw.includes(secret));
  const rows = raw.trim().split("\n").map((line) => JSON.parse(line)).filter(({ code }) => code === "type_error");
  assert.equal(rows.length, 2);
  const expected = { asset, line, column };
  const located = rows.find(({ frontend }) => frontend.source).frontend;
  assert.equal(located.platform, "linux");
  assert.deepEqual(located.source, expected);
  assert.deepEqual(located.frames, [expected]);
  assert.equal(rows.find(({ frontend }) => frontend.source === null).frontend.exception.message, "Cannot read a property of null.");

  const click = (role, label) => waitFor(() => evaluate(({ role, label }) => {
    const selector = role === "button" ? "button" : `[role=${role}]`;
    const item = [...document.querySelectorAll(selector)].find((element) => element.textContent.trim() === label && element.checkVisibility());
    if (!item) return false;
    item.click();
    return true;
  }, { role, label }), label);
  await click("menuitem", "Help");
  await click("menuitem", "Open error log");
  await waitFor(() => evaluate(() => {
    const entries = [...document.querySelectorAll(".diagnostic-entry")].filter((entry) => entry.querySelector(".diagnostic-code")?.textContent === "type_error");
    if (entries.length !== 2) return false;
    for (const entry of entries) entry.open = true;
    return entries.every((entry) => entry.textContent.includes("Cannot read a property of") && entry.textContent.includes("Recent actions"));
  }), "the expanded native Entries view");
  await click("tab", "Source");
  await waitFor(() => evaluate(() => document.querySelector(".cm-content")?.textContent.includes("Cannot read a property of null.") &&
    document.querySelector(".cm-content")?.textContent.includes("Cannot read a property of undefined.")), "the native Source view");
  console.log(`Verified two packaged Ubuntu JavaScript errors in JSONL, Entries, and Source. ${asset}:${line}:${column} maps to ${map.findOrigin(line, column).fileName}.`);
} finally {
  try {
    if (session) await command(`/session/${session}`, undefined, "DELETE").catch(() => {});
    await close(driver);
  } finally {
    // A WebKit subprocess can inherit this pipe and outlive the driver.
    driver.stderr.destroy();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
