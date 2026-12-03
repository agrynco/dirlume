import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout } from "node:timers/promises";
import { chromium } from "playwright-core";
import { close, fixture, port } from "./server-smoke.mjs";

const windows = process.platform === "win32";
const binaries = resolve(process.env.DIRLUME_MCP_BIN_DIR ?? "src-tauri/target/debug");
const root = await fixture("mcp-cli-");
const children = [];
const browsers = [];
const env = {
  ...process.env,
  XDG_DATA_HOME: join(root, "data"),
  XDG_CONFIG_HOME: join(root, "config"),
  DIRLUME_TEST_MCP_INSTANCES: join(root, "instances"),
  DIRLUME_TEST_SKIP_UPDATE_CHECK: "1",
  DIRLUME_TEST_HIGHLIGHTS_DIR: join(root, "highlights"),
};

function start(program, args, environment) {
  const child = spawn(join(binaries, windows ? program + ".exe" : program), args, { env: environment, windowsHide: true });
  children.push(child);
  return child;
}

function client(environment = env, program = "dirlume-mcp", args = []) {
  const child = start(program, args, environment);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  child.stdin.on("error", () => {});
  let nextId = 0;
  const write = (request) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...request }) + "\n");
  async function rpc(method, params) {
    const id = ++nextId;
    write({ id, method, params });
    const entry = await Promise.race([lines.next(), setTimeout(50_000, null, { ref: false })]);
    assert.ok(entry && !entry.done, stderr || "The MCP CLI did not return a response.");
    const response = JSON.parse(entry.value);
    assert.equal(response.id, id);
    assert.equal(response.error, undefined, response.error?.message);
    return response.result;
  }
  return {
    child,
    rpc,
    stderr: () => stderr,
    async initialize() {
      const info = await rpc("initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "Dirlume CLI smoke", version: "1" },
      });
      assert.equal(info.serverInfo.name, "dirlume");
      write({ method: "notifications/initialized" });
    },
    async workspace() {
      const result = await rpc("tools/call", { name: "workspace", arguments: {} });
      assert.ok(!result.isError, result.content[0].text);
      return JSON.parse(result.content[0].text);
    },
  };
}

async function desktopEnvironment(name) {
  if (!windows) return env;
  return {
    ...env,
    DIRLUME_CDP_PORT: String(await port()),
    WEBVIEW2_USER_DATA_FOLDER: join(root, name, "webview"),
  };
}

async function windowFor(environment, pid) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (!windows) {
      assert.ok(pid, "The X11 window search requires a process ID.");
      try {
        return execFileSync("xdotool", ["search", "--onlyvisible", "--pid", String(pid)], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        }).trim().split(/\s+/)[0];
      } catch {
        await setTimeout(150);
        continue;
      }
    }
    const browser = await chromium.connectOverCDP(
      "http://127.0.0.1:" + environment.DIRLUME_CDP_PORT, { timeout: 800 },
    ).catch(() => null);
    if (browser) {
      browsers.push(browser);
      const context = browser.contexts()[0];
      const page = context.pages()[0] ?? await context.waitForEvent("page", { timeout: 8000 });
      await page.getByRole("heading", { name: "Dirlume" }).waitFor({ timeout: 8000 });
      return page;
    }
    await setTimeout(150);
  }
  throw new Error("The Dirlume window did not open.");
}

async function openDesktop(name) {
  const folder = join(root, name);
  await mkdir(folder);
  const environment = await desktopEnvironment(name);
  const location = Buffer.from(folder).toString("base64url");
  const child = start("dirlume", ["--open-folder=" + location], environment);
  return { child, folder, page: await windowFor(environment, child.pid) };
}

async function focus({ child, page }) {
  if (!windows) {
    execFileSync("xdotool", ["windowactivate", "--sync", page], { timeout: 5000 });
    return;
  }
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "(New-Object -ComObject WScript.Shell).AppActivate(" + child.pid + ")"], { windowsHide: true });
  await page.bringToFront();
  await page.evaluate(() => globalThis.__TAURI_INTERNALS__.invoke("plugin:window|set_focus", { label: "main" }));
  await page.waitForFunction(() => globalThis.__TAURI_INTERNALS__.invoke("plugin:window|is_focused", { label: "main" }), { timeout: 5000 });
}

async function closeWindow(page) {
  if (!windows) {
    execFileSync("xdotool", ["windowkill", page], { timeout: 5000 });
    return;
  }
  await page.evaluate(() => globalThis.__TAURI_INTERNALS__.invoke("plugin:window|close", { label: "main" })).catch(() => {});
}

let coldWindow;
let coldPid;
try {
  // The app flag also provides stdio for portable packages.
  const cold = await desktopEnvironment("cold");
  const firstClient = client(cold, "dirlume", ["--mcp"]);
  await firstClient.initialize();
  if (windows) {
    coldWindow = await windowFor(cold);
  } else {
    const pid = firstClient.child.pid;
    const launched = (await readFile("/proc/" + pid + "/task/" + pid + "/children", "utf8")).trim();
    assert.match(launched, /^\d+$/, "The MCP CLI should launch one Dirlume process.");
    coldPid = Number(launched);
  }
  assert.ok((await firstClient.rpc("tools/list")).tools.some(({ name }) => name === "workspace"));
  assert.ok((await firstClient.workspace()).panes.left.path);
  const coldExit = once(firstClient.child, "exit");
  if (windows) await closeWindow(coldWindow);
  else process.kill(coldPid, "SIGTERM");
  assert.deepEqual(await coldExit, [1, null]);
  coldWindow = undefined;
  coldPid = undefined;

  const first = await openDesktop("first");
  const second = await openDesktop("second");
  const original = join(first.folder, "untouched.txt");
  await writeFile(original, "Keep this file");
  await focus(first);
  const pinned = client();
  await pinned.initialize();
  assert.equal((await pinned.workspace()).panes.left.path, first.folder);

  await focus(second);
  assert.equal((await pinned.workspace()).panes.left.path, first.folder);
  const fresh = client();
  await fresh.initialize();
  assert.equal((await fresh.workspace()).panes.left.path, second.folder);

  if (windows) {
    const pending = pinned.rpc("tools/call", {
      name: "rename_item",
      arguments: { side: "left", name: "untouched.txt", newName: "renamed.txt" },
    });
    const approval = first.page.getByRole("dialog", { name: "Confirm MCP request" });
    await approval.waitFor({ timeout: 8000 });
    assert.equal(await second.page.getByRole("dialog", { name: "Confirm MCP request" }).count(), 0);
    await approval.getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal((await pending).isError, true);
    assert.equal(await readFile(original, "utf8"), "Keep this file");
  }

  const pinnedExit = once(pinned.child, "exit");
  await closeWindow(first.page);
  assert.deepEqual(await pinnedExit, [1, null]);
  assert.match(pinned.stderr(), /selected Dirlume instance disconnected/);
  assert.equal((await fresh.workspace()).panes.left.path, second.folder);
  console.log("Verified MCP CLI cold start, workspace selection, session pinning, and disconnect.");
} finally {
  if (coldWindow && !coldWindow.isClosed()) await closeWindow(coldWindow).catch(() => {});
  if (coldPid) {
    try { process.kill(coldPid, "SIGTERM"); } catch {}
  }
  for (const child of children.reverse()) await close(child);
  for (const browser of browsers) await browser.close().catch(() => {});
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
