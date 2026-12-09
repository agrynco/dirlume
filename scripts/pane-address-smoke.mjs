import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

export async function editPaneAddress(page, side = "left") {
  await page.waitForFunction((side) => document.getElementById(side + "-path")?.dataset.path &&
    document.getElementById(side + "-files")?.getAttribute("aria-busy") === "false", side);
  // Navigation can queue pane focus after the path and rows are ready.
  await page.evaluate(() => new Promise((ready) => requestAnimationFrame(() => requestAnimationFrame(ready))));
  const address = page.locator("#" + side + "-address");
  if (!await address.isVisible()) {
    if (!await page.evaluate(() => document.hasFocus())) {
      await page.evaluate(() => window.__TAURI_INTERNALS__.invoke("plugin:window|set_focus", { label: "main" }));
    }
    const files = page.locator("#" + side + "-files");
    await files.dispatchEvent("pointerdown", { button: 0, pointerType: "mouse", isPrimary: true });
    await files.focus();
    await page.waitForFunction((side) => document.activeElement?.id === side + "-files" &&
      document.getElementById(side + "-pane")?.classList.contains("active"), side);
    const mac = await page.evaluate(() => /Macintosh/.test(navigator.userAgent));
    // Chromium on macOS may take Command+Shift+L for its own address bar.
    if (mac) await files.dispatchEvent("keydown", { key: "l", code: "KeyL", metaKey: true, shiftKey: true, bubbles: true, cancelable: true });
    else await page.keyboard.press("Control+Shift+l");
    await address.waitFor();
  }
  return address;
}

export async function clickBreadcrumbAncestor(breadcrumbs, name) {
  await breadcrumbs.evaluate(() => new Promise((ready) => requestAnimationFrame(() => requestAnimationFrame(ready))));
  const visible = breadcrumbs.locator(".address-crumbs").getByRole("button", { name, exact: true });
  if (await visible.isVisible()) {
    try {
      await visible.click({ timeout: 1000 });
      return;
    } catch (error) {
      if (error.name !== "TimeoutError" || await visible.isVisible()) throw error;
      // The resize observer can move a breadcrumb into overflow during Playwright's click checks.
    }
  }
  const previous = await breadcrumbs.locator(".address-forward button").evaluateAll(
    (buttons, name) => buttons.some((button) => button.textContent === name), name,
  );
  await breadcrumbs.getByRole("button", { name: previous ? "Show previous path" : "Show parent folders", exact: true }).click();
  await breadcrumbs.locator(previous ? ".address-previous" : ".address-parents").getByRole("button", { name, exact: true }).click();
}

export async function checkAddressFocusLoss(page, side, path, name, parentName) {
  const pane = page.locator(`#${side}-pane`);
  const field = pane.getByRole("combobox", { name: side + " path", exact: true });
  const breadcrumbs = pane.getByRole("navigation", { name: side + " path breadcrumbs", exact: true });
  const files = pane.getByRole("listbox", { name: side + " files", exact: true });
  const parent = pane.getByRole("button", { name: "Parent folder", exact: true });
  const active = (element) => element.evaluate((node) => document.activeElement === node);
  const draft = path + "-unsubmitted";
  await editPaneAddress(page, side);
  await field.fill(draft);
  await files.locator(`[data-tooltip="${name}"]`).click();
  await breadcrumbs.waitFor();
  assert.equal(await active(files), true);
  assert.equal(await pane.locator(`#${side}-path`).getAttribute("data-path"), path);

  await editPaneAddress(page, side);
  assert.equal(await field.inputValue(), path);
  await field.press("Alt+ArrowDown");
  const history = pane.getByRole("listbox", { name: "Recent folders", exact: true });
  await history.waitFor();
  assert.equal(await history.getByRole("option", { name: draft, exact: true }).count(), 0);
  await field.press("Escape");
  await history.waitFor({ state: "hidden" });
  assert.equal(await active(field), true);
  await field.press("Shift+Tab");
  await breadcrumbs.waitFor();
  assert.equal(await active(parent), true);

  await clickBreadcrumbAncestor(breadcrumbs, parentName);
  await breadcrumbs.locator("[aria-current=location]").filter({ hasText: parentName }).waitFor();
  await editPaneAddress(page, side);
  await field.press("Alt+ArrowDown");
  await history.getByRole("option", { name: path, exact: true }).click();
  await breadcrumbs.waitFor();
  await page.waitForFunction(({ side, path }) => document.getElementById(side + "-path")?.dataset.path === path, { side, path });
  assert.equal(await active(files), true);
}

async function pressSideButton(session, target, button) {
  const bounds = await target.boundingBox();
  assert.ok(bounds);
  const args = { button, x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2, clickCount: 1 };
  await session.send("Input.dispatchMouseEvent", { ...args, type: "mouseMoved" });
  await session.send("Input.dispatchMouseEvent", { ...args, type: "mousePressed", buttons: button === "back" ? 8 : 16 });
  await session.send("Input.dispatchMouseEvent", { ...args, type: "mouseReleased", buttons: 0 });
}

export async function checkMouseHistory(page, { leaf, rightStart = leaf, parent, separator }) {
  const left = page.locator("#left-pane");
  const right = page.locator("#right-pane");
  const leftProject = parent + separator + "Left project";
  const rightProject = parent + separator + "Right project";
  const waitPaths = (left, right) => page.waitForFunction(({ left, right }) =>
    document.getElementById("left-path")?.dataset.path === left &&
    document.getElementById("right-path")?.dataset.path === right &&
    Array.from(document.querySelectorAll("#left-files, #right-files"))
      .every((list) => list.getAttribute("aria-busy") === "false"), { left, right });
  async function navigate(side, path) {
    const field = await editPaneAddress(page, side);
    await field.fill(path);
    await field.press("Enter");
    await page.waitForFunction(({ side, path }) => document.getElementById(side + "-path")?.dataset.path === path, { side, path });
  }
  await navigate("left", parent);
  await navigate("left", leftProject);
  await navigate("right", rightProject);
  await waitPaths(leftProject, rightProject);

  const session = await page.context().newCDPSession(page);
  const sideButton = (target, button) => pressSideButton(session, target, button);
  const leftFiles = left.getByRole("listbox", { name: "left files" });
  const rightFiles = right.getByRole("listbox", { name: "right files" });
  const leftNavigation = left.locator(".navigation");
  try {
    await page.evaluate(() => history.pushState({}, "", "#mouse-history"));
    await rightFiles.focus();
    await sideButton(leftFiles, "back");
    await waitPaths(parent, rightProject);
    assert.ok(page.url().endsWith("#mouse-history"));
    await sideButton(leftNavigation, "forward");
    await waitPaths(leftProject, rightProject);
    assert.equal(await left.getByRole("button", { name: "Forward", exact: true }).isDisabled(), true);
    await sideButton(leftNavigation, "forward");
    await waitPaths(leftProject, rightProject);
    await sideButton(page.locator(".topbar"), "back");
    await waitPaths(leftProject, rightProject);

    await right.getByRole("button", { name: "Back", exact: true }).click();
    await waitPaths(leftProject, rightStart);
    await leftFiles.focus();
    await sideButton(rightFiles, "forward");
    await waitPaths(leftProject, rightProject);
    await left.getByRole("button", { name: "Back", exact: true }).click();
    await waitPaths(parent, rightProject);
    await leftFiles.focus();
    await leftFiles.dispatchEvent("keydown", { key: "ArrowLeft", code: "ArrowLeft", altKey: true, bubbles: true, cancelable: true });
    await waitPaths(leaf, rightProject);
    await rightFiles.dispatchEvent("mousedown", { button: 3, buttons: 8, bubbles: true, cancelable: true });
    await waitPaths(leaf, rightStart);
    assert.equal(await right.getByRole("button", { name: "Back", exact: true }).isDisabled(), true);
    await sideButton(rightFiles, "back");
    await waitPaths(leaf, rightStart);
  } finally {
    await session.detach();
  }
}

export async function checkWindowsAppCommandHistory(page, processId, { parent, leaf, rightParent, rightLeaf }) {
  assert.ok(Number.isSafeInteger(processId) && processId > 0);
  const event = "dirlume:pane-history";
  const listener = await page.evaluate((event) => {
    window.testPaneHistoryCommands = [];
    const tauri = window.__TAURI_INTERNALS__;
    const handler = tauri.transformCallback(({ payload }) => window.testPaneHistoryCommands.push(payload));
    return tauri.invoke("plugin:event|listen", { event, target: { kind: "Any" }, handler });
  }, event);
  const left = page.locator("#left-files");
  const right = page.locator("#right-files");
  const waitPaths = (leftPath, rightPath) => page.waitForFunction(({ leftPath, rightPath }) =>
    document.getElementById("left-path")?.dataset.path === leftPath &&
    document.getElementById("right-path")?.dataset.path === rightPath &&
    ["left", "right"].every((side) => document.getElementById(`${side}-files`)?.getAttribute("aria-busy") === "false"),
  { leftPath, rightPath });
  let commands = 0;
  async function postHistory(direction) {
    const code = direction === "back" ? 1 : 2;
    // Match the message posted by a KSwitcher Back or Forward mouse action.
    const script = `
      $ErrorActionPreference = 'Stop'
      $ProgressPreference = 'SilentlyContinue'
      Add-Type -Name Native -Namespace DirlumeTest -MemberDefinition @'
      [DllImport("user32.dll", SetLastError = true)]
      public static extern bool PostMessageW(IntPtr window, uint message, IntPtr source, IntPtr data);
'@
      $window = (Get-Process -Id ${processId}).MainWindowHandle
      if ($window -eq [IntPtr]::Zero) { throw 'Dirlume has no main window' }
      if (![DirlumeTest.Native]::PostMessageW($window, 0x0319, $window, [IntPtr]((0x8000 -bor ${code}) -shl 16))) {
        throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())
      }
    `;
    execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
      { windowsHide: true, timeout: 10_000 });
    const expected = direction === "back" ? -1 : 1;
    await page.waitForFunction(({ commands, expected }) => window.testPaneHistoryCommands[commands - 1] === expected,
      { commands: ++commands, expected });
  }
  const cdp = await page.context().newCDPSession(page);
  try {
    await waitPaths(leaf, rightLeaf);
    await left.focus();
    await right.hover();
    await page.waitForFunction(() => document.activeElement?.id === "left-files" && document.querySelector("#left-pane.active"));

    await postHistory("back");
    await waitPaths(parent, rightLeaf);
    assert.equal(await left.evaluate((list) => list === document.activeElement), true);
    await postHistory("forward");
    await waitPaths(leaf, rightLeaf);
    assert.equal(await left.evaluate((list) => list === document.activeElement), true);
    assert.equal(await page.locator("#left-pane").getByRole("button", { name: "Forward", exact: true }).isDisabled(), true);
    await postHistory("forward");
    await waitPaths(leaf, rightLeaf);

    await left.press("Control+o");
    await page.locator("main.workspace").waitFor({ state: "hidden" });
    await postHistory("back");
    await page.keyboard.press("Control+o");
    await page.locator("main.workspace").waitFor();
    await waitPaths(leaf, rightLeaf);

    await left.focus();
    await pressSideButton(cdp, right, "back");
    await waitPaths(leaf, rightParent);
    await pressSideButton(cdp, right, "forward");
    await waitPaths(leaf, rightLeaf);
    assert.equal(await page.evaluate(() => window.testPaneHistoryCommands.length), commands);
  } finally {
    await cdp.detach();
    await page.evaluate(async ({ event, listener }) => {
      window.__TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener(event, listener);
      await window.__TAURI_INTERNALS__.invoke("plugin:event|unlisten", { event, eventId: listener });
      delete window.testPaneHistoryCommands;
    }, { event, listener });
  }
  console.log("Verified Windows window commands, active-pane focus, and direct mouse buttons over the other pane.");
}

export async function testBrowserAddressFocus(userAgent) {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({ userAgent, viewport: { width: 1070, height: 720 } });
    page.setDefaultTimeout(8000);
    await page.route("http://dirlume.test/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ path: resolve("dist", path === "/" ? "index.html" : "." + path) });
    });
    const paths = await page.evaluate(() => {
      const separator = /Windows/i.test(navigator.userAgent) ? "\\" : "/";
      const base = separator === "\\" ? "C:\\" : "/";
      const parent = base + "Pictures";
      return { separator, base, parent, leaf: parent + separator + "Camera Roll" };
    });
    await page.addInitScript(({ base, parent, leaf }) => {
      const location = { kind: "local", path: leaf, parent };
      localStorage.setItem("dirlume.workspace.v1", JSON.stringify({
        panels: { left: { place: location }, right: { place: location } }, active: "left", split: 50, documents: [],
      }));
      localStorage.setItem("dirlume.recent-locations.v1", JSON.stringify([
        { kind: "local", name: "Camera Roll", source: "", path: leaf },
      ]));
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
        transformCallback: () => 1,
        invoke: async (command, args) => {
          if (command === "locations") return [{ label: "Home", path: leaf }];
          if (command === "list_directory") {
            const path = args.path.replace(/[\\/]$/, "");
            const atLeaf = path === leaf;
            return { path, parent: atLeaf ? parent : base, omitted: 0, entries: [{
              name: atLeaf ? "fixture.txt" : "Camera Roll", directory: !atLeaf, hidden: false, size: 1, modified: null,
            }] };
          }
          if (command === "plugin:dialog|open") {
            document.activeElement?.blur();
            return new Promise((done) => { window.finishFolderPicker = () => done(parent); });
          }
          return command === "file_icons" ? [] : null;
        },
      };
    }, paths);
    await page.goto("http://dirlume.test/");
    await checkMouseHistory(page, paths);
    for (const side of ["left", "right"]) await checkAddressFocusLoss(page, side, paths.leaf, "fixture.txt", "Pictures");
    const right = page.locator("#right-pane");
    const input = await editPaneAddress(page, "right");
    await input.fill(paths.parent + paths.separator + "Ca");
    await right.getByRole("option", { name: "Camera Roll", exact: true }).click();
    await right.getByRole("navigation", { name: "right path breadcrumbs", exact: true }).waitFor();
    await page.evaluate(() => { window.isTauri = true; });
    await editPaneAddress(page, "right");
    await right.getByRole("button", { name: "Browse for a folder", exact: true }).click();
    await page.waitForFunction(() => typeof window.finishFolderPicker === "function");
    assert.equal(await input.isVisible(), true);
    await page.evaluate(() => window.finishFolderPicker());
    await page.waitForFunction((parent) => document.querySelector("#right-path")?.dataset.path === parent, paths.parent);
    console.log("Verified per-pane mouse history, breadcrumb restoration, focus, completion, and a native-folder-picker response.");
  } finally {
    await browser.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) await testBrowserAddressFocus();
